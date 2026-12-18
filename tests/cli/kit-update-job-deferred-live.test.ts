/**
 * The deferred-live and recovery cases, split out of kit-update-job.test.ts at the measured boundary so a whole-file
 * scheduler can run them independently. Names, bodies, deadlines and helper code are the originals; the one edit is
 * `preparePluginUpdate` -> `preparePluginStores`, the spawn-free store layout the shared fixture module exports, because
 * the fake package manager's child spawn stays at the single path the kitlib ratchet allowlists.
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kitUpdateJobOverall, runKitUpdateJob, type KitUpdateJobConfig } from "../../src/kit-update-job.ts";
import { isLiveDeferredOnly, judgeKitPostcheck, reconcilePendingUpdate, type KitUpdateResult } from "../../src/kit-update.ts";
import { auditMutations, inspectPendingKitUpdate } from "../../src/mutations.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { activate, contaminatedPostcheck, createJobFixture, fixtureActivation, installSymlink, preparePluginStores, withPollEnv } from "./kit-update-job-fixture.ts";
const fixture = createJobFixture();
const config = fixture.config;
afterEach(() => fixture.cleanup());
// PENDINGSTUCK1: a pending receipt with no deferred detail is finished by the tick only when a live recheck passes, so a fixture that
// expects it to stay PENDING says there is no live witness (the real ladder is never run here).
const noLiveWitness = async (): Promise<never> => { throw new Error("no live witness in this fixture"); };

test("KITREC1: a restarted tick exposes pending recovery before polling, even without a newer release", async () => {
	const value = config(); installSymlink(value.prefix, "1.2.3");
	preparePluginStores(value);
	const receiptId = activate(value);
	value.pollRelease = async () => { throw new Error("pending recovery must precede polling"); };
	const notes: string[] = [];
	const result = await runKitUpdateJob(value, { recheckLive: noLiveWitness, notify: message => { notes.push(message); } });
	expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED",
		activeVersion: "1.2.4", relink: "NOT_RUN", service: "NOT_RUN" });
	expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
	expect(notes[0]).toContain(`omp-kit update --reconcile ${receiptId} --yes`);
	expect(notes[0]).not.toContain("omp-kit undo");
});

// PENDINGSTUCK1 (ompkit-hhqsz): a pending receipt the tick can verify is finished by the tick, not left for a hand `--reconcile`.
const seatOmpForRecovery = { launcher: "/seat/omp", version: "18.18.9", resolvedFrom: "tern-bundle" as const };
function recoveryDependencies(notes: string[], recheck: () => Promise<never>, relinked: { count: number }) {
	return {
		plan: async () => { throw new Error("a pending receipt must be recovered, never re-planned"); },
		apply: async () => { throw new Error("a pending receipt must be recovered, never re-applied"); },
		recheckLive: recheck,
		relink: async () => { relinked.count += 1; return { ok: true, detail: "", receiptId: "plugin-recovered", undoCommand: "omp-kit undo plugin-recovered --yes" }; },
		reconcile: async () => ({ ok: true, detail: "" }),
		omp: () => seatOmpForRecovery,
		notify: (message: string) => { notes.push(String(message)); },
	};
}

test("PENDINGSTUCK1: a pending receipt whose postimage verifies and whose live recheck passes is finished by the tick", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		const notes: string[] = []; const relinked = { count: 0 };
		const result = await runKitUpdateJob(value, recoveryDependencies(notes, async () => passedLiveReport(), relinked));
		expect(result).toMatchObject({ status: "UPDATED", receiptId, activeVersion: "1.2.4", receipt: "RECONCILED", postcheck: "PASS",
			relink: "APPLIED", service: "APPLIED", pluginReceiptId: "plugin-recovered" });
		expect(relinked.count).toBe(1);
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
		expect(notes.some(note => note.includes("updated to 1.2.4"))).toBe(true);
		expect(kitUpdateJobOverall(result)).toBe("OK");
	});
}, fixtureDeadlineS() * 1000);

test("PENDINGSTUCK1: a pending receipt whose postimage verifies and whose live recheck heavy admission only deferred is finished by the tick, not held for a hand --reconcile", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		const notes: string[] = []; const relinked = { count: 0 };
		const result = await runKitUpdateJob(value, recoveryDependencies(notes, async () => deferredOnlyReport(), relinked));
		expect(result).toMatchObject({ status: "UPDATED", receiptId, activeVersion: "1.2.4", receipt: "RECONCILED", postcheck: "DEFERRED",
			postcheckReason: "KIT_POSTCHECK_DEFERRED", relink: "APPLIED", service: "APPLIED", pluginReceiptId: "plugin-recovered" });
		expect(result.postcheckDetail).toMatchObject({ failed_stages: [], deferred_stages: ["harness-gate"] });
		expect(relinked.count).toBe(1);
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
		// The live ladder never ran, so the cycle is a finding even though the activation is finished.
		expect(kitUpdateJobOverall(result)).toBe("FINDINGS");
	});
}, fixtureDeadlineS() * 1000);

test("PENDINGSTUCK1 planted: a deferred live recheck never finishes a receipt whose postimage does not verify", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		mkdirSync(join(value.prefix, "releases", "1.2.4", "bin"), { recursive: true });
		writeFileSync(join(value.prefix, "releases", "1.2.4", "bin", "omp-kit"), "#!/bin/sh\n", { mode: 0o755 });
		const receiptId = activate(value, Buffer.from("bytes the activation recorded, not the live binary"));
		const notes: string[] = []; const relinked = { count: 0 };
		const result = await runKitUpdateJob(value, recoveryDependencies(notes, async () => deferredOnlyReport(), relinked));
		expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(relinked.count).toBe(0);
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	});
}, fixtureDeadlineS() * 1000);

test("PENDINGSTUCK1 planted: a deferral beside a failed stage is an executed failure and leaves the receipt PENDING", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		const notes: string[] = []; const relinked = { count: 0 };
		const report = deferredOnlyReport() as never as { stages: Record<string, { status: string; producer_rc: number | null; duration_ms: number | null }>; failures: string[] };
		report.stages["e2e-live"] = { status: "FAIL", producer_rc: 1, duration_ms: 1 };
		report.failures.push("FAIL  close-bare-fire :: expected RED");
		const result = await runKitUpdateJob(value, recoveryDependencies(notes, async () => report as never, relinked));
		expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(relinked.count).toBe(0);
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	});
}, fixtureDeadlineS() * 1000);

test("PENDINGSTUCK1 planted: a receipt whose postimage does not verify stays PENDING and is never reconciled or relinked, even when the live recheck passes", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		mkdirSync(join(value.prefix, "releases", "1.2.4", "bin"), { recursive: true });
		writeFileSync(join(value.prefix, "releases", "1.2.4", "bin", "omp-kit"), "#!/bin/sh\n", { mode: 0o755 });
		const receiptId = activate(value, Buffer.from("bytes the activation recorded, not the live binary"));
		const notes: string[] = []; const relinked = { count: 0 };
		const result = await runKitUpdateJob(value, recoveryDependencies(notes, async () => passedLiveReport(), relinked));
		expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(relinked.count).toBe(0);
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	});
}, fixtureDeadlineS() * 1000);

test("PENDINGSTUCK1 planted: a failing live recheck leaves the receipt PENDING (nothing undone), and a recent attempt is not retried inside the window", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		const notes: string[] = []; const relinked = { count: 0 };
		let rechecks = 0;
		const first = await runKitUpdateJob(value, recoveryDependencies(notes, async () => { rechecks += 1; return executedLivePostcheck().report as never; }, relinked));
		expect(first).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED", relink: "NOT_RUN" });
		expect(rechecks).toBe(1);
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
		const second = await runKitUpdateJob(value, recoveryDependencies(notes, async () => { rechecks += 1; return passedLiveReport(); }, relinked));
		expect(second).toMatchObject({ status: "PENDING", receiptId, reason: "KIT_RECOVERY_UNVERIFIED", notification: false });
		expect(rechecks).toBe(1);
		expect(relinked.count).toBe(0);
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	});
}, fixtureDeadlineS() * 1000);

test("KITREC1 planted: an OMP-changed PARTIAL cannot be automatically reconciled or undone", async () => {
	const value = config(); installSymlink(value.prefix, "1.2.3");
	preparePluginStores(value);
	let receiptId = "";
	const notes: string[] = [];
	const result = await runKitUpdateJob(value, {
		...fixtureActivation,
		plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
		apply: async () => {
			receiptId = activate(value);
			return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4", provenance: "SIGSTORE_VERIFIED",
				postcheck: { status: "FAIL", matcher: "PASS", live: "PASS", reason: "OMP_CHANGED_DURING_KIT_UPDATE" } };
		},
		notify: message => { notes.push(message); },
	});
	expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "OMP_CHANGED_DURING_KIT_UPDATE" });
	expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	expect(notes[0]).toContain("Inspect OMP");
	expect(notes[0]).not.toContain("omp-kit undo");
});

test("KITREC1 planted: null activeVersion names bricked activation without offering an undo that must refuse", async () => {
	const value = config(); installSymlink(value.prefix, "1.2.3");
	preparePluginStores(value);
	let receiptId = "";
	const notes: string[] = [];
	const result = await runKitUpdateJob(value, {
		...fixtureActivation,
		plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
		apply: async () => {
			receiptId = activate(value);
			rmSync(join(value.prefix, "bin", "omp-kit"));
			return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: null, provenance: "SIGSTORE_VERIFIED",
				postcheck: { status: "NOT_RUN", matcher: "NOT_RUN", live: "NOT_RUN", reason: "KIT_POSTIMAGE_CHANGED" } };
		},
		notify: message => { notes.push(message); },
	});
	expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "KIT_ACTIVATION_UNVERIFIED", activeVersion: null });
	expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	expect(notes[0]).toContain("known-good release binary");
	expect(notes[0]).not.toContain("omp-kit undo");
});

for (const plant of ["control", "all-scope", "not-ready", "prior-tamper", "reconciled", "missing-audit", "unsafe-reason", "unknown-reason", "deferred"] as const) {
	test(`KITREC1 strict automatic undo preconditions: ${plant}`, async () => {
		await withPollEnv(null, async () => {
			const value = config(); installSymlink(value.prefix, "1.2.3");
			preparePluginStores(value);
			let receiptId = "";
			const notes: string[] = [];
			const result = await runKitUpdateJob(value, {
				startProbe: fixtureActivation.startProbe,
				plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
				apply: async () => {
					receiptId = activate(value, undefined, plant === "all-scope" ? "all" : "kit");
					const activation = join(value.stateRoot, `kit-activation-${receiptId}.json`);
					if (plant === "not-ready") {
						const receipt = JSON.parse(readFileSync(activation, "utf8"));
						writeFileSync(activation, JSON.stringify({ ...receipt, state: "UNDO_PENDING" }));
					}
					if (plant === "prior-tamper") writeFileSync(join(value.prefix, "releases", "1.2.3", "bin", "omp-kit"), "tampered prior binary");
					if (plant === "reconciled") reconcilePendingUpdate({ stateRoot: value.stateRoot, prefix: value.prefix, id: receiptId });
					if (plant === "missing-audit") rmSync(join(value.stateRoot, "kit-update.pending.json"));
					const postcheck = contaminatedPostcheck("~/state/send-drop/event.json");
					if (plant === "unsafe-reason") postcheck.reason = "OMP_VERSION_UNVERIFIED";
					if (plant === "unknown-reason") postcheck.reason = "UNRECOGNIZED_POSTCHECK_FAILURE";
					if (plant === "deferred") { postcheck.status = "DEFERRED"; postcheck.reason = "KIT_POSTCHECK_DEFERRED"; }
					return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4", postcheck, provenance: "SIGSTORE_VERIFIED" };
				},
				relink: async () => { throw new Error("PARTIAL must not change plugin links"); },
				reconcile: async () => { throw new Error("PARTIAL must not change the service"); },
				notify: message => { notes.push(message); },
			});
			if (plant === "control") {
				expect(result).toMatchObject({ status: "UNDONE", activeVersion: "1.2.3", receipt: "ABORTED_AFTER_COMPENSATION" });
				expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
				expect(auditMutations(value.stateRoot).find(row => row.id === receiptId)?.status).toBe("ABORTED_AFTER_COMPENSATION");
				expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
				expect(notes[0]).toContain("UNDONE");
			} else {
				const reason = plant === "prior-tamper" ? "PRIOR_RELEASE_CHANGED"
					: ["unsafe-reason", "unknown-reason", "deferred"].includes(plant) ? "KIT_AUTO_UNDO_UNSAFE_POSTCHECK"
					: plant === "all-scope" ? "KIT_AUTO_UNDO_SCOPE" : "KIT_RECEIPT_INVALID";
				expect(result).toMatchObject({ status: "PENDING", receiptId, activeVersion: "1.2.4", reason, relink: "NOT_RUN", service: "NOT_RUN" });
				expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
				expect(JSON.parse(readFileSync(join(value.stateRoot, `kit-activation-${receiptId}.json`), "utf8")).state).toBe(plant === "not-ready" ? "UNDO_PENDING" : "READY");
				expect(inspectPendingKitUpdate(value.stateRoot)?.id ?? null).toBe(["reconciled", "missing-audit"].includes(plant) ? null : receiptId);
				expect(notes[0]).not.toContain("UNDONE");
			}
			expect(kitUpdateJobOverall(result)).toBe("FINDINGS");
		});
	});
}
/** KITLIVEDEFER1: run ec8c4268 shaped as a fixture: harness-gate deferred, live NOT_RUN, no failed stage. */
function deferredOnlyReport(): never {
	const deferral = "Stage harness-gate deferred by heavy admission (producer_rc=75): queue timeout";
	return { status: "FAIL", exitCode: 1, omp_version: "18.18.9",
		fast: { status: "PASS", proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } }, fast_duration_ms: 1,
		stages: {
			manifest: { status: "PASS", producer_rc: 0, duration_ms: 1 },
			"harness-gate": { status: "DEFERRED", producer_rc: 75, duration_ms: 1, reason: "omp-kit heavy deferred the stage before it ran: queue timeout" },
			"e2e-live": { status: "NOT_RUN", producer_rc: null, duration_ms: null },
			"e2e-plant": { status: "NOT_RUN", producer_rc: null, duration_ms: null },
		},
		current_stage: null, cause: null,
		proofs: { G4_live: { status: "NOT_RUN", expected_scenarios: 149, observed_scenarios: 0, plant: "NOT_RUN" } },
		live_scenarios: { expected_ids: [], observed_ids: [], status: "NOT_RUN" },
		snapshots: { release: { unchanged: true, complete: true }, home: { changed_paths: ["~/state/send-drop/cfsios-1.json"], complete: true }, project: { changed_paths: [], complete: true } },
		failures: [deferral, "Operator file changed during isolated test: ~/state/send-drop/cfsios-1.json"],
	} as never;
}

