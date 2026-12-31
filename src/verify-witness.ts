import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellTokenSpans } from "./fleet-guard/scratch.ts";
import { run, type RunResult } from "./kitlib/run.ts";
import type { ApprovalFinding } from "./approval-binding.ts";
import type { WitnessVerdict } from "./verify.ts";

/**
 * WITNESSLOAD1 (ompkit-2csb6y): a module-load or build error is not an
 * assertion. It proves no assertion ran and must stay UNJUDGED rather than
 * count as parent discrimination.
 */
export function parentShowsOnlyLoadFailure(out: string): boolean {
	const text = out.replace(/\x1b\[[0-9;]*m/g, "");
	const loadError = /\bERR_MODULE_NOT_FOUND\b|\bSyntaxError\b/.test(text)
		|| (/test at [^\r\n]*:1:1\b/.test(text) && /'test failed'/.test(text));
	if (!loadError) return false;
	// WITNESSLOAD1 (ompkit-2csb6y): a generic TAP "not ok" file/subtest row is
	// not assertion evidence; only an assertion-specific signal means a test ran.
	const assertionEvidence = /AssertionError|\bERR_ASSERTION\b|error:\s*expect\(|\(fail\)/i.test(text);
	return !assertionEvidence;
}

/**
 * VERIFYWITNESS1 (ompkit-tckkrt.1): Bun prints `N fail` beside
 * `# Unhandled error between tests` for a module-load failure; no assertion
 * ran, so it is UNJUDGED. A real assertion signal beside the marker keeps the
 * failure discriminating.
 */
export function bunModuleLoadFailure(out: string): boolean {
	const text = out.replace(/\x1b\[[0-9;]*m/g, "");
	return /#[ \t]*Unhandled error between tests\b/.test(text)
		&& !/AssertionError|\bERR_ASSERTION\b|error:\s*expect\(|\(fail\)/i.test(text);
}

const TEST_ROOT = /^(?:tests?|spec|__tests__|Tests)\//;
const TEST_BASENAME = /(?:\.test\.|\.spec\.|_test\.|Tests\.)./;
const DOC_ROOT = /^(?:docs|changelog\.d)\//;
const ROOT_DOC = /^(?:README|CHANGELOG|CHANGES|LICENSE|CONTRIBUTING|SECURITY|AGENTS)(?:\.[^/]+)?$/i;
const COMMIT_SHA = /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** A test or documentation path: tests, docs, a changelog fragment, a root doc or any Markdown. */
export function isTestOrDocPath(path: string): boolean {
	const p = path.replace(/^\.\//, "");
	if (TEST_ROOT.test(p) || DOC_ROOT.test(p)) return true;
	if (!p.includes("/") && ROOT_DOC.test(p)) return true;
	const base = p.slice(p.lastIndexOf("/") + 1);
	return TEST_BASENAME.test(base) || /^test_.+\.py$/.test(base) || /\.mdx?$/i.test(p);
}

/** The exported diff is test-only when it changes at least one path and every changed path is a test or doc path. */
export function isTestOnlyDiff(paths: readonly string[]): boolean {
	return paths.length > 0 && paths.every(isTestOrDocPath);
}

function succeeded(result: RunResult): boolean {
	return result.rc === 0 && !result.timed_out && !result.killed && !result.truncated && !result.total_truncated;
}

/** Only leading literal assignments (optionally after `env`) select a reviewed baseline. */
export function witnessBaseline(command: string): string | null {
	const words = shellTokenSpans(command);
	let baseline: string | null = null;
	const take = (word: { start: number; end: number }): boolean => {
		const assignment = command.slice(word.start, word.end);
		if (!assignment.startsWith("PLANT_BASELINE=")) return false;
		const sha = assignment.slice("PLANT_BASELINE=".length);
		if (baseline !== null || !COMMIT_SHA.test(sha)) {
			baseline = "";
			return true;
		}
		baseline = sha.toLowerCase();
		return true;
	};
	let i = 0;
	while (i < words.length && /^[A-Za-z_]\w*=/.test(command.slice(words[i]!.start, words[i]!.end))) {
		take(words[i]!);
		i += 1;
	}
	if (baseline === null && words[i] !== undefined && !words[i]!.quoted && words[i]!.text === "env") {
		i += 1;
		while (i < words.length && /^[A-Za-z_]\w*=/.test(command.slice(words[i]!.start, words[i]!.end))) {
			take(words[i]!);
			i += 1;
		}
	}
	return baseline;
}

/** The close-log marker when a test-only diff skips mixed-tree replay. */
export function testOnlySkipMarker(witness: string, command: string, changed: readonly string[]): string {
	return `${witness} test-only mixed-tree skip ${JSON.stringify(command)}; changed paths are tests/docs (${changed.join(", ")})`;
}

/** The close-log marker when a planted box is judged against the reviewer-approved baseline. */
export function reviewedBaselineMarker(witness: string, baseline: string, command: string, discriminating: boolean): string {
	return `${witness} reviewed baseline ${baseline} ${discriminating ? "DISCRIMINATING" : "VACUOUS"} ${JSON.stringify(command)}`;
}

export interface Witness {
	label: string;
	command: string;
	expected: string;
	bound: boolean;
}

export interface Evidence {
	verdict: WitnessVerdict;
	detail: string;
	rc: number | null;
	hash?: string;
}

export interface WitnessOptions {
	repo: string;
	scratch: string;
	exportCommit: string;
	parent: string | null;
	objects: string;
	shallow: string | undefined;
	gitEnv: Record<string, string>;
	log: string[];
	approve: () => ApprovalFinding | null;
	boundReceipt: (witness: Witness) => Evidence;
	replay: (witness: Witness, dir: string, mode: "parent" | "mixed" | "baseline", ref: string) => Promise<Evidence>;
	replayBaselinePlant: (witness: Witness, baseline: string) => Promise<Evidence>;
}

export type WitnessRefusal = { code: "VACUOUS_WITNESS" | "WITNESS_UNJUDGED"; detail: string } | ApprovalFinding;

/**
 * VERIFYWITNESS1 (ompkit-tckkrt.1): judge every passed planted witness.
 *
 * A test-only diff changes no product source, so its mixed tree equals the candidate tree: the
 * mixed-tree replay is skipped and the observable skip marker is logged. A test-only witness closes
 * only when its parent replay (or reviewer-approved PLANT_BASELINE replay) fails by assertion; a pass
 * at the parent or baseline refuses VACUOUS_WITNESS. An ordinary product change still falls back to
 * the mixed tree for a pending witness. Any bead whose only witnesses stay UNJUDGED is refused
 * WITNESS_UNJUDGED with no tracker act.
 */
export async function replayWitnesses(witnesses: readonly Witness[], options: WitnessOptions): Promise<WitnessRefusal | null> {
	const { repo, scratch, exportCommit, parent, objects, shallow, gitEnv, log } = options;
	const git = (cwd: string, args: string[], deadline_s = 60) => run(["git", "-C", cwd, ...args], { deadline_s, env: gitEnv });
	const diff = parent === null ? null : await git(repo, ["diff", "--no-renames", "--name-status", "-z", parent, exportCommit, "--"]);
	if (diff !== null && !succeeded(diff)) return { code: "WITNESS_UNJUDGED", detail: "could not read the changed paths of the export" };
	const fields = diff === null ? [] : text(diff.stdout).split("\0");
	const changed: Array<{ status: string; path: string }> = [];
	for (let i = 0; i + 1 < fields.length; i += 2) changed.push({ status: fields[i]!, path: fields[i + 1]! });
	const changedPaths = changed.map(({ path }) => path);
	const testOnly = isTestOnlyDiff(changedPaths);
	if (testOnly) log.push(testOnlySkipMarker("export", exportCommit, changedPaths));
	if (witnesses.length === 0) {
		return testOnly ? { code: "WITNESS_UNJUDGED", detail: "the test/documentation-only export has no replayed planted witness; no tracker act ran" } : null;
	}

	const directories = new Map<string, string | null>();
	const checkout = async (ref: string, mode: "parent" | "baseline"): Promise<string | null> => {
		if (directories.has(ref)) return directories.get(ref)!;
		const dir = join(scratch, mode === "parent" ? "parent" : `baseline-${ref}`);
		directories.set(ref, null);
		mkdirSync(dir, { recursive: true });
		const init = await git(dir, ["init", "--quiet", "--template="]);
		if (!succeeded(init)) {
			log.push(`UNJUDGED witness discrimination: ${mode} export init failed rc ${init.rc ?? "null"}`);
			return null;
		}
		try {
			mkdirSync(join(dir, ".git", "objects", "info"), { recursive: true });
			writeFileSync(join(dir, ".git", "objects", "info", "alternates"), `${objects}\n`);
			if (shallow !== undefined && existsSync(shallow)) writeFileSync(join(dir, ".git", "shallow"), readFileSync(shallow));
		} catch (error) {
			log.push(`UNJUDGED witness discrimination: ${mode} export alternates setup failed: ${error instanceof Error ? error.message : String(error)}`);
			return null;
		}
		const checked = await git(dir, ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", ref], 300);
		if (!succeeded(checked)) {
			log.push(`UNJUDGED witness discrimination: ${mode} export checkout of ${ref} failed rc ${checked.rc ?? "null"}`);
			return null;
		}
		if (mode === "parent") log.push(`witness parent exported to ${dir} (detached at ${ref}, first parent of the landed commit)`);
		directories.set(ref, dir);
		return dir;
	};
	const restoreTests = async (dir: string, paths: string[]) => paths.length === 0 || succeeded(await git(dir, ["--literal-pathspecs", "checkout", "--quiet", exportCommit, "--", ...paths], 120));
	const testPaths = changed.filter(({ status, path }) => (status === "A" || status === "M") && isTestOrDocPath(path) && !DOC_ROOT.test(path) && (TEST_ROOT.test(path) || TEST_BASENAME.test(path.slice(path.lastIndexOf("/") + 1))));
	const vacuous: string[] = [];
	const unjudged: string[] = [];
	const pending: Witness[] = [];
	let discriminating = false;
	const record = (w: Witness, evidence: Evidence, phase: string, suffix = "") => {
		const { verdict, detail, rc, hash } = evidence;
		const source = w.bound && phase === "" ? " from its bound receipt" : "";
		log.push(`${w.label} ${phase}${verdict}${source} ${JSON.stringify(w.command)} -> ${detail}${suffix}; rc ${rc ?? "null"}${hash === undefined ? "" : `; output_sha256 ${hash}`}`);
		if (verdict === "DISCRIMINATING") {
			discriminating = true;
			if (phase === "parent replay ") log.push(`${w.label} DISCRIMINATING: fails at the parent, passes at the landed commit`);
		} else if (verdict === "VACUOUS") {
			if (phase.startsWith("baseline")) {
				const base = phase.slice("baseline ".length).trim();
				vacuous.push(`${w.label} baseline VACUOUS: passes at the approved baseline ${base}`);
			} else vacuous.push(`${w.label} ${phase}passes identically`);
		} else {
			unjudged.push(`${w.label} ${phase}${detail}`);
		}
	};
	for (const w of witnesses) {
		const baseline = testOnly ? witnessBaseline(w.command) : null;
		if (baseline === "") {
			unjudged.push(`${w.label} PLANT_BASELINE must name one full literal commit SHA`);
			continue;
		}
		if (baseline !== null) {
			const refusal = options.approve();
			if (refusal !== null) return refusal;
			const resolved = await git(repo, ["rev-parse", "--verify", "--quiet", `${baseline}^{commit}`]);
			if (!succeeded(resolved) || text(resolved.stdout).trim() !== baseline) {
				unjudged.push(`${w.label} reviewed baseline ${baseline} is not a readable commit`);
				continue;
			}
			log.push(`${w.label} reviewed baseline ${baseline}`);
		}
		if (w.bound) {
			const evidence = baseline === null ? options.boundReceipt(w) : await options.replayBaselinePlant(w, baseline);
			record(w, evidence, baseline === null ? "" : `baseline ${baseline} `);
			continue;
		}
		const ref = baseline ?? parent;
		if (ref === null) {
			unjudged.push(`${w.label} the pre-change parent could not be resolved`);
			continue;
		}
		const mode = baseline === null ? "parent" : "baseline";
		const dir = await checkout(ref, mode);
		if (dir === null) {
			unjudged.push(`${w.label} ${mode} export ${ref} unavailable`);
			continue;
		}
		// A new test has no body in the reference tree. Supply only missing test inputs;
		// keep any reference version of a test, and never replace its product files.
		if (testOnly && !await restoreTests(dir, testPaths.filter(({ path }) => !lstatSync(join(dir, path), { throwIfNoEntry: false })).map(({ path }) => path))) {
			unjudged.push(`${w.label} could not materialize missing tests at ${mode} ${ref}`);
			continue;
		}
		const evidence = await options.replay(w, dir, mode, ref);
		const phase = mode === "parent" ? "parent replay " : `baseline ${ref} `;
		if (!testOnly && evidence.verdict === "UNJUDGED") {
			log.push(`${w.label} ${phase}UNJUDGED ${JSON.stringify(w.command)} -> ${evidence.detail}; rc ${evidence.rc ?? "null"}${evidence.hash === undefined ? "" : `; output_sha256 ${evidence.hash}`}`);
			pending.push(w);
		} else record(w, evidence, phase);
	}
	if (pending.length > 0 && parent !== null) {
		const paths = testPaths.filter(({ path }) => path.startsWith("tests/")).map(({ path }) => path);
		const dir = directories.get(parent)!;
		const ready = paths.length > 0 && await restoreTests(dir, paths);
		for (const w of pending) {
			const evidence: Evidence = ready ? await options.replay(w, dir, "mixed", parent) : { verdict: "UNJUDGED", detail: "no usable changed tests for the mixed tree", rc: null };
			record(w, evidence, "mixed-tree replay ", `; tests ${paths.join(", ")}`);
		}
	}
	if (vacuous.length > 0) return { code: "VACUOUS_WITNESS", detail: vacuous.join("; ") };
	if (!discriminating || (testOnly && unjudged.length > 0)) return { code: "WITNESS_UNJUDGED", detail: unjudged.join("; ") };
	if (unjudged.length > 0) log.push(`WITNESS_UNJUDGED: ${unjudged.join("; ")}`);
	return null;
}
