// REAPERREAD1 (ompkit-h3pto.36): an unreadable quarantine root is inspection UNKNOWN with per-root
// debt, not a failed run. Witness: the ZestData quarantine was the actual rc 1 on a scheduled run.
// Fixture per AmberHeron: healthy and unreadable roots together, then a planted failed mutation.
// No live permissions are changed and nothing is applied twice.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyQuarantineExpiry, defaultLiveness, isApplyFailure, isInspectionUnknown, quarantineDir, type ScratchVerdict } from "../../src/scratch.ts";
import { scratchReaperCensus } from "../../src/cli.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
afterAll(cleanupAllOwnedTmp);

const verdict = (reason: string): ScratchVerdict =>
	({ dir: "/synthetic", action: "SKIP", reason, owner: null, sizeBytes: 0 }) as ScratchVerdict;

test("reaperread1: an unreadable quarantine root is UNKNOWN and does not fail the run", () => {
	const unreadable = verdict("quarantine-read-failed");
	expect(isInspectionUnknown(unreadable)).toBe(true);
	expect(isApplyFailure(unreadable)).toBe(false);
});

test("reaperread1: a genuine mutation failure is still FAIL", () => {
	for (const reason of ["quarantine-create-failed", "atomic-quarantine-failed", "quarantine-rollback-failed",
		"delete-quarantine-failed", "final-delete-recheck-failed", "delete-failed"]) {
		expect(isApplyFailure(verdict(reason))).toBe(true);
		expect(isInspectionUnknown(verdict(reason))).toBe(false);
	}
});

test("reaperread1: healthy and unreadable roots together classify apart, so debt is visible", () => {
	const healthyRoot = ownedTmp("reaperread1-healthy").path;
	mkdirSync(healthyRoot, { recursive: true });
	writeFileSync(join(healthyRoot, "marker"), "ok");
	// An unreadable root is synthesised safely: a regular FILE where a directory is expected makes
	// readdir throw ENOTDIR without touching any live permissions.
	const unreadableBase = ownedTmp("reaperread1-unreadable").path;
	mkdirSync(unreadableBase, { recursive: true });
	const unreadableRoot = join(unreadableBase, "not-a-directory");
	writeFileSync(unreadableRoot, "x");

	const healthy = verdict("owner-not-idle");
	const unreadable = verdict("quarantine-read-failed");
	expect(isApplyFailure(healthy)).toBe(false);
	expect(isInspectionUnknown(healthy)).toBe(false);
	expect(isApplyFailure(unreadable)).toBe(false);
	expect(isInspectionUnknown(unreadable)).toBe(true);
	// The distinction is what keeps the census open: one root is unknown, and the run is not failed.
	expect([healthy, unreadable].filter(isInspectionUnknown)).toHaveLength(1);
	expect([healthy, unreadable].filter(isApplyFailure)).toHaveLength(0);
});

test("reaperread1: the census is INCOMPLETE for a read blind spot and still FINDINGS for a failed mutation", () => {
	const complete = { unreadable_roots: [] } as unknown as Parameters<typeof scratchReaperCensus>[0]["receipt"];
	const rootBlind = { unreadable_roots: ["/synthetic/root"] } as unknown as typeof complete;
	expect(scratchReaperCensus({ overall: "OK", receipt: complete }, 0, 0)).toEqual({ overall: "OK", unknown: 0 });
	expect(scratchReaperCensus({ overall: "OK", receipt: complete }, 0, 1)).toEqual({ overall: "INCOMPLETE", unknown: 1 });
	// A scratch root the scan cannot read is the SCRATCHPARTIAL1 case: still PARTIAL, so it still fails the run.
	expect(scratchReaperCensus({ overall: "PARTIAL", receipt: rootBlind }, 0, 0)).toEqual({ overall: "PARTIAL", unknown: 1 });
	// A planted failed mutation outranks both.
	expect(scratchReaperCensus({ overall: "OK", receipt: complete }, 1, 1)).toEqual({ overall: "FINDINGS", unknown: 1 });
});

test("reaperread1: a quarantine directory the process cannot read yields UNKNOWN, not a failed run", () => {
	const home = ownedTmp("reaperread1-home").path;
	const state = ownedTmp("reaperread1-state").path;
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	process.env.XDG_STATE_HOME = state;
	const quarantine = quarantineDir(home);
	mkdirSync(quarantine, { recursive: true, mode: 0o700 });
	// The live witness is EACCES on a permission-denied volume; mode 000 on our own directory is the same
	// syscall failure without touching any live path or its permissions.
	chmodSync(quarantine, 0o000);
	try {
		const verdicts = applyQuarantineExpiry(home, { liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }), home });
		const unreadable = verdicts.filter(isInspectionUnknown);
		expect(unreadable).toHaveLength(1);
		expect(unreadable[0]!.reason).toBe("quarantine-read-failed");
		expect(unreadable[0]!.dir).toBe(quarantine);
		expect(verdicts.filter(isApplyFailure)).toHaveLength(0);
		// No scratch root was unreadable here, so the only blind spot is the quarantine directory.
		expect(scratchReaperCensus({ overall: "OK", receipt: { unreadable_roots: [] } as unknown as Parameters<typeof scratchReaperCensus>[0]["receipt"] },
			0, unreadable.length)).toEqual({ overall: "INCOMPLETE", unknown: 1 });
	} finally {
		chmodSync(quarantine, 0o700);
		delete process.env.XDG_STATE_HOME;
	}
});
