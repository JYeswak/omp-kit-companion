/**
 * REPLAYENV1 (ompkit-p5iks): a box the driver's replay misses at the candidate is replayed once at the parent. A box that misses
 * at both ends (tests ran at the parent and the stated outcome still fails) is an environment failure: the ledger is the
 * non-terminal `DEFERRED:replay-env`, the reviewed candidate is kept, both outputs are recorded, and `pipeline resume` re-runs
 * the replay. A box the parent passes stays BLOCKED:replay-fail, and a miss the parent cannot judge (no test ran) stays blocked.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where every replay miss ends BLOCKED:replay-fail.
 */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const CONTROL = "- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0";
const PLANTED = "- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8"));
}

/** A box that prints a bun-style summary and exits 1 until the marker file exists, at the candidate and at the parent alike. */
function envBox(marker: string): string {
	return `- [ ] [a] [build] first: a test that needs the environment: \`sh -c 'if test -e ${marker}; then printf " 5 pass\\n 0 fail\\n"; exit 0; fi; printf " 3 pass\\n 2 fail\\n"; exit 1'\` -> rc 0`;
}

/** Builder and reviewer spawns: the kept candidate needs neither again (the verifier runs after the land). */
const buildReviewCalls = (h: Harness): number => h.calls("omp").filter((line) => /--agent-name TestSeat-(builder|reviewer)-/.test(line)).length;

const landCalls = (h: Harness): number => h.calls("kit").filter((line) => /(^| )land /.test(line)).length;

test("a box that misses at the candidate and at the parent defers DEFERRED:replay-env, keeps the candidate, and resume re-runs the replay", async () => {
	const h = await makeHarness();
	const marker = join(h.dir, "env-ok");
	h.mkBead("kit-renv1", { boxes: [envBox(marker), CONTROL, PLANTED] });
	const out = await h.run("run", flags(h, "kit-renv1"));
	expect(out.data["state"]).toBe("DEFERRED:replay-env");
	expect(String(out.data["detail"])).toMatch(/\[a\].*candidate.*3 pass 2 fail.*parent.*3 pass 2 fail/s);
	const ledger = ledgerOf(h, "kit-renv1");
	expect(ledger.state).toBe("DEFERRED:replay-env");
	expect(ledger.shas.candidate).not.toBeNull();
	expect(ledger.checkouts.some((entry) => entry.role === "builder")).toBe(true);
	expect(ledger.replayEnv?.box).toBe("a");
	expect([ledger.replayEnv?.candidate.pass, ledger.replayEnv?.candidate.fail, ledger.replayEnv?.parent.pass, ledger.replayEnv?.parent.fail]).toEqual([3, 2, 3, 2]);
	expect(ledger.replayEnv?.parent.output).toContain("3 pass");
	expect(ledger.boxes.find((entry) => entry.box === "a")?.disposition).not.toBe("blocked");
	expect(landCalls(h)).toBe(0);
	const reviewerCalls = buildReviewCalls(h);
	// The environment changes: resume re-runs the replay from the kept candidate, with no new builder or reviewer spawn.
	writeFileSync(marker, "ok\n");
	const resumed = await h.run("resume", { "--bead": "kit-renv1", "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(resumed.data["state"]).toBe("CLOSED");
	expect(buildReviewCalls(h)).toBe(reviewerCalls);
	expect(reviewerCalls).toBeGreaterThan(0);
	const after = ledgerOf(h, "kit-renv1");
	expect(after.replayEnv).toBeUndefined();
	expect(after.boxes.find((entry) => entry.box === "a")?.disposition).toBe("satisfied");
}, fixtureDeadlineS(180) * 1000);

test("a box the parent passes stays BLOCKED:replay-fail: the failure is the change's", async () => {
	const h = await makeHarness();
	// The fake builder creates src/work.txt, which the parent does not have: the box misses at the candidate and passes at the parent.
	h.mkBead("kit-renv2", { boxes: [`- [ ] [a] [build] first: fails only with the change: \`sh -c 'if test -e src/work.txt; then printf " 1 pass\\n 1 fail\\n"; exit 1; fi; printf " 2 pass\\n 0 fail\\n"; exit 0'\` -> rc 0`, CONTROL, PLANTED] });
	const out = await h.run("run", flags(h, "kit-renv2"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	const ledger = ledgerOf(h, "kit-renv2");
	expect(ledger.replayEnv).toBeUndefined();
	expect(ledger.boxes.find((entry) => entry.box === "a")?.disposition).toBe("blocked");
	expect(landCalls(h)).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("a miss at both ends with no test run at the parent cannot be judged an environment failure and stays BLOCKED:replay-fail", async () => {
	const h = await makeHarness();
	h.mkBead("kit-renv3", { boxes: ["- [ ] [a] [build] first: a command that exits 1 everywhere: `sh -c 'exit 1'` -> rc 0", CONTROL, PLANTED] });
	const out = await h.run("run", flags(h, "kit-renv3"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	expect(ledgerOf(h, "kit-renv3").replayEnv).toBeUndefined();
}, fixtureDeadlineS(120) * 1000);

test("a planted box that passes when it must fail is never replayed at the parent: BLOCKED:replay-fail, as today", async () => {
	const h = await makeHarness();
	h.mkBead("kit-renv4", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0", CONTROL, "- [ ] [c] [build] planted: the command passes but must fail: `sh -c 'printf \" 4 pass\\n 0 fail\\n\"; exit 0'` -> rc 1"] });
	const out = await h.run("run", flags(h, "kit-renv4"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	expect(ledgerOf(h, "kit-renv4").replayEnv).toBeUndefined();
}, fixtureDeadlineS(120) * 1000);

test("the red-green control is never replayed at the parent: it is red there by construction, so its miss stays BLOCKED:replay-fail", async () => {
	const h = await makeHarness();
	h.mkBead("kit-renv5", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0", "- [ ] [b] [build] control: a control that fails with the change as well: `sh -c 'printf \" 1 pass\\n 1 fail\\n\"; exit 1'` -> rc 0", PLANTED] });
	const out = await h.run("run", flags(h, "kit-renv5"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	expect(ledgerOf(h, "kit-renv5").replayEnv).toBeUndefined();
}, fixtureDeadlineS(120) * 1000);
