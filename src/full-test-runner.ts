import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { ownedTmp } from "./kitlib/tmp.ts";
import { CLAUDE_SAVE_RECEIPT_PATTERN, type ReceiptArchive } from "./ledger-retain.ts";
import { activeConcurrentWriterPaths, ambiguousIsolatedStatePath, compareWatched, liveWriterPaths, operatorWatchedPaths, operatorWriteFence, protectOperatorState, snapshotWatched } from "./operator-snapshot.ts";
import type { LiveWriterContext, LiveWriterEvidence, WatchedComparison, WatchedSnapshot, WriteFence } from "./operator-snapshot.ts";
import { readScratchRetentionProof, SCRATCH_REAPER_RECEIPT } from "./service.ts";
import { resolveOmpIdentity } from "./paths.ts";
import { BundledRunInterruptedError, runIsolatedShell } from "./runtime.ts";
import type { BundledRunResult } from "./runtime.ts";
import { runFastTest } from "./test-runner.ts";
import type { FastTestExpectations, FastTestInput, FastTestReport, FastTestStatus } from "./test-runner.ts";
import { RELEASE_DATA } from "./release-assets.ts";
import { RELEASE_MANIFEST_NAME, validateReleaseManifest } from "./kit-release.ts";
import { summarizeTestCaseReports } from "./test-case-report.ts";
import type { NativeTestCaseCounts } from "./test-case-report.ts";
import { REPLAY_GENERIC_ASSIGNMENT } from "../extensions/secret-output-guard.ts";

const STAGES = ["manifest", "harness-gate", "harness-selftest", "flywheel-invariants", "regex-budget", "claim-selftest", "cli-crosscheck", "metamorphic-ratchet", "readiness-selftest", "e2e-live", "e2e-plant"] as const;
export type FullStageName = typeof STAGES[number];

/**
 * POSTCHECKFAST1 (ompkit-e7xq3): the kit-update postcheck profile. The installed updater runs
 * `<new>/bin/omp-kit test --full --json` with OMP_KIT_POSTCHECK_STATE_ROOT set; the new binary
 * answers with only the fast tier, the manifest stage, and the live G4 proof (e2e-live plus its
 * e2e-plant negative control). Every other ladder stage is omitted from the report entirely,
 * never NOT_RUN: the installed judge requires every reported stage to be PASS, so a
 * reported-but-unrun stage would fail the postcheck.
 */
export const POSTCHECK_STAGES = ["manifest", "e2e-live", "e2e-plant"] as const;
/** True when this `test --full` run is a kit-update postcheck: the updater sets exactly this env. */
export function isPostcheckProfile(env: Record<string, string | undefined> = process.env): boolean {
	const root = env.OMP_KIT_POSTCHECK_STATE_ROOT;
	return root !== undefined && root !== "";
}
export type RegexBudgetDiagnostic =
 | { status: "UNKNOWN"; producer_rc: number | null }
 | { status: "OBSERVED"; producer_rc: 1 | 75; gate_verdict: "FAIL" | "INCONCLUSIVE";
  reference: { status: "OK" | "FAIL" | "INCONCLUSIVE"; reason: string | null; ratio: number | null };
  named: { rule: string; condition_index: number; code: string }[]; named_total: number };

export type FullStage = {
 /** DEFERRED: `omp-kit heavy` refused admission (RESOURCE_DEFERRED, rc 75), so the stage never judged anything. */
 status: "PASS" | "FAIL" | "NOT_RUN" | "DEFERRED"; producer_rc: number | null; duration_ms: number | null; reason?: string;
 output?: { stdout_chars: number; stdout_head?: string; stdout_tail: string; stderr_tail: string };
 regex_budget_diagnostic?: RegexBudgetDiagnostic;
};
export type FullTestProducerArtifacts = { directory: string; stdout_path: string; stderr_path: string };
export type FullTestProducer = { producer_rc: number | null; stdout: string; stderr: string; artifacts: FullTestProducerArtifacts | null; artifact_error: string | null; result_ref: FullTestResultReference };
export type FullTestCounts = NativeTestCaseCounts | { protocol: "BUN_TEST"; unit: "TEST_CASE"; pass: number; fail: number; skip: number; total: number };
export type FullTestCitation =
 | { kind: "git"; stream: "stdout" | "stderr"; repository: string; commit: string; path: string; bytes: number; sha256: string; bead?: string }
 | { kind: "agent-mail"; stream: "stdout" | "stderr"; project_key: string; message_id: number; attachment: string; bytes: number; sha256: string };
export type FullTestStreamReference = {
 representation: "REDACTED_DECODED_UTF8"; bytes: number; sha256: string; path: string | null;
 capture: { bytes: number; sha256: string } | null; capture_complete: boolean; identity_matches: boolean | null;
};
export type FullTestResultReference = {
 schema_version: 1; source_revision: string | null; source_revision_authority: "BUILD_METADATA_NOT_EXTERNAL_QUALIFICATION";
 argv: string[] | null; argv_sha256: string | null; argv_sha256_representation: "CANONICAL_JSON_ORIGINAL_ARGV"; argv_representation: "PRIVACY_REDACTED"; cwd: string | null;
 execution: "NOT_OBSERVED" | "EXIT_NOT_OBSERVED" | "EXITED" | "INTERRUPTED"; producer_exit: number | null; runner_exit: number | null; signal: string | null;
 counts: FullTestCounts | null; failing_names: string[] | null;
 case_report_error: string | null;
 /** Runner diagnostic kept apart from producer pipe bytes; never part of stdout/stderr identities. */
 supervisor_note: string | null;
 stdout: FullTestStreamReference | null; stderr: FullTestStreamReference | null;
 /** Structural execution capture only; never suite completion or authenticated retention. */
 execution_capture_complete: boolean; missing_fields: string[];
 retention: { status: "UNRETAINED" | "CITED_UNVERIFIED"; durable: false; citations: FullTestCitation[]; errors: string[] };
};
export type FullTestCause = { cause_code: string; cause_name: string; cause_message: string; cause_stack_head: string | null };
/** DEFERRED: the only failure is a stage heavy admission deferred under load; never PASS, never a FAIL verdict on the release. */
export type FullTestStatus = FastTestStatus | "DEFERRED";
export type FullTestReport = {
 status: FullTestStatus; exitCode: 0 | 1 | 3; fast: FastTestReport; fast_duration_ms: number;
 omp_version: string | null; stages: Record<FullStageName, FullStage>;
 current_stage: { name: string; elapsed_ms: number } | null; cause: FullTestCause | null;
 proofs: { G4_live: { status: "PASS" | "FAIL" | "NOT_RUN"; expected_scenarios: number; observed_scenarios: number; plant: "PASS" | "FAIL" | "NOT_RUN" } };
 live_scenarios: { expected_ids: string[]; observed_ids: string[]; status: "PASS" | "FAIL" | "NOT_RUN" };
 snapshots: { release: { unchanged: boolean | null; complete: boolean }; home: WatchedComparison; project: WatchedComparison;
  /** The sandbox-exec profile every isolated-test process ran under, the only provenance for skipped-live-writer; null: none, nothing skipped. */
  write_fence?: { profile: string; profile_sha256: string } | null };
 producer: FullTestProducer;
 failures: string[]; proof_scope: "ISOLATED_FIXTURE_ONLY";
};
export function redactFullTestText(text: string, roots: readonly string[]): string {
 const paths = new Set<string>();
 for (const root of roots) {
  if (!root) continue;
  paths.add(root);
  if (root.startsWith("/private/")) paths.add(root.slice("/private".length));
  else if (root.startsWith("/tmp/") || root.startsWith("/var/")) paths.add(`/private${root}`);
 }
 for (const path of [...paths]) paths.add(encodeURI(path));
 let value = text;
 for (const path of [...paths].sort((a, b) => b.length - a.length))
  value = value.split(path).join("<private-path>");
 return value
  .replace(/(?:\/private)?\/tmp\/omp-kit-(?:work-|runtime[-.])[^\s'"<>]*|(?:\/private)?\/var\/folders\/[^/\s]+\/[^/\s]+\/T\/omp-kit-(?:work-|runtime[-.])[^\s'"<>]*/g, "<private-runtime-temp>")
  .replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z ]+ )?PRIVATE KEY-----|$)/g, "<redacted-private-key>")
  .replace(/\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^/\s"'<>@]+@/gi, "$1<redacted>@")
  .replace(/\b(Bearer|Basic)\s+[^\s,"'<>]+/gi, "$1 <redacted>")
  .replace(REPLAY_GENERIC_ASSIGNMENT, "$1<redacted>")
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-(?:ant-|proj-)?[A-Za-z0-9_-]+|xox[baprs]-[A-Za-z0-9-]+|glpat-[A-Za-z0-9_-]+|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, "<redacted>")
  .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "<redacted>");
}

