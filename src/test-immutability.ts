/**
 * TESTIMMUT1 (ompkit-3yr0t): a candidate may not pass by editing the test that would have caught it.
 * Before review, each pre-existing test file the candidate modified runs in its parent version against the
 * candidate's source in the parent-role checkout. FAIL and UNKNOWN ride in the reviewer packet and rework;
 * a FAIL waived by the bead's EXISTING TESTS THAT PIN THIS paragraph or a Test-Change trailer records
 * APPROVAL_REQUIRED (the separate non-author approval stays deferred to GATEAPPROVE1).
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { isTestPath } from "./acceptance-grammar.ts";
import { FORBIDDEN_READS } from "./bead-packet.ts";
import type { BeadAcceptance, Env, PipelineLedger } from "./bead-pipeline.ts";

export const TEST_IMMUTABILITY_PATH_MAX = 160;
export const TEST_IMMUTABILITY_FAIL_PREFIX = "TEST_IMMUTABILITY: FAIL ";
export const TEST_IMMUTABILITY_UNKNOWN_PREFIX = "TEST_IMMUTABILITY: UNKNOWN ";
const TEST_IMMUTABILITY_WORST_PATH = "x".repeat(TEST_IMMUTABILITY_PATH_MAX);
const TEST_IMMUTABILITY_WORST_APPROVAL = `APPROVAL_REQUIRED: separate non-author approval of ${TEST_IMMUTABILITY_WORST_PATH} (AGENTS.md rule 2)`;
export const TEST_IMMUTABILITY_WORST_TAIL: readonly string[] = [
	`${TEST_IMMUTABILITY_FAIL_PREFIX}${TEST_IMMUTABILITY_WORST_PATH}`,
	`${TEST_IMMUTABILITY_UNKNOWN_PREFIX}${TEST_IMMUTABILITY_WORST_PATH}`,
	TEST_IMMUTABILITY_WORST_APPROVAL,
];
/** Worst reviewer-packet tail for up to `maxFiles` modified pre-existing test files: PASS plus every approval line. */
export function testImmutabilityWorstTail(maxFiles: number): readonly string[] {
	return ["TEST_IMMUTABILITY: PASS", ...Array.from({ length: Math.max(0, maxFiles) }, () => TEST_IMMUTABILITY_WORST_APPROVAL)];
}
/** Count owned paths that can be modified test files, the most a candidate in this bead can change before review. */
export function immutabilityCandidateCount(paths: readonly string[]): number {
	let count = 0;
	for (const path of paths) if (isTestPath(path) || immutabilityTestKind(path) !== null) count += 1;
	return count;
}

export type ImmutabilityRunner = "bun" | "sh" | "python" | "unknown";

