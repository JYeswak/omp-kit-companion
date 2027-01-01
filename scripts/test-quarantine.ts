#!/usr/bin/env bun
/**
 * Expiring test quarantine (ompkit-v66l.27.2), after pi_agent_rust .github/workflows/ci.yml:365-595.
 *
 *   bun scripts/test-quarantine.ts check [--file tests/quarantine.json] [--today YYYY-MM-DD]
 *   bun scripts/test-quarantine.ts gate --junit FILE --bun-exit N [--file F] [--today D] [--report OUT]
 *   bun scripts/test-quarantine.ts run --junit FILE [--file F] [--today D] [--report OUT] -- bun test ARGS...
 *
 * check: every entry is complete (test id, category, owner, bead, evidence, repro, reason,
 *   remove_when), spans at most 14 days, and has not expired. An expired entry fails; an
 *   entry expiring within EXPIRY_WARNING_DAYS is reported as a warning naming its owner.
 * gate: check, then judge one bun JUnit report. Nothing is skipped: a quarantined test runs and
 *   is reported (QUARANTINED-FAIL or QUARANTINED-PASS); only its failure stops failing the step.
 *   Any other failing test fails, bun's exit status must be explained by failing testcases, and
 *   an entry naming a test that is gone from a file that ran fails as stale.
 * run: runs the bun test command with a JUnit reporter appended, then gates it.
 *   RELFLAKE1 (J-2026-12-23, taking over full-suite-verdict.sh's rule): when
 *   1-3 files have unquarantined failing tests, each failed file is rerun alone
 *   exactly once in the same job. A rerun that passes makes the step green and
 *   names the file a FLAKE with both outputs; a second failure stays red. More
 *   than 3 failed files is a broad failure and gets no second try.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { run } from "../src/kitlib/run.ts";

export const MAX_QUARANTINE_DAYS = 14;
export const EXPIRY_WARNING_DAYS = 3;
export const CATEGORIES = ["FLAKE-TIMING", "FLAKE-ENV", "FLAKE-RACE", "FLAKE-RES", "FLAKE-EXT", "FLAKE-LOGIC"] as const;
const DEFAULT_FILE = resolve(import.meta.dir, "..", "tests", "quarantine.json");
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BEAD = /^[a-z][a-z0-9]*-[a-z0-9][a-z0-9.]*$/;
const DAY_MS = 86_400_000;

export interface QuarantineEntry {
	/** `<file>::<describe> > ... > <test name>`, exactly as bun's JUnit report places it. */
	test: string;
	category: (typeof CATEGORIES)[number];
	owner: string;
	bead: string;
	quarantined: string;
	expires: string;
	/** CI run or job ids (or URLs) where the flake was observed. */
	evidence: string[];
	repro: string;
	reason: string;
	remove_when: string;
}
export interface EntryStatus { test: string; bead: string; owner: string; expires: string; days_remaining: number; status: "active" | "expiring-soon" | "expired" }
export interface RegistryReport { today: string; entries: EntryStatus[]; live: Map<string, QuarantineEntry>; errors: string[]; warnings: string[] }