/** Apply the producer privacy policy before bounding each primitive cause field. */
export function redactFullTestCause(cause: FullTestCause, roots: readonly string[]): FullTestCause {
 return {
  cause_code: redactFullTestText(cause.cause_code, roots).slice(0, 100),
  cause_name: redactFullTestText(cause.cause_name, roots).slice(0, 100),
  cause_message: redactFullTestText(cause.cause_message, roots).slice(0, 200),
  cause_stack_head: cause.cause_stack_head === null ? null
   : redactFullTestText(cause.cause_stack_head, roots).split("\n", 2).join("\n").slice(0, 400),
 };
}

function describeCause(error: unknown, roots: readonly string[]): FullTestCause {
 const isError = error instanceof Error;
 const record = error !== null && typeof error === "object" ? error as { code?: unknown } : null;
 return redactFullTestCause({
  cause_code: typeof record?.code === "string" ? record.code : isError ? error.name : "UNKNOWN_ERROR",
  cause_name: isError ? error.name : typeof error,
  cause_message: isError ? error.message : String(error),
  cause_stack_head: isError && error.stack ? error.stack : null,
 }, roots);
}

export function recoverInterruptedRun(error: unknown, roots: readonly string[] = []): { cause: FullTestCause; result: BundledRunResult } {
 if (error instanceof BundledRunInterruptedError)
  return { cause: describeCause(error.originalCause, roots), result: error.partialResult };
 return { cause: describeCause(error, roots), result: { code: 3, stdout: "", stderr: "", in_flight_stage: null } };
}

/** The full harness reports verdicts for neither its planted cases nor its report-only probes. */
export function readLiveVerdictIds(root: string, postcheck = false): string[] {
 const parsed: unknown = JSON.parse(readFileSync(join(root, RELEASE_DATA.liveScenarios), "utf8"));
 if (!Array.isArray(parsed) || !parsed.length) throw new Error("INVALID_LIVE_SCENARIOS");
 const seen = new Set<string>();
 const ids: string[] = [];
 for (const row of parsed) {
  if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id || seen.has(row.id) ||
   (row.plant !== undefined && typeof row.plant !== "boolean")) throw new Error("INVALID_LIVE_SCENARIOS");
  seen.add(row.id);
  if (row.plant !== true && row.kind !== "probe" && (!postcheck || row.postcheck === true)) ids.push(row.id);
 }
 if (!ids.length || (postcheck && ids.length > 8)) throw new Error(postcheck ? "INVALID_POSTCHECK_SCENARIOS" : "INVALID_LIVE_SCENARIOS");
 return ids;
}
/** `stateRoot` defaults to $XDG_STATE_HOME/omp-kit (or ~/.local/state/omp-kit) and is part of the watched operator set. */
export type FullTestInput = FastTestInput & { stateRoot?: string; references?: unknown };
export function currentStageReport(
 progress: NonNullable<BundledRunResult["in_flight_stage"]> | null,
 endedAt = performance.now(),
): { name: string; elapsed_ms: number } | null {
 return progress ? { name: progress.name, elapsed_ms: Math.max(0, Math.round(endedAt - progress.started_at)) } : null;
}

/** Preserve full ladder streams outside an exact-commit archive when its caller supplies the host repo root. */
export function retainProducerOutput(repoRoot: string, output: Pick<BundledRunResult, "stdout" | "stderr">): FullTestProducerArtifacts {
 if (!isAbsolute(repoRoot) || !existsSync(repoRoot)) throw new Error("FULL_TEST_ARTIFACT_ROOT_INVALID");
 const canonicalRepo = realpathSync(repoRoot);
 const scratchRoot = join(canonicalRepo, "var", "agent-tmp");
 mkdirSync(scratchRoot, { recursive: true, mode: 0o700 });
 const canonicalScratch = realpathSync(scratchRoot);
 const relativeScratch = relative(canonicalRepo, canonicalScratch);
 if (relativeScratch === ".." || relativeScratch.startsWith(`..${sep}`) || isAbsolute(relativeScratch))
  throw new Error("FULL_TEST_ARTIFACT_ROOT_ESCAPES_REPO");
 // kitlib owned dir (ompkit-b3zgu), returned to the caller, so auto-cleanup is off. Its .owner is rewritten with
 // repo= the canonical repo root (kitlib writes the cwd): the var/agent-tmp reaper binds the dir to that repo.
 const directory = ownedTmp("full-test", { root: canonicalScratch, autoCleanup: false }).path;
 const stdout_path = join(directory, "producer.stdout");
 const stderr_path = join(directory, "producer.stderr");
 writeFileSync(join(directory, ".owner"),
  `pid=${process.pid}\nlabel=full-test\nrepo=${canonicalRepo}\ncreated=${new Date().toISOString()}\n`, { mode: 0o600 });
 writeFileSync(stdout_path, output.stdout, { mode: 0o600 });
 writeFileSync(stderr_path, output.stderr, { mode: 0o600 });
 return { directory, stdout_path, stderr_path };
}

function referenceInteger(value: string): number | null {
 if (!value.length) return null;
 for (let index = 0; index < value.length; index++) {
  const code = value.charCodeAt(index);
  if (code < 48 || code > 57) return null;
 }
 const count = Number(value);
 return Number.isSafeInteger(count) ? count : null;
}

function referenceRevision(value: unknown): value is string {
 if (typeof value !== "string" || (value.length !== 40 && value.length !== 64)) return false;
 for (let index = 0; index < value.length; index++) {
  const code = value.charCodeAt(index);
  if (!(code >= 48 && code <= 57) && !(code >= 97 && code <= 102)) return false;
 }
 return true;
}

/** Recognize one complete Bun test report; unrelated stage/proof/scenario totals are never substituted. */
function fullTestCounts(stdout: string, stderr: string, argv: readonly string[] | null): { counts: FullTestCounts | null; failing_names: string[] | null } {
 const executable = argv?.[0];
 const name = executable?.slice(executable.lastIndexOf("/") + 1);
 let command = 1;
 // Only a known operand-free prefix is supported; an unknown option's value may itself be "test".
 while (argv?.[command] === "--no-env-file") command++;
 if ((name !== "bun" && name !== "bun.exe") || argv?.[command] !== "test") return { counts: null, failing_names: null };
 if (!stdout.includes("bun test v") && !stderr.includes("bun test v")) return { counts: null, failing_names: null };
 let pass: number | null = null, fail: number | null = null, skip: number | null = null, total: number | null = null;
 let summaries = 0, namedFailures: number | null = null;
 let ambiguous = false;
 const names: string[] = [];
 const inspect = (text: string): void => {
  for (let begin = 0; begin < text.length;) {
   const end = text.indexOf("\n", begin);
   const line = text.slice(begin, end < 0 ? text.length : end).trim();
   begin = end < 0 ? text.length : end + 1;
   const space = line.indexOf(" ");
   const number = space < 0 ? null : referenceInteger(line.slice(0, space));
   const label = space < 0 ? "" : line.slice(space + 1);
   if (number !== null) {
    if (label === "pass") { if (pass !== null) ambiguous = true; else pass = number; }
    else if (label === "fail") { if (fail !== null) ambiguous = true; else fail = number; }
    else if (label === "skip") { if (skip !== null) ambiguous = true; else skip = number; }
    else if (label === "tests failed:" || label === "test failed:") {
     namedFailures = number; names.length = 0;
    }
   }
   if (line.startsWith("(fail) ")) {
    let name = line.slice(7);
    const bracket = name.lastIndexOf(" [");
    if (bracket >= 0 && name.endsWith("]")) {
     const duration = name.slice(bracket + 2, -1);
     const suffix = duration.endsWith("ms") ? 2 : duration.endsWith("s") ? 1 : 0;
     const value = suffix ? duration.slice(0, -suffix) : "";
     if (value.length && Number.isFinite(Number(value))) name = name.slice(0, bracket);
    }
    names.push(name);
   }
   if (line.startsWith("Ran ")) {
    const tests = line.indexOf(" test", 4);
    const count = tests < 0 ? null : referenceInteger(line.slice(4, tests));
    const rest = tests < 0 ? "" : line.slice(tests);
    const across = rest.startsWith(" tests across ") ? 14 : rest.startsWith(" test across ") ? 13 : 0;
    const file = across ? rest.indexOf(" file", across) : -1;
    const files = file < 0 ? null : referenceInteger(rest.slice(across, file));
    const ending = file < 0 ? "" : rest.slice(file);
    if (count !== null && files !== null && files > 0 && (ending.startsWith(" files.") || ending.startsWith(" file."))) {
     total = count; summaries++;
    }
   }
  }
 };
 inspect(stdout); inspect(stderr);
 if (ambiguous || summaries !== 1 || pass === null || fail === null || total === null) return { counts: null, failing_names: null };
 // Bun omits the zero-skip row. Infer zero only from its reported total, never from silence alone.
 if (skip === null && total === pass + fail) skip = 0;
 if (skip === null || total !== pass + fail + skip) return { counts: null, failing_names: null };
 if ((fail === 0 && names.length > 0) || (namedFailures !== null && namedFailures !== fail)) return { counts: null, failing_names: null };
 return {
  counts: { protocol: "BUN_TEST", unit: "TEST_CASE", pass, fail, skip, total },
  failing_names: fail === 0 ? [] : (namedFailures === null || namedFailures === fail) && names.length === fail ? names : null,
 };
}

