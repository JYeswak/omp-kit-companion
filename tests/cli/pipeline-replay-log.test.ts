/**
 * REPLAYLOG1 (ompkit-uj2sa): a replay-fail kept only the command and rc, so
 * every miss cost a hand rerun to tell flake, load and real failure apart.
 * The driver now keeps each replayed box's bounded output tail in a per-box
 * log file in the result dir and reruns a missed box once in the same
 * checkout, naming both rcs, the log path and the tail lines in the refusal.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so
 * the planted box points this same file at the parent commit's
 * src/bead-pipeline.ts, where a miss keeps no log and runs no rerun.
 */
import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "../pipeline/harness.ts";

const FIRST = "- [ ] [a] [build] first: the acceptance runs: `true` -> rc 0";
const CONTROL = "- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0";
const PLANTED = "- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1";
const MISS =
	"- [ ] [m] [build] replay misses with output: `sh -c 'echo MISS-TAIL-MARKER >&2; exit 3'` -> rc 0";
const FLAKE =
	"- [ ] [f] [build] flaky box passes on rerun: `sh -c 'if [ -f .replay-flake-flag ]; then exit 0; else touch .replay-flake-flag; exit 1; fi'` -> rc 0";

function flags(h: Harness, bead: string): Record<string, string> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function replayLogs(h: Harness, bead: string): string[] {
	return readdirSync(h.resultDir).filter((name) => name.startsWith(`${bead}.replay-`) && name.endsWith(".log")).sort();
}

test("green run", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rl1", { boxes: [FIRST, CONTROL, PLANTED] });
	const out = await h.run("run", flags(h, "kit-rl1"));
	expect(out.data["state"]).toBe("CLOSED");
	expect(replayLogs(h, "kit-rl1")).toEqual(["kit-rl1.replay-a.log", "kit-rl1.replay-b.log", "kit-rl1.replay-c.log"]);
	expect(readFileSync(join(h.resultDir, "kit-rl1.replay-a.log"), "utf8")).toContain("# box [a] rc 0");
	expect(readFileSync(join(h.resultDir, "kit-rl1.replay-b.log"), "utf8")).toContain("# box [b] rc 0");
	expect(readFileSync(join(h.resultDir, "kit-rl1.replay-c.log"), "utf8")).toContain("# box [c] rc 1");
	const ledger = ledgerOf(h, "kit-rl1");
	expect(ledger.boxes.filter((entry) => entry.disposition === "satisfied").length).toBe(3);
}, fixtureDeadlineS(180) * 1000);

test("consistent miss", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rl2", { boxes: [FIRST, MISS, CONTROL, PLANTED] });
	const out = await h.run("run", flags(h, "kit-rl2"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	const detail = String(out.data["detail"]);
	expect(detail).toContain("rc 3");
	expect(detail).toContain("rerun rc 3");
	expect(detail).toContain("kit-rl2.replay-m.log");
	expect(detail).toContain("MISS-TAIL-MARKER");
	const log = readFileSync(join(h.resultDir, "kit-rl2.replay-m.log"), "utf8");
	expect(log).toContain("MISS-TAIL-MARKER");
	expect(log).toContain("--- rerun ---");
	const ledger = ledgerOf(h, "kit-rl2");
	expect(ledger.events.join("\n")).toContain("kit-rl2.replay-m.log");
	expect(h.calls("br").join("\n")).toContain("kit-rl2.replay-m.log");
}, fixtureDeadlineS(180) * 1000);

test("flake", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rl3", { boxes: [FIRST, FLAKE, CONTROL, PLANTED] });
	const out = await h.run("run", flags(h, "kit-rl3"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	const detail = String(out.data["detail"]);
	expect(detail).toContain("flake");
	expect(detail).toContain("rc 1");
	expect(detail).toContain("rerun rc 0");
	expect(detail).toContain("kit-rl3.replay-f.log");
	expect(readFileSync(join(h.resultDir, "kit-rl3.replay-f.log"), "utf8")).toContain("--- rerun ---");
}, fixtureDeadlineS(180) * 1000);
