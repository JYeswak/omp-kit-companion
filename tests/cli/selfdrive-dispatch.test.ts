import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { NextData, NextResult } from "../../src/next.ts";
import type { Action, Fact, Stage, StageFact } from "../../src/next-stage.ts";
import { classifySendResult, dispatchSelfdrive, readSelfdriveLedger, renderSelfdrivePrompt, selfdriveLedgerPath,
	validateSelfdriveEnvelope, SELFDRIVE_MAX_FACT_AGE_MS, SELFDRIVE_STALL_ESCALATE_MIN, type SelfdriveDispatchOptions,
	type SelfdriveEnvelope, type SelfdriveSendResult } from "../../src/selfdrive.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const NOW = 1_800_000_000_000;
const SHA = "a".repeat(40);
const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);
const build: Action = { station: "plan-draft", why: "Blend two blind drafts from non-lead labs; record a DEGRADED-LAB reason if fewer than two are healthy.",
	commands: ["omp-kit planning convert --plan plan/PLAN.md --mission demo --dry-run --db <owned-scratch> --json"],
	completion: "A plan draft has replayable items and a first review round.", required_facts: ["repo", "plan", "tracker", "adoption", "kickoff", "reviews"], live_box: null };
const adopt: Action = { station: "plan-adopt", why: "Bind the existing converted rows without rewriting the plan or tracker.",
	commands: ["omp-kit planning adopt --repo fixture/repo --actor Seat-A --json"],
	completion: "The plan, scope and land route have a current adoption receipt.",
	required_facts: ["repo", "plan", "tracker", "adoption", "seat"], live_box: null };
const advised: Action = { station: "plan-review", why: "Disposition material findings and run a fresh other-lab review round.",
	commands: ["omp-kit planning score --repo fixture/repo --json"], completion: "A converged review and a clean dry-run are present.",
	required_facts: ["repo", "plan", "tracker", "adoption", "reviews", "dry_run"], live_box: null };

function stageFact(name: Fact, atMs: number, status: "KNOWN" | "UNKNOWN" = "KNOWN", value: unknown = true): StageFact {
	return { name, source: `fixture-${name}`, value, at: new Date(atMs).toISOString(), status };
}

function data(overrides: Partial<NextData> = {}): NextData {
	const action = overrides.next_action === undefined ? build : overrides.next_action;
	const required = overrides.required_facts ?? action?.required_facts ?? build.required_facts;
	const freshness = { ...Object.fromEntries(required.map(name => [name, stageFact(name, NOW)])), ...(overrides.input_freshness ?? {}) };
	const facts: NextData["facts"] = { repo: { status: "KNOWN", source: "fixture", value: true },
		plan: { status: "KNOWN", source: "fixture", value: SHA }, tracker: { status: "KNOWN", source: "fixture", value: [] } };
	const factValues = { stage: overrides.stage ?? "plan draft", plan_origin: overrides.plan_origin ?? "new", plan_sha256: SHA,
		plan_section: "plan/PLAN.md", mission_scope: { missions: ["demo"], scope_labels: ["scope"], open: 1, closed: 0, deferred: 0, ids: ["demo-1"] },
		land_route: overrides.land_route ?? { ci_mode: "github", land_route: "pr-ci", decision_path: null, decision_id: null, conveyor_available: true },
		adoption: { status: "absent", path: ".omp/adoption.json", legacy_acceptance: false, legacy_rows: null, plan_sha256: null },
		next_action: action, live_boxes: [], waiting: null,
		required: Object.fromEntries(required.map(name => [name, true])) };
	const base: NextData = { role: "worker", repo: "fixture/repo", seat: "Seat-A", stage: "plan draft",
		stage_fact: stageFact("kickoff", NOW), plan_origin: "new", plan_path: "plan/PLAN.md", plan_sha256: SHA,
		plan_section: "plan/PLAN.md", adoption: { status: "absent", path: ".omp/adoption.json", legacy_acceptance: false,
			legacy_rows: null, plan_sha256: null },
		mission_scope: { missions: ["demo"], scope_labels: ["scope"], open: 1, closed: 0, deferred: 0, ids: ["demo-1"] },
		land_route: { ci_mode: "github", land_route: "pr-ci", decision_path: null, decision_id: null, conveyor_available: true },
		live_boxes: [], waiting: null, worker_action_valid: true, required_facts: [...required],
		input_freshness: freshness, facts_digest: DIGEST, fact_values: factValues, next_action: action,
		actions: action ? [action] : [], facts, adapters: [], applicable_skills: [] };
	return { ...base, ...overrides, input_freshness: freshness, next_action: action, actions: overrides.actions ?? (action ? [action] : []) };
}

