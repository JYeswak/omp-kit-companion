import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { configure, fixture, forgeHealthyStatfs, heavyEnv, seedJob } from "./heavy-fixtures.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const heavyModule = resolve(import.meta.dir, "../../src/heavy.ts");
const deadline = fixtureDeadlineS(30) * 1_000;

afterAll(cleanupAllOwnedTmp);

async function runProbe(root: string, load1: number, priority?: "release") {
	const script = `import { runHeavy } from ${JSON.stringify(heavyModule)};
		process.exitCode = await runHeavy(["sh", "-c", "printf admitted"], ${JSON.stringify({ noWait: true, priority })});`;
	const result = await runFixtureAsync([process.execPath, "--preload", forgeHealthyStatfs, "--eval", script], {
		cwd: root, env: heavyEnv(root, { OMP_KIT_HEAVY_FAKE_LOAD1: String(load1), OMP_KIT_HEAVY_MAX_WAIT_S: "" }),
		floor_s: 30, label: "release-priority scheduler fixture",
	});
	const output = new TextDecoder().decode(result.stdout);
	return { code: result.rc, timeout: result.timed_out, ran: output.includes("admitted"), stderr: new TextDecoder().decode(result.stderr) };
}

test("RELPRIORITY1 admits a release below its ceiling and refuses it at the ceiling", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const allowed = await runProbe(root, 100, "release");
	expect(allowed).toMatchObject({ code: 0, timeout: false, ran: true });
	for (const load1 of [120, 125]) {
		const refused = await runProbe(root, load1, "release");
		expect(refused).toMatchObject({ code: 75, timeout: false, ran: false, stderr: expect.stringContaining("release ceiling 120.00") });
	}
}, deadline);

test("RELPRIORITY1 keeps the ordinary machine load ceiling", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const result = await runProbe(root, Math.max(100, cpus().length * 2.5 + 1));
	expect(result).toMatchObject({ code: 75, timeout: false, ran: false });
	expect(result.stderr).toContain("LOAD1");
}, deadline);

test("RELPRIORITY1 takes the free slot ahead of older normal waiters without widening capacity", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	await seedJob(root, { id: "earlier-1", state: "queued" });
	await seedJob(root, { id: "earlier-2", state: "queued" });
	const ordinary = await runProbe(root, 0.5);
	expect(ordinary).toMatchObject({ code: 75, timeout: false, ran: false });
	const release = await runProbe(root, 0.5, "release");
	expect(release).toMatchObject({ code: 0, timeout: false, ran: true });
	await seedJob(root, { id: "running", state: "running" });
	const occupied = await runProbe(root, 0.5, "release");
	expect(occupied).toMatchObject({ code: 75, timeout: false, ran: false, stderr: expect.stringContaining("all 1 heavy-work slot") });
}, deadline);

test("RELPRIORITY1 a release above its configured ceiling cannot block an eligible ordinary job", async () => {
	const root = fixture();
	configure(root, { slots: 1, release_load1_max: 1 });
	const jobs = await seedJob(root, { id: "release-first", state: "queued" });
	const row = join(jobs, "release-first.json");
	const release = JSON.parse(readFileSync(row, "utf8"));
	writeFileSync(row, JSON.stringify({ ...release, priority: "release" }));
	const ordinary = await runProbe(root, 2);
	expect(ordinary).toMatchObject({ code: 0, timeout: false, ran: true });
	const refused = await runProbe(root, 2, "release");
	expect(refused).toMatchObject({ code: 75, timeout: false, ran: false, stderr: expect.stringContaining("release ceiling 1.00") });
}, deadline);
