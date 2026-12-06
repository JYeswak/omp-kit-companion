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

/** A job that runs `true` if admitted at once and otherwise returns 75 without queueing. */
async function attempt(root: string, label: string, lane?: string): Promise<number> {
	const result = await runFixtureAsync(driverArgs(root, label, lane, true, [process.execPath, "-e", "0"]), {
		cwd: root, env: driverEnv(root, label), floor_s: 60, label: `heavy attempt ${label}`,
	});
	return result.rc ?? -1;
}

async function until(predicate: () => boolean): Promise<void> {
	const deadline = Date.now() + fixtureDeadlineS(20) * 1000;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("heavy remote lane barrier timed out");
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
		await until(() => existsSync(join(root, "verdict.running")));
		expect(jobs(root)).toEqual([expect.objectContaining({ label: "verdict", lane: "remote-verdict", state: "running" })]);
		// The one global slot is free: a global job is admitted although the lane holder is running.
		expect(await attempt(root, "local-gate")).toBe(0);
		// The lane has one slot: a second remote-verdict job is deferred, not admitted beside the first.
		expect(await attempt(root, "second-verdict", "remote-verdict")).toBe(EX_TEMPFAIL);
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
		await until(() => existsSync(join(root, "local.running")));
		expect(await attempt(root, "verdict", "remote-verdict")).toBe(0);
		// Quiet control: the global slot is genuinely occupied for another global job.
		expect(await attempt(root, "other-local")).toBe(EX_TEMPFAIL);
	} finally {
		writeFileSync(join(root, "release"), "go");
		expect((await holder).rc).toBe(0);
	}
	expect(jobs(root)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);
