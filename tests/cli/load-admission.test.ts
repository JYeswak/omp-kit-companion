import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import process from "node:process";
import { censusLoad, parsePsSnapshot } from "../../src/load-doctor.ts";
import { fixture, configure, heavyEnv, invoke, forgeHealthyStatfs, seedJob } from "./heavy-fixtures.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { incarnationSync } from "../../src/kitlib/proc.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
afterAll(cleanupAllOwnedTmp);

// Every heavy CLI spawn warms several MB of bun cache under XDG_CACHE_HOME.
// Share one cache home across this file's fixtures so per-fixture cleanup stays
// small; the cache itself is content-addressed and safe to reuse.
let sharedCacheHome: string | undefined;
function cacheEnv(): Record<string, string> {
	if (sharedCacheHome === undefined) sharedCacheHome = join(fixture(), "cache");
	return { XDG_CACHE_HOME: sharedCacheHome };
}

test("census names leftover owners, zombie parents and aged per-session MCP candidates", () => {
	const old = "Thu Nov  5 00:00:00 2026";
	const now = new Date("2026-11-06T12:00:00Z");
	const processes = parsePsSnapshot([
		`10 1 1 100 ${old} S omp --profile codex`,
		`20 10 80 100 ${old} S mathlas-mcp`,
		`30 1 50 100 ${old} S python3 loop_sentinel.py --apply`,
		`31 30 0 0 ${old} Z <defunct>`,
		`42 1 90 100 ${old} T bun test grader`,
		`50 1 5 100 ${old} S foreign-service`,
		`60 1 1 100 ${old} S omp-kit service run load-watch`,
		`70 1 1 100 ${old} S omp --resume /fixture/old-session.jsonl --profile codex`,
		`71 70 2 100 ${old} S sympy-mcp`,
	].join("\n"), true);
	const report = censusLoad({ processes, panes: [{ session: "old-seat", pane: "old-seat 0.1", pid: 10 }], jobs: [], now, machine: { load1: 20, ncpu: 4 } });
	expect(report.processes.find(p => p.pid === 20)).toMatchObject({ owner: "old-seat 0.1", cause_class: "aged-session-mcp", elapsed_s: expect.any(Number) });
	expect(report.processes.find(p => p.pid === 30)).toMatchObject({ owner: "com.omp-kit.loop-sentinel", cause_class: "unreaped-children", zombie_children: 1 });
	expect(report.processes.find(p => p.pid === 42)).toMatchObject({ cause_class: "suspended-work", command: "bun test grader" });
	expect(report.processes.find(p => p.pid === 50)).toMatchObject({ owner: "unattributed", cause_class: "active" });
	expect(report.processes.find(p => p.pid === 60)).toMatchObject({ owner: "com.omp-kit.load-watch", cause_class: "over-budget" });
	expect(report.processes.find(p => p.pid === 71)).toMatchObject({ owner: "session=/fixture/old-session.jsonl", cause_class: "aged-session-mcp" });
	expect(report.cause_classes).toContain("leftover-process");
});

test("an occupied slot at high load diagnoses before deferring; the same load admits with a free slot", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const jobs = await seedJob(root, { id: "measurement-holder" });
	const marker = join(root, "measured");
	const serviceMarker = "opaque-service-owner-marker-7f2c";
	const bin = join(root, "ps-bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "ps"), `#!/bin/sh
case "$1:$2" in
  '-axo:pid=,ppid=,%cpu=,rss=,lstart=,stat=,command=')
    PATH=/usr/bin:/bin ps "$@"
    printf '30000 1 99.0 1024 Mon Jan  1 00:00:00 2000 Z omp-kit service run ${serviceMarker}\\n'
    ;;
  *) PATH=/usr/bin:/bin exec ps "$@" ;;
