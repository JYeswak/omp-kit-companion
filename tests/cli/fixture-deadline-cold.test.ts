import { expect, test } from "bun:test";
import type * as FixtureProcess from "./fixture-process.ts";

// TESTDEADLINE1: a shard registers its first files while the 1-minute load average is still low, then runs
// them under the full load of the files started after. The factor must come from the shard's declared
// concurrency, not only from that lagging reading. plant-parent.sh points FIXTURE_PROCESS_MODULE at the
// parent's fixture-process.ts to show this test fails without the change.
const fixtureModule = process.env.FIXTURE_PROCESS_MODULE ?? "./fixture-process.ts";

async function withEnv<T>(env: Record<string, string | undefined>, body: (m: typeof FixtureProcess) => T): Promise<T> {
	const saved: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(env)) {
		saved[key] = process.env[key];
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
	try { return await body(await import(fixtureModule)); }
	finally {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key]; else process.env[key] = value;
		}
	}
}

test("declared shard workers widen the factor while the load average is still cold", async () => {
	await withEnv({ OMP_KIT_TEST_WORKERS: "3", OMP_KIT_LOAD_OVERRIDE: "0.3/4" }, m => {
		expect(m.fixtureLoad().factor).toBeGreaterThanOrEqual(3);
		expect(m.fixtureDeadlineS(10)).toBeGreaterThanOrEqual(30);
	});
});

test("the widened factor stays inside the 1..4 clamp", async () => {
	await withEnv({ OMP_KIT_TEST_WORKERS: "64", OMP_KIT_LOAD_OVERRIDE: "0.3/4" }, m => {
		expect(m.fixtureLoad().factor).toBe(4);
	});
	await withEnv({ OMP_KIT_TEST_WORKERS: "1", OMP_KIT_LOAD_OVERRIDE: "0.3/64" }, m => {
		expect(m.fixtureLoad().factor).toBe(1);
	});
});

test("a hot load average still widens the factor without declared workers", async () => {
	await withEnv({ OMP_KIT_TEST_WORKERS: undefined, OMP_KIT_LOAD_OVERRIDE: "2/4" }, m => {
		expect(m.fixtureLoad().factor).toBe(2);
	});
});

test("quiet host keeps factor 1 and reports the pinned override verbatim", async () => {
	await withEnv({ OMP_KIT_TEST_WORKERS: undefined, OMP_KIT_LOAD_OVERRIDE: "0.1/32" }, m => {
		expect(m.fixtureLoad()).toMatchObject({ load1: 0.1, ncpu: 32, factor: 1, workers: "unreported" });
		expect(m.fixtureDeadlineS(10)).toBe(10);
	});
	// The override names both inputs; no host reports 4096 cores, so the parent's ignoring it is visible.
	await withEnv({ OMP_KIT_TEST_WORKERS: undefined, OMP_KIT_LOAD_OVERRIDE: "0.1/4096" }, m => {
		expect(m.fixtureLoad()).toMatchObject({ load1: 0.1, ncpu: 4096, factor: 1 });
	});
});
