/**
 * ORPHANLEDGER1 (ompkit-6riy6): a non-terminal ledger left by a driver that vanished without recording anything
 * (SIGKILL, crash, host stop) must be found and resumed, never left at BUILDING. The ledger records the driver's
 * pid and process start when it takes the run; the serve tick and `pipeline resume` treat a non-terminal ledger
 * whose recorded driver is gone (pid absent, or a reused pid with a different start time) as DEFERRED:driver-lost
 * and resume it once, keeping the reviewed candidate and custody rules. A live driver's ledger is left alone.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this file at the parent
 * commit's src/bead-pipeline.ts, where the dead-driver ledger stays at BUILDING.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { incarnation, safePid } from "../../src/kitlib/proc.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const moduleSpec = process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts";
const moduleUrl = new URL(moduleSpec, import.meta.url).href;

/** Wraps the fake omp so a reviewer spawn waits while block-reviewer exists, recording its pid and a marker. The builder has already written the candidate; the ledger on disk is still BUILDING (the reviewer station writes REVIEWING only after its spawn). */
function installFakes(h: Harness): void {
	renameSync(join(h.bin, "omp"), join(h.bin, "omp.base"));
	writeFileSync(join(h.bin, "omp"), `#!/bin/sh
D="${h.dir}"
case "$*" in
	*TestSeat-reviewer-*)
		if [ -f "$D/block-reviewer" ]; then
			echo $$ > "$D/reviewer.pid"
			touch "$D/reviewer-blocked"
			while [ -f "$D/block-reviewer" ]; do sleep 0.05; done
		fi;;
esac
exec "$D/bin/omp.base" "$@"
`);
	chmodSync(join(h.bin, "omp"), 0o755);
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

// Exception: these polls wait on a real out-of-process driver and role child (signal exit, file markers) that fake timers cannot advance.
async function waitUntil(what: string, check: () => boolean, seconds = fixtureDeadlineS(30)): Promise<void> {
	const deadline = Date.now() + seconds * 1000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(25);
	}
}

/** A real `runBeadPipeline` process whose builder finishes (candidate written) and then blocks at its reviewer omp spawn, leaving the ledger BUILDING on disk. */
async function startBlockedBuilder(h: Harness, bead: string): Promise<{ pid: number; exited: Promise<RunResult> }> {
	rmSync(join(h.dir, "reviewer-blocked"), { force: true });
	rmSync(join(h.dir, "reviewer.pid"), { force: true });
	writeFileSync(join(h.dir, "block-reviewer"), "");
	const pidFile = join(h.dir, "run.pid");
	const code = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const m = await import(${JSON.stringify(moduleUrl)});
const r = await m.runBeadPipeline({ bead: ${JSON.stringify(bead)}, repo: ${JSON.stringify(h.repo)}, parent: ${JSON.stringify(h.parent)}, resultDir: ${JSON.stringify(h.resultDir)}, boardChannel: "testchan" });
console.log(JSON.stringify(r));`;
	const exited = kitRun(["bun", "-e", code], { env: { ...h.env, PIPELINE_DIAGNOSTIC: "1" }, deadline_s: fixtureDeadlineS(90) });
	await waitUntil("reviewer spawn", () => existsSync(join(h.dir, "reviewer-blocked")));
	return { pid: safePid(Number(readFileSync(pidFile, "utf8"))), exited };
}

/** SIGKILL the driver (a vanished driver records nothing) and stop its blocked reviewer child. */
async function killBlockedDriver(h: Harness, run: { pid: number; exited: Promise<RunResult> }): Promise<number> {
	const rolePid = Number(readFileSync(join(h.dir, "reviewer.pid"), "utf8"));
	process.kill(safePid(run.pid), "SIGKILL");
	const result = await run.exited;
	try {
		process.kill(safePid(rolePid), "SIGKILL");
	} catch {
		/* the role wrapper already exited */
	}
	rmSync(join(h.dir, "block-reviewer"), { force: true });
	await waitUntil("reviewer role exit", () => !alive(rolePid));
	return result.rc;
}

const serveOnce = (h: Harness): Promise<{ code: number; data: Record<string, unknown> }> =>
	h.run("serve", { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "1" });

test("orphan-ledger: a BUILDING ledger whose recorded driver pid is dead is resumed by the serve tick and reaches the next station", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-ol1");
	const run = await startBlockedBuilder(h, "kit-ol1");
	const before = ledgerOf(h, "kit-ol1");
	expect(before.state).toBe("BUILDING");
	expect(before.driver?.pid).toBe(run.pid);
	const candidate = before.shas.candidate;
	expect(candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(await killBlockedDriver(h, run)).toBe(-9);
	expect(ledgerOf(h, "kit-ol1").state).toBe("BUILDING");
	const out = await serveOnce(h);
	expect(out.code).toBe(0);
	const beads = out.data["beads"] as { bead: string; state: string }[];
	expect(beads.map((row) => row.bead)).toContain("kit-ol1");
	const done = ledgerOf(h, "kit-ol1");
	expect(done.state).toBe("CLOSED");
	expect(done.events.some((line) => line.includes("DEFERRED:driver-lost"))).toBe(true);
	expect(done.driver?.pid).not.toBe(run.pid);
	expect(done.shas.candidate).toBe(candidate);
	expect(h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-builder-kit-ol1")).length).toBe(1);
}, fixtureDeadlineS(240) * 1000);

test("orphan-ledger: a BUILDING ledger whose recorded driver is alive is left alone", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-ol2");
	const run = await startBlockedBuilder(h, "kit-ol2");
	const before = ledgerOf(h, "kit-ol2");
	expect(before.state).toBe("BUILDING");
	expect(before.driver?.pid).toBe(run.pid);
	const out = await serveOnce(h);
	expect(out.code).toBe(0);
	const after = ledgerOf(h, "kit-ol2");
	expect(after.state).toBe("BUILDING");
	expect(after.driver).toEqual(before.driver);
	expect(after.updatedAt).toBe(before.updatedAt);
	expect(await killBlockedDriver(h, run)).toBe(-9);
}, fixtureDeadlineS(240) * 1000);

test("orphan-ledger: a reused pid with a different start time counts as dead and is resumed", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-ol3");
	const run = await startBlockedBuilder(h, "kit-ol3");
	expect(await killBlockedDriver(h, run)).toBe(-9);
	const path = join(h.resultDir, "kit-ol3.json");
	const planted = JSON.parse(readFileSync(path, "utf8")) as PipelineLedger;
	const candidate = planted.shas.candidate;
	expect(candidate).toMatch(/^[0-9a-f]{40}$/);
	const actual = (await incarnation(process.pid))?.start ?? "";
	expect(actual).not.toBe("");
	const wrongStart = "Thu Jan  1 00:00:00 1970";
	expect(wrongStart).not.toBe(actual);
	planted.driver = { pid: process.pid, start: wrongStart, shared: true };
	writeFileSync(path, JSON.stringify(planted));
	const out = await serveOnce(h);
	expect(out.code).toBe(0);
	const done = ledgerOf(h, "kit-ol3");
	expect(done.state).toBe("CLOSED");
	expect(done.shas.candidate).toBe(candidate);
	expect(done.events.some((line) => line.includes("DEFERRED:driver-lost"))).toBe(true);
}, fixtureDeadlineS(240) * 1000);
