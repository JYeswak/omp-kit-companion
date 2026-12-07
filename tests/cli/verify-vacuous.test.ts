import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// VACUOUSBOX1 (ompkit-3eprr). VERIFY_MODULE lets the planted-parent box load the parent's src/verify.ts.
const { judge, judgeReplay } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts");

const fixture = (name: string) => readFileSync(new URL(`../fixtures/vacuous/${name}`, import.meta.url), "utf8");
const done = { rc: 0, timed_out: false, killed: false, truncated: false, total_truncated: false };
const bunAllSkipped = fixture("bun-all-skipped.txt");
const vitestAllSkipped = fixture("vitest-all-skipped.txt");

test("a box whose runner ran no test is refused as VACUOUS_PASS by judge and judgeReplay", () => {
	for (const [out, line] of [[bunAllSkipped, "0 pass"], [vitestAllSkipped, "Tests  1517 skipped (1517)"]] as const) {
		const direct = judge("rc 0", 0, out);
		expect(direct.pass).toBe(false);
		expect(direct.detail).toBe(`VACUOUS_PASS: ${line}`);
		const replayed = judgeReplay("rc 0", done, out);
		expect(replayed.pass).toBe(false);
		expect(replayed.detail.startsWith("VACUOUS_PASS")).toBe(true);
	}
});

test("a run that executed tests still passes", () => {
	const bunOne = "bun test v1.4.5\n\n 1 pass\n 0 fail\nRan 1 test across 1 file. [9.00ms]\n";
	const bunTen = "bun test v1.4.5\n\n 10 pass\n 0 fail\nRan 10 tests across 1 file. [9.00ms]\n";
	const vitestThree = " RUN  v5.1.2 /x\n\n Test Files  1 passed (1)\n      Tests  3 passed (3)\n";
	const vitestMixed = "      Tests  3 passed | 2 skipped (5)\n";
	for (const out of [bunOne, bunTen, vitestThree, vitestMixed]) {
		expect(judge("rc 0", 0, out).pass).toBe(true);
		expect(judgeReplay("rc 0", done, out).pass).toBe(true);
	}
});

test("a failing run is not vacuous: a planted-failure box expecting its failure still passes", () => {
	const bunFailed = "bun test v1.4.5\n\n 0 pass\n 1 fail\n 1 error\nRan 1 test across 1 file.\n";
	expect(judge("rc 1", 1, bunFailed).pass).toBe(true);
	expect(judge("1 fail", 1, bunFailed).pass).toBe(true);
	const vitestFailed = "      Tests  1 failed | 4 skipped (5)\n";
	expect(judge("rc 1", 1, vitestFailed).pass).toBe(true);
});

test("a box whose expectation is not met keeps its own detail, not a vacuous one", () => {
	const verdict = judge("rc 1", 0, bunAllSkipped);
	expect(verdict.pass).toBe(false);
	expect(verdict.detail).toBe("rc 0, expected 1");
});