function deferredOnlyPostcheck(): KitUpdateResult["postcheck"] {
	return { status: "FAIL", matcher: "PASS", live: "FAIL", reason: "KIT_LIVE_TEST_FAILED", report: deferredOnlyReport() } as never;
}

function executedLivePostcheck(): KitUpdateResult["postcheck"] {
	return { status: "FAIL", matcher: "PASS", live: "FAIL", reason: "KIT_LIVE_TEST_FAILED", report: {
		status: "FAIL", exitCode: 1, omp_version: "18.18.9",
		fast: { status: "PASS", proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } }, fast_duration_ms: 1,
		stages: {
			manifest: { status: "PASS", producer_rc: 0, duration_ms: 1 },
			"harness-gate": { status: "PASS", producer_rc: 0, duration_ms: 1 },
			"e2e-live": { status: "FAIL", producer_rc: 1, duration_ms: 1, reason: "scenario failed" },
			"e2e-plant": { status: "PASS", producer_rc: 0, duration_ms: 1 },
		},
		current_stage: null, cause: null,
		proofs: { G4_live: { status: "FAIL", expected_scenarios: 149, observed_scenarios: 149, plant: "PASS" } },
		live_scenarios: { expected_ids: [], observed_ids: [], status: "FAIL" },
		snapshots: { release: { unchanged: true, complete: true }, home: { changed_paths: [], complete: true }, project: { changed_paths: [], complete: true } },
		failures: ["FAIL  close-bare-fire :: expected RED"],
	} } as never;
}

