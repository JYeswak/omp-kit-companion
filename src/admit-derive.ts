/**
 * DERIVEPATHS1 (ompkit-ehl3z): the owned paths a bead gets when it declares no `paths:` line, derived from its own
 * acceptance, and the acceptance-path rules ADMITDEFECT1 and DERIVEPATHS1 share.
 *
 * The rule reads ADMITDEFECT1 in reverse: there, a file an acceptance names must be covered by the declared line (or the
 * bead is refused naming it); here, every file an acceptance names becomes the declared line, with the bead's own
 * judgement recorded per path:
 *
 *   - the file exists at the parent            -> `derived(exists)`: the bead owns that file;
 *   - it does not, but its directory does      -> `derived(creates)`: the build adds the file there, so the bead owns
 *                                                 the path it creates (a new test, a fixture, a new module);
 *   - neither exists                           -> `refused(no directory)`: that is a typo, and the bead is refused
 *                                                 naming the file. One such name refuses the whole bead: a partial
 *                                                 derivation is how a typo becomes a build that fails on a path nobody
 *                                                 declared.
 *
 * The derivation rule is pure and total; the IO (`git cat-file --batch-check`, the same extractor ADMITDEFECT1 uses)
 * lives beside it below.
 */

import { runConveyorChild as sh } from "./seat-job.ts";
import { packetContextFromDescription } from "./bead-packet.ts";
import { parseAcceptanceSpec, type AcceptanceBox } from "./pipeline-spec.ts";

/** One file an acceptance box names, and what the parent commit carries for it. */
export interface NamedAcceptanceFile {
	/** Repo-relative path the box names, as `acceptanceNamedPaths` returns it. */
	path: string;
	/** The exact path is a file at the parent. */
	exists: boolean;
	/** The path's directory is a tree at the parent, so the build can add the file there. */
	directoryExists: boolean;
}

/** One owned path and the judgement that produced it. */
export interface DerivedPath {
	/** The owned path: the acceptance-named file, whether it already exists or the build creates it. */
	path: string;
	/** `exists`: the file is at the parent. `creates`: it is absent but its directory exists, so the build adds it. */
	basis: "exists" | "creates";
}

export interface PathDerivation {
	/**
	 * Every owned path in acceptance order (existing files, then files the build creates). Empty when `missing` is
	 * non-empty: nothing is derived from a bead whose acceptance names a typo.
	 */
	paths: string[];
	/** The same paths with their basis, as the ledger records them (`derived(exists)` vs `derived(creates)`). */
	entries: DerivedPath[];
	/** Named files the build creates: absent at the parent, in a directory that exists there. */
	creates: string[];
	/** Named files with no directory at the parent either: any one refuses the bead, and the refusal names it. */
	missing: string[];
	/** How many distinct file tokens the acceptance named; 0 means there is nothing to derive. */
	named: number;
}

/**
 * Derive owned paths from the files an acceptance names. All-or-nothing on a name whose directory does not exist: one
 * such name refuses the whole bead rather than admitting on a partial match, so a typo can never be papered over.
 */
export function deriveAcceptancePaths(files: readonly NamedAcceptanceFile[]): PathDerivation {
	const entries: DerivedPath[] = [];
	const creates: string[] = [];
	const missing: string[] = [];
	for (const file of files) {
		if (file.exists) {
			if (!entries.some((entry) => entry.path === file.path)) entries.push({ path: file.path, basis: "exists" });
		} else if (file.directoryExists) {
			if (!creates.includes(file.path)) creates.push(file.path);
			if (!entries.some((entry) => entry.path === file.path)) entries.push({ path: file.path, basis: "creates" });
		} else if (!missing.includes(file.path)) {
			missing.push(file.path);
		}
	}
	if (missing.length > 0) return { paths: [], entries: [], creates: [], missing, named: files.length };
	return { paths: entries.map((entry) => entry.path), entries, creates, missing, named: files.length };
}

type DeriveEnv = Record<string, string>;

function bin(env: DeriveEnv, key: string, fallback: string): string {
	const value = env[key];
	return value !== undefined && value.trim() !== "" ? value : fallback;
}

/** The environment for every git process the driver runs against a role checkout: replace objects are off, so a `git replace` in the checkout's private git dir cannot make the driver read a decoy instead of the real parent or candidate. */
function noReplaceEnv(env: DeriveEnv): DeriveEnv {
	return { ...env, GIT_NO_REPLACE_OBJECTS: "1" };
}