function fullTextIdentity(text: string): { bytes: number; sha256: string } {
 return { bytes: Buffer.byteLength(text, "utf8"), sha256: createHash("sha256").update(text, "utf8").digest("hex") };
}

function referenceRecord(value: unknown): value is Record<string, unknown> {
 return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fullTestCitations(input: unknown, streams: { stdout: FullTestStreamReference | null; stderr: FullTestStreamReference | null }, redact: (text: string) => string): FullTestResultReference["retention"] {
 const citations: FullTestCitation[] = [], errors: string[] = [];
 let value = input;
 if (typeof value === "string") {
  try { value = JSON.parse(value); } catch { errors.push("Reference input is not JSON"); }
 }
 if (value !== undefined && value !== null && !Array.isArray(value)) errors.push("References must be an array of concrete stream citations");
 if (Array.isArray(value)) for (const [index, row] of value.entries()) {
  const invalid = (): void => { errors.push(`Reference ${index} is incomplete, unsupported, or differs from the captured stream identity`); };
  if (!referenceRecord(row) || (row.stream !== "stdout" && row.stream !== "stderr")) { invalid(); continue; }
  const stream = streams[row.stream];
  if (!stream || row.bytes !== stream.bytes || row.sha256 !== stream.sha256) { invalid(); continue; }
  if (row.kind === "git" && typeof row.repository === "string" && row.repository.length > 0
   && referenceRevision(row.commit) && typeof row.path === "string" && row.path.length > 0
   && !isAbsolute(row.path) && !row.path.split("/").includes("..") && !row.path.includes("\\")
   && (row.bead === undefined || typeof row.bead === "string")) {
   citations.push({ kind: "git", stream: row.stream, repository: redact(row.repository), commit: row.commit,
    path: redact(row.path), bytes: stream.bytes, sha256: stream.sha256,
    ...(typeof row.bead === "string" ? { bead: redact(row.bead) } : {}) });
  } else if (row.kind === "agent-mail" && typeof row.project_key === "string" && row.project_key.length > 0
   && typeof row.message_id === "number" && Number.isSafeInteger(row.message_id) && row.message_id > 0
   && typeof row.attachment === "string" && row.attachment.length > 0) {
   citations.push({ kind: "agent-mail", stream: row.stream, project_key: redact(row.project_key),
    message_id: row.message_id, attachment: redact(row.attachment), bytes: stream.bytes, sha256: stream.sha256 });
  } else invalid();
 }
 // A locator is a citation, not proof that its commit, message or attachment exists or was retrieved.
 return { status: citations.length ? "CITED_UNVERIFIED" : "UNRETAINED", durable: false, citations, errors };
}

/**
 * Full decoded-stream identities and actual execution facts, independent of bounded public previews.
 * Scratch files and supplied external locators never become durable or authenticated evidence here.
 */
export function describeFullTestProducer(result: BundledRunResult | null, options: {
 source_revision: string | null; roots?: readonly string[]; artifact_root?: string; references?: unknown;
}): FullTestProducer {
 const redact = (text: string): string => redactFullTestText(text, options.roots ?? []);
 const stdout = result ? redact(result.stdout) : "", stderr = result ? redact(result.stderr) : "";
 const execution = result?.execution;
 const argv = execution?.launched && Array.isArray(execution.argv) && execution.argv.length > 0
  && execution.argv.every((argument: unknown) => typeof argument === "string") ? execution.argv : null;
 const cwd = execution?.launched && typeof execution.cwd === "string" && execution.cwd.length > 0 ? execution.cwd : null;
 const signal = typeof execution?.signal === "string" ? execution.signal : null;
 const producerExit = execution?.launched && typeof execution.exit_code === "number" && Number.isSafeInteger(execution.exit_code)
  && execution.exit_code >= 0 && signal === null ? execution.exit_code : null;
 let artifacts: FullTestProducerArtifacts | null = null, artifactError: string | null = null;
 if (options.artifact_root !== undefined && result && (execution?.launched || result.stdout.length || result.stderr.length)) {
  try { artifacts = retainProducerOutput(options.artifact_root, { stdout, stderr }); }
  catch (error) { artifactError = redact(error instanceof Error ? error.message : String(error)).slice(0, 200); }
 }
 const stream = (name: "stdout" | "stderr", raw: string, text: string): FullTestStreamReference | null => {
  if (!result || (!execution?.launched && !raw.length)) return null;
  const identity = fullTextIdentity(raw);
  const capture = execution?.[name === "stdout" ? "stdout_capture" : "stderr_capture"] ?? null;
  return {
   representation: "REDACTED_DECODED_UTF8", ...(raw === text ? identity : fullTextIdentity(text)),
   path: artifacts?.[name === "stdout" ? "stdout_path" : "stderr_path"] ?? null, capture,
   capture_complete: execution?.[name === "stdout" ? "stdout_complete" : "stderr_complete"] === true,
   identity_matches: capture ? capture.bytes === identity.bytes && capture.sha256 === identity.sha256 : null,
  };
 };
 const streams = { stdout: stream("stdout", result?.stdout ?? "", stdout), stderr: stream("stderr", result?.stderr ?? "", stderr) };
 const nativeSummary = result?.case_reports
  ? argv?.[0] === "/bin/sh" && argv[1]?.endsWith("/scripts/ladder.sh")
   ? summarizeTestCaseReports(result.case_reports)
   : { counts: null, failing_names: null, error: "Case producer invocation was not observed" }
  : null;
 const summary = nativeSummary ?? (result ? fullTestCounts(result.stdout, result.stderr, argv) : { counts: null, failing_names: null });
 const retention = fullTestCitations(options.references, streams, redact);
 const missing: string[] = [];
 const source = referenceRevision(options.source_revision) ? options.source_revision : null;
 if (!source) missing.push("source_revision");
 if (!argv) missing.push("argv");
 if (!cwd) missing.push("cwd");
 if (producerExit === null) missing.push("producer_exit");
 if (execution?.interrupted) missing.push("execution.interrupted");
 if (!summary.counts) missing.push("counts");
 if (summary.failing_names === null) missing.push("failing_names");
 for (const name of ["stdout", "stderr"] as const) {
  const captured = streams[name];
  if (!captured?.capture) missing.push(`${name}.capture`);
  if (captured?.identity_matches !== true) missing.push(`${name}.identity`);
  if (!captured?.capture_complete) missing.push(`${name}.eof`);
  if (!captured?.path) missing.push(`${name}.storage`);
 }
 if (retention.errors.length) missing.push("citations");
 return {
  producer_rc: result?.code ?? null, stdout, stderr, artifacts, artifact_error: artifactError,
  result_ref: {
   schema_version: 1, source_revision: source, source_revision_authority: "BUILD_METADATA_NOT_EXTERNAL_QUALIFICATION",
   argv: argv?.map(redact) ?? null,
   argv_sha256: argv ? createHash("sha256").update(JSON.stringify(argv), "utf8").digest("hex") : null,
   argv_sha256_representation: "CANONICAL_JSON_ORIGINAL_ARGV", argv_representation: "PRIVACY_REDACTED", cwd: cwd ? redact(cwd) : null,
   execution: !execution?.launched ? "NOT_OBSERVED" : execution.interrupted ? "INTERRUPTED"
    : producerExit !== null || signal !== null ? "EXITED" : "EXIT_NOT_OBSERVED",
   producer_exit: producerExit, runner_exit: result?.code ?? null, signal,
   counts: summary.counts, failing_names: summary.failing_names?.map(redact) ?? null, ...streams,
   case_report_error: nativeSummary?.error ? redact(nativeSummary.error) : null,
   supervisor_note: typeof result?.supervisor_note === "string" ? redact(result.supervisor_note) : null,
   execution_capture_complete: missing.length === 0, missing_fields: missing, retention,
  },
 };
}

function fullTestSourceRevision(root: string): string | null {
 try {
  const manifest = validateReleaseManifest(JSON.parse(readFileSync(join(root, RELEASE_MANIFEST_NAME), "utf8")));
  const entry = manifest.files.find(file => file.path === "package.json");
  if (!entry) return null;
  const path = join(root, "package.json"), info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink()) return null;
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) return null;
  const metadata: unknown = JSON.parse(bytes.toString("utf8"));
  return referenceRecord(metadata) && referenceRevision(metadata.source_revision) ? metadata.source_revision : null;
 } catch { return null; }
}

