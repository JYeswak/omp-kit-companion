import type { BunFile } from "bun";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// WATCHBLIND1 (ompkit-1ra0d.239.5): the seam is the census entry point load-doctor exports
// for the watcher (service.ts runLoadWatch imports it relatively), so plant-parent can replay
// these cases against the parent load-doctor.
const LOADDOCTOR_MODULE = process.env.LOADDOCTOR_MODULE ?? "../../src/load-doctor.ts";
const { censusLoad, sampleLoadWatch, writeCensus } = await import(LOADDOCTOR_MODULE);

const PID = 3456;
const sample = `${PID} 1 4.0 64 Thu Nov 19 13:30:00 2026 S omp --profile codex`;
const pane = `fixture|0.1|${PID}|/fixture/checkout`;
const stall = "exec /bin/sleep 3600";

/** One watcher pass: sample through load-doctor, then persist the census row. */
async function loadWatchPass(root: string, deadlineS: number): Promise<void> {
	if (typeof sampleLoadWatch === "function") writeCensus(root, await sampleLoadWatch(root, deadlineS));
	else writeCensus(root, censusLoad({ stateRoot: root }));
}

async function withProbes(overrides: Record<string, string>, verify: (root: string, census: BunFile) => Promise<void>) {
	const fixture = ownedTmp("load-watch-fixture");
	const bin = join(fixture.path, "bin");
	const oldPath = process.env.PATH;
	try {
		mkdirSync(bin);
		const probes = {
			ps: `printf '%s\\n' '${sample}'`, tmux: `printf '%s\\n' '${pane}'`,
			top: "printf 'CPU usage: 7.0%% user, 2.0%% sys, 91.0%% idle\\n'",
			memory_pressure: "printf 'System-wide memory free percentage: 72%%\\n'",
			iostat: "printf '4 8 12\\n'",
			tern: "exit 1",
			...overrides,
		};
		for (const [name, script] of Object.entries(probes)) writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
		process.env.PATH = `${bin}${oldPath ? `:${oldPath}` : ":/usr/bin:/bin"}`;
		const state = join(fixture.path, "state");
		await verify(state, Bun.file(join(state, "census.jsonl")));
	} finally {
		if (oldPath === undefined) delete process.env.PATH;
		else process.env.PATH = oldPath;
		fixture.cleanup();
	}
}

test("mount cwd probe that never returns still leaves a bounded census with observed CPU data", async () => {
	await withProbes({ tmux: stall }, async (root, census) => {
		const deadlineS = fixtureDeadlineS(0.4);
		await loadWatchPass(root, deadlineS);
		const row = await census.json();
		expect(row.mount_probe).toEqual({ status: "UNKNOWN", reason: "timeout" });
		expect(row.processes).toContainEqual(expect.objectContaining({ pid: PID, cpu_pct: 4 }));
		expect(row.machine.cpu_idle_pct).toBe(91);
	});
}, fixtureDeadlineS(16) * 1000);

test("healthy mount attribution retains the current pane's repository in the census", async () => {
	await withProbes({}, async (root, census) => {
		await loadWatchPass(root, fixtureDeadlineS(1));
		const row = await census.json();
		expect(row.mount_probe).toEqual({ status: "OBSERVED", reason: null });
		expect(row.consumers).toContainEqual(expect.objectContaining({ pane: "fixture 0.1", repo: "/fixture/checkout", pids: [PID] }));
	});
}, fixtureDeadlineS(8) * 1000);

test("mount census never reaps a job when the process snapshot is unavailable", async () => {
	await withProbes({ ps: stall }, async (root, census) => {
		const jobs = join(root, "jobs");
		mkdirSync(jobs, { recursive: true });
		const record = join(jobs, "pending.json");
		writeFileSync(record, JSON.stringify({ id: "pending", pid: PID, label: "pending", repo: "/fixture/checkout", cwd: "/fixture/checkout", agent: "codex", tmux_pane: "", state: "running" }));
		await loadWatchPass(root, fixtureDeadlineS(0.4));
		const row = await census.json();
		expect(row.unavailable_probes).toContain("ps");
		expect(row.heavy_jobs).toContainEqual(expect.objectContaining({ id: "pending", pid: PID }));
		expect(row.stale_jobs_reaped).toEqual([]);
		expect(existsSync(record)).toBe(true);
	});
}, fixtureDeadlineS(16) * 1000);
