import type { BundledRunResult } from "./runtime.ts";
import type { FullStage, FullStageName, FullTestReport } from "./full-test-runner.ts";
import { analyzeRegexBudgetOutput, type RegexBudgetDiagnosticRow } from "./apply-plugin.ts";
import { judgeReference, REFERENCE_RATIO_CLAMP } from "./regex-budget-classifier.ts";

export type RegexBudgetOutcome =
 | "QUALIFIED"
 | "RECOVERED_REQUALIFICATION"
 | "PROVISIONAL_INCONCLUSIVE"
 | "PERSISTENT_INCONCLUSIVE"
 | "UNQUALIFIED_HOST"
 | "NAMED_RULE_RED"
 | "MISSING_OR_INVALID";
export type RegexBudgetAttempt = {
 outcome: RegexBudgetOutcome;
 status: "PASS" | "FAIL" | "INCONCLUSIVE" | "UNKNOWN";
 producer_rc: number | null;
 duration_ms: number | null;
 reason?: string;
 reference_ratio: number | null;
 reference_clamp: number;
 host_eligible: boolean;
 next_action?: string;
};
export type RegexBudgetStageDiagnostics = {
 /** UNKNOWN means the typed report is absent, malformed, conflicting, or belongs to an adjacent stage. */
 status: "PASS" | "FAIL" | "INCONCLUSIVE" | "UNKNOWN";
 rows: readonly RegexBudgetDiagnosticRow[];
 total: number;
 reason?: string;
 /** Typed public outcome retained for the stock-Linux regex-budget forms. */
 outcome?: RegexBudgetOutcome;
 producer_rc?: number | null;
 host_eligible?: boolean;
 reference_ratio?: number | null;
 reference_clamp?: number;
 next_action?: string;
 requalified?: boolean;
 /** At most two bounded attempts: the first measurement and one fresh requalification. */
 attempts?: readonly RegexBudgetAttempt[];
};
/**
 * Parse exactly the ordered live rows shipped by the selected release; a passing shell rc alone is insufficient.
 * The installed kit validates the TARGET release's ladder during an update, so a stage name this version does not
 * know is a newer release's stage: it must be GREEN and is accepted. Every stage this version knows must still
 * appear, GREEN, in this order; a known stage that is skipped or reordered is a failure.
 * A selected profile (expectedStages) applies the same rule to its own stages; stages outside the profile
 * are absent from the returned map (never NOT_RUN). The default is the full ladder, unchanged.
 */
function regexBudgetUnknown(reason: string): RegexBudgetStageDiagnostics {
 return { status: "UNKNOWN", rows: [], total: 0, reason };
}
/** POSTCHECKREGEX1: parse only the regex-budget stage's untruncated slice, never a report from another stage. */
function parseRegexBudgetStage(stdout: string, stage: string, expectedReports = 1): RegexBudgetStageDiagnostics {
 const stageReports = stage.split(/\r?\n/).filter(line => line.startsWith("JSON_REPORT="));
 const allReports = stdout.split(/\r?\n/).filter(line => line.startsWith("JSON_REPORT="));
 if (stageReports.length === 0) return regexBudgetUnknown(allReports.length > 0 ? "REGEX_BUDGET_ADJACENT_STAGE_REPORT" : "REGEX_BUDGET_REPORT_MISSING");
 if (allReports.length !== expectedReports) return regexBudgetUnknown("REGEX_BUDGET_ADJACENT_STAGE_REPORT");
 const verdicts = stage.split(/\r?\n/).filter(line => line.startsWith("REGEX-BUDGET: "));
 if (verdicts.length !== 1) return regexBudgetUnknown(verdicts.length === 0 ? "REGEX_BUDGET_STATUS_MISSING" : "REGEX_BUDGET_STATUS_CONFLICT");
 const verdictStatus = /^REGEX-BUDGET: (\S+)/.exec(verdicts[0]!)?.[1];
 if (verdictStatus !== "PASS" && verdictStatus !== "FAIL") return regexBudgetUnknown("REGEX_BUDGET_STATUS_CONFLICT");
 try {
  const selection = analyzeRegexBudgetOutput(stage);
  if (selection.status !== verdictStatus) return regexBudgetUnknown("REGEX_BUDGET_STATUS_CONFLICT");
  return { status: selection.status, rows: selection.diagnostic_rows, total: selection.diagnostic_total };
 } catch (error) {
  const message = error instanceof Error ? error.message : "";
  const known = /^(REGEX_BUDGET_(?:REPORT_MISSING|REPORT_INVALID|REPORT_TOO_LARGE|FAILURE_UNATTRIBUTED))/.exec(message)?.[1];
  return regexBudgetUnknown(known ?? "REGEX_BUDGET_DIAGNOSTIC_UNKNOWN");
 }
}
const REGEX_BUDGET_ACTIONS = {
 missing: "Capture the complete regex-budget output (one `REGEX-BUDGET:` verdict and one `JSON_REPORT=` line) and re-run `omp-kit test --full --json`; no release verdict was produced.",
 aboveClamp: "Re-run `omp-kit test --full --json` on an idle or faster host until the reference ratio is within 1..8; this host was too slow to judge the release.",
 provisional: "Re-run `omp-kit test --full --json` once on this host while load is quiet; one fresh bounded requalification is allowed only when the reference calibration shows ratio <= 8.",
 persistent: "The regex-budget measurement stayed INCONCLUSIVE after one fresh bounded requalification; re-run `omp-kit test --full --json` on an idle calibrated host.",
 namedRed: "Fix the named rule or condition in the regex-budget FAIL evidence, then re-run `omp-kit test --full --json`; requalification never qualifies a real rule failure.",
} as const;
function regexBudgetValueRecord(value: unknown): value is Record<string, unknown> {
 return value !== null && typeof value === "object" && !Array.isArray(value);
}
function regexBudgetPositive(value: unknown): number | null {
 return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}
