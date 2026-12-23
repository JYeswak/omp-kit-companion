#!/usr/bin/env bun
/**
 * Expiring test quarantine (ompkit-v66l.27.2), after pi_agent_rust .github/workflows/ci.yml:365-595.
 *
 *   bun scripts/test-quarantine.ts check [--file tests/quarantine.json] [--today YYYY-MM-DD]
 *   bun scripts/test-quarantine.ts gate --junit FILE --bun-exit N [--file F] [--today D] [--report OUT]
 *   bun scripts/test-quarantine.ts run --junit FILE [--file F] [--today D] [--report OUT] -- bun test ARGS...
 *
 * check: every entry is complete (test id, category, owner, bead, evidence, repro, reason,
 *   remove_when), spans at most 14 days, and has not expired. An expired entry fails.
 * gate: check, then judge one bun JUnit report. Nothing is skipped: a quarantined test runs and
 *   is reported (QUARANTINED-FAIL or QUARANTINED-PASS); only its failure stops failing the step.
 *   Any other failing test fails, bun's exit status must be explained by failing testcases, and
 *   an entry naming a test that is gone from a file that ran fails as stale.
 * run: runs the bun test command once with a JUnit reporter appended, then gates it. No retries.
 * --release-core: known failures come only from the pinned release baseline.
 * check-release-baseline --base COMMIT: enforce the one-time seed and then shrink-only transition.
 * report-release-owners --junit FILE --tracker-db PATH: report currently failing entries whose owner closed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run, runSync } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";

export const MAX_QUARANTINE_DAYS = 14;
export const CATEGORIES = ["FLAKE-TIMING", "FLAKE-ENV", "FLAKE-RACE", "FLAKE-RES", "FLAKE-EXT", "FLAKE-LOGIC"] as const;
const DEFAULT_FILE = resolve(import.meta.dir, "..", "tests", "quarantine.json");
const RELEASE_BASELINE = "tests/release-core-baseline.json";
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
		const status = daysRemaining < 0 ? "expired" : daysRemaining <= 2 ? "expiring-soon" : "active";
		report.entries.push({ test: entry.test!, bead: entry.bead!, owner: entry.owner!, expires: entry.expires!, days_remaining: daysRemaining, status });
		if (status === "expired") report.errors.push(`${name}: EXPIRED ${-daysRemaining}d ago (bead ${entry.bead}, owner ${entry.owner}); fix the test or remove the entry`);
		else {
			report.live.set(entry.test!, entry as QuarantineEntry);
			if (status === "expiring-soon") report.warnings.push(`${name}: expires in ${daysRemaining}d (bead ${entry.bead}); fix it or refresh the evidence`);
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

type ReleaseBaselineEntry = { test: string; owner_bead: string; first_seen_run: string };
type ReleaseBaseline = { schema_version: 1; seed_run: string | null; entries: ReleaseBaselineEntry[] };
type ReleaseCore = { xml: string; baseline: unknown };
const RUN_ID = /^[1-9][0-9]{0,19}$/;

function releaseBaseline(value: unknown): ReleaseBaseline {
	if (typeof value !== "object" || value === null || !("schema_version" in value) || value.schema_version !== 1
		|| !("seed_run" in value) || !(value.seed_run === null || (typeof value.seed_run === "string" && RUN_ID.test(value.seed_run)))
		|| !("entries" in value) || !Array.isArray(value.entries) || (value.seed_run === null && value.entries.length > 0)) {
		throw new Error("release core baseline needs schema_version 1, seed_run, and entries");
	}
	const ids = new Set<string>();
	const entries: ReleaseBaselineEntry[] = [];
	for (const row of value.entries as unknown[]) {
		if (typeof row !== "object" || row === null || !("test" in row) || !filled(row.test)
			|| row.test.indexOf("::") <= 0 || row.test.endsWith("::") || ids.has(row.test)
			|| !("owner_bead" in row) || typeof row.owner_bead !== "string" || !BEAD.test(row.owner_bead)
			|| !("first_seen_run" in row) || typeof row.first_seen_run !== "string" || row.first_seen_run !== value.seed_run) {
			throw new Error("invalid, duplicate, or foreign-run release core baseline entry");
		}
		ids.add(row.test);
		entries.push({ test: row.test, owner_bead: row.owner_bead, first_seen_run: row.first_seen_run });
	}
	return { schema_version: 1, seed_run: value.seed_run, entries };
}

function releaseCoreCases(xml: string, cases: JunitCase[]): string | null {
	const start = xml.indexOf("<testsuites");
	const end = xml.indexOf(">", start);
	const attrs = start >= 0 && end > start ? attributesOf(xml.slice(start + "<testsuites".length, end)) : {};
	const failures = cases.filter(row => row.status === "fail").length;
	// Bun writes the closing tag only after finishing the reporter. The header also
	// fences silently truncated rows and non-test runner errors (e.g. a load error).
	if (!xml.trimEnd().endsWith("</testsuites>") || cases.length === 0
		|| Number(attrs.tests) !== cases.length || Number(attrs.failures) !== failures || Number(attrs.errors ?? "0") !== 0
		|| cases.some(row => !row.file || row.id.endsWith("::"))) return "incomplete release core JUnit (missing rows or runner errors)";
	return null;
}

/** A one-time bootstrap is the *exact* complete failing set, not an editable budget. */
export function checkReleaseBaselineTransition(previous: unknown, next: unknown, seed?: { run: string; failures: ReadonlySet<string> }): void {
	const before = releaseBaseline(previous);
	const after = releaseBaseline(next);
	if (before.seed_run === null && after.seed_run !== null) {
		if (seed?.run !== after.seed_run || seed.failures.size !== after.entries.length
			|| after.entries.some(entry => !seed.failures.has(entry.test))) {
			throw new Error("release core bootstrap must exactly match the complete pinned run's failing test set");
		}
		return;
	}
	if (before.seed_run !== after.seed_run) throw new Error("release core baseline seed_run is immutable");
	const allowed = new Map(before.entries.map(entry => [entry.test, entry]));
	for (const entry of after.entries) {
		if (!allowed.has(entry.test)) throw new Error(`release core baseline growth refused: ${entry.test}`);
		if (allowed.get(entry.test)?.owner_bead !== entry.owner_bead) {
			throw new Error(`release core baseline has changed owner for ${entry.test}`);
		}
	}
}

