/**
 * GATEORDER1: br validates `gate report --to closed` against the bead's CURRENT status, and the kit tracker's strict policy
 * gates only `in_review -> closed` (`in_progress -> closed` is not even an allowed transition). The pipeline must therefore
 * move the bead to in_review first and record the reviewer gate after. The harness's br stub enforces the policy fixture
 * (tests/fixtures/pipeline/br-policy.json), so a gate report from the wrong status is refused as the real tracker refuses it.
 * The module is runtime-selected (PIPELINE_MODULE, see tests/pipeline/harness.ts): a planted box points it at the parent
 * commit's bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run } from "../../src/kitlib/run.ts";
import { makeHarness } from "../pipeline/harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

interface GateRow {
	gate: string;
	passed: boolean;
	to_status: string;
	from_status: string;
	provider: string;
}

const FLAGS = (h: { repo: string; parent: string; resultDir: string }, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

const ledgerOf = (h: { resultDir: string }, bead: string): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
const statusOf = (h: { beadFile: (bead: string) => string }, bead: string): string => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string }[])[0]?.status ?? "";
/** The harness's policy-enforcing br stub, by path: a fixture binary, never the operator's tracker. */
const brStub = (h: { bin: string }): string => join(h.bin, "br");
const gatesOf = (h: { dir: string }, bead: string): GateRow[] => JSON.parse(readFileSync(join(h.dir, `tracker-gates-${bead}.json`), "utf8")) as GateRow[];

test("the reviewer and verifier gates are reported while the bead is in_review, and the run reaches CLOSED", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gord1");
	const out = await h.run("run", FLAGS(h, "kit-gord1"));
	expect(out.data["state"]).toBe("CLOSED");
	expect(out.code).toBe(0);

	const brCalls = h.calls("br");
	const moved = brCalls.findIndex((line) => line.includes("update kit-gord1 --status in_review"));
	const reports = brCalls.flatMap((line, at) => (line.includes("gate report kit-gord1") ? [at] : []));
	expect(moved).toBeGreaterThanOrEqual(0);
	expect(reports.length).toBe(2);
	expect(reports.every((at) => at > moved)).toBe(true);

	// The tracker stub recorded each report against the status the bead held at that moment.
	const gates = gatesOf(h, "kit-gord1");
	expect(gates.map((gate) => `${gate.from_status}->${gate.to_status}`)).toEqual(["in_review->closed", "in_review->closed"]);
	const ledger = ledgerOf(h, "kit-gord1");
	expect(gates[0]?.provider).toBe(`reviewer:${ledger.labels.reviewer}`);
	expect(gates[1]?.provider).toBe(`reviewer:${ledger.labels.verifier}`);
}, fixtureDeadlineS(120) * 1000);

test("a refused reviewer gate report ends BLOCKED:reviewer-gate after the in_review move, said so in the ledger", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gord2");
	const out = await h.run("run", FLAGS(h, "kit-gord2"), { GATE_REPORT_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reviewer-gate");
	const ledger = ledgerOf(h, "kit-gord2");
	expect(ledger.state).toBe("BLOCKED:reviewer-gate");
	// The report was refused with the bead in_review; the blocked run then returns its claim and parks the bead (see pipeline-claim-release.test.ts).
	expect(h.calls("br").some((line) => line.includes("update kit-gord2 --status in_review"))).toBe(true);
	expect(statusOf(h, "kit-gord2")).toBe("blocked");
	expect(ledger.events.some((line) => line.includes("the bead stays in_review"))).toBe(true);
	expect(h.calls("kit").filter((line) => /(^| )land /.test(line)).length).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("the policy stub refuses a gate report from in_progress, as br does", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gord3");
	const claimed = await run([brStub(h), "update", "kit-gord3", "--claim", "--actor", "TestSeat"], { cwd: h.repo, env: { ...h.env }, deadline_s: fixtureDeadlineS(30) });
	expect(claimed.rc).toBe(0);
	const reported = await run([brStub(h), "gate", "report", "kit-gord3", "--gate", "min_reviewers", "--provider", "reviewer:x", "--status", "pass", "--to", "closed", "--actor", "TestSeat"], { cwd: h.repo, env: { ...h.env }, deadline_s: fixtureDeadlineS(30) });
	expect(reported.rc).not.toBe(0);
	expect(new TextDecoder().decode(reported.stderr)).toContain("workflow does not require gate 'min_reviewers' for transition 'in_progress -> closed'");
}, fixtureDeadlineS(60) * 1000);
test("a tracker whose workflow declares no min_reviewers gate: the refusal is recorded and the run still reaches CLOSED", async () => {
	const h = await makeHarness({ policy: "gateless" });
	h.mkBead("kit-gord4");
	const out = await h.run("run", FLAGS(h, "kit-gord4"));
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, "kit-gord4");
	expect(ledger.events.some((line) => line.includes("not required by this tracker's workflow"))).toBe(true);
	// Both stations still attempted the report, and the gateless stub refused each one without recording a gate row.
	expect(h.calls("br").filter((line) => line.includes("gate report kit-gord4")).length).toBe(2);
	expect(existsSync(join(h.dir, "tracker-gates-kit-gord4.json"))).toBe(false);
	// The run reached the close instead of stopping at BLOCKED:reviewer-gate; the fake verify prints CLOSED and does not move the bead.
	expect(ledger.events.some((line) => line.includes("closed at"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);