function sameObservedEntry(before: BigIntStats, after: BigIntStats): boolean {
 return before.dev === after.dev && before.ino === after.ino
  && before.mode === after.mode && before.mtimeNs === after.mtimeNs;
}

/** Fingerprint a complete release-tree observation, not an assertion about writes between scans. */
function snapshotRelease(root: string): string | null {
 const hash = createHash("sha256");
 const block = Buffer.allocUnsafe(64 * 1024);
 const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
 let count = 0, remaining = Number.MAX_SAFE_INTEGER;
 const visit = (path: string, stat: BigIntStats, device: bigint, depth: number): boolean => {
  if (++count > 5000 || stat.dev !== device || stat.ino <= 0n) return false;
  const name = relative(root, path) || ".";
  if (stat.isDirectory()) {
   // Directory st_size measures filesystem allocation, not membership (POSIX leaves it
   // unspecified). Replace it with a stable inventory bound to the same directory object.
   const children = readdirSync(path).sort();
   if ((depth === 0 && children.length > 0) || children.length > 5000 - count) return false;
   hash.update(JSON.stringify([name, String(stat.dev), String(stat.ino), String(stat.mode), String(stat.mtimeNs), children.length]) + "\n");
   for (const child of children) {
    const childPath = join(path, child);
    if (!visit(childPath, lstatSync(childPath, { bigint: true }), device, depth - 1)) return false;
   }
   const after = readdirSync(path).sort();
   return after.length === children.length && children.every((child, index) => child === after[index])
    && sameObservedEntry(stat, lstatSync(path, { bigint: true }));
  }
  // No symlinks, other special files, or unknown file observations in a release.
  if (!stat.isFile() || stat.size < 0n || stat.size > BigInt(remaining)) return false;
  const size = Number(stat.size);
  remaining -= size;
  const fd = openSync(path, flags);
  const stable = (after: BigIntStats) => sameObservedEntry(stat, after)
   && stat.size === after.size && stat.ctimeNs === after.ctimeNs;
  try {
   if (!stable(fstatSync(fd, { bigint: true }))) return false;
   hash.update(JSON.stringify([name, String(stat.dev), String(stat.ino), String(stat.mode), String(stat.mtimeNs), size]) + "\n");
   let total = 0;
   for (let read = readSync(fd, block, 0, block.length, null); read > 0; read = readSync(fd, block, 0, block.length, null)) {
    total += read;
    if (total > size) return false;
    hash.update(block.subarray(0, read));
   }
   return total === size && stable(lstatSync(path, { bigint: true })) && stable(fstatSync(fd, { bigint: true }));
  } finally { closeSync(fd); }
 };
 try {
  const stat = lstatSync(root, { bigint: true });
  return stat.isDirectory() && visit(root, stat, stat.dev, 16) ? hash.digest("hex") : null;
 } catch { return null; }
}

function compareReleaseSnapshots(before: string | null, after: string | null): FullTestReport["snapshots"]["release"] {
 if (before === null || after === null) return { unchanged: null, complete: false };
 return { unchanged: before === after, complete: true };
}

