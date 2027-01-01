/**
 * FRONTENDGATE1 (ompkit-ljtuu6): process and tree adapters for the shared
 * frontend gate in `frontend-gate.ts`. Every helper that reads a revision,
 * a checkout or a bead record lives here so the over-cap pipeline and land
 * modules keep only one-line call sites.
 */
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "./kitlib/run.ts";
import { readOnlyBrArgs } from "./kitlib/br-read.ts";
import type { FrontendSurface, FrontendTree } from "./frontend-gate.ts";

type GateEnv = Record<string, string | undefined>;

function tomlValue(raw: string): string {
	const text = raw.trim();
	const quote = text[0];
	if (quote === "\"" || quote === "'") {
		const end = text.indexOf(quote, 1);
		if (end !== -1) return text.slice(1, end);
	}
	const hash = text.indexOf("#");
	return (hash === -1 ? text : text.slice(0, hash)).trim();
}

/** The small TOML subset `.omp/frontend.toml` uses: `globs = ["..."]` and `surface = "private|public|client"`. */
export function parseFrontendToml(text: string): { globs: string[] | null; surface: FrontendSurface | null; surfaceError: string | null } {
	let globs: string[] | null = null;
	let surface: FrontendSurface | null = null;
	let surfaceError: string | null = null;
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line.length === 0 || line.startsWith("#")) continue;
		const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
		if (match === null) continue;
		const key = match[1] as string;
		const value = (match[2] as string).trim();
		if (key === "globs") {
			const array = value.match(/^\[([\s\S]*)\]$/);
			if (array !== null) {
				globs = [...(array[1] as string).matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? "").filter((g) => g.length > 0);
			} else if (value.startsWith("\"") || value.startsWith("'")) globs = [tomlValue(value)];
		} else if (key === "surface") {
			const parsed = tomlValue(value).toLowerCase();
			if (parsed === "private" || parsed === "public" || parsed === "client") surface = parsed;
			else surfaceError = `surface value ${JSON.stringify(parsed)} is not one of private, public or client`;
		}
	}
	return { globs, surface, surfaceError };
}

function matchSegment(pattern: string, segment: string): boolean {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
	return new RegExp(`^${escaped}$`).test(segment);
}

function matchSegments(pattern: string[], path: string[]): boolean {
	if (pattern.length === 0) return path.length === 0;
	const head = pattern[0] as string;
	if (head === "**") {
		for (let i = 0; i <= path.length; i += 1) if (matchSegments(pattern.slice(1), path.slice(i))) return true;
		return false;
	}
	if (path.length === 0) return false;
	return matchSegment(head, path[0] as string) && matchSegments(pattern.slice(1), path.slice(1));
}

