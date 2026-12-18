// Coverage: scripts/fresh-gate.sh (judge_budget 180 s load-aware ceiling).
import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { gate, runProbe, saveFixture } from "./fresh-gate.helpers.ts";

const source = readFileSync(gate, "utf8");

function probe(body: string) {
	const fx = saveFixture(0, { slots: 8, max_wait_s: 1 });
	try {
		return runProbe(fx, source, body);
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}

test("LOADDEADLINE1 control: a quiet host keeps the fixed 180 s wall ceiling", () => {
	// judged = 200 - 10 - 5 = 185 >= 180 with load1 1 on 32 cpus: the wall overage is work, not queue.
	const result = probe(`FRESH_GATE_LOAD_START='[1.0, 1.0, 1.0]' FRESH_GATE_LOAD_END='[1.0, 1.0, 1.0]' FRESH_GATE_TEST_NCPU=32 judge_budget 200 10 5`);
	expect(result.code).toBe(1);
	expect(result.out).toContain("exceeds 180s");
	expect(result.out).toContain("judged_basis=wall");
}, fixtureDeadlineS(30) * 1000);

test("LOADDEADLINE1 planted: the 2026-12-18 load-inflated wall is GREEN by compute-equivalent time", () => {
	// Incident replay: candidate ac2d116c62 ran 377 tests GREEN in 531 s of wall under
	// load1 63.5-82.2 and was refused for the wall overage alone. judged = 531 - 300 - 0 = 231;
	// compute-equivalent = 231 * 32 / 63.9 = 115 < 180, so the same wall is GREEN once load is judged.
	const result = probe(`FRESH_GATE_LOAD_START='[63.5, 89.3, 89.7]' FRESH_GATE_LOAD_END='[64.3, 76.3, 82.2]' FRESH_GATE_TEST_NCPU=32 judge_budget 531 300 0`);
	expect(result.code).toBe(0);
	expect(result.out).toContain("FRESH-GATE: GREEN");
	expect(result.out).toContain("judged_basis=compute-equivalent");
	expect(result.out).toContain("load_start=[63.5, 89.3, 89.7]");
	expect(result.out).toContain("load_end=[64.3, 76.3, 82.2]");
}, fixtureDeadlineS(30) * 1000);

test("LOADDEADLINE1: a compute-equivalent overage still refuses", () => {
	// judged = 420 - 10 - 10 = 400; equivalent = 400 * 32 / 64 = 200 >= 180, so RED with the load basis.
	const result = probe(`FRESH_GATE_LOAD_START='[64.0, 64.0, 64.0]' FRESH_GATE_LOAD_END='[64.0, 64.0, 64.0]' FRESH_GATE_TEST_NCPU=32 judge_budget 420 10 10`);
	expect(result.code).toBe(1);
	expect(result.out).toContain("exceeds 180s");
	expect(result.out).toContain("judged_basis=compute-equivalent");
	expect(result.out).toContain("equivalent 200s");
}, fixtureDeadlineS(30) * 1000);

test("LOADDEADLINE1: wall under the ceiling stays GREEN and still records its basis and samples", () => {
	// judged = 60 - 5 - 5 = 50 < 180: no scaling needed, but the verdict still names what it judged.
	const result = probe(`FRESH_GATE_LOAD_START='[63.5, 89.3, 89.7]' FRESH_GATE_LOAD_END='[64.3, 76.3, 82.2]' FRESH_GATE_TEST_NCPU=32 judge_budget 60 5 5`);
	expect(result.code).toBe(0);
	expect(result.out).toContain("FRESH-GATE: GREEN");
	expect(result.out).toContain("judged_basis=wall");
	expect(result.out).toContain("load_start=[63.5, 89.3, 89.7]");
	expect(result.out).toContain("load_end=[64.3, 76.3, 82.2]");
}, fixtureDeadlineS(30) * 1000);

test("LOADDEADLINE1: the gate samples the end load at judgment and judges the recorded basis", () => {
	expect(source).toContain("gate_load_end=");
	expect(source).toContain("judged_basis");
});
