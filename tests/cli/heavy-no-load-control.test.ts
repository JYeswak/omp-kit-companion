import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { countingSbh, fixture, configure, heavyEnv, invoke, seedJob } from "./heavy-fixtures.ts";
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

test("heavy load-invariant control: ordinary and release admit at 0, 200 and absent", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	for (const priority of [undefined, "release"]) {
		for (const sample of ["0", "200", ""]) {
			const marker = join(root, `ran-${priority ?? "ordinary"}-${sample === "" ? "absent" : sample}`);
			const args = ["heavy", "--no-wait", "--label", "marker",
				...(priority === undefined ? [] : ["--priority", priority]),
				"--", "sh", "-c", `printf ran > '${marker}'`];
			const result = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: sample, ...cacheEnv() });
			expect(result.code, result.stderr).toBe(0);
			expect(readFileSync(marker, "utf8")).toBe("ran");
		}
	}
}, fixtureDeadlineS(60) * 1000);

test("heavy load-invariant control: expired owned row and reused pid are never signalled", async () => {
	const launch = async () => {
		const ready = Promise.withResolvers<number>();
		const controller = new AbortController();
		// Integration child needs an idle event-loop handle until abort; this timer never synchronizes the test.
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
		const root = fixture();
		configure(root, { slots: 1, max_wait_s: 3 });
		const start = incarnationSync(expired.pid)!.start;
		const dir = await seedJob(root, { id: "owned", pid: expired.pid, process_start: start });
		const path = join(dir, "owned.json");
		writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), max_runtime_s: 1 }));
		await seedJob(root, { id: "reused", pid: foreign.pid, process_start: "Thu Jan 1 00:00:00 1970" });
		for (const sample of ["0", "200"]) {
			const result = await invoke(root, ["heavy", "--no-wait", "--", "true"], { OMP_KIT_HEAVY_FAKE_LOAD1: sample, ...cacheEnv() });
			expect(result.code, result.stderr).toBe(75);
			expect(result.stderr).toContain("RESOURCE_DEFERRED: all 1 heavy-work slot is occupied");
			expect(result.stderr).toContain("LOAD_DIAGNOSIS");
			expect(result.stderr).not.toContain("LOAD_ACTION stopped-expired-kit-job");
		}
		expect(incarnationSync(expired.pid)).not.toBeNull();
		expect(incarnationSync(foreign.pid)).not.toBeNull();
	} finally {
		expired.controller.abort();
		foreign.controller.abort();
		await Promise.allSettled([expired.exited, foreign.exited]);
	}
}, fixtureDeadlineS(60) * 1000);

test("heavy load-invariant control: occupied slot and disk pressure still refuse", async () => {
	const root = fixture();
	for (const sample of ["0", "200"]) {
		configure(root, { slots: 1, disk_observer: "sbh" });
		const bin = countingSbh(root, 1);
		const pressureMarker = join(root, `disk-ran-${sample}`);
		const denied = await invoke(root, ["heavy", "--no-wait", "--label", "disk-recheck", "--", "sh", "-c", `printf ran > '${pressureMarker}'`],
			{ OMP_KIT_HEAVY_FAKE_LOAD1: sample, PATH: `${bin}:${heavyEnv(root).PATH}`, ...cacheEnv() });
		expect(denied.code, denied.stderr).toBe(75);
		expect(existsSync(pressureMarker)).toBe(false);
	}
	configure(root, { slots: 1 });
	await seedJob(root, { id: "holder" });
	for (const sample of ["0", "200"]) {
		const marker = join(root, `slot-ran-${sample}`);
		const refused = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", `printf ran > '${marker}'`],
			{ OMP_KIT_HEAVY_FAKE_LOAD1: sample, ...cacheEnv() });
		expect(refused.code, refused.stderr).toBe(75);
		expect(refused.stderr).toContain("RESOURCE_DEFERRED: all 1 heavy-work slot is occupied");
		expect(existsSync(marker)).toBe(false);
	}
}, fixtureDeadlineS(60) * 1000);
