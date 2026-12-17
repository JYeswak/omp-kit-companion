// ADMITDISKVOL1 (2026-12-10): free space is a property of the VOLUME holding the result directory, and a need
// that volume can never hold is a configuration defect, not a wait. Measured: a lane whose result root sat on
// a 9.3 GiB sibling volume deferred on `admit:disk ... need 10737418240` forever while the main disk had
// 132 GB free, and the detail named two byte counts and no mount, so the reader had to guess which volume.
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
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

/**
 * CHECKOUTFLOOR1 (ompkit-conveyor-checkout-floor-6bn8e): the builder checkout lives on the backing
 * volume behind the checkout root, not on the result volume. The `ovnfs status` shim names the
 * fixture's ovnfs root; the `df` shim answers for that root per mode and delegates everything else
 * to the real df, so the result volume stays healthy while the backing store is roomy, tight, or
 * unreadable. `tight` + a healthy faked result volume proves the result volume cannot override the
 * backing store.
 */
type BackingMode = "roomy" | "tight" | "unreadable";

function fakeBacking(h: Harness, mode: BackingMode): string {
	const root = join(h.dir, "ovnfs");
	renameSync(join(h.bin, "ovnfs"), join(h.bin, "ovnfs.base"));
	writeFileSync(join(h.bin, "ovnfs"), `#!/bin/sh
if [ "$1" = "status" ]; then
	printf 'daemon      v0.13.0\\nmount       ${root}\\ncheckouts   0\\n'
	exit 0
fi
exec "${join(h.bin, "ovnfs.base")}" "$@"
`);
	writeFileSync(join(h.bin, "df"), `#!/bin/sh
if [ "$2" = "${root}" ]; then
	case "${mode}" in
		roomy) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nlocalhost:/ 999000000 1000 998999000 1%% ${root}\\n';;
		tight) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nlocalhost:/ 1000000 999990 10 100%% ${root}\\n';;
		unreadable) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nlocalhost:/ 1000000 999990 - 100%% ${root}\\n';;
	esac
	exit 0
fi
exec /bin/df "$@"
`);
	chmodSync(join(h.bin, "ovnfs"), 0o755);
	chmodSync(join(h.bin, "df"), 0o755);
	return root;
}

const cfFlags = (h: Harness, bead: string): Record<string, string | true> => ({
	"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
});
const cfClaims = (h: Harness, bead: string): number =>
	h.calls("br").filter((line) => line.includes(`update ${bead}`) && line.includes("--claim")).length;
const cfCheckouts = (h: Harness): number => h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new")).length;

test("CHECKOUTFLOOR1 roomy backing proceeds past admission to a closed run", async () => {
	const h = await makeHarness();
	const root = fakeBacking(h, "roomy");
	h.mkBead("kit-cf1");
	const out = await h.run("run", cfFlags(h, "kit-cf1"), {
		PIPELINE_CHECKOUT_ROOT: root, OMP_KIT_DISK_BURST_BYTES: "0",
	});
	expect(out.data["state"]).toBe("CLOSED");
	expect(cfCheckouts(h)).toBeGreaterThan(0);
}, fixtureDeadlineS(180) * 1000);

test("CHECKOUTFLOOR1 tight backing defers before claim even when the result volume is healthy", async () => {
	const h = await makeHarness();
	const root = fakeBacking(h, "tight");
	h.mkBead("kit-cf2");
	const out = await h.run("run", cfFlags(h, "kit-cf2"), {
		PIPELINE_CHECKOUT_ROOT: root,
		PIPELINE_FAKE_FREE_BYTES: "999999999999999",
		OMP_KIT_DISK_BURST_BYTES: "0",
	});
	expect(out.data["state"]).toBe("DEFERRED:admit:backing-disk");
	expect(JSON.stringify(out.data)).toContain("holding the checkout root");
	expect(JSON.stringify(out.data)).toContain("result volume does not override");
	expect(cfClaims(h, "kit-cf2")).toBe(0);
	expect(cfCheckouts(h)).toBe(0);
	expect(h.calls("omp")).toEqual([]);
	expect(ledgerOf(h, "kit-cf2").state).toBe("DEFERRED:admit:backing-disk");
}, fixtureDeadlineS(120) * 1000);

test("CHECKOUTFLOOR1 unreadable backing grants no admission and creates nothing", async () => {
	const h = await makeHarness();
	const root = fakeBacking(h, "unreadable");
	h.mkBead("kit-cf3");
	const out = await h.run("run", cfFlags(h, "kit-cf3"), {
		PIPELINE_CHECKOUT_ROOT: root, OMP_KIT_DISK_BURST_BYTES: "0",
	});
	expect(out.data["state"]).toBe("DEFERRED:admit:backing-unresolved");
	expect(cfClaims(h, "kit-cf3")).toBe(0);
	expect(cfCheckouts(h)).toBe(0);
	expect(h.calls("omp")).toEqual([]);
}, fixtureDeadlineS(120) * 1000);
