#!/usr/bin/env bun
/**
 * base-red.ts — BASERED1 (ompkit-mcbyb): the pre-push fresh gate refuses a candidate only for an
 * affected test the CANDIDATE turned red.
 *
 * One suite already red on main holds every unrelated candidate whose affected set reaches it
 * (RELEASE_ROLE_DRIFT: tests/cli/release-verdict-reuse.test.sh fails 4 pass / 10 fail identically on
 * the unmodified tip, because `br` is not on the qualification PATH). The runner marks that suite
 * affected for anything whose graph reaches it, so the push dies for a cause the candidate did not
 * create. Before refusing, each failing affected test is re-run on an exact export of the base
 * commit:
 *   - the base completes with status 0  -> TURNED_RED: the candidate turned a green suite red, refuse.
 *   - the base completes with status != 0 -> BASE_RED: already red there, name it, do not refuse.
 *   - the base cannot be evaluated (no export, no file at base, no completed run, a status that is
 *     not an integer) -> BASE_UNKNOWN: refuse. An unreadable base is never a BASE_RED excuse.
 *
 * Usage:
 *   bun scripts/base-red.ts --repo REPO --base SHA --work-dir DIR --failing-file LIST [--base-dir DIR]
 *
 * `--failing-file` is one failing test path per line, relative to the export root. `--base-dir`
 * reuses an already-extracted base tree; otherwise the base archive is extracted under
 * `--work-dir/tree` (the work dir must live inside the repository so the suites' relative imports
 * still resolve).
 *
 * Output, one line per failing test, then a summary:
 *   BASE_RED <path> base_rc=<n> candidate_rc=<n>
 *   TURNED_RED <path> base_rc=<n> candidate_rc=<n>
 *   BASE_UNKNOWN <path> reason=<token>
 *   BASERED-SUMMARY named=<n> turned=<n> unknown=<n> verdict=<ALLOW|TURNED_RED|BASE_UNKNOWN>
 * Exit 0 only when verdict=ALLOW (every failing test is already red at the base).
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { runSync, type RunResult } from "../src/kitlib/run.ts";

export type BaseRedVerdict = "BASE_RED" | "TURNED_RED" | "BASE_UNKNOWN";

/** What re-running one failing test on the base export produced: a completed run, or why it cannot be judged. */
export type BaseRunOutcome = { status: "ran"; rc: number } | { status: "unavailable"; reason: string };

export interface BaseRedRow {
	path: string;
	verdict: BaseRedVerdict;
	baseRc?: number;
	candidateRc?: number;
	reason?: string;
}

export interface BaseRedSummary {
	named: string[];
	turnedRed: string[];
	baseUnknown: string[];
	/** ALLOW only when every failing test is already red at the base. */
	verdict: "ALLOW" | "TURNED_RED" | "BASE_UNKNOWN";
}

/**
 * Classify one failing test by what the base did with it. An outcome that is not a completed run with
 * an integer status is BASE_UNKNOWN, never BASE_RED: a base the gate could not read must refuse the
 * push rather than excuse it.
 */
export function classifyOutcome(path: string, outcome: BaseRunOutcome, candidateRc = 1): BaseRedRow {
	if (outcome.status !== "ran") return { path, verdict: "BASE_UNKNOWN", reason: outcome.reason || "unavailable" };
	if (!Number.isInteger(outcome.rc)) return { path, verdict: "BASE_UNKNOWN", reason: "base_status_not_integer" };
	return outcome.rc === 0
		? { path, verdict: "TURNED_RED", baseRc: 0, candidateRc }
		: { path, verdict: "BASE_RED", baseRc: outcome.rc, candidateRc };
}

export function classifyBaseRed(
	failing: readonly string[],
	runAtBase: (path: string) => BaseRunOutcome,
	candidateRcFor: (path: string) => number = () => 1,
): BaseRedRow[] {
	return failing.map((path) => classifyOutcome(path, runAtBase(path), candidateRcFor(path)));
}

/**
 * ALLOW only when nothing was turned red and nothing is unjudged. TURNED_RED outranks BASE_UNKNOWN
 * because it names a definite regression the candidate introduced, which an unreadable sibling must
 * not hide behind; both refuse, and both name every path they found.
 */
