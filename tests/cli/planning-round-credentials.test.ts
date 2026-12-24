import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as PlanningRoundModule from "../../src/planning-round.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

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

expect(typeof (mod as Record<string, unknown>).runPlanningRound, "parent has no planning round verb").toBe("function");

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });

function makeWork(name: string, planText: string): string {
  const dir = join(scratchRoot, `planning-round-creds-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "# Test repo\n\nReadme for the round.\n", "utf8");
  writeFileSync(join(dir, "PLAN.md"), planText, "utf8");
  return dir;
}

test("planning round credentials: missing credentials refuse upfront with the manual prompt and never spawn", async () => {
  const dir = makeWork("missing", "# Plan\n\nDo the thing without credentials.\n");
  try {
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      return { stdout: "- finding one\n", stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "gone-lab/no-such-model", outDir: "out", cwd: dir, kitRoot: repoRoot },
      {
        spawn,
        reviewerProbe: async () => ({ ok: false, missing: "no authenticated route lists gone-lab/no-such-model (provider gone-lab) via omp" }),
      },
    );
    expect(calls).toBe(0);
    expect(result.code).toBe(2);
    expect(String((result.errors ?? [])[0]?.code ?? "")).toBe("REVIEWER_CREDENTIALS_MISSING");
    const message = String((result.errors ?? [])[0]?.message ?? "");
    expect(message.includes("gone-lab/no-such-model")).toBe(true);
    expect(message.includes("gone-lab")).toBe(true);
    const remediation = String((result.errors ?? [])[0]?.remediation ?? "");
    expect(remediation.includes("omp-kit planning prompt refine --plan PLAN.md")).toBe(true);
    expect((result.commands ?? []).includes("omp-kit planning prompt refine --plan PLAN.md")).toBe(true);
    const data = result.data;
    expect(typeof data === "object" && data !== null && "prompt" in data && typeof data.prompt === "string" && data.prompt.includes("Do the thing without credentials.")).toBe(true);
    expect(existsSync(join(dir, "out"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, fixtureDeadlineS(30) * 1000);

test("planning round credentials: credentials present keep the normal round path with a fake spawn", async () => {
  const dir = makeWork("present", "# Plan\n\nDo the thing with credentials.\n");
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
    const rounds = readFileSync(join(dir, "out", "rounds.jsonl"), "utf8").split("\n").filter((line: string) => line.trim() !== "");
    expect(rounds.length).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, fixtureDeadlineS(30) * 1000);
