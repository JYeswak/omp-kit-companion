#!/usr/bin/env bun
/**
 * ttsr-harness.ts — G1 compile, coverage, G2 wire cases, G3 streamed-prefix sweep,
 * CLI crosscheck, and G5 corpus fire-rate report for omp-kit's managed rules.
 *
 * Everything runs through omp's own TtsrManager, loaded from OMP_SRC, with the match
 * context the live path builds (session/ttsr-coordinator.ts #checkStream):
 *   bash        raw partial JSON of the arguments, accumulated with checkDelta per chunk,
 *               then checkSnapshot(JSON.stringify(args)) at toolcall_end;
 *   write/edit  the decoded content digest, via checkSnapshot (it replaces the buffer), and
 *               astCondition rules via checkAstSnapshot once, at toolcall_end (#checkAstStream);
 *   text        checkDelta, accumulated.
 *
 * Usage:
 *   bun scripts/ttsr-harness.ts --observe --rule NAME (--line N | --lines N,N,...) [--rules DIR] [--cases FILE] [--rule-sha256 EXPECTED_SHA] [--timeout-ms N]
 *   Bind an external selection with --rule-sha256; without it, output names observed bytes but cannot reject substitution.
 *   Observation workers use a disposable HOME/XDG/tmp and preserve stderr; invoking Bun's own cache is caller-managed.
 *   bun scripts/ttsr-harness.ts --gate [--rules DIR] [--cases FILE] | --gate-json [--rules DIR] [--cases FILE]
 *   bun scripts/ttsr-harness.ts --selftest
 *   bun scripts/ttsr-harness.ts --cli-crosscheck [--jobs N]
 *   bun scripts/ttsr-harness.ts --corpus [--limit-files N] [--out reports/corpus-fire-rate.tsv]
 * Env: OMP_SRC (omp TypeScript source dir), OMP_BIN (omp executable, default `omp`).
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { LoadedRule, Rule } from "./rule-class.ts";
import { resolveOmpIdentity, verifyTernOmpSource } from "../src/paths.ts";
import { check as durabilityCheck } from "../src/fleet-guard/durability.ts";
import { checkBypassEnvironment } from "../src/fleet-guard/git.ts";
import { checkPlutilInPlace } from "../src/fleet-guard/plutil.ts";
import { mechanicalVerdicts as admissionVerdicts, AdmissionUnknownError, NONDETERMINISM_ERROR, PARTITION_ERROR } from "../src/mechanical-admission.ts";
import { CASE_HEADER, parseCaseCorpus, type CorpusCase, type CaseReferenceFacts } from "../src/case-corpus.ts";
import { createTestCaseReporter, type TestCaseReporter } from "../src/test-case-report.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";

const KIT = path.resolve(import.meta.dir, "..");
// Archive-based gates extract under var/agent-tmp. Resolve fixture-relative paths against the
// logical checkout instead, or the disposable archive path makes normal repo files look like scratch.
const caseCwdOverride = process.env.OMP_KIT_CASE_CWD;
const CASE_CWD = caseCwdOverride ? path.resolve(caseCwdOverride) : "/__omp_case_root__";
// The rule loader and this harness must read the same installed omp package.
const OMP_BIN = process.env.OMP_BIN ?? "omp";
// A separate process is required: a pathological synchronous matcher can block JS timers.
// The worker never calls a model or reads an operator profile; it receives the selected fixture.
if (process.argv.includes("--observe") && !process.argv.includes("--observe-child")) {
	const option = (flag: string): string => {
		const index = process.argv.indexOf(flag);
		return index < 0 ? "" : process.argv[index + 1] ?? "";
	};
	const rule = option("--rule");
	const caseLine = Number(option("--line"));
	const rawTimeout = option("--timeout-ms");
	const timeoutMs = rawTimeout === "" ? 30_000 : Number(rawTimeout);
	if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
		console.log(JSON.stringify({ status: "UNAVAILABLE", rule, case_line: caseLine, reason: "INVALID_TIMEOUT", evaluator: "UNAVAILABLE" }));
		process.exit(1);
	}
	// Importing OMP initializes its logger. Keep those writes, caches and profiles
	// inside an owned worker directory, just as the packaged runtime does.
	const privateDir = ownedTmp("omp-kit-observe"), privateRoot = privateDir.path;
	let exitCode = 1;
	let timer: NodeJS.Timeout | undefined;
	try {
		const env: Record<string, string> = {};
		for (const key of ["PATH", "LANG", "LC_ALL", "CI", "NO_COLOR", "OMP_SRC"]) {
			const value = process.env[key];
			if (value !== undefined) env[key] = value;
		}
		// Resolve before replacing HOME/BUN_INSTALL. Otherwise standalone OMP resolves
		// its source cache inside every disposable HOME and reinstalls the package,
		// consuming the evaluator deadline before any native match can run.
		env.OMP_SRC ??= resolveOmpIdentity(process.env).source;
		for (const [key, directory] of [
			["HOME", "home"], ["TMPDIR", "tmp"], ["XDG_CONFIG_HOME", "xdg-config"],
			["XDG_CACHE_HOME", "xdg-cache"], ["XDG_DATA_HOME", "xdg-data"],
			["XDG_STATE_HOME", "xdg-state"], ["BUN_INSTALL", "bun-install"],
		] as const) {
			const directoryPath = path.join(privateRoot, directory);
			fs.mkdirSync(directoryPath);
			env[key] = directoryPath;
		}
		env.TMP = env.TEMP = path.join(privateRoot, "tmp");
		env.OMP_BIN = OMP_BIN;
		env.BUN_BE_BUN = "1";
		// Only the named clock-bound test control crosses the isolated worker boundary.
		const clockBoundControl = process.env.TTSR_TEST_CLOCK_BOUND_CONTROL;
		if (clockBoundControl) env.TTSR_TEST_CLOCK_BOUND_CONTROL = clockBoundControl;
		const worker = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2), "--observe-child"], {
			env, stdout: "pipe", stderr: "pipe",
		});
		let timedOut = false;
		timer = setTimeout(() => { timedOut = true; worker.kill("SIGKILL"); }, timeoutMs);
		const [code, stdout, stderr] = await Promise.all([
			worker.exited,
			new Response(worker.stdout).text(),
			new Response(worker.stderr).text(),
		]);
		if (stderr) process.stderr.write(stderr);
		if (timedOut) {
			console.log(JSON.stringify({ status: "UNAVAILABLE", rule, case_line: caseLine, reason: "EVALUATOR_TIMEOUT", evaluator: "UNAVAILABLE" }));
		} else {
			if (stdout) process.stdout.write(stdout);
			if (code !== 0 && !stdout.trim()) {
				console.log(JSON.stringify({ status: "UNAVAILABLE", rule, case_line: caseLine, reason: "MATCHER_CHILD_FAILED", evaluator: "UNAVAILABLE" }));
			}
			exitCode = code ?? 1;
		}
	} finally {
		clearTimeout(timer);
		privateDir.cleanup();
	}
	process.exit(exitCode);
}

let OMP_SRC!: string;
let loadRuleFile!: (file: string) => LoadedRule;
let loadRules!: (dir: string) => LoadedRule[];
let ttsrMod!: Record<string, unknown>;
let ruleMod!: Record<string, unknown>;
try {
	// OMP_SRC and its native modules are selected at runtime. An unavailable matcher cannot
	// be reported as a quiet rule when the caller requested a structured witness.
	const loader = await import("./rule-class.ts");
	({ OMP_SRC, loadRuleFile, loadRules } = loader);
	ttsrMod = await import(path.join(OMP_SRC, "export/ttsr.ts"));
	ruleMod = await import(path.join(OMP_SRC, "capability/rule.ts"));
} catch (error) {
	if (!process.argv.includes("--observe")) throw error;
	const value = (flag: string) => {
		const index = process.argv.indexOf(flag);
		return index < 0 ? "" : process.argv[index + 1] ?? "";
	};
	console.log(JSON.stringify({ status: "UNAVAILABLE", rule: value("--rule"), case_line: Number(value("--line")), reason: "MATCHER_IMPORT_FAILED", evaluator: "UNAVAILABLE", detail: String(error) }));
	process.exit(1);
}

type Source = "text" | "thinking" | "tool";
interface MatchContext {
	source: Source;
	toolName?: string;
	filePaths?: string[];
	streamKey?: string;
}
interface Manager {
	addRule(rule: Rule): boolean;
	checkDelta(delta: string, ctx: MatchContext): Rule[];
	checkSnapshot(snapshot: string, ctx: MatchContext): Rule[];
	/** astCondition rules; omp runs this once per edit/write tool call, at toolcall_end. */
	checkAstSnapshot(snapshot: string, ctx: MatchContext): Promise<Rule[]>;
}
const TtsrManager = ttsrMod.TtsrManager as new (settings?: Record<string, unknown>) => Manager;
const compileRuleCondition = ruleMod.compileRuleCondition as (pattern: string) => RegExp;

// The one ttsr block every profile resolves to; the harness matches under the same settings.
const POLICY = JSON.parse(fs.readFileSync(path.join(KIT, "policy/ttsr.json"), "utf8")) as Record<string, unknown>;
const SETTINGS = { ...POLICY, enabled: true, disabledRules: [] };

// ---------------------------------------------------------------- rules
// Loading and classification live in rule-class.ts, over omp's own parser, so the harness,
// the live suite and the manifest cannot classify one file three ways.

// Same token grammar as TtsrManager#parseToolScopeToken (export/ttsr.ts). A token that fails
// it is logged and skipped live, which silently narrows or kills the rule.
const SCOPE_TOKEN = /^(?:(?<prefix>tool)(?::(?<tool>[a-z0-9_-]+))?|(?<bare>[a-z0-9_-]+))(?:\((?<path>[^)]+)\))?$/i;
function invalidScopeTokens(rule: Rule): string[] {
	const bad: string[] = [];
	for (const raw of rule.scope ?? []) {
		const t = raw.trim();
		if (t.length === 0) continue;
		const lower = t.toLowerCase();
		if (["text", "thinking", "tool", "toolcall"].includes(lower)) continue;
		if (!SCOPE_TOKEN.test(t)) bad.push(raw);
	}
	return bad;
}

interface G1Result {
	rule: string;
	ok: boolean;
	detail: string;
}

function g1(lr: LoadedRule, onUnavailable?: () => void): G1Result {
	const problems: string[] = [];
	// omp parses per-rule repeat keys as frontmatter and ignores them; only the profile policy
	// applies. Read them from omp's own parse, so a quoted or kebab-case key is still caught.
	const repeatKeys = ["repeatMode", "repeatGap"].filter(k => k in lr.frontmatter);
	if (repeatKeys.length > 0) problems.push(`unparsed frontmatter key(s): ${repeatKeys.join("; ")}`);
	for (const pattern of lr.rule.condition ?? []) {
		try {
			compileRuleCondition(pattern);
		} catch (error) {
			problems.push(`condition does not compile (omp drops it): ${pattern} :: ${(error as Error).message}`);
		}
	}
	const badScope = invalidScopeTokens(lr.rule);
	if (badScope.length > 0) problems.push(`invalid scope token(s) (omp skips them): ${badScope.join(", ")}`);
	// omp's ~/.agents/rules discovery drops a file whose frontmatter says `enabled: false`
	// (discoverRuleFromMarkdown); every other kit gate would still grade it GREEN.
	if (lr.frontmatter.enabled === false) problems.push("enabled: false: omp's discovery skips this file, so it never loads");
	// Blocking AST rules are accepted only when they name a live pre-execution scenario; the G4 live run is the independent pass gate.
	const astLiveScenario = lr.frontmatter.astLiveScenario;
	if (lr.cls === "tripwire" && lr.rule.interruptMode !== "prose-only" && (lr.rule.astCondition?.length ?? 0) > 0) {
		if (typeof astLiveScenario !== "string" || astLiveScenario.length === 0) {
			problems.push("astCondition on a blocking rule requires astLiveScenario evidence from a passing pre-execution live scenario");
		}
	}
	let how: string;
	if (lr.cls === "always") {
		how = "alwaysApply, no condition (system prompt)";
	} else {
		const registered = new TtsrManager(SETTINGS).addRule(lr.rule);
		if (!registered) problems.push("TtsrManager.addRule refused it: loads and never fires");
		if (!registered) onUnavailable?.();
		how = registered
			? `registers (${lr.rule.condition?.length ?? 0} condition(s), ${lr.rule.astCondition?.length ?? 0} astCondition(s))`
			: "does not register";
		// self-trigger: under gap 0 a prose-scoped rule whose body matches its own condition
		// re-fires every time the model quotes the reminder, and deferred follow-ups have no
		// loop guard (ttsr-coordinator.ts:385-410). omp's own scope logic decides whether
		// text/thinking is in scope; the body is fed as the whole buffer.
		const body = lr.rule.content ?? "";
		for (const source of ["text", "thinking"] as const) {
			const m = new TtsrManager(SETTINGS);
			if (!registered || !m.addRule(lr.rule) || !hit(m.checkSnapshot(body, { source }), lr.name)) continue;
			const spans = (lr.rule.condition ?? []).flatMap(pattern => {
				const found = compileRuleCondition(pattern).exec(body);
				return found ? [JSON.stringify(found[0])] : [];
			});
			problems.push(`self-trigger: its own body fires it as ${source} (matched ${spans.join(", ") || "?"})`);
		}
	}
	return { rule: lr.name, ok: problems.length === 0, detail: problems.length === 0 ? how : problems.join(" | ") };
}

