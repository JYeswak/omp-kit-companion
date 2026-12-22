/**
 * KILLEDRESUME1 (ompkit-jlog8): a termination signal during a station is an interruption, not a verdict.
 * A driver SIGTERM during land records DEFERRED:land-interrupted with custody released, and `pipeline resume`
 * lands the same reviewed candidate and closes. A land child killed by signal with no driver signal stays BLOCKED.
 * The module under test is loaded through PIPELINE_MODULE so the planted box points this file at the parent commit.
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

// Exception: the module specifier is genuinely runtime-selected (the planted box sets PIPELINE_MODULE to the parent copy).
const moduleSpec = process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts";
const moduleUrl = new URL(moduleSpec, import.meta.url).href;

/** Stateful holds, a blocked release, and a blocked land child that exits by SIGTERM. */
function installFakes(h: Harness): void {
	renameSync(join(h.bin, "omp-kit"), join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.bin, "omp-kit"), `#!/bin/sh
D="${h.dir}"
case "$1" in
	reserve)
		shift
		for a in "$@"; do case "$a" in --*) break;; *) echo "$AGENT_NAME $a" >> "$D/holds.txt";; esac; done
		exit 0;;
	release)
		if [ -f "$D/holds.txt" ]; then grep -v "^$AGENT_NAME " "$D/holds.txt" > "$D/holds.tmp"; mv "$D/holds.tmp" "$D/holds.txt"; fi
		if [ -f "$D/block-release" ]; then
			touch "$D/release-started"
			while [ ! -f "$D/release-go" ]; do sleep 0.02; done
		fi
		exit 0;;
	land)
		echo "land $*" >> "$D/land.log"
		if [ -f "$D/block-land" ]; then
			echo $$ > "$D/land.pid"
			touch "$D/land-blocked"
			exec python3 -c 'import os, sys, time, signal
signal.signal(signal.SIGTERM, signal.SIG_DFL)
while not os.path.exists(sys.argv[1]): time.sleep(0.02)' "$D/land-go"
		fi;;
esac
exec "$D/bin/omp-kit.base" "$@"
`);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
}

function holdLines(h: Harness): string[] {
	const path = join(h.dir, "holds.txt");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "") : [];
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

const spawns = (h: Harness, bead: string, role: "builder" | "reviewer"): number => h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;

// Exception: these polls wait on a real out-of-process driver (signal delivery, child exit, file markers) that fake timers cannot advance.
async function waitUntil(what: string, check: () => boolean, seconds = fixtureDeadlineS(30)): Promise<void> {
	const deadline = Date.now() + seconds * 1000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(25);
	}
}

/** A real `bun -e` driver running the pipeline module, with the pid it records before any station starts. */
async function startDriver(h: Harness, bead: string): Promise<{ pid: number; exited: Promise<RunResult> }> {
	const pidFile = join(h.dir, "run.pid");
	const code = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const m = await import(${JSON.stringify(moduleUrl)});
const r = await m.runBeadPipeline({ bead: ${JSON.stringify(bead)}, repo: ${JSON.stringify(h.repo)}, parent: ${JSON.stringify(h.parent)}, resultDir: ${JSON.stringify(h.resultDir)}, boardChannel: "testchan" });
console.log(JSON.stringify(r));`;
	const exited = kitRun(["bun", "-e", code], { env: h.env, deadline_s: fixtureDeadlineS(90) });
	await waitUntil("driver pid", () => existsSync(pidFile));
	return { pid: safePid(Number(readFileSync(pidFile, "utf8"))), exited };
}

test("interrupted-resume: a driver SIGTERM during land records DEFERRED:land-interrupted with custody released, and resume lands the same candidate and closes", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-ir1");
	writeFileSync(join(h.dir, "block-land"), "");
	const run = await startDriver(h, "kit-ir1");
	await waitUntil("land child", () => existsSync(join(h.dir, "land-blocked")));
	writeFileSync(join(h.dir, "block-release"), "");
	process.kill(safePid(run.pid), "SIGTERM");
	await waitUntil("termination release", () => existsSync(join(h.dir, "release-started")));
	process.kill(safePid(Number(readFileSync(join(h.dir, "land.pid"), "utf8"))), "SIGTERM");
	await waitUntil("deferred ledger", () => {
		try {
			const state = ledgerOf(h, "kit-ir1").state;
			return state.startsWith("DEFERRED:") || state.startsWith("BLOCKED:");
		} catch {
			return false;
		}
	});
	writeFileSync(join(h.dir, "release-go"), "");
	const result = await run.exited;
	expect(result.rc).toBe(143);
	const held = ledgerOf(h, "kit-ir1");
	expect(held.state).toBe("DEFERRED:land-interrupted");
	expect(held.deferredFrom).toBe("LANDING");
	expect(held.reservation.released).toBe(true);
	expect(holdLines(h)).toEqual([]);
	const candidate = held.shas.candidate;
	expect(candidate).toMatch(/^[0-9a-f]{40}$/);
	const firstLand = readFileSync(join(h.dir, "land.log"), "utf8").split("\n").filter(Boolean)[0] ?? "";
	expect(firstLand).toContain(candidate);

	rmSync(join(h.dir, "block-land"), { force: true });
	rmSync(join(h.dir, "block-release"), { force: true });
	const resumed = await h.run("resume", { "--bead": "kit-ir1", "--result-dir": h.resultDir });
	expect(resumed.code).toBe(0);
	expect(resumed.data["state"]).toBe("CLOSED");
	const done = ledgerOf(h, "kit-ir1");
	expect(done.shas.landed).toBe(h.landed);
	const lands = readFileSync(join(h.dir, "land.log"), "utf8").split("\n").filter(Boolean);
	expect(lands.length).toBe(2);
	expect(lands[1]).toContain(`--exact-parent ${candidate}`);
	expect(spawns(h, "kit-ir1", "builder")).toBe(1);
	expect(spawns(h, "kit-ir1", "reviewer")).toBe(1);
}, fixtureDeadlineS(300) * 1000);

test("interrupted-resume: a land child killed by signal with no driver signal stays terminal BLOCKED", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-ir2");
	writeFileSync(join(h.dir, "block-land"), "");
	const run = await startDriver(h, "kit-ir2");
	await waitUntil("land child", () => existsSync(join(h.dir, "land-blocked")));
	process.kill(safePid(Number(readFileSync(join(h.dir, "land.pid"), "utf8"))), "SIGTERM");
	const result = await run.exited;
	expect(result.rc).toBe(0);
	const held = ledgerOf(h, "kit-ir2");
	expect(held.state).toBe("BLOCKED:land--15");
	expect(held.reservation.released).toBe(true);
}, fixtureDeadlineS(240) * 1000);