function day(value: string): number | null {
	if (!DATE.test(value)) return null;
	const time = Date.parse(`${value}T00:00:00Z`);
	return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value ? null : time;
}
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Validates the registry against `today` (UTC date); expired and malformed entries are errors. */
export function checkRegistry(raw: string, today: string): RegistryReport {
	const report: RegistryReport = { today, entries: [], live: new Map(), errors: [], warnings: [] };
	const now = day(today);
	if (now === null) throw new Error(`invalid --today ${today}`);
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch (error) {
		report.errors.push(`quarantine registry is not JSON: ${(error as Error).message}`);
		return report;
	}
	const document = parsed as { schema_version?: unknown; entries?: unknown };
	if (document?.schema_version !== 1 || !Array.isArray(document.entries)) {
		report.errors.push("quarantine registry needs schema_version 1 and an entries array");
		return report;
	}
	for (const [index, value] of document.entries.entries()) {
		const entry = value as Partial<QuarantineEntry>;
		const name = filled(entry?.test) ? entry.test : `entries[${index}]`;
		const missing = (["test", "owner", "bead", "repro", "reason", "remove_when"] as const).filter(key => !filled(entry?.[key]));
		if (missing.length) { report.errors.push(`${name}: missing ${missing.join(", ")}`); continue; }
		if (!entry.test!.includes("::")) { report.errors.push(`${name}: test must be <file>::<describe> > <name>`); continue; }
		if (!CATEGORIES.includes(entry.category as QuarantineEntry["category"])) { report.errors.push(`${name}: category must be one of ${CATEGORIES.join(", ")}`); continue; }
		if (!BEAD.test(entry.bead!)) { report.errors.push(`${name}: bead ${entry.bead} is not a bead id`); continue; }
		if (!Array.isArray(entry.evidence) || entry.evidence.length === 0 || !entry.evidence.every(filled)) {
			report.errors.push(`${name}: evidence must list the CI runs that observed the flake`); continue;
		}
		const from = day(entry.quarantined ?? ""), until = day(entry.expires ?? "");
		if (from === null || until === null) { report.errors.push(`${name}: quarantined and expires must be YYYY-MM-DD dates`); continue; }
		const span = (until - from) / DAY_MS;
		if (span < 0) { report.errors.push(`${name}: expires ${entry.expires} precedes quarantined ${entry.quarantined}`); continue; }
		if (span > MAX_QUARANTINE_DAYS) { report.errors.push(`${name}: quarantine window ${span}d exceeds ${MAX_QUARANTINE_DAYS}d`); continue; }
		if (from > now) { report.errors.push(`${name}: quarantined ${entry.quarantined} is after today ${today}`); continue; }
		if (report.live.has(entry.test!) || report.entries.some(row => row.test === entry.test)) { report.errors.push(`${name}: duplicate entry`); continue; }
		const daysRemaining = (until - now) / DAY_MS;
		const status = daysRemaining < 0 ? "expired" : daysRemaining <= EXPIRY_WARNING_DAYS ? "expiring-soon" : "active";
		report.entries.push({ test: entry.test!, bead: entry.bead!, owner: entry.owner!, expires: entry.expires!, days_remaining: daysRemaining, status });
		if (status === "expired") report.errors.push(`${name}: EXPIRED ${-daysRemaining}d ago (bead ${entry.bead}, owner ${entry.owner}); fix the test or remove the entry`);
		else {
			report.live.set(entry.test!, entry as QuarantineEntry);
			if (status === "expiring-soon") report.warnings.push(`${name}: expires in ${daysRemaining}d (bead ${entry.bead}, owner ${entry.owner}); fix it or refresh the evidence`);
		}
	}
	return report;
}

export interface JunitCase { id: string; file: string; status: "pass" | "fail" | "skip" }

function unescapeXml(value: string): string {
	return value.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (_, code: string) =>
		code === "lt" ? "<" : code === "gt" ? ">" : code === "amp" ? "&" : code === "quot" ? "\"" : code === "apos" ? "'"
			: String.fromCodePoint(code[1] === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))));
}

// Sticky and tried only at a `<` (tags) or where the previous match ended (attributes), and
// no class crosses the next `<`/`>`/`"`, so a report is scanned in linear time even when malformed.
const JUNIT_TAG = /<(\/?)(testsuites|testsuite|testcase|failure|error|skipped)\b([^<>]*)>/y;
const JUNIT_ATTRIBUTE = /\s*([A-Za-z_][\w.-]*)="([^"]*)"/y;

function attributesOf(text: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	JUNIT_ATTRIBUTE.lastIndex = 0;
	for (let match = JUNIT_ATTRIBUTE.exec(text); match; match = JUNIT_ATTRIBUTE.exec(text)) attributes[match[1]!] = unescapeXml(match[2]!);
	return attributes;
}

/** Reads bun's JUnit report: one case per testcase, identified by file and its describe path. */
export function readJunit(xml: string): JunitCase[] {
	const cases: JunitCase[] = [];
	const suites: string[] = [];
	let open: JunitCase | null = null;
	for (let at = xml.indexOf("<"); at >= 0; at = xml.indexOf("<", at + 1)) {
		JUNIT_TAG.lastIndex = at;
		const tag = JUNIT_TAG.exec(xml);
		if (!tag) continue;
		const [, closing, name, rest] = tag as unknown as [string, string, string, string];
		const selfClosing = rest.endsWith("/");
		const attributes = attributesOf(rest);
		if (name === "testsuite") {
			if (closing) suites.pop();
			else if (!selfClosing) suites.push(attributes.file !== undefined && attributes.name === attributes.file ? "" : attributes.name ?? "");
		} else if (name === "testcase" && !closing) {
			const path = suites.filter(Boolean);
			const file = attributes.file ?? "";
			open = { id: `${file}::${[...path, attributes.name ?? ""].join(" > ")}`, file, status: "pass" };
			cases.push(open);
			if (selfClosing) open = null;
		} else if (name === "testcase") open = null;
		else if (open && !closing && (name === "failure" || name === "error")) open.status = "fail";
		else if (open && !closing && name === "skipped" && open.status === "pass") open.status = "skip";
	}
	return cases;
}