export interface ImmutabilityRun {
	rc: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

export interface TestImmutabilityDeps {
	runGit(env: Env, cwd: string, args: string[], timeoutS: number): Promise<ImmutabilityRun>;
	shSpawn(argv: string[], opts: { cwd: string; env: Env; timeoutS: number }, what: string): Promise<ImmutabilityRun>;
	prepareParentCheckout(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<{ path: string }>;
	event(line: string): void;
	refuse(code: string, message: string): Error;
}

/** The lines from the `EXISTING TESTS THAT PIN THIS` heading to the next blank line, or empty when absent. */
export function declaredTestChangesFromDescription(description: string): string[] {
	const lines = description.split(/\r?\n/);
	const start = lines.findIndex((line) => /^\s*EXISTING TESTS THAT PIN THIS\b/.test(line));
	if (start < 0) return [];
	const out: string[] = [];
	for (let i = start; i < lines.length; i += 1) {
		const line = lines[i] ?? "";
		if (line.trim() === "") break;
		out.push(line);
	}
	return out;
}

/** Whether a shell test-shaped path is actually a helper/fixture harness, never a runnable test. */
function isShellHarness(path: string, base: string): boolean {
	if (base.endsWith(".lib.sh") || base.endsWith(".fixture.sh") || base.endsWith(".fixtures.sh")) return true;
	return path.split("/").slice(0, -1).some((segment) => segment === "lib" || segment === "fixtures");
}

/** The runner a modified pre-existing test file selects, or "unknown" for any other isTestPath test shape. */
export function immutabilityTestKind(path: string): ImmutabilityRunner | null {
	const base = path.slice(path.lastIndexOf("/") + 1);
	if (base.endsWith(".test.ts")) return "bun";
	if (base.endsWith(".test.sh")) return "sh";
	if (base.endsWith("_test.py")) return "python";
	if (path.startsWith("tests/") && base.endsWith(".sh") && !isShellHarness(path, base)) return "sh";
	if (!isTestPath(path)) return null;
	const testNamed = base.includes(".test.") || base.includes(".spec.") || base.includes("_test.") || base.includes("Tests.") || /^test_.+\.py$/.test(base);
	if (path.startsWith("tests/") && !testNamed) return null;
	if (isShellHarness(path, base)) return null;
	return "unknown";
}

function executableFile(path: string): boolean {
	try {
		const st = statSync(path);
		return st.isFile() && (st.mode & 0o111) !== 0;
	} catch {
		return false;
	}
}

function runnerName(env: Env, key: string, fallback: string): string {
	const value = env[key];
	return value !== undefined && value.trim() !== "" ? value : fallback;
}

function findRunnerOnPath(env: Env, name: string): string | null {
	for (const dir of (env["PATH"] ?? "").split(":")) {
		if (dir.trim() === "") continue;
		const candidate = join(dir, name);
		if (executableFile(candidate)) return candidate;
	}
	return null;
}

function runnerInstalled(env: Env, runner: string): boolean {
	return runner.includes("/") ? executableFile(runner) : findRunnerOnPath(env, runner) !== null;
}

function immutabilityRunnerArgv(kind: Exclude<ImmutabilityRunner, "unknown">, file: string, env: Env): string[] | null {
	const runner = kind === "bun" ? runnerName(env, "PIPELINE_BUN", "bun") : kind === "python" ? runnerName(env, "PIPELINE_PYTHON", "python3") : "sh";
	if (!runnerInstalled(env, runner)) return null;
	const target = file.startsWith("./") ? file : `./${file}`;
	if (kind === "bun") return [runner, "test", target];
	if (kind === "python") return [runner, "-B", target];
	return ["sh", target];
}

function isPathBoundary(ch: string): boolean {
	return ch === "" || /[\s,;:`'"()[\]{}<>]/.test(ch);
}

/** Whether the bead's `EXISTING TESTS THAT PIN THIS` paragraph names this exact path. */
export function declaredNamesFile(declared: readonly string[] | undefined, file: string): boolean {
	if (declared === undefined || file === "") return false;
	for (const line of declared) {
		let idx = line.indexOf(file);
		while (idx >= 0) {
			const before = idx === 0 ? "" : (line[idx - 1] ?? "");
			const after = idx + file.length >= line.length ? "" : (line[idx + file.length] ?? "");
			if (isPathBoundary(before) && isPathBoundary(after)) return true;
			idx = line.indexOf(file, idx + 1);
		}
	}
	return false;
}

/** The commit's final trailer block: the last paragraph, only when every line is a `Key: value` trailer. */
function trailerBlockLines(message: string): string[] {
	const lines = message.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
	let end = lines.length;
	while (end > 0 && (lines[end - 1] ?? "").trim() === "") end -= 1;
	let start = end;
	while (start > 0 && (lines[start - 1] ?? "").trim() !== "") start -= 1;
	const block = lines.slice(start, end);
	if (block.length === 0) return [];
	return block.every((line) => /^[A-Za-z][A-Za-z0-9-]*:\s*.+$/.test(line)) ? block : [];
}

/** Whether the commit's trailer block carries `Test-Change: <file> <assertion>` or `Test-Change: <file>: <assertion>`. */
export function testChangeTrailerNamesFile(message: string, file: string): boolean {
	for (const line of trailerBlockLines(message)) {
		const match = /^Test-Change:\s*(.+?)\s*$/.exec(line);
		if (match === null) continue;
		const rest = match[1] ?? "";
		if (!rest.startsWith(file)) continue;
		const after = rest.slice(file.length);
		if (after === "") continue;
		let assertion: string;
		if (after.startsWith(":")) assertion = after.slice(1).trim();
		else if (/^\s/.test(after)) assertion = after.trim();
		else continue;
		if (assertion !== "") return true;
	}
	return false;
}

/** Clip a path for a reviewer-packet line; a clipped path carrying a FORBIDDEN_READS needle is dropped. */
function clippedImmutabilityPath(file: string): string {
	const clipped = file.slice(0, TEST_IMMUTABILITY_PATH_MAX);
	const lower = clipped.toLowerCase();
	for (const needle of FORBIDDEN_READS) if (lower.includes(needle)) return "";
	return clipped;
}

function failLineFor(file: string): string {
	const safe = clippedImmutabilityPath(file);
	return safe === "" ? "TEST_IMMUTABILITY: FAIL" : `${TEST_IMMUTABILITY_FAIL_PREFIX}${safe}`;
}

function unknownLineFor(file: string): string {
	const safe = clippedImmutabilityPath(file);
	return safe === "" ? "TEST_IMMUTABILITY: UNKNOWN" : `${TEST_IMMUTABILITY_UNKNOWN_PREFIX}${safe}`;
}

function approvalLineFor(file: string): string {
	const safe = clippedImmutabilityPath(file);
	return safe === ""
		? "APPROVAL_REQUIRED: separate non-author approval of a changed test file (AGENTS.md rule 2)"
		: `APPROVAL_REQUIRED: separate non-author approval of ${safe} (AGENTS.md rule 2)`;
}

/**
 * Run modified pre-existing test files in their parent version against the candidate's source in the parent-role
 * checkout. Every modified test file is reported: unwaived FAIL and UNKNOWN lines rework; waived FAILs record
 * APPROVAL_REQUIRED; all clean files report PASS; a parent with no test files reports NOT_APPLICABLE.
 */
export async function testImmutabilityProblemFor(
	ledger: PipelineLedger,
	env: Env,
	_acceptance: BeadAcceptance,
	timeoutS: number,
	declared: readonly string[] | undefined,
	deps: TestImmutabilityDeps,
): Promise<{ lines: string[]; rework: string | null }> {
	const builder = ledger.checkouts.find((entry) => entry.role === "builder");
	const candidate = ledger.shas.candidate;
	if (builder === undefined || candidate === null || candidate === "") {
		deps.event("TEST_IMMUTABILITY: NOT_APPLICABLE");
		return { lines: ["TEST_IMMUTABILITY: NOT_APPLICABLE"], rework: null };
	}
	const names = await deps.runGit(env, builder.path, ["diff", "--name-only", "--no-renames", "--diff-filter=MD", ledger.parent, candidate, "--"], timeoutS);
	if (names.rc !== 0) {
		throw deps.refuse("BLOCKED:test-immutability", `the candidate's modified test paths could not be listed (rc ${String(names.rc)}): ${names.stderr.slice(0, 160)}`);
	}
	const judged = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean).filter((path) => immutabilityTestKind(path) !== null);
	const tree = await deps.runGit(env, builder.path, ["ls-tree", "-r", "--name-only", ledger.parent], timeoutS);
	if (tree.rc !== 0) {
		throw deps.refuse("BLOCKED:test-immutability", `the parent tree's test files could not be listed (rc ${String(tree.rc)}): ${tree.stderr.slice(0, 160)}`);
	}
	if (judged.length === 0) {
		const parentHasTests = tree.stdout.split("\n").map((line) => line.trim()).filter(Boolean).some((path) => immutabilityTestKind(path) !== null);
		const line = parentHasTests ? "TEST_IMMUTABILITY: PASS" : "TEST_IMMUTABILITY: NOT_APPLICABLE";
		deps.event(line);
		return { lines: [line], rework: null };
	}
	const message = await deps.runGit(env, builder.path, ["log", "-1", "--format=%B", candidate], timeoutS);
	const commitMessage = message.rc === 0 ? message.stdout : "";
	const at = await deps.prepareParentCheckout(ledger, env, timeoutS);
	try {
		let fetched = await deps.runGit(env, at.path, ["fetch", "--no-tags", "--quiet", builder.path, candidate], timeoutS);
		if (fetched.rc !== 0) fetched = await deps.runGit(env, at.path, ["fetch", "--no-tags", "--quiet", builder.path, "HEAD"], timeoutS);
		if (fetched.rc !== 0) {
			throw deps.refuse("BLOCKED:test-immutability", `the candidate ${candidate.slice(0, 12)} could not be fetched into the parent checkout (rc ${String(fetched.rc)}): ${fetched.stderr.slice(0, 160)}`);
		}
		const reset = await deps.runGit(env, at.path, ["reset", "--hard", "-q", candidate], timeoutS);
		const cleaned = reset.rc === 0 ? await deps.runGit(env, at.path, ["clean", "-fdq"], timeoutS) : reset;
		if (cleaned.rc !== 0) {
			throw deps.refuse("BLOCKED:test-immutability", `the parent checkout could not take the candidate ${candidate.slice(0, 12)} (rc ${String(cleaned.rc)}): ${cleaned.stderr.slice(0, 160)}`);
		}
		for (const file of judged) {
			const restored = await deps.runGit(env, at.path, ["--literal-pathspecs", "checkout", ledger.parent, "--", file], timeoutS);
			if (restored.rc !== 0) {
				throw deps.refuse("BLOCKED:test-immutability", `the parent version of ${file} could not be restored (rc ${String(restored.rc)}): ${restored.stderr.slice(0, 160)}`);
			}
		}
		const outcomes: { file: string; outcome: "PASS" | "FAIL" | "UNKNOWN"; waived: boolean }[] = [];
		for (const file of judged) {
			const kind = immutabilityTestKind(file);
			let outcome: "PASS" | "FAIL" | "UNKNOWN" = "UNKNOWN";
			if (kind !== null && kind !== "unknown") {
				const argv = immutabilityRunnerArgv(kind, file, env);
				if (argv !== null) {
					const ran = await deps.shSpawn(argv, { cwd: at.path, env, timeoutS }, `test immutability check of ${file} against candidate ${candidate.slice(0, 12)}`);
					if (!ran.timedOut) outcome = ran.rc === 0 ? "PASS" : "FAIL";
				}
			}
			const waived = outcome === "FAIL" && (declaredNamesFile(declared, file) || testChangeTrailerNamesFile(commitMessage, file));
			outcomes.push({ file, outcome, waived });
		}
		const blockingLines: string[] = [];
		const approvalLines: string[] = [];
		for (const entry of outcomes) {
			if (entry.outcome === "FAIL" && !entry.waived) blockingLines.push(failLineFor(entry.file));
			else if (entry.outcome === "UNKNOWN") blockingLines.push(unknownLineFor(entry.file));
			else if (entry.outcome === "FAIL" && entry.waived) approvalLines.push(approvalLineFor(entry.file));
		}
		const unwaivedFail = outcomes.find((entry) => entry.outcome === "FAIL" && !entry.waived);
		const unknown = outcomes.find((entry) => entry.outcome === "UNKNOWN");
		if (unwaivedFail !== undefined || unknown !== undefined) {
			const lines = [...blockingLines, ...approvalLines];
			for (const line of lines) deps.event(line);
			const rework = unwaivedFail !== undefined
				? `TEST_IMMUTABILITY: FAIL ${unwaivedFail.file}: the parent version of this test no longer passes against the candidate's source; a changed pre-existing test needs GATEAPPROVE1's separate approval (name it in EXISTING TESTS THAT PIN THIS or add a Test-Change: <file> <original assertion> trailer)`.slice(0, 1200)
				: `TEST_IMMUTABILITY: UNKNOWN ${unknown!.file}: the parent version of this modified test file could not be run (unclassified test name, missing runner or timeout); it cannot land unreported`.slice(0, 1200);
			return { lines, rework };
		}
		if (approvalLines.length > 0) {
			const lines = ["TEST_IMMUTABILITY: PASS", ...approvalLines];
			for (const line of lines) deps.event(line);
			return { lines, rework: null };
		}
		deps.event("TEST_IMMUTABILITY: PASS");
		return { lines: ["TEST_IMMUTABILITY: PASS"], rework: null };
	} finally {
		await deps.runGit(env, at.path, ["reset", "--hard", "-q", ledger.parent], timeoutS);
		await deps.runGit(env, at.path, ["clean", "-fdq"], timeoutS);
	}
}
