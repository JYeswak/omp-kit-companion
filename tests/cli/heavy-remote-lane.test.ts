import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { run } from "../../src/kitlib/run";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { configure, fixture, forgeHealthyStatfs, heavyEnv } from "./heavy-fixtures.ts";

// VERDICTSLOT1: work that runs on remote workers holds the global-exempt `remote-verdict` lane, never a
// global heavy slot. The heavy module under test is named by HEAVY_MODULE so plant-parent.sh can run the
// same scenario against the parent's src/heavy.ts; the default is the module in this checkout.
const HEAVY_MODULE = resolve(process.env.HEAVY_MODULE ?? join(import.meta.dir, "../../src/heavy.ts"));
const EX_TEMPFAIL = 75;
// The module specifier is chosen at run time (HEAVY_MODULE names the parent's copy under plant-parent.sh), so a static import cannot serve.
const DRIVER = `
const mod = await import(process.env.HEAVY_MODULE);
const [label, lane, noWait, ...command] = process.argv.slice(2);
process.exit(await mod.runHeavy(command, { label, ...(lane ? { lane } : {}), noWait: noWait === "1" }));
`;
const HOLD = `
const fs = require("node:fs");
const root = process.argv[1], label = process.argv[2];
fs.writeFileSync(root + "/" + label + ".running", "1");
const watchdog = setTimeout(() => process.exit(9), ${fixtureDeadlineS(30) * 1000});
const poll = setInterval(() => {
	if (!fs.existsSync(root + "/release")) return;
	clearInterval(poll); clearTimeout(watchdog);
}, 10);
`;

type Job = { state: string; label: string; lane?: string };
function jobs(root: string): Job[] {
	const directory = join(root, "state", "omp-kit", "load", "jobs");
	if (!existsSync(directory)) return [];
	return readdirSync(directory).filter(name => name.endsWith(".json")).map(name => JSON.parse(readFileSync(join(directory, name), "utf8")));
}

function driverEnv(root: string, label: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(heavyEnv(root, { AGENT_NAME: `agent-${label}`, OMP_KIT_HEAVY_MAX_WAIT_S: "", HEAVY_MODULE })))
		if (value !== undefined) env[name] = value;
	return env;
}

function driverArgs(root: string, label: string, lane: string | undefined, noWait: boolean, command: string[]): string[] {
	return [process.execPath, "--preload", forgeHealthyStatfs, join(root, "driver.ts"), label, lane ?? "", noWait ? "1" : "0", ...command];
}

/** A job that stays in its slot or lane until `release` appears. */
function hold(root: string, label: string, lane?: string) {
	return run(driverArgs(root, label, lane, false, [process.execPath, "-e", HOLD, root, label]), {
		cwd: root, env: driverEnv(root, label), deadline_s: fixtureDeadlineS(40), grace_s: fixtureDeadlineS(20),
	});
}

/** Probe slot admission without allowing the contender to queue. */
async function expectAdmission(root: string, label: string, lane?: string, refusal?: string): Promise<void> {
	const result = await runFixtureAsync(driverArgs(root, label, lane, true, [process.execPath, "-e", "0"]), {
		cwd: root, env: driverEnv(root, label), floor_s: 60, label: `heavy attempt ${label}`,
	});
	const stderr = new TextDecoder().decode(result.stderr);
	expect(result.rc, `${label}: ${stderr}`).toBe(refusal === undefined ? 0 : EX_TEMPFAIL);
	if (refusal !== undefined) expect(stderr).toContain(`RESOURCE_DEFERRED: ${refusal}`);
}

async function waitForHolder(root: string, label: string): Promise<void> {
	const started = join(root, `${label}.running`);
	const mutex = join(root, "state", "omp-kit", "load", "mutex");
	const deadline = Date.now() + fixtureDeadlineS(20) * 1000;
	// The marker can appear before heavy finishes transferring the child PID under the mutex.
	while (!existsSync(started) || existsSync(mutex)) {
		if (Date.now() >= deadline) throw new Error(`heavy remote lane barrier timed out for ${label}: marker=${existsSync(started)} mutex=${existsSync(mutex)}`);
		await Bun.sleep(25);
	}
}

function setup(): string {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: fixtureDeadlineS(30), disk_observer: "statfs" });
	writeFileSync(join(root, "driver.ts"), DRIVER);
	return root;
}

afterAll(cleanupAllOwnedTmp);

test("VERDICTSLOT1 a remote-verdict holder does not block a global job, and two remote-verdict jobs still serialize", async () => {
	const root = setup();
	const holder = hold(root, "verdict", "remote-verdict");
	try {
		await waitForHolder(root, "verdict");
		expect(jobs(root)).toEqual([expect.objectContaining({ label: "verdict", lane: "remote-verdict", state: "running" })]);
		// The one global slot is free: a global job is admitted although the lane holder is running.
		await expectAdmission(root, "local-gate");
		// The lane has one slot: a second remote-verdict job is deferred, not admitted beside the first.
		await expectAdmission(root, "second-verdict", "remote-verdict", "lane remote-verdict: all 1 slot is occupied");
	} finally {
		writeFileSync(join(root, "release"), "go");
		expect((await holder).rc).toBe(0);
	}
	expect(jobs(root)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("VERDICTSLOT1 a running global job does not block a remote-verdict job, and still fills its own slot", async () => {
	const root = setup();
	const holder = hold(root, "local", undefined);
	try {
		await waitForHolder(root, "local");
		await expectAdmission(root, "verdict", "remote-verdict");
		// Quiet control: the global slot is genuinely occupied for another global job.
		await expectAdmission(root, "other-local", undefined, "all 1 heavy-work slot is occupied");
	} finally {
		writeFileSync(join(root, "release"), "go");
		expect((await holder).rc).toBe(0);
	}
	expect(jobs(root)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);