export interface GateResult { exitCode: 0 | 1; lines: string[]; report: Record<string, unknown> }

/** Judges one JUnit report under the registry; returns the step's exit code and its report. */
export function gate(registry: RegistryReport, cases: JunitCase[], bunExit: number): GateResult {
	const lines = [...registry.warnings.map(text => `WARNING ${text}`), ...registry.errors.map(text => `ERROR ${text}`)];
	const errors = [...registry.errors];
	if (cases.length === 0) errors.push("the JUnit report holds no testcases; the suite did not report");
	const failing = cases.filter(test => test.status === "fail");
	const quarantinedFail = failing.filter(test => registry.live.has(test.id));
	const unquarantinedFail = failing.filter(test => !registry.live.has(test.id));
	const ran = new Set(cases.map(test => test.file));
	const ids = new Set(cases.map(test => test.id));
	const stale = [...registry.live.keys()].filter(id => ran.has(id.slice(0, id.indexOf("::"))) && !ids.has(id));
	for (const id of stale) errors.push(`${id}: stale quarantine entry; its file ran but the test is gone`);
	if (bunExit !== 0 && failing.length === 0) errors.push(`bun test exited ${bunExit} but no testcase failed (crash, load error or hook failure outside a test)`);
	if (bunExit === 0 && failing.length > 0) errors.push(`bun test exited 0 with ${failing.length} failing testcase(s)`);
	for (const test of quarantinedFail) {
		const entry = registry.live.get(test.id)!;
		lines.push(`QUARANTINED-FAIL ${test.id} (bead ${entry.bead}, expires ${entry.expires}, repro: ${entry.repro})`);
	}
	for (const test of cases.filter(test => test.status === "pass" && registry.live.has(test.id))) {
		lines.push(`QUARANTINED-PASS ${test.id} (remove when: ${registry.live.get(test.id)!.remove_when})`);
	}
	for (const test of unquarantinedFail) lines.push(`FAIL ${test.id}`);
	for (const text of errors.slice(registry.errors.length)) lines.push(`ERROR ${text}`);
	const exitCode = errors.length || unquarantinedFail.length ? 1 : 0;
	lines.push(`quarantine gate: ${cases.length} ran, ${failing.length} failed (${quarantinedFail.length} quarantined), ${registry.live.size} live entr${registry.live.size === 1 ? "y" : "ies"}, ${exitCode === 0 ? "PASS" : "FAIL"}`);
	return { exitCode, lines, report: {
		schema: "omp-kit.test.quarantine_report.v1", today: registry.today, max_quarantine_days: MAX_QUARANTINE_DAYS,
		bun_exit: bunExit, status: exitCode === 0 ? "PASS" : "FAIL", ran: cases.length, failed: failing.length,
		quarantined_failures: quarantinedFail.map(test => test.id), unquarantined_failures: unquarantinedFail.map(test => test.id),
		entries: registry.entries, stale, errors,
	} };
}

