import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as PlanningRoundModule from "../../src/planning-round.ts";

// Runtime-selected on purpose: scripts/plant-parent.sh points ROUND_MODULE at the
// parent commit's copy, so a static import would hide the regression. The type
// import above is erased and never loads the module; the value loads below.
const modPath = process.env.ROUND_MODULE ?? "../../src/planning-round.ts";
let mod: typeof PlanningRoundModule;
try {
  mod = (await import(modPath)) as typeof PlanningRoundModule;
} catch (error) {
  expect(false, `planning round module missing at ${modPath}: parent has no verb`).toBe(true);
  throw error;
}

expect(typeof (mod as Record<string, unknown>).countFindings, "parent has no planning round verb").toBe("function");
expect(typeof (mod as Record<string, unknown>).runPlanningRound, "parent has no planning round verb").toBe("function");

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });

function makeWork(name: string, planText: string): { dir: string; planSha: string } {
  const dir = join(scratchRoot, `planning-round-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "# Test repo\n\nReadme for the round.\n", "utf8");
  writeFileSync(join(dir, "PLAN.md"), planText, "utf8");
  return { dir, planSha: createHash("sha256").update(planText, "utf8").digest("hex") };
}

function cleanupDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

test("countFindings counts bullets and numbered items, not prose", () => {
  expect(mod.countFindings("- one\n- two\n- three\n")).toBe(3);
  expect(mod.countFindings("1. one\n2. two\n\nSome prose about the plan.\n## Heading\n")).toBe(2);
  expect(mod.countFindings("No list here.\nJust prose.\n")).toBe(0);
  expect(mod.countFindings("  * indented\n  + plus\n  10) numbered\n")).toBe(3);
  expect(mod.FINDINGS_THRESHOLD).toBe(25);
  expect(mod.OVERSHOOT_SENTENCE).toBe("I am positive you missed at least 80");
});

test("extractReviewerText pulls assistant text from the json event stream", () => {
  const extract = (mod as Record<string, unknown>)["extractReviewerText"];
  expect(typeof extract, "round extracts reviewer text from json").toBe("function");
  const fn = extract as (stdout: string) => string;
  // Plain Markdown without JSON lines passes through, so the existing stubs keep working.
  expect(fn("- one\n- two\n")).toBe("- one\n- two\n");
  const body = "- finding one\n- finding two\n- finding three\n";
  const message = { role: "assistant", content: [{ type: "text", text: body }] };
  const stream = [
    JSON.stringify({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "go" }] } }),
    JSON.stringify({ type: "message_end", message }),
    JSON.stringify({ type: "turn_end", message, toolResults: [] }),
    JSON.stringify({ type: "agent_end", messages: [message] }),
    "plain log line",
  ].join("\n") + "\n";
  // Escaped newlines inside message.content[].text unescape to real lines,
  // and the turn_end/agent_end repeats do not triple-count.
  expect(fn(stream).trimEnd()).toBe(body.trimEnd());
  expect(mod.countFindings(stream)).toBe(3);
  expect(mod.countFindings('{"type":"message_end"}\n{"x":1}\n')).toBe(0);
});

test("a json-stream reviewer returning 3 findings is re-run once with the overshoot prompt", async () => {
  const planText = "# Plan\n\nDo the thing json.\n";
  const { dir } = makeWork("json", planText);
  try {
    const body = "- finding one\n- finding two\n- finding three\n";
    const message = { role: "assistant", content: [{ type: "text", text: body }] };
    const stream = [
      JSON.stringify({ type: "message_end", message }),
      JSON.stringify({ type: "turn_end", message, toolResults: [] }),
      JSON.stringify({ type: "agent_end", messages: [message] }),
    ].join("\n") + "\n";
    let calls = 0;
    const prompts: string[] = [];
    const spawn = async (argv: string[]) => {
      calls += 1;
      const at = argv.find((entry: string) => entry.startsWith("@"));
      prompts.push(at ? readFileSync(at.slice(1), "utf8") : "");
      // The spawn runs `omp -p --mode json`: stdout is the event stream, not Markdown.
      expect(argv).toContain("--mode");
      expect(argv).toContain("json");
      return { stdout: stream, stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", cwd: dir, kitRoot: repoRoot },
      { spawn, reviewerProbe: async () => ({ ok: true }) },
    );
    expect(calls).toBe(2);
    expect(prompts[1]?.includes(mod.OVERSHOOT_SENTENCE)).toBe(true);
    expect(result.code).toBe(0);
    expect((result.data as Record<string, unknown>)["findings"]).toBe(3);
    expect((result.data as Record<string, unknown>)["reran"]).toBe(true);
  } finally {
    cleanupDir(dir);
  }
});

test("control: a stub reviewer returning 3 findings is re-run once with the overshoot prompt", async () => {
  const planText = "# Plan\n\nDo the thing.\n";
  const { dir, planSha } = makeWork("control", planText);
  try {
    const prompts: string[] = [];
    const scratchSeen: string[][] = [];
    let calls = 0;
    const spawn = async (argv: string[], opts: { cwd: string; env: Record<string, string> }) => {
      calls += 1;
      const at = argv.find((entry: string) => entry.startsWith("@"));
      const promptFile = at ? at.slice(1) : null;
      const promptText = promptFile ? readFileSync(promptFile, "utf8") : "";
      prompts.push(promptText);
      const entries = readdirSync(opts.cwd).filter((entry) => entry !== ".owner").sort();
      scratchSeen.push(entries);
      return { stdout: "- finding one\n- finding two\n- finding three\n", stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", cwd: dir, kitRoot: repoRoot },
      { spawn, reviewerProbe: async () => ({ ok: true }) },
    );
    expect(calls).toBe(2);
    expect(prompts.length).toBe(2);
    expect(prompts[0]?.includes(mod.OVERSHOOT_SENTENCE)).toBe(false);
    expect(prompts[1]?.includes(mod.OVERSHOOT_SENTENCE)).toBe(true);
    expect(result.code).toBe(0);
    const data = result.data as Record<string, unknown>;
    expect(data["fresh"]).toBe(true);
    expect(data["findings"]).toBe(3);
    expect(data["plan_sha256_before"]).toBe(planSha);
    expect(data["reran"]).toBe(true);
    // Scratch holds only the plan copy and the README copy on both attempts.
    expect(scratchSeen.length).toBe(2);
    for (const entries of scratchSeen) expect(entries).toEqual(["README.md", "plan.md"]);
    const roundsPath = join(dir, "out", "rounds.jsonl");
    expect(existsSync(roundsPath)).toBe(true);
    const lines = readFileSync(roundsPath, "utf8").split("\n").filter((line: string) => line.trim() !== "");
    expect(lines.length).toBe(1);
    const row = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(row["round"]).toBe(1);
    expect(row["lab"]).toBe("anthropic");
    expect(row["model"]).toBe("anthropic/claude-test");
    expect(row["fresh"]).toBe(true);
    expect(row["findings"]).toBe(3);
    expect(row["plan_sha256_before"]).toBe(planSha);
  } finally {
    cleanupDir(dir);
  }
});

test("no rerun when the first reply already holds 25 or more findings", async () => {
  const planText = "# Plan\n\nBig plan.\n";
  const { dir } = makeWork("norrerun", planText);
  try {
    let calls = 0;
    const many = Array.from({ length: 30 }, (_, index) => `- finding ${index + 1}`).join("\n") + "\n";
    const spawn = async () => {
      calls += 1;
      return { stdout: many, stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", cwd: dir, kitRoot: repoRoot },
      { spawn, reviewerProbe: async () => ({ ok: true }) },
    );
    expect(calls).toBe(1);
    expect(result.code).toBe(0);
    expect((result.data as Record<string, unknown>)["findings"]).toBe(30);
    expect((result.data as Record<string, unknown>)["reran"]).toBe(false);
  } finally {
    cleanupDir(dir);
  }
});

test("planted: a scratch containing an earlier round file fails fresh", () => {
  expect(mod.isFreshScratchEntries(["plan.md", "README.md"])).toBe(true);
  expect(mod.isFreshScratchEntries(["plan.md", "README.md", "round_1.md"])).toBe(false);
  expect(mod.isFreshScratchEntries(["plan.md", "README.md", "rounds.jsonl"])).toBe(false);
  expect(mod.isFreshScratchEntries(["plan.md"])).toBe(false);
  expect(mod.freshScratchError(["plan.md", "README.md"])).toBeNull();
  expect(mod.freshScratchError(["plan.md", "README.md", "round_2.md"])).not.toBeNull();
});

test("planted: a dirty scratchDir is refused without spawning", async () => {
  const planText = "# Plan\n\nDirty.\n";
  const { dir } = makeWork("dirty", planText);
  try {
    const dirty = join(dir, "scratch-dirty");
    mkdirSync(dirty, { recursive: true });
    writeFileSync(join(dirty, "plan.md"), "x", "utf8");
    writeFileSync(join(dirty, "README.md"), "y", "utf8");
    writeFileSync(join(dirty, "round_1.md"), "earlier round", "utf8");
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      return { stdout: "- a\n", stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", cwd: dir, kitRoot: repoRoot, scratchDir: "scratch-dirty" },
      { spawn, reviewerProbe: async () => ({ ok: true }) },
    );
    expect(calls).toBe(0);
    expect(result.code).toBe(2);
    expect(String((result.errors ?? [])[0]?.code ?? "")).toBe("SCRATCH_NOT_FRESH");
  } finally {
    cleanupDir(dir);
  }
});