function fixture() {
	const tmp = ownedTmp("selfdrive-dispatch");
	const repo = join(tmp.path, "repo"), resultDir = join(tmp.path, "result");
	mkdirSync(repo, { recursive: true });
	return { tmp, repo, resultDir };
}

function options(fx: ReturnType<typeof fixture>, overrides: Partial<SelfdriveDispatchOptions> = {}): SelfdriveDispatchOptions {
	return { repo: fx.repo, seat: "Seat-A", resultDir: fx.resultDir, composerState: () => "empty", ...overrides };
}

const proven: SelfdriveSendResult = { status: "OK", proof_kind: "send-delivered", send_result: { marker: "kit-send-fixture" } };

test("fresh and stale digest: fresh digest renders one action and sends once", async () => {
	const fx = fixture(); try {
		const calls: Parameters<NonNullable<SelfdriveDispatchOptions["deliver"]>>[0][] = [];
		const result = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW,
			deliver: async input => { calls.push(input); return proven; } }));
		expect(result.code).toBe(0);
		expect(result.outcome).toBe("DELIVERED");
		expect(result.delivered).toBe(true);
		expect(result.proof_kind).toBe("send-delivered");
		expect(calls.length).toBe(1);
		expect(calls[0]?.seat).toBe("Seat-A");
		expect(calls[0]?.noBeadReason).toBe(`selfdrive:plan draft:${DIGEST.slice(0, 8)}`);
		expect(result.envelope?.no_bead_reason).toBe(`selfdrive:plan draft:${DIGEST.slice(0, 8)}`);
		expect(result.envelope?.prompt).toContain("[OMP-KIT NEXT] seat=Seat-A");
		expect(result.envelope?.prompt).toContain("stage=plan draft");
		expect(result.envelope?.prompt).toContain("omp-kit planning convert");
		expect(result.envelope?.expected_observation.kind).toBe("substrate-change");
		expect(result.envelope?.expected_observation.bead).toBeNull();
		expect(result.metrics.sent).toBe(1);
		expect(result.metrics.delivered).toBe(1);
		expect(result.metrics.duplicate_sends).toBe(0);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.map(row => row.event)).toEqual(["attempt", "delivery"]);
		expect(ledger[1]?.delivered).toBe(true);
		expect(ledger[1]?.proof_kind).toBe("send-delivered");
		expect(ledger.every(row => row.repo === fx.repo && row.seat === "Seat-A")).toBe(true);
		expect(result.envelope?.fact_values).toBeDefined();
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("fresh and stale digest: equal proven digest is suppressed", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const deliver = async () => { sends += 1; return proven; };
		const first = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW, deliver }));
		expect(first.outcome).toBe("DELIVERED");
		const second = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 60_000, deliver }));
		expect(second.outcome).toBe("STALE_SUPPRESSED");
		expect(second.delivered).toBe(false);
		expect(sends).toBe(1);
		expect(second.metrics.delivered).toBe(1);
		expect(second.metrics.suppressed).toBe(1);
		expect(second.metrics.duplicate_sends).toBe(0);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.filter(row => row.event === "delivery").length).toBe(1);
		expect(ledger.some(row => row.event === "suppressed" && row.outcome === "STALE_SUPPRESSED")).toBe(true);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("fresh and stale digest: adopted plan uses plan-adopt and CFS no-CI has no generic pipeline/PR/publish", async () => {
	const fx = fixture(); try {
		const calls: string[] = [];
		const nextData = data({ stage: "adopted plan", plan_origin: "adopted", next_action: adopt, actions: [adopt],
			required_facts: adopt.required_facts,
			land_route: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2026-01-01-01", conveyor_available: false } });
		const result = await dispatchSelfdrive(options(fx, { nextData, now: () => NOW,
			deliver: async input => { calls.push(input.prompt); return proven; } }));
		expect(result.outcome).toBe("DELIVERED");
		expect(result.envelope?.prompt).toContain("Next action (plan-adopt)");
		expect(result.envelope?.prompt).toContain("omp-kit planning adopt --repo");
		expect(result.envelope?.prompt).toContain("ci_mode=none");
		expect(result.envelope?.prompt).not.toMatch(/omp-kit pipeline run|gh pr create|pr open|publish\b/i);
		expect(calls.length).toBe(1);
		expect(result.envelope?.no_bead_reason).toBe(`selfdrive:adopted plan:${DIGEST.slice(0, 8)}`);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("fresh and stale digest: stale required input is RED while optional UNKNOWN still sends", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const staleAt = NOW - SELFDRIVE_MAX_FACT_AGE_MS - 60_000;
		const stale = data({ input_freshness: { kickoff: stageFact("kickoff", staleAt) } });
		const red = await dispatchSelfdrive(options(fx, { nextData: stale, now: () => NOW,
			deliver: async () => { sends += 1; return proven; } }));
		expect(red.code).toBe(2);
		expect(red.outcome).toBe("SELFDRIVE_INPUT_EXPIRED");
		expect(red.delivered).toBe(false);
		expect(red.errors[0]?.code).toBe("SELFDRIVE_INPUT_EXPIRED");
		expect(red.errors[0]?.message).toContain("source=fixture-kickoff");
		expect(red.errors[0]?.message).toContain("age_ms=");
		expect(red.errors[0]?.message).toContain(`max_age_ms=${SELFDRIVE_MAX_FACT_AGE_MS}`);
		expect(sends).toBe(0);
		expect(red.metrics.red).toBe(1);
		const fx2 = fixture();
		try {
			const optional = data({ input_freshness: {
				acks: stageFact("acks", NOW, "UNKNOWN", null), changes: stageFact("changes", NOW, "UNKNOWN", null),
				scratch: stageFact("scratch", NOW, "UNKNOWN", null), pulse: stageFact("pulse", NOW, "UNKNOWN", null),
				sitrep: stageFact("sitrep", NOW, "UNKNOWN", null),
			} });
			const sent = await dispatchSelfdrive(options(fx2, { nextData: optional, now: () => NOW,
				deliver: async () => { sends += 1; return proven; } }));
			expect(sent.code).toBe(0);
			expect(sent.outcome).toBe("DELIVERED");
			expect(sends).toBe(1);
			expect(sent.envelope?.prompt).toContain("acks=UNKNOWN");
			expect(sent.envelope?.prompt).toContain("required=[");
			const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx2.resultDir));
			expect(ledger.some(row => row.event === "delivery" && row.delivered === true)).toBe(true);
		} finally { fx2.tmp.cleanup(); }
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("stopped next UNKNOWN keeps its named producer in the selfdrive refusal and ledger", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const stopped = {
			code: 3,
			data: { overall: "UNKNOWN", stage: "UNKNOWN",
				stage_fact: { name: "tracker", source: "'br' 'ready' '--limit' '50'", value: "partial native ready response", at: new Date(NOW).toISOString(), status: "UNKNOWN" },
				next_action: null, facts_digest: DIGEST },
			commands: [], verification: "NOT_RUN",
			errors: [{ code: "UNKNOWN", message: "UNKNOWN producer read incomplete: tracker ('br ready --limit 50'): partial native ready response", remediation: "Restore the producer read." }],
			warnings: [],
		} as unknown as NextResult;
		const red = await dispatchSelfdrive(options(fx, { nextResult: stopped, now: () => NOW,
			deliver: async () => { sends += 1; return proven; } }));
		expect(red.code).toBe(2);
		expect(red.outcome).toBe("SELFDRIVE_INPUT_EXPIRED");
		expect(red.delivered).toBe(false);
		expect(sends).toBe(0);
		expect(red.errors[0]?.message).toContain("tracker");
		expect(red.errors[0]?.message).toContain("partial native ready response");
		expect(red.errors[0]?.message).not.toBe("omp-kit next did not produce a stage and action");
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.some(row => row.event === "red" && row.fact === "tracker"
			&& String(row.source).includes("br") && String(row.reason).includes("partial native ready response"))).toBe(true);
	} finally { fx.tmp.cleanup(); }
});

test("fresh and stale digest: equal proven digest escalates once after the stall window", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const seen: SelfdriveDispatchOptions["deliver"] extends undefined ? never : Parameters<NonNullable<SelfdriveDispatchOptions["deliver"]>>[0][] = [];
		const deliver = async (input: Parameters<NonNullable<SelfdriveDispatchOptions["deliver"]>>[0]) => { sends += 1; seen.push(input); return proven; };
		await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW, deliver }));
		const late = NOW + (SELFDRIVE_STALL_ESCALATE_MIN + 1) * 60_000;
		const refreshed = data({ input_freshness: Object.fromEntries(build.required_facts.map(name => [name, stageFact(name, late)])) });
		const escalated = await dispatchSelfdrive(options(fx, { nextData: refreshed, now: () => late, deliver }));
		expect(escalated.outcome).toBe("ESCALATED");
		expect(escalated.escalation).toBe(true);
		expect(escalated.delivered).toBe(true);
		expect(sends).toBe(2);
		expect(seen[1]?.escalation).toBe(true);
		expect(seen[1]?.digest).not.toBe(DIGEST);
		expect(seen[1]?.stalled_digest).toBe(DIGEST);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.some(row => row.escalation === true && row.stalled_digest === DIGEST && row.escalation_sent_at !== null && row.escalation_sent_at !== undefined)).toBe(true);
		const again = await dispatchSelfdrive(options(fx, { nextData: refreshed, now: () => late + 1_000, deliver }));
		expect(again.outcome).toBe("STALE_SUPPRESSED");
		expect(sends).toBe(2);
		expect(again.metrics.escalation_sent).toBe(1);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("planted digest gate: same digest sent twice, stale send, beadless reason, optional UNKNOWN, roster and generic route fail by name", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const deliver = async () => { sends += 1; return proven; };
		await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW, deliver }));
		const duplicate = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 1_000, deliver }));
		expect(duplicate.outcome).toBe("STALE_SUPPRESSED");
		expect(sends).toBe(1);
		const stale = await dispatchSelfdrive(options(fx, { nextData: data({ facts_digest: OTHER_DIGEST,
			input_freshness: { kickoff: stageFact("kickoff", NOW - SELFDRIVE_MAX_FACT_AGE_MS - 1) } }), now: () => NOW, deliver }));
		expect(stale.errors[0]?.code).toBe("SELFDRIVE_INPUT_EXPIRED");
		expect(sends).toBe(1);
		const missingReason: Partial<SelfdriveEnvelope> = { prompt: "x", digest: DIGEST, stage: "plan draft", proof_required: true,
			expected_observation: { kind: "substrate-change", stage: "plan draft", bead: null, station: "plan-draft", completion: "x",
				deadline_minutes: 30, baseline: { stage: "plan draft", digest: DIGEST, plan_sha256: SHA, bead_status: null, next_action: null } } };
		expect(() => validateSelfdriveEnvelope(missingReason)).toThrow(/NO_BEAD_REASON_REQUIRED.*--no-bead-reason/);
		expect(() => validateSelfdriveEnvelope({ ...missingReason, no_bead_reason: "not-a-selfdrive-reason" })).toThrow(/NO_BEAD_REASON_REQUIRED/);
		const fx2 = fixture();
		try {
			const optional = data({ input_freshness: { acks: stageFact("acks", NOW, "UNKNOWN", null) } });
			const sent = await dispatchSelfdrive(options(fx2, { nextData: optional, now: () => NOW, deliver }));
			expect(sent.outcome).toBe("DELIVERED");
			expect(sends).toBe(2);
			const roster = await dispatchSelfdrive(options(fx2, { nextData: data(), seat: "Seat-A", now: () => NOW, deliver,
				...( { seats: ["Seat-A", "Seat-B"] } as object) })).catch(error => error);
			expect(String(roster)).toMatch(/ROSTER_ENUMERATION/);
			const missingSeat = await dispatchSelfdrive({ repo: fx2.repo, seat: " ", resultDir: fx2.resultDir, nextData: data() }).catch(error => error);
			expect(String(missingSeat)).toMatch(/SEAT_REQUIRED/);
			const generic = data({ stage: "beads graded and admitted", next_action: { ...build, station: "plan-build",
				commands: ["omp-kit pipeline run --bead work-1 --repo fixture/repo --result-dir var/pipeline --actor Seat-A --json"] },
				actions: [], land_route: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md",
					decision_id: "J-2026-01-01-01", conveyor_available: false } });
			const refused = await dispatchSelfdrive(options(fx2, { nextData: generic, now: () => NOW, deliver }));
			expect(refused.code).toBe(2);
			expect(refused.outcome).toBe("GENERIC_ROUTE_IN_CFS");
			expect(refused.errors[0]?.code).toBe("GENERIC_ROUTE_IN_CFS");
			expect(sends).toBe(2);
			expect(() => renderSelfdrivePrompt(generic, { repo: fx2.repo, seat: "Seat-A" })).toThrow(/GENERIC_ROUTE_IN_CFS/);
		} finally { fx2.tmp.cleanup(); }
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("proof draft outcome: unproven status OK is not delivered and re-arms to a proven send", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const unprovenResult = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW,
			deliver: async () => { sends += 1; return { status: "OK" }; } }));
		expect(unprovenResult.outcome).toBe("DELIVERY_UNPROVEN");
		expect(unprovenResult.delivered).toBe(false);
		expect(unprovenResult.proof_kind).toBe("unproven");
		expect(unprovenResult.metrics.delivered).toBe(0);
		expect(unprovenResult.metrics.unproven).toBe(1);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		const delivery = ledger.find(row => row.event === "delivery");
		expect(delivery?.delivered).toBe(false);
		expect(delivery?.reason).toContain("machine proof_kind");
		const provenResult = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 1_000,
			deliver: async () => { sends += 1; return proven; } }));
		expect(provenResult.outcome).toBe("DELIVERED");
		expect(provenResult.delivered).toBe(true);
		expect(sends).toBe(2);
		expect(provenResult.metrics.delivered).toBe(1);
		expect(provenResult.metrics.unproven).toBe(1);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("proof draft outcome: composer draft skips untouched, unknown preserves, draft-clear re-arms once", async () => {
	const fx = fixture(); try {
		const draftPath = join(fx.repo, "composer.txt");
		writeFileSync(draftPath, "my unsent draft\n");
		const before = readFileSync(draftPath, "utf8");
		let sends = 0;
		const composer = () => { const text = readFileSync(draftPath, "utf8"); return text.trim() === "" ? "empty" : "draft-present"; };
		const draft = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW, composerState: composer,
			deliver: async () => { sends += 1; return proven; } }));
		expect(draft.outcome).toBe("DRAFT_PRESENT");
		expect(draft.delivered).toBe(false);
		expect(sends).toBe(0);
		expect(readFileSync(draftPath, "utf8")).toBe(before);
		expect(draft.metrics.draft_preserved).toBe(1);
		const unknown = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 1_000, composerState: () => "unknown",
			deliver: async () => { sends += 1; return proven; } }));
		expect(unknown.outcome).toBe("COMPOSER_UNKNOWN");
		expect(unknown.delivered).toBe(false);
		expect(sends).toBe(0);
		writeFileSync(draftPath, "");
		const cleared = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 2_000, composerState: composer,
			deliver: async () => { sends += 1; return proven; } }));
		expect(cleared.outcome).toBe("DELIVERED");
		expect(cleared.delivered).toBe(true);
		expect(sends).toBe(1);
		expect(readFileSync(draftPath, "utf8")).toBe("");
		const again = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 3_000, composerState: composer,
			deliver: async () => { sends += 1; return proven; } }));
		expect(again.outcome).toBe("STALE_SUPPRESSED");
		expect(sends).toBe(1);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.filter(row => row.event === "draft-preserved").length).toBe(2);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("proof draft outcome: live-box WAITING:device and WAITING:owner do not consume digest or escalate", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const deliver = async () => { sends += 1; return proven; };
		for (const waiting of ["WAITING:device", "WAITING:owner"] as const) {
			const waitingData = data({ waiting, next_action: null, actions: [] });
			const first = await dispatchSelfdrive(options(fx, { nextData: waitingData, now: () => NOW, deliver }));
			expect(first.outcome).toBe(waiting);
			expect(first.delivered).toBe(false);
			const later = NOW + (SELFDRIVE_STALL_ESCALATE_MIN + 15) * 60_000;
			const second = await dispatchSelfdrive(options(fx, { nextData: data({ waiting, next_action: null, actions: [], required_facts: build.required_facts,
				input_freshness: Object.fromEntries(build.required_facts.map(name => [name, stageFact(name, later)])) }), now: () => later, deliver }));
			expect(second.outcome).toBe(waiting);
			expect(second.escalation).toBe(false);
			expect(sends).toBe(0);
			const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
			expect(ledger.some(row => row.escalation === true)).toBe(false);
		}
		const resumed = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 2_000, deliver }));
		expect(resumed.outcome).toBe("DELIVERED");
		expect(resumed.delivered).toBe(true);
		expect(sends).toBe(1);
		expect(resumed.metrics.waiting).toBeGreaterThanOrEqual(2);
		expect(resumed.metrics.escalation_sent).toBe(0);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("proof draft outcome: action_invalid is suppressed and does not consume digest", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const deliver = async () => { sends += 1; return proven; };
		const invalid = await dispatchSelfdrive(options(fx, { nextData: data({ stage: "building", worker_action_valid: false }), now: () => NOW, deliver }));
		expect(invalid.outcome).toBe("action_invalid");
		expect(invalid.delivered).toBe(false);
		expect(sends).toBe(0);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.some(row => row.event === "action-invalid" && row.outcome === "action_invalid")).toBe(true);
		expect(invalid.metrics.action_invalid).toBe(1);
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("proof draft outcome: acted/advanced and no_action are recorded from substrate", async () => {
	const fx = fixture(); try {
		let sends = 0;
		const deliver = async () => { sends += 1; return proven; };
		await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW, deliver }));
		const actedAt = NOW + 5 * 60_000;
		const advancedData = data({ stage: "in review", next_action: advised, actions: [advised], required_facts: advised.required_facts,
			stage_fact: stageFact("reviews", actedAt), facts_digest: OTHER_DIGEST,
			input_freshness: Object.fromEntries(advised.required_facts.map(name => [name, stageFact(name, actedAt)])) });
		const advanced = await dispatchSelfdrive(options(fx, { nextData: advancedData, now: () => actedAt, deliver }));
		expect(advanced.outcome).toBe("DELIVERED");
		expect(advanced.metrics.advanced).toBe(1);
		expect(advanced.metrics.acted_within_15m).toBe(1);
		expect(advanced.metrics.acted_within_45m).toBe(1);
		const ledger = readSelfdriveLedger(selfdriveLedgerPath(fx.resultDir));
		expect(ledger.some(row => row.event === "outcome" && row.outcome === "advanced" && row.acted_at !== null)).toBe(true);
		const fx2 = fixture();
		try {
			let sends2 = 0;
			const deliver2 = async () => { sends2 += 1; return proven; };
			await dispatchSelfdrive(options(fx2, { nextData: data(), now: () => NOW, deliver: deliver2 }));
			const late = NOW + 31 * 60_000;
			const unchanged = data({ input_freshness: Object.fromEntries(build.required_facts.map(name => [name, stageFact(name, NOW)])) });
			const result = await dispatchSelfdrive(options(fx2, { nextData: unchanged, now: () => late, deliver: deliver2 }));
			expect(sends2).toBe(1);
			expect(result.metrics.no_action).toBe(1);
			const rows = readSelfdriveLedger(selfdriveLedgerPath(fx2.resultDir));
			expect(rows.some(row => row.event === "outcome" && row.outcome === "no_action")).toBe(true);
		} finally { fx2.tmp.cleanup(); }
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("planted proof draft: dropping composer check, counting status OK as delivery, consuming digest on draft/unproven/waiting, escalating a waiting box or sending a stale ladder action fails by name", async () => {
	const fx = fixture(); try {
		const draftPath = join(fx.repo, "composer.txt");
		writeFileSync(draftPath, "draft body");
		let sends = 0;
		const deliver = async () => { sends += 1; return proven; };
		const draft = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW,
			composerState: () => readFileSync(draftPath, "utf8").trim() === "" ? "empty" : "draft-present", deliver }));
		expect(draft.outcome).toBe("DRAFT_PRESENT");
		expect(sends).toBe(0);
		expect(readFileSync(draftPath, "utf8")).toBe("draft body");
		writeFileSync(draftPath, "");
		const sent = await dispatchSelfdrive(options(fx, { nextData: data(), now: () => NOW + 1_000,
			composerState: () => "empty", deliver }));
		expect(sent.outcome).toBe("DELIVERED");
		expect(sends).toBe(1);
		const statusOk = classifySendResult({ status: "OK" });
		expect(statusOk.proven).toBe(false);
		expect(statusOk.outcome).toBe("DELIVERY_UNPROVEN");
		expect(statusOk.proof_kind).toBe("unproven");
		const fx2 = fixture();
		try {
			let sends2 = 0;
			const unproven = await dispatchSelfdrive(options(fx2, { nextData: data(), now: () => NOW,
				deliver: async () => { sends2 += 1; return { status: "OK", send_result: { rc: 0 } }; } }));
			expect(unproven.outcome).toBe("DELIVERY_UNPROVEN");
			expect(unproven.metrics.delivered).toBe(0);
			const rearmed = await dispatchSelfdrive(options(fx2, { nextData: data(), now: () => NOW + 1_000,
				deliver: async () => { sends2 += 1; return proven; } }));
			expect(rearmed.outcome).toBe("DELIVERED");
			expect(sends2).toBe(2);
		} finally { fx2.tmp.cleanup(); }
		const fx3 = fixture();
		try {
			let sends3 = 0;
			const waitingData = data({ waiting: "WAITING:device", next_action: null, actions: [] });
			await dispatchSelfdrive(options(fx3, { nextData: waitingData, now: () => NOW,
				deliver: async () => { sends3 += 1; return proven; } }));
			const late = NOW + (SELFDRIVE_STALL_ESCALATE_MIN + 10) * 60_000;
			const waited = await dispatchSelfdrive(options(fx3, { nextData: data({ waiting: "WAITING:device", next_action: null, actions: [],
				input_freshness: Object.fromEntries(build.required_facts.map(name => [name, stageFact(name, late)])) }), now: () => late,
				deliver: async () => { sends3 += 1; return proven; } }));
			expect(waited.outcome).toBe("WAITING:device");
			expect(waited.escalation).toBe(false);
			expect(sends3).toBe(0);
			const waitingLedger = readSelfdriveLedger(selfdriveLedgerPath(fx3.resultDir));
			expect(waitingLedger.some(row => row.escalation === true || row.event === "delivery")).toBe(false);
		} finally { fx3.tmp.cleanup(); }
		const fx4 = fixture();
		try {
			let sends4 = 0;
			const invalid = await dispatchSelfdrive(options(fx4, { nextData: data({ stage: "building", worker_action_valid: false }),
				now: () => NOW, deliver: async () => { sends4 += 1; return proven; } }));
			expect(invalid.outcome).toBe("action_invalid");
			expect(sends4).toBe(0);
			const valid = await dispatchSelfdrive(options(fx4, { nextData: data({ stage: "building", worker_action_valid: true,
				next_action: { ...build, station: "claim", bead: "work-1", required_facts: ["repo", "plan", "tracker", "adoption", "ledgers", "admission", "land_route", "seat", "git", "bead_readback", "ready"] },
				required_facts: ["repo", "plan", "tracker", "adoption", "ledgers", "admission", "land_route", "seat", "git", "bead_readback", "ready"] }),
				now: () => NOW + 1_000, deliver: async () => { sends4 += 1; return proven; } }));
			expect(valid.outcome).toBe("DELIVERED");
			expect(sends4).toBe(1);
		} finally { fx4.tmp.cleanup(); }
	} finally { fx.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);