function flag(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

export const MAX_FLAKE_FILES = 3;

export interface FlakeRecord {
	file: string;
	first_fail_tests: number;
	failed_tests: string[];
	rerun: "pass";
	first_output: string;
	rerun_output: string;
}
export interface RerunRecord { file: string; rc: number; junit: string; output: string; outcome: "flake" | "twice-failing"; reason?: string }

// Bun test flags that consume the following token when they carry no '='.
const BUN_TEST_VALUE_FLAGS: Record<string, true> = {
	"-t": true, "--test-name-pattern": true, "--timeout": true, "--rerun-each": true, "--retry": true, "--seed": true,
	"--coverage-reporter": true, "--coverage-dir": true, "--reporter": true, "--reporter-outfile": true,
	"--max-concurrency": true, "--path-ignore-patterns": true, "--changed": true, "--parallel": true, "--parallel-delay": true,
	"--shard": true, "--timings": true,
};
const RERUN_DROPPED_FLAGS: Record<string, true> = { "--shard": true, "--timings": true, "--reporter": true, "--reporter-outfile": true };

/** A rerun names the single failed file alone, keeping the first run's options except shard, timings and reporter. */
export function rerunArguments(args: string[], failedFile: string): string[] {
	const kept: string[] = [];
	for (let index = 0; index < args.length; ) {
		const token = args[index]!;
		const equals = token.indexOf("=");
		const name = equals > 0 ? token.slice(0, equals) : token;
		if (Object.hasOwn(RERUN_DROPPED_FLAGS, name)) {
			index += equals > 0 ? 1 : (Object.hasOwn(BUN_TEST_VALUE_FLAGS, name) ? 2 : 1);
			continue;
		}
		if (token.startsWith("-")) {
			kept.push(token);
			if (equals < 0 && Object.hasOwn(BUN_TEST_VALUE_FLAGS, token) && index + 1 < args.length) {
				kept.push(args[index + 1]!);
				index += 2;
			} else index += 1;
			continue;
		}
		// A positional root or file: the rerun passes its one failed file instead.
		index += 1;
	}
	return [failedFile, ...kept];
}

const CHILD_DEADLINE_S = 60 * 60;
const CHILD_OUTPUT_CAP_BYTES = 64 * 1024;
const CHILD_SINK_QUEUE_BYTES = 64 * 1024 * 1024;

/** Run a child through kitlib's bounded run, streaming stdout/stderr to this process and keeping an intact copy in logPath. */
async function teeSpawn(argv: string[], logPath: string): Promise<number> {
	mkdirSync(dirname(logPath), { recursive: true });
	const fd = openSync(logPath, "w");
	try {
		const result = await run(argv, {
			deadline_s: CHILD_DEADLINE_S,
			max_output_bytes: CHILD_OUTPUT_CAP_BYTES,
			max_sink_queue_bytes: CHILD_SINK_QUEUE_BYTES,
			on_output(stream, chunk) {
				writeSync(fd, chunk);
				(stream === "stdout" ? process.stdout : process.stderr).write(chunk);
			},
		});
		return result.timed_out || result.killed ? 1 : result.rc ?? 1;
	} finally { closeSync(fd); }
}

export interface FlakeEvent { at: string; run: string; attempt: string; workflow: string; file: string; tests: string[]; first_fail_tests: number }
export interface FlakeLedger { schema: "omp-kit.test.flake_ledger.v1"; window_days: number; events: FlakeEvent[] }
export interface FlakeListEntry { test: string; file: string; count: number; owner: string | null; bead: string | null; expires: string | null; owner_required: boolean }
export interface FlakeList { schema: "omp-kit.test.flake_list.v1"; today: string; window_days: number; run: string; workflow: string; flakes: FlakeListEntry[]; owner_required: string[] }

function reportFiles(dir: string): string[] {
	const found: string[] = [];
	const walk = (current: string) => {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const full = resolve(current, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && /^quarantine-.*\.json$/.test(entry.name)) found.push(full);
		}
	};
	walk(dir);
	return found.sort();
}

function eventKey(event: FlakeEvent): string {
	return [event.at, event.run, event.attempt, event.workflow, event.file, [...event.tests].sort().join(",")].join("|");
}

function normalizeFlakeEvent(value: unknown): FlakeEvent | null {
	if (!value || typeof value !== "object") return null;
	const row = value as Record<string, unknown>;
	const at = typeof row.at === "string" && day(row.at.slice(0, 10)) !== null ? row.at : null;
	const file = typeof row.file === "string" && row.file ? row.file : null;
	const tests = Array.isArray(row.tests) && row.tests.length > 0 && row.tests.every(item => typeof item === "string") ? row.tests as string[] : null;
	if (!at || !file || !tests) return null;
	return {
		at, run: typeof row.run === "string" ? row.run : "unknown", attempt: typeof row.attempt === "string" ? row.attempt : "1",
		workflow: typeof row.workflow === "string" ? row.workflow : "unknown", file,
		tests: [...new Set(tests)].sort(),
		first_fail_tests: typeof row.first_fail_tests === "number" && Number.isFinite(row.first_fail_tests) ? row.first_fail_tests : tests.length,
	};
}

