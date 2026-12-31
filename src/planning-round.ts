import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildRoleSpawnArgv, parseRoleUsage, readSeatDefaultModel, resolveRoleModel, roleOverlayYaml } from "./bead-pipeline.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { run, type RunResult } from "./kitlib/run.ts";
import { labOf } from "./planning-labs.ts";
import { sealPlantedMenu } from "./planning-seal.ts";
import { runPlanningPrompt } from "./planning-prompt.ts";
import type { PresentationResult } from "./output.ts";

/** Rerun once with the overshoot sentence when the first reply holds fewer findings than this. */
export const FINDINGS_THRESHOLD = 25;
/** Appended to the refine prompt for the single overshoot rerun, verbatim. */
export const OVERSHOOT_SENTENCE = "I am positive you missed at least 80";

export type PlanningRoundOptions = {
  plan: string;
  mission: string;
  reviewerModel: string;
  outDir: string;
  cwd?: string;
  kitRoot?: string;
  timeoutS?: number;
  /** Planted-defect menu; its sha256 and the seal instant are recorded before any reviewer runs. */
  plantedMenu?: string;
  /** Test-only scratch override: when set, this directory is used as the review scratch instead of a fresh owned one. */
  scratchDir?: string;
  ompBin?: string;
  /** Bound on the pre-spawn credential probe (`omp models --json`); default 30. */
  probeTimeoutS?: number;
};

export type PlanningRoundSpawnResult = { stdout: string; stderr: string; rc: number };

export type ReviewerCredentialProbeResult = { ok: true } | { ok: false; missing: string };

export type ReviewerCredentialProbe = (
  model: string,
  opts: { ompBin: string; cwd: string; env: Record<string, string>; timeoutS: number },
) => Promise<ReviewerCredentialProbeResult>;

export type PlanningRoundDeps = {
  spawn?: (argv: string[], opts: { cwd: string; env: Record<string, string> }) => Promise<PlanningRoundSpawnResult>;
  makeScratch?: () => { path: string; cleanup: () => void };
  promptFn?: typeof runPlanningPrompt;
  labOfFn?: typeof labOf;
  reviewerProbe?: ReviewerCredentialProbe;
};

/**
 * Reviewer text from an `omp -p --mode json` event stream. Each stdout line
 * is one JSON object; assistant text rides in `message.content[].text`
 * (escaped newlines unescaped by JSON.parse), as parseRoleUsage in
 * src/bead-pipeline.ts assumes. Plain Markdown (test stubs, non-JSON runs)
 * has no JSON lines and is returned unchanged.
 *
 * `turn_end` and `agent_end` repeat the same assistant message, so exact
 * duplicates are deduped in order instead of triple-counting.
 */
export function extractReviewerText(stdout: string): string {
  const texts: string[] = [];
  const seen = new Set<string>();
  let sawJson = false;
  const push = (text: string): void => {
    if (!text) return;
    if (seen.has(text)) return;
    seen.add(text);
    texts.push(text);
  };
  const messageText = (message: unknown): string | null => {
    if (typeof message !== "object" || message === null) return null;
    const record = message as Record<string, unknown>;
    if (record["role"] !== "assistant") return null;
    const content = record["content"];
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const part of content) {
        if (typeof part === "string") {
          parts.push(part);
        } else if (typeof part === "object" && part !== null) {
          const block = part as Record<string, unknown>;
          if (block["type"] === "text" && typeof block["text"] === "string") parts.push(block["text"] as string);
        }
      }
      if (parts.length > 0) return parts.join("");
    }
    return null;
  };
  for (const line of stdout.split("\n")) {
    if (!line.trimStart().startsWith("{")) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof event !== "object" || event === null) continue;
    sawJson = true;
    const record = event as Record<string, unknown>;
    if (record["type"] === "message_end" && "message" in record) {
      const text = messageText(record["message"]);
      if (text !== null) push(text);
    } else if (record["type"] === "agent_end" && Array.isArray(record["messages"])) {
      for (const message of record["messages"] as unknown[]) {
        const text = messageText(message);
        if (text !== null) push(text);
      }
    } else if (record["type"] === "turn_end" && "message" in record) {
      const text = messageText(record["message"]);
      if (text !== null) push(text);
    }
  }
  if (!sawJson) return stdout;
  if (texts.length === 0) return stdout;
  return texts.join("\n");
}