/** The bead's release-note fragment as the land's notes gate credits it: changelog.d/<last hyphen segment of the bead id>.md (scripts/release-notes.ts resolveBeadFragment). */
export function fragmentPathFor(bead: string): string {
	return `changelog.d/${bead.split("-").at(-1)!}.md`;
}

/** Owned paths from a `paths:` line in the description or `path:` labels. Declared paths are optional. */
export function parseDeclaredPaths(description: string, labels: unknown): string[] {
	const found: string[] = [];
	for (const line of description.split("\n")) {
		const match = /^\s*paths:\s*(.+)$/im.exec(line);
		if (match !== null) {
			for (const part of (match[1] ?? "").split(/[,;\s]+/)) {
				const trimmed = part.trim();
				if (trimmed !== "" && !found.includes(trimmed)) found.push(trimmed);
			}
		}
	}
	const labelList: unknown[] = Array.isArray(labels) ? labels : typeof labels === "string" ? [labels] : [];
	for (const entry of labelList) {
		if (typeof entry !== "string") continue;
		const match = /^path:(.+)$/.exec(entry.trim());
		if (match !== null) {
			const trimmed = (match[1] ?? "").trim();
			if (trimmed !== "" && !found.includes(trimmed)) found.push(trimmed);
		}
	}
	return found;
}

/**
 * Repo-relative files an acceptance box's command names: a test file it runs, a fixture it reads, a changelog
 * fragment, the product file it plants. Only files under the repo's own source roots count, so an absolute path,
 * a URL, an env value or a scratch file under `var/` is never read as something the bead owns. `./tests/x.test.ts`
 * and `tests/x.test.ts` name the same file.
 */
