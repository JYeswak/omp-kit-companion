/**
 * A blocked run never destroys builder work: a builder checkout holding
 * uncommitted or untracked files is snapshotted (id recorded in the ledger and
 * the bead comment) before it is removed; a clean one is removed as before.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/**
 * `ovnfs snap CHECKOUT` logs the call and prints the id `snap-CHECKOUT` (exit 1
 * under SNAP_FAIL=1); new and rm stay with the harness shim. A builder run
 * leaves an untracked file in its checkout after committing when FAKE_DIRTY=1.
 */
function installShims(h: Harness): void {
	const ovnfs = join(h.bin, "ovnfs");
	renameSync(ovnfs, join(h.bin, "ovnfs.base"));
	writeFileSync(ovnfs, `#!/bin/sh
if [ "$1" = "snap" ]; then
	echo "ovnfs $*" >> "${h.dir}/ovnfs.log"
	if [ "\${SNAP_FAIL:-0}" = "1" ]; then echo "snapshot refused" >&2; exit 1; fi
	echo "snap-$2"
	exit 0
fi
exec "${h.bin}/ovnfs.base" "$@"
`);
	chmodSync(ovnfs, 0o755);
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
"${h.bin}/omp.base" "$@"; rc=$?
case "$*" in
*"--agent-name "*-builder*) if [ "\${FAKE_DIRTY:-0}" = "1" ]; then echo "half-finished fix" > "$PWD/partial-work.txt"; fi;;
esac
exit $rc
`);
	chmodSync(omp, 0o755);
}

async function runBlocked(h: Harness, bead: string, extraEnv: Record<string, string>): Promise<string> {
	const merged: Record<string, string> = { ...h.env, OMP_BUILDER_VERDICT: "BLOCKED", ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return String((out.data as Record<string, unknown>)["state"]);
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

test("a blocked run snapshots a builder checkout holding untracked work, records the id, then removes it", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep1");
	const name = mod.checkoutName("kit-keep1", "build", 1);
	const state = await runBlocked(h, "kit-keep1", { FAKE_DIRTY: "1" });
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	const ovnfsCalls = h.calls("ovnfs");
	const snapAt = ovnfsCalls.findIndex((line) => line.startsWith(`ovnfs snap ${name}`));
	const rmAt = ovnfsCalls.findIndex((line) => line.startsWith(`ovnfs rm ${name}`));
	expect(snapAt).toBeGreaterThanOrEqual(0);
	expect(rmAt).toBeGreaterThan(snapAt);
	expect(ledgerOf(h, "kit-keep1").snapshots).toEqual([{ checkout: name, id: `snap-${name}` }]);
	expect(h.calls("br").filter((line) => line.includes("comments add kit-keep1") && line.includes(`snap-${name}`)).length).toBe(1);
}, fixtureDeadlineS(60) * 1000);

test("a blocked run removes a clean builder checkout with no snapshot", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep2");
	const name = mod.checkoutName("kit-keep2", "build", 1);
	const state = await runBlocked(h, "kit-keep2", {});
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	const ovnfsCalls = h.calls("ovnfs");
	expect(ovnfsCalls.filter((line) => line.startsWith("ovnfs snap")).length).toBe(0);
	expect(ovnfsCalls.filter((line) => line.startsWith(`ovnfs rm ${name}`)).length).toBe(1);
	expect(ledgerOf(h, "kit-keep2").snapshots).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("a refused snapshot keeps the dirty checkout instead of removing it", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep3");
	const name = mod.checkoutName("kit-keep3", "build", 1);
	const state = await runBlocked(h, "kit-keep3", { FAKE_DIRTY: "1", SNAP_FAIL: "1" });
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	expect(h.calls("ovnfs").filter((line) => line.startsWith(`ovnfs rm ${name}`)).length).toBe(0);
	const kept = ledgerOf(h, "kit-keep3").checkouts.find((entry) => entry.name === name);
	expect(kept === undefined ? false : existsSync(join(kept.path, "partial-work.txt"))).toBe(true);
}, fixtureDeadlineS(60) * 1000);
