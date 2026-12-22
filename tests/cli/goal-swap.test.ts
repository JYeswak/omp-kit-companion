import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp, cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { goalSwap, type GoalSwapInput } from "../../src/goal-swap.ts";
import type { TernObserverIo, TernRuntimeBinding } from "../../src/plane-tern.ts";
import type { TernDeliverResult } from "../../src/send.ts";

const BLOCK = "4117";
const SESSION = "skillgrowth";
const OBJECTIVE = "Ship the release – verify every gate";
const PREVIOUS_ID = "old-goal-1";
const FRESH_ID = "fresh-goal-2";

const assistantEntry = (id: string, parentId: string | null, text = "ready") =>
	JSON.stringify({ type: "message", id, parentId, message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) + "\n";

function goalEntry(id: string, parentId: string, goalId: string, objective: string, status = "active") {
	return JSON.stringify({ type: "mode_change", id, parentId, mode: "goal", data: { goal: { id: goalId, objective, status, createdAt: 1, updatedAt: 1 } } }) + "\n";
}

function goallessEntry(id: string, parentId: string) {
	return JSON.stringify({ type: "mode_change", id, parentId, mode: "none" }) + "\n";
}

const BINDING: TernRuntimeBinding = {
	sessionId: "sess-1", sessionFile: "", sessionUuid: "uuid-1", paneId: BLOCK,
	foregroundPid: 4242, foregroundName: "omp", foregroundStarted: "2026-12-21T00:00:00Z",
	foregroundArgv: ["omp"], cwd: "/repo",
};

type Scenario = {
	confirm: boolean;
	confirmAfterPolls?: number;
	proofGoalId?: string;
	proofObjective?: string;
	setResult?: TernDeliverResult;
	windowKey?: string;
	neverGrow?: boolean;
	composerDraft?: boolean;
	liveset?: "asleep" | "operator-only";
};

async function swapFixture(scenario: Scenario) {
	const root = ownedTmp("goal-swap", { root: resolve(import.meta.dir, "../../var/agent-tmp") });
	const sessionFile = join(root.path, "session.jsonl");
	mkdirSync(root.path, { recursive: true });
	const header = JSON.stringify({ type: "session", version: 3, id: "sess-1", cwd: "/repo" }) + "\n";
	const initial = header + assistantEntry("m1", null) + goalEntry("g1", "m1", PREVIOUS_ID, "Previous objective");
	writeFileSync(sessionFile, initial);
	const binding = { ...BINDING, sessionFile };
	let dropDispatched = false;
	let confirmSeen = false;
	let keysAnswered = false;
	let setCalls = 0;
	const io: TernObserverIo = {
		run(argv) {
			if (argv.includes("send") && argv.includes("/goal drop")) {
				dropDispatched = true;
				return { code: 0, out: "" };
			}
			return { code: 0, out: "" };
		},
		readSessionFile(path) {
			return path === sessionFile && existsSync(path) ? readFileSync(path, "utf8") : null;
		},
		wait: async () => {},
	};
	const input: GoalSwapInput = {
		seat: { session: SESSION, pane: `tern:${BLOCK}`, windowKey: scenario.windowKey ?? "", cwd: "/repo" },
		objective: OBJECTIVE,
		io,
		env: { HOME: root.path, XDG_STATE_HOME: join(root.path, "state") },
		pollMs: 1,
		deadlineMs: 50,
		wait: async () => {},
		observe: async () => ({
			state: "IDLE", working: false, oracleBusy: false, sessionFile, sessionSha: "sha",
			sessionCursorBytes: initial.length, sessionLeafId: "g1", fg: null, runtimeBinding: binding,
			evidence: [], reason: null, goal: null,
		}),
		identify: async () => ({ status: "IDENTIFIED", agent: "RoseSquirrel", binding: "runtime-verified", cwdOk: true, runtimeBinding: binding }),
		capture(argv) {
			if (argv.includes("capture") && scenario.composerDraft) {
				return { code: 0, out: "╭──\n❯ draft text\n╰──" };
			}
			if (scenario.confirm && (scenario.confirmAfterPolls ?? 0) === 0) {
				confirmSeen = true;
				return { code: 0, out: "Drop goal?\nYes  No" };
			}
			return { code: 0, out: "composer ready" };
		},
		sendKeys(argv) {
			keysAnswered = true;
			if (scenario.confirm && !scenario.neverGrow) {
				writeFileSync(sessionFile, initial + goallessEntry("g2", "g1"));
			}
			return { code: 0, out: "" };
		},
		setGoal: async (deliveryInput) => {
			setCalls += 1;
			const goalId = scenario.proofGoalId ?? FRESH_ID;
			const objective = scenario.proofObjective ?? OBJECTIVE;
			if (scenario.setResult !== undefined) return scenario.setResult;
			return {
				status: "OK", marker: "", sends: 1, sessionFile, offset: null, drop_path: null,
				detail: "proven", code: "OK",
				goalProof: { goalId, objective, journalSessionId: "sess-1", journalIdentity: null, journalSha256: "sha" },
			} satisfies TernDeliverResult;
		},
	};
	if (scenario.liveset !== undefined) {
		const cfg = join(root.path, ".config", "omp-kit", "fleet-liveset.v1.json");
		mkdirSync(join(root.path, ".config", "omp-kit"), { recursive: true });
		writeFileSync(cfg, JSON.stringify({
			schema_version: 1, enforcement: "enforce",
			rows: [{ project: "/repo", seat: `tern:${BLOCK}`, live: scenario.liveset === "operator-only", reason: "test", decision_id: "D1", ...(scenario.liveset === "operator-only" ? { wake: "operator-only" } : {}) }],
		}));
	}
	return { root, input, state: () => ({ dropDispatched, confirmSeen, keysAnswered, setCalls }) };
}

test("GOALSWAP_OK: drop, confirmation answer, then set proves fresh goal id and exact objective", async () => {
	const f = await swapFixture({ confirm: true });
	try {
		const result = await goalSwap(f.input);
		expect(result).toEqual({
			ok: true, goalId: FRESH_ID, objective: OBJECTIVE, sessionFile: join(f.root.path, "session.jsonl"), previousGoalId: PREVIOUS_ID,
		});
		expect(f.state()).toEqual({ dropDispatched: true, confirmSeen: true, keysAnswered: true, setCalls: 1 });
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: missing confirmation prevents the set", async () => {
	const f = await swapFixture({ confirm: false });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "GOALSWAP_CONFIRM_MISSING" });
		expect(f.state()).toEqual({ dropDispatched: true, confirmSeen: false, keysAnswered: false, setCalls: 0 });
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: stale goal id cannot earn success", async () => {
	const f = await swapFixture({ confirm: true, proofGoalId: PREVIOUS_ID });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "GOALSWAP_STALE_ID" });
		expect(f.state().setCalls).toBe(1);
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: different objective cannot earn success", async () => {
	const f = await swapFixture({ confirm: true, proofObjective: "A different objective" });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "GOALSWAP_OBJECTIVE_MISMATCH" });
		expect(f.state().setCalls).toBe(1);
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: journal that never grows past the cursor refuses before the set", async () => {
	const f = await swapFixture({ confirm: true, neverGrow: true });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "GOALSWAP_DROP_UNPROVEN" });
		expect(f.state()).toMatchObject({ dropDispatched: true, keysAnswered: true, setCalls: 0 });
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: enforcing liveset asleep refuses before the drop is typed", async () => {
	const f = await swapFixture({ confirm: true, liveset: "asleep" });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "LIVESET_ASLEEP" });
		expect(f.state()).toEqual({ dropDispatched: false, confirmSeen: false, keysAnswered: false, setCalls: 0 });
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: enforcing liveset operator-only refuses before the drop is typed", async () => {
	const f = await swapFixture({ confirm: true, liveset: "operator-only" });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "LIVESET_OPERATOR_ONLY" });
		expect(f.state()).toEqual({ dropDispatched: false, confirmSeen: false, keysAnswered: false, setCalls: 0 });
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_REFUSES: composer draft refuses before typing the drop", async () => {
	const f = await swapFixture({ confirm: true, composerDraft: true });
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: false, code: "GOALSWAP_COMPOSER_DRAFT" });
		expect(f.state()).toEqual({ dropDispatched: false, confirmSeen: false, keysAnswered: false, setCalls: 0 });
	} finally { f.root.cleanup(); }
});

test("GOALSWAP_OK: non-default window key addresses drop, capture and Enter", async () => {
	const f = await swapFixture({ confirm: true, windowKey: "ep-7" });
	const seen: string[][] = [];
	const originalRun = f.input.io!.run;
	f.input.io!.run = (argv, env) => { seen.push(argv); return originalRun(argv, env); };
	const originalKeys = f.input.sendKeys!;
	f.input.sendKeys = (argv, env) => { seen.push(argv); return originalKeys(argv, env); };
	try {
		const result = await goalSwap(f.input);
		expect(result).toMatchObject({ ok: true, goalId: FRESH_ID });
		const drop = seen.find(argv => argv.includes("/goal drop"));
		expect(drop).toContain("--window");
		expect(drop).toContain("ep-7");
		const keys = seen.find(argv => argv.includes("keys"));
		expect(keys).toBeDefined();
		expect(keys).toContain("--window");
		expect(keys).toContain("ep-7");
	} finally { f.root.cleanup(); }
});

afterEach(() => { cleanupAllOwnedTmp(); });