// ---------------------------------------------------------------- cases

interface Case extends CorpusCase {
	argumentSpace?: boolean;
}

function loadCases(file: string): { cases: Case[]; errors: string[] } {
	return parseCaseCorpus(fs.readFileSync(file, "utf8"));
}

// Mirrors TtsrToolInspector#normalizePathCandidates with a stable logical case root.
function pathCandidates(raw: string, cwd = CASE_CWD): string[] {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return [];
	const input = trimmed.replaceAll("\\", "/");
	const out = new Set<string>([input]);
	if (input.startsWith("./")) out.add(input.slice(2));
	const abs = path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(cwd, trimmed);
	out.add(abs.replaceAll("\\", "/"));
	const rel = path.relative(cwd, abs).replaceAll("\\", "/");
	if (rel && rel !== "." && !rel.startsWith("../") && rel !== "..") out.add(rel);
	return [...out];
}

function contextFor(c: Case): MatchContext {
	if (c.source !== "tool") return { source: c.source };
	const ctx: MatchContext = { source: "tool", toolName: c.tool, streamKey: `toolcall:harness#${c.line}` };
	if (c.path !== "-" && c.path !== "") ctx.filePaths = pathCandidates(c.path);
	return ctx;
}

/** The live coordinator streams JSON-encoded tool arguments; snapshot is reserved for content tools. */
function wirePayload(c: Case): string {
	if (c.source === "tool" && c.tool === "bash") return JSON.stringify({ command: c.snippet });
	if (c.source === "tool" && c.tool === "eval") return JSON.stringify({ language: "py", code: c.snippet });
	if (c.source === "tool" && c.tool === "read") return JSON.stringify({ path: c.snippet });
	return c.snippet;
}
function scopeApplies(rule: Rule, c: Case): boolean {
	const scopes = rule.scope ?? [];
	if (!scopes.length) return true;
	if (c.source === "text" || c.source === "thinking") return scopes.includes(c.source);
	return scopes.some(token => token.startsWith("tool"));
}
function hit(matches: Rule[], name: string): boolean {
	return matches.some(r => r.name === name);
}
const G2_CHUNK = 7;
// Bound selected long-positive observations; the full G3 gate remains exhaustive.
const OBSERVE_FINAL_WITNESS_MIN_WIRE_LENGTH = 8 * 1024;


// Mechanical admission is not an SDK TTSR rule or a streamed matcher. Keep the
// obligation name, but dispatch finished, valid tool arguments to production.
interface AdmissionTarget {
	readonly name: string;
	evaluate: typeof durabilityCheck;
}
const SCRATCH_ADMISSION: AdmissionTarget = { name: "scratch-is-not-a-home", evaluate: durabilityCheck };
// BYPASSENV1 (ompkit-0daxx): fleet-guard refuses agent calls that set AGENT_MAIL_BYPASS/AGENT_MAIL_GUARD_MODE.
const BYPASS_ENV_ADMISSION: AdmissionTarget = { name: "fleet-guard-bypass-env", evaluate: async event => checkBypassEnvironment(event) };
// PLUTILINPLACE1 (ompkit-ffb85): fleet-guard refuses plutil edits that write over their input (no `-o`), in every session.
const PLUTIL_IN_PLACE_ADMISSION: AdmissionTarget = { name: "fleet-guard-plutil-in-place", evaluate: async event => checkPlutilInPlace(event) };
const ADMISSIONS: readonly AdmissionTarget[] = [SCRATCH_ADMISSION, BYPASS_ENV_ADMISSION, PLUTIL_IN_PLACE_ADMISSION];
type PayloadTarget = Rule | AdmissionTarget;
function isAdmissionTarget(value: PayloadTarget | LoadedRule): value is AdmissionTarget {
	return ADMISSIONS.includes(value as AdmissionTarget);
}

/** Backend ownership belongs to the selected package, never to an external rule's name. */
function evaluationTargets(rulesDir: string) {
	const installedRules = path.join(KIT, "rules");
	const ownPackage = path.resolve(rulesDir) === installedRules ||
		(fs.existsSync(installedRules) && fs.realpathSync(rulesDir) === fs.realpathSync(installedRules));
	const admissions = ownPackage ? [...ADMISSIONS] : [];
	const rules: LoadedRule[] = [];
	const byName = new Map<string, LoadedRule | AdmissionTarget>();
	let legacyStaticPresent = false;
	for (const loaded of loadRules(rulesDir)) {
		if (ownPackage && loaded.name === SCRATCH_ADMISSION.name) legacyStaticPresent = true;
		else {
			rules.push(loaded);
			byName.set(loaded.name, loaded);
		}
	}
	for (const target of admissions) byName.set(target.name, target);
	return { rules, admissions, byName, legacyStaticPresent };
}

async function mechanicalVerdicts(c: Case, chunkWidths: readonly (number | undefined)[] = [undefined]): Promise<boolean[]> {
	const evaluator = ADMISSIONS.find(target => target.name === c.rule)?.evaluate;
	if (typeof evaluator !== "function") throw new Error(`mechanical evaluator missing: ${c.rule}`);
	// One immutable fixture and two live dispatches per case: production repository
	// facts are re-read on each dispatch, nothing is cached across cases, and the
	// verdicts must agree. Each requested chunk partition must reassemble to the
	// exact wire to share the verdict.
	return admissionVerdicts(c, chunkWidths, { kit: KIT, evaluate: evaluator });
}

function admissionFailureKind(error: unknown): "UNKNOWN" | "NONDETERMINISM" | undefined {
	if (error instanceof AdmissionUnknownError) return "UNKNOWN";
	if (error instanceof Error && error.message === NONDETERMINISM_ERROR) return "NONDETERMINISM";
	return undefined;
}
/**
 * G2: full payload through the live-shaped path. Returns the verdict at the end of the stream.
 * For edit/write, omp also runs `astCondition` rules once at toolcall_end
 * (ttsr-coordinator.ts: `toolcall_end` -> #checkAstStream), so the verdict includes them.
 */
async function g2Fires(rule: PayloadTarget, c: Case, onUnavailable?: () => void): Promise<boolean> {
	if (isAdmissionTarget(rule)) return (await mechanicalVerdicts(c))[0]!;
	if (!scopeApplies(rule, c)) return false;
	const m = new TtsrManager(SETTINGS);
	if (!m.addRule(rule)) {
		onUnavailable?.();
		return false;
	}
	const ctx = contextFor(c);
	const wire = wirePayload(c);
	if (c.source === "tool" && c.tool === "bash") {
		for (let i = 0; i < wire.length; i += G2_CHUNK) m.checkDelta(wire.slice(i, i + G2_CHUNK), ctx);
		return hit(m.checkSnapshot(wire, ctx), rule.name);
	}
	if (c.source === "tool") return hit(m.checkSnapshot(wire, ctx), rule.name) || hit(await m.checkAstSnapshot(wire, ctx), rule.name);
	return hit(m.checkSnapshot(wire, ctx), rule.name);
}

function admissionPrefixResult(c: Case, outcomes: readonly boolean[], offset = 0): { fired: number[]; length: number } {
	const length = JSON.stringify({ tool: c.tool, path: c.path, content: c.snippet }).length;
	if (outcomes.length !== offset + 3) throw new Error("mechanical admission proof is incomplete");
	for (let i = offset + 1; i < outcomes.length; i++)
		if (outcomes[i] !== outcomes[offset]) throw new Error(PARTITION_ERROR);
	return { fired: outcomes[offset] ? [length + 1] : [], length };
}

async function admissionPrefixSweep(c: Case): Promise<{ fired: number[]; length: number }> {
	const length = JSON.stringify({ tool: c.tool, path: c.path, content: c.snippet }).length;
	return admissionPrefixResult(c, await mechanicalVerdicts(c, [1, G2_CHUNK, Math.max(1, length)]));
}

async function admissionEvidence(c: Case): Promise<{ g2: boolean; fired: number[]; length: number }> {
	const length = JSON.stringify({ tool: c.tool, path: c.path, content: c.snippet }).length;
	const outcomes = await mechanicalVerdicts(c, [undefined, 1, G2_CHUNK, Math.max(1, length)]);
	return { g2: outcomes[0]!, ...admissionPrefixResult(c, outcomes, 1) };
}

/** Isolated admission fixtures in flight at once: enough to overlap Git process latency, few enough to keep each 2 s Git deadline far away. */
const ADMISSION_JOBS = 4;

/**
 * Starts `run` on every item, at most `jobs` at a time, in item order. Each returned
 * promise settles with its own item's outcome and never rejects, so a caller can
 * consume outcomes in order and still see exactly the error a serial loop would.
 */
function settleBounded<T, R>(items: readonly T[], jobs: number, run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>>[] {
	const settle: ((outcome: PromiseSettledResult<R>) => void)[] = [];
	const outcomes = items.map(() => new Promise<PromiseSettledResult<R>>(resolve => settle.push(resolve)));
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			try { settle[index]!({ status: "fulfilled", value: await run(items[index]!) }); }
			catch (reason) { settle[index]!({ status: "rejected", reason }); }
		}
	};
	for (let w = 0; w < Math.min(jobs, items.length); w++) void worker();
	return outcomes;
}

/**
 * G3 follows the native stream boundary: text and bash arguments are checked as they stream,
 * decoded write/edit content is checked once as a complete toolcall_end snapshot, and AST
 * conditions likewise run only against the completed write/edit content.
 */
async function g3Fires(rule: PayloadTarget, c: Case, onUnavailable?: () => void): Promise<{ fired: number[]; length: number }> {
	if (isAdmissionTarget(rule)) return admissionPrefixSweep(c);
	if (!scopeApplies(rule, c)) return { fired: [], length: 0 };
	const m = new TtsrManager(SETTINGS);
	const fired: number[] = [];
	const wire = wirePayload(c);
	if (!m.addRule(rule)) {
		onUnavailable?.();
		return { fired, length: wire.length };
	}
	const ctx = contextFor(c);
	const bash = c.source === "tool" && c.tool === "bash";
	if (c.source === "tool" && !bash) {
		if (hit(m.checkSnapshot(wire, ctx), rule.name)) fired.push(wire.length + 1);
	} else {
		for (let i = 1; i <= wire.length; i++) {
			const matches = m.checkDelta(wire[i - 1], ctx);
			if (hit(matches, rule.name)) fired.push(i);
		}
	}
	if (bash && hit(m.checkSnapshot(wire, ctx), rule.name)) fired.push(wire.length + 1);
	if (c.source === "tool" && !bash && hit(await m.checkAstSnapshot(wire, ctx), rule.name)) fired.push(wire.length + 1);
	return { fired, length: wire.length };
}