const decode = new TextDecoder();
function readCommand(argv: string[]): string {
	const child = runSync(argv, { deadline_s: 30, max_output_bytes: 1024 * 1024 });
	if (child.rc !== 0 || child.timed_out || child.truncated) throw new Error(`${argv[0]} ${argv[1]} refused: ${decode.decode(child.stderr).trim()}`);
	return decode.decode(child.stdout);
}

async function completeReleaseSeed(repository: string, id: string): Promise<{ run: string; failures: Set<string> }> {
	const endpoint = `repos/${repository}/actions/runs/${id}`;
	const snapshot = JSON.parse(readCommand(["gh", "api", endpoint]));
	const attempt = snapshot.run_attempt;
	if (String(snapshot.id) !== id || snapshot.repository?.full_name !== repository || snapshot.head_branch !== "main"
		|| snapshot.event !== "workflow_dispatch" || snapshot.path !== ".github/workflows/release.yml"
		|| !snapshot.display_title?.startsWith("qualify ") || snapshot.status !== "completed"
		|| !["success", "failure"].includes(snapshot.conclusion) || !Number.isSafeInteger(attempt) || attempt < 1) {
		throw new Error("release core bootstrap source is not a complete main qualification");
	}
	const jobs = JSON.parse(readCommand(["gh", "api", `${endpoint}/attempts/${attempt}/jobs?per_page=100`]));
	const macNames = Array.from({ length: 4 }, (_, index) => `macos-15, core-${index + 1}`);
	const prefix = "native-candidate / cli-contracts-suites (";
	const cores = jobs.jobs.filter((job: { name: string }) => job.name.startsWith(prefix) && job.name.includes(", core"));
	const names = new Set(cores.map((job: { name: string }) => job.name));
	const linux = `${prefix}ubuntu-24.04, core)`;
	const coverage = jobs.jobs.find((job: { name: string }) => job.name === "native-candidate / cli-contracts (macos-15)");
	if (String(coverage?.run_id) !== id || coverage.status !== "completed"
		|| !coverage.steps?.some((step: { name: string; conclusion: string }) =>
			step.name === "Require the core shards together to run every core test file exactly once" && step.conclusion === "success")) {
		throw new Error("release core bootstrap has no successful macOS file coverage proof");
	}
	if (jobs.total_count !== jobs.jobs.length || cores.length !== names.size
		|| !macNames.every(name => names.has(`${prefix}${name})`)) || cores.length !== macNames.length + Number(names.has(linux))
		|| cores.some((job: { run_id: number; status: string; conclusion: string }) => String(job.run_id) !== id
			|| job.status !== "completed" || !["success", "failure"].includes(job.conclusion))) {
		throw new Error("release core bootstrap has missing, cancelled, timed-out or foreign-attempt core jobs");
	}
	const directory = ownedTmp("release-core-seed").path;
	const artifacts = macNames.map((_, index) => `core-shard-junit-core-${index + 1}-attempt-${attempt}`);
	if (names.has(linux)) artifacts.push(`test-reports-ubuntu-24.04-core-attempt-${attempt}`);
	const download = await run(["gh", "run", "download", id, "--repo", repository, "--dir", directory,
		...artifacts.flatMap(name => ["--name", name])], { deadline_s: 30 });
	if (download.rc !== 0 || download.timed_out || download.killed) throw new Error(`release core bootstrap report download failed: ${decode.decode(download.stderr)}`);
	const failures = new Set<string>();
	for (const [index, artifact] of artifacts.entries()) {
		const name = index < macNames.length ? `junit-${index + 1}.attempt-${attempt}.xml` : "junit-core.xml";
		const xml = readFileSync(join(directory, artifact, name), "utf8");
		const cases = readJunit(xml);
		const problem = releaseCoreCases(xml, cases);
		if (problem) throw new Error(`${name}: ${problem}`);
		for (const entry of cases) if (entry.status === "fail") failures.add(entry.id);
	}
	const after = JSON.parse(readCommand(["gh", "api", endpoint]));
	if (after.run_attempt !== attempt || after.status !== "completed") throw new Error("release core bootstrap attempt moved during verification");
	return { run: id, failures };
}

