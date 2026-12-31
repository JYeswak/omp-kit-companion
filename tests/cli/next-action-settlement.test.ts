import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import type { Adapters, NextResult, Observation } from "../../src/next.ts";
import type * as NextModule from "../../src/next.ts";
import { realBoardAdapter } from "../../src/next-action-settlement.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const mod: typeof NextModule = await import(process.env.NEXT_ACTION_MODULE ?? "../../src/next.ts");
const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture", value });
const unknown = (source: string, reason: string): Observation => ({ status: "UNKNOWN", source, value: null, reason });
const build = '- [ ] [a] [build] control: behavior holds `bun test ./control.test.ts` -> rc 0';
const sha = "a".repeat(40);

const baseScope = () => ({ repo: "/fixture/repo", tracker: "/fixture/repo/.beads/beads.db", seat: "PeachLeopard", mission: "nextaction" });
const cursor = (token: number | string = 10, board = "omp-kit") => ({ board, token: String(token) });
const order = (tokens: number[] = [8, 9, 10, 12, 15, 16, 17, 20, 21], board = "omp-kit") =>
	({ board, tokens: tokens.map(token => String(token)) });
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
function adapterFixtures(rows: Record<string, unknown>[], board: () => Observation | Promise<Observation>): Adapters {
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
		board: async () => await board(),
	} as Adapters;
}
async function readNext(repo: string, tmp: string, rows: Record<string, unknown>[], board: () => Observation | Promise<Observation>, agent = "PeachLeopard"): Promise<NextResult> {
	const runtime = {
		run: async (argv: readonly string[]) => {
			if (argv[0] === "git") return runResult(`${realpathSync(repo)}\n`);
			if (argv.includes("--admit")) {
				const planPath = join(repo, "plan", "PLAN.md");
				const planSha = new Bun.CryptoHasher("sha256").update(readFileSync(planPath)).digest("hex");
				return runResult(JSON.stringify({ data: { admission: { verdict: "PASS", diagnostics: [],
					binding: { receipt_sha256: "b".repeat(64), plan_sha256: planSha, projection: rows.map(row => ({ id: row.id })) } } } }));
			}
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
	const scanOrder = order();
	const partialScan = mod.applyScan(scanOrder, state, false, cursor(20), [readyFuture]);
	expect(partialScan.cursor).toEqual(cur);
	expect(partialScan.events).toEqual([readyPrior]);
	// Non-monotone/foreign-board complete scan is also not allowed to drop pending ready state.
	expect(mod.applyScan(scanOrder, state, true, cursor(9), [readyFuture]).events).toEqual([readyPrior]);
	expect(mod.applyScan(scanOrder, state, true, cursor(20, "other-board"), [readyFuture]).cursor).toEqual(cur);
	// Complete scan advances cursor, keeps prior ready and adds ready events strictly after it.
	const scanned = mod.applyScan(scanOrder, state, true, cursor(15), [readyFuture, readyInside, notReady]);
	expect(scanned.cursor).toEqual(cursor(15));
	expect(scanned.events).toEqual([readyPrior, readyFuture, readyInside]);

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
		expect(boardUnknown.code).toBe(3);
		if (boardUnknown.code !== 3) throw Error("board unknown next did not stop");
		expect(boardUnknown.data.stage).toBe("UNKNOWN");
		expect(boardUnknown.data.settlement?.kind).toBe("unknown");
		expect(boardUnknown.data.next_action).toBeNull();
		expect("actions" in boardUnknown.data).toBe(false);
		expect(boardUnknown.commands).toEqual([]);
		expect(boardUnknown.errors[0]?.code).toBe("UNKNOWN");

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
		expect(trackerUnknown.code).toBe(3);
		if (trackerUnknown.code !== 3) throw Error("tracker unknown next did not stop");
		expect(trackerUnknown.data.stage).toBe("UNKNOWN");
		expect(trackerUnknown.data.settlement?.kind).toBe("unknown");
		expect(trackerUnknown.data.next_action).toBeNull();
		expect("actions" in trackerUnknown.data).toBe(false);
		expect(trackerUnknown.commands).toEqual([]);
		expect(trackerUnknown.errors[0]?.code).toBe("UNKNOWN");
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
	const scanned = mod.applyScan(order([10, 20, 21]), afterA, true, cursor(20), [{ cursor: cursor(21), task: "work-B", ready: true }]);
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

test("H03 native next: settled A then claims B; scan regression and duplicate lease refuse", async () => {
	const tmp = ownedTmp("nextaction-h03-native-next");
	try {
		const row = (id: string, status = "open") => ({ id, status, assignee: null, labels: ["mission:skillgrowth"], priority: 1,
			acceptance_criteria: build, description: "", external_ref: `skillgrowth:${id}`, updated_at: "2020-01-01T00:00:00Z" });
		const repo = skillgrowthFixture(tmp, () => known({})).repo;
		const board = (value: unknown) => () => known(value);
		const first = await readNext(repo, tmp.path, [row("bead-a")], board({ configured: true, complete: true,
			cursor: cursor(10), order: order([8, 10, 15]), priorCursor: cursor(8), tasks: [] }));
		expect(first.code).toBe(0);
		if (first.code !== 0) throw Error("A next failed");
		expect(first.data.settlement?.kind).toBe("claim");
		expect(first.data.next_action?.station).toBe("claim");
		expect(first.data.next_action?.bead).toBe("bead-a");
		const second = await readNext(repo, tmp.path, [row("bead-a", "closed"), row("bead-b")], board({ configured: true, complete: true,
			cursor: cursor(15), order: order([8, 10, 15, 16]), priorCursor: cursor(10),
			events: [{ cursor: cursor(16), task: "bead-b", ready: true }], tasks: [] }));
		expect(second.code).toBe(0);
		if (second.code !== 0) throw Error("B next failed");
		expect(second.data.settlement?.kind).toBe("claim");
		expect(second.data.next_action?.station).toBe("claim");
		expect(second.data.next_action?.bead).toBe("bead-b");
		const regressed = await readNext(repo, tmp.path, [row("bead-b")], board({ configured: true, complete: true,
			cursor: cursor(10), order: order([8, 10, 15]), priorCursor: cursor(15), tasks: [] }));
		expect(regressed.data.settlement).toEqual({ kind: "unknown", reason: "scan cursor rejected: regressed or foreign board" });
		expect(regressed.data.next_action).toBeNull();
		const duplicate = await readNext(repo, tmp.path, [row("bead-b")], board({ configured: true, complete: true,
			cursor: cursor(10), order: order([8, 10]), leases: [{ task: "bead-b", actor: "PeachLeopard", revision: 0 }], tasks: [] }));
		expect(duplicate.data.settlement).toEqual({ kind: "unknown", reason: "duplicate claim lease refused: bead-b" });
		expect(duplicate.data.next_action).toBeNull();
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("H03 sequence witness: ready event after read before subscribe; only scoped B is taken", () => {
	const scope = baseScope();
	const foreign = { ...scope, repo: "/fixture/other", tracker: "/fixture/other/.beads/beads.db" };
	const readAt = cursor(1);
	const witness = { board: "omp-kit", tokens: ["1", "event-B", "event-Q"] };
	const initial = { scope, cursor: readAt, leases: [], events: [] as { cursor: ReturnType<typeof cursor>; task: string; ready: boolean }[] };
	expect(mod.classify({ complete: true, scope, cursor: readAt, tasks: [] }, false)).toEqual({ kind: "exhausted" });
	// B and foreign Q arrive after the read but before subscribe; opaque event tokens are ordered by the witness.
	const arrived = [
		{ cursor: cursor("event-B"), task: "scope-B", ready: true },
		{ cursor: cursor("event-Q"), task: "foreign-Q", ready: true },
	];
	const scanned = mod.applyScan(witness, initial, true, readAt, arrived);
	expect(scanned.events.map(event => event.task)).toEqual(["scope-B", "foreign-Q"]);
	const decision = mod.classify({ complete: true, scope, cursor: readAt, tasks: [
		item("scope-B", { eligible: true, priority: 1 }),
		item("foreign-Q", { scope: foreign, eligible: true, priority: 0 }),
	] }, false);
	expect(decision).toEqual({ kind: "claim", lease: { task: "scope-B", actor: "PeachLeopard", revision: 0 } });
	// Equal-sized snapshots differ in eligibility and event position; count never proves exhaustion.
	const idleSameSize = mod.classify({ complete: true, scope, cursor: readAt, tasks: [item("scope-B", { eligible: false })] }, false);
	const busySameSize = mod.classify({ complete: true, scope, cursor: readAt, tasks: [item("scope-B", { eligible: true })] }, false);
	expect(idleSameSize).toEqual({ kind: "exhausted" });
	expect(busySameSize.kind).toBe("claim");
	const later = mod.applyScan(witness, initial, true, cursor("event-Q"), arrived);
	expect(later.cursor).toEqual(cursor("event-Q"));
	expect(later.events.map(event => event.task)).toEqual(["scope-B", "foreign-Q"]);
});

test("H03 Board-only claim: native verb lacks atomic precondition, so scoped hold emits no claim action", async () => {
	const tmp = ownedTmp("nextaction-h03-board-hold");
	try {
		const line = lineFixture(tmp, () => known({ configured: true, complete: true, cursor: cursor(1), order: order([1]),
			tasks: [{ id: "77", eligible: true, held: false, priority: 1, origin: "board", revision: 1 }] }));
		const result = await readNext(line.repo, tmp.path, line.rows, line.board);
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("board-only hold next failed");
		expect(result.data.settlement).toEqual({ kind: "waitHeld", pruned: ["77"] });
		expect(result.data.next_action).toBeNull();
		expect(result.commands).toEqual([]);
		expect(result.warnings.join("\n")).toMatch(/settlement hold: Board-only task 77 requires an atomic expected state\+epoch claim; native Board verb has no precondition/);
		// A newer ready epoch arriving after the read never authorizes claim work without an atomic precondition.
		const staleLine = lineFixture(tmp, () => known({ configured: true, complete: true, cursor: cursor(2), order: order([1, 2]),
			tasks: [{ id: "77", eligible: true, held: false, priority: 1, origin: "board", revision: 2 }] }));
		const stale = await readNext(staleLine.repo, tmp.path, staleLine.rows, staleLine.board);
		expect(stale.data.settlement).toEqual({ kind: "waitHeld", pruned: ["77"] });
		expect(stale.data.next_action).toBeNull();
		expect(stale.commands).toEqual([]);
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("H03 Board adapter pagination: nonterminal cap and bad cursors stay UNKNOWN; terminal exhausts", async () => {
	const tmp = ownedTmp("nextaction-h03-adapter");
	const saved = { url: process.env.BOARD_URL, token: process.env.BOARD_TOKEN, home: process.env.HOME, xdg: process.env.XDG_CONFIG_HOME };
	let mode = "more", calls = 0, scopedRepo = "";
	const requests: string[] = [];
	const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req: Request) {
		const url = new URL(req.url);
		if (url.pathname === "/api/board/me") return Response.json({ actor: "local:user:josh+peachleopard" });
		if (url.pathname !== "/api/board/tasks") return Response.json({ error: { code: "not_found" } }, { status: 404 });
		calls++;
		const after = url.searchParams.get("after") ?? "";
		const query = url.searchParams.get("for") ? "for" : "owner";
		requests.push(`${mode}:${query}:${after}`);
		if (mode === "missing") return Response.json({ tasks: [], has_more: "unknown", cursor: "c1" });
		if (mode === "absent") return Response.json({ tasks: [], cursor: "absent" });
		if (mode === "repeat") return Response.json({ tasks: [], has_more: true, cursor: after === "" ? "same" : "same" });
		if (mode === "terminal") return Response.json({ tasks: [], has_more: false, cursor: "end" });
		if (mode === "terminal-ready") return Response.json({ tasks: [
			{ message: { id: "A", labels: { repo: join(tmp.path, "other"), priority: 0 }, task: { state: "ready", epoch: 1, claim: null,
				for: "local:user:josh+peachleopard" } } },
			{ message: { id: "B", labels: { repo: scopedRepo, priority: 1 }, task: { state: "ready", epoch: 1, claim: null,
				for: null } } },
		], has_more: false, cursor: "end" });
		const page = after === "" ? 0 : after === "cur-1" ? 1 : after === "cur-2" ? 2 : 3;
		const tasks = Array.from({ length: mode === "short" ? 0 : 100 }, (_, i) => ({
			message: { id: String(page * 100 + i), labels: {}, task: { state: "ready", epoch: 1, claim: null,
				for: "local:user:josh+peachleopard" } },
		}));
		return Response.json({ tasks, has_more: true, cursor: `cur-${page + 1}` });
	} });
	try {
		const repo = join(tmp.path, "line");
		mkdirSync(repo, { recursive: true });
		scopedRepo = repo;
		process.env.BOARD_URL = `http://127.0.0.1:${server.port}/api/board`;
		process.env.BOARD_TOKEN = "fixture-token";
		process.env.HOME = tmp.path;
		process.env.XDG_CONFIG_HOME = join(tmp.path, "empty-xdg");
		const board = async () => await realBoardAdapter()({ repo, agent: "PeachLeopard" });
		const line = { repo, rows: [] as Record<string, unknown>[], board };
		const first = await readNext(repo, tmp.path, line.rows, line.board);
		expect(first.code).toBe(3);
		if (first.code !== 3) throw Error("first adapter next did not stop");
		expect(first.data.settlement).toEqual({ kind: "unknown", reason: "incomplete-read" });
		expect(first.data.next_action).toBeNull();
		expect("actions" in first.data).toBe(false);
		expect(calls).toBe(8);
		const firstBatch = requests.slice(0, 8);
		const second = await readNext(repo, tmp.path, line.rows, line.board);
		expect(second.code).toBe(3);
		if (second.code !== 3) throw Error("second adapter next did not stop");
		expect(second.data.settlement).toEqual({ kind: "unknown", reason: "incomplete-read" });
		expect(requests.slice(8, 16)).toEqual(firstBatch);
		expect(calls).toBe(16);
		mode = "missing";
		expect((await readNext(repo, tmp.path, line.rows, line.board)).data.settlement).toEqual({ kind: "unknown", reason: "incomplete-read" });
		mode = "repeat";
		expect((await readNext(repo, tmp.path, line.rows, line.board)).data.settlement).toEqual({ kind: "unknown", reason: "incomplete-read" });
		mode = "short";
		expect((await readNext(repo, tmp.path, line.rows, line.board)).data.settlement).toEqual({ kind: "unknown", reason: "incomplete-read" });
		mode = "absent";
		const absent = await readNext(repo, tmp.path, line.rows, line.board);
		expect(absent.code).toBe(0);
		expect(absent.data.settlement).toEqual({ kind: "exhausted" });
		expect(absent.data.next_action).toBeNull();
		expect(absent.data.actions).toEqual([]);
		mode = "terminal";
		const terminal = await readNext(repo, tmp.path, line.rows, line.board);
		expect(terminal.data.settlement).toEqual({ kind: "exhausted" });
		expect(terminal.data.next_action).toBeNull();
		mode = "terminal-ready";
		const ready = await readNext(repo, tmp.path, line.rows, line.board);
		expect(ready.data.settlement).toEqual({ kind: "waitHeld", pruned: ["B"] });
		expect(ready.data.next_action).toBeNull();
		expect(ready.commands).toEqual([]);
	} finally {
		server.stop(true);
		if (saved.url === undefined) delete process.env.BOARD_URL; else process.env.BOARD_URL = saved.url;
		if (saved.token === undefined) delete process.env.BOARD_TOKEN; else process.env.BOARD_TOKEN = saved.token;
		if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
		if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.xdg;
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("H03 Board adapter withholds completeness on conflicting duplicate task observations", async () => {
	const tmp = ownedTmp("nextaction-h03-board-duplicate");
	const saved = { url: process.env.BOARD_URL, token: process.env.BOARD_TOKEN, home: process.env.HOME, xdg: process.env.XDG_CONFIG_HOME };
	const actor = "local:user:josh+peachleopard";
	let mode = "conflict";
	let repo = "";
	const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req: Request) {
		const url = new URL(req.url);
		if (url.pathname === "/api/board/me") return Response.json({ actor });
		if (url.pathname !== "/api/board/tasks") return Response.json({ error: { code: "not_found" } }, { status: 404 });
		const isFor = url.searchParams.has("for");
		const ready = { message: { id: "A", labels: { repo }, task: { state: "ready", epoch: 1, claim: null, for: actor } } };
		const claimed = { message: { id: "A", labels: { repo }, task: { state: "claimed", epoch: 2, claim: { actor }, for: actor } } };
		const blocked = { message: { id: "A", labels: { repo }, task: { state: "blocked", epoch: 1, claim: null, for: actor } } };
		let tasks: unknown[] = [];
		if (mode === "conflict") tasks = isFor ? [ready] : [claimed];
		else if (mode === "conflict-reversed") tasks = isFor ? [claimed] : [ready];
		else if (mode === "identical") tasks = [ready];
		else if (mode === "identical-blocked-cursors") tasks = [blocked];
		else if (mode === "single") tasks = isFor ? [ready] : [];
		const pageCursor = mode === "identical-blocked-cursors" ? (isFor ? "20" : "10") : "end";
		return Response.json({ tasks, has_more: false, cursor: pageCursor });
	} });
	try {
		repo = join(tmp.path, "line");
		mkdirSync(repo, { recursive: true });
		process.env.BOARD_URL = `http://127.0.0.1:${server.port}/api/board`;
		process.env.BOARD_TOKEN = "fixture-token";
		process.env.HOME = tmp.path;
		process.env.XDG_CONFIG_HOME = join(tmp.path, "empty-xdg");
		const adapter = realBoardAdapter();
		for (const name of ["conflict", "conflict-reversed"]) {
			mode = name;
			const result = await adapter({ repo, agent: "PeachLeopard" });
			expect(result.status, name).toBe("KNOWN");
			expect((result.value as { complete: boolean }).complete, name).toBe(false);
		}
		for (const name of ["identical", "single", "identical-blocked-cursors"]) {
			mode = name;
			const result = await adapter({ repo, agent: "PeachLeopard" });
			expect(result.status, name).toBe("KNOWN");
			expect(result.value as { complete: boolean; tasks: unknown[] }, name).toMatchObject({ complete: true });
			expect((result.value as { tasks: unknown[] }).tasks, name).toHaveLength(1);
			if (name === "identical-blocked-cursors") {
				const task = (result.value as { tasks: { wait?: { cursor?: { token?: string } } }[] }).tasks[0];
				expect(task?.wait?.cursor?.token).toBe("10");
			}
		}
	} finally {
		server.stop(true);
		if (saved.url === undefined) delete process.env.BOARD_URL; else process.env.BOARD_URL = saved.url;
		if (saved.token === undefined) delete process.env.BOARD_TOKEN; else process.env.BOARD_TOKEN = saved.token;
		if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
		if (saved.xdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.xdg;
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("NATIVE PLANT: foreign observation order is unknown and repeated ready event stays once", async () => {
	const mod = await import("../../src/next-action-settlement.ts") as typeof import("../../src/next-action-settlement.ts");
	const scope = baseScope();
	const boardItem = item("t1", { origin: "board", eligible: true, priority: 1 });
	const foreign = { configured: true, complete: true, cursor: cursor(3, "b"), tasks: [boardItem], ownerStop: false,
		order: { board: "foreign", tokens: ["1", "2", "3"] }, events: [], leases: [] };
	const first = mod.settleBoardSnapshot(foreign as never, scope, [boardItem], true, false);
	expect(first.decision).toEqual({ kind: "unknown", reason: "scan cursor rejected: regressed or foreign board" });
	const event = { cursor: cursor(2, "b"), task: "t1", ready: true };
	const repeated = { configured: true, complete: true, cursor: cursor(3, "b"), priorCursor: cursor(1, "b"), tasks: [boardItem],
		ownerStop: false, order: { board: "b", tokens: ["1", "2", "3"] }, events: [event], leases: [] };
	const second = mod.settleBoardSnapshot(repeated as never, scope, [boardItem], true, false);
	expect(second.state.events).toEqual([event]);
});

test("NATIVE PLANT: partial Board snapshot holds deduplicated ready events", async () => {
	const mod = await import("../../src/next-action-settlement.ts") as typeof import("../../src/next-action-settlement.ts");
	const scope = baseScope();
	const ready = { cursor: cursor(2, "b"), task: "t1", ready: true };
	const ignored = { cursor: cursor(2, "b"), task: "t2", ready: false };
	const partial = { configured: true, complete: false, cursor: cursor(3, "b"), priorCursor: cursor(1, "b"), tasks: [],
		ownerStop: false, order: { board: "b", tokens: ["1", "2", "3"] }, events: [ready, ready, ignored], leases: [] };
	const result = mod.settleBoardSnapshot(partial as never, scope, [], false, false);
	expect(result.decision).toEqual({ kind: "unknown", reason: "incomplete-read" });
	expect(result.state.events).toEqual([ready]);
});

test("NATIVE PLANT: foreign Board task id does not shadow scoped tracker row", async () => {
	const tmp = ownedTmp("nextaction-foreign-shadow");
	try {
		const repo = skillgrowthFixture(tmp, () => known({})).repo;
		const foreign = { ...baseScope(), repo: "/fixture/other", tracker: "/fixture/other/.beads/beads.db" };
		const result = await readNext(repo, tmp.path, [{
			id: "bead-b", status: "open", assignee: null, labels: ["mission:skillgrowth"], priority: 1,
			acceptance_criteria: build, description: "", external_ref: "skillgrowth:bead-b", updated_at: "2020-01-01T00:00:00Z" }],
			() => known({ configured: true, complete: true, cursor: cursor(10), order: order([8, 10, 15]), priorCursor: cursor(8),
				tasks: [{ id: "bead-b", eligible: true, held: false, priority: 1, origin: "board", scope: foreign }], events: [], leases: [] }));
		expect(result.code).toBe(0);
		expect(result.data.settlement?.kind).toBe("claim");
		expect(result.data.next_action?.bead).toBe("bead-b");
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);
