/**
 * module-ceilings: MODULESIZE1 parent ceilings for the conveyor (CEILINGPACKET1, ompkit-5sa9ln).
 *
 * MODULESIZE1 (ompkit-g3ex2n) refuses a staged source module that is over the
 * 800-line cap and grew past its parent line count, but that refusal fires at
 * the land fresh gate, after review spend. This module gives the driver the
 * two earlier hooks: the builder packet lists each owned over-cap file's
 * parent line count as its ceiling, and the first station after the build
 * refuses a candidate that grew one, before any reviewer spawns.
 *
 * Zero model calls. No home-directory reads. Git access arrives as injected
 * callbacks, so this module stays portable and unit-testable without a repo.
 */

export const MODULE_CEILING_MAX_LINES = 800;

/** A judged source path that exists at the parent with more than MAX lines. */
export interface ModuleCeiling {
	path: string;
	parentLines: number;
}

/** Judged extensions, mirroring scripts/check-staged-module-size.sh. */
const JUDGED_RE = /\.(ts|tsx|js|jsx|mjs|cjs|sh|bash|py)$/;

export function isCeilingJudged(path: string): boolean {
	return JUDGED_RE.test(path);
}

/**
 * Physical source lines, mirroring scripts/module-size-check.ts lineCount:
 * newline-terminated lines match wc -l; a final unterminated line counts once.
 */
export function ceilingLineCount(text: string): number {
	if (text === "") return 0;
	const parts = text.split("\n");
	return parts.length - (text.endsWith("\n") ? 1 : 0);
}

/** One packet sentence per ceiling: the file, its parent count, the net-zero rule. */
export function ceilingSentence(ceiling: ModuleCeiling, max: number = MODULE_CEILING_MAX_LINES): string {
	return `${ceiling.path}: parent ${ceiling.parentLines} lines is the ceiling (over the ${max}-line cap); edits must stay at or below ${ceiling.parentLines} lines (net-zero)`;
}

export function formatModuleCeilings(ceilings: readonly ModuleCeiling[], max: number = MODULE_CEILING_MAX_LINES): string[] {
	return ceilings.map((ceiling) => ceilingSentence(ceiling, max));
}

/** Worst-case sentences for the pre-spend budget probe: every judged owned path over cap with a wide count. */
export function worstCaseCeilingSentences(paths: readonly string[], max: number = MODULE_CEILING_MAX_LINES): string[] {
	return paths.filter(isCeilingJudged).map((path) => ceilingSentence({ path, parentLines: 9999999 }, max));
}

type LineCounts = ReadonlyMap<string, number | null> | Record<string, number | null>;

function lookup(counts: LineCounts, path: string): number | null {
	const found = counts instanceof Map ? counts.get(path) : counts[path];
	return found ?? null;
}

/** Keep the judged owned paths that exist at the parent (non-null count) and are over cap. */
export function ceilingsForOwned(
	ownedPaths: readonly string[],
	parentLines: LineCounts,
	max: number = MODULE_CEILING_MAX_LINES,
): ModuleCeiling[] {
	const out: ModuleCeiling[] = [];
	for (const path of ownedPaths) {
		if (!isCeilingJudged(path)) continue;
		const lines = lookup(parentLines, path);
		if (lines === null || lines <= max) continue;
		out.push({ path, parentLines: lines });
	}
	return out;
}

/** Findings for ceilings the candidate grew past, in MODULESIZE1's own wording. */
export function moduleCeilingFindings(
	ceilings: readonly ModuleCeiling[],
	candidateLines: LineCounts,
	max: number = MODULE_CEILING_MAX_LINES,
): string[] {
	const findings: string[] = [];
	for (const ceiling of ceilings) {
		const lines = lookup(candidateLines, ceiling.path);
		if (lines === null || lines <= ceiling.parentLines) continue;
		findings.push(
			`${ceiling.path}: over the ${max}-line cap and grew from ${ceiling.parentLines} to ${lines} lines (parent ${ceiling.parentLines} is the ceiling)`,
		);
	}
	return findings;
}

