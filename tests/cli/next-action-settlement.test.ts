import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import type { Adapters, NextResult, Observation } from "../../src/next.ts";
import type * as NextModule from "../../src/next.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const mod: typeof NextModule = await import(process.env.NEXT_ACTION_MODULE ?? "../../src/next.ts");
const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture", value });
const unknown = (source: string, reason: string): Observation => ({ status: "UNKNOWN", source, value: null, reason });
const build = '- [ ] [a] [build] control: behavior holds `bun test control.test.ts` -> rc 0';
const sha = "a".repeat(40);

const baseScope = () => ({ repo: "/fixture/repo", tracker: "/fixture/repo/.beads/beads.db", seat: "PeachLeopard", mission: "nextaction" });
const cursor = (position = 10, board = "omp-kit") => ({ board, position });
const item = (id: string, fields: Record<string, unknown> = {}) => ({
	id, scope: baseScope(), eligible: false, held: false, priority: 2, wait: null, ...fields,
});
const waitKey = (task: string, owner = "josh", event = "owner-decision", revision = 2, at = cursor()) =>
	({ task, owner, event, revision, cursor: at });

function runResult(stdoutText: string, rc = 0): RunResult {
	const encoder = new TextEncoder();
	const stdout = encoder.encode(stdoutText), stderr = new Uint8Array();
	return { rc, stdout, stderr, timed_out: false, truncated: false, elapsed_s: 0, killed: false,
		total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
}
function adapterFixtures(rows: Record<string, unknown>[], board: () => Observation): Adapters {
	return {
		issues: async () => known(rows),
		ready: async () => known(rows.filter(row => row.status === "open")),
		cycles: async () => known([]),
		blocked: async () => known([]),
		triage: async () => known({ triage: { quick_wins: [], recommendations: [] } }),
		git: async () => known({ ahead: 0, head: sha, parent: sha }),
		changes: async () => known({ paths: [], diffText: "" }),
		acks: async () => known([]),
		scratch: async () => known({ data: { sessions: [] } }),
		pulse: async () => known({}),
		sitrep: async () => known({}),
		board: async () => board(),
	} as Adapters;
}
async function readNext(repo: string, tmp: string, rows: Record<string, unknown>[], board: () => Observation, agent = "PeachLeopard"): Promise<NextResult> {
	const runtime = {
		run: async (argv: readonly string[]) => {
			if (argv[0] === "git") return runResult(`${realpathSync(repo)}\n`);
			throw Error(`unexpected fixture command ${argv.join(" ")}`);
		},
		now: () => 1_000_000,
		scratchRoot: join(tmp, "scratch"),
	};
	return mod.next({ role: "worker", repo, agent, kitVersion: "fixture" }, adapterFixtures(rows, board), runtime);
}
function lineFixture(tmp: { path: string }, board: () => Observation) {
	const repo = join(tmp.path, "line");
	mkdirSync(repo, { recursive: true });
	return { repo, rows: [] as Record<string, unknown>[], board };
}
function skillgrowthFixture(tmp: { path: string }, board: () => Observation) {
	const repo = join(tmp.path, "skill-library-growth");
	mkdirSync(join(repo, "plan"), { recursive: true });
	mkdirSync(join(repo, ".omp"), { recursive: true });
	const planMd = "# Work plan\n";
	writeFileSync(join(repo, "plan", "PLAN.md"), planMd);
	writeFileSync(join(repo, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
	const planSha = new Bun.CryptoHasher("sha256").update(planMd).digest("hex");
	writeFileSync(join(repo, ".omp", "plan.toml"),
		'[plan]\nname = "skillgrowth"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["skillgrowth"]\nscope_labels = []\n' +
		'[land]\nci_mode = "none"\nland_route = "exact-parent-no-ci"\ndecision_path = "plan/decision.md"\n');
	writeFileSync(join(repo, ".omp", "adoption.json"), JSON.stringify({ schema: 1, plan_name: "skillgrowth",
		plan_path: "plan/PLAN.md", plan_sha256: planSha, mission: "skillgrowth", missions: ["skillgrowth"], scope_labels: [],
		legacy_acceptance: true, legacy_rows: 1,
		land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2020-01-01-01" } }));
	const rows = [{ id: "sg-closed", status: "closed", assignee: null, labels: ["mission:skillgrowth"],
		external_ref: "skillgrowth:closed-work", priority: 1, acceptance_criteria: build }];
	return { repo, rows, board };
}

test("H03 classification: eligible claims, held waits, owner key listens, empty exhausts, partial unknown", () => {
	const scope = baseScope(), cur = cursor();
	const held = item("held-1", { held: true, priority: 0 });
	const eligibleTop = item("eligible-2", { eligible: true, priority: 1 });
	const eligibleLow = item("eligible-3", { eligible: true, priority: 3 });
	const evidence = (tasks: ReturnType<typeof item>[], complete = true) => ({ complete, scope, cursor: cur, tasks });

	// Held work never blocks an independent eligible task; the highest eligible task is claimed.
	const claimed = mod.classify(evidence([held, eligibleLow, eligibleTop]), false);
	expect(claimed.kind).toBe("claim");
	if (claimed.kind === "claim") expect(claimed.lease).toEqual({ task: "eligible-2", actor: "PeachLeopard", revision: 0 });
	expect(mod.bestEligible(evidence([eligibleLow, eligibleTop]))?.id).toBe("eligible-2");

	// No eligible + held/in-flight records pruned held reasons and waits.
	const waitHeld = mod.classify(evidence([held]), false);
	expect(waitHeld.kind).toBe("waitHeld");
	if (waitHeld.kind === "waitHeld") expect(waitHeld.pruned).toEqual(["held-1"]);
	expect(mod.bestEligible(evidence([held]))).toBeNull();

	// An owner-blocked task has a real wait key (owner/event + revision/cursor), not a Bool:
	// it listens with a reason and is not exhausted; adding eligible B still claims B.
	const key = waitKey("owner-blocked-1", "josh", "owner-decision", 4, cur);
	const blocked = item("owner-blocked-1", { wait: key });
	const listened = mod.classify(evidence([blocked]), false);
	expect(listened.kind).toBe("listen");
	if (listened.kind === "listen") {
		expect(listened.key).toEqual(key);
		expect(listened.reason).toContain("owner-blocked-1:josh:owner-decision:4@omp-kit:10");
	}
	expect(mod.bestEligible(evidence([blocked]))).toBeNull();
	const blockedWithEligible = mod.classify(evidence([blocked, eligibleTop]), false);
	expect(blockedWithEligible.kind).toBe("claim");
	if (blockedWithEligible.kind === "claim") expect(blockedWithEligible.lease.task).toBe("eligible-2");

	// Truly empty complete scope exhausts; explicit owner stop is separate; partial read is UNKNOWN.
	expect(mod.classify(evidence([]), false).kind).toBe("exhausted");
	expect(mod.classify(evidence([eligibleTop]), true).kind).toBe("ownerStop");
	const partial = mod.classify(evidence([eligibleTop], false), false);
	expect(partial).toEqual({ kind: "unknown", reason: "incomplete-read" });
	// Direct theorem-shaped implications: wait/listen imply no eligible work.
	const waitOnly = mod.classify(evidence([held]), false);
	expect(waitOnly.kind === "waitHeld" && mod.bestEligible(evidence([held])) === null).toBe(true);
	expect(listened.kind === "listen" && mod.bestEligible(evidence([blocked])) === null).toBe(true);
});

test("H03 dogfood: Line held claim is not plan-kickoff and SkillGrowth is not drained", async () => {
	const tmp = ownedTmp("nextaction-h03-dogfood");
	try {
		const boardHeld = (id: string) => () => known({ configured: true, complete: true, cursor: cursor(7),
			tasks: [{ id, eligible: false, held: true, priority: 0 }] });
		// Line has no plan selector stage, but a scoped claimed Board task is held.
		const line = lineFixture(tmp, boardHeld("277075"));
		const lineResult = await readNext(line.repo, tmp.path, line.rows, line.board);
		expect(lineResult.code).toBe(0);
		if (lineResult.code !== 0) throw Error("line next failed");
		expect(lineResult.data.stage).toBe("no plan");
		expect(lineResult.data.settlement?.kind).toBe("waitHeld");
		expect(lineResult.data.next_action?.station).not.toBe("plan-kickoff");
		expect(lineResult.data.next_action).toBeNull();
		expect(lineResult.warnings.join("\n")).toMatch(/settlement waitHeld: .*277075/);

		// SkillGrowth has a drained plan selector with open=0, but a scoped claim held.
		const sg = skillgrowthFixture(tmp, boardHeld("277177"));
		const sgResult = await readNext(sg.repo, tmp.path, sg.rows, sg.board);
		expect(sgResult.code).toBe(0);
		if (sgResult.code !== 0) throw Error("sg next failed");
		expect(sgResult.data.stage).toBe("drained");
		expect(sgResult.data.settlement?.kind).toBe("waitHeld");
		expect(sgResult.data.next_action?.station).not.toBe("plan-drained");
		expect(sgResult.data.next_action).toBeNull();
		expect(sgResult.warnings.join("\n")).toMatch(/settlement waitHeld: .*277177/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("H03 control: genuinely empty scope exhausts and owner hold listens with reason", async () => {
	const tmp = ownedTmp("nextaction-h03-control");
	try {
		const line = lineFixture(tmp, () => known({ configured: true, complete: true, cursor: cursor(3), tasks: [] }));
		const empty = await readNext(line.repo, tmp.path, line.rows, line.board);
		expect(empty.code).toBe(0);
		if (empty.code !== 0) throw Error("empty next failed");
		expect(empty.data.settlement?.kind).toBe("exhausted");
		expect(empty.data.next_action).toBeNull();
		expect(empty.warnings.join("\n")).toMatch(/settlement exhausted: complete empty scope at omp-kit:3/);

		const key = waitKey("owner-hold", "josh", "owner-decision", 3, cursor(3));
		const ownerTmp = ownedTmp("nextaction-h03-owner");
		const owner = lineFixture(ownerTmp, () => known({ configured: true, complete: true, cursor: cursor(3),
			tasks: [{ id: "owner-hold", eligible: false, held: false, priority: 1, wait: key }] }));
		try {
			const held = await readNext(owner.repo, ownerTmp.path, owner.rows, owner.board);
			expect(held.code).toBe(0);
			if (held.code !== 0) throw Error("owner next failed");
			expect(held.data.settlement?.kind).toBe("listen");
			if (held.data.settlement?.kind === "listen") expect(held.data.settlement.key).toEqual(key);
			expect(held.data.waiting).toBe("WAITING:owner");
			expect(held.data.next_action).toBeNull();
			expect(held.warnings.join("\n")).toMatch(/settlement listen: owner-hold:josh:owner-decision:3@omp-kit:3/);
		} finally { ownerTmp.cleanup(); }
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("H03 partial scan and duplicate claim: unknown holds cursor and ready events; no second lease", async () => {
	const scope = baseScope(), cur = cursor(10);
	const readyPrior = { cursor: cursor(8), task: "prior", ready: true };
	const readyFuture = { cursor: cursor(16), task: "future", ready: true };
	const readyInside = { cursor: cursor(12), task: "inside", ready: true };
	const notReady = { cursor: cursor(17), task: "not-ready", ready: false };
	const state = { scope, cursor: cur, leases: [], events: [readyPrior] };

	// Partial read: no claim, unknown decision, and scan leaves cursor/pending events untouched.
	const partialEv = { complete: false, scope, cursor: cur, tasks: [item("eligible-1", { eligible: true })] };
	expect(mod.classify(partialEv, false)).toEqual({ kind: "unknown", reason: "incomplete-read" });
	const partialScan = mod.applyScan(state, false, cursor(20), [readyFuture]);
	expect(partialScan.cursor).toEqual(cur);
	expect(partialScan.events).toEqual([readyPrior]);
	// Non-monotone/foreign-board complete scan is also not allowed to drop pending ready state.
	expect(mod.applyScan(state, true, cursor(9), [readyFuture]).events).toEqual([readyPrior]);
	expect(mod.applyScan(state, true, cursor(20, "other-board"), [readyFuture]).cursor).toEqual(cur);
	// Complete scan advances cursor, keeps prior ready and adds ready events strictly after it.
	const scanned = mod.applyScan(state, true, cursor(15), [readyFuture, readyInside, notReady]);
	expect(scanned.cursor).toEqual(cursor(15));
	expect(scanned.events).toEqual([readyPrior, readyFuture]);

	// A claim on a task with an existing lease is refused and cannot create a second lease.
	const leaseA = { task: "task-A", actor: "PeachLeopard", revision: 0 };
	const claimed = mod.claimLease(state, leaseA);
	expect(claimed).not.toBeNull();
	if (!claimed) throw Error("first claim refused");
	expect(mod.leaseFor(leaseA, claimed.leases)).toBe(true);
	expect(mod.claimLease(claimed, leaseA)).toBeNull();
	expect(mod.claimLease(claimed, { ...leaseA, actor: "OtherSeat", revision: 1 })).toBeNull();
	expect(claimed.leases.filter(lease => lease.task === "task-A")).toHaveLength(1);

	// Partial Board and tracker reads surface as UNKNOWN in the native consumer, never idle/empty.
	const tmp = ownedTmp("nextaction-h03-partial");
	try {
		const line = lineFixture(tmp, () => unknown("Board settlement /tasks", "Board /tasks answered HTTP 503"));
		const boardUnknown = await readNext(line.repo, tmp.path, line.rows, line.board);
		expect(boardUnknown.code).toBe(0);
		if (boardUnknown.code !== 0) throw Error("board unknown next failed");
		expect(boardUnknown.data.stage).toBe("UNKNOWN");
		expect(boardUnknown.data.settlement?.kind).toBe("unknown");
		expect(boardUnknown.data.next_action).toBeNull();
		expect(boardUnknown.commands).toEqual([]);

		const partialRepo = join(tmp.path, "partial-tracker");
		mkdirSync(join(partialRepo, ".omp"), { recursive: true });
		mkdirSync(join(partialRepo, "plan"), { recursive: true });
		writeFileSync(join(partialRepo, "plan", "PLAN.md"), "# Work plan\n");
		writeFileSync(join(partialRepo, ".omp", "plan.toml"),
			'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n');
		const trackerUnknown = await mod.next({ role: "worker", repo: partialRepo, agent: "PeachLeopard", kitVersion: "fixture" },
			{ ...adapterFixtures([], () => known({ configured: true, complete: true, cursor: cursor(4), tasks: [] })),
				issues: async () => unknown("br list", "tracker read failed") } as Adapters,
			{ run: async argv => argv[0] === "git" ? runResult(`${realpathSync(partialRepo)}\n`) : runResult("", 1),
				now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(trackerUnknown.code).toBe(0);
		if (trackerUnknown.code !== 0) throw Error("tracker unknown next failed");
		expect(trackerUnknown.data.stage).toBe("UNKNOWN");
		expect(trackerUnknown.data.settlement?.kind).toBe("unknown");
		expect(trackerUnknown.data.next_action).toBeNull();
		expect(trackerUnknown.commands).toEqual([]);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("H03 completion: settled A then claims B with no human instruction", () => {
	const scope = baseScope();
	const state0 = { scope, cursor: cursor(10), leases: [], events: [] as { cursor: ReturnType<typeof cursor>; task: string; ready: boolean }[] };
	const evA = { complete: true, scope, cursor: cursor(10), tasks: [item("work-A", { eligible: true, priority: 0 })] };
	const first = mod.classify(evA, false);
	expect(first.kind).toBe("claim");
	if (first.kind !== "claim") throw Error("A not claimed");
	expect(first.lease.task).toBe("work-A");
	const afterA = mod.claimLease(state0, first.lease);
	expect(afterA).not.toBeNull();
	if (!afterA) throw Error("A lease refused");
	// A is settled; a ready event advances the Board cursor and B is now the only eligible task.
	const scanned = mod.applyScan(afterA, true, cursor(20), [{ cursor: cursor(21), task: "work-B", ready: true }]);
	expect(scanned.cursor).toEqual(cursor(20));
	expect(scanned.events.some(event => event.task === "work-B" && event.ready)).toBe(true);
	const evB = { complete: true, scope, cursor: cursor(20), tasks: [
		item("work-A", { eligible: false, held: false }),
		item("work-B", { eligible: true, priority: 0 }),
	] };
	const second = mod.classify(evB, false);
	expect(second.kind).toBe("claim");
	if (second.kind !== "claim") throw Error("B not claimed");
	expect(second.lease).toEqual({ task: "work-B", actor: "PeachLeopard", revision: 0 });
	const afterB = mod.claimLease(scanned, second.lease);
	expect(afterB).not.toBeNull();
	if (!afterB) throw Error("B lease refused");
	expect(afterB.leases.map(lease => lease.task)).toEqual(["work-B", "work-A"]);
	expect(afterB.leases).toHaveLength(2);
});
