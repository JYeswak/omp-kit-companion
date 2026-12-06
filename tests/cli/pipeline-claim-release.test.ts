/**
 * CLAIMRELEASE1 + NEWATTEMPT1: a pipeline run that ends BLOCKED after its bead reached in_review must hand the claim back and
 * park the bead `blocked` along edges the tracker policy allows (`in_review -> blocked` directly), so `br ready` stops offering a
 * bead no route will run. The old one-shot `--status open --assignee ""` was refused by the strict policy and left the bead
 * in_review under the builder label.
 * The harness's br stub enforces the policy fixture (tests/fixtures/pipeline/br-policy.json).
 * The module is runtime-selected (PIPELINE_MODULE, see tests/pipeline/harness.ts): a planted box points it at the parent
 * commit's bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "../pipeline/harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const FLAGS = (h: { repo: string; parent: string; resultDir: string }, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

interface BeadRow {
	status: string;
	assignee: string | null;
}

const beadOf = (h: { beadFile: (bead: string) => string }, bead: string): BeadRow => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;
const ledgerOf = (h: { resultDir: string }, bead: string): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;

test("a run BLOCKED at the reviewer gate (bead in_review) parks its bead blocked with no assignee, the code in the transition comment", async () => {
	const h = await makeHarness();
	h.mkBead("kit-crel1");
	const out = await h.run("run", FLAGS(h, "kit-crel1"), { GATE_REPORT_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reviewer-gate");
	expect(beadOf(h, "kit-crel1")).toEqual({ ...beadOf(h, "kit-crel1"), status: "blocked", assignee: null });

	// One tracker edge, in_review -> blocked, with a comment naming the BLOCKED code and the rerun command.
	const updates = h.calls("br").filter((line) => line.includes("update kit-crel1"));
	const toBlocked = updates.filter((line) => line.includes("--status blocked"));
	expect(toBlocked.length).toBe(1);
	expect(toBlocked[0]).toContain("BLOCKED:reviewer-gate");
	expect(toBlocked[0]).toContain("pipeline run --bead kit-crel1 --new-attempt");
	expect(updates.some((line) => line.includes("--status open") || line.includes("--status rework"))).toBe(false);
	expect(ledgerOf(h, "kit-crel1").events.some((line) => line.startsWith("released claim: kit-crel1 blocked, no assignee"))).toBe(true);
	expect(out.data["detail"]).not.toContain("claim release failed");
}, fixtureDeadlineS(120) * 1000);

test("a run BLOCKED at land after in_review (red main) also parks the bead blocked", async () => {
	const h = await makeHarness();
	h.mkBead("kit-crel2");
	const red = { KIT_LAND_RC: "1", PIPELINE_DEFER_MAX_TICKS: "1" };
	const waiting = await h.run("run", FLAGS(h, "kit-crel2"), red);
	expect(waiting.data["state"]).toBe("DEFERRED:land-red-main");
	// Past the limit the run is BLOCKED and returns the claim.
	const out = await h.run("run", FLAGS(h, "kit-crel2"), red);
	expect(out.data["state"]).toBe("BLOCKED:land-red-main");
	expect(beadOf(h, "kit-crel2")).toEqual({ ...beadOf(h, "kit-crel2"), status: "blocked", assignee: null });
}, fixtureDeadlineS(120) * 1000);

test("a release the tracker refuses is a ledger event and part of the terminal detail, and the assignee is still cleared", async () => {
	const h = await makeHarness();
	h.mkBead("kit-crel3");
	// Every move to blocked is refused, as a tracker that disallows the edge does; an assignee-only update still goes through.
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	writeFileSync(br, `#!/bin/sh
case "$*" in
	*"--status blocked"*) echo "Validation failed: status: workflow does not allow this transition" >&2; exit 4;;
esac
exec "${join(h.bin, "br.base")}" "$@"
`);
	chmodSync(br, 0o755);
	const out = await h.run("run", FLAGS(h, "kit-crel3"), { GATE_REPORT_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reviewer-gate");
	expect(String(out.data["detail"])).toContain("claim release failed");
	expect(String(out.data["detail"])).toContain("the assignee was cleared on its own");
	expect(ledgerOf(h, "kit-crel3").events.some((line) => line.startsWith("claim release failed: kit-crel3 is in_review"))).toBe(true);
	expect(beadOf(h, "kit-crel3").assignee).toBeNull();
}, fixtureDeadlineS(120) * 1000);

/**
 * The verify step moves the bead to `status` (leaving its assignee, as the tracker does on close) and the VERIFY-PASS comment
 * that follows is refused, so the run ends BLOCKED:COMMENT_FAILED with the bead in a status the run never releases.
 */
function installVerifyMovesBead(h: { bin: string; dir: string }, bead: string, status: string): void {
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(kit, `#!/bin/sh
case "$1" in
	verify) python3 -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d[0]["status"]=sys.argv[2]; json.dump(d, open(p,"w"))' "${h.dir}/br-${bead}.json" "${status}";;
esac
exec "${join(h.bin, "omp-kit.base")}" "$@"
`);
	chmodSync(kit, 0o755);
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	writeFileSync(br, `#!/bin/sh
case "$*" in
	*"comments add"*VERIFY-PASS*) echo "comment refused" >&2; exit 1;;
esac
exec "${join(h.bin, "br.base")}" "$@"
`);
	chmodSync(br, 0o755);
}

for (const status of ["closed", "deferred", "blocked"]) {
	test(`a run that fails after the tracker moved its bead to ${status} never releases the claim`, async () => {
		const h = await makeHarness();
		const bead = `kit-crel-${status}`;
		h.mkBead(bead);
		installVerifyMovesBead(h, bead, status);
		const out = await h.run("run", FLAGS(h, bead));
		expect(out.data["state"]).toBe("BLOCKED:COMMENT_FAILED");
		const row = beadOf(h, bead);
		expect(row.status).toBe(status);
		expect(row.assignee).not.toBeNull();
		expect(h.calls("br").some((line) => line.includes(`update ${bead}`) && (line.includes("--status open") || line.includes("--status rework") || line.includes("--status blocked")))).toBe(false);
		expect(ledgerOf(h, bead).events.some((line) => line.startsWith(`claim kept: ${bead} is ${status}`))).toBe(true);
	}, fixtureDeadlineS(120) * 1000);
}