esac
`, { mode: 0o755 });
	const args = ["heavy", "--no-wait", "--label", "measurement", "--", process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(marker)}, 'measured')`];
	const refused = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: "100000", ...cacheEnv(), PATH: `${bin}:${heavyEnv(root).PATH}` });
	expect(refused.code, refused.stderr).toBe(75);
	expect(refused.stderr).toContain("LOAD_DIAGNOSIS");
	expect(refused.stderr).toContain("RESOURCE_DEFERRED: all 1 heavy-work slot is occupied");
	expect(refused.stderr).toContain('"pid":');
	expect(refused.stderr).toContain('"owner_kind":');
	expect(refused.stderr).not.toContain('"command":');
	expect(refused.stderr).not.toContain('"cwd":');
	const consumers = refused.stderr.split("\n").filter(line => line.startsWith("LOAD_CONSUMER ")).map(line => JSON.parse(line.slice("LOAD_CONSUMER ".length)));
	expect(consumers.length).toBeGreaterThan(0);
	const safeOwner = /^(?:cron|kit-job(?::[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?|service|(?:claude|codex|gemini|grok|omp|shell)(?:@[%A-Za-z0-9._:@-]{1,32})?|pane:[%A-Za-z0-9._:@-]{1,32}|unattributed|session|other)$/;
	expect(consumers.every(row => safeOwner.test(row.owner))).toBe(true);
	expect(consumers.some(row => row.owner === "service")).toBe(true);
	expect(refused.stderr).not.toContain(serviceMarker);
	expect(existsSync(marker)).toBe(false);
	expect(refused.stderr.indexOf("LOAD_DIAGNOSIS")).toBeLessThan(refused.stderr.indexOf("RESOURCE_DEFERRED"));
	const census = JSON.parse(readFileSync(join(root, "state/omp-kit/load/census.json"), "utf8"));
	expect(census.machine.load1).toBe(100000);
	expect(census.processes).toContainEqual(expect.objectContaining({ command: expect.any(String), owner: expect.any(String) }));
	expect(census.processes).toContainEqual(expect.objectContaining({ owner: `com.omp-kit.${serviceMarker}`, command: expect.stringContaining(serviceMarker) }));
	unlinkSync(join(jobs, "measurement-holder.json"));
	const admitted = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: "100000", ...cacheEnv() });
	expect(admitted.code, admitted.stderr).toBe(0);
	expect(readFileSync(marker, "utf8")).toBe("measured");
}, fixtureDeadlineS(60) * 1000);

test("load never selects a signal: an expired owned row and a reused pid both survive a blocked slot", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const launch = async () => {
		const ready = Promise.withResolvers<number>();
		const controller = new AbortController();
		// Integration child needs an idle event-loop handle until the real SIGTERM; this timer never synchronizes the test.
		const exited = run([process.execPath, "-e", "console.log(process.pid);setInterval(() => {}, 1000)"], {
			deadline_s: fixtureDeadlineS(60), signal: controller.signal,
			on_output: (stream, bytes) => { if (stream === "stdout") ready.resolve(Number(new TextDecoder().decode(bytes).trim())); },
		});
		const pid = await Promise.race([ready.promise, exited.then(() => { throw new Error("child exited before pid"); })]);
		return { pid, exited, controller };
	};
	const expired = await launch();
	const foreign = await launch();
	try {
		const start = incarnationSync(expired.pid)!.start;
		const dir = await seedJob(root, { id: "expired", pid: expired.pid, process_start: start });
		const path = join(dir, "expired.json");
		const privateLabel = "private-load-label";
		writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), label: privateLabel, max_runtime_s: 1 }));
		await seedJob(root, { id: "reused", pid: foreign.pid, process_start: "Thu Jan 1 00:00:00 1970" });
		// NOLOADGATE1: the load sample is reported only. Neither the quiet nor the
		// busy sample stops any process; the occupied slot still refuses.
		for (const sample of ["0", "100000"]) {
			const result = await invoke(root, ["heavy", "--no-wait", "--", "true"], { OMP_KIT_HEAVY_FAKE_LOAD1: sample, ...cacheEnv() });
			expect(result.code, result.stderr).toBe(75);
			expect(result.stderr).toContain("RESOURCE_DEFERRED: all 1 heavy-work slot is occupied");
			expect(result.stderr).toContain("LOAD_DIAGNOSIS");
			expect(result.stderr).not.toContain("LOAD_ACTION stopped-expired-kit-job");
			expect(result.stderr).not.toContain(privateLabel);
		}
		expect(incarnationSync(expired.pid)).not.toBeNull();
		expect(incarnationSync(foreign.pid)).not.toBeNull();
	} finally {
		expired.controller.abort();
		foreign.controller.abort();
		await Promise.allSettled([expired.exited, foreign.exited]);
	}
}, fixtureDeadlineS(60) * 1000);