export function isFrontendPath(path: string, globs: readonly string[]): boolean {
	const segments = path.replace(/^\.\//, "").split("/").filter((s) => s.length > 0);
	return globs.some((glob) => matchSegments(glob.split("/").filter((s) => s.length > 0), segments));
}

export function frontendPaths(paths: readonly string[], globs: readonly string[]): string[] {
	return paths.filter((path) => isFrontendPath(path, globs));
}

export function matchingFrontendGlobs(path: string, globs: readonly string[]): string[] {
	const segments = path.replace(/^\.\//, "").split("/").filter((s) => s.length > 0);
	return globs.filter((glob) => matchSegments(glob.split("/").filter((s) => s.length > 0), segments));
}

/** A relative, in-tree build directory name, or null for an unusable one (absolute or escaping). */
export function normalizeBuildDir(buildDir: string | null): string | null {
	if (buildDir === null) return null;
	const clean = buildDir.replace(/^\.\//, "").replace(/\/+$/, "");
	if (clean.length === 0 || clean.startsWith("/") || clean.split("/").some((s) => s === "..")) return null;
	return clean;
}

const RECORD_FILES = ["frontend.foundations.json", "frontend.evidence.json", "frontend.approval.json"] as const;

export interface FrontendRecordFiles {
	foundations: Buffer | null; evidence: Buffer | null; approval: Buffer | null;
	buildDir: string | null; buildFiles: { path: string; bytes: Buffer }[] | null;
}

export interface FrontendRecordGroup { dir: string; present: boolean; paths: string[] }

/** Read one front-end record trio from `recordDir` ("" means the repo root). */
export async function loadFrontendRecord(tree: FrontendTree, recordDir: string): Promise<FrontendRecordFiles> {
	const prefix = recordDir.length === 0 ? "" : `${recordDir}/`;
	const foundations = await tree.read(`${prefix}${RECORD_FILES[0]}`);
	const evidence = await tree.read(`${prefix}${RECORD_FILES[1]}`);
	const approval = await tree.read(`${prefix}${RECORD_FILES[2]}`);
	let buildDir: string | null = null;
	try {
		const doc: unknown = foundations === null ? null : JSON.parse(foundations.toString("utf8"));
		if (doc !== null && typeof doc === "object" && !Array.isArray(doc) && typeof (doc as Record<string, unknown>)["buildDir"] === "string") {
			const clean = ((doc as Record<string, unknown>)["buildDir"] as string).replace(/^\.\//, "").replace(/\/+$/, "");
			if (clean.length > 0 && !clean.startsWith("/") && !clean.split("/").some((s) => s === "..")) buildDir = clean;
		}
	} catch { /* an unreadable record leaves buildDir null and is refused by the gate */ }
	const buildFiles = buildDir === null ? null : await tree.list(`${prefix}${buildDir}`);
	return { foundations, evidence, approval, buildDir, buildFiles };
}

/** Nearest ancestor directory carrying a front-end record, or the missing own app directory for a refusal. */
export async function resolveFrontendRecord(tree: FrontendTree, path: string): Promise<{ dir: string; present: boolean }> {
	const segments = path.replace(/^\.\//, "").replace(/\/+$/, "").split("/").filter((s) => s.length > 0);
	for (let depth = segments.length - 1; depth >= 0; depth -= 1) {
		const dir = segments.slice(0, depth).join("/");
		for (const name of RECORD_FILES) {
			if ((await tree.read(dir.length === 0 ? name : `${dir}/${name}`)) !== null) return { dir, present: true };
		}
	}
	return { dir: segments.length > 1 ? (segments[0] as string) : "", present: false };
}

/** Group changed front-end paths by the record directory that owns them. */
export async function groupFrontendRecords(tree: FrontendTree, paths: readonly string[]): Promise<FrontendRecordGroup[]> {
	const groups = new Map<string, FrontendRecordGroup>();
	for (const path of paths) {
		const resolved = await resolveFrontendRecord(tree, path);
		let group = groups.get(resolved.dir);
		if (group === undefined) {
			group = { dir: resolved.dir, present: resolved.present, paths: [] };
			groups.set(resolved.dir, group);
		}
		group.paths.push(path);
	}
	return [...groups.values()];
}

function commandOf(env: GateEnv, key: string, fallback: string): string {
	const value = env[key];
	return value !== undefined && value.trim().length > 0 ? value : fallback;
}

/** A byte-exact reader over a materialized tree (a checkout or a worktree). */
export function dirTree(root: string): FrontendTree {
	const read = (path: string): Promise<Buffer | null> => {
		try {
			return Promise.resolve(readFileSync(resolve(root, path)));
		} catch {
			return Promise.resolve(null);
		}
	};
	return {
		read,
		list: (prefix) => {
			const files: { path: string; bytes: Buffer }[] = [];
			const base = resolve(root, prefix);
			let failed = false;
			const walk = (dir: string): void => {
				let entries;
				try {
					entries = readdirSync(dir, { withFileTypes: true });
				} catch {
					failed = true;
					return;
				}
				for (const entry of entries) {
					const full = join(dir, entry.name);
					if (entry.isDirectory()) walk(full);
					else if (entry.isFile()) {
						try {
							files.push({ path: full.slice(base.length + 1).split("\\").join("/"), bytes: readFileSync(full) });
						} catch {
							failed = true;
						}
					} else failed = true; // symlink or special file: fail closed, exactly as the checker does
				}
			};
			try {
				if (!statSync(base).isDirectory()) return Promise.resolve(null);
			} catch {
				return Promise.resolve(null);
			}
			walk(base);
			return Promise.resolve(failed ? null : files);
		},
	};
}

interface RunBytes {
	rc: number | null;
	timedOut: boolean;
	killed: boolean;
	truncated: boolean;
	totalTruncated: boolean;
	stdout: Uint8Array;
}

async function gitCommand(argv: string[], cwd: string, env: GateEnv, timeoutS: number, maxOutputBytes: number): Promise<RunBytes | null> {
	try {
		const result = await run(argv, {
			cwd, env: { ...env, GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" },
			deadline_s: timeoutS, max_output_bytes: maxOutputBytes,
		});
		return {
			rc: result.rc, timedOut: result.timed_out, killed: result.killed,
			truncated: result.truncated, totalTruncated: result.total_truncated, stdout: result.stdout,
		};
	} catch {
		return null;
	}
}

/** Byte-exact tree over one git revision: build digests cover raw bytes, never a decoded string. */
export function gitFrontendTree(repo: string, rev: string, env: GateEnv, timeoutS: number): FrontendTree {
	const git = commandOf(env, "PIPELINE_GIT", "git");
	const bytes = async (args: string[]): Promise<Buffer | null> => {
		const result = await gitCommand([git, ...args], repo, env, timeoutS, 64 << 20);
		if (result === null || result.rc !== 0 || result.timedOut || result.killed || result.truncated || result.totalTruncated) return null;
		return Buffer.from(result.stdout);
	};
	return {
		read: (path) => bytes(["show", `${rev}:${path}`]),
		list: async (prefix) => {
			const listing = await gitCommand([git, "ls-tree", "-r", "-l", "-z", `${rev}^{tree}`, "--", `:(literal)${prefix}/`], repo, env, timeoutS, 4 << 20);
			if (listing === null || listing.rc !== 0 || listing.timedOut || listing.killed || listing.truncated || listing.totalTruncated) return null;
			const files: { path: string; bytes: Buffer }[] = [];
			for (const row of new TextDecoder().decode(listing.stdout).split("\0")) {
				if (row.length === 0) continue;
				const tab = row.indexOf("\t");
				const fields = row.slice(0, tab).split(/\s+/);
				if (fields[1] !== "blob") return null; // a symlink or tree: refuse rather than digest a guess
				const blob = await bytes(["cat-file", "blob", fields[2] as string]);
				if (blob === null) return null;
				files.push({ path: row.slice(tab + 1).slice(prefix.length + 1), bytes: blob });
			}
			return files;
		},
	};
}

/** A tree that reads the listed worktree paths and every other path from the base commit tree. */
export function overlayWorktreeTree(base: FrontendTree, repo: string, paths: readonly string[]): FrontendTree {
	const changed = new Set(paths.map((path) => path.replace(/^\.\//, "")));
	const readAt = (path: string): Promise<Buffer | null> => {
		try {
			const full = resolve(repo, path);
			return Promise.resolve(lstatSync(full).isFile() ? readFileSync(full) : null);
		} catch {
			return Promise.resolve(null);
		}
	};
	return {
		read: (path) => changed.has(path.replace(/^\.\//, "")) ? readAt(path) : base.read(path),
		list: async (prefix) => {
			const clean = prefix.replace(/^\.\//, "").replace(/\/+$/, "");
			const baseFiles = await base.list(clean);
			const extra = [...changed].filter((path) => path.startsWith(`${clean}/`));
			if (baseFiles === null && extra.length === 0) return null;
			const byPath = new Map((baseFiles ?? []).map((file) => [file.path, file]));
			for (const path of extra) {
				const relative = path.slice(clean.length + 1);
				const bytes = await readAt(path);
				if (bytes === null) byPath.delete(relative);
				else byPath.set(relative, { path: relative, bytes });
			}
			return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
		},
	};
}

/** The commit's `Bead:` trailer values, in order, each once. */
export async function commitBeads(repo: string, sha: string, env: GateEnv): Promise<string[]> {
	const git = commandOf(env, "PIPELINE_GIT", "git");
	const read = await gitCommand([git, "log", "-1", "--format=%(trailers:key=Bead,valueonly,unfold)", sha], repo, env, 30, 256 * 1024);
	if (read === null || read.rc !== 0 || read.timedOut || read.killed) return [];
	const beads: string[] = [];
	for (const line of new TextDecoder().decode(read.stdout).split("\n")) {
		const bead = line.trim().split(/\s+/)[0] ?? "";
		if (bead.length > 0 && !beads.includes(bead)) beads.push(bead);
	}
	return beads;
}

/** Changed paths between `parent` and `landed`; null when git cannot list them. */
export async function changedPaths(repo: string, parent: string, landed: string, env: GateEnv, timeoutS: number): Promise<string[] | null> {
	const git = commandOf(env, "PIPELINE_GIT", "git");
	const diff = await gitCommand([git, "diff", "--name-only", "--no-renames", parent, landed, "--"], repo, env, timeoutS, 4 << 20);
	if (diff === null || diff.rc !== 0 || diff.timedOut || diff.killed || diff.truncated) return null;
	return new TextDecoder().decode(diff.stdout).split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

/** A bead record read through `br show <bead> --json`; null when unreadable or not JSON. */
export async function showBeadRecord(repo: string, bead: string, env: GateEnv, timeoutS: number): Promise<unknown | null> {
	const br = commandOf(env, "PIPELINE_BR", "br");
	const shown = await gitCommand([br, ...readOnlyBrArgs(["show", bead, "--json"])], repo, env, Math.min(timeoutS, 30), 256 * 1024);
	if (shown === null || shown.rc !== 0 || shown.timedOut || shown.killed || shown.truncated) return null;
	try {
		return JSON.parse(new TextDecoder().decode(shown.stdout)) as unknown;
	} catch {
		return null;
	}
}