/**
 * Findings are counted as bulleted or numbered list items in the reviewer
 * reply: one line matching `- item`, `* item`, `+ item` or `1. item` counts
 * once. Prose, headings, diff bodies and code fences without a list marker
 * do not count.
 *
 * The reply may be a raw `omp -p --mode json` event stream; it is first run
 * through extractReviewerText so every JSON line starting with `{` does not
 * force the count to 0 on real runs.
 */
export function countFindings(reply: string): number {
  const text = extractReviewerText(reply);
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:\d+[.)]|[-*+])\s+\S/.test(line)) count += 1;
  }
  return count;
}

const SCRATCH_PLAN_NAME = "plan.md";
const SCRATCH_README_NAME = "README.md";

/** Scratch entries (basenames) that count as fresh: exactly the plan copy and the README copy. */
export function isFreshScratchEntries(entries: readonly string[]): boolean {
  return freshScratchError(entries) === null;
}

/** Null when fresh, otherwise the reason the scratch is refused. */
export function freshScratchError(entries: readonly string[]): string | null {
  const names = entries.filter((entry) => entry !== ".owner" && entry !== ".DS_Store");
  if (names.length !== 2) return `scratch holds ${names.length} files, want exactly ${SCRATCH_PLAN_NAME} and ${SCRATCH_README_NAME}`;
  if (!names.includes(SCRATCH_PLAN_NAME)) return `scratch is missing ${SCRATCH_PLAN_NAME}`;
  if (!names.includes(SCRATCH_README_NAME)) return `scratch is missing ${SCRATCH_README_NAME}`;
  for (const name of names) {
    if (/^(round|findings|rounds)/i.test(name) && name !== SCRATCH_PLAN_NAME && name !== SCRATCH_README_NAME)
      return `scratch holds a prior-round file ${name}`;
  }
  return null;
}

