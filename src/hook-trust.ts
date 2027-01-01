/**
 * Hook trust: whether a hooks dir carries kit members that will actually run for a push.
 *
 * PRHOOKGATE1 (ompkit-y6j5k.2.2) judged a hooks dir only by 40-/41-omp-kit-* files under it. KITHOOKDIRT1
 * keeps those members in the git-dir mirror ($GIT_DIR/omp-kit-hooks/hooks.d/<kind>) for a tracked hooks
 * path (CFS: .githooks) and leaves only the managed 99-omp-kit-managed dispatcher in the hooks dir. This
 * helper trusts that layout only when the dispatcher is byte-identical to the one the kit installs and the
 * mirror it resolves to for the pushing repository holds executable kit members. An ovnfs checkout resolves
 * its source mirror by the same ovnfs.source / alternates rules the dispatcher itself uses.
 */
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSync } from "./kitlib/run.ts";
import { releaseRoot } from "./paths.ts";

export const MANAGED_DISPATCHER = "99-omp-kit-managed";
const DISPATCHER_FUNCTION = "managed_dispatcher_body() {";
const DISPATCHER_HEREDOC = "emit_heredoc <<'EOF'";
const DISPATCHER_HEREDOC_END = "\nEOF\n}";

/** True when dir holds a 40-/41-omp-kit-* member: proof the installer ran here. */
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

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

function isExecutableFile(path: string): boolean {
	try {
		if (!statSync(path).isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Executable 40-/41- members: the dispatcher skips non-executable members, so trust requires one that can run. */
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
				&& isExecutableFile(join(cur, entry.name))) return true;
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
	roots.push(process.cwd());
	return [...new Set(roots)];
}

/**
 * The exact dispatcher body `install-commit-msg-bead.sh` installs, read from the active kit's own
 * generator so a dispatcher change cannot silently drift from this trust check.
 */
export function kitManagedDispatcherBody(): string | null {
	for (const root of kitRoots()) {
		const script = join(root, "scripts", "install-commit-msg-bead.sh");
		if (!existsSync(script)) continue;
		try {
			const text = readFileSync(script, "utf8");
			const start = text.indexOf(DISPATCHER_FUNCTION);
			if (start < 0) continue;
			const heredoc = text.indexOf(DISPATCHER_HEREDOC, start);
			if (heredoc < 0) continue;
			const begin = text.indexOf("\n", heredoc);
			if (begin < 0) continue;
			const end = text.indexOf(DISPATCHER_HEREDOC_END, begin);
			if (end < 0) continue;
			return text.slice(begin + 1, end + 1);
		} catch {
			// Try the next candidate root.
		}
	}
	return null;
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
 * (ovnfs.source or objects/info/alternates) or the source's ordinary hooks.d chain.
 */
function resolvedDispatcherMirror(repo: string, kind: string): string | null {
	const gitdir = gitText(repo, ["rev-parse", "--absolute-git-dir"]) ?? (process.env.GIT_DIR?.trim() || null);
	if (gitdir === null || gitdir === "") return null;
	const local = join(gitdir, "omp-kit-hooks", "hooks.d", kind);
	// The dispatcher takes the first existing directory even when empty, so trust must not skip it.
	if (isDirectory(local)) return local;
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
	const sourceTop = gitText(sourceRepo, ["rev-parse", "--show-toplevel"]);
	if (sourceTop === null || sourceTop === "" || !samePhysical(sourceRepo, sourceTop)) return null;
	const sourceGitdir = gitText(sourceRepo, ["rev-parse", "--absolute-git-dir"]);
	if (sourceGitdir === null || sourceGitdir === "") return null;
	for (const candidate of [join(sourceGitdir, "omp-kit-hooks", "hooks.d", kind), join(sourceGitdir, "hooks", "hooks.d", kind)]) {
		if (isDirectory(candidate)) return candidate;
	}
	return null;
}

/**
 * Whether the repo has the kit hook members installed (including a stale managed dispatcher) so hook
 * refresh writes it. This is broader than PR trust: a stale dispatcher must still be refreshed.
 */
export function hooksDirHasInstalledKitMembers(hooksDir: string, repo: string, kind = "pre-push"): boolean {
	if (dirHasKitMembers(hooksDir)) return true;
	const dispatcher = join(hooksDir, "hooks.d", kind, MANAGED_DISPATCHER);
	if (!isExecutableFile(dispatcher)) return false;
	const mirror = resolvedDispatcherMirror(repo, kind);
	return mirror !== null && dirHasExecutableKitMembers(mirror);
}

/**
 * True when this hooks dir carries kit members that will run for `repo`:
 * - the legacy layout: a 40-/41-omp-kit-* member directly inside the hooks dir;
 * - the KITHOOKDIRT1 layout: the exact kit-installed 99-omp-kit-managed dispatcher, and the mirror it
 *   resolves to for this pushing repo holds executable kit members.
 */
export function hooksDirHasTrustedKitMembers(hooksDir: string, repo: string, kind = "pre-push"): boolean {
	if (dirHasKitMembers(hooksDir)) return true;
	const dispatcher = join(hooksDir, "hooks.d", kind, MANAGED_DISPATCHER);
	if (!isExecutableFile(dispatcher)) return false;
	const expected = kitManagedDispatcherBody();
	if (expected === null) return false;
	let actual: string;
	try {
		actual = readFileSync(dispatcher, "utf8");
	} catch {
		return false;
	}
	if (actual !== expected) return false;
	const mirror = resolvedDispatcherMirror(repo, kind);
	return mirror !== null && dirHasExecutableKitMembers(mirror);
}