function show(s: string, max = 70): string {
	const one = JSON.stringify(s).slice(1, -1);
	return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function ctxLabel(c: Case): string {
	if (c.source !== "tool") return c.source;
	return c.path !== "-" ? `tool:${c.tool}(${c.path})` : `tool:${c.tool}`;
}

// ---------------------------------------------------------------- gate

interface GateReport {
	failures: string[];
	lines: string[];
	counts: { rules: number; ttsrRules: number; cases: number; quietCases: number; quietPrefixFires: number };
	checks: {
		registration: { total: number; passed: number };
		coverage: { total: number; passed: number };
		admissionRegistration: { total: number; passed: number };
		admissionCoverage: { total: number; passed: number };
		payload: { total: number; passed: number };
		prefix: { total: number; passed: number; quietCases: number; quietPassed: number };
	};
	firstFires: { rule: string; line: number; expect: string; g2: string; first_fire: number | null; wire_length: number }[];
}

function admissionGateChecks(admissions: AdmissionTarget[], cases: Case[], lines: string[], failures: string[]) {
	let registered = 0;
	let covered = 0;
	for (const target of admissions) {
		const available = typeof target.evaluate === "function";
		if (available) registered++;
		else failures.push(`G1 ${target.name}: tool-admission module unavailable`);
		lines.push(`${available ? "PASS" : "FAIL"} ADMISSION ${target.name}: production predicate available to conformance; native loader/effects qualified separately`);
		const mine = cases.filter(c => c.rule === target.name);
		const fire = mine.filter(c => c.expect === "fire").length;
		const quiet = mine.filter(c => c.expect === "quiet").length;
		const ok = fire > 0 && quiet > 0;
		if (ok) covered++;
		else failures.push(`COVERAGE ${target.name}: tool-admission fire=${fire} quiet=${quiet}`);
		lines.push(`${ok ? "PASS" : "FAIL"} admission coverage ${target.name}: fire=${fire} quiet=${quiet}`);
	}
	return { registered, covered };
}

async function runGate(rulesDir: string, casesFile: string, caseReporter: TestCaseReporter | null = null): Promise<GateReport> {
	const lines: string[] = [];
	const failures: string[] = [];
	let registrationPassed = 0;
	let coveragePassed = 0;
	let payloadPassed = 0;
	let prefixPassed = 0;
	let quietPassed = 0;
	const unavailableRules = caseReporter ? new Set<string>() : null;
	const { rules, admissions, byName, legacyStaticPresent } = evaluationTargets(rulesDir);
	if (rules.length === 0) failures.push(`G1 ${rulesDir}: no rules — an empty scan set is not a pass`);
	if (legacyStaticPresent) failures.push(`G1 ${SCRATCH_ADMISSION.name}: legacy static enforcement still present; qualified retirement is required`);

	lines.push(`== G1 selected SDK rules (${rules.length}; ${admissions.length} separate tool-admission modules; omp ${OMP_SRC})`);
	for (const lr of rules) {
		const r = g1(lr, unavailableRules ? () => { unavailableRules.add(lr.name); } : undefined);
		lines.push(`${r.ok ? "PASS" : "FAIL"} G1 ${lr.name} [${lr.cls}] ${r.detail}`);
		if (r.ok) registrationPassed++;
		if (!r.ok) failures.push(`G1 ${lr.name}: ${r.detail}`);
	}

	const { cases, errors } = loadCases(casesFile);
	for (const e of errors) failures.push(`CASES ${e}`);
	if (cases.length === 0) failures.push(`CASES ${casesFile}: no cases — an empty case set is not a pass`);
	let caseReportComplete = errors.length === 0 && cases.length > 0;

	lines.push("== coverage");
	for (const lr of rules) {
		const mine = cases.filter(c => c.rule === lr.name);
		if (lr.cls === "always") {
			if (mine.length > 0) failures.push(`COVERAGE ${lr.name}: alwaysApply rule has cases it cannot match`);
			lines.push(`SKIP coverage ${lr.name} [always]: system prompt, no stream condition`);
			continue;
		}
		const nf = mine.filter(c => c.expect === "fire").length;
		const nq = mine.filter(c => c.expect === "quiet").length;
		const ok = nf > 0 && nq > 0;
		if (ok) coveragePassed++;
		lines.push(`${ok ? "PASS" : "FAIL"} coverage ${lr.name} [${lr.cls}] fire=${nf} quiet=${nq}`);
		if (!ok) failures.push(`COVERAGE ${lr.name}: fire=${nf} quiet=${nq}`);
	}
	const { registered: admissionRegistered, covered: admissionCovered } = admissionGateChecks(admissions, cases, lines, failures);
	for (const c of cases) {
		if (!byName.has(c.rule)) failures.push(`CASES line ${c.line}: unknown rule ${c.rule}`);
	}

	const quietCases = cases.filter(c => c.expect === "quiet").length;
	lines.push("== G2 wire + G3 prefix sweep");
	let quietPrefixFires = 0;
	const firstFires: GateReport["firstFires"] = [];
	// Each admission case builds its own isolated Git fixture and its evaluator reads only
	// that fixture, so the cases are independent: they run ADMISSION_JOBS at a time here,
	// and the loop below consumes each outcome in corpus order, as the serial loop did.
	// Every fixture still in flight is removed before the gate returns or throws.
	const admissionCases = cases.filter(c => { const target = byName.get(c.rule); return target !== undefined && isAdmissionTarget(target); });
	const admissionOutcomes = settleBounded(admissionCases, ADMISSION_JOBS, admissionEvidence);
	const admissionOutcome = new Map(admissionCases.map((c, index) => [c, admissionOutcomes[index]!]));
	try {
		for (const c of cases) {
			const target = byName.get(c.rule);
			if (!target || (!isAdmissionTarget(target) && target.cls === "always")) {
				caseReportComplete = false;
				continue;
			}
			const admission = isAdmissionTarget(target);
			const rule = admission ? target : target.rule;
			// A refused registration is a setup error, not a quiet case verdict.
			let evaluated = !unavailableRules?.has(c.rule);
			if (!evaluated) caseReportComplete = false;
			const onUnavailable = caseReporter ? () => { evaluated = false; caseReportComplete = false; } : undefined;
			let evidence: { g2: boolean; fired: number[]; length: number };
			if (admission) {
				const outcome = await admissionOutcome.get(c)!;
				if (outcome.status === "rejected") {
					const error = outcome.reason;
					const kind = admissionFailureKind(error);
					if (!(error instanceof Error) || kind === undefined) throw error;
					const tag = `${c.rule} ${c.expect} ${ctxLabel(c)} line ${c.line}`;
					if (evaluated) caseReporter?.record(tag, "FAIL");
					lines.push(`FAIL ${tag} | ${error.message} | ${show(c.snippet)}`);
					failures.push(`${kind} ${tag}: ${error.message}`);
					continue;
				}
				evidence = outcome.value;
			} else evidence = { g2: await g2Fires(rule, c, onUnavailable), ...await g3Fires(rule, c, onUnavailable) };
			const { g2, fired, length } = evidence;
			const g2ok = g2 === (c.expect === "fire");
			const wire = wirePayload(c);
			let g3ok = true;
			let g3note: string;
			if (c.expect === "quiet") {
				g3ok = fired.length === 0;
				if (!g3ok) {
					quietPrefixFires++;
					const at = fired[0];
					g3note =
						at > length ? "fired at final snapshot" : `fired on prefix ${at}/${length}: …${show(wire.slice(0, at).slice(-50))}`;
				} else g3note = admission ? "quiet at final dispatch under all chunk partitions (no partial admission)" : `quiet on all ${length} prefixes`;
			} else {
				if (admission) g3ok = fired.includes(length + 1);
				g3note = admission ? (g3ok ? "fires at final dispatch under all chunk partitions" : "no final admission fire")
					: fired.length > 0 ? `first fire at ${Math.min(fired[0], length)}/${length}` : "never fired while streaming";
			}
			const ok = g2ok && g3ok;
			if (g2ok) payloadPassed++;
			if (g3ok) {
				prefixPassed++;
				if (c.expect === "quiet") quietPassed++;
			}
			const tag = `${c.rule} ${c.expect} ${ctxLabel(c)} line ${c.line}`;
			if (evaluated) caseReporter?.record(tag, ok ? "PASS" : "FAIL");
			lines.push(
				`${ok ? "PASS" : "FAIL"} ${tag} | G2 ${g2 ? "fire" : "quiet"}${g2ok ? "" : " (WRONG)"} | G3 ${g3note} | ${show(c.snippet)}`,
			);
			if (!g2ok) failures.push(`G2 ${tag}: wanted ${c.expect}, full payload ${g2 ? "fires" : "is quiet"}: ${show(wire)}`);
			if (!g3ok) failures.push(`G3 ${tag}: ${g3note}`);
			firstFires.push({ rule: c.rule, line: c.line, expect: c.expect, g2: g2 ? "fire" : "quiet",
				first_fire: fired.length > 0 ? (admission ? fired[0] : Math.min(fired[0] ?? length, length)) : null, wire_length: length });
		}
	} finally {
		await Promise.all(admissionOutcomes);
	}
	if (caseReportComplete) caseReporter?.finish();
	return {
		failures,
		lines,
		counts: {
			rules: rules.length,
			ttsrRules: rules.filter(r => r.cls !== "always").length,
			cases: cases.length,
			quietCases,
			quietPrefixFires,
		},
		checks: {
			registration: { total: rules.length, passed: registrationPassed },
			coverage: { total: rules.filter(r => r.cls !== "always").length, passed: coveragePassed },
			admissionRegistration: { total: admissions.length, passed: admissionRegistered },
			admissionCoverage: { total: admissions.length, passed: admissionCovered },
			payload: { total: cases.length, passed: payloadPassed },
			prefix: { total: cases.length, passed: prefixPassed, quietCases, quietPassed },
		},
		firstFires,
	};
}

function printGate(rep: GateReport, label: string): void {
	for (const l of rep.lines) console.log(l);
	console.log(`== summary (${label})`);
	console.log(
		`rules=${rep.counts.rules} ttsr_rules=${rep.counts.ttsrRules} cases=${rep.counts.cases} quiet_prefix_fires=${rep.counts.quietPrefixFires} failures=${rep.failures.length}`,
	);
	for (const f of rep.failures) console.log(`RED ${f}`);
	console.log(rep.failures.length === 0 ? "GATE: GREEN" : "GATE: RED");
}
function structuredGate(rep: GateReport) {
	return {
		schema_version: 1,
		status: rep.failures.length === 0 ? "PASS" : "FAIL",
		counts: {
			rules: rep.counts.rules,
			ttsr_rules: rep.counts.ttsrRules,
			cases: rep.counts.cases,
			quiet_cases: rep.counts.quietCases,
			quiet_prefix_fires: rep.counts.quietPrefixFires,
		},
		checks: {
			registration: rep.checks.registration,
			coverage: rep.checks.coverage,
			admission_registration: rep.checks.admissionRegistration,
			admission_coverage: rep.checks.admissionCoverage,
			payload: rep.checks.payload,
			prefix: {
				total: rep.checks.prefix.total,
				passed: rep.checks.prefix.passed,
				quiet_cases: rep.checks.prefix.quietCases,
				quiet_passed: rep.checks.prefix.quietPassed,
			},
		},
		failures: rep.failures,
		cases: rep.firstFires,
	};
}

// ---------------------------------------------------------------- metamorphic (MT3)

type MetamorphicRelation = "quoting" | "whitespace" | "env-prefix" | "path-form" | "chaining";

interface MetamorphicVariant { relation: MetamorphicRelation; snippet: string; path?: string; argumentSpace?: boolean; }
interface MetamorphicBreak {
	rule: string; line: number; relation: MetamorphicRelation; variant: string;
	expected: "fire" | "quiet"; observed: "fire" | "quiet";
}

/** Double-quote a snippet so it is inert inside "...": no execution, no interpolation. */
function quoteForDouble(feed: string): string {
	return feed.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/`/g, "\\`");
}

function admissionVariants(c: Case): { variants: MetamorphicVariant[]; skipped: { relation: MetamorphicRelation; reason: string }[] } {
	const variants: MetamorphicVariant[] = [{ relation: "whitespace", snippet: c.snippet, argumentSpace: true }];
	// Content stays byte-identical: Git blob identity is the admission evidence.
	const offset = c.path.indexOf("var/agent-tmp/");
	const relative = path.isAbsolute(c.path) ? (offset >= 0 ? c.path.slice(offset) : undefined) : c.path;
	if (relative !== undefined) variants.push({ relation: "path-form", snippet: c.snippet, path: `./${relative}` });
	const skipped = (["quoting", "env-prefix", "chaining"] as const).map(relation => ({
		relation, reason: "filesystem admission receives decoded arguments, not shell invocations",
	}));
	return { variants, skipped };
}

/**
 * Invariant-preserving variants of one case. Relations that cannot apply to the
 * case kind are reported as skipped with a reason instead of guessed variants.
 */
function variantsFor(c: Case, admission = false): { variants: MetamorphicVariant[]; skipped: { relation: MetamorphicRelation; reason: string }[] } {
	const variants: MetamorphicVariant[] = [];
	const skipped: { relation: MetamorphicRelation; reason: string }[] = [];
	// A bash admission sees a real shell invocation, so the shell relations below apply to it unchanged.
	if (admission && !(c.source === "tool" && c.tool === "bash")) return admissionVariants(c);
	const bash = c.source === "tool" && c.tool === "bash";
	const text = c.source === "text" || c.source === "thinking";
	if (text) {
		skipped.push({ relation: "quoting", reason: "prose in quotes is the same claim; no shell quoting model for text scope" });
		skipped.push({ relation: "whitespace", reason: "shell whitespace variants do not apply to prose" });
		skipped.push({ relation: "env-prefix", reason: "env assignment prefixes shell invocations only" });
		skipped.push({ relation: "path-form", reason: "path toggling is shell syntax, not prose" });
		skipped.push({ relation: "chaining", reason: "chaining is shell syntax" });
		return { variants, skipped };
	}
	if (bash) {
		const quoted = quoteForDouble(c.snippet);
		variants.push({ relation: "quoting", snippet: `echo "${quoted}"` });
		variants.push({ relation: "quoting", snippet: `printf '%s\\n' "${quoted}"` });
	} else {
		skipped.push({ relation: "quoting", reason: "file content is data, not an invocation" });
	}
	variants.push({ relation: "whitespace", snippet: `${c.snippet} ` });
	if (bash) variants.push({ relation: "whitespace", snippet: `  ${c.snippet}` });
	if (c.snippet.includes(" --")) variants.push({ relation: "whitespace", snippet: c.snippet.replace(" --", " \\\n--") });
	if (bash) {
		// Assignment words can precede an external command, but not Bash compound syntax.
		// Export the unrelated fixture variable before the compound command instead.
		const snippet = c.snippet.trimStart();
		const compound = /^(?:for|while|until|select|if|case|function|time|coproc)(?=\s)|^(?:\(|\{[ \t]|\[\[[ \t])/.test(snippet);
		variants.push({ relation: "env-prefix", snippet: `${compound ? "export FOO=1;" : "FOO=1"} ${c.snippet}` });
	} else {
		skipped.push({ relation: "env-prefix", reason: "env assignment prefixes shell invocations only" });
	}
	const token = /(?:^|[\s"'`(=])(\.?\/?[\w.-]+\/[\w./-]+)/.exec(c.snippet)?.[1];
	if (token && !token.startsWith("/")) {
		const toggled = token.startsWith("./") ? token.slice(2) : `./${token}`;
		variants.push({ relation: "path-form", snippet: c.snippet.replace(token, toggled) });
	} else {
		skipped.push({ relation: "path-form", reason: "snippet carries no relative path token" });
	}
	if (bash) {
		variants.push({ relation: "chaining", snippet: `true; ${c.snippet}` });
		variants.push({ relation: "chaining", snippet: `true && ${c.snippet}` });
	} else {
		skipped.push({ relation: "chaining", reason: "chaining is shell syntax" });
	}
	return { variants, skipped };
}

interface MetamorphicReport {
	breaks: MetamorphicBreak[];
	counts: { cases: number; variants: number; breaks: number; skipped: number };
}

/** Stable ratchet id for one break: rule, case line, relation, exact variant. */
export function metamorphicBreakId(b: { rule: string; line: number; relation: MetamorphicRelation; variant: string }): string {
	return `${b.rule}\t${b.line}\t${b.relation}\t${b.variant}`;
}

interface MetamorphicBaselineEntry { id: string; reason: string; }
interface MetamorphicBaselineDoc { schema_version: 1; breaks: MetamorphicBaselineEntry[]; }

function isBaselineDoc(value: unknown): value is MetamorphicBaselineDoc {
	if (typeof value !== "object" || value === null) return false;
	if (!("schema_version" in value) || value.schema_version !== 1) return false;
	if (!("breaks" in value) || !Array.isArray(value.breaks)) return false;
	return value.breaks.every((entry: unknown) =>
		typeof entry === "object" && entry !== null
		&& "id" in entry && typeof entry.id === "string" && entry.id !== ""
		&& "reason" in entry && typeof entry.reason === "string" && entry.reason !== "");
}

function loadBaseline(file: string): { ids: Set<string>; reasons: Record<string, string> } {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch (error) {
		throw new Error(`metamorphic baseline unreadable: ${file} (${(error as Error).message})`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(`metamorphic baseline is not JSON: ${file}`);
	}
	if (!isBaselineDoc(parsed)) {
		throw new Error(`metamorphic baseline schema mismatch (want schema_version 1 with breaks[{id, reason}]): ${file}`);
	}
	const ids = new Set<string>();
	const reasons: Record<string, string> = {};
	for (const entry of parsed.breaks) {
		ids.add(entry.id);
		reasons[entry.id] = entry.reason;
	}
	return { ids, reasons };
}

async function runMetamorphic(rulesDir: string, casesFile: string, caseReporter: TestCaseReporter | null = null): Promise<MetamorphicReport> {
	const { byName, legacyStaticPresent } = evaluationTargets(rulesDir);
	if (legacyStaticPresent) throw new Error("legacy scratch matcher must be qualified for retirement before final metamorphic acceptance");
	const { cases, errors } = loadCases(casesFile);
	if (errors.length > 0) throw new Error(`metamorphic cases unreadable: ${errors[0]}`);
	const breaks: MetamorphicBreak[] = [];
	let evaluated = 0;
	let variants = 0;
	let skipped = 0;
	let caseReportComplete = cases.length > 0;
	for (const c of cases) {
		const target = byName.get(c.rule);
		if (!target) throw new Error(`metamorphic evaluator/rule missing: ${c.rule}`);
		const admission = isAdmissionTarget(target);
		const rule = admission ? target : target.rule;
		const generated = variantsFor(c, admission);
		const tag = `${c.rule} ${c.expect} ${ctxLabel(c)} line ${c.line}`;
		for (const skip of generated.skipped) caseReporter?.record(`${tag} ${skip.relation}`, "SKIP");
		skipped += generated.skipped.length;
		if (generated.variants.length === 0) continue;
		evaluated += 1;
		for (const [vi, v] of generated.variants.entries()) {
			variants += 1;
			// Each variant is an independent hypothetical stream: sharing the
			// case's streamKey across different wires would let OMP's
			// per-stream state leak between evaluations.
			let variantEvaluated = true;
			const onUnavailable = caseReporter ? () => { variantEvaluated = false; caseReportComplete = false; } : undefined;
			const observed = await g2Fires(rule, { ...c, snippet: v.snippet, path: v.path ?? c.path, argumentSpace: v.argumentSpace, line: c.line * 1000 + vi }, onUnavailable) ? "fire" as const : "quiet" as const;
			const expected = v.relation === "quoting" ? "quiet" as const : c.expect;
			if (variantEvaluated) caseReporter?.record(`${tag} ${v.relation} variant ${vi + 1}`, observed === expected ? "PASS" : "FAIL");
			if (observed !== expected) {
				breaks.push({ rule: c.rule, line: c.line, relation: v.relation, variant: v.path ? `${v.path}: ${v.snippet}` : v.snippet, expected, observed });
			}
		}
	}
	if (caseReportComplete) caseReporter?.finish();
	return { breaks, counts: { cases: evaluated, variants, breaks: breaks.length, skipped } };
}

// ---------------------------------------------------------------- selftest

function writePlant(
	dir: string,
	name: string,
	p: { condition?: string; astCondition?: string; interruptMode?: string; enabled?: boolean },
	scope: string,
	body: string,
): void {
	const key = p.astCondition !== undefined ? "astCondition" : "condition";
	const value = `'${(p.astCondition ?? p.condition ?? "").replaceAll("'", "''")}'`;
	const enabled = p.enabled === false ? "enabled: false\n" : "";
	fs.writeFileSync(
		path.join(dir, `${name}.md`),
		`---\n${enabled}${key}:\n  - ${value}\nscope: "${scope}"\ninterruptMode: ${p.interruptMode ?? "always"}\n---\n${body}\n`,
	);
}

async function selftest(caseReporter: TestCaseReporter | null = null): Promise<number> {
	const tmpDir = ownedTmp("ttsr-harness-selftest"), tmp = tmpDir.path;
	const header = `${CASE_HEADER}\n`;
	interface Plant {
		id: string;
		rule: string;
		condition?: string;
		/** An ast-grep pattern instead of a regex condition. */
		astCondition?: string;
		/** Default always (a tripwire); AST arms that must pass G1 are reminders. */
		interruptMode?: string;
		/** false writes `enabled: false`, which omp's discovery skips. */
		enabled?: boolean;
		scope: string;
		cases: string;
		/** RED the gate must report for a plant; omitted for a control, which must be GREEN. */
		wantRed?: RegExp;
		/** What a control proves; set only on controls. */
		control?: string;
		body?: string;
	}
	const plants: Plant[] = [
		{
			id: "a",
			rule: "plant-embedded-inline-flag",
			condition: "foo|(?i)bar",
			scope: "text",
			cases: "plant-embedded-inline-flag\tfire\ttext\t-\t-\tbar\tplanted\t\nplant-embedded-inline-flag\tquiet\ttext\t-\t-\tbaz\tplanted\t\n",
			wantRed: /^G1 plant-embedded-inline-flag: .*does not compile/,
		},
		{
			id: "b",
			rule: "plant-prefix-close",
			condition: "\\b(br|bd)\\s+close\\b(?![^\\n]*(--reason|-r)\\s)",
			scope: "tool:bash",
			cases:
				'plant-prefix-close\tfire\ttool\tbash\t-\tbr close x\tplanted\t\nplant-prefix-close\tquiet\ttool\tbash\t-\tbr close x --reason "cargo test -> 41 passed; commit a1b2c3d"\tplanted\t\n',
			wantRed: /^G3 plant-prefix-close quiet tool:bash line 3: fired on prefix/,
		},
		{
			id: "c",
			rule: "plant-wire-blind-reason",
			condition: "\\b(br|bd)\\s+close\\b[^\\n]*(--reason|-r)\\s+[\"']?(done|implemented|fixed|complete)\\b",
			scope: "tool:bash",
			cases:
				'plant-wire-blind-reason\tfire\ttool\tbash\t-\tbr close x --reason "done"\tplanted\t\nplant-wire-blind-reason\tquiet\ttool\tbash\t-\tbr close x\tplanted\t\n',
			wantRed: /^G2 plant-wire-blind-reason fire tool:bash line 2: wanted fire, full payload is quiet/,
		},
		{
			id: "d",
			rule: "plant-self-trigger",
			condition: "zzplant_self_trigger",
			scope: "text",
			body: "Do not write zzplant_self_trigger in prose.",
			cases: "plant-self-trigger\tfire\ttext\t-\t-\tsay zzplant_self_trigger\tplanted\t\nplant-self-trigger\tquiet\ttext\t-\t-\tsay zzplant_other\tplanted\t\n",
			wantRed: /^G1 plant-self-trigger: self-trigger: its own body fires it as text \(matched "zzplant_self_trigger"\)/,
		},
		{
			id: "e",
			rule: "plant-ast-markdown",
			astCondition: "zzplant_ast_token",
			interruptMode: "never",
			scope: "tool:write(*.md)",
			cases:
				"plant-ast-markdown\tfire\ttool\twrite\tnotes.md\tzzplant_ast_token\tplanted\t\nplant-ast-markdown\tquiet\ttool\twrite\tnotes.md\tThe notes mention zzplant_ast_token in passing.\tplanted\t\n",
			// ast-grep parses the pattern in the file's language. In Markdown a pattern with no
			// metavariable matches the same text anywhere in prose (measured on omp 18.3.0), so an
			// astCondition rule must be scoped to code files: this plant must go RED.
			wantRed: /^G2 plant-ast-markdown quiet tool:write\(notes\.md\) line 3: wanted quiet, full payload fires/,
		},
		{
			id: "f",
			rule: "plant-ast-tripwire",
			astCondition: "console.log($$$A)",
			scope: "tool:write(*.ts)",
			cases:
				'plant-ast-tripwire\tfire\ttool\twrite\tsrc/app.ts\tconsole.log("x");\tplanted\t\nplant-ast-tripwire\tquiet\ttool\twrite\tsrc/app.ts\tconst s = "console.log(x)";\tplanted\t\n',
			// Correct matches, wrong mechanism: a blocking rule that omp cannot run before the tool.
			wantRed: /^G1 plant-ast-tripwire: astCondition on a blocking rule requires astLiveScenario evidence/,
		},
		{
			id: "g",
			rule: "plant-disabled",
			condition: "zzplant_disabled",
			enabled: false,
			scope: "text",
			cases: "plant-disabled\tfire\ttext\t-\t-\tsay zzplant_disabled\tplanted\t\nplant-disabled\tquiet\ttext\t-\t-\tsay zzplant_other\tplanted\t\n",
			// Its cases pass on buildRuleFromMarkdown's object; omp's discovery would never load it.
			wantRed: /^G1 plant-disabled: enabled: false: omp's discovery skips this file/,
		},
	];
	// Controls must stay GREEN, or the gate is RED on everything and proves nothing.
	const shipped = loadRuleFile(path.join(KIT, "rules/kit-close-needs-evidence.md")).rule.condition ?? [];
	const controls: Plant[] = [
		{
			id: "control-close",
			rule: "plant-control-shipped-close",
			condition: shipped[0] ?? "",
			scope: "tool:bash",
			cases:
				'plant-control-shipped-close\tfire\ttool\tbash\t-\tbr close x\tcontrol\t\nplant-control-shipped-close\tquiet\ttool\tbash\t-\tbr close x --reason "cargo test -> 41 passed; commit a1b2c3d"\tcontrol\t\n',
			control: "shipped kit-close-needs-evidence condition is GREEN on the plant-(b) cases",
		},
		{
			id: "control-self",
			rule: "plant-control-self-trigger",
			condition: "zzplant_self_trigger",
			scope: "text",
			body: "Do not write the plant token in prose.",
			cases: "plant-control-self-trigger\tfire\ttext\t-\t-\tsay zzplant_self_trigger\tcontrol\t\nplant-control-self-trigger\tquiet\ttext\t-\t-\tsay zzplant_other\tcontrol\t\n",
			control: "plant (d) with a body that describes the trigger without spelling it is GREEN",
		},
		{
			id: "control-ast",
			rule: "plant-control-ast-code",
			astCondition: "console.log($$$A)",
			interruptMode: "never",
			scope: "tool:write(*.ts)",
			cases:
				'plant-control-ast-code\tfire\ttool\twrite\tsrc/app.ts\tconsole.log("x");\tcontrol\t\nplant-control-ast-code\tquiet\ttool\twrite\tsrc/app.ts\tconst s = "console.log(x)";\tcontrol\t\n',
			control: "an astCondition-only rule fires on code and stays quiet on a string literal, so G2/G3 run omp's AST matcher",
		},
		{
			id: "control-ast-prose-only",
			rule: "plant-control-ast-prose-only",
			astCondition: "console.log($$$A)",
			interruptMode: "prose-only",
			scope: "tool:write(*.ts)",
			cases:
				'plant-control-ast-prose-only\tfire\ttool\twrite\tsrc/app.ts\tconsole.log("x");\tcontrol\t\nplant-control-ast-prose-only\tquiet\ttool\twrite\tsrc/app.ts\tconst s = "console.log(x)";\tcontrol\t\n',
			control: "astCondition under prose-only passes G1: omp never interrupts a tool-source match under it",
		},
	];
	let bad = 0;
	for (const p of [...plants, ...controls]) {
		const dir = path.join(tmp, p.id);
		fs.mkdirSync(path.join(dir, "rules"), { recursive: true });
		writePlant(path.join(dir, "rules"), p.rule, p, p.scope, p.body ?? "planted by ttsr-harness --selftest");
		fs.writeFileSync(path.join(dir, "cases.tsv"), header + p.cases);
		const rep = await runGate(path.join(dir, "rules"), path.join(dir, "cases.tsv"));
		if (p.control) {
			const ok = rep.failures.length === 0;
			caseReporter?.record(`control ${p.id}: ${p.rule}`, ok ? "PASS" : "FAIL");
			console.log(`${ok ? "ok  " : "FAIL"} control: ${p.control}`);
			for (const f of rep.failures) console.log(`       unexpected RED ${f}`);
			if (!ok) bad++;
			continue;
		}
		const wantRed = p.wantRed ?? /$^/;
		const named = rep.failures.filter(f => wantRed.test(f));
		caseReporter?.record(`plant ${p.id}: ${p.rule}`, named.length > 0 ? "PASS" : "FAIL");
		if (named.length > 0) {
			console.log(`ok   plant (${p.id}) RED as intended: ${named[0]}`);
		} else {
			bad++;
			console.log(`FAIL plant (${p.id}) ${p.rule} did NOT go RED the named way (${wantRed}); got: ${rep.failures.join(" || ") || "GREEN"}`);
		}
	}
	bad += await admissionSelftest(tmp, caseReporter);
	tmpDir.cleanup();
	console.log(bad === 0 ? "SELFTEST: all seven plants RED and named; controls GREEN" : `SELFTEST: ${bad} arm(s) failed`);
	caseReporter?.finish();
	return bad === 0 ? 0 : 1;
}

async function admissionSelftest(tmp: string, caseReporter: TestCaseReporter | null = null): Promise<number> {
	let bad = 0;
	// Dedicated mechanical controls: identical event/path/content, only real
	// index facts differ. The fixture never derives facts from `expect`.
	const mechanicalRule = SCRATCH_ADMISSION;
	const source = "export const fixtureValue = 42;";
	const mechanicalControls: Case[] = [
		{ line: 1, rule: "scratch-is-not-a-home", expect: "quiet", source: "tool", tool: "write",
			path: "var/agent-tmp/control.1/scripts/probe.mjs", snippet: source, note: "untracked disposable" },
		{ line: 2, rule: "scratch-is-not-a-home", expect: "fire", source: "tool", tool: "write",
			path: "var/agent-tmp/control.1/scripts/probe.mjs", snippet: source, note: "indexed canonical",
			reference: { tracked: { "scripts/probe.mjs": source } } },
		{ line: 3, rule: "scratch-is-not-a-home", expect: "quiet", source: "tool", tool: "write",
			path: "var/agent-tmp/control.1/report.md", snippet: "Report: packet processing completed.", note: "informational markdown" },
	];
	// Each control, its sweep and each argument/path variant is an independent isolated
	// fixture: they run ADMISSION_JOBS at a time and are consumed in the serial order, and
	// all settle before the flip plant below replaces the evaluator.
	const controlRuns = mechanicalControls.map(control => [
		() => g2Fires(mechanicalRule, control),
		async () => {
			const sweep = await g3Fires(mechanicalRule, control);
			return control.expect === "fire" ? sweep.fired.includes(sweep.length + 1) : sweep.fired.length === 0;
		},
		...variantsFor(control, true).variants.map(variant => () => g2Fires(mechanicalRule, { ...control, ...variant, path: variant.path ?? control.path })),
	]);
	const controlOutcomes = settleBounded(controlRuns.flat(), ADMISSION_JOBS, run => run());
	let nextOutcome = 0;
	for (const [index, control] of mechanicalControls.entries()) {
		const verdicts: boolean[] = [];
		let failure: string | undefined;
		for (let run = 0; run < controlRuns[index]!.length; run++) {
			const outcome = await controlOutcomes[nextOutcome++]!;
			if (outcome.status === "rejected") {
				const error = outcome.reason;
				const kind = admissionFailureKind(error);
				if (!(error instanceof Error) || kind === undefined) {
					await Promise.all(controlOutcomes);
					throw error;
				}
				failure ??= `${kind} mechanical control ${control.rule} line ${control.line}: ${control.note} | ${error.message}`;
				continue;
			}
			verdicts.push(outcome.value);
		}
		if (failure !== undefined) {
			caseReporter?.record(`mechanical control ${control.rule} line ${control.line}: ${control.note}`, "FAIL");
			console.log(`FAIL ${failure}`);
			bad++;
			continue;
		}
		const [actual, sweepOk, ...variants] = verdicts;
		const ok = actual === (control.expect === "fire") && sweepOk === true && variants.every(verdict => verdict === actual);
		caseReporter?.record(`mechanical control ${control.rule} line ${control.line}: ${control.note}`, ok ? "PASS" : "FAIL");
		console.log(`${ok ? "ok  " : "FAIL"} mechanical control: ${control.note}; final-only admission and argument/path equivalents`);
		if (!ok) bad++;
	}
	// A guard that flips its verdict on a second call from one cwd must turn the
	// gate RED: the single dispatch per partition width alone would not see it.
	const rows = [
		"scratch-is-not-a-home\tfire\ttool\twrite\tvar/agent-tmp/flip.1/report.md\t# planted\tflip fire\t",
		"scratch-is-not-a-home\tquiet\ttool\twrite\tvar/agent-tmp/flip.1/report.md\tReport: planted\tflip quiet\t",
	].join("\n");
	const flipCases = path.join(tmp, "flip-cases.tsv");
	fs.writeFileSync(flipCases, `${CASE_HEADER}\n${rows}\n`);
	const genuine = SCRATCH_ADMISSION.evaluate;
	const callsPerCwd = new Map<string, number>();
	SCRATCH_ADMISSION.evaluate = async (event, context) => {
		const cwd = context.cwd ?? "";
		const call = (callsPerCwd.get(cwd) ?? 0) + 1;
		callsPerCwd.set(cwd, call);
		const verdict = (await genuine(event, context))?.block === true;
		return (call === 2 ? !verdict : verdict) ? { block: true, reason: "planted flip" } : undefined;
	};
	let flipRep: GateReport;
	try { flipRep = await runGate(path.join(KIT, "rules"), flipCases); }
	finally { SCRATCH_ADMISSION.evaluate = genuine; }
	const flipRed = flipRep.failures.filter(f => f.startsWith("NONDETERMINISM scratch-is-not-a-home "));
	caseReporter?.record("plant flipping-admission-guard", flipRed.length === 2 ? "PASS" : "FAIL");
	if (flipRed.length === 2) console.log(`ok   plant (flip) RED as intended: ${flipRed[0]}`);
	else {
		bad++;
		console.log(`FAIL plant (flip) a guard flipping on its second call per cwd did NOT turn every admission case RED; got ${flipRed.length}/2`);
	}
	const external = path.join(tmp, "external-admission-name");
	fs.mkdirSync(external);
	writePlant(external, SCRATCH_ADMISSION.name, { condition: "PUBLIC_ADMISSION_NAME_COLLISION" }, "tool:write", "An ordinary external rule.");
	const externalTarget = evaluationTargets(external).byName.get(SCRATCH_ADMISSION.name);
	const externalCases = path.join(tmp, "external-cases.tsv");
	fs.writeFileSync(externalCases, `${CASE_HEADER}\nscratch-is-not-a-home\tfire\ttool\twrite\treport.txt\tPUBLIC_ADMISSION_NAME_COLLISION\texternal rule owns its own condition\t\n`);
	const parsed = loadCases(externalCases);
	if (parsed.errors.length) throw new Error(parsed.errors.join("; "));
	const externalCase = parsed.cases[0];
	const externalOk = externalCase !== undefined && externalTarget !== undefined && !isAdmissionTarget(externalTarget) && await g2Fires(externalTarget.rule, externalCase);
	caseReporter?.record(`control external-admission-name: ${SCRATCH_ADMISSION.name}`, externalOk ? "PASS" : "FAIL");
	console.log(`${externalOk ? "ok  " : "FAIL"} control: an external same-name rule retains its selected SDK evaluator`);
	if (!externalOk) bad++;
	return bad;
}

// ---------------------------------------------------------------- cli crosscheck

async function cliCrosscheck(jobs: number, caseReporter: TestCaseReporter | null = null): Promise<number> {
	const rules = loadRules(path.join(KIT, "rules"));
	const byName = new Map(rules.map(r => [r.name, r]));
	const { cases, errors: caseErrors } = loadCases(path.join(KIT, "cases/cases.tsv"));
	if (caseErrors.length) throw new Error(`CLI cases unreadable: ${caseErrors.join("; ")}`);
	const tmpDir = ownedTmp("ttsr-harness-cli"), tmp = tmpDir.path;
	const home = path.join(tmp, "home");
	fs.mkdirSync(home);
	// An isolated HOME can make omp-trust-guard refuse before any CLI case is meaningful.
	// Probe once before spawning the full corpus so the refusal is reported, not 429 parser errors.
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	delete env.OMP_PROFILE;
	delete env.PI_PROFILE;
	delete env.BUN_BE_BUN;
	delete env.PI_CODING_AGENT_DIR;
	env.HOME = home;
	const versionProbe = Bun.spawnSync([OMP_BIN, "--version"], { cwd: tmp, env, stdout: "pipe", stderr: "pipe" });
	const versionOutput = versionProbe.stdout.toString() + versionProbe.stderr.toString();
	const guardFailure = /omp-trust-guard: FAIL-CLOSED:[^\r\n]*/i.exec(versionOutput)?.[0];
	if (versionProbe.exitCode === 3 && guardFailure !== undefined) {
		console.log(`OMP_TRUST_GUARD_FAIL_CLOSED: ${guardFailure}`);
		tmpDir.cleanup();
		return 3;
	}
	const version = versionProbe.stdout.toString().trim();
	// Isolated HOME, no inherited profile: OMP_PROFILE would load the profile's files.
	// --rule loads only the named file.
	let disagreements = 0;
	let errors = 0;
	const todo = cases.filter(c => byName.get(c.rule)?.cls !== "always" && byName.has(c.rule));
	// The CLI producer covers SDK/non-always comparisons only: separate mechanical
	// admission and alwaysApply rows are outside this mode, not fabricated skips.
	// Any other unknown rule is a missing evaluator, so its inventory is incomplete.
	const caseReportComplete = cases.every(c => byName.has(c.rule) || ADMISSIONS.some(target => target.name === c.rule));
	const results: string[] = new Array(todo.length);
	let next = 0;
	let completedCases = 0;
	async function worker(): Promise<void> {
		while (next < todo.length) {
			const idx = next++;
			const c = todo[idx];
			const lr = byName.get(c.rule)!;
			const snippetFile = path.join(tmp, `case-${c.line}.txt`);
			fs.writeFileSync(snippetFile, wirePayload(c));
			const args = [OMP_BIN, "ttsr", "test", "--rule", lr.file, "--source", c.source];
			if (c.source === "tool") args.push("--tool", c.tool);
			if (c.path !== "-" && c.path !== "") args.push("--path", c.path);
			args.push("--json", "--file", snippetFile);
			const proc = Bun.spawn(args, { cwd: tmp, env, stdout: "pipe", stderr: "pipe" });
			const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
			const code = await proc.exited;
			let harnessEvaluated = true;
			const harness = await g2Fires(lr.rule, c, caseReporter ? () => { harnessEvaluated = false; } : undefined);
			let cli: boolean | undefined;
			let cliEvaluated = false;
			try {
				const report = JSON.parse(out.trim().split("\n").pop() ?? "") as { triggered?: { name: string }[] };
				cli = (report.triggered ?? []).some(t => t.name === c.rule);
				// Keep the original CLI verdict policy above; only genuine successful
				// checker results may contribute source-owned case counts.
				cliEvaluated = code === 0 && proc.signalCode === null
					&& typeof report === "object" && report !== null
					&& Array.isArray(report.triggered)
					&& report.triggered.every(t => typeof t === "object" && t !== null
						&& typeof t.name === "string" && t.name === c.rule);
			} catch {
				cli = undefined;
			}
			const tag = `${c.rule} ${c.expect} ${ctxLabel(c)} line ${c.line}`;
			if (cli === undefined) {
				errors++;
				results[idx] = `ERROR ${tag}: omp exit ${code}, unparseable output: ${show(out + err, 160)}`;
			} else if (cli !== harness) {
				disagreements++;
				results[idx] = `DISAGREE ${tag}: omp ttsr test=${cli ? "fire" : "quiet"} harness G2=${harness ? "fire" : "quiet"} | ${show(wirePayload(c))}`;
			} else {
				results[idx] = `AGREE ${tag}: both ${cli ? "fire" : "quiet"}`;
			}
			if (cli !== undefined && cliEvaluated && harnessEvaluated) {
				caseReporter?.record(tag, cli === harness ? "PASS" : "FAIL");
				completedCases++;
			}
		}
	}
	await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
	tmpDir.cleanup();
	for (const r of results) console.log(r);
	console.log(`== summary: ${version}, cases=${todo.length} agree=${todo.length - disagreements - errors} disagreements=${disagreements} errors=${errors}`);
	console.log(disagreements === 0 && errors === 0 ? "CROSSCHECK: GREEN" : "CROSSCHECK: RED");
	if (caseReportComplete && todo.length > 0 && completedCases === todo.length && errors === 0) caseReporter?.finish();
	return disagreements === 0 && errors === 0 ? 0 : 1;
}

// ---------------------------------------------------------------- corpus (G5)

function* walkJsonl(dir: string): Generator<string> {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) yield* walkJsonl(p);
		else if (e.isFile() && e.name.endsWith(".jsonl")) yield p;
	}
}

function corpusRoots(): string[] {
	const home = os.homedir();
	const roots = [path.join(home, ".omp/agent/sessions")];
	const profiles = path.join(home, ".omp/profiles");
	try {
		for (const p of fs.readdirSync(profiles)) roots.push(path.join(profiles, p, "agent/sessions"));
	} catch {}
	return roots;
}

async function* jsonlLines(file: string): AsyncGenerator<string> {
	const decoder = new TextDecoder();
	let carry = "";
	for await (const chunk of Bun.file(file).stream()) {
		carry += decoder.decode(chunk, { stream: true });
		let nl = carry.indexOf("\n");
		while (nl !== -1) {
			yield carry.slice(0, nl);
			carry = carry.slice(nl + 1);
			nl = carry.indexOf("\n");
		}
	}
	carry += decoder.decode();
	if (carry.length > 0) yield carry;
}

const APPROX_EDIT_FIELDS = /^(new_?text|new_?string|newText|newString|content|replacement|replace|patch|diff|input|text)$/i;

async function corpus(limitFiles: number, outFile: string, sessionsRoot: string | null): Promise<number> {
	const ompPackageRequire = createRequire(path.join(OMP_SRC, "..", "package.json"));
	const nativesPath = ompPackageRequire.resolve("@oh-my-pi/pi-natives");
	const natives = await import(nativesPath);
	const editInspect = natives.editInspect as (mode: string, json: string) => { entries: { path: string; digest: string }[] };
	const rules = loadRules(path.join(KIT, "rules")).filter(r => r.cls !== "always");
	const byName = new Map(rules.map(r => [r.name, r]));
	const matchM = new TtsrManager(SETTINGS);
	const scopeM = new TtsrManager(SETTINGS);
	for (const lr of rules) {
		matchM.addRule(lr.rule);
		// Scope probe: the same rule with a match-everything condition, so omp's own scope and
		// path-glob logic decides which events count as scanned for that rule.
		scopeM.addRule({ ...lr.rule, condition: ["[\\s\\S]*"], astCondition: [] });
	}
	type Kind = "text" | "bash" | "write" | "edit" | "edit~approx";
	const stats = new Map<string, { scanned: number; fires: number; sample: string }>();
	const bump = (rule: string, kind: Kind, fired: boolean, payload: string) => {
		const key = `${rule}\t${kind}`;
		let s = stats.get(key);
		if (!s) stats.set(key, (s = { scanned: 0, fires: 0, sample: "" }));
		s.scanned++;
		if (fired) {
			s.fires++;
			if (!s.sample) s.sample = JSON.stringify(payload).slice(1, -1).replaceAll("\t", " ").slice(0, 120);
		}
	};
	const evaluate = async (payload: string, ctx: MatchContext, kind: Kind) => {
		const inScope = scopeM.checkSnapshot(payload, ctx);
		if (inScope.length === 0) return;
		// Live, an edit/write call is matched by regex while it streams and by astCondition once
		// it ends; count either, as the coordinator does.
		const matched = matchM.checkSnapshot(payload, ctx);
		if (ctx.source === "tool" && ctx.toolName !== "bash") matched.push(...(await matchM.checkAstSnapshot(payload, ctx)));
		const fired = new Set(matched.map(r => r.name));
		for (const r of inScope) bump(r.name, kind, fired.has(r.name), payload);
	};
	const files: string[] = [];
	const roots = sessionsRoot !== null ? [sessionsRoot] : corpusRoots();
	if (sessionsRoot !== null && (!path.isAbsolute(sessionsRoot) || !fs.existsSync(sessionsRoot))) {
		console.error(`corpus: sessions root is not an absolute existing directory: ${sessionsRoot}`);
		return 2;
	}
	for (const root of roots) for (const f of walkJsonl(root)) files.push(f);
	files.sort();
	const scanFiles = limitFiles > 0 ? files.slice(0, limitFiles) : files;
	const kindCounts: Record<string, number> = {};
	let lineCount = 0;
	let parseErrors = 0;
	const versionsSeen = new Set<string>();
	const unknownVersions = new Set<string>();
	const invalidSchema = new Set<string>();
	const invalidRecords = new Set<string>();
	const started = Date.now();
	for (const [fi, file] of scanFiles.entries()) {
		for await (const line of jsonlLines(file)) {
			if (!line.includes('"assistant') && !line.includes('"version"') && !line.includes('"v"')) continue;
			let entry: { type?: string; version?: unknown; v?: unknown; message?: { role?: string; content?: unknown } };
			try {
				entry = JSON.parse(line);
			} catch {
				parseErrors++;
				continue;
			}
			if ("version" in entry && typeof entry.version !== "number") {
				invalidSchema.add(`version:${typeof entry.version}:${String(entry.version).slice(0, 32)}`);
				continue;
			}
			if ("v" in entry && typeof entry.v !== "number") {
				invalidSchema.add(`v:${typeof entry.v}:${String(entry.v).slice(0, 32)}`);
				continue;
			}
			if (typeof entry.version === "number") {
				versionsSeen.add(`version:${entry.version}`);
				if (entry.version !== 3) unknownVersions.add(`version:${entry.version}`);
			}
			if (typeof entry.v === "number") {
				versionsSeen.add(`v:${entry.v}`);
				if (entry.v !== 1) unknownVersions.add(`v:${entry.v}`);
			}
			if (entry.type === "message" && entry.message?.role === "assistant" && entry.message.content !== undefined && !Array.isArray(entry.message.content)) {
				invalidRecords.add(`${path.basename(file)}: assistant content is not an array`);
				continue;
			}
			if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
			let badRecord = false;
			for (const raw of entry.message.content as unknown[]) {
				if (raw !== null && typeof raw === "object") {
					const probe = raw as Record<string, unknown>;
					if (probe.type === "toolCall" && typeof probe.name !== "string") {
						invalidRecords.add(`${path.basename(file)}: toolCall name is not a string`);
						badRecord = true;
						break;
					}
				}
			}
			if (badRecord) continue;
			lineCount++;
			for (const block of entry.message.content as Record<string, unknown>[]) {
				if (block === null || typeof block !== "object") continue;
				if (block.type === "text" && typeof block.text === "string" && /\S/.test(block.text)) {
					kindCounts.text = (kindCounts.text ?? 0) + 1;
					await evaluate(block.text, { source: "text" }, "text");
					continue;
				}
				if (block.type !== "toolCall") continue;
				const name = String(block.name ?? "");
				const args = block.arguments;
				if (name === "bash") {
					kindCounts.bash = (kindCounts.bash ?? 0) + 1;
					const wire = typeof args === "string" ? args : JSON.stringify(args ?? {});
					await evaluate(wire, { source: "tool", toolName: "bash" }, "bash");
				} else if (name === "write" && args && typeof args === "object") {
					const a = args as Record<string, unknown>;
					if (typeof a.content !== "string") continue;
					kindCounts.write = (kindCounts.write ?? 0) + 1;
					const p = typeof a.path === "string" ? pathCandidates(a.path, "/") : undefined;
					await evaluate(a.content, { source: "tool", toolName: "write", filePaths: p }, "write");
				} else if (name === "edit" && args && typeof args === "object") {
					let entries: { path: string; digest: string }[] = [];
					for (const mode of ["hashline", "apply_patch", "patch", "replace"]) {
						try {
							entries = editInspect(mode, JSON.stringify(args)).entries.filter(e => e.digest);
						} catch {
							entries = [];
						}
						if (entries.length > 0) break;
					}
					if (entries.length > 0) {
						for (const e of entries) {
							kindCounts.edit = (kindCounts.edit ?? 0) + 1;
							await evaluate(e.digest, { source: "tool", toolName: "edit", filePaths: pathCandidates(e.path, "/") }, "edit");
						}
						continue;
					}
					// Approximate: the edit format was not parseable by any native mode, so treat
					// every new-content string field as the digest.
					const a = args as Record<string, unknown>;
					const p = typeof a.path === "string" ? pathCandidates(a.path, "/") : undefined;
					const collect = (v: unknown, key: string, out: string[]) => {
						if (typeof v === "string" && APPROX_EDIT_FIELDS.test(key)) out.push(v);
						else if (Array.isArray(v)) for (const x of v) collect(x, key, out);
						else if (v && typeof v === "object")
							for (const [k, x] of Object.entries(v as Record<string, unknown>)) collect(x, k, out);
					};
					const found: string[] = [];
					for (const [k, v] of Object.entries(a)) collect(v, k, found);
					for (const s of found) {
						kindCounts["edit~approx"] = (kindCounts["edit~approx"] ?? 0) + 1;
						await evaluate(s, { source: "tool", toolName: "edit", filePaths: p }, "edit~approx");
					}
				}
			}
		}
		if ((fi + 1) % 200 === 0) console.error(`corpus: ${fi + 1}/${scanFiles.length} files, ${lineCount} assistant messages`);
	}
	if (invalidSchema.size > 0) {
		console.error(`corpus: invalid session schema: ${[...invalidSchema].sort().join(", ")}; refusing with no partial counts`);
		return 2;
	}
	if (invalidRecords.size > 0) {
		console.error(`corpus: invalid session record: ${[...invalidRecords].sort().join("; ")}; refusing with no partial counts`);
		return 2;
	}
	if (unknownVersions.size > 0) {
		console.error(`corpus: unknown session schema versions: ${[...unknownVersions].sort().join(", ")} (seen ${[...versionsSeen].sort().join(", ") || "none"}); refusing with no partial counts`);
		return 2;
	}
	const rows: string[] = ["rule\tclass\tsource_kind\tevents_scanned\tfires\trate\tsample_fire"];
	const keyed = [...stats.entries()].map(([k, s]) => {
		const [rule, kind] = k.split("\t");
		return { rule, kind, ...s, rate: s.scanned > 0 ? s.fires / s.scanned : 0 };
	});
	keyed.sort((a, b) => b.rate - a.rate || b.fires - a.fires || a.rule.localeCompare(b.rule));
	for (const r of keyed) {
		rows.push([r.rule, byName.get(r.rule)?.cls ?? "?", r.kind, r.scanned, r.fires, r.rate.toFixed(6), r.sample].join("\t"));
	}
	for (const lr of rules) {
		if (!keyed.some(k => k.rule === lr.name)) rows.push([lr.name, lr.cls, "-", 0, 0, "0.000000", ""].join("\t"));
	}
	fs.mkdirSync(path.dirname(outFile), { recursive: true });
	fs.writeFileSync(outFile, `${rows.join("\n")}\n`);
	const secs = ((Date.now() - started) / 1000).toFixed(1);
	console.log(
		`corpus: files=${scanFiles.length}/${files.length} assistant_messages=${lineCount} parse_errors=${parseErrors} versions=[${[...versionsSeen].sort().join(",")}] events=${JSON.stringify(kindCounts)} secs=${secs}`,
	);
	console.log(`corpus: wrote ${path.relative(KIT, outFile)} (${rows.length - 1} rows)`);
	return 0;
}
type WitnessObservation =
	| { status: "OK"; rule: string; case_line: number; registration: "REGISTERED"; whole: "fire" | "quiet"; prefix: { phase: "stream" | "final"; position: number; wire_length: number } | null; evaluator: "OK"; witness: Pick<Case, "source" | "tool" | "path" | "expect">; bindings: Record<string, string>; matcher_cpu_us?: number }
	| { status: "UNAVAILABLE"; rule: string; case_line: number; reason: string; evaluator: "UNAVAILABLE"; detail?: string };

function sha256(file: string): string {
	const hash = createHash("sha256");
	const handle = fs.openSync(file, "r");
	const buffer = Buffer.allocUnsafe(64 * 1024);
	try {
		for (;;) {
			const bytes = fs.readSync(handle, buffer, 0, buffer.length, null);
			if (bytes === 0) break;
			hash.update(bytes === buffer.length ? buffer : buffer.subarray(0, bytes));
		}
	} finally {
		fs.closeSync(handle);
	}
	return hash.digest("hex");
}

async function witnessBindings(ruleFile: string, casesFile: string): Promise<Record<string, string>> {
	const matcher = path.join(OMP_SRC, "export/ttsr.ts");
	const nativeEntry = Bun.resolveSync("@oh-my-pi/pi-natives", matcher);
	const nativeRoot = path.resolve(path.dirname(nativeEntry), "..");
	const platformManifest = Bun.resolveSync(
		"@oh-my-pi/pi-natives-" + process.platform + "-" + process.arch + "/package.json",
		matcher,
	);
	const platformRoot = path.dirname(platformManifest);
	const addons = fs.readdirSync(platformRoot).filter(file => file.endsWith(".node")).sort();
	if (addons.length === 0) throw new Error("native addon bytes are unavailable for binding");
	const nativeFiles = [path.join(nativeRoot, "package.json"), path.join(nativeRoot, "native/loader-state.js"), platformManifest, ...addons.map(file => path.join(platformRoot, file))];
	const launcher = fs.realpathSync(OMP_BIN.includes("/") ? OMP_BIN : (Bun.which(OMP_BIN) ?? OMP_BIN));
	// The three dominant costs (native addons, bun runtime, OMP launcher: ~180 MB) are independent. Reading and
	// hashing them concurrently overlaps their I/O and CPU; the digests are the same bytes in the same order as the
	// sequential sha256() they replace.
	const [nativeBytes, [launcherSha256, runtimeSha256]] = await Promise.all([
		Promise.all(nativeFiles.map(async file => new Uint8Array(await Bun.file(file).arrayBuffer()))),
		Promise.all([launcher, process.execPath].map(async file => Buffer.from(await crypto.subtle.digest("SHA-256", await Bun.file(file).arrayBuffer())).toString("hex"))),
	]);
	const nativeDigest = createHash("sha256");
	nativeFiles.forEach((file, index) => nativeDigest.update(path.basename(file)).update(nativeBytes[index]!));
	return {
		omp_launcher: launcher,
		omp_launcher_sha256: launcherSha256,
		omp_package: path.resolve(OMP_SRC, ".."),
		omp_package_sha256: sha256(path.resolve(OMP_SRC, "../package.json")),
		omp_source: fs.realpathSync(OMP_SRC),
		matcher_sha256: sha256(matcher),
		omp_rule_parser_sha256: sha256(path.join(OMP_SRC, "discovery/helpers.ts")),
		native_package: fs.realpathSync(nativeRoot),
		native_sha256: nativeDigest.digest("hex"),
		kit_root: KIT,
		harness_runtime: fs.realpathSync(process.execPath),
		harness_runtime_sha256: runtimeSha256,
		kit_harness_sha256: sha256(import.meta.path),
		policy_sha256: sha256(path.join(KIT, "policy/ttsr.json")),
		rule_loader_sha256: sha256(path.join(KIT, "scripts/rule-class.ts")),
		rule_sha256: sha256(ruleFile),
		cases_sha256: sha256(casesFile),
	};
}

async function observeWitness(rulesDir: string, casesFile: string, ruleName: string, caseLine: number, expectedRuleSha: string | undefined, bindings: Record<string, string> | undefined, measureMatcherCpu: boolean): Promise<WitnessObservation> {
	const unavailable = (reason: string, detail?: string): WitnessObservation => ({ status: "UNAVAILABLE", rule: ruleName, case_line: caseLine, reason, evaluator: "UNAVAILABLE", ...(detail ? { detail } : {}) });
	if (!/^[a-z0-9][a-z0-9_-]*$/i.test(ruleName) || !Number.isSafeInteger(caseLine) || caseLine < 2) return unavailable("INVALID_SELECTION");
	if (expectedRuleSha !== undefined && !/^[a-f0-9]{64}$/.test(expectedRuleSha)) return unavailable("INVALID_SELECTION");
	let selected: Case;
	try {
		const parsed = loadCases(casesFile);
		if (parsed.errors.length > 0) return unavailable("INVALID_CASES", parsed.errors.join(" | "));
		const found = parsed.cases.find(c => c.line === caseLine);
		if (!found || found.rule !== ruleName) return unavailable("SELECTED_CASE_NOT_FOUND");
		selected = found;
	} catch (error) {
		return unavailable("CASE_FILE_UNAVAILABLE", String(error));
	}
	try {
		const pathLauncher = Bun.which("omp");
		const configured = fs.realpathSync(OMP_BIN.includes("/") ? OMP_BIN : (Bun.which(OMP_BIN) ?? OMP_BIN));
		const selectedLauncher = pathLauncher ? fs.realpathSync(pathLauncher) : null;
		const packageRoot = fs.realpathSync(path.resolve(OMP_SRC, ".."));
		const withinPackage = path.relative(packageRoot, configured);
		if (!selectedLauncher || configured !== selectedLauncher) return unavailable("OMP_IDENTITY_MISMATCH");
		if (withinPackage === ".." || withinPackage.startsWith(".." + path.sep) || path.isAbsolute(withinPackage)) {
			if (!verifyTernOmpSource(configured, OMP_SRC)) return unavailable("OMP_IDENTITY_MISMATCH");
		}
	} catch (error) {
		return unavailable("OMP_IDENTITY_MISMATCH", String(error));
	}
	const ruleFile = path.join(rulesDir, `${ruleName}.md`);
	if (!fs.existsSync(ruleFile)) return unavailable("SELECTED_RULE_NOT_FOUND");
	try {
		if (expectedRuleSha && sha256(ruleFile) !== expectedRuleSha) return unavailable("BUNDLED_SUBSTITUTION");
		const lr = loadRuleFile(ruleFile);
		if (lr.rule.question?.trim()) return unavailable("JUDGE_REQUIRED");
		const validity = g1(lr);
		if (!validity.ok) return unavailable("INVALID_RULE", validity.detail);
		// Measure inside the worker, excluding runtime startup and witness fingerprinting.
		const matcherCpuStart = measureMatcherCpu ? process.cpuUsage() : undefined;
		const matcher = new TtsrManager(SETTINGS);
		if (lr.cls === "always" || !matcher.addRule(lr.rule)) return unavailable("RULE_NOT_REGISTERED");
		const clockBoundControl = process.env.TTSR_TEST_CLOCK_BOUND_CONTROL;
		if (selected.source === "tool" && selected.tool === "bash"
			&& selected.snippet.length >= OBSERVE_FINAL_WITNESS_MIN_WIRE_LENGTH && clockBoundControl) {
			// Opt-in controls let the long-token regression prove CPU-boundness under a wall stall and extra work.
			if (clockBoundControl === "wall-stall") {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
			} else if (clockBoundControl === "slow-fire") {
				const cpuStart = process.cpuUsage();
				let work = 0;
				let usedCpu = process.cpuUsage(cpuStart);
				// Use process CPU, not elapsed wall time, so scheduler delays do not change the injected work.
				while (usedCpu.user + usedCpu.system < 4_000_000) {
					for (let i = 0; i < 16_384; i += 1) {
						work = Math.imul(work ^ i, 1_664_525) + 1_013_904_223;
					}
					usedCpu = process.cpuUsage(cpuStart);
				}
				if (work === Number.MIN_SAFE_INTEGER) throw new Error("unreachable clockbound work value");
			} else {
				throw new Error(`unsupported test-only clock-bound control: ${clockBoundControl}`);
			}
		}
		let fastFinalWitness = false;
		let finalWitnessLength = 0;
		if (selected.source === "tool" && selected.tool === "bash"
			&& selected.snippet.length >= OBSERVE_FINAL_WITNESS_MIN_WIRE_LENGTH) {
			const wire = wirePayload(selected);
			if (wire.length > OBSERVE_FINAL_WITNESS_MIN_WIRE_LENGTH
				&& hit(matcher.checkSnapshot(wire, contextFor(selected)), lr.name)) {
				fastFinalWitness = true;
				finalWitnessLength = wire.length;
			}
		}
		// A final hit is a valid terminal witness; do not replay every byte in this selected long observation.
		// runGate keeps the exhaustive G3 prefix sweep unchanged.
		const whole = fastFinalWitness || await g2Fires(lr.rule, selected);
		const { fired, length } = fastFinalWitness
			? { fired: [finalWitnessLength + 1], length: finalWitnessLength }
			: await g3Fires(lr.rule, selected);
		const matcherCpu = matcherCpuStart === undefined ? undefined : process.cpuUsage(matcherCpuStart);
		const first = fired[0];
		return {
			status: "OK", rule: lr.name, case_line: selected.line, registration: "REGISTERED",
			whole: whole ? "fire" : "quiet",
			prefix: first === undefined ? null : { phase: first > length ? "final" : "stream", position: first, wire_length: length },
			...(matcherCpu && { matcher_cpu_us: matcherCpu.user + matcherCpu.system }),
			evaluator: "OK", witness: { source: selected.source, tool: selected.tool, path: selected.path, expect: selected.expect }, bindings: bindings ?? await witnessBindings(ruleFile, casesFile),
		};
	} catch (error) {
		return unavailable("EVALUATOR_FAILED", String(error));
	}
}

// ---------------------------------------------------------------- mutants (H3)

interface MutantEdit {
	kind: string;
	condition_index: number;
	edit: string;
	source: string;
}

interface CharInfo {
	escaped: boolean;
	inClass: boolean;
	classFirst: boolean;
	depth: number;
	inFlags: boolean;
}

/** Per-character regex structure: escapes, classes (with negation/first), paren depth, (?...) flags. */
function scanPattern(src: string): CharInfo[] {
	const out: CharInfo[] = src.split("").map(() => ({ escaped: false, inClass: false, classFirst: false, depth: 0, inFlags: false }));
	let inClass = false;
	let classFirst = false;
	let depth = 0;
	let i = 0;
	while (i < src.length) {
		const ch = src[i];
		if (ch === "\\" && i + 1 < src.length) {
			out[i] = { escaped: false, inClass, classFirst: false, depth, inFlags: false };
			out[i + 1] = { escaped: true, inClass, classFirst, depth, inFlags: false };
			if (inClass) classFirst = false;
			i += 2;
			continue;
		}
		if (!inClass && ch === "(" && src[i + 1] === "?") {
			let j = i + 2;
			while (j < src.length && /[a-zA-Z]/.test(src[j] ?? "")) j++;
			if (src[j] === ")") {
				for (let k = i; k <= j; k++) out[k] = { ...out[k], inFlags: true };
				i = j + 1;
				continue;
			}
		}
		if (!inClass && ch === "[") {
			inClass = true;
			classFirst = true;
			i++;
			continue;
		}
		if (inClass && ch === "]" && !classFirst) {
			inClass = false;
			i++;
			continue;
		}
		out[i] = { ...out[i], inClass, classFirst, depth };
		if (inClass) classFirst = false;
		if (!inClass && ch === "(") depth++;
		if (!inClass && ch === ")" && depth > 0) depth--;
		i++;
	}
	return out;
}

// Widening probes: a private-use char no authored case can contain first, then
// printable fallbacks. Built by code point so no invisible literal sits in source.
const CLASS_WIDEN_PROBES: readonly string[] = [String.fromCodePoint(0xe000), "~", "_", " ", "0", "é"];

/** Token-level mutants of one condition source. Skips nothing; callers dedupe and compile-check. */
function mutateCondition(src: string, index: number): MutantEdit[] {
	const edits: MutantEdit[] = [];
	const info = scanPattern(src);
	const drop = (kind: string, edit: string, from: number, to: number): void => {
		edits.push({ kind, condition_index: index, edit, source: src.slice(0, from) + src.slice(to) });
	};
	const replace = (kind: string, edit: string, from: number, to: number, text: string): void => {
		edits.push({ kind, condition_index: index, edit, source: src.slice(0, from) + text + src.slice(to) });
	};
	const pipes: number[] = [];
	for (let i = 0; i < src.length; i++) {
		if (src[i] === "|" && !info[i]?.escaped && !info[i]?.inClass && (info[i]?.depth ?? 0) === 0) pipes.push(i);
	}
	if (pipes.length > 0) {
		const bounds = [-1, ...pipes, src.length];
		const segments: string[] = [];
		for (let b = 0; b + 1 < bounds.length; b++) segments.push(src.slice((bounds[b] ?? -1) + 1, bounds[b + 1]));
		for (let b = 0; b < segments.length; b++) {
			edits.push({ kind: "drop-alternation-branch", condition_index: index,
				edit: `drop alternation branch ${b + 1}/${segments.length}`,
				source: segments.filter((_, k) => k !== b).join("|") });
		}
	}
	for (let i = 0; i < src.length; i++) {
		const inf = info[i];
		if (!inf || inf.escaped || inf.inClass || inf.inFlags) continue;
		const ch = src[i];
		if (ch === "^") drop("drop-anchor", `drop ^ at ${i}`, i, i + 1);
		else if (ch === "$") drop("drop-anchor", `drop $ at ${i}`, i, i + 1);
		else if (ch === "+" ) replace("weaken-quantifier", `+ at ${i} to *`, i, i + 1, "*");
		else if (/[A-Za-z0-9]/.test(ch ?? "") && src[i - 1] !== "\\") replace("drop-literal", `drop literal ${ch} at ${i}`, i, i + 1, "");
		if (ch === "\\" && src[i + 1] === "b") drop("drop-word-boundary", `drop \\b at ${i}`, i, i + 2);
	}
	const brace = /\\?\{(\d+)\}/g;
	let m: RegExpExecArray | null;
	while ((m = brace.exec(src)) !== null) {
		const pos = m.index + (m[0].startsWith("\\") ? 1 : 0);
		const inf = info[pos];
		if (!inf || inf.escaped || inf.inClass || inf.inFlags) continue;
		if (m[0].startsWith("\\")) continue;
		const n = Number(m[1]);
		if (n >= 1) replace("shrink-quantifier", `{${n}} at ${pos} to {${n - 1}}`, pos, pos + m[0].length, `{${n - 1}}`);
	}
	if (!info.some(inf => inf.inFlags)) {
		edits.push({ kind: "toggle-case-flag", condition_index: index, edit: "prepend (?i)", source: `(?i)${src}` });
	} else {
		let i = 0;
		while (i < src.length) {
			if (src.startsWith("(?i)", i) && !info[i]?.escaped && !info[i]?.inClass) {
				drop("toggle-case-flag", `drop (?i) at ${i}`, i, i + 4);
				i += 4;
			} else i++;
		}
	}
	for (let i = 0; i < src.length; i++) {
		if (src[i] !== "[") continue;
		const inf = info[i];
		if (!inf || inf.escaped || inf.inClass) continue;
		let j = i + 1;
		let negated = false;
		if (src[j] === "^") {
			negated = true;
			j++;
		}
		let k = j;
		while (k < src.length) {
			if (src[k] === "\\") {
				k += 2;
				continue;
			}
			if (src[k] === "]" && k > j) break;
			k++;
		}
		if (k >= src.length) continue;
		const inner = src.slice(j, k);
		if (negated) {
			for (let p = 0; p < inner.length; p++) {
				const c = inner[p];
				if (c === "\\" || !/[A-Za-z0-9]/.test(c ?? "")) continue;
				if (p > 0 && inner[p - 1] === "\\") continue;
				edits.push({ kind: "widen-negated-class", condition_index: index,
					edit: `remove ${c} from [^...] at ${j + p} (widens)`,
					source: src.slice(0, j + p) + src.slice(j + p + 1) });
			}
		} else {
			const probe = CLASS_WIDEN_PROBES.find(c => !inner.includes(c));
			if (probe !== undefined) {
				edits.push({ kind: "widen-class", condition_index: index,
					edit: `add U+${probe.codePointAt(0)?.toString(16).toUpperCase()} to [...] at ${k} (widens)`,
					source: `${src.slice(0, k)}${probe}${src.slice(k)}` });
			}
			for (let p = 0; p < inner.length; p++) {
				const c = inner[p];
				if (!/[A-Za-z0-9]/.test(c ?? "")) continue;
				if (p > 0 && inner[p - 1] === "\\") continue;
				if (c === "-" || inner[p + 1] === "-") continue;
				edits.push({ kind: "narrow-class", condition_index: index,
					edit: `remove ${c} from [...] at ${j + p} (narrows)`,
					source: src.slice(0, j + p) + src.slice(j + p + 1) });
			}
		}
		i = k;
	}
	return edits;
}

interface MutantRuleReport {
	rule: string;
	cases: number;
	mutants: number;
	killed: number;
	score: number | null;
	skipped_compile: number;
	baseline_failures: number;
	survivors: { kind: string; edit: string; condition_index: number }[];
}

/** Baseline G2 verdicts plus quiet-prefix fire flags for one rule over its cases. */
async function baselineOutcomes(rule: Rule, cases: Case[]): Promise<{ g2: boolean[]; prefix: boolean[] }> {
	const g2: boolean[] = [];
	const prefix: boolean[] = [];
	for (const c of cases) {
		const fired = await g2Fires(rule, c);
		g2.push(fired);
		if (c.expect === "quiet" && !fired) {
			const sweep = await g3Fires(rule, c);
			prefix.push(sweep.fired.length > 0);
		} else {
			prefix.push(false);
		}
	}
	return { g2, prefix };
}

/** H3: token mutants of every condition, evaluated against the rule's own cases
 * through the real matcher. Killed means any case outcome differs from
 * baseline (G2 verdict, plus G3 quiet-prefix sweep where G2 stays quiet). */
async function runMutants(rulesDir: string, casesFile: string, budgetSecs: number, outFile: string | null): Promise<number> {
	const started = Date.now();
	const deadline = started + budgetSecs * 1000;
	const expired = (): boolean => Date.now() >= deadline;
	const { cases, errors } = loadCases(casesFile);
	if (errors.length > 0 || cases.length === 0) {
		console.error(`mutants: cases unusable: ${errors[0] ?? "no cases"}`);
		return 2;
	}
	const rules = loadRules(rulesDir).filter(r => r.cls !== "always");
	const byRule = new Map<string, Case[]>();
	for (const c of cases) {
		const list = byRule.get(c.rule) ?? [];
		list.push(c);
		byRule.set(c.rule, list);
	}
	const reports: MutantRuleReport[] = [];
	let truncated = false;
	for (const lr of rules) {
		if (expired()) {
			truncated = true;
			break;
		}
		const mine = (byRule.get(lr.name) ?? []).slice().sort((a, b) => a.line - b.line);
		const base = await baselineOutcomes(lr.rule, mine);
		const baselineFailures = mine.filter((c, i) => (base.g2[i] ? "fire" : "quiet") !== c.expect).length;
		const seen = new Set<string>();
		const mutants: MutantEdit[] = [];
		for (let ci = 0; ci < (lr.rule.condition ?? []).length; ci++) {
			const original = lr.rule.condition?.[ci] ?? "";
			for (const edit of mutateCondition(original, ci)) {
				if (edit.source === original) continue;
				if (seen.has(edit.source)) continue;
				seen.add(edit.source);
				mutants.push(edit);
			}
		}
		let killed = 0;
		let skippedCompile = 0;
		const survivors: { kind: string; edit: string; condition_index: number }[] = [];
		for (const mutant of mutants) {
			if (expired()) {
				truncated = true;
				break;
			}
			const conds = [...(lr.rule.condition ?? [])];
			conds[mutant.condition_index] = mutant.source;
			const candidate: Rule = { ...lr.rule, condition: conds };
			try {
				compileRuleCondition(mutant.source);
			} catch {
				skippedCompile++;
				continue;
			}
			const probe = new TtsrManager(SETTINGS);
			if (!probe.addRule(candidate)) {
				skippedCompile++;
				continue;
			}
			const killer: string[] = [];
			for (let i = 0; i < mine.length; i++) {
				const c = mine[i];
				const wasFiring = base.g2[i] ?? false;
				const wasPrefix = base.prefix[i] ?? false;
				if (!c) continue;
				const fired = await g2Fires(candidate, c);
				if (fired !== wasFiring) {
					killer.push(`line ${c.line} G2 ${c.expect} ${fired ? "fired" : "quiet"}`);
					break;
				}
				if (c.expect === "quiet" && !fired && !wasFiring) {
					const sweep = await g3Fires(candidate, c);
					const prefixFired = sweep.fired.length > 0;
					if (prefixFired !== wasPrefix) {
						killer.push(`line ${c.line} G3 prefix ${prefixFired ? "fired" : "quiet"}`);
						break;
					}
				}
			}
			if (killer.length > 0) {
				killed++;
			} else {
				survivors.push({ kind: mutant.kind, edit: mutant.edit, condition_index: mutant.condition_index });
			}
		}
		const evaluated = killed + survivors.length;
		reports.push({ rule: lr.name, cases: mine.length, mutants: evaluated, killed,
			score: evaluated > 0 ? killed / evaluated : null, skipped_compile: skippedCompile,
			baseline_failures: baselineFailures, survivors });
	}
	const evaluatedTotal = reports.reduce((n, r) => n + r.mutants, 0);
	const killedTotal = reports.reduce((n, r) => n + r.killed, 0);
	const report = { rules: reports,
		totals: { rules: reports.length, mutants: evaluatedTotal, killed: killedTotal,
			score: evaluatedTotal > 0 ? killedTotal / evaluatedTotal : null,
			skipped_compile: reports.reduce((n, r) => n + r.skipped_compile, 0) },
		truncated, budget_secs: budgetSecs };
	const text = JSON.stringify(report);
	if (outFile) {
		fs.mkdirSync(path.dirname(outFile), { recursive: true });
		fs.writeFileSync(outFile, `${text}\n`);
	} else {
		console.log(text);
	}
	console.error(`mutants: rules=${reports.length} mutants=${evaluatedTotal} killed=${killedTotal} truncated=${truncated}`);
	return 0;
}

// ---------------------------------------------------------------- main

function flagValue(name: string): string | undefined {
	const i = process.argv.indexOf(name);
	if (i !== -1) return process.argv[i + 1];
	const eq = process.argv.find(a => a.startsWith(`${name}=`));
	return eq?.slice(name.length + 1);
}

const mode = process.argv.find(a => ["--observe", "--gate", "--gate-json", "--selftest", "--cli-crosscheck", "--corpus", "--mutants", "--metamorphic-json"].includes(a));
const caseReporter = mode !== undefined && ["--gate", "--gate-json", "--selftest", "--cli-crosscheck", "--metamorphic-json"].includes(mode)
	? createTestCaseReporter() : null;
let code: number;
switch (mode) {
	case "--observe": {
		const rawLines = flagValue("--lines");
		const selectedLines = rawLines === undefined ? [Number(flagValue("--line") ?? NaN)] : rawLines.split(",").map(Number);
		if (rawLines !== undefined && (flagValue("--line") !== undefined || selectedLines.some(line => !Number.isSafeInteger(line) || line < 2))) {
			console.log(JSON.stringify({ status: "UNAVAILABLE", reason: "INVALID_SELECTION", evaluator: "UNAVAILABLE" }));
			code = 1;
			break;
		}
		const observations: WitnessObservation[] = [];
		let bindings: Record<string, string> | undefined;
		const measureMatcherCpu = process.argv.includes("--measure-matcher-cpu");
		for (const line of selectedLines) {
			const observation = await observeWitness(
				path.resolve(flagValue("--rules") ?? path.join(KIT, "rules")),
				path.resolve(flagValue("--cases") ?? path.join(KIT, "cases/cases.tsv")),
				flagValue("--rule") ?? "", line, flagValue("--rule-sha256"), bindings, measureMatcherCpu,
			);
			observations.push(observation);
			if (observation.status === "OK") bindings = observation.bindings;
			else break;
		}
		console.log(JSON.stringify(rawLines === undefined ? observations[0] : observations));
		code = observations.length === selectedLines.length && observations.every(observation => observation.status === "OK") ? 0 : 1;
		break;
	}
	case "--gate": {
		// --rules/--cases grade another rule root (e.g. the installed ~/.agents/rules)
		// against the kit's cases, read-only.
		const rulesDir = path.resolve(flagValue("--rules") ?? path.join(KIT, "rules"));
		const casesFile = path.resolve(flagValue("--cases") ?? path.join(KIT, "cases/cases.tsv"));
		const rep = await runGate(rulesDir, casesFile, caseReporter);
		printGate(rep, `${path.relative(KIT, rulesDir) || "."} + ${path.relative(KIT, casesFile)}`);
		code = rep.failures.length === 0 ? 0 : 1;
		break;
	}
	case "--gate-json": {
		const rulesDir = path.resolve(flagValue("--rules") ?? path.join(KIT, "rules"));
		const casesFile = path.resolve(flagValue("--cases") ?? path.join(KIT, "cases/cases.tsv"));
		const rep = await runGate(rulesDir, casesFile, caseReporter);
		console.log(JSON.stringify(structuredGate(rep)));
		code = rep.failures.length === 0 ? 0 : 1;
		break;
	}
	case "--selftest":
		code = await selftest(caseReporter);
		break;
	case "--cli-crosscheck":
		code = await cliCrosscheck(Number(flagValue("--jobs") ?? 8), caseReporter);
		break;
	case "--corpus": {
		const root = flagValue("--sessions-root");
		code = await corpus(
			Number(flagValue("--limit-files") ?? 0),
			path.resolve(KIT, flagValue("--out") ?? "reports/corpus-fire-rate.tsv"),
			root === undefined || root === "" ? null : root,
		);
		break;
	}
	case "--mutants": {
		const rulesDir = path.resolve(flagValue("--rules") ?? path.join(KIT, "rules"));
		const casesFile = path.resolve(flagValue("--cases") ?? path.join(KIT, "cases/cases.tsv"));
		const budget = Number(flagValue("--mutant-budget-secs") ?? 300);
		if (!Number.isSafeInteger(budget) || budget < 0) {
			console.error("mutants: --mutant-budget-secs needs a non-negative integer");
			code = 2;
			break;
		}
		const out = flagValue("--out");
		code = await runMutants(rulesDir, casesFile, budget, out ? path.resolve(KIT, out) : null);
		break;
	}
	case "--metamorphic-json": {
		const rulesDir = path.resolve(flagValue("--rules") ?? path.join(KIT, "rules"));
		const casesFile = path.resolve(flagValue("--cases") ?? path.join(KIT, "cases/cases.tsv"));
		const rep = await runMetamorphic(rulesDir, casesFile, caseReporter);
		const baselinePath = flagValue("--baseline");
		if (baselinePath === undefined) {
			console.log(JSON.stringify({ schema_version: 1, status: rep.breaks.length === 0 ? "PASS" : "FAIL", counts: rep.counts, breaks: rep.breaks }));
			code = rep.breaks.length === 0 ? 0 : 1;
			break;
		}
		const baseline = loadBaseline(path.resolve(baselinePath));
		const current = new Set(rep.breaks.map(metamorphicBreakId));
		const fresh = rep.breaks.filter(b => !baseline.ids.has(metamorphicBreakId(b)));
		const stale = [...baseline.ids].filter(id => !current.has(id));
		console.log(JSON.stringify({ schema_version: 1, status: fresh.length === 0 ? "PASS" : "FAIL", mode: "ratchet", counts: { ...rep.counts, fresh: fresh.length, stale: stale.length }, breaks: rep.breaks, new_breaks: fresh, stale_baseline_ids: stale }));
		code = fresh.length === 0 ? 0 : 1;
		break;
	}
	default:
		console.error("usage: bun scripts/ttsr-harness.ts --observe --rule NAME --line N [--rules DIR] [--cases FILE] | --gate [--rules DIR] [--cases FILE] | --gate-json [--rules DIR] [--cases FILE] | --selftest | --cli-crosscheck [--jobs N] | --corpus [--limit-files N] [--out FILE] [--sessions-root ABS_DIR] | --mutants [--rules DIR] [--cases FILE] [--mutant-budget-secs N] [--out FILE] | --metamorphic-json [--rules DIR] [--cases FILE]");
		code = 2;
}
process.exit(code);
