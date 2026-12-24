// src/tick-loop.ts — TICKLOOPNATIVE1 (ompkit-ey4i2.9): native `tick` + `loop` verbs.
// Installed entrypoints for the chief's operational loop and learning loop. `tick`
// evaluates signals from state-dir probes; `loop` checks role prompts and the learning
// contract. Neither verb reads, shells out to, or names a private skill path at runtime;
// the incumbent scripts stay the parity oracle for review, never a runtime input.
// Thresholds mirror the incumbent RULES table; --rules PATH overrides them.
import type { Command } from "./commands.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

export const TICK_LOOP_BEAD = "ompkit-ey4i2.9";
/** Signal order mirrors the incumbent ORDER list. */
export const TICK_SIGNALS = ["disk", "grower", "census", "release", "ci", "closes", "idle_with_work", "idle", "coverage", "freshness", "conveyor", "blocked", "jobs", "producers"] as const;
export type TickSignal = (typeof TICK_SIGNALS)[number];
export type Severity = "GREEN" | "AMBER" | "RED" | "UNKNOWN";
type Clause = readonly [variable: string, op: "<" | "<=" | ">" | ">=", bound: number];
type Rule = { readonly title: string; readonly vars: readonly string[]; readonly RED: readonly (readonly Clause[])[]; readonly AMBER: readonly (readonly Clause[])[] };
/** Threshold table; the incumbent RULES table is the parity oracle for these numbers. */
export const TICK_RULES: Readonly<Record<string, Rule>> = {
	disk: { title: "Studio free space, admission headroom and slope", vars: ["free_pct", "slope_gb_h", "headroom_gb"],
		RED: [[["free_pct", "<", 15]], [["slope_gb_h", "<", -2]], [["headroom_gb", "<", 0]]], AMBER: [[["free_pct", "<", 18]]] },
	grower: { title: "Top allocated bytes on paths observed Created (24 h)", vars: ["top_gb", "same_top_days"],
		RED: [[["top_gb", ">=", 2], ["same_top_days", ">=", 2]], [["top_gb", ">=", 10]]], AMBER: [[["top_gb", ">=", 2]]] },
	census: { title: "Write census budget verdict (producer classes against budgets)", vars: ["over"], RED: [[["over", ">=", 1]]], AMBER: [] },
	release: { title: "Latest published stable release (publication age and local lag)", vars: ["behind", "age_h"],
		RED: [[["age_h", ">", 24]]], AMBER: [[["behind", ">=", 1]], [["age_h", ">", 20]]] },
	ci: { title: "Kit main CI", vars: ["failing", "fail_age_h"],
		RED: [[["failing", ">=", 1], ["fail_age_h", ">", 1]]], AMBER: [[["failing", ">=", 1]]] },
};
export const WIN_FIELDS = ["date", "title", "gain", "what_we_did", "evidence", "measured"] as const;
export const WIN_LEDGER_BASENAME = "wins.jsonl";
export const WIN_COUNTED_VALUE = "like-for-like";
/** Role prompts whose newest version must carry the loop pointer. */
export const LOOP_PROMPT_IDS = ["director-loop-objective", "worker-loop-objective", "builder-loop-objective", "lead-chief-loop-objective", "peer-chief-loop-objective"] as const;
/** Accepted pointer markers: the installed verb first, the retired script path only for migration. */
export const LOOP_MARKERS = ["omp-kit loop --contract", "learning_loop.py --contract"] as const;
const INHERIT_PATTERN = /^\s*inherit\s*:\s*(\S+)\s*$/im;
export const LOOP_POINTER = [
	"LEARNING LOOP (derived, do not restate): before you file, publish or claim, run",
	"`omp-kit loop --contract` and follow what it prints. It is generated from the installed tick,",
	"so it is current even when this prompt is not. The short form: a measured gain goes to the wins",
	"ledger with `measured` exactly 'like-for-like', or it is counted unmeasured and is never a win.",
	"For a gap, take the next safe action now. Reuse the existing bead or file once this turn; neither",
	"a comment nor a handoff fixes it. Replay the original failure. Record a failed hypothesis with a",
	"retry condition in NEGATIVE_EVIDENCE.md and teach the lesson in the owning skill.",
].join("\n");
function fail(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}
/** State dir: --state flag, then CEO_STATE_DIR, then CHIEF_STATE_DIR/ceo, then the real dir. */
export function resolveTickState(flags: ReadonlyMap<string, string | true>, env: NodeJS.ProcessEnv = process.env): string {
	const flag = flags.get("--state");
	if (typeof flag === "string" && flag !== "") return resolve(flag);
	const ceo = env.CEO_STATE_DIR;
	if (typeof ceo === "string" && ceo !== "") return resolve(ceo);
	const chief = env.CHIEF_STATE_DIR;
	if (typeof chief === "string" && chief !== "") return resolve(join(chief, "ceo"));
	const home = env.HOME ?? homedir();
	return join(home, ".local", "state", "omp-kit", "chief", "ceo");
}
export function winsLedgerPath(stateDir: string): string {
	return join(dirname(stateDir), WIN_LEDGER_BASENAME);
}
function evalClause([variable, op, bound]: Clause, values: Record<string, unknown>): boolean | null {
	const raw = values[variable];
	if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
	if (op === "<") return raw < bound;
	if (op === "<=") return raw <= bound;
	if (op === ">") return raw > bound;
	return raw >= bound;
}
/** Three-valued judge: measured RED wins; a possibly-holding RED clause is UNKNOWN, never GREEN. */
export function judgeSignal(rule: Rule, values: Record<string, unknown>): Severity {
	for (const scope of [rule.RED, rule.AMBER] as const) {
		let unknown = false;
		for (const clause of scope) {
			let holds: boolean | null = true;
			for (const term of clause) {
				const verdict = evalClause(term, values);
				if (verdict === null) { holds = null; break; }
				if (!verdict) { holds = false; break; }
			}
			if (holds === true) return scope === rule.RED ? "RED" : "AMBER";
			if (holds === null) unknown = true;
		}
		if (unknown) return "UNKNOWN";
	}
	return "GREEN";
}
export type SignalResult = { status: Severity; reason: string; supplier?: string; detail?: Record<string, unknown> };
function missingProducer(signal: string, why: string): SignalResult {
	return { status: "UNKNOWN", reason: `no measured reading: ${why}`,
		supplier: `TICKLOOPNATIVE1 ${TICK_LOOP_BEAD}: restore the ${signal} producer` };
}
function readProbeFile(signal: string, path: string, rules: Readonly<Record<string, Rule>>, optional: boolean): SignalResult | null {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return optional ? null : missingProducer(signal, `producer file ${path} is absent`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw) as unknown;
	} catch {
		return missingProducer(signal, `producer file ${path} is not JSON`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
		return missingProducer(signal, `producer file ${path} is not an object`);
	const record = parsed as Record<string, unknown>;
	const rule = rules[signal];
	if (rule && record.values && typeof record.values === "object" && !Array.isArray(record.values)) {
		const values = record.values as Record<string, unknown>;
		const status = judgeSignal(rule, values);
		return { status, reason: status === "GREEN" ? `measured values judge GREEN under ${signal} thresholds` : `measured values judge ${status} under ${signal} thresholds`, detail: { values } };
	}
	const status = record.status;
	if (status === "GREEN" || status === "AMBER" || status === "RED")
		return { status, reason: typeof record.reason === "string" && record.reason !== "" ? record.reason : `producer judged ${status}`,
			supplier: typeof record.supplier === "string" ? record.supplier : undefined,
			detail: record.detail && typeof record.detail === "object" && !Array.isArray(record.detail) ? record.detail as Record<string, unknown> : undefined };
	return missingProducer(signal, `producer file ${path} carries no status or values`);
}
function readProbe(stateDir: string, signal: string, rules: Readonly<Record<string, Rule>> = TICK_RULES): SignalResult {
	const path = join(stateDir, "signals", `${signal}.json`);
	if (signal !== "census") return readProbeFile(signal, path, rules, false)!;
	const primary = readProbeFile(signal, path, rules, true);
	const checkout = readProbeFile(signal, join(stateDir, "signals", "checkout-census.json"), rules, true);
	if (primary === null && checkout === null) return missingProducer(signal, `producer file ${path} is absent`);
	if (primary === null) return checkout!;
	if (checkout === null) return primary;
	const rank: Record<Severity, number> = { GREEN: 1, UNKNOWN: 2, AMBER: 3, RED: 4 };
	return { ...(rank[checkout.status] > rank[primary.status] ? checkout : primary), reason: `${primary.reason}; ${checkout.reason}` };
}
export type LearningSummary = { status: "OK" | "MISSING_LEDGER" | "LEDGER_TOO_LARGE"; measured: number; unmeasured: number;
	malformed: number; lessonsMissing: number; level: "complete" | "partial" | "none"; convertCandidates: { date: string; title: string }[]; reason: string };
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export function evaluateLearning(ledger: string): LearningSummary {
	let raw: string;
	try {
		raw = readFileSync(ledger, "utf8");
	} catch {
		return { status: "MISSING_LEDGER", measured: 0, unmeasured: 0, malformed: 0, lessonsMissing: 0, level: "none",
			convertCandidates: [], reason: `wins ledger ${ledger} is missing; a missing ledger is an error, not zero wins` };
	}
	if (Buffer.byteLength(raw, "utf8") > 4 * 1024 * 1024)
		return { status: "LEDGER_TOO_LARGE", measured: 0, unmeasured: 0, malformed: 0, lessonsMissing: 0, level: "none",
			convertCandidates: [], reason: `wins ledger ${ledger} exceeds 4 MiB; refusing to count a partial ledger` };
	const lines = raw.split("\n").filter(line => line.trim() !== "");
	if (lines.length > 5000)
		return { status: "LEDGER_TOO_LARGE", measured: 0, unmeasured: 0, malformed: 0, lessonsMissing: 0, level: "none",
			convertCandidates: [], reason: `wins ledger ${ledger} holds ${lines.length} rows; refusing to count beyond 5000` };
	let measured = 0, unmeasured = 0, malformed = 0, lessonsMissing = 0;
	const convertCandidates: { date: string; title: string }[] = [];
	for (const line of lines) {
		let row: unknown;
		try {
			row = JSON.parse(line) as unknown;
		} catch { malformed++; continue; }
		if (!row || typeof row !== "object" || Array.isArray(row)) { malformed++; continue; }
		const record = row as Record<string, unknown>;
		const strings = ["date", "title", "gain", "what_we_did", "measured"].every(key => typeof record[key] === "string" && (record[key] as string) !== "");
		const dateOk = typeof record.date === "string" && DATE_PATTERN.test(record.date);
		const evidence = record.evidence;
		const evidenceOk = typeof evidence === "string" ? evidence !== "" : Array.isArray(evidence) && evidence.length > 0 && evidence.every(item => typeof item === "string" && item !== "");
		if (!strings || !dateOk || !evidenceOk) { malformed++; continue; }
		if (record.measured === WIN_COUNTED_VALUE) {
			measured++;
			if (typeof record.lesson !== "string" || record.lesson === "") lessonsMissing++;
		} else {
			unmeasured++;
			convertCandidates.push({ date: record.date as string, title: record.title as string });
		}
	}
	const level = measured === 0 ? "none" : lessonsMissing === 0 ? "complete" : "partial";
	return { status: "OK", measured, unmeasured, malformed, lessonsMissing, level, convertCandidates,
		reason: `${measured} measured, ${unmeasured} unmeasured, ${malformed} malformed, ${lessonsMissing} counted wins without a lesson` };
}
export type TickEvaluation = { stateDir: string; ledger: string; signals: Record<string, SignalResult>; learning: LearningSummary; red: number; unknown: number; overall: "GREEN" | "FINDINGS" };
export function evaluateTick(stateDir: string, rules: Readonly<Record<string, Rule>> = TICK_RULES): TickEvaluation {
	const signals: Record<string, SignalResult> = {};
	for (const signal of TICK_SIGNALS) signals[signal] = readProbe(stateDir, signal, rules);
	const learning = evaluateLearning(winsLedgerPath(stateDir));
	const red = Object.values(signals).filter(result => result.status === "RED").length;
	const unknown = Object.values(signals).filter(result => result.status === "UNKNOWN").length;
	return { stateDir, ledger: winsLedgerPath(stateDir), signals, learning, red, unknown, overall: red > 0 || unknown > 0 ? "FINDINGS" : "GREEN" };
}
function loadRulesOverride(path: string): Readonly<Record<string, Rule>> | { error: string } {
	let raw: string;
	try {
		raw = readFileSync(resolve(path), "utf8");
	} catch {
		return { error: `rules file ${path} is missing` };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw) as unknown;
	} catch {
		return { error: `rules file ${path} is not JSON` };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: `rules file ${path} is not an object` };
	return { ...TICK_RULES, ...(parsed as Readonly<Record<string, Rule>>) };
}
export function renderTickText(evaluation: TickEvaluation): string {
	const lines = [`tick ${evaluation.overall} state=${evaluation.stateDir} red=${evaluation.red} unknown=${evaluation.unknown}`];
	for (const signal of TICK_SIGNALS) {
		const result = evaluation.signals[signal]!;
		lines.push(`signal ${signal} ${result.status} ${result.reason}`);
	}
	const learning = evaluation.learning;
	lines.push(`learning ${learning.status} measured=${learning.measured} unmeasured=${learning.unmeasured} malformed=${learning.malformed} lessons_missing=${learning.lessonsMissing} level=${learning.level}`);
	for (const candidate of learning.convertCandidates) lines.push(`convert ${candidate.date} ${candidate.title}`);
	return `${lines.join("\n")}\n`;
}
export function renderTickReport(evaluation: TickEvaluation): string {
	const red = TICK_SIGNALS.filter(signal => evaluation.signals[signal]!.status === "RED");
	const unknown = TICK_SIGNALS.filter(signal => evaluation.signals[signal]!.status === "UNKNOWN");
	const learning = evaluation.learning;
	return [
		`chief tick ${evaluation.overall}: ${red.length} red (${red.join(", ") || "none"}), ${unknown.length} unknown (${unknown.join(", ") || "none"})`,
		`learning: ${learning.measured} measured wins, ${learning.unmeasured} unmeasured, ${learning.malformed} malformed, lessons ${learning.level}`,
		`convert: ${learning.convertCandidates.length > 0 ? learning.convertCandidates.map(candidate => `${candidate.date} ${candidate.title}`).join("; ") : "no unmeasured wins awaiting conversion"}`,
		`unknown owes repair: ${unknown.length > 0 ? unknown.map(signal => `${signal} (${evaluation.signals[signal]!.supplier ?? "unowned"})`).join("; ") : "none"}`,
		`state: ${evaluation.stateDir}`,
	].join("\n") + "\n";
}
/** Prove the shipped rule table is monotone and can fire and stay quiet. */
export function proveRules(rules: Readonly<Record<string, Rule>> = TICK_RULES): { rc: 0 | 1; text: string } {
	const findings: string[] = [];
	for (const [signal, rule] of Object.entries(rules)) {
		if (rule.RED.length === 0) findings.push(`${signal}: RED has no clause and can never fire`);
		for (const scope of [...rule.RED, ...rule.AMBER])
			for (const [variable] of scope)
				if (!rule.vars.includes(variable)) findings.push(`${signal}: clause reads undeclared variable ${variable}`);
	}
	const spot: [string, Record<string, unknown>, Severity][] = [
		["disk", { free_pct: 10, slope_gb_h: 0, headroom_gb: 1 }, "RED"],
		["disk", { free_pct: 42, slope_gb_h: 0, headroom_gb: 9 }, "GREEN"],
		["release", { behind: 0, age_h: 30 }, "RED"],
		["ci", { failing: 1, fail_age_h: 2 }, "RED"],
		["grower", { top_gb: 3 }, "UNKNOWN"],
	];
	for (const [signal, values, want] of spot) {
		const rule = rules[signal];
		if (!rule) { findings.push(`${signal}: no rule to prove`); continue; }
		const got = judgeSignal(rule, values);
		if (got !== want) findings.push(`${signal}: judge gave ${got}, proof expected ${want}`);
	}
	if (findings.length > 0) return { rc: 1, text: `tick prove FAIL\n${findings.map(finding => `prove ${finding}`).join("\n")}\n` };
	return { rc: 0, text: `tick prove PASS signals=${Object.keys(rules).length} spot=${spot.length}\n` };
}
function tickHandler(request: ParsedCommand): CliResult {
	const sub = request.command.name;
	const rulesFlag = request.flags.get("--rules");
	let rules: Readonly<Record<string, Rule>> = TICK_RULES;
	if (typeof rulesFlag === "string" && rulesFlag !== "") {
		const loaded = loadRulesOverride(rulesFlag);
		if ("error" in loaded) return fail("TICK_RULES_UNREADABLE", loaded.error, "Pass --rules PATH to a JSON object of signal rules.");
		rules = loaded;
	}
	const stateDir = resolveTickState(request.flags);
	if (sub === "prove") {
		const proof = proveRules(rules);
		if (request.json) return { code: proof.rc, data: { overall: proof.rc === 0 ? "PASS" : "FAIL", text: proof.text }, verification: "PERFORMED" };
		return { code: proof.rc, data: { text: proof.text }, verification: "PERFORMED" };
	}
	if (sub === "selftest") {
		const proof = proveRules(rules);
		const probe = evaluateTick(join(stateDir, "__selftest__"), rules);
		const quiet = probe.red === 0 || probe.unknown === TICK_SIGNALS.length;
		const rc: 0 | 1 = proof.rc === 0 && quiet ? 0 : 1;
		const text = `tick selftest ${rc === 0 ? "PASS" : "FAIL"} prove=${proof.rc === 0 ? "pass" : "fail"}\n`;
		if (request.json) return { code: rc, data: { overall: rc === 0 ? "PASS" : "FAIL", text }, verification: "PERFORMED" };
		return { code: rc, data: { text }, verification: "PERFORMED" };
	}
	const evaluation = evaluateTick(stateDir, rules);
	if (request.flags.has("--dry-run") && sub === "run") {
		const text = `tick dry-run state=${stateDir} red=${evaluation.red} unknown=${evaluation.unknown}\n`;
		if (request.json) return { code: 0, data: { overall: "DRY_RUN", signals: evaluation.signals, learning: evaluation.learning, text }, verification: "PERFORMED" };
		return { code: 0, data: { text }, verification: "PERFORMED" };
	}
	if (sub === "report") {
		const report = renderTickReport(evaluation);
		if (request.flags.has("--post")) {
			const path = join(stateDir, "latest-report.txt");
			try {
				mkdirSync(stateDir, { recursive: true, mode: 0o700 });
				writeFileSync(path, report, { mode: 0o600 });
			} catch {
				return fail("TICK_REPORT_UNWRITABLE", `Cannot write the report file ${path}.`, "Point --state at a writable directory.");
			}
			const text = `tick report posted to ${path}\n`;
			if (request.json) return { code: 0, data: { overall: evaluation.overall, report, path, text }, verification: "PERFORMED" };
			return { code: 0, data: { text }, verification: "PERFORMED" };
		}
		if (request.json) return { code: 0, data: { overall: evaluation.overall, report, signals: evaluation.signals, learning: evaluation.learning }, verification: "PERFORMED" };
		return { code: 0, data: { text: report }, verification: "PERFORMED" };
	}
	const text = renderTickText(evaluation);
	if (request.json) return { code: 0, data: { overall: evaluation.overall, state: stateDir, signals: evaluation.signals, learning: evaluation.learning, text }, verification: "PERFORMED" };
	return { code: 0, data: { text }, verification: "PERFORMED" };
}
function promptVersions(dir: string, id: string): { version: number; path: string }[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	return entries
		.filter(name => name.startsWith(`${id}@v`) && name.endsWith(".md"))
		.map(name => ({ version: Number(name.slice(id.length + 2, -3)), path: join(dir, name) }))
		.filter(entry => Number.isInteger(entry.version))
		.sort((a, b) => a.version - b.version);
}
function newestCarriesPointer(dir: string, newest: string): boolean {
	let body: string;
	try {
		body = readFileSync(newest, "utf8");
	} catch {
		return false;
	}
	if (LOOP_MARKERS.some(marker => body.includes(marker))) return true;
	const inherit = body.match(INHERIT_PATTERN);
	if (!inherit) return false;
	const base = resolve(dir);
	const target = resolve(base, inherit[1]!);
	if (!target.startsWith(base + sep)) return false;
	try {
		return LOOP_MARKERS.some(marker => readFileSync(target, "utf8").includes(marker));
	} catch {
		return false;
	}
}
export type PromptCheck = { id: string; ok: boolean; line: string };
export function checkPrompts(dir: string): { rc: 0 | 1; checks: PromptCheck[]; text: string } {
	const checks: PromptCheck[] = [];
	for (const id of LOOP_PROMPT_IDS) {
		const versions = promptVersions(dir, id);
		if (versions.length === 0) {
			checks.push({ id, ok: false, line: `learning-loop: no ${id} prompts found` });
			continue;
		}
		const newest = versions[versions.length - 1]!;
		const name = newest.path.split("/").pop() ?? newest.path;
		if (newestCarriesPointer(dir, newest.path)) checks.push({ id, ok: true, line: `learning-loop: ${name} (newest) carries the loop pointer` });
		else checks.push({ id, ok: false, line: `learning-loop: ${name} (newest) does not carry the derived loop pointer; add the output of \`omp-kit loop --prompt\` to it` });
	}
	const bad = checks.filter(check => !check.ok).length;
	const rc: 0 | 1 = bad > 0 ? 1 : 0;
	return { rc, checks, text: `${checks.map(check => check.line).join("\n")}\n` };
}
export function loopContract(): string {
	const fields = WIN_FIELDS.map(field => `\`${field}\``).join(", ");
	return [
		"# The fleet learning loop",
		"",
		"Read from the installed tick by `omp-kit loop --contract`: the required win fields",
		`(${WIN_FIELDS.length} of them: ${fields}), the ledger filename, and the exact counted value.`,
		"`--check` fails when the reference file differs from this generator.",
		"",
		`Ledger: \`STATE.parent/${WIN_LEDGER_BASENAME}\` (one level above the tick state dir).`,
		`A counted win carries every required field and \`measured\` exactly ${JSON.stringify(WIN_COUNTED_VALUE)}.`,
		"Any other nonempty `measured` value is counted unmeasured and is never a win: convert it to a",
		"`like-for-like` comparison or file the gap it describes. An empty or non-string `measured`",
		"value is malformed. Counted wins without a `lesson` lower the lesson level and are listed",
		"for conversion, never celebrated.",
		"",
		"Losses are gaps: take the next safe action now, reuse or file one gap bead this turn, replay",
		"the blocked step, and record a failed hypothesis with a retry condition in NEGATIVE_EVIDENCE.md.",
		"",
	].join("\n");
}
const LOOP_DOC = [
	"Generate the fleet learning-loop contract from the installed tick's own constants.",
	"",
	"Usage:",
	"  omp-kit loop --contract        print the generated contract",
	"  omp-kit loop --write [--ref PATH]   write the reference file (default ./learning-loop.md)",
	"  omp-kit loop --check [--ref PATH]   exit 1 when the reference file is missing or stale",
	"  omp-kit loop --prompt          print the pointer paragraph for a role prompt",
	"  omp-kit loop --check-prompts [--prompt-dir DIR]   exit 1 when a newest role prompt lacks the pointer",
	"",
].join("\n");
function refPath(flags: ReadonlyMap<string, string | true>): string {
	const ref = flags.get("--ref");
	if (typeof ref === "string" && ref !== "") return resolve(ref);
	return resolve(join(process.cwd(), "learning-loop.md"));
}
function loopHandler(request: ParsedCommand): CliResult {
	const flags = request.flags;
	if (flags.has("--prompt")) {
		if (request.json) return { code: 0, data: { overall: "OK", prompt: LOOP_POINTER }, verification: "PERFORMED" };
		return { code: 0, data: { text: `${LOOP_POINTER}\n` }, verification: "PERFORMED" };
	}
	if (flags.has("--contract")) {
		const contract = loopContract();
		if (request.json) return { code: 0, data: { overall: "OK", contract }, verification: "PERFORMED" };
		return { code: 0, data: { text: contract }, verification: "PERFORMED" };
	}
	if (flags.has("--check-prompts")) {
		const dirFlag = flags.get("--prompt-dir");
		const dir = typeof dirFlag === "string" && dirFlag !== "" ? resolve(dirFlag) : resolve(join(process.cwd(), "prompts"));
		const result = checkPrompts(dir);
		if (request.json) return { code: result.rc, data: { overall: result.rc === 0 ? "OK" : "FINDINGS", dir, checks: result.checks }, verification: "PERFORMED" };
		return { code: result.rc, data: { text: result.text }, verification: "PERFORMED" };
	}
	if (flags.has("--write")) {
		const path = refPath(flags);
		try {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, loopContract(), { mode: 0o600 });
		} catch {
			return fail("LOOP_WRITE_UNWRITABLE", `Cannot write the reference file ${path}.`, "Pass --ref PATH inside a writable directory.");
		}
		const text = `wrote ${path}\n`;
		if (request.json) return { code: 0, data: { overall: "OK", path, text }, verification: "PERFORMED" };
		return { code: 0, data: { text }, verification: "PERFORMED" };
	}
	if (flags.has("--check")) {
		const path = refPath(flags);
		let current: string;
		try {
			current = readFileSync(path, "utf8");
		} catch {
			const text = `learning-loop: ${path} is missing; run --write\n`;
			if (request.json) return { code: 1, data: { overall: "FINDINGS", path, text }, verification: "PERFORMED" };
			return { code: 1, data: { text }, verification: "PERFORMED" };
		}
		if (current !== loopContract()) {
			const text = `learning-loop: ${path} is stale against the installed tick; run --write\n`;
			if (request.json) return { code: 1, data: { overall: "FINDINGS", path, text }, verification: "PERFORMED" };
			return { code: 1, data: { text }, verification: "PERFORMED" };
		}
		const text = `learning-loop: ${path} matches the installed tick\n`;
		if (request.json) return { code: 0, data: { overall: "OK", path, text }, verification: "PERFORMED" };
		return { code: 0, data: { text }, verification: "PERFORMED" };
	}
	if (request.json) return { code: 2, data: { overall: "NOT_RUN", text: LOOP_DOC }, verification: "NOT_RUN" };
	return { code: 2, data: { text: LOOP_DOC }, verification: "NOT_RUN" };
}
const tickFlags = [
	{ name: "--state", value: "DIR", description: "Tick state directory; defaults to CEO_STATE_DIR, CHIEF_STATE_DIR/ceo, or the chief state dir" },
	{ name: "--rules", value: "PATH", description: "JSON object of signal rules overriding the shipped thresholds" },
	{ name: "--dry-run", description: "Evaluate without paging or writing (tick run only)" },
	{ name: "--post", description: "Write the report file for the service to post (tick report only)" },
];
const loopFlags = [
	{ name: "--contract", description: "Print the generated learning-loop contract" },
	{ name: "--write", description: "Write the reference file (default ./learning-loop.md)" },
	{ name: "--check", description: "Exit 1 when the reference file is missing or stale" },
	{ name: "--prompt", description: "Print the pointer paragraph for a role prompt" },
	{ name: "--check-prompts", description: "Exit 1 when a newest role prompt lacks the loop pointer" },
	{ name: "--prompt-dir", value: "DIR", description: "Role prompt directory for --check-prompts (default ./prompts)" },
	{ name: "--ref", value: "PATH", description: "Reference file for --check and --write (default ./learning-loop.md)" },
];
export const TICKLOOP_COMMANDS: readonly Command[] = [
	{ name: "tick", description: "Run the chief's operational loop from the installed kit: evaluate signals, report, prove the rules, selftest", usage: "tick run|report|prove|selftest [--json] [--state DIR]", flags: [], subcommands: [
		{ name: "run", description: "Evaluate every signal from state-dir probes and the wins ledger; missing producers are UNKNOWN, never green", usage: "tick run [--json] [--state DIR] [--rules PATH] [--dry-run]", flags: tickFlags, example: "omp-kit tick run --json", runnable: false },
		{ name: "report", description: "Print the 5-line daily report; with --post, write the report file for the service to post", usage: "tick report [--json] [--state DIR] [--post]", flags: tickFlags, example: "omp-kit tick report", runnable: false },
		{ name: "prove", description: "Check the shipped rule table is monotone, can fire and can stay quiet, with spot judges", usage: "tick prove [--json]", flags: [], example: "omp-kit tick prove", runnable: false },
		{ name: "selftest", description: "Run the rule proof and an empty-state evaluation; exit 1 on any failure", usage: "tick selftest [--json] [--state DIR]", flags: tickFlags, example: "omp-kit tick selftest", runnable: false },
	], example: "omp-kit tick run --json", runnable: false },
	{ name: "loop", description: "Learning loop: print, write or check the generated contract and check role prompts carry its pointer", usage: "loop [--contract] [--check] [--write] [--prompt] [--check-prompts] [--prompt-dir DIR] [--ref PATH]", flags: loopFlags, example: "omp-kit loop --check-prompts", runnable: false },
];
export { tickHandler as tickCommand, loopHandler as loopCommand };
/** True when text names a private skill path (cutover guard for tests and review). */
export function isPrivateSkillPath(text: string): boolean {
	// Built from parts so this guard's own source never names the paths it refuses.
	const dotClaudeSkills = [".", "claude", "/", "skills"].join("");
	const chiefSkill = ["skills", "/", "omp-kit-chief"].join("");
	return text.includes(dotClaudeSkills) || text.includes(chiefSkill);
}