/** Merge this run's quarantine reports into the prior ledger's trailing window and compute per-test counts and owners. */
export function aggregateFlakeList(reports: unknown[], prior: unknown, registry: RegistryReport, options: { today: string; windowDays: number; run: string; attempt: string; workflow: string }): { ledger: FlakeLedger; list: FlakeList; errors: string[] } {
	const errors: string[] = [];
	const todayMs = day(options.today);
	if (todayMs === null) throw new Error(`invalid --today ${options.today}`);
	const events = new Map<string, FlakeEvent>();
	if (prior !== null && prior !== undefined) {
		const doc = prior as { schema?: unknown; events?: unknown };
		if (doc?.schema !== "omp-kit.test.flake_ledger.v1" || !Array.isArray(doc.events)) errors.push("prior flake ledger is not an omp-kit.test.flake_ledger.v1 document");
		else for (const raw of doc.events) {
			const event = normalizeFlakeEvent(raw);
			if (!event) { errors.push("prior flake ledger holds an unreadable event"); continue; }
			if (todayMs - day(event.at.slice(0, 10))! >= options.windowDays * DAY_MS) continue; // trailing week: age < window days
			events.set(eventKey(event), event);
		}
	}
	for (const raw of reports) {
		const report = raw as { schema?: unknown; today?: unknown; flakes?: unknown };
		if (report?.schema !== "omp-kit.test.quarantine_report.v1" || !Array.isArray(report.flakes)) continue;
		const at = typeof report.today === "string" && day(report.today) !== null ? report.today : options.today;
		for (const value of report.flakes) {
			const row = value as { file?: unknown; failed_tests?: unknown; first_fail_tests?: unknown };
			const file = typeof row.file === "string" ? row.file : "";
			const tests = Array.isArray(row.failed_tests) && row.failed_tests.length > 0 && row.failed_tests.every(item => typeof item === "string") ? row.failed_tests as string[] : file ? [file] : [];
			if (!file || tests.length === 0) { errors.push("a report flake row has no file or failed test"); continue; }
			const event = normalizeFlakeEvent({ at, run: options.run, attempt: options.attempt, workflow: options.workflow, file, tests, first_fail_tests: row.first_fail_tests });
			if (!event) { errors.push(`a report flake row for ${file} has an unreadable date`); continue; }
			events.set(eventKey(event), event);
		}
	}
	const sorted = [...events.values()].sort((a, b) => a.at.localeCompare(b.at) || a.run.localeCompare(b.run) || a.workflow.localeCompare(b.workflow) || a.file.localeCompare(b.file) || a.tests.join(",").localeCompare(b.tests.join(",")));
	const counts = new Map<string, { file: string; count: number }>();
	for (const event of sorted) for (const test of event.tests) {
		const row = counts.get(test) ?? { file: test.includes("::") ? test.slice(0, test.indexOf("::")) : event.file, count: 0 };
		row.count += 1;
		counts.set(test, row);
	}
	const flakes: FlakeListEntry[] = [...counts.entries()].map(([test, row]) => {
		const entry = registry.live.get(test);
		return {
			test, file: row.file, count: row.count, owner: entry?.owner ?? null, bead: entry?.bead ?? null, expires: entry?.expires ?? null,
			owner_required: !entry && row.count >= 2,
		};
	}).sort((a, b) => b.count - a.count || a.test.localeCompare(b.test));
	const list: FlakeList = {
		schema: "omp-kit.test.flake_list.v1", today: options.today, window_days: options.windowDays, run: options.run, workflow: options.workflow,
		flakes, owner_required: flakes.filter(row => row.owner_required).map(row => row.test),
	};
	return { ledger: { schema: "omp-kit.test.flake_ledger.v1", window_days: options.windowDays, events: sorted }, list, errors };
}

