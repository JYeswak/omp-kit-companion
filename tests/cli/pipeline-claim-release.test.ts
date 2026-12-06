/**
 * CLAIMRELEASE1: a pipeline run that ends BLOCKED after its bead reached in_review must hand the claim back along edges the
 * tracker policy allows. The strict policy has no `in_review -> open` edge, so the old one-shot `--status open --assignee ""`
 * was refused and (being atomic) left the bead in_review under the builder label, where a rerun's --claim was refused.
 * The harness's br stub enforces the policy fixture (tests/fixtures/pipeline/br-policy.json).
 * The module is runtime-selected (PIPELINE_MODULE, see tests/pipeline/harness.ts): a planted box points it at the parent
 * commit's bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run } from "../../src/kitlib/run.ts";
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

async function claimsAs(h: { bin: string; env: Record<string, string> }, bead: string, actor: string): Promise<number> {
	const done = await run([join(h.bin, "br"), "update", bead, "--claim", "--actor", actor], { env: { ...h.env }, deadline_s: fixtureDeadlineS(30) });
	return done.rc ?? -1;
}

test("a run BLOCKED at the reviewer gate (bead in_review) leaves its bead open with no assignee, claimable again", async () => {
	const h = await makeHarness();
	h.mkBead("kit-crel1");
	const out = await h.run("run", FLAGS(h, "kit-crel1"), { GATE_REPORT_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reviewer-gate");
	expect(beadOf(h, "kit-crel1")).toEqual({ ...beadOf(h, "kit-crel1"), status: "open", assignee: null });

	// The release went in_review -> rework -> open, each step with a comment naming the BLOCKED code.
	const updates = h.calls("br").filter((line) => line.includes("update kit-crel1"));
	const toRework = updates.findIndex((line) => line.includes("--status rework"));
	const toOpen = updates.findIndex((line) => line.includes("--status open"));
	expect(toRework).toBeGreaterThanOrEqual(0);
	expect(toOpen).toBeGreaterThan(toRework);
	expect(updates[toRework]).toContain("BLOCKED:reviewer-gate");
	expect(updates[toOpen]).toContain("BLOCKED:reviewer-gate");
	expect(ledgerOf(h, "kit-crel1").events.some((line) => line.startsWith("released claim: kit-crel1 open, no assignee"))).toBe(true);
	expect(out.data["detail"]).not.toContain("claim release failed");

	// A rerun's claim is not refused.
	expect(await claimsAs(h, "kit-crel1", "TestSeat-builder-kit-crel1")).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("a run BLOCKED at land after in_review (red main) also returns the claim", async () => {
	const h = await makeHarness();
	h.mkBead("kit-crel2");
	const red = { KIT_LAND_RC: "1", PIPELINE_DEFER_MAX_TICKS: "1" };
	const waiting = await h.run("run", FLAGS(h, "kit-crel2"), red);
	expect(waiting.data["state"]).toBe("DEFERRED:land-red-main");
	// Past the limit the run is BLOCKED and returns the claim.
	const out = await h.run("run", FLAGS(h, "kit-crel2"), red);
	expect(out.data["state"]).toBe("BLOCKED:land-red-main");
	expect(beadOf(h, "kit-crel2")).toEqual({ ...beadOf(h, "kit-crel2"), status: "open", assignee: null });
}, fixtureDeadlineS(120) * 1000);

test("a release the tracker refuses is a ledger event and part of the terminal detail, and the assignee is still cleared", async () => {
	const h = await makeHarness();
	h.mkBead("kit-crel3");
	// Every move to open is refused, as a tracker that disallows the edge does; an assignee-only update still goes through.
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	writeFileSync(br, `#!/bin/sh
case "$*" in
	*"--status open"*) echo "Validation failed: status: workflow does not allow this transition" >&2; exit 4;;
esac
exec "${join(h.bin, "br.base")}" "$@"
`);
	chmodSync(br, 0o755);
	const out = await h.run("run", FLAGS(h, "kit-crel3"), { GATE_REPORT_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reviewer-gate");
	expect(String(out.data["detail"])).toContain("claim release failed");
	expect(String(out.data["detail"])).toContain("the assignee was cleared on its own");
	expect(ledgerOf(h, "kit-crel3").events.some((line) => line.startsWith("claim release failed: kit-crel3 is rework"))).toBe(true);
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
		expect(h.calls("br").some((line) => line.includes(`update ${bead}`) && (line.includes("--status open") || line.includes("--status rework")))).toBe(false);
		expect(ledgerOf(h, bead).events.some((line) => line.startsWith(`claim kept: ${bead} is ${status}`))).toBe(true);
	}, fixtureDeadlineS(120) * 1000);
}