test("KITLIVEDEFER1: deferred live with no failed stage keeps the new version active as PENDING", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		let receiptId = "";
		const notes: string[] = [];
		const result = await runKitUpdateJob(value, {
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				receiptId = activate(value);
				return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4", postcheck: deferredOnlyPostcheck(), provenance: "SIGSTORE_VERIFIED" };
			},
			relink: async () => { throw new Error("PARTIAL must not change plugin links"); },
			reconcile: async () => { throw new Error("PARTIAL must not change the service"); },
			notify: message => { notes.push(String(message)); },
		});
		expect(result).toMatchObject({ status: "PENDING", receiptId, activeVersion: "1.2.4", receipt: "PENDING", reason: "KIT_POSTCHECK_DEFERRED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(result.postcheckDetail).toMatchObject({ failed_stages: [], deferred_stages: ["harness-gate"] });
		expect(isLiveDeferredOnly(result.postcheckDetail)).toBe(true);
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
		expect(notes[0]).toContain("harness-gate");
		expect(notes[0]).toContain(`omp-kit update --reconcile ${receiptId} --yes`);
		expect(kitUpdateJobOverall(result)).toBe("FINDINGS");
	});
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1: one executed failing scenario still compensates to UNDONE", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		let receiptId = "";
		const result = await runKitUpdateJob(value, {
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				receiptId = activate(value);
				return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4", postcheck: executedLivePostcheck(), provenance: "SIGSTORE_VERIFIED" };
			},
			relink: async () => { throw new Error("PARTIAL must not change plugin links"); },
			reconcile: async () => { throw new Error("PARTIAL must not change the service"); },
			notify: () => {},
		});
		expect(result).toMatchObject({ status: "UNDONE", receiptId, activeVersion: "1.2.3", receipt: "ABORTED_AFTER_COMPENSATION", postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(isLiveDeferredOnly(result.postcheckDetail)).toBe(false);
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
	});
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1 planted: current scoring still marks deferred-plus-noise as FAIL KIT_LIVE_TEST_FAILED", async () => {
	const postcheck = judgeKitPostcheck(deferredOnlyReport(), { identityKnown: true, changed: false });
	expect(postcheck).toMatchObject({ status: "FAIL", live: "FAIL", reason: "KIT_LIVE_TEST_FAILED" });
	expect(isLiveDeferredOnly({ status: "FAIL", omp_version: "18.18.9",
		live: { status: "NOT_RUN", expected_scenarios: 149, observed_scenarios: 0, plant: "NOT_RUN" },
		failed_stages: [], deferred_stages: ["harness-gate"], current_stage: null, cause: null,
		changed_operator_paths: [], live_state_paths: [],
		failures: ["Stage harness-gate deferred by heavy admission (producer_rc=75): queue timeout"] })).toBe(true);
	expect(isLiveDeferredOnly({ status: "FAIL", omp_version: "18.18.9",
		live: { status: "FAIL", expected_scenarios: 149, observed_scenarios: 149, plant: "PASS" },
		failed_stages: ["e2e-live"], deferred_stages: [], current_stage: null, cause: null,
		changed_operator_paths: [], live_state_paths: [], failures: ["FAIL  close-bare-fire :: expected RED"] })).toBe(false);
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1: a deferred-only UNDONE does not suppress the retry", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
		writeFileSync(join(value.stateRoot, "kit-update-job-33333333-3333-4333-8333-333333333333.json"), JSON.stringify({
			schema_version: 1, run_id: "33333333-3333-4333-8333-333333333333", status: "UNDONE", receiptId: "r-old", activeVersion: "1.2.3",
			notification: true, receipt: "ABORTED_AFTER_COMPENSATION", postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED",
			postcheckDetail: { status: "FAIL", omp_version: "18.10.3",
				live: { status: "NOT_RUN", expected_scenarios: 149, observed_scenarios: 0, plant: "NOT_RUN" },
				failed_stages: [], deferred_stages: ["harness-gate"], current_stage: null,
				cause: { cause_code: "Error", cause_name: "Error", cause_message: "KIT_LIVE_TEST_FAILED", cause_stack_head: null },
				changed_operator_paths: [], live_state_paths: [],
				failures: ["Stage harness-gate deferred by heavy admission (producer_rc=75): queue timeout"] },
			targetVersion: "1.2.4", ompResolvedFrom: "path", ompVersion: "18.10.3", ompLauncher: "/service/omp", relink: "NOT_RUN", service: "NOT_RUN",
		}));
		const staleOmp = { launcher: "/service/omp", version: "18.10.3", resolvedFrom: "path" as const };
		let applied = 0;
		const result = await runKitUpdateJob(value, {
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => { applied++; return { status: "UPDATED", exitCode: 0, receiptId: "r-new", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY", omp: staleOmp }; },
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-new", undoCommand: "omp-kit undo plugin-new --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			omp: () => staleOmp,
			notify: () => {},
		});
		expect(applied).toBe(1);
		expect(result).toMatchObject({ status: "UPDATED", targetVersion: "1.2.4" });
	});
}, fixtureDeadlineS() * 1000);