export function summarize(rows: readonly BaseRedRow[]): BaseRedSummary {
	const named: string[] = [];
	const turnedRed: string[] = [];
	const baseUnknown: string[] = [];
	for (const row of rows) {
		if (row.verdict === "BASE_RED") named.push(row.path);
		else if (row.verdict === "TURNED_RED") turnedRed.push(row.path);
		else baseUnknown.push(row.path);
	}
	const verdict = turnedRed.length > 0 ? "TURNED_RED" : baseUnknown.length > 0 ? "BASE_UNKNOWN" : "ALLOW";
	return { named, turnedRed, baseUnknown, verdict };
}

/** The exact runner the gate uses for a path (suite-metrics stage: bun test / sh FILE / python3 FILE). */
export function runnerFor(path: string): readonly string[] | null {
	if (path.endsWith(".py")) return ["python3", "-B", path];
	if (path.endsWith(".ts") || path.endsWith(".tsx") || path.endsWith(".js") || path.endsWith(".mjs") || path.endsWith(".cjs")) {
		return ["bun", "--config=/dev/null", "test", "--timeout=120000", "./" + path];
	}
	if (path.endsWith(".sh") || path.endsWith(".bash")) return ["sh", path];
	return null;
}

const ARCHIVE_TIMEOUT_S = 300;
const TEST_TIMEOUT_S = 300;
const OUTPUT_CAP = 1 << 20;

export interface ExportResult {
	ok: boolean;
	reason?: string;
}

/**
 * Export one commit's tree into `dir` with `git archive --output` fed to `tar`, never a shell string:
 * the write is the same exact-commit export the pre-push adapter makes, and no variable reaches a
 * shell's `-c` argument.
 */
export function exportBaseTree(repo: string, base: string, dir: string): ExportResult {
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const tarball = join(dirname(dir), "base.tar");
	rmSync(tarball, { force: true });
	let archived: RunResult;
	try {
		archived = runSync(["git", "-C", repo, "archive", "--format=tar", "--output=" + tarball, base], {
			deadline_s: ARCHIVE_TIMEOUT_S,
			max_output_bytes: OUTPUT_CAP,
		});
	} catch {
		return { ok: false, reason: "archive_spawn_failed" };
	}
	if (archived.timed_out) return { ok: false, reason: "archive_timeout" };
	if (typeof archived.rc !== "number") return { ok: false, reason: "archive_no_status" };
	if (archived.rc !== 0) return { ok: false, reason: "git_archive_failed" };
	let extracted: RunResult;
	try {
		extracted = runSync(["tar", "-xf", tarball, "-C", dir], {
			deadline_s: ARCHIVE_TIMEOUT_S,
			max_output_bytes: OUTPUT_CAP,
		});
	} catch {
		return { ok: false, reason: "extract_spawn_failed" };
	}
	if (extracted.timed_out) return { ok: false, reason: "extract_timeout" };
	if (typeof extracted.rc !== "number") return { ok: false, reason: "extract_no_status" };
	if (extracted.rc !== 0) return { ok: false, reason: "tar_failed" };
	rmSync(tarball, { force: true });
	return { ok: true };
}

/** The base export's own environment: the caller's, minus the authority selectors the gate refuses. */
export function baseEnv(baseDir: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined) continue;
		if (key === "GIT_DIR" || key === "GIT_WORK_TREE" || key === "BEADS_DB") continue;
		env[key] = value;
	}
	env.BUN_CONFIG_FILE = "/dev/null";
	env.OMP_KIT_TEST_WORKERS = "1";
	env.TMPDIR = join(baseDir, "var", "agent-tmp");
	return env;
}

export function runBaseTest(baseDir: string, path: string, env: Record<string, string>): BaseRunOutcome {
	if (!existsSync(join(baseDir, path))) return { status: "unavailable", reason: "missing_at_base" };
	const argv = runnerFor(path);
	if (argv === null) return { status: "unavailable", reason: "unknown_runner" };
	let result: RunResult;
	try {
		result = runSync(argv, { cwd: baseDir, env, deadline_s: TEST_TIMEOUT_S, max_output_bytes: OUTPUT_CAP });
	} catch {
		return { status: "unavailable", reason: "base_spawn_failed" };
	}
	if (result.timed_out) return { status: "unavailable", reason: "base_run_timeout" };
	if (result.killed) return { status: "unavailable", reason: "base_run_killed" };
	if (typeof result.rc !== "number") return { status: "unavailable", reason: "base_run_no_status" };
	return { status: "ran", rc: result.rc };
}