async function main(): Promise<number> {
	const separator = process.argv.indexOf("--");
	const args = process.argv.slice(2, separator >= 0 ? separator : undefined);
	const [mode] = args;
	const today = flag(args, "--today") ?? new Date().toISOString().slice(0, 10);
	const file = flag(args, "--file") ?? DEFAULT_FILE;
	const registry = checkRegistry(readFileSync(file, "utf8"), today);
	if (mode === "check") {
		for (const text of registry.warnings) console.log(`WARNING ${text}`);
		for (const text of registry.errors) console.error(`ERROR ${text}`);
		console.log(`quarantine registry: ${registry.entries.length} entr${registry.entries.length === 1 ? "y" : "ies"}, ${registry.errors.length} error(s), ${registry.errors.length ? "FAIL" : "PASS"}`);
		return registry.errors.length ? 1 : 0;
	}
	if (mode === "flakes") {
		const reportDir = flag(args, "--report-dir");
		if (!reportDir) { console.error("flakes needs --report-dir DIR"); return 2; }
		const ledgerPath = flag(args, "--ledger");
		const outPath = flag(args, "--out");
		const windowDays = Number(flag(args, "--window-days") ?? 7);
		if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 60) { console.error("--window-days must be an integer in 1..60"); return 2; }
		const run = flag(args, "--run") ?? "local";
		const attempt = flag(args, "--attempt") ?? "1";
		const workflow = flag(args, "--workflow") ?? "unknown";
		const failOwnerRequired = args.includes("--fail-owner-required");
		if (!existsSync(reportDir)) { console.error(`flakes report dir does not exist: ${reportDir}`); return 2; }
		const readErrors: string[] = [];
		let prior: unknown = null;
		if (ledgerPath && existsSync(ledgerPath)) {
			try { prior = JSON.parse(readFileSync(ledgerPath, "utf8")); } catch (error) { readErrors.push(`prior flake ledger is not JSON: ${(error as Error).message}`); }
		}
		const reports: unknown[] = [];
		for (const path of reportFiles(reportDir)) {
			try { reports.push(JSON.parse(readFileSync(path, "utf8"))); } catch (error) { readErrors.push(`${path}: not JSON: ${(error as Error).message}`); }
		}
		const aggregate = aggregateFlakeList(reports, prior, registry, { today, windowDays, run, attempt, workflow });
		const allErrors = [...registry.errors, ...readErrors, ...aggregate.errors];
		for (const row of aggregate.list.flakes) {
			console.log(`FLAKE-LIST ${row.test} count=${row.count} owner=${row.owner ?? "NONE"}${row.bead ? ` bead=${row.bead}` : ""}${row.expires ? ` expires=${row.expires}` : ""}${row.owner_required ? " OWNER-REQUIRED" : ""}`);
		}
		for (const test of aggregate.list.owner_required) console.error(`OWNER-REQUIRED ${test}: two or more flakes in the trailing ${windowDays} days and no owner in tests/quarantine.json`);
		for (const text of allErrors) console.error(`ERROR ${text}`);
		const exitCode = allErrors.length > 0 || (failOwnerRequired && aggregate.list.owner_required.length > 0) ? 1 : 0;
		console.log(`flake list: ${aggregate.list.flakes.length} test(s), ${aggregate.ledger.events.length} event(s) in the trailing ${windowDays}d, ${aggregate.list.owner_required.length} owner-required, ${exitCode === 0 ? "PASS" : "FAIL"}`);
		if (ledgerPath) { mkdirSync(dirname(ledgerPath), { recursive: true }); writeFileSync(ledgerPath, `${JSON.stringify(aggregate.ledger, null, 2)}\n`); }
		if (outPath) { mkdirSync(dirname(outPath), { recursive: true }); writeFileSync(outPath, `${JSON.stringify(aggregate.list, null, 2)}\n`); }
		const summaryPath = flag(args, "--summary") ?? process.env.GITHUB_STEP_SUMMARY;
		if (summaryPath) {
			const summary = ["", `### Flake list (trailing ${windowDays} days)`,
				...aggregate.list.flakes.map(row => `- \`${row.test}\`: ${row.count} flake(s); owner: ${row.owner ?? "**NONE - owner required**"}${row.bead ? ` (bead ${row.bead})` : ""}`),
				...(aggregate.list.flakes.length === 0 ? ["- No flakes recorded in this run or the prior trailing week."] : []), ""].join("\n");
			appendFileSync(summaryPath, summary);
		}
		return exitCode;
	}
	const junit = flag(args, "--junit");
	if ((mode !== "gate" && mode !== "run") || !junit) {
		console.error("usage: test-quarantine.ts check | gate --junit FILE --bun-exit N | run --junit FILE -- bun test ARGS...");
		return 2;
	}
	const reportPath = flag(args, "--report");
	const writeReport = (report: Record<string, unknown>) => {
		if (!reportPath) return;
		mkdirSync(dirname(reportPath), { recursive: true });
		writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
	};
	const printLines = (lines: string[]) => {
		for (const line of lines) (line.startsWith("ERROR") || line.startsWith("FAIL") || line.startsWith("TWICE-FAILING") ? console.error : console.log)(line);
	};
	if (mode === "gate") {
		const bunExit = Number(flag(args, "--bun-exit"));
		if (!Number.isInteger(bunExit)) {
			console.error("gate needs --bun-exit with bun test's exit status");
			return 2;
		}
		const result = gate(registry, existsSync(junit) ? readJunit(readFileSync(junit, "utf8")) : [], bunExit);
		writeReport(result.report);
		printLines(result.lines);
		return result.exitCode;
	}
	const command = separator >= 0 ? process.argv.slice(separator + 1) : [];
	if (command[0] !== "bun" || command[1] !== "test") {
		console.error("run takes a bun test command after --");
		return 2;
	}
	const base = junit.replace(/\.xml$/i, "");
	const firstOutput = `${base}.first.log`;
	const bunExit = await teeSpawn([process.execPath, ...command.slice(1), "--reporter=junit", `--reporter-outfile=${junit}`], firstOutput);
	const cases = existsSync(junit) ? readJunit(readFileSync(junit, "utf8")) : [];
	const first = gate(registry, cases, bunExit);
	const firstErrors = (first.report.errors as string[] | undefined) ?? [];
	const firstUnquarantined = cases.filter(test => test.status === "fail" && !registry.live.has(test.id));
	const failedFiles = [...new Set(firstUnquarantined.map(test => test.file))];
	const flakes: FlakeRecord[] = [];
	const twiceFailing: string[] = [];
	const reruns: RerunRecord[] = [];
	let rerunSkipped = "";
	let exitCode = first.exitCode;
	if (exitCode !== 0 && failedFiles.length > 0) {
		if (failedFiles.length > MAX_FLAKE_FILES) {
			rerunSkipped = `${failedFiles.length} failed files: more than ${MAX_FLAKE_FILES} is a broad failure, no second try`;
			exitCode = 1;
		} else if (failedFiles.some(path => !path)) {
			rerunSkipped = "a failing testcase reported no file path; it cannot be rerun alone";
			exitCode = 1;
		} else {
			const original = command.slice(2);
			for (const [index, failed] of failedFiles.entries()) {
				const rerunJunit = `${base}.rerun-${index + 1}.xml`;
				const rerunOutput = `${base}.rerun-${index + 1}.log`;
				const rc = await teeSpawn(
					[process.execPath, "test", ...rerunArguments(original, failed), "--reporter=junit", `--reporter-outfile=${rerunJunit}`],
					rerunOutput,
				);
				const rerunCases = existsSync(rerunJunit) ? readJunit(readFileSync(rerunJunit, "utf8")) : [];
				const failedHere = firstUnquarantined.filter(test => test.file === failed).map(test => test.id);
				const rerunStatus = new Map(rerunCases.map(test => [test.id, test.status]));
				const notPassed = failedHere.filter(id => rerunStatus.get(id) !== "pass");
				const ranAgainAndFailed = notPassed.filter(id => rerunStatus.get(id) === "fail");
				const missingAgain = notPassed.filter(id => rerunStatus.get(id) !== "fail");
				const rerunFailures = rerunCases.filter(test => test.status === "fail");
				const rerunUnexcused = rerunFailures.filter(test => !registry.live.has(test.id));
				const quarantinedOnly = rerunFailures.length > 0 && rerunUnexcused.length === 0;
				const exitExplained = (rc === 0 && rerunFailures.length === 0) || (rc !== 0 && quarantinedOnly);
				let reason = "";
				if (missingAgain.length > 0) reason = `the failed test did not run again (${missingAgain.map(id => id.split("::").pop()).join(", ")})`;
				else if (ranAgainAndFailed.length > 0 || rerunUnexcused.length > 0) reason = "single rerun failed again";
				else if (rerunCases.length === 0) reason = "the second run reported no testcases";
				else if (!exitExplained) reason = rc === 0 ? "bun test exited 0 with a failing testcase" : "bun test exited nonzero without an excused failing testcase";
				const passed = reason === "";
				reruns.push({ file: failed, rc, junit: rerunJunit, output: rerunOutput, outcome: passed ? "flake" : "twice-failing", ...(reason ? { reason } : {}) });
				if (passed) {
					const firstFailTests = cases.filter(test => test.file === failed && test.status === "fail").length;
					flakes.push({ file: failed, first_fail_tests: Math.max(1, firstFailTests), failed_tests: failedHere, rerun: "pass", first_output: firstOutput, rerun_output: rerunOutput });
				} else {
					twiceFailing.push(failed);
				}
			}
			exitCode = firstErrors.length > 0 || twiceFailing.length > 0 ? 1 : 0;
		}
	}

	if (failedFiles.length === 0) {
		// Green, quarantined-only failures, or a crash/load error with no failing testcase to retry.
		writeReport(first.report);
		printLines(first.lines);
		return first.exitCode;
	}

	const flaked = new Set(flakes.map(row => row.file));
	const remainingFailures = firstUnquarantined.filter(test => !flaked.has(test.file)).map(test => test.id);
	const quarantinedFailures = (first.report.quarantined_failures as string[] | undefined) ?? [];
	const lines = first.lines.filter(line => {
		if (line.startsWith("quarantine gate: ")) return false;
		if (line.startsWith("FAIL ")) return remainingFailures.includes(line.slice("FAIL ".length));
		return true;
	});
	for (const row of flakes) {
		lines.push(`FLAKE ${row.file}: first run failed ${row.first_fail_tests} test(s); single rerun passed. first_output=${row.first_output} rerun_output=${row.rerun_output}`);
	}
	for (const path of twiceFailing) {
		const row = reruns.find(entry => entry.file === path)!;
		lines.push(`TWICE-FAILING ${path}: ${row.reason ?? "single rerun failed again"}. first_output=${firstOutput} rerun_output=${row.output}`);
	}
	if (rerunSkipped) lines.push(`RERUN-SKIPPED: ${rerunSkipped}. first_output=${firstOutput}`);
	const flakeNote = flakes.length ? `, ${flakes.length} flake${flakes.length === 1 ? "" : "s"}` : "";
	lines.push(`quarantine gate: ${cases.length} ran, ${cases.filter(test => test.status === "fail").length} failed (${quarantinedFailures.length} quarantined), ${registry.live.size} live entr${registry.live.size === 1 ? "y" : "ies"}${flakeNote}, ${exitCode === 0 ? "PASS" : "FAIL"}`);
	writeReport({
		...first.report,
		status: exitCode === 0 ? "PASS" : "FAIL",
		unquarantined_failures: remainingFailures,
		first_run_unquarantined_failures: firstUnquarantined.map(test => test.id),
		first_run_output: firstOutput,
		failed_files: failedFiles,
		flakes,
		twice_failing_files: twiceFailing,
		reruns,
		...(rerunSkipped ? { rerun_skipped: rerunSkipped } : {}),
	});
	const summaryPath = flag(args, "--summary") ?? process.env.GITHUB_STEP_SUMMARY;
	if (summaryPath && (flakes.length || twiceFailing.length || rerunSkipped)) {
		const summary = [
			"", "### One second try per failed file (RELFLAKE1)",
			...flakes.map(row => `- FLAKE \`${row.file}\`: first run failed ${row.first_fail_tests} test(s); single rerun passed. First output: \`${row.first_output}\`; rerun output: \`${row.rerun_output}\``),
			...twiceFailing.map(path => {
				const row = reruns.find(entry => entry.file === path)!;
				return `- TWICE-FAILING \`${path}\`: ${row.reason ?? "single rerun failed again"}. First output: \`${firstOutput}\`; rerun output: \`${row.output}\``;
			}),
			...(rerunSkipped ? [`- RERUN-SKIPPED: ${rerunSkipped}. First output: \`${firstOutput}\``] : []),
			"",
		].join("\n");
		appendFileSync(summaryPath, summary);
	}
	printLines(lines);
	return exitCode;
}

// Set exitCode instead of process.exit(): exiting right after a lot of piped output can cut the tail off.
if (import.meta.main) process.exitCode = await main();