function passedLiveReport(): never {
	return { status: "PASS", exitCode: 0, omp_version: "18.18.9",
		fast: { status: "PASS", proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } }, fast_duration_ms: 1,
		stages: {
			manifest: { status: "PASS", producer_rc: 0, duration_ms: 1 },
			"harness-gate": { status: "PASS", producer_rc: 0, duration_ms: 1 },
		},
		current_stage: null, cause: null,
		proofs: { G4_live: { status: "PASS", expected_scenarios: 149, observed_scenarios: 149, plant: "PASS" } },
		live_scenarios: { expected_ids: [], observed_ids: [], status: "PASS" },
		snapshots: { release: { unchanged: true, complete: true }, home: { changed_paths: [], complete: true }, project: { changed_paths: [], complete: true } },
		failures: [],
	} as never;
}

/** A deferred-live PENDING run record for this receipt, as the deferred PARTIAL tick writes it. */
function seedPendingDeferred(value: KitUpdateJobConfig, receiptId: string): void {
	mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
	writeFileSync(join(value.stateRoot, "kit-update-job-44444444-4444-4434-8444-444444444444.json"), JSON.stringify({
		schema_version: 1, run_id: "44444444-4444-4434-8444-444444444444", status: "PENDING", receiptId, activeVersion: "1.2.4",
		notification: true, reason: "KIT_POSTCHECK_DEFERRED", receipt: "PENDING", postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED",
		postcheckDetail: { status: "FAIL", omp_version: "18.18.9",
			live: { status: "NOT_RUN", expected_scenarios: 149, observed_scenarios: 0, plant: "NOT_RUN" },
			failed_stages: [], deferred_stages: ["harness-gate"], current_stage: null, cause: null,
			changed_operator_paths: [], live_state_paths: [],
			failures: ["Stage harness-gate deferred by heavy admission (producer_rc=75): queue timeout"] },
		relink: "NOT_RUN", service: "NOT_RUN",
	}));
}