test("a free slot starts measurement even when the OS supplies no load sample", async () => {
	const root = fixture();
	configure(root, { slots: 2 });
	const preload = join(root, "load-unavailable.ts");
	writeFileSync(preload, `import ${JSON.stringify(forgeHealthyStatfs)};
import { mock } from 'bun:test';
import * as os from 'node:os';
mock.module('node:os', () => ({ ...os, loadavg: () => [] }));
`);
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "measurement", "--", "echo", "MEASUREMENT_RAN"], { OMP_KIT_HEAVY_FAKE_LOAD1: "", ...cacheEnv() }, { preload });
	expect(result.code, result.stderr).toBe(0);
	expect(result.stdout).toBe("MEASUREMENT_RAN\n");
	expect(existsSync(join(root, "state/omp-kit/load/census.json"))).toBe(false);
}, fixtureDeadlineS(60) * 1000);

test("HEAVYLOGBOUND1: matching job owner ids are allowlisted UUID or generic kit-job", async () => {
	const runJobOwner = async (id: string) => {
		const root = fixture();
		configure(root, { slots: 1 });
		const jobs = await seedJob(root, { id: "seed-template" });
		const file = join(jobs, "seed-template.json");
		const base = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify({ ...base, id }), { mode: 0o600 });
		const marker = "private-job-marker";
		const bin = join(root, "ps-bin");
		mkdirSync(bin);
		const snapshot = `${process.pid} 1 1.0 1024 ${base.process_start} Z /bin/cron ${marker}\n`;
		writeFileSync(join(bin, "ps"), `#!/bin/sh
case "$1:$2" in
  '-axo:pid=,ppid=,%cpu=,rss=,lstart=,stat=,command=') cat <<'SYNTHETIC_PS'
${snapshot}SYNTHETIC_PS
    ;;
  *) PATH=/usr/bin:/bin exec ps "$@" ;;
esac
`, { mode: 0o755 });
		const startMarker = join(root, "should-not-start");
		const result = await invoke(root, ["heavy", "--no-wait", "--label", "summary", "--", "sh", "-c", `printf ran > '${startMarker}'`],
			{ OMP_KIT_HEAVY_FAKE_LOAD1: "9999", PATH: `${bin}:${heavyEnv(root).PATH}` });
		expect(result.code, result.stderr).toBe(75);
		expect(existsSync(startMarker)).toBe(false);
		const consumers = result.stderr.split("\n").filter(line => line.startsWith("LOAD_CONSUMER "));
		expect(consumers.length).toBeGreaterThan(0);
		const rendered = consumers.map(line => JSON.parse(line.slice("LOAD_CONSUMER ".length)));
		const census = JSON.parse(readFileSync(join(root, "state", "omp-kit", "load", "census.json"), "utf8"));
		return { result, rendered, census, marker };
	};
	const validId = "11111111-1111-4111-8111-111111111111";
	const valid = await runJobOwner(validId);
	expect(valid.rendered[0].owner).toBe(`kit-job:${validId}`);
	expect(valid.result.stderr).not.toContain(valid.marker);
	expect(valid.census.processes[0].job_id).toBe(validId);
	const malformedId = "local note/record";
	const malformed = await runJobOwner(malformedId);
	expect(malformed.rendered[0].owner).toBe("kit-job");
	expect(malformed.result.stderr).not.toContain(malformedId);
	expect(malformed.result.stderr).not.toContain(malformed.marker);
	expect(malformed.census.processes[0].job_id).toBe(malformedId);
}, fixtureDeadlineS(30) * 1000);
