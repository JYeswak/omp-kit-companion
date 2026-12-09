// Affected-test source dependencies: src/kitlib/machine.ts
// Every bound in omp-kit must fit the host it runs on (how-we-work §6, J-2026-12-09-10). These cases pin the
// three properties that make that true: a value derived from facts, a printable basis, and an override that
// the caller can see was used.
import { expect, test } from "bun:test";
import { machineBounds } from "../../src/kitlib/machine.ts";

test("the bounds report the machine they were read from", () => {
	const bounds = machineBounds();
	expect(bounds.cores).toBeGreaterThanOrEqual(1);
	expect(bounds.load1).toBeGreaterThanOrEqual(0);
	const deadline = bounds.deadlineSeconds(30);
	expect(deadline.value).toBeGreaterThanOrEqual(30);
	expect(deadline.basis.length).toBeGreaterThan(0);
	expect(deadline.fallback).toBe(false);
});

test("a deadline never drops below its base and never exceeds its cap", () => {
	const bounds = machineBounds();
	const base = bounds.deadlineSeconds(30, 300);
	expect(base.value).toBeGreaterThanOrEqual(30);
	expect(base.value).toBeLessThanOrEqual(300);
	const small = bounds.deadlineSeconds(5, 10);
	expect(small.value).toBeGreaterThanOrEqual(5);
	expect(small.value).toBeLessThanOrEqual(10);
});

test("concurrency stays between the floor and the cap on any machine", () => {
	const bounds = machineBounds();
	const value = bounds.concurrency(2, 8).value;
	expect(value).toBeGreaterThanOrEqual(2);
	expect(value).toBeLessThanOrEqual(8);
});

test("planted negative: an override that is not a positive number is ignored, and says so", () => {
	const previousDeadline = process.env["OMP_KIT_DEADLINE_S"];
	const previousConcurrency = process.env["OMP_KIT_CONCURRENCY"];
	process.env["OMP_KIT_DEADLINE_S"] = "banana";
	process.env["OMP_KIT_CONCURRENCY"] = "-3";
	try {
		const bounds = machineBounds();
		expect(bounds.deadlineSeconds(30).basis).not.toContain("override");
		expect(bounds.concurrency().basis).not.toContain("override");
	} finally {
		if (previousDeadline === undefined) delete process.env["OMP_KIT_DEADLINE_S"];
		else process.env["OMP_KIT_DEADLINE_S"] = previousDeadline;
		if (previousConcurrency === undefined) delete process.env["OMP_KIT_CONCURRENCY"];
		else process.env["OMP_KIT_CONCURRENCY"] = previousConcurrency;
	}
});

test("an override that is a positive number wins and the basis names the variable", () => {
	const previous = process.env["OMP_KIT_DEADLINE_S"];
	process.env["OMP_KIT_DEADLINE_S"] = "7";
	try {
		const deadline = machineBounds().deadlineSeconds(30);
		expect(deadline.value).toBe(7);
		expect(deadline.basis).toContain("OMP_KIT_DEADLINE_S");
	} finally {
		if (previous === undefined) delete process.env["OMP_KIT_DEADLINE_S"];
		else process.env["OMP_KIT_DEADLINE_S"] = previous;
	}
});