test("KITLIVEDEFER1: matcher FAIL with deferred-only detail still compensates to UNDONE", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		let receiptId = "";
		const result = await runKitUpdateJob(value, {
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				receiptId = activate(value);
				return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4",
					postcheck: { ...deferredOnlyPostcheck(), matcher: "FAIL", reason: "KIT_FAST_TEST_FAILED" }, provenance: "SIGSTORE_VERIFIED" };
			},
			relink: async () => { throw new Error("PARTIAL must not change plugin links"); },
			reconcile: async () => { throw new Error("PARTIAL must not change the service"); },
			notify: () => {},
		});
		expect(result).toMatchObject({ status: "UNDONE", receiptId, activeVersion: "1.2.3", receipt: "ABORTED_AFTER_COMPENSATION",
			postcheck: "FAIL", postcheckReason: "KIT_FAST_TEST_FAILED", relink: "NOT_RUN", service: "NOT_RUN" });
		// The detail is still deferred-only: the matcher gate, not the detail, forced compensation.
		expect(isLiveDeferredOnly(result.postcheckDetail)).toBe(true);
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
	});
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1 finish: a passing live recheck reconciles and completes the activation", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		seedPendingDeferred(value, receiptId);
		const notes: string[] = [];
		const seatOmp = { launcher: "/seat/omp", version: "18.18.9", resolvedFrom: "tern-bundle" as const };
		const result = await runKitUpdateJob(value, {
			plan: async () => { throw new Error("a deferred-live PENDING must recheck, never re-plan"); },
			apply: async () => { throw new Error("a deferred-live PENDING must recheck, never re-apply"); },
			recheckLive: async () => passedLiveReport(),
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-finish", undoCommand: "omp-kit undo plugin-finish --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			omp: () => seatOmp,
			notify: message => { notes.push(String(message)); },
		});
		expect(result).toMatchObject({ status: "UPDATED", receiptId, activeVersion: "1.2.4", receipt: "RECONCILED",
			postcheck: "PASS", relink: "APPLIED", service: "APPLIED", pluginReceiptId: "plugin-finish" });
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
		expect(notes.some(note => note.includes("updated to 1.2.4"))).toBe(true);
		expect(kitUpdateJobOverall(result)).toBe("OK");
	});
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1 finish: another deferral stays PENDING without re-notifying", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		seedPendingDeferred(value, receiptId);
		const notes: string[] = [];
		const seatOmp = { launcher: "/seat/omp", version: "18.18.9", resolvedFrom: "tern-bundle" as const };
		const result = await runKitUpdateJob(value, {
			plan: async () => { throw new Error("a deferred-live PENDING must recheck, never re-plan"); },
			apply: async () => { throw new Error("a deferred-live PENDING must recheck, never re-apply"); },
			recheckLive: async () => deferredOnlyReport(),
			omp: () => seatOmp,
			notify: message => { notes.push(String(message)); },
		});
		expect(result).toMatchObject({ status: "PENDING", receiptId, activeVersion: "1.2.4", receipt: "PENDING",
			reason: "KIT_POSTCHECK_DEFERRED", notification: false, relink: "NOT_RUN", service: "NOT_RUN" });
		expect(result.postcheckDetail).toMatchObject({ failed_stages: [], deferred_stages: ["harness-gate"] });
		expect(notes).toHaveLength(0);
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.4/bin/omp-kit");
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
	});
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1 finish: an executed live failure compensates to UNDONE", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		seedPendingDeferred(value, receiptId);
		const seatOmp = { launcher: "/seat/omp", version: "18.18.9", resolvedFrom: "tern-bundle" as const };
		const result = await runKitUpdateJob(value, {
			plan: async () => { throw new Error("a deferred-live PENDING must recheck, never re-plan"); },
			apply: async () => { throw new Error("a deferred-live PENDING must recheck, never re-apply"); },
			recheckLive: async () => (executedLivePostcheck().report as never),
			omp: () => seatOmp,
			notify: () => {},
		});
		expect(result).toMatchObject({ status: "UNDONE", receiptId, activeVersion: "1.2.3", targetVersion: "1.2.4", receipt: "ABORTED_AFTER_COMPENSATION",
			postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
	});
}, fixtureDeadlineS() * 1000);