function regexBudgetRatioText(ratio: number | null): string {
 return ratio === null ? "unknown" : ratio.toFixed(2);
}
function regexBudgetInconclusiveRows(report: Record<string, unknown>): { rows: RegexBudgetDiagnosticRow[]; total: number } {
 if (!Array.isArray(report.measurements)) return { rows: [], total: 0 };
 const rows: RegexBudgetDiagnosticRow[] = [];
 let total = 0;
 for (const item of report.measurements) {
  if (!regexBudgetValueRecord(item)) continue;
  const status = typeof item.status === "string" ? item.status : "UNKNOWN";
  const failures = Array.isArray(item.failures) ? item.failures : [];
  if (status === "MEASURED" && failures.length === 0) continue;
  total++;
  if (rows.length >= 8) continue;
  const first = regexBudgetValueRecord(failures[0]) ? failures[0] : null;
  const code = first !== null && typeof first.code === "string" && first.code.length > 0 ? first.code : status;
  rows.push({
   rule: (typeof item.rule === "string" ? item.rule : "unknown-rule").slice(0, 64),
   condition_index: typeof item.condition_index === "number" && Number.isInteger(item.condition_index) && item.condition_index >= 0 ? item.condition_index : 0,
   code: code.slice(0, 120),
  });
 }
 return { rows, total };
}
function regexBudgetAttempt(input: {
 outcome: RegexBudgetOutcome; status: RegexBudgetAttempt["status"]; producer_rc: number | null; duration_ms: number | null;
 reason?: string; reference_ratio: number | null; host_eligible: boolean; next_action?: string;
}): RegexBudgetAttempt {
 return {
  outcome: input.outcome, status: input.status, producer_rc: input.producer_rc, duration_ms: input.duration_ms,
  ...(input.reason === undefined || input.reason === "" ? {} : { reason: input.reason.trim().slice(0, 240) }),
  reference_ratio: input.reference_ratio, reference_clamp: REFERENCE_RATIO_CLAMP, host_eligible: input.host_eligible,
  ...(input.next_action === undefined ? {} : { next_action: input.next_action }),
 };
}
type RegexBudgetAttemptClassification = {
 diagnostics: RegexBudgetStageDiagnostics;
 attempt: RegexBudgetAttempt;
 stageStatus: "FAIL" | "DEFERRED" | "INCONCLUSIVE";
 reason?: string;
 failure: string;
};
/**
 * PUBLICFULLREGEX1: classify the regex-budget stage with the same clamp/inconclusive verdict the gate
 * reports (judgeReference), retaining bounded evidence and public next action for both stock-Linux forms.
 * Missing, malformed or conflicting input stays non-PASS; only an eligible calibrated measurement is provisional.
 */
