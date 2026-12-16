import { afterAll, expect, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { retainStateLedgers } from "../../src/ledger-retain.ts";
import type * as Service from "../../src/service.ts";

// REAPERDENY1 (ompkit-axoy4): the module under test is runtime-selected so the planted parent can be loaded.
const services: typeof Service = await import(process.env.SCRATCH_SERVICE_MODULE ?? "../../src/service.ts");
afterAll(cleanupAllOwnedTmp);

test("REAPERDENY1 a reaper run that reported findings still proves its own receipt archives", async () => {
	const home = ownedTmp("retention-proof-partial", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	const stateRoot = join(home, ".local", "state", "omp-kit");
	mkdirSync(join(stateRoot, "jobs"), { recursive: true, mode: 0o700 });
	const source = join(stateRoot, "claude-save-reaperdeny1.json");
	writeFileSync(source, "old receipt", { mode: 0o600 });
	utimesSync(source, 1, 1);
	const startMs = Date.now();
	const report = await retainStateLedgers(stateRoot, { maxAgeMs: 1000 });
	const finishedMs = Date.now();
	const root = services.scratchRetentionRoot(stateRoot);
	expect(root).not.toBeNull();
	const retention = services.scratchRetentionWrites(services.KNOWN_JOBS["scratch-reaper"]!, root!, "b".repeat(64), report);
	expect(retention?.outputs.map(output => output.receipt)).toEqual(["claude-save-reaperdeny1.json"]);
	const receipt = join(stateRoot, "jobs", "scratch-reaper.json");
	const job = { started_at: new Date(startMs).toISOString(), finished_at: new Date(finishedMs).toISOString(), retention };
	const write = (fields: Record<string, unknown>) => writeFileSync(receipt, JSON.stringify({ ...job, ...fields }), { mode: 0o600 });

	// The live case: the census was PARTIAL (unreadable removable-volume roots), so the worker exited 1.
	write({ status: "FAILED", exit: 1 });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toEqual(retention);
	// Controls: a successful run still proves; a run stopped before it reported never does.
	write({ status: "COMPLETE", exit: 0 });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toEqual(retention);
	for (const status of ["TIMEOUT", "CANCELLED"]) {
		write({ status, exit: 1 });
		expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeNull();
	}
	write({ status: "FAILED", exit: "1" });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeNull();
	write({ status: "FAILED", exit: 1, retention: null });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeNull();
});