test("KITROLLBACKHOLD1: deferred rollback binds the postimage and holds the static target across OMP and history changes", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const receiptId = activate(value);
		seedPendingDeferred(value, receiptId);
		const seatOmp = { launcher: "/seat/omp", version: "18.18.9", resolvedFrom: "tern-bundle" as const };
		const result = await runKitUpdateJob(value, {
			plan: async () => { throw new Error("a deferred-live PENDING must recheck, never re-plan"); },
			apply: async () => { throw new Error("a deferred-live PENDING must recheck, never re-apply"); },
			recheckLive: async () => (executedLivePostcheck().report as never),
			omp: () => seatOmp,
			notify: () => {},
		});
		expect(result).toMatchObject({ status: "UNDONE", receiptId, activeVersion: "1.2.3", targetVersion: "1.2.4", receipt: "ABORTED_AFTER_COMPENSATION" });
		const receiptFile = join(value.stateRoot, `kit-activation-${receiptId}.json`);
		const receiptBytes = readFileSync(receiptFile);
		expect(JSON.parse(receiptBytes.toString())).toMatchObject({ state: "RESTORED", before: { version: "1.2.3" }, after: { version: "1.2.4" } });
		value.pollRelease = async () => ({ indexPath: join(value.prefix, "i"), archivePath: join(value.prefix, "a"), version: "1.2.4", sourceTag: "v1.2.4" });
		const old = new Date(Date.now() - 7 * 3600_000);
		for (const omp of [seatOmp, { ...seatOmp, version: "19.5.0" }]) {
			for (const name of readdirSync(value.stateRoot).filter(name => name.startsWith("kit-update-job-"))) rmSync(join(value.stateRoot, name));
			utimesSync(receiptFile, old, old);
			let plans = 0;
			const held = await runKitUpdateJob(value, {
				omp: () => omp,
				plan: async () => { plans++; throw new Error("a compensated target was replanned"); },
				apply: async () => { throw new Error("a compensated target was reapplied"); },
			});
			expect(held).toMatchObject({ status: "SKIPPED", receiptId, activeVersion: "1.2.3", targetVersion: "1.2.4",
				reason: "KIT_UPDATE_ROLLBACK_HELD", relink: "NOT_RUN", service: "NOT_RUN", notification: false });
			expect(plans).toBe(0);
			expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		}
		// A pending retry runs its own recovery before the historical hold is consulted, and leaves the original hold intact.
		const retryId = activate(value);
		seedPendingDeferred(value, retryId);
		const finished = await runKitUpdateJob(value, {
			omp: () => seatOmp,
			recheckLive: async () => passedLiveReport(),
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-finish", undoCommand: "omp-kit undo plugin-finish --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			plan: async () => { throw new Error("pending retry must finish without planning"); },
		});
		expect(finished).toMatchObject({ status: "UPDATED", receiptId: retryId, activeVersion: "1.2.4", targetVersion: "1.2.4", receipt: "RECONCILED" });
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		expect(readFileSync(receiptFile)).toEqual(receiptBytes);
	});
}, fixtureDeadlineS() * 1000);

test("KITLIVEDEFER1: a recorded PENDING is not notified again", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		activate(value);
		const notes: string[] = [];
		const first = await runKitUpdateJob(value, { recheckLive: noLiveWitness, notify: message => { notes.push(String(message)); } });
		expect(first).toMatchObject({ status: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED", notification: true });
		expect(notes).toHaveLength(1);
		const second = await runKitUpdateJob(value, { recheckLive: noLiveWitness, notify: message => { notes.push(String(message)); } });
		expect(second).toMatchObject({ status: "PENDING", reason: "KIT_RECOVERY_UNVERIFIED", notification: false });
		expect(notes).toHaveLength(1);
	});
}, fixtureDeadlineS() * 1000);

afterAll(() => cleanupAllOwnedTmp());
