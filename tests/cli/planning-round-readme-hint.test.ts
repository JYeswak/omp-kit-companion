import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as mod from "../../src/planning-round.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });

function makeDir(name: string): string {
  const dir = join(scratchRoot, `planning-round-readme-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "PLAN.md"), "# Plan\n\nReview the thing.\n", "utf8");
  return dir;
}

test("planning round README: missing README is a hint with the manual prompt route and never spawns", async () => {
  const dir = makeDir("missing");
  try {
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      return { stdout: "- finding one\n", stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", cwd: dir, kitRoot: repoRoot },
      { spawn, reviewerProbe: async () => ({ ok: true }) },
    );
    expect(calls).toBe(0);
    expect(result.code).toBe(2);
    expect(String((result.errors ?? [])[0]?.code ?? "")).toBe("README_MISSING");
    expect(String((result.errors ?? [])[0]?.code ?? "")).not.toBe("README_UNREADABLE");
    const manual = "omp-kit planning prompt refine --plan PLAN.md";
    expect((result.commands ?? []).includes(manual)).toBe(true);
    const data = result.data as Record<string, unknown>;
    expect(String(data["hint"] ?? "").includes("README")).toBe(true);
    expect(String(data["hint"] ?? "").includes("manually")).toBe(true);
    expect(typeof data["prompt"] === "string" && (data["prompt"] as string).includes("Review the thing.")).toBe(true);
    expect(existsSync(join(dir, "out"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, fixtureDeadlineS(30) * 1000);

test("planning round README: present-but-unreadable README still fails closed", async () => {
  const dir = makeDir("unreadable");
  try {
    // A directory named README.md exists beside the plan but is not a readable file.
    mkdirSync(join(dir, "README.md"));
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      return { stdout: "- finding one\n", stderr: "", rc: 0 };
    };
    const result = await mod.runPlanningRound(
      { plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", cwd: dir, kitRoot: repoRoot },
      { spawn, reviewerProbe: async () => ({ ok: true }) },
    );
    expect(calls).toBe(0);
    expect(result.code).toBe(2);
    expect(String((result.errors ?? [])[0]?.code ?? "")).toBe("README_UNREADABLE");
    expect(existsSync(join(dir, "out"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, fixtureDeadlineS(30) * 1000);