async function checkReleaseBaseline(base: string | undefined, repository: string | undefined): Promise<void> {
	if (!base || !/^[a-f0-9]{40}$/.test(base)) throw new Error("check-release-baseline needs an exact --base commit");
	const oldPath = readCommand(["git", "ls-tree", "--name-only", base, "--", RELEASE_BASELINE]).trim();
	const before = releaseBaseline(oldPath ? JSON.parse(readCommand(["git", "show", `${base}:${RELEASE_BASELINE}`]))
		: { schema_version: 1, seed_run: null, entries: [] });
	const after = releaseBaseline(JSON.parse(readFileSync(RELEASE_BASELINE, "utf8")));
	if (before.seed_run === null && after.seed_run !== null && !repository) throw new Error("release core bootstrap requires GITHUB_REPOSITORY");
	const seed = before.seed_run === null && after.seed_run !== null && repository
		? await completeReleaseSeed(repository, after.seed_run) : undefined;
	checkReleaseBaselineTransition(before, after, seed);
}
export interface GateResult { exitCode: 0 | 1; lines: string[]; report: Record<string, unknown> }

/** Judges one JUnit report under the registry; returns the step's exit code and its report. */
export function gate(registry: RegistryReport, cases: JunitCase[], bunExit: number, release?: ReleaseCore): GateResult {
	const lines = [...registry.warnings.map(text => `WARNING ${text}`), ...registry.errors.map(text => `ERROR ${text}`)];
	const errors = [...registry.errors];
	if (cases.length === 0) errors.push("the JUnit report holds no testcases; the suite did not report");
	const baseline = release && new Map(releaseBaseline(release.baseline).entries.map(entry => [entry.test, entry]));
	if (release) {
		const incomplete = releaseCoreCases(release.xml, cases);
		if (incomplete) errors.push(incomplete);
		if (bunExit !== 0 && bunExit !== 1) errors.push(`release core test runner did not finish normally (exit ${bunExit})`);
	}
	const failing = cases.filter(test => test.status === "fail");
	const quarantinedFail = failing.filter(test => baseline ? baseline.has(test.id) : registry.live.has(test.id));
	const unquarantinedFail = failing.filter(test => baseline ? !baseline.has(test.id) : !registry.live.has(test.id));
	const ran = new Set(cases.map(test => test.file));
	const ids = new Set(cases.map(test => test.id));
	const stale = [...registry.live.keys()].filter(id => ran.has(id.slice(0, id.indexOf("::"))) && !ids.has(id));
	for (const id of stale) errors.push(`${id}: stale quarantine entry; its file ran but the test is gone`);
	if (bunExit !== 0 && failing.length === 0) errors.push(`bun test exited ${bunExit} but no testcase failed (crash, load error or hook failure outside a test)`);
	if (bunExit === 0 && failing.length > 0) errors.push(`bun test exited 0 with ${failing.length} failing testcase(s)`);
	for (const test of quarantinedFail) {
		const allowed = baseline?.get(test.id);
		if (allowed) {
			lines.push(`RELEASE-BASELINE-FAIL ${test.id} (bead ${allowed.owner_bead}, first seen run ${allowed.first_seen_run})`);
		} else {
			const entry = registry.live.get(test.id)!;
			lines.push(`QUARANTINED-FAIL ${test.id} (bead ${entry.bead}, expires ${entry.expires}, repro: ${entry.repro})`);
		}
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

function reportReleaseOwners(junit: string | undefined, trackerDb: string | undefined): void {
	if (!junit || !trackerDb) throw new Error("report-release-owners needs --junit and --tracker-db");
	const xml = readFileSync(junit, "utf8");
	const cases = readJunit(xml);
	const incomplete = releaseCoreCases(xml, cases);
	if (incomplete) throw new Error(incomplete);
	const baseline = releaseBaseline(JSON.parse(readFileSync(resolve(import.meta.dir, "..", RELEASE_BASELINE), "utf8")));
	const failures = new Set(cases.filter(row => row.status === "fail").map(row => row.id));
	const active = baseline.entries.filter(entry => failures.has(entry.test));
	if (active.length === 0) return;
	const ids = [...new Set(active.map(entry => entry.owner_bead))];
	const owners = JSON.parse(readCommand(["br", "--db", trackerDb, "show", ...ids, "--json"]));
	const statuses = new Map<string, string>(owners.map((row: { id: string; status: string }) => [row.id, row.status]));
	for (const entry of active) {
		const status = statuses.get(entry.owner_bead);
		if (!status) throw new Error(`owner status unreadable for ${entry.owner_bead}`);
		if (status === "closed") console.log(`RELEASE-BASELINE-CLOSED-OWNER ${entry.owner_bead} ${entry.test}`);
	}
}

function flag(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

if (import.meta.main) {
	const separator = process.argv.indexOf("--");
	const args = process.argv.slice(2, separator >= 0 ? separator : undefined);
	const [mode] = args;
	if (mode === "check-release-baseline" || mode === "report-release-owners") {
		try {
			if (mode === "report-release-owners") reportReleaseOwners(flag(args, "--junit"), flag(args, "--tracker-db"));
			else {
				await checkReleaseBaseline(flag(args, "--base"), process.env.GITHUB_REPOSITORY);
				console.log("release core baseline transition: PASS");
			}
			process.exit(0);
		} catch (error) {
			console.error(`${mode}: ${error instanceof Error ? error.message : String(error)}`);
			process.exit(1);
		}
	}
	const releaseCore = args.includes("--release-core");
	const today = flag(args, "--today") ?? new Date().toISOString().slice(0, 10);
	const file = flag(args, "--file") ?? DEFAULT_FILE;
	const registry = checkRegistry(readFileSync(file, "utf8"), today);
	if (mode === "check") {
		for (const text of registry.warnings) console.log(`WARNING ${text}`);
		for (const text of registry.errors) console.error(`ERROR ${text}`);
		console.log(`quarantine registry: ${registry.entries.length} entr${registry.entries.length === 1 ? "y" : "ies"}, ${registry.errors.length} error(s), ${registry.errors.length ? "FAIL" : "PASS"}`);
		process.exit(registry.errors.length ? 1 : 0);
	}
	const junit = flag(args, "--junit");
	if ((mode !== "gate" && mode !== "run") || !junit) {
		console.error("usage: test-quarantine.ts check | gate --junit FILE --bun-exit N | run --junit FILE -- bun test ARGS...");
		process.exit(2);
	}
	let bunExit: number;
	if (mode === "run") {
		const command = separator >= 0 ? process.argv.slice(separator + 1) : [];
		if (command[0] !== "bun" || command[1] !== "test") {
			console.error("run takes a bun test command after --");
			process.exit(2);
		}
		const child = await run([process.execPath, ...command.slice(1), "--reporter=junit", `--reporter-outfile=${junit}`],
			{ deadline_s: 40 * 60, on_output: (stream, bytes) => process[stream].write(bytes) });
		bunExit = child.timed_out || child.killed ? -1 : child.rc ?? -1;
	} else {
		bunExit = Number(flag(args, "--bun-exit"));
		if (!Number.isInteger(bunExit)) {
			console.error("gate needs --bun-exit with bun test's exit status");
			process.exit(2);
		}
	}
	const xml = existsSync(junit) ? readFileSync(junit, "utf8") : "";
	const baseline = releaseCore ? JSON.parse(readFileSync(resolve(import.meta.dir, "..", RELEASE_BASELINE), "utf8")) : undefined;
	const result = gate(registry, readJunit(xml), bunExit, releaseCore ? { xml, baseline } : undefined);
	const reportPath = flag(args, "--report");
	if (reportPath) writeFileSync(reportPath, `${JSON.stringify(result.report, null, 2)}\n`);
	for (const line of result.lines) (line.startsWith("ERROR") || line.startsWith("FAIL") ? console.error : console.log)(line);
	process.exit(result.exitCode);
}
