// PUSHSWEEP1 (ompkit-b279p): the gate sweep must not read a timed-out `lsof` as "held".
//
// Measured 2026-12-14: a 56 KB dead-owner extract with two files made `lsof +D` exceed its budget,
// and the timeout was answered as "a process holds it", so the sweep kept the extract and refused
// every push in the repo for every seat. `scripts/pre-push-gate.sh` held() now re-probes each
// regular file on a timeout and reports held only when a process really holds one.
//
// These cases run the real function text from the script against a stub lsof, so they fail if the
// timeout branch regresses to `held`.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "pre-push-gate.sh");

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

type Case = { dir: string; work: string; path: string };

/** A stub `lsof` on PATH: the `+D` probe misbehaves, the per-file probe answers honestly. */
function makeCase(mode: "timeout-no-holder" | "real-holder"): Case {
  const work = mkdtempSync(join(tmpdir(), "sweep-held-"));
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
  *" +D "*) ${mode === "real-holder" ? 'echo 4242; exit 0' : "sleep 30; exit 0"} ;;
  *" -- "*) ${mode === "real-holder" ? 'echo 4242; exit 0' : "exit 1"} ;;
  *) exit 1 ;;
esac
`;
  const lsof = join(bin, "lsof");
  writeFileSync(lsof, stub);
  chmodSync(lsof, 0o755);
  return { dir, work, path: bin };
}

/** Run `held <dir>` through the real helper text and return its status. */
function runHeld(c: Case): number {
  const script = `
set -u
boot=0
PATH=${JSON.stringify(c.path)}:$PATH
export PATH
${helperSource()}
held "$1"
exit $?
`;
  const r = spawnSync("sh", ["-c", script, "sh", c.dir], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${c.path}:${process.env.PATH ?? ""}`,
      // The script reads the budget from this variable; setting SWEEP_LSOF_TICKS alone is overwritten.
      OMP_KIT_GATE_SWEEP_LSOF_TICKS: "2",
    },
  });
  return r.status ?? -1;
}

describe("PUSHSWEEP1 gate sweep held()", () => {
  test("held-timeout: a timed-out +D probe with no real holder is NOT held", () => {
    const c = makeCase("timeout-no-holder");
    try {
      // Before the fix this returned 0 (held): the timeout was read as a holder and the push was refused.
      expect(runHeld(c)).toBe(1);
    } finally {
      rmSync(c.work, { recursive: true, force: true });
    }
  });

  test("held-live: a process that really holds a file is still held", () => {
    const c = makeCase("real-holder");
    try {
      expect(runHeld(c)).toBe(0);
    } finally {
      rmSync(c.work, { recursive: true, force: true });
    }
  });

  test("owner-pid: a pid the kernel cannot confirm is not treated as a running owner", () => {
    const script = `
set -u
boot=0
${helperSource()}
owner_running 1073745530 && exit 0
exit 3
`;
    const r = spawnSync("sh", ["-c", script], { encoding: "utf8" });
    // A virtual pid (2**30+3706) has no kernel table entry, so the extract is sweepable rather than live.
    expect(r.status).toBe(3);
  });
});
