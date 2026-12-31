#!/usr/bin/env bun
// EMPTYGREEN1: a run that judged nothing is recorded as `none`, never as a verdict it did not
// reach; a code change that selected no file is named out loud and can be refused; and the writer
// can be replaced with its parent version (LEDGER_MODULE) so the planted box proves these
// assertions actually catch the old behaviour.
import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = join(import.meta.dir, "..", "..");
// plant-parent.sh sets this to the parent revision's copy; the default is the landed writer.
const SCRIPT = process.env.LEDGER_MODULE ?? join(ROOT, "scripts", "fresh-gate-ledger.py");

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
  selection: { changed_code: number; gap: boolean };
  rig: { runners: string[] };
}

function runLedger(changed: string, selected: number, rows: StageRow[], declared: string[], enforce = false, selectionSkipped = false) {
  const scratch = ownedTmp("emptygreen");
  try {
    const dir = scratch.path;
    mkdirSync(join(dir, "work"), { recursive: true });
    const metrics = join(dir, "metrics.json");
    const declaredPath = join(dir, "declared.txt");
    const ledger = join(dir, "runs.jsonl");
    const phases = join(dir, "phases.jsonl");
    // The writer is copied to a fixed relative path so the argv stays literal (the staged-pysafe
    // checker refuses a dynamic Python argument) while plant-parent can still supply another revision.
    const writer = join(dir, "scripts", "fresh-gate-ledger.py");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    copyFileSync(SCRIPT, writer);
    writeFileSync(metrics, JSON.stringify(rows));
    writeFileSync(declaredPath, declared.join("\n"));
    writeFileSync(phases, "");
    // The argv is a literal relative path: the writer is the copy above, which is what lets
    // plant-parent supply another revision without a dynamic Python argument.
    const result = runSync(["python3", "-I", "scripts/fresh-gate-ledger.py"], {
      cwd: dir,
      deadline_s: fixtureDeadlineS(),
      env: {
        ...process.env,
        METRICS: metrics, DECLARED: declaredPath, LEDGER: ledger, GATE_PHASES: phases,
        WORKDIR: join(dir, "work"), RUN_COMMIT: "a".repeat(40), RUN_BASE: "b".repeat(40),
        RUN_CHANGED: changed, RUN_FILES: String(selected), RUN_TESTS: "0", RUN_RC: "0",
        JUDGE: writer, JUDGE_ID: "", START_MS: "1", LOAD_START: "[0,0,0]", WORKER_COUNT: "1",
        FULL_SUITE_TREE_FILE: "",
        ...(enforce ? { OMP_KIT_LEDGER_ENFORCE_SELECTION: "1" } : {}),
        ...(selectionSkipped ? { SELECTION_SKIPPED: "1" } : {}),
      },
    });
    // A refused run writes no row at all, so the file itself may be absent.
    const rowsWritten = existsSync(ledger)
      ? readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean)
      : [];
    const raw = rowsWritten[0];
    let entry: LedgerRow | undefined;
    if (raw !== undefined) {
      try {
        entry = JSON.parse(raw) as LedgerRow;
      } catch (error) {
        throw new Error(`the writer's row is not JSON: ${raw.slice(0, 200)} (${String(error)})`);
      }
    }
    return { result, entry, rowCount: rowsWritten.length };
  } finally {
    scratch.cleanup();
  }
}

const stage = (complete: boolean): StageRow => ({
  runner: "bun", started_ms: 1, finished_ms: 2, wait_ms: 0, setup_ms: 0, run_ms: 1,
  cpu_user_ms: 0, cpu_system_ms: 0, complete,
});

describe("EMPTYGREEN1", () => {
  test("code-touching with no selection", () => {
    const { result, entry } = runLedger("src/a.ts\nREADME.md", 0, [], []);
    expect(entry?.evidence_level).toBe("none");
    expect(entry?.selection.gap).toBe(true);
    expect(entry?.selection.changed_code).toBe(1);
    expect(text(result.stderr)).toContain("SELECTION GAP");
    expect(result.rc).toBe(0);
  });

  test("code-touching with no selection is refused when enforcement is on, and records no row", () => {
    const { result, entry, rowCount } = runLedger("src/a.ts", 0, [], [], true);
    expect(result.rc).toBe(3);
    expect(text(result.stderr)).toContain("REFUSED: a code change selected no file");
    expect(rowCount).toBe(0);
    expect(entry).toBeUndefined();
  });

  test("docs-only keeps none", () => {
    const { result, entry } = runLedger("README.md\nchangelog.d/x.md", 0, [], []);
    expect(entry?.evidence_level).toBe("none");
    expect(entry?.selection.gap).toBe(false);
    expect(text(result.stderr)).not.toContain("SELECTION GAP");
  });

  test("fast-only skipped selection is none without a selection gap", () => {
    const { result, entry } = runLedger("src/a.ts", 0, [], [], false, true);
    expect(entry?.evidence_level).toBe("none");
    expect(entry?.selection.gap).toBe(false);
    expect(text(result.stderr)).not.toContain("SELECTION GAP");
  });

  test("a complete declared run is behavioural, not shape", () => {
    const { entry } = runLedger("src/a.ts", 1, [stage(true)], ["src/a.test.ts"]);
    expect(entry?.evidence_level).toBe("behavioural");
    expect(entry?.selection.gap).toBe(false);
    expect(entry?.rig.runners).toEqual(["bun"]);
  });

  test("an incomplete declared run is shape, never behavioural", () => {
    const { entry } = runLedger("src/a.ts", 1, [stage(false)], ["src/a.test.ts"]);
    expect(entry?.evidence_level).toBe("shape");
  });
});
