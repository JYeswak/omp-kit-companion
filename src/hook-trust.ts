/**
 * Hook trust: whether a hooks dir carries the kit's actual pre-push chain for `repo`.
 *
 * PRHOOKGATE1 judged a hooks dir only by any 40-/41-omp-kit-* file under it. That trusted an empty file
 * or an arbitrary pre-push entry. Trust now verifies the chain git will actually run:
 * - KITHOOKDIRT1 tracked hooks: the real pre-push entry executes the exact kit-installed
 *   99-omp-kit-managed dispatcher; the mirror it resolves (local, or through ovnfs.source / alternates
 *   for an ovnfs checkout) is a non-symlink real directory holding the expected kit member set with the
 *   kit's own content hashes;
 * - legacy untracked hooks: the real pre-push entry is the exact kit chain runner and hooks.d/pre-push
 *   holds the same expected kit member set with hashes.
 * Hook refresh uses the broader installed-member recognition so a stale dispatcher/mirror is refreshed.
 */
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { runSync } from "./kitlib/run.ts";
import { releaseRoot } from "./paths.ts";

export const MANAGED_DISPATCHER = "99-omp-kit-managed";
const DISPATCHER_FUNCTION = "managed_dispatcher_body() {";
const RUNNER_FUNCTION = "runner_body() {";
const WRAPPER_FUNCTION = "pushed_beads_wrapper() {";
const MANIFEST_FUNCTION = "installation_manifest() {";
const HEREDOC_OPEN = "emit_heredoc <<'EOF'";
const HEREDOC_END = "\nEOF\n}";
const MANIFEST_OPEN = "cat <<'INSTALLATION_MANIFEST'";
const MANIFEST_END = "\nINSTALLATION_MANIFEST";
const PUSHED_BEADS_MEMBER = "40-omp-kit-pushed-beads";
// The tracked CFS pre-push chain runner, byte-pinned: it loops hooks.d/pre-push and executes each
// executable member, so it is accepted as a canonical tracked entry body. Any other custom shell is not.
const KNOWN_TRACKED_PRE_PUSH_SHA256 = "69818a8092286125a3917c2bbc8a18e78f249480d460b4c62eb99ac915f903d2";

export type KitHookMember = { name: string; bytes: Uint8Array; executable: boolean };
type InstallerText = { root: string; text: string };

/** True when dir holds a 40-/41-omp-kit-* member anywhere: proof the installer ran here. */
export function dirHasKitMembers(dir: string): boolean {
	const stack: string[] = [dir];
	let seen = 0;
	while (stack.length > 0) {
		const cur = stack.pop() as string;
		let entries;
		try {
			entries = readdirSync(cur, { withFileTypes: true });
		} catch {
			return false;
		}
		for (const entry of entries) {
			seen += 1;
			if (seen > 2000) return false;
			if (entry.name === ".git") continue;
			if (entry.isSymbolicLink()) continue;
			if (entry.isFile() && (entry.name.startsWith("40-omp-kit-") || entry.name.startsWith("41-omp-kit-"))) return true;
			if (entry.isDirectory() && stack.length < 64) stack.push(join(cur, entry.name));
		}
	}
	return false;
}

function isDirectoryNoSymlink(path: string): boolean {
	try {
		return lstatSync(path).isDirectory();
	} catch {
		return false;
	}
}

function isRegularFileNoSymlink(path: string): boolean {
	try {
		return lstatSync(path).isFile();
	} catch {
		return false;
	}
}

