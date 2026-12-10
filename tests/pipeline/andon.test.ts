/**
 * ANDONPORT1: the conveyor's stop-the-line tool lives in the repo.
 *
 * Control: stop then status reports the lane stopped with its cause,
 * and release without --countermeasure is refused.
 * Planted: at the parent there is no scripts/andon.py, so the same case fails.
 */
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const ROOT = join(import.meta.dir, "..", "..");
// plant-parent.sh sets ANDON_PATH to the parent revision's copy; default is landed script.
const SCRIPT = process.env.ANDON_PATH ?? join(ROOT, "scripts", "andon.py");

function runAndon(fixture: string, env: Record<string, string>, args: string[]) {
  // literal relative argv: the staged-pysafe checker refuses a dynamic Python argument
  return runSync(["python3", "-B", "scripts/andon.py", ...args], {
    cwd: fixture,
    deadline_s: fixtureDeadlineS(10),
    env,
  });
}

test("stop release status", () => {
  const scratch = ownedTmp("andon-fixture");
  try {
    const fixture = join(scratch.path, "work");
    mkdirSync(join(fixture, "scripts"), { recursive: true });
    // Copy the script under test to a fixed relative path so the argv stays literal.
    copyFileSync(SCRIPT, join(fixture, "scripts", "andon.py"));
    const andonState = join(scratch.path, "andon-state");
    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      PYTHONPATH: join(ROOT, "scripts"),
      ANDON_DIR: andonState,
      ANDON_SELFTEST: "1",
    };

    // 1. stop a lane
    const r1 = runAndon(fixture, env, ["stop", "COLD", "--bead", "ompkit-abcde", "--state", "BLOCKED:test-cause"]);
    expect(r1.rc).toBe(0);

    // 2. status --json reports the lane stopped with its cause
    const r2 = runAndon(fixture, env, ["status", "--json"]);
    expect(r2.rc).toBe(0);
    const text2 = new TextDecoder().decode(r2.stdout);
    const first = text2.indexOf("{");
    expect(first).toBeGreaterThanOrEqual(0);
    const j = JSON.parse(text2.slice(first)) as {
      stopped: Array<{ lane: string; why: string }>;
      stops_today: number;
    };
    const cold = j.stopped.find((s) => s.lane === "COLD");
    expect(cold).toBeDefined();
    expect(cold!.why).toContain("ompkit-abcde");
    expect(cold!.why).toContain("BLOCKED:test-cause");
    expect(j.stops_today).toBeGreaterThanOrEqual(1);

    // 3. release without --countermeasure is refused
    const r3 = runAndon(fixture, env, ["release", "COLD", "--cause", "test cause", "--containment", "test containment"]);
    expect(r3.rc).not.toBe(0);
    const combined = new TextDecoder().decode(r3.stdout) + new TextDecoder().decode(r3.stderr);
    expect(combined.toLowerCase()).toContain("countermeasure");
    // still stopped after refused release
    const r4 = runAndon(fixture, env, ["status", "--json"]);
    expect(r4.rc).toBe(0);
    const t4 = new TextDecoder().decode(r4.stdout);
    const fj4 = JSON.parse(t4.slice(t4.indexOf("{"))) as { stopped: Array<{ lane: string }> };
    expect(fj4.stopped.some((s) => s.lane === "COLD")).toBe(true);
  } finally {
    scratch.cleanup();
  }
});
