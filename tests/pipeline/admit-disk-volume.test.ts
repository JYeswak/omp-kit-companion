// ADMITDISKVOL1 (2026-12-10): free space is a property of the VOLUME holding the result directory, and a need
// that volume can never hold is a configuration defect, not a wait. Measured: a lane whose result root sat on
// a 9.3 GiB sibling volume deferred on `admit:disk ... need 10737418240` forever while the main disk had
// 132 GB free, and the detail named two byte counts and no mount, so the reader had to guess which volume.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

test("a disk refusal names the volume holding the result root", async () => {
	const h = await makeHarness();
	h.mkBead("kit-vol1");
	const out = await h.run("run", flags(h, "kit-vol1"), { PIPELINE_DISK_NEED_BYTES: "2048", PIPELINE_FAKE_FREE_BYTES: "1024" });
	expect(out.data["state"]).toBe("DEFERRED:admit:disk");
	const text = JSON.stringify(out.data) + JSON.stringify(ledgerOf(h, "kit-vol1"));
	expect(text).toContain("only 1024 bytes free on PIPELINE_FAKE_FREE_BYTES");
	expect(text).toContain("need 2048");
});

test("a need larger than the volume can ever hold is terminal and says why", async () => {
	const h = await makeHarness();
	h.mkBead("kit-vol2");
	// The fixture's real volume is whatever this host has; asking for 1e18 bytes exceeds any capacity, so the
	// gate must refuse terminally instead of deferring a wait that can never end.
	const out = await h.run("run", flags(h, "kit-vol2"), { PIPELINE_DISK_NEED_BYTES: "1000000000000000000" });
	expect(out.data["state"]).toBe("BLOCKED:admit:disk-impossible");
	const text = JSON.stringify(out.data) + JSON.stringify(ledgerOf(h, "kit-vol2"));
	expect(text).toContain("can hold at most");
	expect(text).toContain("cannot clear by waiting");
});
