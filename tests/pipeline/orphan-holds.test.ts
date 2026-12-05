/**
 * A pipeline run that dies after its builder role reserved paths must not leave
 * holds that block the line for the whole lease: the ledger names the hold
 * before the reserve call, a rerun releases it before reserving once, and a
 * SIGTERM'd run releases its hold before it exits.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { safePid } from "../../src/kitlib/proc.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const moduleSpec = process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts";
const moduleUrl = new URL(moduleSpec, import.meta.url).href;

/** Stateful kit: `reserve` adds one line per path to holds.txt, `release` drops the caller's lines; ovnfs `new` blocks while block-ovnfs exists. */
function installHoldFakes(h: Harness): void {
	renameSync(join(h.bin, "omp-kit"), join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.bin, "omp-kit"), `#!/bin/sh
D="${h.dir}"
case "$1" in
	reserve)
		shift
		for a in "$@"; do case "$a" in --*) break;; *) echo "$AGENT_NAME $a" >> "$D/holds.txt";; esac; done
		echo "reserve $AGENT_NAME depth=$(grep -c "^$AGENT_NAME " "$D/holds.txt")" >> "$D/hold-events.log"
		exit 0;;
	release)
		echo "release $AGENT_NAME" >> "$D/hold-events.log"
		if [ -f "$D/holds.txt" ]; then grep -v "^$AGENT_NAME " "$D/holds.txt" > "$D/holds.tmp"; mv "$D/holds.tmp" "$D/holds.txt"; fi
		exit 0;;
esac
exec "$D/bin/omp-kit.base" "$@"
`);
	renameSync(join(h.bin, "ovnfs"), join(h.bin, "ovnfs.base"));
	writeFileSync(join(h.bin, "ovnfs"), `#!/bin/sh
D="${h.dir}"
if [ "$1" = "new" ] && [ -f "$D/block-ovnfs" ]; then touch "$D/ovnfs-blocked"; sleep 60; exit 1; fi
exec "$D/bin/ovnfs.base" "$@"
`);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
	chmodSync(join(h.bin, "ovnfs"), 0o755);
	writeFileSync(join(h.dir, "block-ovnfs"), "");
}

function holdLines(h: Harness): string[] {
	const path = join(h.dir, "holds.txt");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "") : [];
}

function events(h: Harness): string[] {
	const path = join(h.dir, "hold-events.log");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "") : [];
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** Start a real `runBeadPipeline` process and wait until its builder admit is blocked inside `ovnfs new`, after the reserve call returned. */
async function startBlockedRun(h: Harness, bead: string): Promise<{ pid: number; exited: Promise<RunResult> }> {
	const pidFile = join(h.dir, "run.pid");
	const code = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const m = await import(${JSON.stringify(moduleUrl)});
await m.runBeadPipeline({ bead: ${JSON.stringify(bead)}, repo: ${JSON.stringify(h.repo)}, parent: ${JSON.stringify(h.parent)}, resultDir: ${JSON.stringify(h.resultDir)}, boardChannel: "testchan" });`;
	const exited = kitRun(["bun", "-e", code], { env: h.env, deadline_s: fixtureDeadlineS(60) });
	const deadline = Date.now() + fixtureDeadlineS(30) * 1000;
	while (!existsSync(join(h.dir, "ovnfs-blocked"))) {
		if (Date.now() > deadline) throw new Error("the run never reached its builder checkout");
		// A real child process signals through the filesystem; there is no event to await, so poll briefly.
		await Bun.sleep(50);
	}
	return { pid: safePid(Number(readFileSync(pidFile, "utf8"))), exited };
}

function pipelineRerun(h: Harness, bead: string): Promise<{ code: number; data: Record<string, unknown> }> {
	return h.run("run", { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
}

test("a run killed after reserving leaves a ledger naming its hold; the rerun releases it and reserves exactly once", async () => {
	const h = await makeHarness();
	installHoldFakes(h);
	h.mkBead("kit-orph1");
	const builder = "TestSeat-builder-kit-orph1";
	const killed = await startBlockedRun(h, "kit-orph1");
	process.kill(safePid(killed.pid), "SIGKILL");
	expect((await killed.exited).rc).toBe(-9);
	const setSize = holdLines(h).length;
	expect(setSize).toBeGreaterThan(0);
	// The dead run's ledger still proves the hold: holder, paths, not released.
	const dead = ledgerOf(h, "kit-orph1");
	expect(dead.reservation.holder).toBe(builder);
	expect(dead.reservation.released).toBe(false);
	expect(dead.reservation.paths.length).toBe(setSize);

	rmSync(join(h.dir, "block-ovnfs"));
	const out = await pipelineRerun(h, "kit-orph1");
	expect(out.data["state"]).toBe("CLOSED");

	const ownReserves = events(h).filter((line: string) => line.startsWith(`reserve ${builder} `));
	// Two reserve calls (the killed run's, the rerun's); the rerun's came after a release, so a set never doubled.
	expect(ownReserves).toEqual([`reserve ${builder} depth=${String(setSize)}`, `reserve ${builder} depth=${String(setSize)}`]);
	const log = events(h);
	const firstReserve = log.findIndex((line: string) => line.startsWith(`reserve ${builder} `));
	const releaseAfter = log.findIndex((line: string, at: number) => at > firstReserve && line === `release ${builder}`);
	const secondReserve = log.findIndex((line: string, at: number) => at > firstReserve && line.startsWith(`reserve ${builder} `));
	expect(releaseAfter).toBeGreaterThan(firstReserve);
	expect(secondReserve).toBeGreaterThan(releaseAfter);
	expect(holdLines(h)).toEqual([]);
}, fixtureDeadlineS(120) * 1000);

test("a SIGTERM'd run releases its hold before it exits", async () => {
	const h = await makeHarness();
	installHoldFakes(h);
	h.mkBead("kit-orph2");
	const run = await startBlockedRun(h, "kit-orph2");
	expect(holdLines(h).length).toBeGreaterThan(0);
	process.kill(safePid(run.pid), "SIGTERM");
	expect((await run.exited).rc).toBe(143);
	expect(holdLines(h)).toEqual([]);
	expect(ledgerOf(h, "kit-orph2").reservation.released).toBe(true);
}, fixtureDeadlineS(120) * 1000);