const REGEX_BUDGET_NAMED_LIMIT = 8;
const REGEX_BUDGET_REPORT_LIMIT = 4 * 1024 * 1024;
const REGEX_BUDGET_REPORT_PREFIX = "JSON_REPORT=";
const REGEX_BUDGET_BANNER = /^REGEX-BUDGET: (FAIL|INCONCLUSIVE)(?: ([A-Z][A-Z0-9_]{0,63}) \(.*\))?$/;
const DIAGNOSTIC_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const RULE_BASENAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const conditionIndex = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function diagnosticRecord(value: unknown): Record<string, unknown> | undefined {
 return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function diagnosticCode(value: unknown): string | null {
 return typeof value === "string" && DIAGNOSTIC_CODE.test(value) ? value : null;
}

/** The updater may be reading another release's report. Keep only the recognized, bounded projection. */
export function receiptRegexBudgetDiagnostic(value: unknown, producer_rc: number | null, roots: readonly string[]): RegexBudgetDiagnostic {
 const unknown = { status: "UNKNOWN", producer_rc } as const;
 const diagnostic = diagnosticRecord(value);
 const verdict = diagnostic?.gate_verdict;
 if (diagnostic?.status !== "OBSERVED" || diagnostic.producer_rc !== producer_rc ||
  !((producer_rc === 1 && verdict === "FAIL") || (producer_rc === 75 && verdict === "INCONCLUSIVE"))) return unknown;
 const reference = diagnosticRecord(diagnostic.reference);
 const status = reference?.status, ratio = reference?.ratio;
 if (status !== "OK" && status !== "FAIL" && status !== "INCONCLUSIVE") return unknown;
 const reason = diagnosticCode(reference?.reason);
 if (status === "OK" ? reference?.reason !== null : reason === null) return unknown;
 if (status === "FAIL" ? ratio !== null : typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) return unknown;
 const total = diagnostic.named_total;
 if (!conditionIndex(total) || !Array.isArray(diagnostic.named) ||
  diagnostic.named.length !== Math.min(total, REGEX_BUDGET_NAMED_LIMIT)) return unknown;
 const named: Extract<RegexBudgetDiagnostic, { status: "OBSERVED" }>["named"] = [];
 for (const value of diagnostic.named) {
  const row = diagnosticRecord(value), code = diagnosticCode(row?.code);
  if (typeof row?.rule !== "string" || !conditionIndex(row.condition_index) || !code) return unknown;
  named.push({ rule: RULE_BASENAME.test(row.rule) ? redactFullTestText(row.rule, roots) : "<redacted>",
   condition_index: row.condition_index, code });
 }
 return { status: "OBSERVED", producer_rc, gate_verdict: verdict,
  reference: { status, reason, ratio: typeof ratio === "number" ? ratio : null }, named, named_total: total };
}

/** Project only the producer banner and its one complete JSON report between this stage's start and exit. */
function regexBudgetDiagnostic(lines: readonly string[], start: number, end: number, rc: number): RegexBudgetDiagnostic {
 const unknown = { status: "UNKNOWN", producer_rc: rc } as const;
 if (start < 0 || (rc !== 1 && rc !== 75)) return unknown;
 let banner: RegExpExecArray | null = null;
 let rawReport: string | undefined;
 for (let i = start; i < end; i++) {
  const line = lines[i]!;
  if (line.startsWith("REGEX-BUDGET: ")) {
   if (banner || !(banner = REGEX_BUDGET_BANNER.exec(line))) return unknown;
  } else if (line.startsWith(REGEX_BUDGET_REPORT_PREFIX)) {
   if (!banner || rawReport !== undefined || line.length > REGEX_BUDGET_REPORT_LIMIT) return unknown;
   rawReport = line;
  }
 }
 const verdict = rc === 1 ? "FAIL" : "INCONCLUSIVE";
 if (banner?.[1] !== verdict || rawReport === undefined) return unknown;
 let report: Record<string, unknown> | undefined;
 try { report = diagnosticRecord(JSON.parse(rawReport.slice(REGEX_BUDGET_REPORT_PREFIX.length))); }
 catch { return unknown; }
 if (report?.status !== verdict || !Array.isArray(report.measurements) || !Array.isArray(report.lint_violations)) return unknown;
 const reference = diagnosticRecord(report.reference);
 const status = reference?.status;
 if (status !== "OK" && status !== "FAIL" && status !== "INCONCLUSIVE") return unknown;
 const ratio = reference?.ratio;
 const reason = diagnosticCode(reference?.reason);
 if (status === "FAIL" ? ratio !== null : typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) return unknown;
 if (status === "OK" ? reference?.reason !== undefined : reason === null) return unknown;
 const trackingReason = (section: unknown) => diagnosticCode(diagnosticRecord(diagnosticRecord(section)?.tracking)?.reason);
 const bannerReason = verdict === "FAIL" ? (status === "FAIL" ? reason : null)
  : status === "INCONCLUSIVE" ? reason : trackingReason(report.stream) ?? trackingReason(report.write_edit);
 if ((banner[2] ?? null) !== bannerReason) return unknown;

 const named: Extract<RegexBudgetDiagnostic, { status: "OBSERVED" }>["named"] = [];
 let namedTotal = 0;
 const add = (row: Record<string, unknown> | undefined, failure: unknown): boolean => {
  const rule = row?.rule, condition = row?.condition_index, code = diagnosticCode(failure);
  if (typeof rule !== "string" || !rule || !conditionIndex(condition) || !code) return false;
  namedTotal++;
  if (named.length < REGEX_BUDGET_NAMED_LIMIT) named.push({
   rule: RULE_BASENAME.test(rule) ? redactFullTestText(rule, []) : "<redacted>",
   condition_index: condition, code,
  });
  return true;
 };
 for (const value of report.measurements) {
  const row = diagnosticRecord(value);
  if (!Array.isArray(row?.failures)) return unknown;
  for (const failure of row.failures) if (!add(row, diagnosticRecord(failure)?.code)) return unknown;
 }
 for (const value of report.lint_violations) {
  const row = diagnosticRecord(value);
  if (!add(row, row?.code)) return unknown;
 }
 return { status: "OBSERVED", producer_rc: rc, gate_verdict: verdict,
  reference: { status, reason, ratio: typeof ratio === "number" ? ratio : null }, named, named_total: namedTotal };
}

/**
 * Parse exactly the ordered live rows shipped by the selected release; a passing shell rc alone is insufficient.
 * The installed kit validates the TARGET release's ladder during an update, so a stage name this version does not
 * know is a newer release's stage: it must be GREEN and is accepted. Every stage this version knows must still
 * appear, GREEN, in this order; a known stage that is skipped or reordered is a failure.
 * A selected profile (expectedStages) applies the same rule to its own stages; stages outside the profile
 * are absent from the returned map (never NOT_RUN). The default is the full ladder, unchanged.
 */
export function classifyLadder(result: BundledRunResult, ids: readonly string[], output: Pick<BundledRunResult, "stdout" | "stderr"> = result, startFrom?: FullStageName, expectedStages: readonly FullStageName[] = STAGES): {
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
 let evidence: string[] = [];
 let regexStageStart = -1;
 for (let index = 0; index < lines.length; index++) {
  const line = lines[index]!;
  if (line.startsWith("OMP_KIT_STAGE_START name=")) regexStageStart = line === "OMP_KIT_STAGE_START name=regex-budget" ? index + 1 : -1;
  const match = /^(GREEN|RED)\s+(\S+) producer_rc=(\d+)(?: duration_ms=(\d+))?(?:\s|$)/.exec(line);
  if (!match) continue;
  const name = match[2]!;
  const rcMismatch = (match[1] === "GREEN" && match[3] !== "0") || (match[1] === "RED" && match[3] === "0");
  if (rcMismatch || (isKnown(name) && name !== expected[next])) {
   failures.push("Ladder stage order, identity, or producer rc mismatch");
   break;
  }
  if (isKnown(name)) {
   if (name === "cli-crosscheck" && match[1] === "RED" && match[3] === "3" && trustGuardRefusal) {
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
   stages[name] = { status: match[1] === "GREEN" ? "PASS" : "FAIL", producer_rc: Number(match[3]),
    duration_ms: match[4] === undefined ? null : Number(match[4]) };
   let deferral: string | null = null;
   let slowHost: string | null = null;
   if (match[1] === "RED") {
    if (name === "regex-budget") stages[name].regex_budget_diagnostic = regexBudgetDiagnostic(lines, regexStageStart, index, Number(match[3]));
    const marker = `OMP_KIT_STAGE_START name=${name}\n`;
    const start = output.stdout.startsWith(marker) ? 0 : output.stdout.indexOf("\n" + marker);
    if (start < 0) {
     stages[name].reason = "Failed-stage output unavailable: start marker not observed";
    } else {
     const begin = output.stdout.startsWith(marker) ? 0 : start + 1;
     const end = output.stdout.indexOf("\nOMP_KIT_STAGE_START name=", begin + marker.length);
     const until = end < 0 ? output.stdout.length : end + 1;
     const length = until - begin;
     evidence = output.stdout.slice(begin, until).split("\n").filter(text => text.startsWith("FAIL  ")
      || (name === "regex-budget" && (text.startsWith("live stream: ") || text.startsWith("write/edit stream: "))));
     stages[name].output = {
      stdout_chars: length,
      ...(length > 2500 ? { stdout_head: output.stdout.slice(begin, begin + 2500) } : {}),
      stdout_tail: output.stdout.slice(Math.max(begin, until - 2500), until),
      stderr_tail: output.stderr.slice(-1000),
     };
    // ladder.sh wraps every stage after manifest in `omp-kit heavy`, whose refusal to admit work under load is
    // exit 75 with a RESOURCE_DEFERRED line (merged into the stage's stdout). The stage never ran its check.
    if (match[3] === "75") deferral = output.stdout.slice(begin, until).split("\n")
     .find(text => text.startsWith("RESOURCE_DEFERRED: "))?.slice("RESOURCE_DEFERRED: ".length).trim() ?? null;
    // POSTCHECKLOAD1: regex-budget exits 75 (INCONCLUSIVE_EXIT_CODE) when the host is too slow to judge
    // (reference ratio above clamp). Like a heavy deferral, the release was never judged on timing — but only
    // for that reason; every other INCONCLUSIVE or FAIL verdict still fails the run.
    slowHost = deferral === null && name === "regex-budget" && match[3] === "75" ? output.stdout.slice(begin, until).split("\n")
     .find(text => text.includes("REGEX-BUDGET: INCONCLUSIVE") && text.includes("REFERENCE_RATIO_ABOVE_CLAMP"))?.trim() ?? null : null;
    if (deferral !== null) {
     stages[name].status = "DEFERRED";
     stages[name].reason = `omp-kit heavy deferred the stage before it ran: ${deferral}`;
    } else if (slowHost !== null) {
     stages[name].status = "DEFERRED";
     stages[name].reason = `regex-budget INCONCLUSIVE on a too-slow host: ${slowHost}`;
    }
   }
   }
   next++;
   if (deferral !== null) { failures.push(`Stage ${name} deferred by heavy admission (producer_rc=75): ${deferral}`); break; }
   if (slowHost !== null) { failures.push(`Stage ${name} deferred: host too slow to judge (REFERENCE_RATIO_ABOVE_CLAMP)`); break; }
  }
  if (match[1] === "RED") { failures.push(`Stage ${name} returned producer_rc=${match[3]}`, ...evidence); break; }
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
 if (result.code === 0 && (next !== expected.length || !/^LADDER: GREEN$/m.test(result.stdout))) failures.push("Producer returned success without every named GREEN stage and LADDER: GREEN");
 if (result.code !== 0 && !failures.length && !trustGuardNotRun) failures.push(`Ladder exited ${result.code} before a named RED stage`);
 // Isolation can never PASS: a skipped prefix, or a named stage that never stepped, fails
 // the run even when the producer exited 0 (the shell now exits 2 in that case too).
 if (startFrom !== undefined && stages[startFrom].status === "NOT_RUN") failures.push(`Ladder started at ${startFrom} (OMP_KIT_LADDER_FROM) but that stage never ran; isolated runs cannot PASS`);
 else if (startSkipped && result.code === 0) failures.push(`Ladder started at ${startFrom} (OMP_KIT_LADDER_FROM) with skipped stages; isolated runs cannot PASS`);
 return { stages, live_scenarios: { expected_ids: [...ids], observed_ids: ordinary,
  status: !liveJudged ? "NOT_RUN" : livePassed ? "PASS" : "FAIL" }, failures };
}

/**
 * PASS needs every proof and no failure. When the only failure is a stage `omp-kit heavy` deferred before it
 * ran, the release was not judged at all: DEFERRED (exit 3, like BLOCKED), never PASS and never a FAIL verdict.
 * Any other failure beside a deferral (a changed operator file, a changed release) keeps the run FAIL.
 */
export function fullTestVerdict(input: { passed: boolean; blocked: boolean; cause: FullTestCause | null; failures: readonly string[];
 stages: Record<FullStageName, FullStage> }): { status: FullTestStatus; exitCode: 0 | 1 | 3 } {
 const deferredStage = Object.values(input.stages).some(stage => stage.status === "DEFERRED");
 if (input.passed && !input.failures.length && !deferredStage) return { status: "PASS", exitCode: 0 };
 if (deferredStage && input.cause === null && input.failures.length === 1) return { status: "DEFERRED", exitCode: 3 };
 return input.blocked ? { status: "BLOCKED", exitCode: 3 } : { status: "FAIL", exitCode: 1 };
}

/**
 * KITPRODUCER1 (ompkit-rub5t): the 0.2.171 install ended PARTIAL because live kit producers rewrote their own state by
 * atomic rename during the isolated test: `omp-kit pipeline run` ledgers and result files under <stateRoot>/pipeline/
 * and the scratch registry under <stateRoot>/scratch-roots/. No writer holds either open at a snapshot, so the
 * concurrent-writer probe cannot see them, and under SERVEON1 the conveyor always runs. Same provenance rule as
 * POSTFENCE (operator-snapshot.ts): the two namespaces are added to the sandbox deny-list every isolated-test process
 * runs under (kitProducerFence), so a change under them cannot be the test's own write; the test's own attempt to
 * write there gets EPERM and fails the stage. A change under them is skipped only when the run's fence carries the
 * deny rule for that namespace (liveProducerPaths). With no fence (not darwin, no sandbox-exec) or the plain
 * operatorWriteFence, nothing is skipped and every change fails. Accepted residual, as for POSTFENCE: the fence covers
 * the test's own processes, not IPC or an existing hard link into the namespace.
 */
const KIT_PRODUCER_NAMESPACES = ["pipeline", "scratch-roots"] as const;
/**
 * SKILLPICKISOLATION1 (ompkit-e7xq3.2): the 0.2.180 install postcheck ended FAIL because the live
 * skillpick-v2 service rewrote its corpus state under <stateRoot>/skillpick-v2/ during the isolated
 * test (corpus-homes.json, corpus-report.json, corpus.jsonl.rejected), and no fenced namespace
 * covered it. Same deny+attribution contract as KITPRODUCER1: the namespace joins the sandbox deny
 * list every isolated-test process runs under (kitProducerFence), so a change under it cannot be the
 * test's own write (the test's own attempt gets EPERM and fails the stage); a change under it is
 * skipped only when the run's fence carries the deny for that namespace and the state root matches
 * exactly (liveProducerPaths). Never blanket-excluded from the watched set: with no fence, the plain
 * operator fence, or another state root, the change still fails.
 */
const LIVE_SERVICE_NAMESPACES = ["skillpick-v2"] as const;
/**
 * LEGACYSKILLPICKLOG1 (ompkit-e7xq3.2): the measured 0.2.180 change set also had
 * <stateRoot>/skillpick/query-log.jsonl — the legacy log path beside the skillpick-v2
 * namespace — rewritten by a completed foreign append during the isolated test. Exact-file
 * deny only, never the whole skillpick namespace: sibling files under skillpick/ stay
 * watched, and a change to one of them still fails. Same deny+attribution contract as the
 * namespaces above: the file joins the sandbox deny list (as a literal, not a subpath), so
 * a change to it cannot be the test's own write, and it is skipped only when the run's
 * fence carries that literal deny for the same state root (liveProducerPaths).
 */
const LEGACY_LIVE_SERVICE_FILES = ["skillpick/query-log.jsonl"] as const;
const MAX_LIVE_PRODUCER_PATHS = 5_000;

// Seatbelt's regex reader needs a single escape layer and a leading character-class dash.
// An unrepresentable root keeps the default watcher behavior: no deny, no attribution.
function receiptArchiveDeny(physicalRoot: string, archive = true): string | null {
	if (/["\x00-\x1f\x7f]/.test(physicalRoot)) return null;
	const escapedRoot = physicalRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const receipt = CLAUDE_SAVE_RECEIPT_PATTERN.source.slice(1, -1).replace("[A-Za-z0-9._-]", "[-A-Za-z0-9._]");
	return `(deny file-write* (regex #"^${escapedRoot}/${receipt}${archive ? "\\.gz" : ""}$"))`;
}

function retentionReceiptFence(physicalRoot: string) {
	const source = receiptArchiveDeny(physicalRoot, false);
	if (source === null) return null;
	const receipt = join(physicalRoot, SCRATCH_REAPER_RECEIPT);
	const parent = dirname(receipt);
	const rules = `${source}\n(deny file-write* (literal ${JSON.stringify(receipt)}))\n(deny file-write-unlink (literal ${JSON.stringify(parent)}))\n`;
	return { receipt, parent, rules };
}

type RetentionProof = {
	physicalRoot: string | null;
	rootIdentity: string | null;
	startMs: number;
	endMs: number;
	outputs: readonly ReceiptArchive[];
};
type KitWriterContext = LiveWriterContext & { retentionProof?: RetentionProof | null };

function creditReceiptArchives(
	attributed: Map<string, LiveWriterEvidence>, before: WatchedSnapshot, after: WatchedSnapshot,
	proof: RetentionProof, stateRoot: string, physicalRoot: string, fence: WriteFence,
): void {
	const access = retentionReceiptFence(physicalRoot);
	if (!access || !fence.ancestors.includes(access.parent) || !fence.profile.includes(access.rules)) return;
	const oldRoot = before.retainedReceipts, newRoot = after.retainedReceipts;
	if (oldRoot?.directory !== stateRoot || newRoot?.directory !== stateRoot ||
		oldRoot.physical !== physicalRoot || newRoot.physical !== physicalRoot || proof.physicalRoot !== physicalRoot ||
		!proof.rootIdentity || proof.rootIdentity !== oldRoot.identity || proof.rootIdentity !== newRoot.identity ||
		!Number.isSafeInteger(proof.startMs) || !Number.isSafeInteger(proof.endMs) || proof.startMs > proof.endMs ||
		proof.outputs.length * 2 > MAX_LIVE_PRODUCER_PATHS) return;
	const mode = constants.S_IFREG | 0o600;
	for (const output of proof.outputs) {
		if (!Number.isSafeInteger(output.completedAtMs) || output.completedAtMs < proof.startMs || output.completedAtMs > proof.endMs ||
			!CLAUDE_SAVE_RECEIPT_PATTERN.test(output.receipt) || output.archive !== `${output.receipt}.gz`) continue;
		const source = join(stateRoot, output.receipt), archive = join(stateRoot, output.archive);
		if (oldRoot.images.has(archive) || newRoot.images.has(source) ||
			oldRoot.images.get(source) !== `file:600:${output.before.sha256}` ||
			newRoot.images.get(archive) !== `file:600:${output.after.sha256}` ||
			oldRoot.files.get(source) !== `1:${output.before.dev}:${output.before.ino}:${mode}` ||
			newRoot.files.get(archive) !== `1:${output.after.dev}:${output.after.ino}:${mode}`) continue;
		attributed.set(archive, { source: "write-fence", namespace: archive, profile_sha256: fence.profile_sha256 });
		if (before.entries.has(source)) attributed.set(source, { source: "write-fence", namespace: source, profile_sha256: fence.profile_sha256 });
	}
}

// Retention uses exclusive create, never archive overwrite or unlink. Reject other
// file shapes, including aliases that could defeat a path-based deny.
function isNewReceiptArchive(path: string, stateRoot: string, physicalRoot: string, before: WatchedSnapshot, after: WatchedSnapshot): boolean {
	if (dirname(path) !== stateRoot || !path.endsWith(".gz") ||
		!CLAUDE_SAVE_RECEIPT_PATTERN.test(basename(path).slice(0, -3)) ||
		before.entries.has(path) || !after.entries.get(path)?.startsWith("file:600:")) return false;
	try {
		if (realpathSync(stateRoot) !== physicalRoot) return false;
		const stat = lstatSync(path);
		return stat.isFile() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600;
	} catch { return false; }
}

/** The operator write fence plus a deny on the kit-producer and live-service namespaces; null where no fence can be applied. */
export function kitProducerFence(
	stateRoot: string | null, platform?: NodeJS.Platform, executable?: string, options?: { retentionReceipts?: boolean },
): WriteFence | null {
	const base = operatorWriteFence(stateRoot, platform, executable);
	if (!base) return null;
	const composer = base.denied.find(path => basename(path) === "composer");
	if (composer === undefined) throw new Error("WRITE_FENCE_SHAPE: the operator fence names no composer namespace");
	const physicalRoot = dirname(composer);
	const extraDirs = [...KIT_PRODUCER_NAMESPACES, ...LIVE_SERVICE_NAMESPACES].map(name => join(physicalRoot, name));
	const extraFiles = LEGACY_LIVE_SERVICE_FILES.map(file => join(physicalRoot, file));
	const marker = "(allow process-exec";
	if (!base.profile.includes(marker)) throw new Error("WRITE_FENCE_SHAPE: the operator fence profile changed shape");
	const rule = `(deny file-write* ${extraDirs.map(path => `(subpath ${JSON.stringify(path)})`).join(" ")}${extraFiles.map(path => ` (literal ${JSON.stringify(path)})`).join("")})`;
	const archives = receiptArchiveDeny(physicalRoot);
	const retention = options?.retentionReceipts ? retentionReceiptFence(physicalRoot) : null;
	const profile = base.profile.replace(marker, () => `${rule}\n${archives ? `${archives}\n` : ""}${retention?.rules ?? ""}${marker}`);
	return {
		...base, denied: [...base.denied, ...extraDirs, ...extraFiles, ...(retention ? [retention.receipt] : [])],
		ancestors: retention ? [...base.ancestors, retention.parent] : base.ancestors,
		profile, profile_sha256: createHash("sha256").update(profile).digest("hex"),
	};
}

/** Build the write policy consumed by the installed updater's smoke-test profile. */
export function postcheckWriteFence(stateRoot: string): WriteFence | null {
	return protectOperatorState(kitProducerFence(stateRoot, undefined, undefined, { retentionReceipts: true }));
}

/** Changes under a kit-producer or live-service namespace — or to a legacy live-service file —
 * the run's fence denied the isolated test; everything else is not attributed. */
export function liveProducerPaths(before: WatchedSnapshot, after: WatchedSnapshot, context: KitWriterContext): ReadonlyMap<string, LiveWriterEvidence> {
	const attributed = new Map<string, LiveWriterEvidence>();
	const { stateRoot, fence } = context;
	if (!stateRoot || !fence || fence.stateRoot !== stateRoot) return attributed;
	const composer = fence.denied.find(path => basename(path) === "composer");
	if (composer === undefined) return attributed;
	const physicalRoot = dirname(composer);
	const archiveRule = fence.executable === "/usr/bin/sandbox-exec" && fence.ancestors.includes(physicalRoot)
		? receiptArchiveDeny(physicalRoot) : null;
	// Proof is exclusion of the isolated process, not identity of the outside writer.
	const archivesFenced = archiveRule !== null && fence.profile.split("\n").includes(archiveRule);
	if (archivesFenced && context.retentionProof) creditReceiptArchives(attributed, before, after, context.retentionProof, stateRoot, physicalRoot, fence);
	const legacyArchivesFenced = archivesFenced && context.retentionProof === undefined;
	const coveredDirs = [...KIT_PRODUCER_NAMESPACES, ...LIVE_SERVICE_NAMESPACES].filter(name => {
		const physical = join(physicalRoot, name);
		return fence.denied.includes(physical) && fence.profile.includes(`(subpath ${JSON.stringify(physical)})`);
	}).map(name => join(stateRoot, name));
	const coveredFiles = LEGACY_LIVE_SERVICE_FILES.filter(file => {
		const physical = join(physicalRoot, file);
		return fence.denied.includes(physical) && fence.profile.includes(`(literal ${JSON.stringify(physical)})`);
	}).map(file => join(stateRoot, file));
	if (!coveredDirs.length && !coveredFiles.length && !legacyArchivesFenced) return attributed;
	const within = (root: string, path: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
	const changed = new Set<string>();
	for (const [path, value] of before.entries) if (after.entries.get(path) !== value) changed.add(path);
	for (const path of after.entries.keys()) if (!before.entries.has(path)) changed.add(path);
	for (const path of [...changed].sort()) {
		if (attributed.size >= MAX_LIVE_PRODUCER_PATHS) break;
		const namespace = coveredDirs.find(root => within(root, path)) ??
			(coveredFiles.includes(path) || (legacyArchivesFenced && isNewReceiptArchive(path, stateRoot, physicalRoot, before, after)) ? path : undefined);
		if (namespace === undefined) continue;
		attributed.set(path, { source: "write-fence", namespace, profile_sha256: fence.profile_sha256 });
	}
	return attributed;
}

/** Every change the run's fence proves the isolated test did not make: live-fleet namespaces and kit producers. */
export function liveWriterAttribution(before: WatchedSnapshot, after: WatchedSnapshot, context: KitWriterContext,
	exclude?: ReadonlySet<string>): ReadonlyMap<string, LiveWriterEvidence> {
	const producers = liveProducerPaths(before, after, context);
	const attributed = new Map(liveWriterPaths(before, after, context, exclude));
	for (const [path, evidence] of producers)
		if (!attributed.has(path) && !ambiguousIsolatedStatePath(path, before, after)) attributed.set(path, evidence);
	return attributed;
}

/**
 * TEST-ONLY snapshot-window rendezvous (POSTCHECKBROWSER1). When OMP_KIT_POSTCHECK_WINDOW_DIR
 * names a directory, runFullTest writes <dir>/postcheck-before after taking its before snapshots
 * and waits (bounded) for <dir>/postcheck-go before running the isolated test, so the test can
 * place a write provably inside the snapshot window instead of racing a sleep loop. Unset: no-op.
 * A missing directory or a wait timeout throws: proceeding silently would weaken the test to a race.
 */
async function holdPostcheckWindowForTestWrite(): Promise<void> {
	const dir = process.env.OMP_KIT_POSTCHECK_WINDOW_DIR;
	if (dir === undefined || dir === "") return;
	let stat;
	try { stat = lstatSync(dir); } catch { throw new Error("KIT_POSTCHECK_WINDOW_INVALID"); }
	if (!stat.isDirectory()) throw new Error("KIT_POSTCHECK_WINDOW_INVALID");
	writeFileSync(join(dir, "postcheck-before"), "before\n");
	// wallclock: test-only bound covering CI scheduling stalls; the outer runKitPostcheck
	// deadline_s still caps the whole postcheck, so a stuck test fails instead of hanging a run.
	const deadline = Date.now() + 120_000;
	while (!existsSync(join(dir, "postcheck-go"))) {
		if (Date.now() >= deadline) throw new Error("KIT_POSTCHECK_WINDOW_TIMEOUT");
		await Bun.sleep(10);
	}
}

/** Actual OMP live calls run in a private HOME; never claim the operator's effective profile was certified. */
export async function runFullTest(input: FullTestInput, expectedCounts?: FastTestExpectations): Promise<FullTestReport> {
 if (![input.root, input.executablePath, input.home, ...(input.project ? [input.project] : [])].every(isAbsolute))
  throw new Error("full-test release, executable, HOME, and project paths must be absolute");
 const sourceRevision = fullTestSourceRevision(input.root);
 const references = input.references ?? process.env.OMP_KIT_FULL_TEST_REFERENCES;
 const artifactRepo = process.env.OMP_KIT_CASE_CWD ?? process.env.GITHUB_WORKSPACE;
 // The updater delegates execution to this target runtime without changing the watched receipt-state root.
 const stateRoot = input.stateRoot ?? process.env.OMP_KIT_POSTCHECK_STATE_ROOT ?? join(process.env.XDG_STATE_HOME ?? join(input.home, ".local", "state"), "omp-kit");
 const watchedPaths = operatorWatchedPaths(input.home, stateRoot);
 // Only project paths a kit run could write; the rest of a real repository changes under concurrent work.
 const projectPaths = input.project ? [".omp", ".agents", ".claude"].map(name => join(input.project!, name)) : [];
 // POSTFENCE (ompkit-6gbej): every isolated-test process below runs under this fence, so a change in a fenced live-fleet
 // namespace cannot be the test's own write. Null (no sandbox-exec, not darwin): nothing is skipped as a live write.
 // POSTCHECKFAST1 (ompkit-e7xq3): a kit-update postcheck runs the fast tier plus only the
 // postcheck profile stages. Selection keys off exactly the env the installed updater sends
 // (OMP_KIT_POSTCHECK_STATE_ROOT); no new flag the old updater does not know.
 const postcheckProfile = isPostcheckProfile();
 const fence = postcheckProfile ? postcheckWriteFence(stateRoot) : kitProducerFence(stateRoot);
 const writeFence = fence ? { profile: fence.profile, profile_sha256: fence.profile_sha256 } : null;
 const useRetentionProof = postcheckProfile && fence !== null;
 const snapshotOptions = useRetentionProof ? { trackRetainedReceipts: true, trackIsolatedState: true } : undefined;
 const startMs = useRetentionProof ? Date.now() : 0;
 const hadRetentionReceipt = useRetentionProof && readScratchRetentionProof(stateRoot, 0, startMs) !== undefined;
 const afterSnapshots = () => {
  const release = snapshotRelease(input.root);
  const home = snapshotWatched(watchedPaths, snapshotOptions);
  const endMs = useRetentionProof ? Date.now() : 0;
  const receipt = useRetentionProof ? readScratchRetentionProof(stateRoot, startMs, endMs) : undefined;
  // An older keeper may still run during activation. Only its existing gzip-only exclusion survives.
  const retentionProof = receipt ? { ...receipt, startMs, endMs } : (receipt === null || hadRetentionReceipt ? null : undefined);
  return { release, home, project: snapshotWatched(projectPaths), liveWriter: { stateRoot, fence, retentionProof } };
 };
 const before = { release: snapshotRelease(input.root), home: snapshotWatched(watchedPaths, snapshotOptions), project: snapshotWatched(projectPaths) };
	await holdPostcheckWindowForTestWrite();
	const fastStarted = performance.now();
	const fastInput = { ...input, writeFence: fence };
	const fast = expectedCounts ? await runFastTest(fastInput, expectedCounts) : await runFastTest(fastInput);
	const fast_duration_ms = Math.round(performance.now() - fastStarted);
 const defaults = Object.fromEntries((postcheckProfile ? POSTCHECK_STAGES : STAGES).map(name => [name, { status: "NOT_RUN", producer_rc: null, duration_ms: null }])) as Record<FullStageName, FullStage>;
 const empty = describeFullTestProducer(null, { source_revision: sourceRevision, references, roots: [input.root, input.home] });
 if (fast.status !== "PASS") {
  const after = afterSnapshots();
  const [homeWriters, projectWriters] = await Promise.all([
   activeConcurrentWriterPaths(before.home, after.home), activeConcurrentWriterPaths(before.project, after.project),
  ]);
  const snapshots = { release: compareReleaseSnapshots(before.release, after.release),
   home: compareWatched(before.home, after.home, input.home, homeWriters, liveWriterAttribution(before.home, after.home, after.liveWriter, homeWriters)),
   project: compareWatched(before.project, after.project, input.home, projectWriters), write_fence: writeFence };
  const failures = [...fast.failures];
  if (!snapshots.release.complete) failures.push("Release snapshot was incomplete");
  else if (!snapshots.release.unchanged) failures.push("Release snapshot changed during failed fast stage");
  for (const path of [...snapshots.home.changed_paths, ...snapshots.project.changed_paths]) failures.push(`Operator file changed during failed fast stage: ${path}`);
  const status = failures.length > fast.failures.length ? "FAIL" : fast.status;
  return { status, exitCode: status === "FAIL" ? 1 : 3, fast, fast_duration_ms, omp_version: null,
   stages: defaults, current_stage: null, cause: null,
   proofs: { G4_live: { status: "NOT_RUN", expected_scenarios: 0, observed_scenarios: 0, plant: "NOT_RUN" } },
   live_scenarios: { expected_ids: [], observed_ids: [], status: "NOT_RUN" }, snapshots,
   producer: empty, failures, proof_scope: "ISOLATED_FIXTURE_ONLY" };
 }
 const ids = readLiveVerdictIds(input.root, postcheckProfile);
 const identity = resolveOmpIdentity(process.env);
 const ompPackage: unknown = JSON.parse(readFileSync(join(identity.packageRoot, "package.json"), "utf8"));
 const ompVersion = ompPackage && typeof ompPackage === "object" && "version" in ompPackage && typeof ompPackage.version === "string"
  ? ompPackage.version : null;
 let result: BundledRunResult;
 const privateRoots = [input.root, input.home, input.project, input.stateRoot, process.env.HOME,
  identity.packageRoot, identity.launcher, identity.source, identity.nativeRoot].filter((path): path is string => Boolean(path));
 let cause: FullTestCause | null = null;
 // The native certification workflow sets this only for the Intel macOS row.
 const regexBudgetRuns = process.env.OMP_KIT_NATIVE_REGEX_BUDGET_RUNS;
 if (regexBudgetRuns !== undefined && regexBudgetRuns !== "1" && regexBudgetRuns !== "5")
  throw new Error("INVALID_NATIVE_REGEX_BUDGET_RUNS");
 // RELFLAKE1 ladder isolation (test-only): start the ladder at a named stage so a fixture that
 // plants a later-stage failure does not depend on load-sensitive earlier gates. A typo fails
 // fast here and in ladder.sh; the runner reports skipped stages NOT_RUN with the reason named.
 const ladderFrom = process.env.OMP_KIT_LADDER_FROM;
 if (ladderFrom !== undefined && !(STAGES as readonly string[]).includes(ladderFrom)) throw new Error("INVALID_LADDER_FROM");
 // POSTCHECKFAST1: the postcheck ladder runs only its profile stages; --from isolation never combines with it.
 const ladderArgs = postcheckProfile ? ["--postcheck"] : [...(regexBudgetRuns === "5" ? ["--regex-budget-runs", "5"] : []), ...(ladderFrom !== undefined ? ["--from", ladderFrom] : [])];
 try { result = await runIsolatedShell("scripts/ladder.sh", ladderArgs, input.root, input.executablePath, { writeFence: fence }); }
 catch (error) {
  const interrupted = recoverInterruptedRun(error, privateRoots);
  cause = interrupted.cause;
  result = interrupted.result;
 }
 const after = afterSnapshots();
 const [homeWriters, projectWriters] = await Promise.all([
  activeConcurrentWriterPaths(before.home, after.home), activeConcurrentWriterPaths(before.project, after.project),
 ]);
 const snapshots = { release: compareReleaseSnapshots(before.release, after.release),
  home: compareWatched(before.home, after.home, input.home, homeWriters, liveWriterAttribution(before.home, after.home, after.liveWriter, homeWriters)),
  project: compareWatched(before.project, after.project, input.home, projectWriters), write_fence: writeFence };
 const redact = (text: string) => redactFullTestText(text, privateRoots);
 const producer = describeFullTestProducer(result, { source_revision: sourceRevision, references, roots: privateRoots,
  ...(artifactRepo === undefined ? {} : { artifact_root: artifactRepo }) });
 const { stdout, stderr } = producer;
 const classified = classifyLadder(result, ids, { stdout, stderr }, postcheckProfile ? undefined : (ladderFrom as FullStageName | undefined),
  postcheckProfile ? POSTCHECK_STAGES : STAGES);
 const currentStage = currentStageReport(result.in_flight_stage ?? null);
 const failures = [...classified.failures];
 if (!snapshots.release.complete) failures.push("Release snapshot was incomplete");
 else if (!snapshots.release.unchanged) failures.push("Release snapshot changed during isolated test");
 for (const path of [...snapshots.home.changed_paths, ...snapshots.project.changed_paths]) failures.push(`Operator file changed during isolated test: ${path}`);
 for (const path of [...snapshots.home.incomplete_paths, ...snapshots.project.incomplete_paths]) failures.push(`Operator file could not be read completely: ${path}`);
 const incomplete = !snapshots.release.complete || !snapshots.project.complete || !snapshots.home.complete;
 const passed = result.code === 0 && !failures.length && classified.live_scenarios.status === "PASS" && classified.stages["e2e-plant"]?.status === "PASS";
 const plantStatus = classified.stages["e2e-plant"]?.status;
 const plant = plantStatus === "NOT_RUN" || plantStatus === "DEFERRED" ? "NOT_RUN"
  : plantStatus === "PASS" && !failures.includes("Planted negative control was not named RED") ? "PASS" : "FAIL";
 const guardBlocked = classified.stages["cli-crosscheck"]?.reason?.startsWith("omp-trust-guard FAIL-CLOSED") === true;
 const blocked = result.code === 3 || guardBlocked || (incomplete && failures.length === 1 && result.code === 0);
 const { status, exitCode } = fullTestVerdict({ passed, blocked, cause, failures, stages: classified.stages });
 return { status, exitCode,
  fast, fast_duration_ms, omp_version: ompVersion, stages: classified.stages,
  current_stage: currentStage, cause, live_scenarios: classified.live_scenarios,
  proofs: { G4_live: { status: classified.live_scenarios.status === "NOT_RUN" ? "NOT_RUN" : classified.live_scenarios.status === "PASS" && plant === "PASS" ? "PASS" : "FAIL",
   expected_scenarios: ids.length, observed_scenarios: classified.live_scenarios.observed_ids.length, plant } },
  snapshots, producer: { ...producer, stdout: passed ? stdout : stdout.slice(-2500),
   stderr: passed ? stderr : stderr.slice(-1000) },
  failures: failures.map(redact), proof_scope: "ISOLATED_FIXTURE_ONLY" };
}