function isExecutableRegularFile(path: string): boolean {
	try {
		if (!lstatSync(path).isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function pathExists(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * Walk `segments` below `base`, requiring every component to be a real (non-symlink) directory whose
 * real path stays inside `base`. Returns null on a symlink, an absent path, or an escape.
 */
function safeChildDir(base: string, segments: readonly string[]): string | null {
	try {
		if (!isDirectoryNoSymlink(base)) return null;
		const baseReal = realpathSync(base);
		let cur = base;
		for (const segment of segments) {
			cur = join(cur, segment);
			if (!isDirectoryNoSymlink(cur)) return null;
			const real = realpathSync(cur);
			if (real !== baseReal && !real.startsWith(baseReal + sep)) return null;
		}
		return cur;
	} catch {
		return null;
	}
}

/** Executable 40-/41- members under a real directory; used only by refresh recognition. */
function dirHasExecutableKitMembers(dir: string): boolean {
	const stack: string[] = [dir];
	let seen = 0;
	while (stack.length > 0) {
		const cur = stack.pop() as string;
		let entries;
		try {
			entries = readdirSync(cur, { withFileTypes: true });
		} catch {
			return false;
		}
		for (const entry of entries) {
			seen += 1;
			if (seen > 2000) return false;
			if (entry.name === ".git") continue;
			if (entry.isSymbolicLink()) continue;
			if (entry.isFile() && (entry.name.startsWith("40-omp-kit-") || entry.name.startsWith("41-omp-kit-"))
				&& isExecutableRegularFile(join(cur, entry.name))) return true;
			if (entry.isDirectory() && stack.length < 64) stack.push(join(cur, entry.name));
		}
	}
	return false;
}

function kitRoots(): string[] {
	const roots: string[] = [];
	try {
		roots.push(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
	} catch {
		// Not a URL-backed module; try the release and cwd roots below.
	}
	try {
		roots.push(releaseRoot(process.execPath));
	} catch {
		// Running from source or a test binary, not an installed release.
	}
	return [...new Set(roots)];
}

function readInstallerText(): InstallerText | null {
	for (const root of kitRoots()) {
		const script = join(root, "scripts", "install-commit-msg-bead.sh");
		if (!isRegularFileNoSymlink(script)) continue;
		try {
			return { root, text: readFileSync(script, "utf8") };
		} catch {
			// Try the next candidate root.
		}
	}
	return null;
}

function extractHeredocFunction(text: string, functionMarker: string): string | null {
	const start = text.indexOf(functionMarker);
	if (start < 0) return null;
	const heredoc = text.indexOf(HEREDOC_OPEN, start);
	if (heredoc < 0) return null;
	const begin = text.indexOf("\n", heredoc);
	if (begin < 0) return null;
	const end = text.indexOf(HEREDOC_END, begin);
	if (end < 0) return null;
	return text.slice(begin + 1, end + 1);
}

/**
 * The exact dispatcher body `install-commit-msg-bead.sh` installs, read from the active kit's own
 * generator so a dispatcher change cannot silently drift from this trust check.
 */
export function kitManagedDispatcherBody(): string | null {
	const installer = readInstallerText();
	return installer === null ? null : extractHeredocFunction(installer.text, DISPATCHER_FUNCTION);
}

/** The exact legacy untracked-hooks chain runner the installer writes as pre-push. */
export function kitRunnerBody(): string | null {
	const installer = readInstallerText();
	return installer === null ? null : extractHeredocFunction(installer.text, RUNNER_FUNCTION);
}

function parseManifest(text: string): { group: string; chain: string; dest: string; source: string; mode: string }[] | null {
	const start = text.indexOf(MANIFEST_FUNCTION);
	if (start < 0) return null;
	const open = text.indexOf(MANIFEST_OPEN, start);
	if (open < 0) return null;
	const begin = text.indexOf("\n", open);
	if (begin < 0) return null;
	const end = text.indexOf(MANIFEST_END, begin);
	if (end < 0) return null;
	const rows: { group: string; chain: string; dest: string; source: string; mode: string }[] = [];
	for (const raw of text.slice(begin + 1, end).split("\n")) {
		const line = raw.trim();
		if (line === "") continue;
		const parts = line.split(/\s+/);
		if (parts.length !== 5) return null;
		const [group, chain, dest, source, mode] = parts;
		rows.push({ group: group!, chain: chain!, dest: dest!, source: source!, mode: mode! });
	}
	return rows;
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The kit's expected install member set for one hook kind, with exact bytes from the active kit's
 * installer manifest and generated wrappers. Null means the active kit cannot prove its own members.
 */
export function kitHookMemberFiles(kind = "pre-push"): KitHookMember[] | null {
	const installer = readInstallerText();
	if (installer === null) return null;
	const manifest = parseManifest(installer.text);
	if (manifest === null) return null;
	const members: KitHookMember[] = [];
	const seen = new Set<string>();
	for (const row of manifest) {
		if (row.chain !== kind) continue;
		if (seen.has(row.dest)) return null;
		let bytes: Uint8Array;
		try {
			bytes = new Uint8Array(readFileSync(join(installer.root, row.source)));
		} catch {
			return null;
		}
		const executable = row.mode === "+x";
		if (row.mode !== "+x" && row.mode !== "-x") return null;
		members.push({ name: row.dest, bytes, executable });
		seen.add(row.dest);
	}
	if (kind === "pre-push") {
		const wrapper = extractHeredocFunction(installer.text, WRAPPER_FUNCTION);
		if (wrapper === null || seen.has(PUSHED_BEADS_MEMBER)) return null;
		members.push({ name: PUSHED_BEADS_MEMBER, bytes: new TextEncoder().encode(wrapper), executable: true });
		seen.add(PUSHED_BEADS_MEMBER);
	}
	return members.length > 0 ? members : null;
}

function dirMatchesKitMembers(dir: string, members: readonly KitHookMember[]): boolean {
	for (const member of members) {
		const path = join(dir, member.name);
		if (!isRegularFileNoSymlink(path)) return false;
		const executable = isExecutableRegularFile(path);
		if (executable !== member.executable) return false;
		let actual: Uint8Array;
		try {
			actual = new Uint8Array(readFileSync(path));
		} catch {
			return false;
		}
		if (sha256(actual) !== sha256(member.bytes)) return false;
	}
	const expected = new Set(members.map((member) => member.name));
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return false;
	}
	for (const entry of entries) {
		if (entry.isSymbolicLink()) return false;
		if (/^\d{2}-omp-kit-/.test(entry.name) && !expected.has(entry.name)) return false;
		// A chain runner that loops `*` would execute any extra executable; only the exact expected
		// entries (plus inert non-executable helpers) may live here.
		if (!expected.has(entry.name) && entry.isFile() && isExecutableRegularFile(join(dir, entry.name))) return false;
	}
	return true;
}

function gitText(repo: string, args: readonly string[]): string | null {
	try {
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) {
			if (typeof value === "string" && !key.startsWith("GIT_")) env[key] = value;
		}
		const result = runSync(["git", "-C", repo, ...args], { deadline_s: 15, max_output_bytes: 4 << 20, env });
		if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated) return null;
		return new TextDecoder().decode(result.stdout).trim();
	} catch {
		return null;
	}
}

function samePhysical(a: string, b: string): boolean {
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

/**
 * The member directory the managed dispatcher resolves for this pushing repo and kind, following the
 * same order as its shell body: local mirror, then for an ovnfs checkout the trusted source's mirror
 * (ovnfs.source or objects/info/alternates) or the source's ordinary hooks.d chain. Every resolved
 * directory and the source root must be real directories, not symlinks, contained in their parent.
 */
function resolvedDispatcherMirror(repo: string, kind: string): string | null {
	const gitdir = gitText(repo, ["rev-parse", "--absolute-git-dir"]) ?? (process.env.GIT_DIR?.trim() || null);
	if (gitdir === null || gitdir === "" || !isDirectoryNoSymlink(gitdir)) return null;
	const localPath = join(gitdir, "omp-kit-hooks", "hooks.d", kind);
	// The dispatcher takes the first existing directory even when it is a symlink or empty.
	if (pathExists(localPath)) return safeChildDir(gitdir, ["omp-kit-hooks", "hooks.d", kind]);
	let sourceRepo = gitText(repo, ["config", "--local", "--get", "ovnfs.source"]) ?? "";
	if (!isAbsolute(sourceRepo)) sourceRepo = "";
	if (sourceRepo === "") {
		const alternates = join(gitdir, "objects", "info", "alternates");
		try {
			const first = readFileSync(alternates, "utf8").split("\n", 1)[0] ?? "";
			if (isAbsolute(first) && first.endsWith("/.git/objects")) sourceRepo = first.slice(0, -"/.git/objects".length);
		} catch {
			// No alternates file.
		}
	}
	if (sourceRepo === "") return null;
	if (!isDirectoryNoSymlink(sourceRepo)) return null;
	const sourceTop = gitText(sourceRepo, ["rev-parse", "--show-toplevel"]);
	if (sourceTop === null || sourceTop === "" || !samePhysical(sourceRepo, sourceTop)) return null;
	const sourceGitdir = gitText(sourceRepo, ["rev-parse", "--absolute-git-dir"]);
	if (sourceGitdir === null || sourceGitdir === "" || !isDirectoryNoSymlink(sourceGitdir)) return null;
	const candidates: string[][] = [["omp-kit-hooks", "hooks.d", kind], ["hooks", "hooks.d", kind]];
	for (const segments of candidates) {
		const candidate = join(sourceGitdir, ...segments);
		if (!pathExists(candidate)) continue;
		return safeChildDir(sourceGitdir, segments);
	}
	return null;
}

function checkoutEntryBody(kind: string): string {
	return "#!/bin/sh\n"
		+ "# HOOKCHECKOUT1: ovnfs-checkout hook entry. Runs the managed dispatcher beside it, which\n"
		+ "# resolves the source repository kit members; no member is copied into this checkout.\n"
		+ "set -u\n"
		+ "here=$(CDPATH='' cd -- \"$(dirname -- \"$0\")\" && pwd -P) || exit 1\n"
		+ `exec "$here/hooks.d/${kind}/99-omp-kit-managed" "$@"\n`;
}

/** A non-kit tracked plugin is allowed beside the dispatcher only when committed clean in its own repo. */
function trackedCleanExtra(hooksDir: string, repo: string, file: string): boolean {
	const owner = gitText(hooksDir, ["rev-parse", "--show-toplevel"]) ?? gitText(repo, ["rev-parse", "--show-toplevel"]);
	if (owner === null || owner === "") return false;
	let rel: string;
	try {
		rel = relative(realpathSync(owner), realpathSync(file));
	} catch {
		return false;
	}
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
	const listed = gitText(owner, ["ls-files", "--error-unmatch", "--", rel]);
	if (listed === null || listed === "") return false;
	return gitText(owner, ["diff", "--quiet", "HEAD", "--", rel]) !== null;
}

function prePushEntryRunsDispatcher(entry: string, kind: string): boolean {
	if (!isExecutableRegularFile(entry)) return false;
	let text: string;
	try {
		text = readFileSync(entry, "utf8");
	} catch {
		return false;
	}
	if (text === checkoutEntryBody(kind)) return true;
	const runner = kitRunnerBody();
	if (runner !== null && text === runner) return true;
	return kind === "pre-push" && sha256(new TextEncoder().encode(text)) === KNOWN_TRACKED_PRE_PUSH_SHA256;
}

/**
 * Whether the repo has the kit hook members installed (including a stale managed dispatcher or
 * members) so hook refresh writes it. This is broader than PR trust.
 */
export function hooksDirHasInstalledKitMembers(hooksDir: string, repo: string, kind = "pre-push"): boolean {
	if (dirHasKitMembers(hooksDir)) return true;
	const dispatcher = join(hooksDir, "hooks.d", kind, MANAGED_DISPATCHER);
	if (!isExecutableRegularFile(dispatcher)) return false;
	const mirror = resolvedDispatcherMirror(repo, kind);
	return mirror !== null && dirHasExecutableKitMembers(mirror);
}

/**
 * True when this hooks dir carries the kit's actual pre-push chain for `repo`:
 * - tracked KITHOOKDIRT1 layout: the real pre-push entry runs the exact managed dispatcher and its
 *   resolved mirror holds the exact expected kit member set;
 * - legacy layout: the real pre-push entry is the exact kit chain runner and hooks.d/pre-push holds
 *   the exact expected kit member set.
 */
export function hooksDirHasTrustedKitMembers(hooksDir: string, repo: string, kind = "pre-push"): boolean {
	if (!isDirectoryNoSymlink(hooksDir)) return false;
	const members = kitHookMemberFiles(kind);
	if (members === null) return false;
	const dispatcher = join(hooksDir, "hooks.d", kind, MANAGED_DISPATCHER);
	if (pathExists(dispatcher)) {
		const kindDir = safeChildDir(hooksDir, ["hooks.d", kind]);
		if (kindDir === null || !isExecutableRegularFile(dispatcher)) return false;
		let kindEntries;
		try {
			kindEntries = readdirSync(kindDir, { withFileTypes: true });
		} catch {
			return false;
		}
		for (const entry of kindEntries) {
			if (entry.name === MANAGED_DISPATCHER) continue;
			if (entry.isSymbolicLink()) return false;
			const path = join(kindDir, entry.name);
			if (!entry.isFile() || !isExecutableRegularFile(path)) continue;
			if (/^\d{2}-omp-kit-/.test(entry.name)) return false;
			if (!trackedCleanExtra(hooksDir, repo, path)) return false;
		}
		const expected = kitManagedDispatcherBody();
		if (expected === null) return false;
		let actual: string;
		try {
			actual = readFileSync(dispatcher, "utf8");
		} catch {
			return false;
		}
		if (actual !== expected) return false;
		if (!prePushEntryRunsDispatcher(join(hooksDir, kind), kind)) return false;
		const mirror = resolvedDispatcherMirror(repo, kind);
		return mirror !== null && dirMatchesKitMembers(mirror, members);
	}
	const runner = kitRunnerBody();
	if (runner === null) return false;
	const entry = join(hooksDir, kind);
	if (!isExecutableRegularFile(entry)) return false;
	let entryText: string;
	try {
		entryText = readFileSync(entry, "utf8");
	} catch {
		return false;
	}
	if (entryText !== runner) return false;
	const commitMsgMembers = kitHookMemberFiles("commit-msg");
	if (commitMsgMembers === null) return false;
	const commitMsgDir = safeChildDir(hooksDir, ["hooks.d", "commit-msg"]);
	if (commitMsgDir === null || !dirMatchesKitMembers(commitMsgDir, commitMsgMembers)) return false;
	const chainDir = safeChildDir(hooksDir, ["hooks.d", kind]);
	return chainDir !== null && dirMatchesKitMembers(chainDir, members);
}