function classifyRegexBudgetAttempt(stdout: string, stage: string, producerRc: number, durationMs: number | null, expectedReports = 1): RegexBudgetAttemptClassification {
 const verdicts = stage.split(/\r?\n/).filter(line => line.startsWith("REGEX-BUDGET: "));
 const verdictText = verdicts.length === 1 ? verdicts[0]! : "";
 const verdictStatus = /^REGEX-BUDGET: (\S+)/.exec(verdictText)?.[1] ?? "";
 const stageReports = stage.split(/\r?\n/).filter(line => line.startsWith("JSON_REPORT="));
 const allReports = stdout.split(/\r?\n/).filter(line => line.startsWith("JSON_REPORT="));
 const reportProblem = stageReports.length === 0
  ? (allReports.length > 0 ? "REGEX_BUDGET_ADJACENT_STAGE_REPORT" : "REGEX_BUDGET_REPORT_MISSING")
  : allReports.length !== expectedReports ? "REGEX_BUDGET_ADJACENT_STAGE_REPORT" : null;
 if (verdictStatus === "INCONCLUSIVE" && producerRc === 75) {
  let report: Record<string, unknown> | null = null;
  let reportReason: string | null = reportProblem;
  if (reportReason === null) {
   try {
    const parsed: unknown = JSON.parse(stageReports[0]!.slice("JSON_REPORT=".length));
    if (!regexBudgetValueRecord(parsed) || parsed.status !== "INCONCLUSIVE") reportReason = "REGEX_BUDGET_STATUS_CONFLICT";
    else report = parsed;
   } catch { reportReason = "REGEX_BUDGET_REPORT_INVALID"; }
  }
  let aboveClamp = verdictText.includes("REFERENCE_RATIO_ABOVE_CLAMP");
  let ratio: number | null = null;
  let calibrationValid = false;
  let hostEligible = false;
  if (report !== null) {
   const reference = regexBudgetValueRecord(report.reference) ? report.reference : null;
   if (reference !== null) {
    const rawRatio = typeof reference.ratio === "number" && Number.isFinite(reference.ratio) ? reference.ratio : null;
    const refNow = regexBudgetPositive(reference.ref_now_ms);
    const calibrated = regexBudgetPositive(reference.ref_calibrated_ms);
    if (refNow !== null && calibrated !== null) {
     const judged = judgeReference([refNow], calibrated);
     ratio = judged.ratio ?? rawRatio;
     if (judged.status === "INCONCLUSIVE" && judged.reason === "REFERENCE_RATIO_ABOVE_CLAMP") aboveClamp = true;
     else if (judged.status === "OK" && (typeof reference.status !== "string" || reference.status === judged.status)) {
      calibrationValid = true;
      hostEligible = judged.ratio !== null && judged.ratio > 0 && judged.ratio <= REFERENCE_RATIO_CLAMP;
     }
    } else {
     ratio = rawRatio;
     if (typeof reference.reason === "string" && reference.reason === "REFERENCE_RATIO_ABOVE_CLAMP") aboveClamp = true;
    }
   }
  }
  if (aboveClamp) {
   if (ratio === null) {
    const matched = /reference ratio ([0-9]+(?:\.[0-9]+)?)/.exec(verdictText)?.[1];
    ratio = matched === undefined ? null : Number(matched);
   }
   const base = report === null || reportReason !== null
    ? regexBudgetUnknown(reportReason ?? "REGEX_BUDGET_REPORT_INVALID")
    : { status: "INCONCLUSIVE" as const, ...regexBudgetInconclusiveRows(report), reason: "REFERENCE_RATIO_ABOVE_CLAMP" };
   const attempt = regexBudgetAttempt({ outcome: "UNQUALIFIED_HOST", status: "INCONCLUSIVE", producer_rc: producerRc,
    duration_ms: durationMs, reason: verdictText, reference_ratio: ratio, host_eligible: false, next_action: REGEX_BUDGET_ACTIONS.aboveClamp });
   return {
    diagnostics: { ...base, outcome: "UNQUALIFIED_HOST", producer_rc: producerRc, host_eligible: false,
     reference_ratio: ratio, reference_clamp: REFERENCE_RATIO_CLAMP, next_action: REGEX_BUDGET_ACTIONS.aboveClamp, attempts: [attempt] },
    attempt,
    stageStatus: "DEFERRED",
    reason: `regex-budget INCONCLUSIVE on a too-slow host: ${verdictText.trim()}`,
    failure: "Stage regex-budget deferred: host too slow to judge (REFERENCE_RATIO_ABOVE_CLAMP)",
   };
  }
  if (report === null || reportReason !== null) {
   const attempt = regexBudgetAttempt({ outcome: "MISSING_OR_INVALID", status: "UNKNOWN", producer_rc: producerRc,
    duration_ms: durationMs, reason: verdictText, reference_ratio: ratio, host_eligible: false, next_action: REGEX_BUDGET_ACTIONS.missing });
   const failure = `Stage regex-budget INCONCLUSIVE input missing or invalid (${reportReason ?? "REGEX_BUDGET_REPORT_INVALID"}); ${REGEX_BUDGET_ACTIONS.missing}`;
   return {
    diagnostics: { ...regexBudgetUnknown(reportReason ?? "REGEX_BUDGET_REPORT_INVALID"), outcome: "MISSING_OR_INVALID",
     producer_rc: producerRc, host_eligible: false, reference_ratio: ratio, reference_clamp: REFERENCE_RATIO_CLAMP,
     next_action: REGEX_BUDGET_ACTIONS.missing, attempts: [attempt] },
    attempt, stageStatus: "FAIL", failure,
   };
  }
  const rows = regexBudgetInconclusiveRows(report);
  if (!calibrationValid || !hostEligible) {
   const attempt = regexBudgetAttempt({ outcome: "MISSING_OR_INVALID", status: "UNKNOWN", producer_rc: producerRc,
    duration_ms: durationMs, reason: verdictText, reference_ratio: ratio, host_eligible: false, next_action: REGEX_BUDGET_ACTIONS.missing });
   return {
    diagnostics: { status: "INCONCLUSIVE", ...rows, reason: "REFERENCE_CALIBRATION_INVALID", outcome: "MISSING_OR_INVALID",
     producer_rc: producerRc, host_eligible: false, reference_ratio: ratio, reference_clamp: REFERENCE_RATIO_CLAMP,
     next_action: REGEX_BUDGET_ACTIONS.missing, attempts: [attempt] },
    attempt, stageStatus: "INCONCLUSIVE",
    failure: `Stage regex-budget INCONCLUSIVE input missing or invalid (reference calibration did not demonstrate an eligible host); ${REGEX_BUDGET_ACTIONS.missing}`,
   };
  }
  const verdictReason = /^REGEX-BUDGET: INCONCLUSIVE\s+(\S+)/.exec(verdictText)?.[1] ?? "INCONCLUSIVE";
  const attempt = regexBudgetAttempt({ outcome: "PROVISIONAL_INCONCLUSIVE", status: "INCONCLUSIVE", producer_rc: producerRc,
   duration_ms: durationMs, reason: verdictText, reference_ratio: ratio, host_eligible: true, next_action: REGEX_BUDGET_ACTIONS.provisional });
  return {
   diagnostics: { status: "INCONCLUSIVE", ...rows, reason: verdictReason.slice(0, 80), outcome: "PROVISIONAL_INCONCLUSIVE",
    producer_rc: producerRc, host_eligible: true, reference_ratio: ratio, reference_clamp: REFERENCE_RATIO_CLAMP,
    next_action: REGEX_BUDGET_ACTIONS.provisional, attempts: [attempt] },
   attempt, stageStatus: "INCONCLUSIVE",
   reason: `regex-budget INCONCLUSIVE on an eligible calibrated host: ${verdictText.trim()}`,
   failure: `Stage regex-budget INCONCLUSIVE (PROVISIONAL_INCONCLUSIVE, producer_rc=${producerRc}, reference ratio ${regexBudgetRatioText(ratio)} <= ${REFERENCE_RATIO_CLAMP}): ${REGEX_BUDGET_ACTIONS.provisional}`,
  };
 }
 const diagnostics = parseRegexBudgetStage(stdout, stage, expectedReports);
 const outcome: RegexBudgetOutcome = verdictStatus === "FAIL" ? "NAMED_RULE_RED" : verdictStatus === "PASS" ? "QUALIFIED" : "MISSING_OR_INVALID";
 const attempt = regexBudgetAttempt({
  outcome,
  status: verdictStatus === "FAIL" ? "FAIL" : verdictStatus === "PASS" ? "PASS" : "UNKNOWN",
  producer_rc: producerRc, duration_ms: durationMs, reason: verdictText,
  reference_ratio: null, host_eligible: false,
  ...(outcome === "NAMED_RULE_RED" ? { next_action: REGEX_BUDGET_ACTIONS.namedRed } : {}),
 });
 return { diagnostics, attempt, stageStatus: "FAIL", failure: `Stage regex-budget returned producer_rc=${producerRc}` };
}
export function classifyLadderStages(result: BundledRunResult, ids: readonly string[], output: Pick<BundledRunResult, "stdout" | "stderr">, startFrom: FullStageName | undefined, expectedStages: readonly FullStageName[]): {
 stages: Record<FullStageName, FullStage>; live_scenarios: FullTestReport["live_scenarios"]; failures: string[];
} {
 const expected = expectedStages;
 const stages = Object.fromEntries(expected.map(name => [name, { status: "NOT_RUN", producer_rc: null, duration_ms: null }])) as Record<FullStageName, FullStage>;
 const isKnown = (name: string): name is FullStageName => (expected as readonly string[]).includes(name);
 const failures: string[] = [];
 const lines = result.stdout.split(/\r?\n/);
 const guardFailure = lines.find(line => line.startsWith("OMP_TRUST_GUARD_FAIL_CLOSED:"));
 const trustGuardRefusal = guardFailure?.toLowerCase().includes("omp-trust-guard: fail-closed:") === true;
 let next = 0;
 // RELFLAKE1 ladder isolation: the ladder began at startFrom (OMP_KIT_LADDER_FROM), so earlier
 // known stages did not run. They stay NOT_RUN with the reason named; anything else (unknown
 // start stage, skipped or reordered stages) still fails through the order check below.
 // Isolation can never PASS: a producer code 0 with a skipped prefix, or a named stage that
 // never stepped, pushes a failure below.
 let startSkipped = false;
 if (startFrom !== undefined) {
  const startIdx = expected.indexOf(startFrom);
  if (startIdx > 0) {
   for (const skipped of expected.slice(0, startIdx)) stages[skipped] = { ...stages[skipped], status: "NOT_RUN", reason: `ladder started at ${startFrom} (OMP_KIT_LADDER_FROM); stage did not run` };
   next = startIdx;
   startSkipped = true;
  }
 }
 let trustGuardNotRun = false;
 // KITUPDATELOAD1: the failed stage's own evidence lines, so a postcheck failure names the failing scenario
 // (`FAIL  <id> :: <verdict>`) or the regex-budget stream summary instead of a bare producer rc.
 const stageMarkers = [...output.stdout.matchAll(/^OMP_KIT_STAGE_START name=(\S+)[^\n]*/gm)].map(match => ({
  index: match.index ?? 0, name: match[1]!,
 }));
 const events = [...output.stdout.matchAll(/^(GREEN|RED)[ \t]+(\S+) producer_rc=(\d+)(?: duration_ms=(\d+))?(?:[ \t]|$)/gm)].map(match => {
  const index = match.index ?? 0;
  let markerIndex = -1;
  let markerName: string | null = null;
  for (const marker of stageMarkers) {
   if (marker.index > index) break;
   markerIndex = marker.index;
   markerName = marker.name;
  }
  const fresh = markerIndex >= 0 && markerName === match[2]!;
  const nextMarker = markerIndex >= 0 ? output.stdout.indexOf("\nOMP_KIT_STAGE_START name=", markerIndex + 1) : -1;
  const until = nextMarker >= 0 ? nextMarker + 1 : output.stdout.length;
  return {
   kind: match[1] as "GREEN" | "RED", name: match[2]!, producerRc: Number(match[3]),
   durationMs: match[4] === undefined ? null : Number(match[4]), fresh,
   index, begin: markerIndex, until, block: markerIndex >= 0 ? output.stdout.slice(markerIndex, until) : "",
  };
 });
 const regexBudgetReportCount = Math.max(1, events.filter(item => item.name === "regex-budget" && item.fresh && item.block.includes("JSON_REPORT=")).length);
 let eventIndex = 0;
 while (eventIndex < events.length) {
  const event = events[eventIndex]!;
  const name = event.name;
  const rcMismatch = (event.kind === "GREEN" && event.producerRc !== 0) || (event.kind === "RED" && event.producerRc === 0);
  if (rcMismatch || (isKnown(name) && name !== expected[next])) {
   failures.push("Ladder stage order, identity, or producer rc mismatch");
   break;
  }
  if (!isKnown(name)) {
   if (event.kind === "RED") { failures.push(`Stage ${name} returned producer_rc=${event.producerRc}`); break; }
   eventIndex++;
   continue;
  }
  if (name === "cli-crosscheck" && event.kind === "RED" && event.producerRc === 3 && trustGuardRefusal) {
   stages[name] = {
    ...stages[name],
    status: "NOT_RUN",
    producer_rc: 3,
    reason: "omp-trust-guard FAIL-CLOSED before cases; provide its guard-approved real OMP via OMP_BIN or restore the wrapper's configured path. Trust policy was not changed.",
   };
   next++;
   trustGuardNotRun = true;
   break;
  }
  stages[name] = { status: event.kind === "GREEN" ? "PASS" : "FAIL", producer_rc: event.producerRc,
   duration_ms: event.durationMs };
  if (event.kind === "GREEN") {
   next++;
   eventIndex++;
   continue;
  }
  let evidence: string[] = [];
  const hasBlock = event.fresh && event.block.length > 0;
  if (!hasBlock) {
   stages[name].reason = "Failed-stage output unavailable: start marker not observed";
  } else {
   const length = event.until - event.begin;
   const stageText = event.block;
   evidence = stageText.split("\n").filter(text => text.startsWith("FAIL  ")
    || (name === "regex-budget" && (text.startsWith("live stream: ") || text.startsWith("write/edit stream: "))));
   stages[name].output = {
    stdout_chars: length,
    ...(length > 2500 ? { stdout_head: output.stdout.slice(event.begin, event.begin + 2500) } : {}),
    stdout_tail: output.stdout.slice(Math.max(event.begin, event.until - 2500), event.until),
    stderr_tail: output.stderr.slice(-1000),
   };
   // ladder.sh wraps every stage after manifest in `omp-kit heavy`, whose refusal to admit work under load is
   // exit 75 with a RESOURCE_DEFERRED line (merged into the stage's stdout). The stage never ran its check.
   const deferral = event.producerRc === 75 ? stageText.split("\n")
    .find(text => text.startsWith("RESOURCE_DEFERRED: "))?.slice("RESOURCE_DEFERRED: ".length).trim() ?? null : null;
   if (deferral !== null) {
    stages[name].status = "DEFERRED";
    stages[name].reason = `omp-kit heavy deferred the stage before it ran: ${deferral}`;
    failures.push(`Stage ${name} deferred by heavy admission (producer_rc=75): ${deferral}`);
    break;
   }
   if (name === "regex-budget") {
    const typed = classifyRegexBudgetAttempt(output.stdout, stageText, event.producerRc, event.durationMs, regexBudgetReportCount);
    const nextEvent = events[eventIndex + 1];
    const thirdEvent = events[eventIndex + 2];
    const nextIsFresh = nextEvent !== undefined && nextEvent.name === "regex-budget" && nextEvent.fresh && nextEvent.block.length > 0;
    const thirdIsFresh = thirdEvent !== undefined && thirdEvent.name === "regex-budget" && thirdEvent.fresh;
    // At most one fresh bounded requalification, and only for an eligible calibrated provisional measurement.
    if (typed.attempt.outcome === "PROVISIONAL_INCONCLUSIVE" && typed.attempt.host_eligible && nextIsFresh) {
     if (thirdIsFresh) {
      stages[name] = {
       ...stages[name], status: "INCONCLUSIVE", producer_rc: typed.attempt.producer_rc, duration_ms: typed.attempt.duration_ms,
       reason: "regex-budget INCONCLUSIVE: more than one fresh requalification was observed",
       regex_budget: {
        ...typed.diagnostics, outcome: "PERSISTENT_INCONCLUSIVE", requalified: true,
        next_action: REGEX_BUDGET_ACTIONS.persistent, attempts: [typed.attempt],
       },
      };
      failures.push(`Stage regex-budget INCONCLUSIVE: more than one fresh bounded requalification was observed; ${REGEX_BUDGET_ACTIONS.persistent}`);
      break;
     }
     if (nextEvent.kind === "GREEN") {
      const requalified = regexBudgetAttempt({
       outcome: "QUALIFIED", status: "PASS", producer_rc: nextEvent.producerRc, duration_ms: nextEvent.durationMs,
       reference_ratio: typed.attempt.reference_ratio, host_eligible: true,
      });
      const recovered: RegexBudgetStageDiagnostics = {
       ...typed.diagnostics, status: "PASS", outcome: "RECOVERED_REQUALIFICATION", producer_rc: nextEvent.producerRc,
       requalified: true, attempts: [typed.attempt, requalified],
       reason: `recovered by one fresh bounded requalification; first attempt producer_rc=${event.producerRc}`,
      };
      delete recovered.next_action;
      stages[name] = {
       ...stages[name], status: "PASS", producer_rc: nextEvent.producerRc, duration_ms: nextEvent.durationMs,
       reason: recovered.reason, regex_budget: recovered,
      };
      next++;
      eventIndex += 2;
      continue;
     }
     const secondBlock = nextEvent.block;
     const secondEvidence = secondBlock.split("\n").filter(text => text.startsWith("FAIL  "));
     const second = classifyRegexBudgetAttempt(output.stdout, secondBlock, nextEvent.producerRc, nextEvent.durationMs, regexBudgetReportCount);
     const attempts = [typed.attempt, second.attempt];
     const ratio = second.attempt.reference_ratio ?? typed.attempt.reference_ratio;
     if (second.attempt.outcome === "NAMED_RULE_RED") {
      const merged: RegexBudgetStageDiagnostics = {
       ...second.diagnostics, outcome: "NAMED_RULE_RED", producer_rc: nextEvent.producerRc,
       host_eligible: second.attempt.host_eligible, reference_ratio: second.attempt.reference_ratio,
       reference_clamp: REFERENCE_RATIO_CLAMP, next_action: REGEX_BUDGET_ACTIONS.namedRed,
       requalified: true, attempts,
      };
      stages[name] = {
       ...stages[name], status: "FAIL", producer_rc: nextEvent.producerRc, duration_ms: nextEvent.durationMs,
       reason: `regex-budget FAIL during one fresh bounded requalification: ${second.attempt.reason ?? "named rule red"}`,
       regex_budget: merged,
      };
      failures.push(`Stage regex-budget FAIL during one fresh bounded requalification (producer_rc=${nextEvent.producerRc}); ${REGEX_BUDGET_ACTIONS.namedRed}`, ...secondEvidence);
      break;
     }
     if (second.attempt.outcome === "UNQUALIFIED_HOST") {
      const merged: RegexBudgetStageDiagnostics = {
       ...second.diagnostics, outcome: "UNQUALIFIED_HOST", producer_rc: nextEvent.producerRc,
       host_eligible: false, reference_ratio: ratio, reference_clamp: REFERENCE_RATIO_CLAMP,
       next_action: REGEX_BUDGET_ACTIONS.aboveClamp, requalified: true, attempts,
      };
      stages[name] = {
       ...stages[name], status: "DEFERRED", producer_rc: nextEvent.producerRc, duration_ms: nextEvent.durationMs,
       reason: second.reason ?? `regex-budget INCONCLUSIVE on a too-slow host after one fresh bounded requalification: ${REGEX_BUDGET_ACTIONS.aboveClamp}`,
       regex_budget: merged,
      };
      failures.push("Stage regex-budget deferred: host too slow to judge (REFERENCE_RATIO_ABOVE_CLAMP)");
      break;
     }
     if (second.attempt.outcome === "PROVISIONAL_INCONCLUSIVE" || second.attempt.outcome === "MISSING_OR_INVALID") {
      const outcome: RegexBudgetOutcome = second.attempt.outcome === "PROVISIONAL_INCONCLUSIVE" ? "PERSISTENT_INCONCLUSIVE" : "MISSING_OR_INVALID";
      const merged: RegexBudgetStageDiagnostics = {
       ...second.diagnostics, outcome, producer_rc: nextEvent.producerRc,
       host_eligible: second.attempt.host_eligible, reference_ratio: ratio, reference_clamp: REFERENCE_RATIO_CLAMP,
       next_action: outcome === "PERSISTENT_INCONCLUSIVE" ? REGEX_BUDGET_ACTIONS.persistent : REGEX_BUDGET_ACTIONS.missing,
       requalified: true, attempts,
      };
      stages[name] = {
       ...stages[name], status: "INCONCLUSIVE", producer_rc: nextEvent.producerRc, duration_ms: nextEvent.durationMs,
       reason: `regex-budget stayed INCONCLUSIVE after one fresh bounded requalification: ${second.attempt.reason ?? "no verdict"}`,
       regex_budget: merged,
      };
      failures.push(
       `Stage regex-budget INCONCLUSIVE (${outcome}, producer_rc=${nextEvent.producerRc}, reference ratio ${regexBudgetRatioText(ratio)}): ${outcome === "PERSISTENT_INCONCLUSIVE" ? REGEX_BUDGET_ACTIONS.persistent : REGEX_BUDGET_ACTIONS.missing}`,
      );
      break;
     }
     // Any other terminal second-attempt status keeps its real non-PASS outcome.
     stages[name] = {
      ...stages[name], status: second.stageStatus, producer_rc: nextEvent.producerRc, duration_ms: nextEvent.durationMs,
      reason: second.reason, regex_budget: {
       ...second.diagnostics, outcome: second.attempt.outcome, producer_rc: nextEvent.producerRc,
       requalified: true, attempts, next_action: second.attempt.next_action,
      },
     };
     failures.push(second.failure, ...secondEvidence);
     break;
    }
    stages[name] = {
     ...stages[name], status: typed.stageStatus, producer_rc: event.producerRc, duration_ms: event.durationMs,
     ...(typed.reason !== undefined ? { reason: typed.reason } : {}), regex_budget: typed.diagnostics,
    };
    if (typed.stageStatus === "FAIL") failures.push(typed.failure, ...evidence);
    else failures.push(typed.failure);
    break;
   }
  }
  stages[name].status = "FAIL";
  failures.push(`Stage ${name} returned producer_rc=${event.producerRc}`, ...evidence);
  break;
 }
 const liveJudged = stages["e2e-live"].status === "PASS" || stages["e2e-live"].status === "FAIL";
 const ordinary = lines.filter(line => line.startsWith("ok    ")).map(line => line.slice(6));
 const observed = new Set(ordinary);
 const missing = ids.filter(id => !observed.has(id));
 if (liveJudged && missing.length) failures.unshift("Live scenario rows missing: " + missing.join(", "));
 const livePassed = stages["e2e-live"].status === "PASS" && ordinary.length === ids.length && ordinary.every((id, index) => id === ids[index]);
 if (stages["e2e-live"].status === "PASS" && !livePassed) failures.push("Live scenario rows did not match the exact shipped ordered scenario IDs");
 const plantPassed = stages["e2e-plant"].status === "PASS" && result.stdout.includes("plant RED as required: baseline kit-close-needs-evidence fires on the streamed prefix of an evidenced close");
 if (stages["e2e-plant"].status === "PASS" && !plantPassed) failures.push("Planted negative control was not named RED");
 if (result.code === 0 && !failures.length && (next !== expected.length || !/^LADDER: GREEN$/m.test(result.stdout))) failures.push("Producer returned success without every named GREEN stage and LADDER: GREEN");
 if (result.code !== 0 && !failures.length && !trustGuardNotRun) failures.push(`Ladder exited ${result.code} before a named RED stage`);
 // Isolation can never PASS: a skipped prefix, or a named stage that never stepped, fails
 // the run even when the producer exited 0 (the shell now exits 2 in that case too).
 if (startFrom !== undefined && stages[startFrom].status === "NOT_RUN") failures.push(`Ladder started at ${startFrom} (OMP_KIT_LADDER_FROM) but that stage never ran; isolated runs cannot PASS`);
 else if (startSkipped && result.code === 0) failures.push(`Ladder started at ${startFrom} (OMP_KIT_LADDER_FROM) with skipped stages; isolated runs cannot PASS`);
 return { stages, live_scenarios: { expected_ids: [...ids], observed_ids: ordinary,
  status: !liveJudged ? "NOT_RUN" : livePassed ? "PASS" : "FAIL" }, failures };
}

