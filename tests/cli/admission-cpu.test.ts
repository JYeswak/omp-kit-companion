/**
 * ADMITFIX1 (ompkit-yqqzg, J-2026-12-17-08): heavy admission keys on measured
 * CPU saturation, not the macOS load1 thread count. Boxes:
 * [a] same load1 admits when the CPU is idle and refuses when saturated;
 * [b] the refusal names both readings and keeps exit 75 for saturation;
 * [c] load1 at or above the hard outer bound (3.75x cores) refuses even idle.
 * Each box carries its planted negative: a mutant that ignores either leg, or
 * that prints only load1, fails the box.
 */
import { afterEach, expect, test } from "bun:test";
import { cpus } from "node:os";
import { loadBlockReason, sampleCpuBusy, CPU_BUSY_FAKE_ENV, HEAVY_CPU_REFUSE_BUSY_FRAC, HEAVY_LOAD1_HARD_FACTOR } from "../../src/kitlib/load.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { configure, fixture, invoke } from "./heavy-fixtures.ts";

const NCPU = 32;
// The CLI end-to-end rows run on the host's real core count: a load above the old 2.5x
// bound but below the 3.75x hard bound admits when the pinned CPU leg is idle.
const HOST_NCPU = cpus().length;
// Strictly between the old 2.5x bound and the 3.75x hard bound: on a 1-core host
// ceil(2.5 + 1) = 4 would reach the hard bound, so clamp below floor(3.75*ncpu).
const ABOVE_OLD_BOUND = Math.min(Math.ceil(HOST_NCPU * 2.5 + 1), Math.floor(HOST_NCPU * 3.75));

afterEach(() => {
	delete process.env[CPU_BUSY_FAKE_ENV];
});

test("admission-load admits an idle host above the old 2.5x bound and refuses it saturated", () => {
	// Control: 100 on 32 cores is above the old 80 bound; an idle host admits.
	expect(loadBlockReason(100, NCPU, 0.3)).toBeNull();
	expect(loadBlockReason(80.01, NCPU, 0.1)).toBeNull();
	// Planted negative, both directions: the same load1 saturated refuses, so
	// the box cannot pass by admitting everything or by refusing everything.
	expect(loadBlockReason(100, NCPU, 0.9)).not.toBeNull();
	expect(loadBlockReason(100, NCPU, 0.9)).toContain("cpu");
	// A mutant that ignores the CPU leg and keeps the old 2.5x rule refuses the
	// first assertion; a mutant that drops every check admits the third.
});

test("admission-load heavy CLI end to end: idle admits, saturated defers 75", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 5 });
	const args = ["heavy", "--no-wait", "--label", "admission-cpu", "--", "true"];
	const admitted = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: String(ABOVE_OLD_BOUND), OMP_KIT_CPU_BUSY_FAKE: "0.1" });
	expect(admitted.code).toBe(0);
	const refused = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: String(ABOVE_OLD_BOUND), OMP_KIT_CPU_BUSY_FAKE: "0.95" });
	expect(refused.code).toBe(75);
	expect(refused.stderr).toContain("cpu");
	expect(refused.stderr).toContain(`load ${ABOVE_OLD_BOUND}`);
}, fixtureDeadlineS(60) * 1000);

test("admission-refusal-text exit 75 on genuine saturation names both readings", async () => {
	// [b] box-level proof: a genuinely saturated host (high CPU, load1 below
	// the hard bound) refuses with exit 75 and the refusal names both
	// readings. Planted negative: an exit-code change or a load1-only refusal
	// text fails the assertions below.
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 5 });
	const args = ["heavy", "--no-wait", "--label", "admission-refusal", "--", "true"];
	const refused = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: String(ABOVE_OLD_BOUND), OMP_KIT_CPU_BUSY_FAKE: "0.95" });
	expect(refused.code).toBe(75);
	expect(refused.stderr).toContain("cpu");
	expect(refused.stderr).toContain(`load ${ABOVE_OLD_BOUND}`);
	const admitted = await invoke(root, args, { OMP_KIT_HEAVY_FAKE_LOAD1: String(ABOVE_OLD_BOUND), OMP_KIT_CPU_BUSY_FAKE: "0.1" });
	expect(admitted.code).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("admission-refusal-text names both readings for each refusal kind", () => {
	const saturated = loadBlockReason(100, NCPU, 0.9)!;
	expect(saturated).toContain("cpu");
	expect(saturated).toContain("load 100");
	const hard = loadBlockReason(150, NCPU, 0.05)!;
	expect(hard).toContain("hard bound");
	expect(hard).toContain("load 150");
	expect(hard).toContain("cpu");
	const legacy = loadBlockReason(100, NCPU, Number.NaN)!;
	expect(legacy).toContain("cpu reading unavailable");
	expect(legacy).toContain("load 100");
	// Planted negative: a refusal that prints only load1 fails every
	// toContain("cpu") above.
});

test("admission-load hard bound refuses at or above 3.75x cores even with an idle CPU", () => {
	const hard = HEAVY_LOAD1_HARD_FACTOR * NCPU;
	expect(hard).toBe(120);
	expect(loadBlockReason(150, NCPU, 0.05)).not.toBeNull();
	expect(loadBlockReason(120, NCPU, 0.0)).not.toBeNull();
	expect(loadBlockReason(119.9, NCPU, 0.0)).toBeNull();
	// Planted negative: a mutant that drops the load1 leg and keys only on the
	// CPU admits 150/idle and fails the first two assertions.
});

test("admission-load CPU sampler honors the fake seam and returns a fraction live", () => {
	process.env[CPU_BUSY_FAKE_ENV] = "0.42";
	expect(sampleCpuBusy()).toBe(0.42);
	delete process.env[CPU_BUSY_FAKE_ENV];
	const live = sampleCpuBusy(50);
	expect(live).toBeGreaterThanOrEqual(0);
	expect(live).toBeLessThanOrEqual(1);
	expect(HEAVY_CPU_REFUSE_BUSY_FRAC).toBe(0.8);
});