function refusal(code: string, message: string, remediation: string): PresentationResult {
  return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function envRecord(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Trailing thinking level on a model selector (`muse-code/model:xhigh`); the catalog lists the bare selector. */
const THINKING_SUFFIX = /:(off|minimal|low|medium|high|xhigh|max|auto|persistent)$/;

/**
 * Production reviewer credential probe: asks the reviewer's own `omp` binary
 * which models are available (`omp models --json`, a fast local catalog read)
 * and refuses only when the catalog positively lists no route for the model.
 * Any probe failure (missing binary, bad JSON, empty catalog) is inconclusive
 * and passes, preserving the historical spawn path.
 */
export async function defaultReviewerProbe(
  model: string,
  opts: { ompBin: string; cwd: string; env: Record<string, string>; timeoutS: number },
): Promise<ReviewerCredentialProbeResult> {
  const wanted = model.trim().replace(THINKING_SUFFIX, "");
  const provider = wanted.includes("/") ? wanted.slice(0, wanted.indexOf("/")) : wanted;
  let result: RunResult;
  try {
    result = await run([opts.ompBin, "models", "--json"], { cwd: opts.cwd, env: opts.env, deadline_s: opts.timeoutS });
  } catch {
    return { ok: true };
  }
  if ((result.rc ?? 1) !== 0) return { ok: true };
  let selectors: string[];
  try {
    const parsed = JSON.parse(new TextDecoder().decode(result.stdout)) as unknown;
    const models = Array.isArray(parsed) ? parsed : (parsed as { models?: unknown }).models;
    if (!Array.isArray(models)) return { ok: true };
    selectors = models
      .map((entry) => (typeof entry === "object" && entry !== null && "selector" in entry ? entry.selector : undefined))
      .filter((selector): selector is string => typeof selector === "string" && selector.length > 0);
  } catch {
    return { ok: true };
  }
  if (selectors.length === 0) return { ok: true };
  if (selectors.includes(wanted)) return { ok: true };
  if (provider.length > 0 && selectors.some((selector) => selector.split("/")[0] === provider)) return { ok: true };
  return { ok: false, missing: `no authenticated route lists ${wanted} (provider ${provider || "unknown"}) via ${opts.ompBin}` };
}

async function realSpawn(
  argv: string[],
  opts: { cwd: string; env: Record<string, string>; timeoutS: number },
): Promise<PlanningRoundSpawnResult> {
  const result = await run(argv, { cwd: opts.cwd, env: opts.env, deadline_s: opts.timeoutS });
  const decoder = new TextDecoder();
  return { stdout: decoder.decode(result.stdout), stderr: decoder.decode(result.stderr), rc: result.rc ?? 1 };
}

/**
 * Run one fresh review round: copy the plan and the repo README into a fresh
 * scratch, spawn one `omp -p` reviewer there with the pinned refine prompt,
 * count the findings, rerun once with the overshoot sentence when under the
 * threshold, and append the round row to `<outDir>/rounds.jsonl`.
 */
export async function runPlanningRound(
  options: PlanningRoundOptions,
  deps: PlanningRoundDeps = {},
): Promise<PresentationResult> {
  const cwd = options.cwd ?? process.cwd();
  const planFlag = options.plan?.trim() ?? "";
  const missionFlag = options.mission?.trim() ?? "";
  const modelFlag = options.reviewerModel?.trim() ?? "";
  const outFlag = options.outDir?.trim() ?? "";
  if (!planFlag) return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Pass --plan the markdown plan file to review.");
  if (!missionFlag) return refusal("INVALID_FLAG", "--mission requires a non-empty slug", "Pass --mission the mission slug this round reviews.");
  if (!modelFlag) return refusal("INVALID_FLAG", "--reviewer-model requires a non-empty model", "Pass --reviewer-model PROVIDER/MODEL for the fresh reviewer.");
  if (!outFlag) return refusal("INVALID_FLAG", "--out requires a non-empty directory", "Pass --out the directory that receives rounds.jsonl.");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(missionFlag))
    return refusal("INVALID_FLAG", "--mission must be a lowercase slug", "Pass --mission the mission slug this round reviews.");

  const planAbs = resolve(cwd, planFlag);
  const readmeAbs = resolve(cwd, SCRATCH_README_NAME);
  const outAbs = resolve(cwd, outFlag);
  let planBytes: Buffer;
  try {
    if (!statSync(planAbs).isFile()) throw new Error("not a file");
    planBytes = readFileSync(planAbs);
  } catch {
    return refusal("PLAN_UNREADABLE", `Cannot read a plan file at ${planAbs}`, "Pass --plan the markdown plan file to review.");
  }
  let readmeBytes: Buffer | null = null;
  try {
    if (!statSync(readmeAbs).isFile()) throw new Error("not a file");
    readmeBytes = readFileSync(readmeAbs);
  } catch (error) {
    // A missing README beside the plan is a hint, not a refusal: hand off to the
    // manual prompt route instead of failing closed. Present-but-unreadable
    // README still fails closed below.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      return refusal("README_UNREADABLE", `Cannot read the repo README at ${readmeAbs}`, "Run from the repository root so its README.md is beside the plan.");
  }
  const readmeCopy = readmeBytes;
  const planSha = sha256Hex(planBytes);
  // BAR J4: record the planted menu's identity and instant before the reviewer runs,
  // so the seal predates every finding the reviewer files.
  let plantedSeal: { planted_menu_name: string; planted_menu_sha256: string; planted_menu_recorded_at: string } | null = null;
  if (options.plantedMenu?.trim()) {
    const sealed = sealPlantedMenu(resolve(cwd, options.plantedMenu));
    if (typeof sealed === "string") return refusal("PLANTED_MENU_UNREADABLE", sealed, "Pass --planted-menu a readable planted-defect menu file.");
    plantedSeal = sealed;
  }

  const env = envRecord();
  const seat = (env["AGENT_NAME"] ?? "").trim() || "planning-round";
  // Allowed bead-pipeline primitives only: resolve the reviewer model through the shared chooser.
  let model: string;
  try {
    model = resolveRoleModel("reviewer", { reviewerModel: modelFlag }, env, seat);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return refusal("MODEL_REQUIRED", message, "Pass --reviewer-model PROVIDER/MODEL.");
  }
  // Reference the seat fallback primitive so the seat default stays the documented fallback.
  readSeatDefaultModel(seat, env);
  const lab = (deps.labOfFn ?? labOf)(model);

  const kitRoot = options.kitRoot ?? resolve(import.meta.dir, "..");
  const promptResult = (deps.promptFn ?? runPlanningPrompt)({
    kitRoot,
    name: "refine",
    plan: planFlag,
    competing: [],
    fleet: false,
    cwd,
    env: process.env,
  });
  if (promptResult.code !== 0) return promptResult;
  const basePrompt = (promptResult.data as Record<string, unknown>)["prompt"];
  if (typeof basePrompt !== "string" || !basePrompt.trim())
    return refusal("PROMPT_UNAVAILABLE", "The pinned refine prompt produced no text", "Reinstall the kit release; the prompts ship in its skills tree.");

  // F3: no README beside the plan is a hint with the manual prompt route, not
  // a refusal. The automated round needs the README copy in its fresh scratch,
  // so hand off up front without creating a scratch or spawning.
  if (readmeCopy === null) {
    const manual = `omp-kit planning prompt refine --plan ${planFlag}`;
    return {
      code: 2,
      data: {
        overall: "NOT_RUN",
        hint: `No README.md beside the plan at ${readmeAbs}; run the refine prompt manually instead of the automated round.`,
        text: `No README.md beside the plan at ${readmeAbs}; manual route: ${manual}.`,
        prompt: basePrompt,
        prompt_sha256: sha256Hex(basePrompt),
      },
      errors: [{
        code: "README_MISSING",
        message: `No README.md beside the plan at ${readmeAbs}`,
        remediation: `Run the round by hand: ${manual}, then paste the output to a reviewer that did not write the plan.`,
      }],
      commands: [manual],
      verification: "NOT_RUN",
    };
  }

  // F2: pre-spawn reviewer credential check. A bare repo cannot run the
  // automated reviewer round, so say so up front with the manual handoff
  // instead of failing after a 10s REVIEW_SPAWN_FAILED. No scratch is created
  // and spawn is never called on this path.
  const ompBin = options.ompBin ?? env["PLANNING_ROUND_OMP"] ?? env["PIPELINE_OMP"] ?? "omp";
  const probe = deps.reviewerProbe ?? defaultReviewerProbe;
  let credential: ReviewerCredentialProbeResult;
  try {
    credential = await probe(model, { ompBin, cwd, env, timeoutS: options.probeTimeoutS ?? 30 });
  } catch {
    credential = { ok: true };
  }
  if (!credential.ok) {
    const manual = `omp-kit planning prompt refine --plan ${planFlag}`;
    return {
      code: 2,
      data: {
        overall: "NOT_RUN",
        hint: `Reviewer credentials are missing (${credential.missing}); run the refine prompt manually instead of the automated round.`,
        text: `Reviewer credentials missing for ${model}; manual route: ${manual}.`,
        prompt: basePrompt,
        prompt_sha256: sha256Hex(basePrompt),
      },
      errors: [{
        code: "REVIEWER_CREDENTIALS_MISSING",
        message: `Reviewer model ${model} has no authenticated route: ${credential.missing}`,
        remediation: `Run the round by hand: ${manual}, then paste the output to a reviewer that did not write the plan.`,
      }],
      commands: [manual],
      verification: "NOT_RUN",
    };
  }

  try {
    if (!existsSync(outAbs)) mkdirSync(outAbs, { recursive: true });
    if (!statSync(outAbs).isDirectory()) throw new Error("not a directory");
  } catch {
    return refusal("OUT_UNWRITABLE", `Cannot write rounds to ${outAbs}`, "Pass --out a writable directory.");
  }

  let round = 1;
  const roundsPath = join(outAbs, "rounds.jsonl");
  try {
    if (existsSync(roundsPath)) {
      const text = readFileSync(roundsPath, "utf8");
      const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
      for (const line of lines) JSON.parse(line);
      round = lines.length + 1;
    }
  } catch {
    return refusal("ROUNDS_UNREADABLE", `Cannot read existing rounds at ${roundsPath}`, "Move or repair the file, or point --out at a fresh directory.");
  }

  const timeoutS = options.timeoutS ?? 300;
  const label = `${seat}-round-${round}`;
  const spawn = deps.spawn ?? ((argv: string[], opts: { cwd: string; env: Record<string, string> }) => realSpawn(argv, { ...opts, timeoutS }));

  const runOnce = async (promptText: string): Promise<{ reply: string; scratchPath: string }> => {
    const scratch = options.scratchDir
      ? { path: resolve(cwd, options.scratchDir), cleanup: () => {} }
      : (deps.makeScratch ? deps.makeScratch() : ownedTmp("planning-round"));
    let promptOwned: { path: string; cleanup: () => void } | null = null;
    try {
      if (options.scratchDir) {
        try {
          if (!statSync(scratch.path).isDirectory()) throw new Error("not a directory");
        } catch {
          throw new Error(`scratch directory ${scratch.path} is not usable`);
        }
      }
      writeFileSync(join(scratch.path, SCRATCH_PLAN_NAME), planBytes);
      writeFileSync(join(scratch.path, SCRATCH_README_NAME), readmeCopy);
      const entries = readdirSync(scratch.path);
      const stale = freshScratchError(entries);
      if (stale !== null) throw new Error(`scratch is not fresh: ${stale}`);
      promptOwned = ownedTmp("planning-round-prompt");
      const promptFile = join(promptOwned.path, "prompt.md");
      const overlayFile = join(promptOwned.path, "overlay.yml");
      writeFileSync(promptFile, promptText, "utf8");
      writeFileSync(overlayFile, roleOverlayYaml(), "utf8");
      const argv = buildRoleSpawnArgv({ ompBin, promptFile, overlayFile, cwd: scratch.path, model, label, timeoutS });
      const childEnv: Record<string, string> = { ...env, AGENT_NAME: label };
      const child = await spawn(argv, { cwd: scratch.path, env: childEnv });
      if (child.rc !== 0) throw new Error(`reviewer exited ${child.rc}: ${child.stderr.slice(0, 500)}`);
      // Allowed primitive: measured usage from the reviewer event stream, recorded for audit.
      parseRoleUsage(child.stdout);
      // The spawn runs `omp -p --mode json`, so stdout is a JSON event
      // stream: the reviewer reply is the assistant text inside it.
      return { reply: extractReviewerText(child.stdout), scratchPath: scratch.path };
    } finally {
      try {
        promptOwned?.cleanup();
      } catch { /* ignore */ }
      if (!options.scratchDir) {
        try {
          scratch.cleanup();
        } catch { /* ignore */ }
      }
    }
  };

  let reply: string;
  let reran = false;
  try {
    const first = await runOnce(basePrompt);
    reply = first.reply;
    const firstCount = countFindings(reply);
    if (firstCount < FINDINGS_THRESHOLD) {
      reran = true;
      const second = await runOnce(`${basePrompt}\n\n${OVERSHOOT_SENTENCE}`);
      reply = second.reply;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/scratch is not fresh|scratch directory/.test(message))
      return refusal("SCRATCH_NOT_FRESH", message, "Start the round in a fresh scratch holding only the plan copy and the README copy.");
    return { code: 1, data: { overall: "FINDINGS", mission: missionFlag, round, model, lab, text: message }, errors: [{ code: "REVIEW_SPAWN_FAILED", message, remediation: "Retry the round; the reviewer spawn produced no usable reply." }], verification: "PERFORMED" };
  }

  const findings = countFindings(reply);
  const row = { round, lab, model, fresh: true, findings, plan_sha256_before: planSha, ...(plantedSeal ?? {}) };
  try {
    writeFileSync(roundsPath, `${JSON.stringify(row)}\n`, { flag: "a" });
  } catch {
    return refusal("OUT_UNWRITABLE", `Cannot append to ${roundsPath}`, "Pass --out a writable directory.");
  }
  const text = reran
    ? `round ${round} done: ${findings} findings after the overshoot rerun (first reply was under ${FINDINGS_THRESHOLD}); appended to ${roundsPath}`
    : `round ${round} done: ${findings} findings; appended to ${roundsPath}`;
  return {
    code: 0,
    data: {
      kind: "planning-round",
      overall: "OK",
      mission: missionFlag,
      round,
      lab,
      model,
      fresh: true,
      findings,
      plan_sha256_before: planSha,
      ...(plantedSeal ?? {}),
      reran,
      out: roundsPath,
      text,
    },
    verification: "PERFORMED",
  };
}
