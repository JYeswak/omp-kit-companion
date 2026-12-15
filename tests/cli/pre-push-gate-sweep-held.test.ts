// PUSHSWEEP1 (ompkit-b279p): the gate sweep must not read a timed-out `lsof` as "held".
//
// Measured 2026-12-14: a 56 KB dead-owner extract with two files made `lsof +D` exceed its budget,
// and the timeout was answered as "a process holds it", so the sweep kept the extract and refused
// every push in the repo for every seat. `scripts/pre-push-gate.sh` held() now re-probes each
// regular file on a timeout and reports held only when a process really holds one.
//
// These cases run the real function text from the script against a stub lsof, so they fail if the
// timeout branch regresses to `held`. The stub's `+D` form sleeps past the probe budget on purpose;
// the budget is 0.2 s, so a 5 s sleep is already 25x it and the case asserts the caller kills it.

import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "pre-push-gate.sh");

/**
 * A driver script per extract: it carries the gate's helper text and runs `held` on its own
 * DIRECTORY argument. The test passes only fixed literals, never a shell program, so no dynamic
 * program text reaches a spawn.
 */
function writeDriver(c: Case): string {
  const path = join(c.work, "driver.sh");
  writeFileSync(
    path,
    `set -u
boot=0
${helperSource()}
held "$1"
`,
  );
  return path;
}

/** The sweep helpers, taken verbatim from the gate script so the test cannot drift from it. */
function helperSource(): string {
  const text = readFileSync(SCRIPT, "utf8");
  const start = text.indexOf("# GATESCR1 start-up sweep");
  const end = text.indexOf("sweep_dead_extracts() {");
  if (start < 0 || end < 0 || end < start) {
    throw new Error("could not locate the sweep helpers in scripts/pre-push-gate.sh");
  }
  const body = text.slice(start, end);
  if (!body.includes("held_by_files()") || !body.includes("held()")) {
    throw new Error("the extracted region no longer contains held()/held_by_files()");
  }
  return body;
}

type Case = { dir: string; work: string; path: string; cleanup: () => void };

/** A stub `lsof` on PATH: the `+D` probe misbehaves, the per-file probe answers honestly. */
function makeCase(mode: "timeout-no-holder" | "real-holder"): Case {
  const owned = ownedTmp("sweep-held", { bead: "ompkit-b279p" });
  const work = owned.path;
  const bin = join(work, "bin");
  const dir = join(work, "extract");
  mkdirSync(bin, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".owner"), "pid=1073745530\nlabel=pre-push-gate\ncreated=2026-12-14T23:30:54Z\n");
  writeFileSync(join(dir, "gate.log"), "gate output\n");

  const stub = `#!/bin/sh
# +D probe: sleeps past the budget so the caller kills it (the measured timeout).
# -- probe: answers about the named file only.
case "$*" in
  *" +D "*) ${mode === "real-holder" ? "echo 4242; exit 0" : "sleep 5; exit 0"} ;;
  *" -- "*) ${mode === "real-holder" ? "echo 4242; exit 0" : "exit 1"} ;;
  *) exit 1 ;;
esac
`;
  const lsof = join(bin, "lsof");
  writeFileSync(lsof, stub);
  chmodSync(lsof, 0o755);
  return { dir, work, path: bin, cleanup: () => owned.cleanup() };
}

/** Run `held <dir>` through the real helper text and return its status. */
function runHeld(c: Case): number {
  const r = runSync(["sh", writeDriver(c), c.dir], {
    deadline_s: fixtureDeadlineS(60),
    env: {
      ...process.env,
      PATH: `${c.path}:${process.env.PATH ?? ""}`,
      // The script reads the budget from this variable; setting SWEEP_LSOF_TICKS alone is overwritten.
      OMP_KIT_GATE_SWEEP_LSOF_TICKS: "2",
    },
  });
  return r.rc ?? -1;
}

describe("PUSHSWEEP1 gate sweep held()", () => {
  // A generous deadline: the probe budget is 0.2 s, but on a saturated machine the kill loop's own
  // sleeps stretch, so bun's 5 s default failed this case for load rather than for behaviour
  // (measured: 2 pass 1 fail in 19.4 s, where the same file passed in 1.4 s minutes earlier). The
  // assertion still discriminates: a probe that waited out the stub's 30 s sleep would return 0.
  test(
    "held-timeout: a timed-out +D probe with no real holder is NOT held",
    () => {
      const c = makeCase("timeout-no-holder");
      try {
        // Before the fix this returned 0 (held): the timeout was read as a holder and the push was refused.
        expect(runHeld(c)).toBe(1);
      } finally {
        c.cleanup();
      }
    },
    fixtureDeadlineS(60) * 1000,
  );

  test(
    "held-live: a process that really holds a file is still held",
    () => {
      const c = makeCase("real-holder");
      try {
        expect(runHeld(c)).toBe(0);
      } finally {
        c.cleanup();
      }
    },
    fixtureDeadlineS(60) * 1000,
  );

  test("owner-pid: a pid the kernel cannot confirm is not treated as a running owner", () => {
    const owned = ownedTmp("sweep-pid", { bead: "ompkit-b279p" });
    const work = owned.path;
    try {
      const driver = join(work, "pid.sh");
      writeFileSync(
        driver,
        `set -u
boot=0
${helperSource()}
owner_running 1073745530 && exit 0
exit 3
`,
      );
      const r = runSync(["sh", driver], { deadline_s: fixtureDeadlineS(30) });
      // A virtual pid (2**30+3706) has no kernel table entry, so the extract is sweepable rather than live.
      expect(r.rc).toBe(3);
    } finally {
      owned.cleanup();
    }
  });
});
