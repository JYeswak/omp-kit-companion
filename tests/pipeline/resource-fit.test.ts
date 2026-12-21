/**
 * RESOURCEFIT1 (ompkit-lvx48z.14 / C03a): reserve backing capacity before claim.
 *
 * The module under test is loaded through PIPELINE_MODULE for the planted box so the same
 * test can point runBeadPipeline at the parent commit's src/bead-pipeline.ts, where OS load1
 * alone still refuses a healthy measured H38 fixture.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import {
	capacityOwnerNotice,
	evaluateResourceFit,
	resourceFitAdmission,
	type DestinationFit,
	type MeasuredHost,
	type ResourceFitDecision,
} from "../../src/pipeline-resource-fit.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

const root = join(import.meta.dir, "../..");

const healthyHost: MeasuredHost = {
	cpu: { admittedCores: 32, usedCores: 4 },
	memory: { admittedBytes: 64 * 1024 ** 3, usedBytes: 2 * 1024 ** 3 },
	io: { admittedBytesPerSec: 1_000_000_000, usedBytesPerSec: 1_000_000 },
};

const roomy: DestinationFit = {
	path: "volume/local",
	freeBytes: 10_000,
	capacityBytes: 100_000,
	freeInodes: 100,
	totalInodes: 1_000,
};

const healthyEnv: Record<string, string> = {
	PIPELINE_MEASURED_CPU_BUDGET: "32",
	PIPELINE_MEASURED_CPU_USED: "4",
	PIPELINE_MEASURED_MEM_BUDGET: String(64 * 1024 ** 3),
	PIPELINE_MEASURED_MEM_USED: String(2 * 1024 ** 3),
	PIPELINE_MEASURED_IO_BUDGET: "1000000000",
	PIPELINE_MEASURED_IO_USED: "1000000",
};

const highLoad = { PIPELINE_FAKE_LOAD1: "120", PIPELINE_FAKE_NCPU: "32" };

const flags = (h: Harness, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

function ledgerOf(h: Harness, bead: string): { state: string; attempt: number; tokensTotal: number | null; events: string[]; shas: { candidate: string | null } } {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as { state: string; attempt: number; tokensTotal: number | null; events: string[]; shas: { candidate: string | null } };
}

function owned(decision: ResourceFitDecision): void {
	expect(decision.kind).not.toBe("admit");
	expect(decision.load.disposition).toBe("advisory");
	if (decision.kind === "defer") {
		expect(decision.ownedDeferral.owner).toBe("capacity-owner");
		expect(decision.ownedDeferral.spawns).toBe(0);
		expect(decision.ownedDeferral.claims).toBe(0);
		expect(decision.ownedDeferral.dueAttemptIntact).toBe(true);
		expect(decision.ownedDeferral.bookedLoss).toEqual({ tokens: 0, bytes: 0 });
	} else {
		expect(decision.ownedDeferral).toBeNull();
	}
}

test("conveyor resource_fit CONTROL", () => {
	const admitted = evaluateResourceFit({ need: { bytes: 500, inodes: 2 }, destination: roomy, load: { load1: 120, ncpu: 32 }, measured: healthyHost });
	expect(admitted).toMatchObject({ kind: "admit", via: "local", ownedDeferral: null });
	expect(admitted.load).toMatchObject({ disposition: "advisory", high: true, ratio: 3.75 });

	const temporary = evaluateResourceFit({ need: { bytes: 500 }, destination: { ...roomy, freeBytes: 10 }, load: { load1: 0.5, ncpu: 32 }, measured: healthyHost });
	expect(temporary).toMatchObject({ kind: "defer", code: "free-bytes", ownedDeferral: { owner: "capacity-owner" } });
	owned(temporary);

	const impossible = evaluateResourceFit({ need: { bytes: 5_000 }, destination: { ...roomy, capacityBytes: 1_000 }, load: { load1: 0.5, ncpu: 32 }, measured: healthyHost });
	expect(impossible).toMatchObject({ kind: "refuse", code: "impossible-bytes", ownedDeferral: null });
	owned(impossible);

	const remotePlacement = evaluateResourceFit({
		need: { bytes: 500 },
		destination: { ...roomy, freeBytes: 0 },
		load: { load1: 120, ncpu: 32 },
		measured: healthyHost,
		allowRemote: true,
		remote: { ...roomy, path: "volume/remote", reachable: true, writable: true },
	});
	expect(remotePlacement).toMatchObject({ kind: "admit", via: "remote", ownedDeferral: null });

	const unsafeRemote = evaluateResourceFit({
		need: { bytes: 500 },
		destination: { ...roomy, freeBytes: 0 },
		load: { load1: 120, ncpu: 32 },
		measured: healthyHost,
		allowRemote: true,
		remote: { ...roomy, path: "volume/remote", reachable: false, writable: true },
	});
	expect(unsafeRemote).toMatchObject({ kind: "defer", code: "free-bytes" });
	owned(unsafeRemote);

	expect([1, 2, 3, 4, 5, 6, 7].map(capacityOwnerNotice)).toEqual([true, false, false, true, false, false, true]);
});

test("conveyor resource_fit P_F24", () => {
	for (const load1 of [0.1, 120, 1_000]) {
		const decision = evaluateResourceFit({ need: { bytes: 500 }, destination: roomy, load: { load1, ncpu: 32 }, measured: healthyHost });
		expect(decision.kind).toBe("admit");
		expect(decision.load.disposition).toBe("advisory");
		expect(decision.load.high).toBe(load1 / 32 >= 2.5);
	}
	const cpu = evaluateResourceFit({ need: { bytes: 500 }, destination: roomy, load: { load1: 0.1, ncpu: 32 }, measured: { ...healthyHost, cpu: { admittedCores: 32, usedCores: 32 } } });
	expect(cpu).toMatchObject({ kind: "defer", code: "measured-cpu", ownedDeferral: { owner: "capacity-owner" } });
	owned(cpu);
	const memory = evaluateResourceFit({ need: { bytes: 500 }, destination: roomy, load: { load1: 0.1, ncpu: 32 }, measured: { ...healthyHost, memory: { admittedBytes: 64, usedBytes: 64 } } });
	expect(memory).toMatchObject({ kind: "defer", code: "measured-memory" });
	owned(memory);
	const io = evaluateResourceFit({ need: { bytes: 500 }, destination: roomy, load: { load1: 0.1, ncpu: 32 }, measured: { ...healthyHost, io: { admittedBytesPerSec: 100, usedBytesPerSec: 100 } } });
	expect(io).toMatchObject({ kind: "defer", code: "measured-io" });
	owned(io);
	const rescued = evaluateResourceFit({
		need: { bytes: 500 },
		destination: roomy,
		load: { load1: 120, ncpu: 32 },
		measured: { ...healthyHost, cpu: { admittedCores: 32, usedCores: 32 } },
		allowRemote: true,
		remote: { ...roomy, path: "volume/remote", reachable: true, writable: true },
	});
	expect(rescued).toMatchObject({ kind: "admit", via: "remote" });

	const base = { load1: 120, ncpu: 32, needBytes: 1, freeBytes: 1_000, capacityBytes: 10_000, destination: "volume/local" };
	expect(resourceFitAdmission({ ...base, env: healthyEnv })).toMatchObject({ admitted: true, code: "admit:ok", defer: false });
	expect(resourceFitAdmission({ ...base, env: {} })).toMatchObject({ admitted: false, code: "admit:load", defer: true });
});

test("conveyor resource_fit P_H08", () => {
	const base = { need: { bytes: 500, inodes: 5 }, destination: roomy, load: { load1: 0.5, ncpu: 32 }, measured: healthyHost };
	const cases: { name: string; input: Parameters<typeof evaluateResourceFit>[0]; kind: "defer" | "refuse"; code: string }[] = [
		{ name: "disk full", input: { ...base, destination: { ...roomy, freeBytes: 10 } }, kind: "defer", code: "free-bytes" },
		{ name: "ENOSPC", input: { ...base, temporaryFailure: "enospc" }, kind: "defer", code: "temporary-disk" },
		{ name: "inode exhaustion", input: { ...base, destination: { ...roomy, freeInodes: 1 } }, kind: "defer", code: "free-inodes" },
		{ name: "inode injection", input: { ...base, temporaryFailure: "inode" }, kind: "defer", code: "free-inodes" },
		{ name: "temporary quota", input: { ...base, destination: { ...roomy, quota: { limitBytes: 10_000, usedBytes: 9_800 } } }, kind: "defer", code: "quota-reclaimable" },
		{ name: "quota injection", input: { ...base, temporaryFailure: "quota" }, kind: "defer", code: "quota-reclaimable" },
		{ name: "permanent quota", input: { ...base, destination: { ...roomy, quota: { limitBytes: 100, usedBytes: 0 } } }, kind: "refuse", code: "quota-exceeded" },
		{ name: "read-only mount", input: { ...base, destination: { ...roomy, readOnly: true } }, kind: "refuse", code: "read-only" },
		{ name: "detached mount", input: { ...base, destination: { ...roomy, detached: true } }, kind: "defer", code: "temporary-mount" },
		{ name: "detached mount injection", input: { ...base, temporaryFailure: "detached-mount" }, kind: "defer", code: "temporary-mount" },
	];
	for (const row of cases) {
		const decision = evaluateResourceFit(row.input);
		expect(decision, row.name).toMatchObject({ kind: row.kind, code: row.code });
		owned(decision);
	}
	expect(evaluateResourceFit(base).kind).toBe("admit");
});

test("conveyor resource_fit P_D07", () => {
	const wrongVolume: DestinationFit = { path: "volume/wrong", freeBytes: 1_000, capacityBytes: 1_000, freeInodes: 100, totalInodes: 1_000 };
	const base = { need: { bytes: 5_000 }, destination: wrongVolume, load: { load1: 0.5, ncpu: 32 }, measured: healthyHost };
	for (let pass = 0; pass < 10; pass += 1) {
		const oversize = evaluateResourceFit(base);
		expect(oversize).toMatchObject({ kind: "refuse", code: "impossible-bytes", ownedDeferral: null });
		owned(oversize);
	}
	const missing = evaluateResourceFit({ ...base, need: { bytes: 500 }, destination: roomy, requiredBinary: { name: "bun", present: false } });
	expect(missing).toMatchObject({ kind: "refuse", code: "missing-binary", ownedDeferral: null });
	owned(missing);
	for (const [failure, code] of [["enospc", "temporary-disk"], ["exec-unavailable", "temporary-exec"], ["detached-mount", "temporary-mount"]] as const) {
		const temporary = evaluateResourceFit({ ...base, need: { bytes: 500 }, destination: roomy, temporaryFailure: failure });
		expect(temporary).toMatchObject({ kind: "defer", code });
		owned(temporary);
	}
	expect(evaluateResourceFit({ ...base, need: { bytes: 500 }, destination: roomy }).kind).toBe("admit");
});

test("conveyor resource_fit P_H38", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rf38a");
	const healthy = await h.run("run", flags(h, "kit-rf38a"), { ...highLoad, ...healthyEnv });
	const state = healthy.data["state"];
	if (state !== "CLOSED") {
		process.stderr.write("not ok P_H38\n");
		throw new Error(`a healthy measured fixture with high OS load stayed in ${String(state)} instead of admitting and closing`);
	}
	expect(h.calls("omp").length).toBeGreaterThan(0);
	expect(ledgerOf(h, "kit-rf38a").events.some((line) => line.includes("admit:load"))).toBe(false);

	const h2 = await makeHarness();
	h2.mkBead("kit-rf38b");
	const exhausted = { ...highLoad, ...healthyEnv, PIPELINE_FAKE_HOST_EXHAUSTED: "1" };
	const noticeTicks: number[] = [];
	for (const tick of [1, 2, 3, 4]) {
		const out = await h2.run("run", flags(h2, "kit-rf38b"), exhausted);
		expect(out.data["state"]).toBe("DEFERRED:admit:capacity");
		expect(out.data["deferred"]).toMatchObject({ code: "admit:capacity", ticks: tick });
		if (String(out.data["detail"]).includes("capacity-owner notice")) noticeTicks.push(tick);
	}
	expect(noticeTicks).toEqual([1, 4]);
	expect(noticeTicks.filter((tick) => tick <= 3).length).toBeLessThanOrEqual(1);
	expect(noticeTicks.filter((tick) => tick >= 2 && tick <= 4).length).toBeLessThanOrEqual(1);
	expect(h2.calls("br").filter((line) => line.includes("--claim")).length).toBe(0);
	expect(h2.calls("omp")).toEqual([]);
	expect(h2.calls("vb").length).toBe(0);
	const ledger = ledgerOf(h2, "kit-rf38b");
	expect(ledger.state).toBe("DEFERRED:admit:capacity");
	expect(ledger.attempt).toBe(1);
	expect(ledger.tokensTotal).toBeNull();
	expect(ledger.shas.candidate).toBeNull();
}, fixtureDeadlineS(180) * 1000);

test("module ceiling resource_fit", () => {
	// Immediate parent bcac3a1d3d32f1525f8efe88dc6cc61e690b15, measured from its Git blob.
	const parent = { lines: 7771, bytes: 457248, longestByteLine: 567 };
	const measure = (file: string) => {
		const text = readFileSync(join(root, file), "utf8");
		return { lines: lineCount(text), bytes: Buffer.byteLength(text), longestByteLine: text.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0) };
	};
	const candidate = measure("src/bead-pipeline.ts");
	const fit = measure("src/pipeline-resource-fit.ts");
	expect(moduleSizeFinding("src/bead-pipeline.ts", candidate.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding("src/bead-pipeline.ts", parent.lines + 1, parent.lines)).toContain("grew");
	expect(moduleSizeFinding("src/pipeline-resource-fit.ts", fit.lines, null)).toBeNull();
	expect(candidate.lines).toBeLessThanOrEqual(parent.lines);
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`resource_fit module ceiling ${JSON.stringify({ parent, candidate, fit })}`);
});