export function formatRow(row: BaseRedRow): string {
	if (row.verdict === "BASE_RED") return `BASE_RED ${row.path} base_rc=${row.baseRc ?? 1} candidate_rc=${row.candidateRc ?? 1}`;
	if (row.verdict === "TURNED_RED") return `TURNED_RED ${row.path} base_rc=${row.baseRc ?? 0} candidate_rc=${row.candidateRc ?? 1}`;
	return `BASE_UNKNOWN ${row.path} reason=${row.reason ?? "unavailable"}`;
}

export function formatSummary(summary: BaseRedSummary): string {
	return `BASERED-SUMMARY named=${summary.named.length} turned=${summary.turnedRed.length} ` +
		`unknown=${summary.baseUnknown.length} verdict=${summary.verdict}`;
}

interface Args {
	repo: string;
	base: string;
	workDir: string;
	failingFile: string;
	baseDir: string;
	candidateRows: string;
}

function parseArgs(argv: readonly string[]): Args | null {
	const args: Args = { repo: "", base: "", workDir: "", failingFile: "", baseDir: "", candidateRows: "" };
	for (let index = 0; index < argv.length; index += 1) {
		const flag = argv[index];
		const value = argv[index + 1];
		switch (flag) {
			case "--repo": args.repo = value ?? ""; break;
			case "--base": args.base = value ?? ""; break;
			case "--work-dir": args.workDir = value ?? ""; break;
			case "--failing-file": args.failingFile = value ?? ""; break;
			case "--base-dir": args.baseDir = value ?? ""; break;
			case "--candidate-rows": args.candidateRows = value ?? ""; break;
			default: return null;
		}
		index += 1;
	}
	if (!args.repo || !args.base || !args.workDir || !args.failingFile) return null;
	return args;
}

function main(argv: readonly string[]): number {
	const args = parseArgs(argv);
	if (args === null) {
		process.stderr.write("usage: base-red.ts --repo REPO --base SHA --work-dir DIR --failing-file LIST [--base-dir DIR] [--candidate-rows ROWS.json]\n");
		return 2;
	}
	const failing = readFileSync(args.failingFile, "utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	if (failing.length === 0) {
		process.stderr.write("base-red: REFUSED no failing test was named; nothing to excuse\n");
		return 2;
	}
	const paths: string[] = [];
	const candidateByPath = new Map<string, number>();
	if (args.candidateRows) {
		try {
			const rows = JSON.parse(readFileSync(args.candidateRows, "utf8")) as Array<{ path?: unknown; rc?: unknown }>;
			if (Array.isArray(rows)) {
				for (const row of rows) {
					if (typeof row?.path !== "string" || typeof row.rc !== "number" || !Number.isInteger(row.rc) || row.rc === 0) continue;
					candidateByPath.set(row.path, row.rc);
				}
			}
		} catch {
			// An unreadable candidate row file leaves the candidate result at the default refusal status.
		}
	}
	for (const line of failing) {
		const [path, rcText] = line.split("\t");
		paths.push(path);
		const parsed = rcText !== undefined && /^-?\d+$/.test(rcText) ? Number(rcText) : Number.NaN;
		if (Number.isInteger(parsed) && parsed !== 0) candidateByPath.set(path, parsed);
	}
	const baseDir = args.baseDir || join(args.workDir, "tree");
	let tree: ExportResult = { ok: true };
	if (!args.baseDir) {
		mkdirSync(args.workDir, { recursive: true });
		tree = exportBaseTree(args.repo, args.base, baseDir);
	}
	if (!tree.ok) {
		// Every failing test is unjudged: the base could not be exported, so the push is refused.
		const rows = paths.map((path): BaseRedRow => ({ path, verdict: "BASE_UNKNOWN", reason: tree.reason }));
		for (const row of rows) process.stdout.write(formatRow(row) + "\n");
		process.stdout.write(formatSummary(summarize(rows)) + "\n");
		return 1;
	}
	mkdirSync(join(baseDir, "var", "agent-tmp"), { recursive: true });
	const env = baseEnv(baseDir);
	const rows = classifyBaseRed(paths, (path) => runBaseTest(baseDir, path, env),
		(path) => candidateByPath.get(path) ?? 1);
	for (const row of rows) process.stdout.write(formatRow(row) + "\n");
	const summary = summarize(rows);
	process.stdout.write(formatSummary(summary) + "\n");
	return summary.verdict === "ALLOW" ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