const ACCEPTANCE_ROOT = /(?<![\w.@\/-])(?:\.\/)?((?:src|tests?|scripts|extensions|policy|rules|changelog\.d|docs|bin|assets|fixtures|e2e|skills?)\/)/g;
const ACCEPTANCE_FILE_TAIL = /^[A-Za-z0-9_@+.\/-]+/;
const ACCEPTANCE_PATH_EXT = /\.(?:ts|tsx|js|mjs|cjs|py|sh|json|md|txt|snap|ya?ml)$/;
/** A shell redirection and the token it writes; a box that `rm`s that token in the same command never commits it. */
const ACCEPTANCE_REDIRECT = /(?:^|[\s;|&(])\d?>{1,2}\s*/g;
const ACCEPTANCE_RM = /(?:^|[\s;|&(])rm\s+(?:-[A-Za-z-]+\s+)*([^;|&\n]*)/g;
/** The scratch copies scripts/plant-parent.sh makes and removes on exit (scripts/plant-parent.sh:18-24). */
const ACCEPTANCE_SCRATCH = /\.plant-(?:parent|absent)\.[A-Za-z0-9]+$/;
/**
 * Flags whose value is a test-name filter: a path token inside one is prose, not a file. Only `bun test`'s own flags,
 * with the separator they accept (`-t x`, `-t=x`, `--test-name-pattern x`, `--grep=x`).
 */
const ACCEPTANCE_NAME_FLAG = /(?:^|[\s;|&(])(?:-t|--test-name-pattern|--testNamePattern|--grep)(?:=|\s+)(["']?)/g;
/** The same flag pattern without `g`: `exec` here never carries `lastIndex` between calls (B4). */
const ACCEPTANCE_NAME_FLAG_ONE = /(?:^|[\s;|&(])(?:-t|--test-name-pattern|--testNamePattern|--grep)(?:=|\s+)(["']?)/;

/**
 * Whether the token spanning [start, start+length) lies inside a `-t`/`--test-name-pattern`/`--grep` value. The value
 * runs to its closing quote, or (unquoted) to the next whitespace or shell separator, and ends at the next such flag.
 */
function acceptanceInNameFilter(cmd: string, start: number, length: number): boolean {
	const flag = [...cmd.matchAll(ACCEPTANCE_NAME_FLAG)].filter((candidate) => (candidate.index ?? 0) + candidate[0].length <= start).at(-1);
	if (flag === undefined) return false;
	const from = (flag.index ?? 0) + flag[0].length;
	const body = cmd.slice(from);
	const quote = flag[1] ?? "";
	const closes = quote === "" ? (/[\s;|&)]/.exec(body)?.index ?? body.length) : (body.indexOf(quote) < 0 ? body.length : body.indexOf(quote));
	const next = ACCEPTANCE_NAME_FLAG_ONE.exec(body);
	const end = next === null ? from + closes : Math.min(from + closes, from + (next.index ?? 0));
	return start + length <= end;
}

export function acceptanceNamedPaths(cmd: string): string[] {
	const found: string[] = [];
	for (const match of cmd.matchAll(ACCEPTANCE_ROOT)) {
		const body = match.index + match[0].length;
		// `<rev>:<path>` is a read from another commit (or, after `git -C <dir>`, another repo): never a file this bead writes.
		if (cmd[(match.index ?? 0) - 1] === ":") continue;
		// The path body runs to the first character a path cannot contain (a space, a quote, a `;`). Only the runs
		// that name a file are walked, so a command built from repetition costs one pass, never a backtracking walk.
		const token = ACCEPTANCE_FILE_TAIL.exec(cmd.slice(body))?.[0] ?? "";
		if (!ACCEPTANCE_PATH_EXT.test(token) || acceptanceInNameFilter(cmd, body, token.length)) continue;
		const path = `${match[1] ?? ""}${token}`.replace(/\/{2,}/g, "/");
		if (!found.includes(path)) found.push(path);
	}
	return found;
}

/** Files one command writes through a shell redirection and removes again, any path it `rm`s, or a plant-parent scratch copy: never committed. */
export function acceptanceScratchPaths(cmd: string): Set<string> {
	const removed = new Set<string>();
	for (const rm of cmd.matchAll(ACCEPTANCE_RM)) {
		for (const token of (rm[1] ?? "").split(/[\s"']+/)) {
			const path = token.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
			if (ACCEPTANCE_PATH_EXT.test(path)) removed.add(path);
		}
	}
	// A path the command removes in the same run is a copy (`cp src/a.ts src/tmp.ts … rm src/tmp.ts`), not a shipped file.
	const scratch = new Set<string>(removed);
	for (const redirect of cmd.matchAll(ACCEPTANCE_REDIRECT)) {
		const start = redirect.index + redirect[0].length;
		const token = ACCEPTANCE_FILE_TAIL.exec(cmd.slice(start))?.[0] ?? "";
		if (!ACCEPTANCE_PATH_EXT.test(token)) continue;
		const path = token.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
		if (removed.has(path) || ACCEPTANCE_SCRATCH.test(path)) scratch.add(path);
	}
	return scratch;
}

/** Repo files a box names that no builder has to touch: the planted-run helper, the scratch and preflight helpers, and the shared test harness another box runs against its own module. */
const ACCEPTANCE_HELPER = /^(?:scripts\/plant-parent\.sh|scripts\/kitlib-tmp\.sh|scripts\/commit-preflight\.sh|tests\/cli\/fixture-process\.ts|tests\/cli\/fixture-deadline\.ts)$/;

/**
 * Whether one declared path covers a file, by land's own rule: a `*` anywhere means a prefix up to the star
 * (`prompts/pipeline-builder*.md` covers `prompts/pipeline-builder@v1.md`), otherwise the same path, or a declared
 * directory written with a trailing `/`. Land decides what the candidate may touch, so admit reads paths through this
 * same function or the two disagree.
 */
export function declaredCovers(declared: string, named: string): boolean {
	const star = declared.indexOf("*");
	if (star >= 0) return named.startsWith(declared.slice(0, star));
	return named === declared || (declared.endsWith("/") && named.startsWith(declared));
}

const ACCEPTANCE_PATH_CHARS = /^[A-Za-z0-9_@+.\/-]+$/;

/**
 * Files an acceptance box names that the declared paths do not cover AND the bead must write. A named file that does
 * not exist at the parent is created by the build (a new test, a fixture, its changelog fragment), so it must be
 * declared; a file that already exists at the parent is only read by the box (a neighbouring control running existing
 * tests it does not change), so an undeclared one is admitted. A bead whose own fragment (fragmentPathFor, the same
 * file land credits) a box names declares it even if an earlier build already wrote it. Beads that declare no paths
 * are exempt: their diff paths are reserved after review. ADMITDEFECT1.
 */
export function acceptancePathsUncovered(paths: string[], boxes: readonly AcceptanceBox[], bead: string, existsAtParent: (path: string) => boolean): string[] {
	if (paths.length === 0) return [];
	const fragment = fragmentPathFor(bead);
	const missing: string[] = [];
	for (const box of boxes) {
		const scratch = acceptanceScratchPaths(box.cmd);
		for (const named of acceptanceNamedPaths(box.cmd)) {
			if (ACCEPTANCE_HELPER.test(named) || ACCEPTANCE_SCRATCH.test(named) || scratch.has(named)) continue;
			if (paths.some((declared) => declaredCovers(declared, named))) continue;
			if (named !== fragment && existsAtParent(named)) continue;
			if (!missing.includes(named)) missing.push(named);
		}
	}
	return missing;
}

/** Named files no box-command argument can smuggle a flag or a shell word into: a plain repo-relative path. */
function acceptancePathSafe(path: string): boolean {
	return ACCEPTANCE_PATH_CHARS.test(path) && !path.split("/").some((part) => part === "" || part === "." || part === "..");
}

/**
 * What the parent commit carries at each named path, in ONE `git cat-file --batch-check` (one spawn per bead, not one per
 * file: serve re-checks every pending bead each round): `blob` for a file, `tree` for a directory, null when it is
 * neither or cannot be read. A path that is not plain repo-relative, or a git failure, fails closed (null), so such a
 * bead is refused rather than admitted unproven.
 */
export async function acceptanceObjectsAtParent(env: DeriveEnv, repo: string, parent: string, paths: string[], timeoutS: number): Promise<(path: string) => "blob" | "tree" | null> {
	const kinds = new Map<string, "blob" | "tree" | null>();
	const safe = paths.filter((path) => acceptancePathSafe(path));
	if (safe.length > 0) {
		// argv only, never a shell: each requested name is one line of stdin.
		const batch = await sh([bin(env, "PIPELINE_GIT", "git"), "cat-file", "--batch-check"], { cwd: repo, env: noReplaceEnv(env), timeoutS, stdin: `${safe.map((path) => `${parent}:${path}`).join("\n")}\n` });
		const lines = batch.stdout.split("\n");
		safe.forEach((path, index) => {
			// `<oid> blob|tree <size>` for an object at that path; `<parent>:<path> missing` (or a git error) otherwise.
			const kind = /^\S+ (blob|tree) \d+$/.exec((lines[index] ?? "").trim())?.[1];
			kinds.set(path, batch.rc === 0 && (kind === "blob" || kind === "tree") ? kind : null);
		});
	}
	return (path: string) => kinds.get(path) ?? null;
}

/** Which named files exist at the parent commit, in ONE `git cat-file --batch-check`; kept for callers of the prior signature. */
export async function acceptanceFilesAtParent(env: DeriveEnv, repo: string, parent: string, paths: string[], timeoutS: number): Promise<(path: string) => boolean> {
	const kind = await acceptanceObjectsAtParent(env, repo, parent, paths, timeoutS);
	return (path: string) => kind(path) === "blob";
}

/**
 * The coverage check against the resolved parent commit and the run's own owned paths (a `run --paths` override
 * applies, exactly as it does at land). With no parent, every named file counts as new (fail closed).
 */
export async function acceptanceUncoveredAtParent(env: DeriveEnv, repo: string, bead: string, paths: string[], boxes: readonly AcceptanceBox[], parent: string | null, timeoutS: number): Promise<string[]> {
	if (paths.length === 0) return [];
	if (parent === null) return acceptancePathsUncovered(paths, boxes, bead, () => false);
	const named = new Set<string>();
	for (const box of boxes) for (const path of acceptanceNamedPaths(box.cmd)) named.add(path);
	const kind = await acceptanceObjectsAtParent(env, repo, parent, [...named], timeoutS);
	return acceptancePathsUncovered(paths, boxes, bead, (path) => kind(path) === "blob");
}

/** The directory that would hold a repo-relative path; `.` for a file at the repository root. */
function parentDirectory(path: string): string {
	const at = path.lastIndexOf("/");
	return at <= 0 ? "." : path.slice(0, at);
}

/**
 * DERIVEPATHS1: the owned paths a bead that declares no `paths:` line gets from its own acceptance, read at the parent.
 * Every file an acceptance box names that exists there and lies inside the repository becomes an owned path; a name
 * whose file is absent but whose directory exists is a file the build creates, owned too (`derived(creates)`). A name
 * whose directory is absent either is a typo: the bead is refused naming it, and nothing is derived (all-or-nothing,
 * never a partial match). Tokens are the ones ADMITDEFECT1 already judges, with the same helper and scratch exclusions,
 * so a name that never needs a builder (the plant-parent helper, a copy the box removes) is not an owned path either.
 * A token a box only reads inside a test-name filter, or a `<rev>:<path>` after a git show, is never named.
 */
export async function acceptanceDerivation(env: DeriveEnv, repo: string, boxes: readonly AcceptanceBox[], parent: string | null, timeoutS: number): Promise<PathDerivation> {
	const named: string[] = [];
	for (const box of boxes) {
		const scratch = acceptanceScratchPaths(box.cmd);
		for (const path of acceptanceNamedPaths(box.cmd)) {
			if (ACCEPTANCE_HELPER.test(path) || ACCEPTANCE_SCRATCH.test(path) || scratch.has(path)) continue;
			if (!named.includes(path)) named.push(path);
		}
	}
	const safe = named.filter((path) => acceptancePathSafe(path));
	const directories = [...new Set(safe.map(parentDirectory).filter((dir) => dir !== "." && acceptancePathSafe(dir)))];
	// One batch resolves each safe token as a file and its directory as a tree; an unsafe token (`..`, a doubled slash)
	// is filtered out and so counts as missing, and no parent proves nothing at all: both fail closed, and the refusal
	// names the token.
	const kind = parent === null ? null : await acceptanceObjectsAtParent(env, repo, parent, [...new Set([...safe, ...directories])], timeoutS);
	return deriveAcceptancePaths(named.map((path) => ({
		path,
		exists: kind !== null && acceptancePathSafe(path) && kind(path) === "blob",
		directoryExists: kind !== null && acceptancePathSafe(path) && (parentDirectory(path) === "." || kind(parentDirectory(path)) === "tree"),
	})));
}

/** One tracker row read by the no-paths census; only the fields the derivation judges are required. */
export interface NoPathsCensusRow {
	id?: unknown;
	status?: unknown;
	description?: unknown;
	labels?: unknown;
	acceptance_criteria?: unknown;
}

/** The replayable AC [d] census: open-shaped beads with no `paths:` line, and what their acceptance derives at the parent. */
export interface NoPathsCensus {
	openShaped: number;
	withPaths: number;
	noPaths: number;
	derivable: number;
	creating: number;
	missingDirectory: number;
	nothingNamed: number;
	beads: { id: string; paths: string[]; creates: string[]; missing: string[]; entries: DerivedPath[] }[];
}

/**
 * Read every open-shaped row's acceptance and derive its owned paths at the parent, without mutating the tracker.
 * A replayable census: feed the rows from `br list --json --limit 0 --status all` and the parent commit.
 */
export async function censusNoPathsAcceptance(env: DeriveEnv, repo: string, rows: readonly NoPathsCensusRow[], parent: string | null, timeoutS: number): Promise<NoPathsCensus> {
	const openish = rows.filter((row) => row.status === "open" || row.status === "rework");
	const withPaths = openish.filter((row) => parseDeclaredPaths(typeof row.description === "string" ? row.description : "", row.labels).length > 0);
	const noPathsRows = openish.filter((row) => !withPaths.includes(row));
	const beads: NoPathsCensus["beads"] = [];
	let derivable = 0, creating = 0, missingDirectory = 0, nothingNamed = 0;
	for (const row of noPathsRows) {
		const id = typeof row.id === "string" ? row.id : "";
		const description = typeof row.description === "string" ? row.description : "";
		const acceptanceText = typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "";
		const context = packetContextFromDescription(description);
		const { boxes } = parseAcceptanceSpec(acceptanceText, context.what).build;
		const derivation = await acceptanceDerivation(env, repo, boxes, parent, timeoutS);
		if (derivation.named === 0) nothingNamed += 1;
		else if (derivation.missing.length > 0) missingDirectory += 1;
		else {
			derivable += 1;
			if (derivation.creates.length > 0) creating += 1;
		}
		beads.push({ id, paths: derivation.paths, creates: derivation.creates, missing: derivation.missing, entries: derivation.entries });
	}
	return { openShaped: openish.length, withPaths: withPaths.length, noPaths: noPathsRows.length, derivable, creating, missingDirectory, nothingNamed, beads };
}

/** The admission refusal for a bead whose no-`paths:` acceptance could not be derived, or null when it can admit. */
export function derivationRefusal(paths: readonly string[], derivation: PathDerivation | undefined): string | null {
	if (paths.length > 0 || derivation === undefined) return null;
	if (derivation.named === 0) {
		return "no `paths:` line and the acceptance names no repository file; add the `paths:` line or name a file in the acceptance";
	}
	if (derivation.missing.length > 0) {
		const missing = derivation.missing;
		return `no \`paths:\` line and the acceptance names ${missing.length === 1 ? "a file in a directory that does not exist" : "files in directories that do not exist"} at the parent: ${missing.join(", ")}; fix the name or write the \`paths:\` line`;
	}
	return null;
}
