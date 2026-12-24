import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { copyTreeSync } from "./kitlib/copy.ts";
import { runSync, type RunResult } from "./kitlib/run.ts";

/** The only Annus source revision this local build consumer may build. */
export const ANNUS_PINNED_SOURCE = "8f89afeff6bc3397b7e5ace06e66b87a6976a673";
export const UNPINNED_SOURCE = "UNPINNED_SOURCE";
export const EMPTY_DIST = "EMPTY_DIST";

export type AnnusBuildRefusalCode = typeof UNPINNED_SOURCE | typeof EMPTY_DIST;

/** A named refusal: the caller can branch on `code` without parsing prose. */
export class AnnusBuildRefusal extends Error {
	constructor(readonly code: AnnusBuildRefusalCode, message: string) {
		super(`${code}: ${message}`);
		this.name = "AnnusBuildRefusal";
	}
}

export interface AnnusCommandResult {
	readonly rc: number;
	readonly timed_out?: boolean;
	readonly stderr?: Uint8Array | string;
}

export type AnnusCommandRunner = (
	argv: readonly string[],
	options: { readonly cwd: string; readonly deadline_s: number },
) => AnnusCommandResult;

export interface AnnusLocalBuildOptions {
	/** Local checkout or exported tree holding the pinned Annus source. */
	readonly sourceDir: string;
	/** The source revision to build. Omit to read the checkout's current git HEAD. */
	readonly sourceCommit?: string;
	/** Directory that receives the static build output. */
	readonly distDir: string;
	/** Injectable command runner; production uses bounded kitlib runSync. */
	readonly runCommand?: AnnusCommandRunner;
}

export interface AnnusLocalBuildResult {
	readonly sourceCommit: string;
	readonly distDir: string;
	/** Absolute path of the root entry page, `dist/index.html`. */
	readonly entry: string;
	/** Sorted relative paths of every regular file in the dist. */
	readonly files: readonly string[];
}

const INSTALL_DEADLINE_S = 600;
const BUILD_DEADLINE_S = 1800;

function defaultRun(argv: readonly string[], options: { readonly cwd: string; readonly deadline_s: number }): RunResult {
	return runSync(argv, options);
}

function decode(value: Uint8Array | string | undefined): string {
	if (value === undefined) return "";
	return typeof value === "string" ? value : new TextDecoder().decode(value);
}

function gitHead(sourceDir: string, run: AnnusCommandRunner): string {
	const result = run(["git", "-C", sourceDir, "rev-parse", "HEAD"], { cwd: sourceDir, deadline_s: 30 });
	if (result.rc !== 0) return "";
	return decode(result.stdout).trim();
}

/** Reject any source revision other than the pinned Annus commit, before building anything. */
export function assertAnnusPinnedSource(sourceDir: string, sourceCommit?: string, run: AnnusCommandRunner = defaultRun): string {
	const declared = sourceCommit ?? gitHead(sourceDir, run);
	if (declared !== ANNUS_PINNED_SOURCE) {
		throw new AnnusBuildRefusal(UNPINNED_SOURCE,
			`refusing to build unpinned Annus source ${JSON.stringify(declared)}; pinned source is ${ANNUS_PINNED_SOURCE}`);
	}
	if (existsSync(join(sourceDir, ".git"))) {
		const actual = gitHead(sourceDir, run);
		if (actual !== ANNUS_PINNED_SOURCE) {
			throw new AnnusBuildRefusal(UNPINNED_SOURCE,
				`checkout at ${sourceDir} is at ${JSON.stringify(actual)}, not pinned source ${ANNUS_PINNED_SOURCE}`);
		}
	}
	return declared;
}

function collectFiles(root: string, dir: string, found: string[]): void {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const stats = lstatSync(full);
		if (stats.isDirectory()) collectFiles(root, full, found);
		else if (stats.isFile()) found.push(full.slice(root.length + 1).split("\\").join("/"));
	}
}

function isNonEmptyRegularFile(path: string): boolean {
	try {
		const stats = statSync(path);
		return stats.isFile() && stats.size > 0;
	} catch {
		return false;
	}
}

function promoteStaticOutput(sourceDir: string, distDir: string): void {
	const nextOut = join(sourceDir, "out");
	if (!existsSync(nextOut) || resolve(nextOut) === resolve(distDir)) return;
	if (existsSync(distDir)) return;
	copyTreeSync(nextOut, distDir);
}

/** Build the pinned Annus static site locally and require a nonempty dist with a root entry page. */
export function buildAnnusLocal(options: AnnusLocalBuildOptions): AnnusLocalBuildResult {
	const sourceDir = resolve(options.sourceDir);
	const distDir = resolve(options.distDir);
	const run = options.runCommand ?? defaultRun;
	const sourceCommit = assertAnnusPinnedSource(sourceDir, options.sourceCommit, run);

	const install = run(["bun", "install", "--frozen-lockfile"], { cwd: sourceDir, deadline_s: INSTALL_DEADLINE_S });
	if (install.timed_out || install.rc !== 0) {
		throw new AnnusBuildRefusal(EMPTY_DIST,
			`Annus dependency install failed (rc=${install.rc}${install.timed_out ? ", timed out" : ""}): ${decode(install.stderr).trim()}`);
	}
	const built = run(["bun", "run", "build"], { cwd: sourceDir, deadline_s: BUILD_DEADLINE_S });
	if (built.timed_out || built.rc !== 0) {
		throw new AnnusBuildRefusal(EMPTY_DIST,
			`Annus local build failed (rc=${built.rc}${built.timed_out ? ", timed out" : ""}): ${decode(built.stderr).trim()}`);
	}
	promoteStaticOutput(sourceDir, distDir);

	const files: string[] = [];
	if (existsSync(distDir) && lstatSync(distDir).isDirectory()) collectFiles(distDir, distDir, files);
	files.sort();
	const entry = join(distDir, "index.html");
	if (files.length === 0) {
		throw new AnnusBuildRefusal(EMPTY_DIST, `Annus build produced an empty dist at ${distDir}`);
	}
	if (!isNonEmptyRegularFile(entry)) {
		throw new AnnusBuildRefusal(EMPTY_DIST, `Annus build produced no nonempty root entry page at ${entry}`);
	}
	return { sourceCommit, distDir, entry, files };
}
