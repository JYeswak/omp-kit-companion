#!/usr/bin/env bun
// EMPTYGREEN1: a run that judged nothing is recorded as `none`, never as a verdict it did not
// reach, and a code change that selected no file is named out loud. Measured 2026-12-09: 112
// code-touching ledger rows carried selected_files == 0 with rc == 0, indistinguishable from a pass.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "scripts", "fresh-gate-ledger.py");

/** kitlib returns captured streams as bytes; the assertions are about text. */
const text = (value: unknown): string =>
  typeof value === "string" ? value : Buffer.from(value as Uint8Array).toString("utf8");

interface StageRow {
  runner: string; started_ms: number; finished_ms: number; wait_ms: number;
  setup_ms: number; run_ms: number; cpu_user_ms: number; cpu_system_ms: number; complete: boolean;
}
/** The writer's own row, read once at this boundary; the fields below are the ones asserted. */
interface LedgerRow {
  rc: number;
  evidence_level: string;
  selection: { changed_code: string[]; gap: boolean };
  rig: { runners: string[] };
}

function runLedger(changed: string, selected: number, rows: StageRow[], declared: string[]) {
  const scratch = ownedTmp("emptygreen");
  try {
    const dir = scratch.path;
    mkdirSync(join(dir, "work"), { recursive: true });
    const metrics = join(dir, "metrics.json");
    const declaredPath = join(dir, "declared.txt");
    const ledger = join(dir, "runs.jsonl");
    const phases = join(dir, "phases.jsonl");
    writeFileSync(metrics, JSON.stringify(rows));
    writeFileSync(declaredPath, declared.join("\n"));
    writeFileSync(phases, "");
    const result = runSync(["python3", "-I", "scripts/fresh-gate-ledger.py"], {
      cwd: ROOT,
      deadline_s: fixtureDeadlineS(),
      env: {
        ...process.env,
        METRICS: metrics, DECLARED: declaredPath, LEDGER: ledger, GATE_PHASES: phases,
        WORKDIR: join(dir, "work"), RUN_COMMIT: "a".repeat(40), RUN_BASE: "b".repeat(40),
        RUN_CHANGED: changed, RUN_FILES: String(selected), RUN_TESTS: "0", RUN_RC: "0",
        JUDGE: SCRIPT, JUDGE_ID: "", START_MS: "1", LOAD_START: "[0,0,0]", WORKER_COUNT: "1",
        FULL_SUITE_TREE_FILE: "",
      },
    });
    const lines = readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean);
    const raw = lines[0];
    if (raw === undefined) {
      throw new Error(`the writer recorded no row: stdout=${text(result.stdout)} stderr=${text(result.stderr)}`);
    }
    let entry: LedgerRow;
    try {
      entry = JSON.parse(raw) as LedgerRow;
    } catch (error) {
      throw new Error(`the writer's row is not JSON: ${raw.slice(0, 200)} (${String(error)})`);
    }
    return { result, entry };
  } finally {
    scratch.cleanup();
  }
}

const stage = (complete: boolean): StageRow => ({
  runner: "bun", started_ms: 1, finished_ms: 2, wait_ms: 0, setup_ms: 0, run_ms: 1,
  cpu_user_ms: 0, cpu_system_ms: 0, complete,
});

describe("EMPTYGREEN1", () => {
  test("a code change that selected no file is recorded as none and named", () => {
    const { result, entry } = runLedger("src/a.ts\nREADME.md", 0, [], []);
    expect(entry.evidence_level).toBe("none");
    expect(entry.selection.gap).toBe(true);
    expect(entry.selection.changed_code).toEqual(["src/a.ts"]);
    expect(text(result.stderr)).toContain("SELECTION GAP");
    expect(entry.rc).toBe(0);
  });

  test("a docs-only change keeps selecting nothing without a gap", () => {
    const { result, entry } = runLedger("README.md\nchangelog.d/x.md", 0, [], []);
    expect(entry.evidence_level).toBe("none");
    expect(entry.selection.gap).toBe(false);
    expect(text(result.stderr)).not.toContain("SELECTION GAP");
  });

  test("a complete declared run is behavioural, not shape", () => {
    const { entry } = runLedger("src/a.ts", 1, [stage(true)], ["src/a.test.ts"]);
    expect(entry.evidence_level).toBe("behavioural");
    expect(entry.selection.gap).toBe(false);
    expect(entry.rig.runners).toEqual(["bun"]);
  });

  test("an incomplete declared run is shape, never behavioural", () => {
    const { entry } = runLedger("src/a.ts", 1, [stage(false)], ["src/a.test.ts"]);
    expect(entry.evidence_level).toBe("shape");
  });
});