/** The pre-review rework reason, or null when every ceiling holds. */
export function moduleCeilingProblem(
	ceilings: readonly ModuleCeiling[],
	candidateLines: LineCounts,
	max: number = MODULE_CEILING_MAX_LINES,
): string | null {
	const findings = moduleCeilingFindings(ceilings, candidateLines, max);
	if (findings.length === 0) return null;
	return `module size grew past the parent ceiling before review: ${findings.join("; ")}; shrink to net-zero or move the logic into a new small file`;
}

/** Read one parent file's contents; null when absent at the parent. Never throws. */
export async function loadParentCeilings(
	ownedPaths: readonly string[],
	readParentFile: (path: string) => Promise<string | null>,
	max: number = MODULE_CEILING_MAX_LINES,
): Promise<ModuleCeiling[]> {
	const counts = new Map<string, number | null>();
	for (const path of ownedPaths) {
		if (!isCeilingJudged(path)) continue;
		let text: string | null = null;
		try {
			text = await readParentFile(path);
		} catch {
			continue;
		}
		counts.set(path, text === null ? null : ceilingLineCount(text));
	}
	return ceilingsForOwned(ownedPaths, counts, max);
}

/** Packet-ready ceiling sentences for owned paths, read through one cat-file callback. */
export async function loadCeilingSentences(
	ownedPaths: readonly string[],
	readParentFile: (path: string) => Promise<string | null>,
	max: number = MODULE_CEILING_MAX_LINES,
): Promise<string[]> {
	return formatModuleCeilings(await loadParentCeilings(ownedPaths, readParentFile, max), max);
}

export interface CeilingGit {
	parent: string;
	candidate: string | null;
	builderCwd: string | null;
	ownedPaths: readonly string[];
	runGit: (cwd: string, args: string[]) => Promise<{ rc: number | null; stdout: string }>;
	max?: number;
}

/**
 * The driver-side early refusal, judged before any reviewer spawns: every
 * owned judged path that exists at the parent over the cap is a ceiling, and
 * a candidate that grew one is rework with the file, parent and candidate
 * counts. Null when no ceiling exists, nothing grew, or the diff is
 * unreadable (other gates own unreadable diffs); never throws on git noise.
 */
export async function moduleCeilingReworkReason(git: CeilingGit): Promise<string | null> {
	if (git.candidate === null || git.builderCwd === null) return null;
	const max = git.max ?? MODULE_CEILING_MAX_LINES;
	const cwd = git.builderCwd;
	const run = (args: string[]): Promise<{ rc: number | null; stdout: string }> => git.runGit(cwd, args);
	const counts = new Map<string, number | null>();
	for (const path of git.ownedPaths) {
		if (!isCeilingJudged(path)) continue;
		let got: { rc: number | null; stdout: string };
		try {
			got = await run(["cat-file", "-p", `${git.parent}:${path}`]);
		} catch {
			continue;
		}
		counts.set(path, got.rc === 0 ? ceilingLineCount(got.stdout) : null);
	}
	const ceilings = ceilingsForOwned(git.ownedPaths, counts, max);
	if (ceilings.length === 0) return null;
	let names: { rc: number | null; stdout: string };
	try {
		names = await run(["diff", "--name-only", "--no-renames", git.parent, git.candidate, "--"]);
	} catch {
		return null;
	}
	if (names.rc !== 0) return null;
	const touched = new Set(names.stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0));
	const candidateCounts = new Map<string, number | null>();
	for (const ceiling of ceilings) {
		if (!touched.has(ceiling.path)) {
			candidateCounts.set(ceiling.path, ceiling.parentLines);
			continue;
		}
		let got: { rc: number | null; stdout: string } | null = null;
		try {
			got = await run(["cat-file", "-p", `${git.candidate}:${ceiling.path}`]);
		} catch {
			got = null;
		}
		candidateCounts.set(ceiling.path, got !== null && got.rc === 0 ? ceilingLineCount(got.stdout) : ceiling.parentLines);
	}
	return moduleCeilingProblem(ceilings, candidateCounts, max);
}
