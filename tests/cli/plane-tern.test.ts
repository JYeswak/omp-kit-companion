import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, closeSync, mkdirSync, openSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";

import {
	classifyTernObservation,
	defaultTernIo,
	identifyTernSeat,
	locateBlock,
	observeTernSeat,
	parseSessionJournal as parseSessionJournalImpl,
	parseSessionJournalTail,
	parseSessionView,
	parseTernInspection,
	parseTernProcess,
	readSessionTail,
	readSessionView,
	resolveDaemonSocket,
	resolveTernWindow,
	SESSION_HEAD_BYTES,
	SESSION_TAIL_WINDOW_BYTES,
	sessionJournalDecision,
	ternWindowArgv,
	ternWindowEnv,
} from "../../src/plane-tern.ts";
import type { TernObserverIo, SessionJournalResult } from "../../src/plane-tern.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { buildTernProofKey, proveTernEntry } from "../../src/send.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/** Every journal fixture this file parses; the bounded-tail equivalence test at the end replays them all. */
const journalCorpus = new Set<string>();
function parseSessionJournal(text: string): SessionJournalResult {
	journalCorpus.add(text);
	return parseSessionJournalImpl(text);
}


const seat = { session: "Default", pane: "123", windowKey: "window-1", cwd: "/repo", identityProject: "/repo" };
const inspectFixture = {
	sessions: [{ id: 41, name: "Default", shown: true, tabs: [{ id: 42, number: 1, name: "test", shown: true,
		zoomed: false, blocks: [{ id: 123, cwd: "/repo", program: "/bin/zsh", title: "shell", exited: null }] }] }],
	panes: [{ pane: 123, cwd: "/repo", exited: null, working: false, omp_session_file: "/sessions/session-1.jsonl",
		program: "/bin/zsh", args: ["-l"], title: "shell" }],
	clients: [],
	detached: [],
};

const header = JSON.stringify({ type: "session", version: 3, id: "session-1", timestamp: "2026-10-16T00:00:00.000Z", cwd: "/repo" });
const user = JSON.stringify({ type: "message", id: "user-1", parentId: null, timestamp: "2026-10-16T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "seed café" }] } });
const assistant = JSON.stringify({ type: "message", id: "assistant-1", parentId: "user-1", timestamp: "2026-10-16T00:00:02.000Z", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } });
const terminalJournal = [header, user, assistant, JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-1", timestamp: "2026-10-16T00:00:03.000Z", activeLeafId: "assistant-1" })].join("\n") + "\n";

test("Tern inspect binds the configured session and block without rejecting a shell-backed agent", async () => {
	const result = parseTernInspection(inspectFixture, seat);
	expect(result).toMatchObject({ status: "FOUND", sessionId: "41", sessionName: "Default", paneId: "123",
		cwd: "/repo", working: false, exited: null, sessionFile: "/sessions/session-1.jsonl" });
});

test("Tern inspect refuses a block that is not in the configured session", async () => {
	const result = parseTernInspection(inspectFixture, { ...seat, session: "Other" });
	expect(result).toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND" });
});

// TERNADDR1 (ompkit-fixjo): the tab a block lives in is DERIVED from `tern inspect --json`; the configured fleet
// session name is only checked against the derived session/tab (name or id). Nothing about names is assumed in
// code. The fixture mirrors the live tree shape (one session holding tabs); its names are arbitrary.
const fleetInspect = {
	sessions: [{ id: 4, name: "Default", shown: true, tabs: [
		{ id: 55834574849, number: 1, name: "omp-chief", shown: true, zoomed: false,
			blocks: [{ id: 1756641624081, cwd: "/repo", program: "/bin/zsh", title: "chief", exited: null }] },
		{ id: 55834574850, number: 2, name: "omp-test", shown: true, zoomed: false,
			blocks: [{ id: 5, cwd: "/repo", program: "/bin/zsh", title: "director", exited: null }] },
	] }],
	panes: [
		{ pane: 1756641624081, cwd: "/repo", exited: null, working: false, omp_session_file: "/sessions/chief.jsonl", program: "/bin/zsh", args: ["-l"], title: "chief" },
		{ pane: 5, cwd: "/repo", exited: null, working: true, omp_session_file: "/sessions/director.jsonl", program: "/bin/zsh", args: ["-l"], title: "director" },
	],
	clients: [],
	detached: [],
};

test("TERNADDR1: the block's tab is derived and the configured name checks against it (planted: old code refused SEAT_REBOUND)", () => {
	const result = parseTernInspection(fleetInspect, { session: "omp-chief", pane: "tern:1756641624081", windowKey: "", cwd: "/repo" });
	expect(result).toMatchObject({ status: "FOUND", sessionId: "4", sessionName: "Default", paneId: "1756641624081", sessionFile: "/sessions/chief.jsonl" });
});

test("TERNADDR1: a tab id checks too; a block that lives in another tab is SEAT_REBOUND naming where it is", () => {
	expect(parseTernInspection(fleetInspect, { session: "55834574850", pane: "5", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "FOUND", paneId: "5", working: true });
	expect(parseTernInspection(fleetInspect, { session: "omp-test", pane: "tern:1756641624081", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND", reason: expect.stringContaining("tab omp-chief") });
});

test("TERNADDR1: a block in no tab is DEAD only when its configured session exists; the same block appearing twice is UNKNOWN", () => {
	expect(parseTernInspection(fleetInspect, { session: "Default", pane: "999", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "DEAD", reason: "PANE_MISSING_FROM_CONFIGURED_SESSION" });
	expect(parseTernInspection(fleetInspect, { session: "omp-test", pane: "999", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND" });
	const twice = { ...fleetInspect, sessions: [{ ...fleetInspect.sessions[0]!, tabs: [...fleetInspect.sessions[0]!.tabs, { ...fleetInspect.sessions[0]!.tabs[0]!, id: 99, number: 3 }] }] };
	expect(parseTernInspection(twice, { session: "omp-chief", pane: "tern:1756641624081", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "UNKNOWN", reason: "INSPECT_BLOCK_AMBIGUOUS" });
	expect(parseTernInspection(fleetInspect, { session: "Default", pane: "tern:1756641624081", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "FOUND", sessionId: "4" });
});
test("SENDANY1: derive the block's Tern session when no fleet binding exists", () => {
	const result = locateBlock(fleetInspect, "1756641624081", "");
	expect(result).toMatchObject({ status: "ok", sessionId: "4", sessionName: "Default", tabId: "55834574849", tabName: "omp-chief" });
});

// WAKEBIGID1 (ompkit-774u.82): Tern browser and picture-in-picture blocks carry 64-bit ids above 2^53. Live on
// 2026-11-01 one pip block (9275462912049159) in another tab made locateBlock refuse the whole snapshot, so every
// send and mail wake to every seat failed PLANE_SEAT_UNBOUND. The id is parsed from the raw JSON text, as Tern emits it.
test("WAKEBIGID1: an unrelated 64-bit block id never hides the configured seat; a non-integer id is still schema drift", () => {
	const raw = JSON.stringify(fleetInspect).replace('"blocks":[{"id":5,', '"blocks":[{"id":9275462912049159,"cwd":"/repo","program":"","browser":"about:blank"},{"id":5,');
	expect(raw).toContain("9275462912049159");
	expect(parseTernInspection(raw, { session: "omp-test", pane: "5", windowKey: "", cwd: "/repo" })).toMatchObject({ status: "FOUND", paneId: "5" });
	const io = { ...defaultTernIo(), run: (argv: string[]) => argv[0] === "tern" && argv.includes("inspect")
		? { code: 0, out: raw } : { code: 1, out: "" } } as TernObserverIo;
	expect(resolveTernWindow({ session: "omp-test", pane: "5", windowKey: "", cwd: "/repo" }, io, { TERN_PANE: "5" })).toMatchObject({ ok: true, kind: "default" });
	const fractionalId = JSON.parse(raw.replace("9275462912049159", "12.5")) as typeof fleetInspect;
	expect(locateBlock(fractionalId, "5", "omp-test")).toMatchObject({ status: "schema", reason: "INSPECT_BLOCK_SCHEMA_UNKNOWN" });
});

test("TERNADDR1: resolveTernWindow admits the default window when the fleet session is a tab of it", () => {
	const io = { ...defaultTernIo(), run: (argv: string[]) => argv[0] === "tern" && argv.includes("inspect")
		? { code: 0, out: JSON.stringify(fleetInspect) } : { code: 1, out: "" } } as TernObserverIo;
	expect(resolveTernWindow({ session: "omp-test", pane: "5", windowKey: "", cwd: "/repo" }, io, { TERN_PANE: "5" })).toMatchObject({ ok: true, kind: "default" });
	expect(resolveTernWindow({ session: "nowhere", pane: "5", windowKey: "", cwd: "/repo" }, io, { TERN_PANE: "5" })).toMatchObject({ ok: false, code: "PLANE_SEAT_UNBOUND", reason: expect.stringContaining("lives in session Default tab omp-test") });
});

test("Tern inspect reports a missing block as DEAD", () => {
	expect(parseTernInspection(inspectFixture, { ...seat, pane: "999" })).toMatchObject({ status: "DEAD" });
});

test("Tern inspect rejects cwd outside the configured repository", () => {
	const snapshot = { ...inspectFixture, panes: [{ ...inspectFixture.panes[0], cwd: "/outside" }] };
	expect(parseTernInspection(snapshot, seat)).toMatchObject({ status: "REFUSED", code: "SEAT_CWD_MISMATCH" });
});

test("TERNADDR1 AC2: an empty window key is Tern's documented default window and binds; a non-string key is still refused", () => {
	expect(parseTernInspection(inspectFixture, { ...seat, windowKey: "" })).toMatchObject({ status: "FOUND", paneId: "123" });
	expect(parseTernInspection(inspectFixture, { ...seat, windowKey: 7 as unknown as string })).toMatchObject({ status: "REFUSED", code: "TERN_WINDOW_UNBOUND" });
});

test("session oracle resolves the active leaf past late model usage metadata", async () => {
	const result = parseSessionJournal(terminalJournal);
	expect(result).toMatchObject({ status: "KNOWN", sessionId: "session-1", cwd: "/repo", leafId: "assistant-1",
		terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false });
});

test("a terminal assistant stop with an unresolved async tool has unknown oracle state", () => {
	const assistantWithTool = JSON.stringify({ type: "message", id: "assistant-1", parentId: "user-1",
		timestamp: "2026-10-16T00:00:02.000Z", message: { role: "assistant", stopReason: "stop", toolCallIds: ["tool-1"], content: [] } });
	const runningTool = JSON.stringify({ type: "tool_result", id: "tool-result-1", parentId: "assistant-1",
		timestamp: "2026-10-16T00:00:03.000Z", toolCallId: "tool-1", details: { async: { state: "running" } } });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "tool-result-1",
		timestamp: "2026-10-16T00:00:04.000Z", activeLeafId: "tool-result-1" });
	const result = parseSessionJournal([header, user, assistantWithTool, runningTool, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", terminalAssistantStop: true, unresolvedAsyncTool: true, oracleBusy: null });
	const inspection = parseTernInspection(inspectFixture, seat);
	const process = parseTernProcess(processFixture, "/repo", "123");
	expect(classifyTernObservation(inspection, process, result)).toMatchObject({ state: "UNKNOWN", oracleBusy: null });
});
test("a busy Tern inspection preserves working when the session branch is not yet provable", () => {
	const inspection = { status: "FOUND" as const, sessionId: "41", sessionName: "Default", paneId: "123",
		cwd: "/repo", working: true, exited: null, sessionFile: "/sessions/session-1.jsonl" };
	const process = parseTernProcess(processFixture, "/repo", "123");
	const journal = { status: "UNKNOWN", reason: "ACTIVE_BRANCH_UNAVAILABLE" } as const;
	expect(classifyTernObservation(inspection, process, journal)).toMatchObject({
		state: "UNKNOWN", working: true, reason: "ACTIVE_BRANCH_UNAVAILABLE",
	});
});

test("a partial session record remains unknown, not idle", async () => {
	const result = parseSessionJournal(terminalJournal.trimEnd());
	expect(result).toMatchObject({ status: "UNKNOWN" });
});
const processFixture = {
	pane: 123,
	child: { pid: 12, name: "zsh", argv: ["/bin/zsh", "-l"], cwd: "/repo" },
	group: 13,
	foreground: { pid: 13, name: "18.11.0", argv: ["omp", "--profile", "codex"], cwd: "/repo" },
};
const agentResolution = { schema_version: "am.agents.resolve-pane.v1", agent_name: "SilverCondor",
	pane_id: "tern:123", project_key: "/repo", source: "canonical", binding: "verified-live" };
function testIo(
	working: boolean,
	journal: string | string[],
	agent: unknown = agentResolution,
	waits: number[] = [],
	processStart: string | string[] = "Wed Oct 14 19:39:32 2026 omp --profile codex AGENT_NAME=SilverCondor\n",
) {
	const journalReads = typeof journal === "string" ? [journal] : journal;
	const processStartReads = typeof processStart === "string" ? [processStart] : processStart;
	let journalIndex = 0;
	let processStartIndex = 0;
	return {
		run(argv: string[]) {
			if (argv.includes("inspect")) {
				return { code: 0, out: JSON.stringify({ ...inspectFixture, panes: [{ ...inspectFixture.panes[0], working }] }) };
			}
			if (argv.includes("process")) return { code: 0, out: JSON.stringify(processFixture) };
			if (argv[0] === "/bin/ps") {
				return { code: 0, out: processStartReads[Math.min(processStartIndex++, processStartReads.length - 1)] ?? "" };
			}
			if (argv[0] === "am") return { code: 0, out: JSON.stringify(agent) };
			return { code: 2, out: "" };
		},
		readSessionFile: (_path: string) => journalReads[Math.min(journalIndex++, journalReads.length - 1)] ?? null,
		wait: async (ms: number) => { waits.push(ms); },
	};
}

test("observer reports IDLE only when inspect and the session oracle agree", async () => {
	const result = await observeTernSeat(seat, testIo(false, terminalJournal));
	expect(result).toMatchObject({ state: "IDLE", working: false, oracleBusy: false,
		sessionFile: "/sessions/session-1.jsonl", sessionCursorBytes: new TextEncoder().encode(terminalJournal).length,
		sessionLeafId: "assistant-1", fg: { pid: 13, name: "18.11.0", cwd: "/repo",
			argv: ["omp", "--profile", "codex"], started: "Wed Oct 14 19:39:32 2026" } });
});
test("observer retains only the target AGENT_NAME from process environment", async () => {
	const processWithOtherEnvironment = "Wed Oct 14 19:39:32 2026 omp --profile codex AGENT_NAME=SilverCondor API_TOKEN=fixture-only";
	const result = await observeTernSeat(seat, testIo(false, terminalJournal, agentResolution, [], processWithOtherEnvironment));
	expect(result).toMatchObject({ state: "IDLE", fg: { agentName: "SilverCondor" } });
	expect(JSON.stringify(result)).not.toContain("fixture-only");
});
test("observer rejects process identity that changed across the bracket", async () => {
	const processStarts = [
		"Wed Oct 14 19:39:32 2026 omp --profile codex\n",
		"Wed Oct 14 19:39:33 2026 omp --profile codex\n",
	];
	expect(await observeTernSeat(seat, testIo(false, terminalJournal, agentResolution, [], processStarts)))
		.toMatchObject({ state: "UNKNOWN", reason: "OBSERVATION_CHANGED_DURING_READ" });
});


test("observer retries disagreement and never promotes it to IDLE", async () => {
	const waits: number[] = [];
	const pendingUser = [header, user].join("\n") + "\n";
	const result = await observeTernSeat(seat, testIo(false, pendingUser, agentResolution, waits));
	expect(result).toMatchObject({ state: "UNKNOWN", working: false, oracleBusy: true });
	expect(waits).toEqual([2000, 2000, 2000]);
});

test("observer returns UNKNOWN when the active session branch changes across its bracket", async () => {
	const alternateAssistant = JSON.stringify({ type: "message", id: "assistant-2", parentId: "user-1",
		timestamp: "2026-10-16T00:00:04.000Z", message: { role: "assistant", stopReason: "stop", content: [] } });
	const alternateUsage = JSON.stringify({ type: "model_usage", id: "usage-2", parentId: "assistant-2",
		timestamp: "2026-10-16T00:00:05.000Z", activeLeafId: "assistant-2" });
	const branchedJournal = [header, user, assistant, alternateAssistant, alternateUsage].join("\n") + "\n";
	expect(await observeTernSeat(seat, testIo(false, [terminalJournal, branchedJournal])))
		.toMatchObject({ state: "UNKNOWN", reason: "SESSION_CHANGED_DURING_READ" });
});
test("observer returns UNKNOWN when the session file rotates across its bracket", async () => {
	let inspectCount = 0;
	const io = {
		run(argv: string[]) {
			if (argv.includes("inspect")) {
				// The first two reads (window resolution, opening bracket) agree;
				// the rotation lands across the observation bracket itself.
				const sessionFile = inspectCount++ < 2 ? "/sessions/session-1.jsonl" : "/sessions/session-2.jsonl";
				const panes = [{ ...inspectFixture.panes[0], working: false, omp_session_file: sessionFile }];
				return { code: 0, out: JSON.stringify({ ...inspectFixture, panes }) };
			}
			if (argv.includes("process")) return { code: 0, out: JSON.stringify(processFixture) };
			if (argv[0] === "/bin/ps") return { code: 0, out: "Wed Oct 14 19:39:32 2026 omp --profile codex\n" };
			return { code: 2, out: "" };
		},
		readSessionFile() { return terminalJournal; },
		wait: async () => {},
	};
	expect(await observeTernSeat(seat, io)).toMatchObject({ state: "UNKNOWN", reason: "OBSERVATION_CHANGED_DURING_READ" });
});

test("observer detects a same-session process exec across its bracket", async () => {
	let processCount = 0;
	let currentCommand = "omp --profile codex";
	const io = {
		run(argv: string[]) {
			if (argv.includes("inspect")) return { code: 0, out: JSON.stringify(inspectFixture) };
			if (argv.includes("process")) {
				const argvForProcess = processCount++ === 0 ? ["omp", "--profile", "codex"] : ["omp", "--profile", "other"];
				currentCommand = argvForProcess.join(" ");
				const result = { ...processFixture, foreground: { ...processFixture.foreground, argv: argvForProcess } };
				return { code: 0, out: JSON.stringify(result) };
			}
			if (argv[0] === "/bin/ps") return { code: 0, out: `Wed Oct 14 19:39:32 2026 ${currentCommand}\n` };
			return { code: 2, out: "" };
		},
		readSessionFile() { return terminalJournal; },
		wait: async () => {},
	};
		expect(await observeTernSeat(seat, io)).toMatchObject({ state: "UNKNOWN", reason: "OBSERVATION_CHANGED_DURING_READ" });
});

test("observer reports BUSY when a persisted user message and Tern working flag agree", async () => {
	const pendingUser = [header, user].join("\n") + "\n";
	expect(await observeTernSeat(seat, testIo(true, pendingUser)))
		.toMatchObject({ state: "BUSY", working: true, oracleBusy: true });
});

test("observer returns UNKNOWN when the session file changes across its bracket", async () => {
	const changedJournal = terminalJournal + JSON.stringify({ type: "title" }) + "\n";
	expect(await observeTernSeat(seat, testIo(false, [terminalJournal, changedJournal])))
		.toMatchObject({ state: "UNKNOWN", reason: "SESSION_CHANGED_DURING_READ" });
});

test("observer fails closed when a CLI runner throws", async () => {
	const io = { run() { throw new Error("exec failed"); }, readSessionFile() { return terminalJournal; }, wait: async () => {} };
	// The first command is the window resolution read; its failure refuses
	// the seat before any observation, still UNKNOWN and never IDLE.
	expect(await observeTernSeat(seat, io)).toMatchObject({ state: "UNKNOWN", reason: "PLANE_SEAT_UNBOUND" });
});

test("identity returns the registered Tern pane and runtime binding", async () => {
	const result = await identifyTernSeat(seat, testIo(false, terminalJournal));
	expect(result).toMatchObject({
		binding: "verified-live",
		agent: "SilverCondor",
		cwdOk: true,
		runtimeBinding: { sessionId: "41", sessionFile: "/sessions/session-1.jsonl", sessionUuid: "session-1",
			paneId: "123", foregroundPid: 13, foregroundName: "18.11.0", foregroundStarted: "Wed Oct 14 19:39:32 2026",
			foregroundArgv: ["omp", "--profile", "codex"], cwd: "/repo" },
	});
});
test("identity upgrades a legacy Agent Mail candidate when target AGENT_NAME agrees", async () => {
	const legacyAgent = { ...agentResolution, binding: "legacy-unverified" };
	expect(await identifyTernSeat(seat, testIo(false, terminalJournal, legacyAgent)))
		.toMatchObject({ status: "IDENTIFIED", binding: "runtime-verified", agent: "SilverCondor", cwdOk: true });
});
test("identity refuses an unregistered Agent Mail pane", async () => {
	expect(await identifyTernSeat(seat, testIo(false, terminalJournal, null)))
		.toMatchObject({ status: "REFUSED", code: "PLANE_SEAT_UNBOUND", agent: null });
});
test("identity requires a separate Agent Mail project", async () => {
	const unscopedSeat = { session: seat.session, pane: seat.pane, windowKey: seat.windowKey, cwd: seat.cwd };
	expect(await identifyTernSeat(unscopedSeat, testIo(false, terminalJournal)))
		.toMatchObject({ status: "REFUSED", code: "PLANE_SEAT_UNBOUND", agent: null });
});
test("identity trusts matching runtime proof over a stale fleet-watch prior binding", async () => {
	const previousBinding = { sessionId: "40", sessionFile: "/sessions/old-session.jsonl", sessionUuid: "old-session",
		paneId: "123", foregroundPid: 99, foregroundName: "18.11.0", foregroundStarted: "Wed Oct 13 19:39:32 2026",
		foregroundArgv: ["omp", "--profile", "codex"], cwd: "/old-repo" };
	const legacyAgent = { ...agentResolution, binding: "legacy-unverified" };
	const result = await identifyTernSeat({ ...seat, previousBinding }, testIo(false, terminalJournal, legacyAgent));
	expect(result).toMatchObject({ status: "IDENTIFIED", agent: "SilverCondor", binding: "runtime-verified", cwdOk: true });
});
test("identity refuses a stale-prior seat when target AGENT_NAME differs from Agent Mail", async () => {
	const previousBinding = { sessionId: "40", sessionFile: "/sessions/old-session.jsonl", sessionUuid: "old-session",
		paneId: "123", foregroundPid: 99, foregroundName: "18.11.0", foregroundStarted: "Wed Oct 13 19:39:32 2026",
		foregroundArgv: ["omp", "--profile", "codex"], cwd: "/old-repo" };
	const otherAgent = { ...agentResolution, agent_name: "OtherAgent", binding: "legacy-unverified" };
	const result = await identifyTernSeat({ ...seat, previousBinding }, testIo(false, terminalJournal, otherAgent));
	expect(result).toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND", binding: "legacy-unverified", agent: null });
});

test("Tern process parser refuses a result for another block", () => {
	expect(parseTernProcess({ ...processFixture, pane: 456 }, "/repo", "123"))
		.toMatchObject({ status: "UNKNOWN", reason: "PROCESS_PANE_MISMATCH" });
});
test("Tern process parser rejects a non-OMP foreground", () => {
	const snapshot = { ...processFixture, foreground: { ...processFixture.foreground, argv: ["node"] } };
	expect(parseTernProcess(snapshot, "/repo", "123"))
		.toMatchObject({ status: "UNKNOWN", reason: "FOREGROUND_OMP_MISSING" });
});

// SENDOMP1 (ompkit-fp72.135.3.85): Tern launches its bundled OMP as <app support>/omp/versions/<semver>.
const TERN_BUNDLED_OMP = "/Users/fixture/Library/Application Support/Tern/omp/versions/18.13.3";
const withForeground = (argv0: string, name = basename(argv0)) =>
	({ ...processFixture, foreground: { ...processFixture.foreground, name, argv: [argv0, "--profile", "codex"] } });
test("SENDOMP1: the parser accepts Tern's bundled OMP (omp/versions/<semver>, named for its version) and still accepts omp", () => {
	expect(parseTernProcess(withForeground(TERN_BUNDLED_OMP), "/repo", "123")).toMatchObject({ status: "FOUND",
		foreground: { name: "18.13.3", argv: [TERN_BUNDLED_OMP, "--profile", "codex"] } });
	expect(parseTernProcess(withForeground("omp", "18.11.0"), "/repo", "123")).toMatchObject({ status: "FOUND" });
	expect(parseTernProcess(withForeground("/opt/other/Tern/omp/versions/19.0.12"), "/repo", "123")).toMatchObject({ status: "FOUND" });
});
test("SENDOMP1 planted: a version-named process outside an omp/versions/ directory stays FOREGROUND_OMP_MISSING", () => {
	for (const argv0 of ["/usr/bin/18.13.3", "/opt/tools/versions/18.13.3", "/x/omp/18.13.3", "/x/omp/bin/versions/18.13.3",
		"omp/versions/18.13.3", "/x/omp/versions/latest", "/x/omp/versions/18.13", "/x/omp/versions/18.13.3-rc1", "/x/omp/versions/1..3"]) {
		expect([argv0, parseTernProcess(withForeground(argv0), "/repo", "123")])
			.toMatchObject([argv0, { status: "UNKNOWN", reason: "FOREGROUND_OMP_MISSING" }]);
	}
});
test("SENDOMP1: a bundled seat whose launcher path holds a space ('Application Support') is observed with its incarnation and AGENT_NAME", async () => {
	// `ps eww -o lstart= -o command=` pads lstart and prints argv joined by single spaces, so the path's own space
	// is indistinguishable from a separator unless argv is matched as one joined string.
	const psLine = `Wed Oct 28 10:21:56 2026     ${TERN_BUNDLED_OMP} --profile codex AGENT_NAME=SilverCondor\n`;
	const base = testIo(false, terminalJournal, agentResolution, [], psLine);
	const io = { ...base, run: (argv: string[]) => argv.includes("process")
		? { code: 0, out: JSON.stringify(withForeground(TERN_BUNDLED_OMP)) } : base.run(argv) };
	expect(await observeTernSeat(seat, io)).toMatchObject({ state: "IDLE",
		fg: { name: "18.13.3", started: "Wed Oct 28 10:21:56 2026", agentName: "SilverCondor" } });
	expect(await identifyTernSeat(seat, io)).toMatchObject({ status: "IDENTIFIED", agent: "SilverCondor" });
	// Planted: a ps line whose argv differs after the space is a different process, never this incarnation.
	const other = `Wed Oct 28 10:21:56 2026 /Users/fixture/Library/Application Elsewhere/Tern/omp/versions/18.13.3 --profile codex AGENT_NAME=SilverCondor\n`;
	const otherIo = { ...io, run: (argv: string[]) => argv[0] === "/bin/ps" ? { code: 0, out: other } : io.run(argv) };
	expect(await observeTernSeat(seat, otherIo)).toMatchObject({ state: "UNKNOWN", reason: "FOREGROUND_INCARNATION_UNAVAILABLE" });
	// Planted: an AGENT_NAME token inside argv is never read as the environment's.
	const forged = { ...processFixture, foreground: { ...processFixture.foreground, name: "18.13.3",
		argv: [TERN_BUNDLED_OMP, "--note", "AGENT_NAME=Forged"] } };
	const forgedIo = { ...base, run: (argv: string[]) => argv.includes("process") ? { code: 0, out: JSON.stringify(forged) }
		: argv[0] === "/bin/ps" ? { code: 0, out: `Wed Oct 28 10:21:56 2026 ${TERN_BUNDLED_OMP} --note AGENT_NAME=Forged\n` }
		: base.run(argv) };
	expect(await observeTernSeat(seat, forgedIo)).toMatchObject({ state: "IDLE", fg: { agentName: null } });
});

// SENDFAST1.context (ompkit-fp72.135.3.84): a working goal-mode seat often ends its branch in context OMP injected
// for the model to answer next. Live 2026-10-30: SilverCondor's journal ended in a kit-flywheel-guard custom_message
// for 26 s before the next assistant message, so a steer read SESSION_ORACLE_STATE_UNKNOWN for the whole 3 s bound.
test("SENDFAST1.context: a working seat whose branch ends in injected context reads BUSY only for the steer opt-in", () => {
	const inspection = { status: "FOUND" as const, sessionId: "41", sessionName: "Default", paneId: "123", cwd: "/repo",
		working: true, exited: null, sessionFile: "/sessions/session-1.jsonl" };
	const process = { status: "FOUND" as const, foreground: { pid: 13, name: "omp", cwd: "/repo", argv: ["omp"],
		started: "Thu Oct 30 02:01:27 2026", agentName: "SilverCondor" } };
	const line = (fields: Record<string, unknown>) => JSON.stringify(fields);
	const toolTurn = [header, user,
		line({ type: "message", id: "a2", parentId: "user-1", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }] } }),
		line({ type: "message", id: "r3", parentId: "a2", message: { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "ok" }] } })];
	const ending = (entry: string) => parseSessionJournal([...toolTurn, entry].join("\n") + "\n");
	const contexts = {
		custom_message: line({ type: "custom_message", id: "x4", parentId: "r3", customType: "kit-flywheel-guard", display: true, content: "guard" }),
		compaction: line({ type: "compaction", id: "x4", parentId: "r3", summary: "s", firstKeptEntryId: "a2", tokensBefore: 9 }),
		custom_role: line({ type: "message", id: "x4", parentId: "r3", message: { role: "custom", customType: "eval-state-context", display: false, content: "ctx" } }),
	};
	for (const [label, entry] of Object.entries(contexts)) {
		const journal = ending(entry);
		expect([label, journal]).toMatchObject([label, { status: "KNOWN", oracleBusy: null }]);
		expect([label, classifyTernObservation(inspection, process, journal, { turnInFlightIsBusy: true })])
			.toMatchObject([label, { state: "BUSY", reason: null, runtimeBinding: { paneId: "123", sessionUuid: "session-1" } }]);
		// Control: without the opt-in every other observer keeps SESSION_ORACLE_STATE_UNKNOWN.
		expect([label, classifyTernObservation(inspection, process, journal)])
			.toMatchObject([label, { state: "UNKNOWN", reason: "SESSION_ORACLE_STATE_UNKNOWN", runtimeBinding: null }]);
		// Planted: Tern not working is never BUSY, whatever the journal ends in.
		expect([label, classifyTernObservation({ ...inspection, working: false }, process, journal, { turnInFlightIsBusy: true })])
			.toMatchObject([label, { state: "UNKNOWN", runtimeBinding: null }]);
	}
	// Planted: a finished turn (terminal stop) waiting on a running async job is not mid-turn, even while Tern works.
	const asyncWait = parseSessionJournal([header, user,
		line({ type: "message", id: "a2", parentId: "user-1", message: { role: "assistant", stopReason: "stop", toolCallIds: ["j1"], content: [] } }),
		line({ type: "tool_result", id: "r3", parentId: "a2", toolCallId: "j1", details: { async: { state: "running", jobId: "job-1" } } }),
	].join("\n") + "\n");
	expect(asyncWait).toMatchObject({ status: "KNOWN", oracleBusy: null, terminalAssistantStop: true });
	expect(classifyTernObservation(inspection, process, asyncWait, { turnInFlightIsBusy: true }))
		.toMatchObject({ state: "UNKNOWN", reason: "SESSION_ORACLE_STATE_UNKNOWN", runtimeBinding: null });
});

// SENDFAST1.leaf (ompkit-fp72.135.3.84): live 2026-10-30, OMP wrote activeLeafId b4e742ec on two auto-thinking usage
// entries forked beside a `memory` usage; the branch then grew below b4e742ec, and the stale hint made every later
// idle send prove UNCERTAIN ENTRY_OFF_ACTIVE_BRANCH (then SUPPRESSED_PENDING). Shape replayed from that journal.
describe("SENDFAST1.leaf", () => {
	const entry = (fields: Record<string, unknown>) => JSON.stringify(fields);
	const msg = (id: string, parentId: string, role: string, content: string, stop?: string) =>
		entry({ type: "message", id, parentId, message: { role, content: [{ type: "text", text: content }], ...(stop ? { stopReason: stop } : {}) } });
	const usage = (id: string, parentId: string, activeLeafId?: string) =>
		entry({ type: "model_usage", id, parentId, ...(activeLeafId ? { activeLeafId } : {}) });
	// a1 settles; m1 (memory usage) and h1/h2 (auto-thinking usages hinting m1) fork below a1; the branch then grows
	// under m1: u2, a2, x1 (no hint).
	const hinted = [header, msg("u1", "user-1", "user", "go"), msg("a1", "u1", "assistant", "ok", "stop"),
		usage("m1", "a1"), usage("h1", "a1", "m1"), usage("h2", "h1", "m1"),
		msg("u2", "m1", "user", "next"), msg("a2", "u2", "assistant", "done", "stop"), usage("x1", "a2")];
	const seedUser = entry({ type: "message", id: "user-1", parentId: null, message: { role: "user", content: "seed" } });
	const journalOf = (lines: string[]) => [lines[0], seedUser, ...lines.slice(1)].join("\n") + "\n";
	// The sibling and fork fixtures end on a branch that is not active. A bounded tail cut so narrow that it has lost
	// the hint sees only that branch's last message and decides BUSY, so they are parsed outside the tail-equivalence
	// corpus (parseSessionJournalImpl); the linear fixture stays in it.
	const keyFor = (text: string, marker: string, parse: (t: string) => SessionJournalResult = parseSessionJournal) => {
		const j = parse(text);
		if (j.status !== "KNOWN") throw new Error(`fixture not KNOWN: ${JSON.stringify(j)}`);
		return { leaf: j.leafId, key: buildTernProofKey(text, j, { kind: "message", payload: `hi\n[${marker}]`, marker, objective: "" }) };
	};
	const marked = (id: string, parentId: string, marker: string) =>
		entry({ type: "message", id, parentId, message: { role: "user", content: `hi\n[${marker}]` } }) + "\n";

	test("SENDFAST1.leaf: a stale hint followed by a linear chain resolves to its tip, so the next USER entry is PROVEN", () => {
		const before = journalOf(hinted);
		const { leaf, key } = keyFor(before, "kit-send-leaf1");
		// Planted: the hint taken as the leaf (the old code) leaves this entry UNCERTAIN ENTRY_OFF_ACTIVE_BRANCH.
		expect(proveTernEntry(before + marked("live", "x1", "kit-send-leaf1"), key))
			.toEqual({ status: "PROVEN", offset: Buffer.byteLength(before), entryId: "live", steering: false });
		expect(leaf).toBe("x1");
	});

	test("SENDFAST1.leaf: a marker on a genuine sibling branch stays UNCERTAIN ENTRY_OFF_ACTIVE_BRANCH", () => {
		// s1 is a real message forked below a1 after the main chain: not the active branch.
		const before = journalOf([...hinted, msg("s1", "a1", "user", "aside")]);
		const { leaf, key } = keyFor(before, "kit-send-leaf2", parseSessionJournalImpl);
		// Planted: a leaf taken as the newest entry (s1) would turn this off-branch entry into PROVEN.
		expect(proveTernEntry(before + marked("live", "s1", "kit-send-leaf2"), key))
			.toEqual({ status: "UNCERTAIN", reason: "ENTRY_OFF_ACTIVE_BRANCH" });
		expect(leaf).toBe("x1");
	});

	test("SENDFAST1.leaf: a fork after the hint stops the walk at the fork, resolving to neither branch", () => {
		const before = journalOf([header, msg("u1", "user-1", "user", "go"), msg("a1", "u1", "assistant", "ok", "stop"),
			usage("m1", "a1"), usage("h1", "a1", "m1"), msg("u2", "m1", "user", "left"), msg("u3", "m1", "user", "right")]);
		const j = parseSessionJournalImpl(before);
		// Planted: taking either child of the fork (u2 or u3) as the leaf fails here.
		expect(j).toMatchObject({ leafId: "m1" });
		if (j.status !== "KNOWN") return;
		const key = buildTernProofKey(before, j, { kind: "message", payload: "hi\n[kit-send-leaf3]", marker: "kit-send-leaf3", objective: "" });
		expect(proveTernEntry(before + marked("live", "u3", "kit-send-leaf3"), key))
			.toEqual({ status: "UNCERTAIN", reason: "ENTRY_OFF_ACTIVE_BRANCH" });
	});
});

test("Tern process parser extracts the actual foreground OMP record", () => {
	const result = parseTernProcess(processFixture, "/repo", "123");
	expect(result).toMatchObject({
		status: "FOUND",
		foreground: { pid: 13, name: "18.11.0", cwd: "/repo", argv: ["omp", "--profile", "codex"], started: null },
	});
});

test("Tern observation stays unknown when inspect and session oracle disagree", async () => {
	const inspection = { status: "FOUND", sessionId: "41", sessionName: "Default", paneId: "123", cwd: "/repo",
		working: false, exited: null, sessionFile: "/sessions/session-1.jsonl" } as const;
	const process = { status: "FOUND" as const, foreground: { pid: 13, name: "18.11.0", cwd: "/repo",
		argv: ["omp"], started: null } };
	const oracle = { status: "KNOWN", sessionId: "session-1", cwd: "/repo", leafId: "assistant-1", cursorBytes: 20,
		sessionSha256: "a".repeat(64), terminalAssistantStop: false, lastMessageRole: "user",
		unresolvedAsyncTool: false, oracleBusy: true, window: null } as const;
	const result = classifyTernObservation(inspection, process, oracle);
	expect(result).toMatchObject({ state: "UNKNOWN", working: false, oracleBusy: true });
});

test("identity refuses when target AGENT_NAME changes across observations", async () => {
	const processStarts = [
		"Wed Oct 14 19:39:32 2026 omp --profile codex AGENT_NAME=SilverCondor\n",
		"Wed Oct 14 19:39:32 2026 omp --profile codex AGENT_NAME=OtherAgent\n",
	];
	const result = await identifyTernSeat(seat, testIo(false, terminalJournal, agentResolution, [], processStarts));
	expect(result).toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND", agent: null, cwdOk: false });
});
test("identity refuses when the session file UUID changes across observations", async () => {
	const changedJournal = terminalJournal.replace('"id":"session-1"', '"id":"session-2"');
	const result = await identifyTernSeat(seat, testIo(false, [terminalJournal, changedJournal]));
	expect(result).toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND", agent: null, cwdOk: false });
});
test("identity refuses a session file whose project cwd differs from the target pane", async () => {
	const otherAgentJournal = terminalJournal.replace('"/repo"', '"/another-agent-repo"');
	const result = await identifyTernSeat(seat, testIo(false, otherAgentJournal));
	expect(result).toMatchObject({ status: "REFUSED", code: "PLANE_SEAT_UNBOUND", agent: null, cwdOk: false });
});

test("Tern identity refuses an Agent Mail row bound to another block", async () => {
	const wrongAgent = { ...agentResolution, agent_name: "OtherAgent", pane_id: "tern:456" };
	const result = await identifyTernSeat(seat, testIo(false, terminalJournal, wrongAgent));
	expect(result).toMatchObject({ status: "REFUSED", code: "PLANE_SEAT_UNBOUND", agent: null });
});

// ---- native OMP v3 toolResult records (ompkit-kdbz.2.12): toolCallId and details.async live
// inside message, and real metadata records participate in the parent chain ----

const stamp = (n: number): string => `2026-10-16T00:00:${String(n).padStart(2, "0")}.000Z`;
function nativeMessage(id: string, parentId: string | null, n: number, message: unknown): string {
	return JSON.stringify({ type: "message", id, parentId, timestamp: stamp(n), message });
}
const nativeUser = nativeMessage("user-1", null, 1, { role: "user", content: [{ type: "text", text: "go" }] });
const nativeAssistantTools = nativeMessage("assistant-1", "user-1", 2,
	{ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "tool-1" }], toolCallIds: ["tool-1"] });
const nativeToolDone = nativeMessage("tool-result-1", "assistant-1", 3,
	{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: { resolvedPath: "/x" } });
const nativeFinal = nativeMessage("assistant-2", "tool-result-1", 4,
	{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
const nativeUsage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
	timestamp: stamp(5), activeLeafId: "assistant-2" });
const nativeCompleted = [header, nativeUser, nativeAssistantTools, nativeToolDone, nativeFinal, nativeUsage].join("\n") + "\n";

test("native completed tool roundtrip resolves KNOWN with no unresolved async tool", () => {
	const result = parseSessionJournal(nativeCompleted);
	expect(result).toMatchObject({ status: "KNOWN", terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false });
});

test("native running async inside message.details stays unresolved, never idle", () => {
	const running = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: { async: { state: "running" } } });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "tool-result-1",
		timestamp: stamp(4), activeLeafId: "tool-result-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, running, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
});

test("native completion for another id never clears the pending tool", () => {
	const other = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-2", toolName: "read", isError: false, content: [], details: {} });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "tool-result-1",
		timestamp: stamp(4), activeLeafId: "tool-result-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, other, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
});

test("native running async without an id stays unresolved", () => {
	const noid = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolName: "read", isError: false, content: [], details: { async: { state: "pending" } } });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "tool-result-1",
		timestamp: stamp(4), activeLeafId: "tool-result-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, noid, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
});

test("native toolResult with an unsupported async state stays unknown, never idle", () => {
	const weird = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: { async: { state: "unknown_state" } } });
	const final = nativeMessage("assistant-2", "tool-result-1", 4,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(5), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, weird, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "UNKNOWN" });
});

test("native matching cancellation reconciles only its own tool", () => {
	const cancelled = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: { async: { state: "cancelled" } } });
	const final = nativeMessage("assistant-2", "tool-result-1", 4,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(5), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, cancelled, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false });
});

test("native matching completion reconciles only its own tool", () => {
	const completed = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: { async: { state: "completed" } } });
	const final = nativeMessage("assistant-2", "tool-result-1", 4,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(5), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, completed, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false });
});

test("native cancellation for another id never clears the pending tool", () => {
	const other = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-2", toolName: "read", isError: false, content: [], details: { async: { state: "cancelled" } } });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "tool-result-1",
		timestamp: stamp(4), activeLeafId: "tool-result-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, other, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
});

test("native toolResult with conflicting id aliases stays unknown, never idle", () => {
	const ambiguous = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", callId: "tool-2", toolName: "read", isError: false, content: [], details: {} });
	const toolTwoDone = nativeMessage("tool-result-2", "tool-result-1", 4,
		{ role: "toolResult", toolCallId: "tool-2", toolName: "read", isError: false, content: [], details: {} });
	const final = nativeMessage("assistant-2", "tool-result-2", 5,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(6), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, ambiguous, toolTwoDone, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "UNKNOWN" });
});

test("native toolResult with matching id aliases reconciles", () => {
	const agreed = nativeMessage("tool-result-1", "assistant-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", callId: "tool-1", toolName: "read", isError: false, content: [], details: {} });
	const final = nativeMessage("assistant-2", "tool-result-1", 4,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(5), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, agreed, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false });
});

test("record-level tool_result with conflicting ids stays unknown", () => {
	const ambiguous = JSON.stringify({ type: "tool_result", id: "tool-result-1", parentId: "assistant-1",
		timestamp: stamp(3), toolCallId: "tool-1", callId: "tool-2", details: {} });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "tool-result-1",
		timestamp: stamp(4), activeLeafId: "tool-result-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, ambiguous, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "UNKNOWN" });
});

test("native metadata records keep the parent chain usable", () => {
	const custom = JSON.stringify({ type: "custom", id: "custom-1", parentId: "assistant-1",
		timestamp: stamp(3), customType: "memory_recall", data: {} });
	const modelChange = JSON.stringify({ type: "model_change", id: "model-change-1", parentId: "custom-1",
		timestamp: stamp(3), model: "m" });
	const toolDone = nativeMessage("tool-result-1", "model-change-1", 3,
		{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: {} });
	const final = nativeMessage("assistant-2", "tool-result-1", 4,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(5), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, custom, modelChange, toolDone, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false });
});

test("unknown record types still refuse the whole journal", () => {
	const frob = JSON.stringify({ type: "frobnicator", id: "frob-1", parentId: "user-1", timestamp: stamp(2) });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "frob-1",
		timestamp: stamp(3), activeLeafId: "frob-1" });
	const result = parseSessionJournal([header, nativeUser, frob, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "UNKNOWN" });
});

// ---- OMP v3 context records (ompkit-fixjo TERNADDR1): live seats journal custom_message,
// ttsr_injection and compaction; each once refused the whole journal as INVALID_OR_DUPLICATE_ENTRY ----
const asyncResult = (id: string, parentId: string, n: number, jobs: unknown = [{ jobId: "Other", type: "task", status: "completed" }]): string =>
	JSON.stringify({ type: "custom_message", id, parentId, timestamp: stamp(n), customType: "async-result",
		content: "[redacted]", display: true, details: { meta: { source: { type: "report" } }, jobs }, attribution: "agent" });
const ttsrInjection = JSON.stringify({ type: "ttsr_injection", id: "ttsr-1", parentId: "custom-message-1",
	timestamp: stamp(3), injectedRules: ["rule-a"] });
const compaction = JSON.stringify({ type: "compaction", id: "compaction-1", parentId: "ttsr-1", timestamp: stamp(3),
	summary: "[redacted]", firstKeptEntryId: "assistant-1", tokensBefore: 1000, method: "remote" });

test("interior custom_message, ttsr_injection and compaction keep a terminal stop idle", () => {
	const toolDone = nativeMessage("tool-result-1", "compaction-1", 4,
		{ role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: {} });
	const final = nativeMessage("assistant-2", "tool-result-1", 5,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-2",
		timestamp: stamp(6), activeLeafId: "assistant-2" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, asyncResult("custom-message-1", "assistant-1", 3),
		ttsrInjection, compaction, toolDone, final, usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", leafId: "assistant-2", terminalAssistantStop: true, oracleBusy: false });
});

test("a custom_message after a terminal stop leaves the oracle without a verdict, never idle", () => {
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "custom-message-1",
		timestamp: stamp(6), activeLeafId: "custom-message-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, nativeToolDone, nativeFinal,
		asyncResult("custom-message-1", "assistant-2", 5), usage].join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", leafId: "custom-message-1", lastMessageRole: "custom_message", oracleBusy: null });
});

test("a compaction ending the branch leaves the oracle without a verdict, never idle", () => {
	const trailing = JSON.stringify({ type: "compaction", id: "compaction-1", parentId: "assistant-2", timestamp: stamp(5),
		summary: "[redacted]", firstKeptEntryId: "assistant-2", tokensBefore: 1000 });
	const usage = JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "compaction-1",
		timestamp: stamp(6), activeLeafId: "compaction-1" });
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, nativeToolDone, nativeFinal, trailing, usage]
		.join("\n") + "\n");
	expect(result).toMatchObject({ status: "KNOWN", lastMessageRole: "compaction", oracleBusy: null });
});

test("a genuinely duplicated entry id still refuses the journal", () => {
	const result = parseSessionJournal([header, nativeUser, nativeAssistantTools, asyncResult("custom-message-1", "assistant-1", 3),
		asyncResult("custom-message-1", "assistant-1", 4), nativeUsage].join("\n") + "\n");
	expect(result).toEqual({ status: "UNKNOWN", reason: "INVALID_OR_DUPLICATE_ENTRY" });
	const duplicateMessage = parseSessionJournal([header, nativeUser, nativeUser, nativeUsage].join("\n") + "\n");
	expect(duplicateMessage).toEqual({ status: "UNKNOWN", reason: "INVALID_OR_DUPLICATE_ENTRY" });
});

// A background task's tool result stays "running" forever; OMP settles it only through an async-result delivery.
const runningTask = nativeMessage("tool-result-1", "assistant-1", 3, { role: "toolResult", toolCallId: "tool-1",
	toolName: "task", isError: false, content: [], details: { async: { state: "running", jobId: "Worker", type: "task" } } });
function deliveredJournal(jobs: unknown): string {
	const final = nativeMessage("assistant-2", "custom-message-1", 5,
		{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] });
	return [header, nativeUser, nativeAssistantTools, runningTask, asyncResult("custom-message-1", "tool-result-1", 4, jobs), final,
		nativeUsage].join("\n") + "\n";
}

test("an async-result delivery for the running job settles its tool", () => {
	for (const status of ["completed", "failed", "cancelled"]) {
		const result = parseSessionJournal(deliveredJournal([{ jobId: "Worker", type: "task", status }]));
		expect(result).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: false, oracleBusy: false });
	}
});

test("an async-result delivery for another job leaves the running tool unresolved", () => {
	const result = parseSessionJournal(deliveredJournal([{ jobId: "Elsewhere", type: "task", status: "completed" }]));
	expect(result).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
});

test("an async-result delivery with an unknown or missing job status stays unknown, never idle", () => {
	for (const jobs of [[{ jobId: "Worker", status: "running" }], [{ jobId: "Worker" }], "not-a-list"]) {
		expect(parseSessionJournal(deliveredJournal(jobs))).toEqual({ status: "UNKNOWN", reason: "UNSUPPORTED_ASYNC_STATE" });
	}
});

// ---- window resolution (ompkit-kdbz.2.16 TERNWINKEY1) ----
const resolutionIo = (runs: string[][], snapshot: unknown, code = 0) => ({
	run(argv: string[], _env?: Record<string, string>) {
		runs.push(argv);
		return { code, out: typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot) };
	},
	readSessionFile(_path: string) { return null; },
	wait: async () => {},
});
const windowedFixture = { sessions: [{ id: 41, name: "Default" }], panes: [], clients: [], detached: [] };
const noDaemonEnv = { TERN_DAEMON_SOCKET: "", TERN_CONFIG_DIR: "/nonexistent-tern-config", HOME: "/nonexistent-home" };

test("resolution verifies an explicit key against the window's own snapshot", () => {
	const runs: string[][] = [];
	const result = resolveTernWindow(seat, resolutionIo(runs, windowedFixture), noDaemonEnv);
	expect(result).toMatchObject({ ok: true, kind: "key", windowKey: "window-1", daemonSocket: null });
	expect(runs).toEqual([["tern", "--window", "window-1", "inspect", "--json"]]);
	if (result.ok) {
		expect(ternWindowArgv(result)).toEqual(["--window", "window-1"]);
		expect(ternWindowEnv(result)).toBeUndefined();
	}
});

test("TERNDESKWIN1 targets the unique local desktop despite an empty remote-first window", () => {
	const clients = [
		{ kind: "window", window: "", identity: { hops: [{ method: "local" }, { method: "ssh" }] } },
		{ kind: "cli", window: "", identity: { hops: [{ method: "local" }] } },
		{ kind: "window", window: "2", identity: { hops: [{ method: "local" }] } },
	];
	const runs: string[][] = [];
	const io = {
		...resolutionIo(runs, windowedFixture),
		run(argv: string[]) {
			runs.push(argv);
			const sessions = argv[1] === "--window" && argv[2] === "2" ? windowedFixture.sessions : [];
			return { code: 0, out: JSON.stringify({ ...windowedFixture, clients, sessions }) };
		},
	};
	const result = resolveTernWindow({ ...seat, windowKey: "" }, io, noDaemonEnv);
	expect(result.ok && ternWindowArgv(result)).toEqual(["--window", "2"]);
	expect(runs).toEqual([["tern", "inspect", "--json"], ["tern", "--window", "2", "inspect", "--json"]]);
});

test("TERNDESKWIN1 an absent or ambiguous desktop never falls back to another window", () => {
	const local = (window: string) => ({ kind: "window", window, identity: { hops: [{ method: "local" }] } });
	for (const clients of [[], [local("2"), local("3")]]) {
		const runs: string[][] = [];
		const result = resolveTernWindow({ ...seat, windowKey: "" }, resolutionIo(runs, { ...windowedFixture, clients }), noDaemonEnv);
		expect(result).toMatchObject({ ok: false, code: "TERN_WINDOW_UNBOUND" });
		expect(runs).toEqual([["tern", "inspect", "--json"]]);
	}
});

test("resolution keeps the ambient pane selector without a global desktop probe", () => {
	const runs: string[][] = [];
	const result = resolveTernWindow({ ...seat, windowKey: "" }, resolutionIo(runs, windowedFixture), { ...noDaemonEnv, TERN_PANE: "123", TERN_WINDOW_KEY: "ignored" });
	expect(result).toMatchObject({ ok: true, kind: "default", daemonSocket: null });
	expect(runs).toEqual([["tern", "inspect", "--json"]]);
	if (result.ok) {
		expect(ternWindowArgv(result)).toEqual([]);
		expect(ternWindowEnv(result)).toBeUndefined();
	}
});

test("resolution pins an explicit daemon socket into the run env", () => {
	const runs: string[][] = [];
	const seenEnvs: (Record<string, string> | undefined)[] = [];
	const io = { run(argv: string[], env?: Record<string, string>) { runs.push(argv); seenEnvs.push(env);
		return { code: 0, out: JSON.stringify(windowedFixture) }; },
		readSessionFile(_path: string) { return null; }, wait: async () => {} };
	const result = resolveTernWindow(seat, io, { ...noDaemonEnv, TERN_DAEMON_SOCKET: "/sockets/daemon.sock" });
	expect(result).toMatchObject({ ok: true, kind: "key", daemonSocket: "/sockets/daemon.sock" });
	expect(seenEnvs).toEqual([{ TERN_DAEMON_SOCKET: "/sockets/daemon.sock" }]);
	if (result.ok) expect(ternWindowEnv(result)).toEqual({ TERN_DAEMON_SOCKET: "/sockets/daemon.sock" });
});

test("resolution refuses a key that addresses no live window", () => {
	const runs: string[][] = [];
	const result = resolveTernWindow({ ...seat, windowKey: "bogus" }, resolutionIo(runs, "", 2), noDaemonEnv);
	expect(result).toMatchObject({ ok: false, code: "PLANE_SEAT_UNBOUND" });
});

test("resolution refuses a default window missing the configured session", () => {
	const runs: string[][] = [];
	const elsewhere = { sessions: [{ id: 9, name: "elsewhere" }], panes: [], clients: [], detached: [] };
	const result = resolveTernWindow({ ...seat, windowKey: "" }, resolutionIo(runs, elsewhere), { ...noDaemonEnv, TERN_PANE: "123" });
	expect(result).toMatchObject({ ok: false, code: "PLANE_SEAT_UNBOUND" });
	expect(runs).toEqual([["tern", "inspect", "--json"]]);
});

test("resolution refuses structural defects before running any command", () => {
	for (const bad of [{ ...seat, session: " " }, { ...seat, pane: "nope" }, { ...seat, cwd: "relative" }]) {
		const runs: string[][] = [];
		expect(resolveTernWindow(bad, resolutionIo(runs, windowedFixture), noDaemonEnv))
			.toMatchObject({ ok: false, code: "PLANE_SEAT_UNBOUND" });
		expect(runs.length).toBe(0);
	}
});

test("observer serves a default-resolved seat from the first-window snapshot", async () => {
	const result = await observeTernSeat({ ...seat, windowKey: "" }, testIo(false, terminalJournal));
	expect(result).toMatchObject({ state: "IDLE", working: false, oracleBusy: false,
		sessionFile: "/sessions/session-1.jsonl", sessionLeafId: "assistant-1" });
});

test("resolveDaemonSocket prefers the explicit override and otherwise stays null without a live socket", () => {
	expect(resolveDaemonSocket({ ...noDaemonEnv, TERN_DAEMON_SOCKET: "/x/daemon.sock" })).toBe("/x/daemon.sock");
	expect(resolveDaemonSocket(noDaemonEnv)).toBeNull();
});

// ---- SESSIONCAP1 (ompkit-774u.1.3): a session file of any size is decided from a bounded tail ----
const tailRoot = join(import.meta.dir, "..", "..", "var", "agent-tmp");
mkdirSync(tailRoot, { recursive: true });
const tailTmp = ownedTmp("plane-tern-tail", { root: tailRoot });
afterAll(() => tailTmp.cleanup());

const PAD_RECORD_BYTES = 64 * 1024;
const PAD_RECORDS = 1_120;
const OVER_CAP = 64 * 1024 * 1024;
const userText = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const stopped = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] };
const callsTool = (id: string) => ({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id }] });
const runningWorker = (toolCallId: string) => ({ role: "toolResult", toolCallId, toolName: "task", isError: false, content: [],
	details: { async: { state: "running", jobId: "Worker", type: "task" } } });
/** The record omp's AgentSession#doDispose writes before cancelling every async job the process owns. */
const disposeExit = (id: string, parentId: string, pendingToolCalls?: unknown[]): string => JSON.stringify({ type: "custom", id,
	parentId, timestamp: stamp(7), customType: "session_exit",
	data: { reason: "dispose", kind: "normal", recordedAt: stamp(7), ...(pendingToolCalls ? { pendingToolCalls } : {}) } });
/** ~70 MiB before any tail: a turn whose async Worker job never reports back, then a chain of metadata records. */
const capHistory: string = (() => {
	const lines = [JSON.stringify({ type: "session", version: 3, id: "big-1", timestamp: stamp(0), cwd: "/repo" }),
		nativeMessage("user-0", null, 1, userText("start")), nativeMessage("assistant-0", "user-0", 2, callsTool("tool-0")),
		nativeMessage("tool-result-0", "assistant-0", 3, runningWorker("tool-0"))];
	const filler = "x".repeat(PAD_RECORD_BYTES);
	let parent = "tool-result-0";
	for (let n = 1; n <= PAD_RECORDS; n++) {
		lines.push(JSON.stringify({ type: "custom", id: `pad-${n}`, parentId: parent, timestamp: stamp(4), customType: "memory_recall", data: filler }));
		parent = `pad-${n}`;
	}
	return lines.join("\n") + "\n";
})();
const LAST_PAD = `pad-${PAD_RECORDS}`;
const capPath = join(tailTmp.path, "session-over-cap.jsonl");
function capSession(tail: string[], history: string = capHistory): string {
	writeFileSync(capPath, history + tail.join("\n") + "\n");
	return capPath;
}
function decideFile(path: string, windowBytes?: number): SessionJournalResult {
	const view = readSessionTail(path, windowBytes);
	expect(view).not.toBeNull();
	return parseSessionView(view!);
}
const endedTurn = [nativeMessage("user-1", LAST_PAD, 5, userText("next")), nativeMessage("assistant-1", "user-1", 6, stopped)];
/** Leaf proof for a bounded tail. omp 18.10.3 does not write activeLeafId; without this synthetic pin,
 * the production reader must widen through the whole body to prove the leaf. */
const leafPin = (leafId: string): string => JSON.stringify({ type: "model_usage", id: `usage-${leafId}`, parentId: leafId,
	timestamp: stamp(13), activeLeafId: leafId });
const endedTurnThenExit = [...endedTurn, disposeExit("exit-1", "assistant-1"), leafPin("exit-1")];
const pendingToolTail = [nativeMessage("user-1", LAST_PAD, 5, userText("next")), nativeMessage("assistant-1", "user-1", 6, callsTool("tool-1"))];

test("job lifecycle: a dispose exit settles earlier jobs dead-by-restart; without it, or after a signal exit, they stay unsettled", () => {
	const ended = nativeMessage("assistant-2", "tool-result-1", 4, stopped);
	const turn = [header, nativeUser, nativeAssistantTools, runningTask, ended];
	const withExit = parseSessionJournal([...turn, disposeExit("exit-1", "assistant-2")].join("\n") + "\n");
	expect(withExit).toMatchObject({ status: "KNOWN", leafId: "exit-1", unresolvedAsyncTool: false, oracleBusy: false });
	expect(sessionJournalDecision(withExit)).toBe("IDLE");
	const without = parseSessionJournal(turn.join("\n") + "\n");
	expect(without).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
	expect(sessionJournalDecision(without)).toBe("UNKNOWN");
	// A signal exit is a postmortem hook that need not end the process (live: a job started before one was
	// delivered after it), so it settles nothing.
	const sigint = JSON.stringify({ type: "custom", id: "exit-1", parentId: "assistant-2", timestamp: stamp(7),
		customType: "session_exit", data: { reason: "sigint", kind: "signal", recordedAt: stamp(7) } });
	expect(sessionJournalDecision(parseSessionJournal([...turn, sigint].join("\n") + "\n"))).toBe("UNKNOWN");
	// omp's own pending list at the exit stays pending; an id-less entry can never be matched.
	for (const pending of [[{ toolCallId: "tool-9", toolName: "bash" }], [{ toolName: "bash" }]]) {
		expect(parseSessionJournal([...turn, disposeExit("exit-1", "assistant-2", pending)].join("\n") + "\n"))
			.toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null });
	}
	// A malformed pending list is not a checkpoint at all.
	expect(sessionJournalDecision(parseSessionJournal([...turn, disposeExit("exit-1", "assistant-2", [{ toolCallId: 7 }])]
		.join("\n") + "\n"))).toBe("UNKNOWN");
});

test("planted: a 70 MiB session whose job died at a dispose exit and whose turn ended reads IDLE from the tail", () => {
	const path = capSession(endedTurnThenExit);
	// Control: the whole-file reader refuses it, as it always did.
	expect(defaultTernIo().readSessionFile(path)).toBeNull();
	const result = decideFile(path);
	expect(result).toMatchObject({ status: "KNOWN", sessionId: "big-1", leafId: "exit-1", lastMessageRole: "assistant",
		terminalAssistantStop: true, unresolvedAsyncTool: false, oracleBusy: false, window: { anchored: true } });
	// The cut is real: the decision started within the last window, ~62 MiB past the async job's start.
	if (result.status === "KNOWN") {
		expect(result.window!.startBytes).toBeGreaterThanOrEqual(result.cursorBytes - SESSION_TAIL_WINDOW_BYTES);
		expect(result.cursorBytes).toBeGreaterThan(OVER_CAP);
	}
	expect(sessionJournalDecision(result)).toBe("IDLE");
});

test("planted: the same session with the restart record removed (its job started before the cut) is UNKNOWN, never IDLE", () => {
	expect(decideFile(capSession([...endedTurn, leafPin("assistant-1")]))).toEqual({ status: "UNKNOWN", reason: "TAIL_STATE_BEYOND_WINDOW" });
});

test("planted: an anchored tail without leaf proof is UNKNOWN, since a dead-end branch before the cut makes the whole parse refuse", () => {
	expect(decideFile(capSession([...endedTurn, disposeExit("exit-1", "assistant-1")])))
		.toEqual({ status: "UNKNOWN", reason: "TAIL_ACTIVE_LEAF_UNPROVEN" });
	// Why: omp leaves dead ends (here an aborted assistant turn that was retried); the whole parse refuses them.
	const aborted = nativeMessage("assistant-x", "user-1", 2, { role: "assistant", stopReason: "aborted", content: [] });
	const retried = nativeMessage("assistant-1", "user-1", 3, stopped);
	expect(parseSessionJournal([header, nativeUser, aborted, retried, disposeExit("exit-1", "assistant-1")].join("\n") + "\n"))
		.toEqual({ status: "UNKNOWN", reason: "ACTIVE_BRANCH_UNAVAILABLE" });
});

test("planted: a job id reused after the restart is a new job: running it reads BUSY, its own delivery settles it", () => {
	const reused = [...endedTurnThenExit, nativeMessage("user-2", "exit-1", 8, userText("again")),
		nativeMessage("assistant-2", "user-2", 9, callsTool("tool-2")), nativeMessage("tool-result-2", "assistant-2", 10, runningWorker("tool-2"))];
	const running = decideFile(capSession([...reused, leafPin("tool-result-2")]));
	expect(running).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true, oracleBusy: null, window: { anchored: true } });
	expect(sessionJournalDecision(running)).toBe("BUSY");
	const settled = decideFile(capSession([...reused,
		asyncResult("custom-message-2", "tool-result-2", 11, [{ jobId: "Worker", type: "task", status: "completed" }]),
		nativeMessage("assistant-3", "custom-message-2", 12, stopped), leafPin("assistant-3")]));
	expect(sessionJournalDecision(settled)).toBe("IDLE");
});

test("planted: a 70 MiB session whose tail has a pending tool reads BUSY; its settled control is UNKNOWN without an anchor", () => {
	const busy = decideFile(capSession(pendingToolTail));
	expect(busy).toMatchObject({ status: "KNOWN", lastMessageRole: "assistant", terminalAssistantStop: false,
		unresolvedAsyncTool: true, oracleBusy: null, window: { anchored: false } });
	expect(sessionJournalDecision(busy)).toBe("BUSY");
	const settled = decideFile(capSession([...pendingToolTail,
		nativeMessage("tool-result-1", "assistant-1", 7, { role: "toolResult", toolCallId: "tool-1", toolName: "read", isError: false, content: [], details: {} }),
		nativeMessage("assistant-2", "tool-result-1", 8, stopped)]));
	expect(settled).toEqual({ status: "UNKNOWN", reason: "TAIL_STATE_BEYOND_WINDOW" });
});

test("planted: a cut inside a record parses from the first complete record after it, never the fragment", () => {
	const path = capSession(endedTurnThenExit);
	const tailBytes = Buffer.byteLength(endedTurnThenExit.join("\n") + "\n");
	const windowBytes = tailBytes + PAD_RECORD_BYTES / 2;
	const result = decideFile(path, windowBytes);
	expect(result).toMatchObject({ status: "KNOWN", oracleBusy: false,
		window: { startBytes: Buffer.byteLength(capHistory), bytesRead: SESSION_HEAD_BYTES + windowBytes, anchored: true } });
	// Control: the first complete record after the cut is decoded strictly; corrupt it and the read refuses.
	const corrupt = ["{not json", ...endedTurnThenExit.slice(1)];
	capSession(corrupt);
	expect(decideFile(path, Buffer.byteLength(corrupt.join("\n") + "\n") + PAD_RECORD_BYTES / 2))
		.toEqual({ status: "UNKNOWN", reason: "MALFORMED_RECORD" });
	// A tail with no newline after the cut has no complete record to read.
	expect(decideFile(path, PAD_RECORD_BYTES / 2 + 1)).toMatchObject({ status: "UNKNOWN" });
	// An unterminated last record stays a partial read.
	appendFileSync(path, "{\"type\":\"message\"");
	expect(decideFile(path)).toEqual({ status: "UNKNOWN", reason: "PARTIAL_RECORD" });
});

test("bounded: a 70 MiB decision reads at most the window plus one head record cap, well inside a few seconds", () => {
	const path = capSession(endedTurnThenExit);
	const started = performance.now();
	const view = readSessionView(defaultTernIo(), path)!;
	const result = parseSessionView(view);
	const elapsedMs = performance.now() - started;
	expect(view.fileSize).toBeGreaterThan(OVER_CAP);
	expect(view.head.length + view.tail.length).toBeLessThanOrEqual(SESSION_TAIL_WINDOW_BYTES + SESSION_HEAD_BYTES);
	expect(result).toMatchObject({ status: "KNOWN", oracleBusy: false, cursorBytes: view.fileSize,
		window: { bytesRead: view.head.length + view.tail.length } });
	expect(elapsedMs).toBeLessThan(3_000);
	// Control: a file within the cap is still read and parsed whole; the tail reader declines it.
	const small = join(tailTmp.path, "session-small.jsonl");
	writeFileSync(small, terminalJournal);
	expect(defaultTernIo().readSessionTail!(small)).toBeNull();
	const whole = readSessionView(defaultTernIo(), small)!;
	expect(whole.tailStart).toBe(0);
	expect(parseSessionView(whole)).toEqual(parseSessionJournalImpl(terminalJournal));
});

function capIo(working: boolean, sessionFile: string) {
	const real = defaultTernIo();
	return {
		run(argv: string[]) {
			if (argv.includes("inspect")) {
				return { code: 0, out: JSON.stringify({ ...inspectFixture, panes: [{ ...inspectFixture.panes[0], working, omp_session_file: sessionFile }] }) };
			}
			if (argv.includes("process")) return { code: 0, out: JSON.stringify(processFixture) };
			if (argv[0] === "/bin/ps") return { code: 0, out: "Wed Oct 14 19:39:32 2026 omp --profile codex\n" };
			return { code: 2, out: "" };
		},
		readSessionFile: real.readSessionFile,
		readSessionTail: real.readSessionTail,
		wait: async () => {},
	};
}
test("observer preserves Tern working when its session file is temporarily unavailable", async () => {
	const path = capSession(endedTurnThenExit);
	const base = capIo(true, path);
	const io = { ...base, readSessionFile: () => null, readSessionTail: () => null };
	expect(await observeTernSeat(seat, io)).toMatchObject({ state: "UNKNOWN", working: true, reason: "SESSION_FILE_UNAVAILABLE" });
});

test("observer decides an over-cap seat from its tail: IDLE when settled, never IDLE mid-turn", async () => {
	const path = capSession(endedTurnThenExit);
	expect(await observeTernSeat(seat, capIo(false, path))).toMatchObject({ state: "IDLE", working: false, oracleBusy: false,
		sessionFile: path, sessionCursorBytes: Buffer.byteLength(capHistory + endedTurnThenExit.join("\n") + "\n"), sessionLeafId: "exit-1" });
	capSession(pendingToolTail);
	expect(await observeTernSeat(seat, capIo(true, path))).toMatchObject({ state: "UNKNOWN", reason: "SESSION_TURN_IN_FLIGHT" });
	// Control: an io without the bounded reader still cannot read the file at all.
	const { readSessionTail: _dropped, ...wholeOnly } = capIo(false, path);
	expect(await observeTernSeat(seat, wholeOnly)).toMatchObject({ state: "UNKNOWN", reason: "SESSION_FILE_UNAVAILABLE" });
});

// Runs last: replays every journal fixture this file parsed.
test("equivalence: on every fixture above, a tail covering the body equals the whole parse, and no cut is less safe", () => {
	expect(journalCorpus.size).toBeGreaterThan(20);
	const comparable = (result: SessionJournalResult) =>
		result.status === "KNOWN" ? { ...result, sessionSha256: "", window: null } : result;
	let cuts = 0;
	let covered = 0;
	for (const text of journalCorpus) {
		const bytes = Buffer.from(text, "utf8");
		const whole = parseSessionJournalImpl(text);
		const wholeDecision = sessionJournalDecision(whole);
		const head = bytes.subarray(0, Math.min(SESSION_HEAD_BYTES, bytes.length));
		const tailFrom = (cut: number) => parseSessionJournalTail({ head, tail: bytes.subarray(cut), tailStart: cut,
			fileSize: bytes.length, identity: null, sha256: "fixture" });
		for (let cut = 0; cut < bytes.length; cut++) {
			const decision = sessionJournalDecision(tailFrom(cut));
			cuts++;
			if (decision !== "UNKNOWN") expect([text.length, cut, decision]).toEqual([text.length, cut, wholeDecision]);
		}
		// The smallest window that still covers the decision starts at the newline ending the session header.
		const headerLine = text.split("\n").findIndex((line) => line.includes(`"type":"session"`));
		if (headerLine < 0) continue;
		const bodyStart = Buffer.byteLength(text.split("\n").slice(0, headerLine + 1).join("\n") + "\n");
		expect(comparable(tailFrom(bodyStart - 1))).toEqual(comparable(whole));
		expect(comparable(tailFrom(0))).toEqual(comparable(whole));
		covered++;
	}
	expect(cuts).toBeGreaterThan(10_000);
	expect(covered).toBe(journalCorpus.size);
});


test("planted: a root record starting exactly at the cut is in the window; a cut mid-record still skips to the next newline", () => {
	const lines = [JSON.stringify({ type: "session", version: 3, id: "cut-1", timestamp: stamp(0), cwd: "/repo" }),
		JSON.stringify({ type: "custom", id: "pad-0", parentId: null, timestamp: stamp(1), customType: "memory_recall", data: "x".repeat(4096) }),
		nativeMessage("user-0", null, 2, userText("start")), nativeMessage("assistant-0", "user-0", 3, stopped), leafPin("assistant-0")];
	const text = lines.join("\n") + "\n";
	const rootAt = Buffer.byteLength(lines.slice(0, 2).join("\n") + "\n");
	const path = join(tailTmp.path, "session-cut-at-root.jsonl");
	writeFileSync(path, text);
	const window = Buffer.byteLength(text) - rootAt;
	const atCut = decideFile(path, window);
	expect(atCut).toMatchObject({ status: "KNOWN", leafId: "assistant-0", window: { startBytes: rootAt, anchored: true } });
	// Control: a cut 5 bytes inside the root record drops it and starts at the next record.
	const mid = decideFile(path, window - 5);
	expect(mid.status === "KNOWN" ? mid.window : mid).not.toMatchObject({ anchored: true });
	if (mid.status === "KNOWN") expect(mid.window!.startBytes).toBe(rootAt + Buffer.byteLength(lines[2]!) + 1);
});

test("WAKEWINDOW1: a 100 MiB journal with its checkpoint 20 MiB back decides IDLE and an open turn BUSY", () => {
	const path = join(tailTmp.path, "wake-window.jsonl");
	writeFileSync(path, capHistory);
	let position = Buffer.byteLength(capHistory);
	let parent = LAST_PAD;
	let serial = 0;
	const filler = "x".repeat(PAD_RECORD_BYTES + 1024);
	const padTo = (end: number) => {
		while (position < end) {
			const id = `wake-window-pad-${serial++}`;
			const record = { type: "custom", id, parentId: parent, timestamp: stamp(8),
				customType: "memory_recall", data: "" };
			const overhead = Buffer.byteLength(JSON.stringify(record)) + 1;
			let bytes = Math.min(PAD_RECORD_BYTES, end - position);
			if (end - position - bytes < 1024) bytes = end - position;
			appendFileSync(path, JSON.stringify({ ...record, data: filler.slice(0, bytes - overhead) }) + "\n");
			position += bytes;
			parent = id;
		}
	};
	padTo(80 * 1024 * 1024);
	const checkpointAt = position;
	const checkpoint = disposeExit("wake-window-exit", parent) + "\n";
	appendFileSync(path, checkpoint);
	position += Buffer.byteLength(checkpoint);
	parent = "wake-window-exit";
	padTo(100 * 1024 * 1024);
	appendFileSync(path, nativeMessage("wake-window-user", parent, 9, userText("next")) + "\n");
	const openTurnEnd = statSync(path).size;
	appendFileSync(path, nativeMessage("wake-window-assistant", "wake-window-user", 10, stopped) + "\n");
	const size = statSync(path).size;
	expect(size).toBeGreaterThanOrEqual(100 * 1024 * 1024);
	expect(size - checkpointAt).toBeGreaterThanOrEqual(20 * 1024 * 1024);
	expect(size - checkpointAt).toBeLessThan(20 * 1024 * 1024 + 1024);

	const view = readSessionView(defaultTernIo(), path);
	expect(view).not.toBeNull();
	if (view === null) throw new Error("WAKEWINDOW1 journal was unreadable");
	const idle = parseSessionView(view);
	expect(sessionJournalDecision(idle)).toBe("IDLE");
	expect(idle).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: false,
		window: { anchored: true, leafProven: true } });
	const steps = view.readSteps ?? [];
	expect(steps[0]?.startBytes).toBe(size - SESSION_TAIL_WINDOW_BYTES);
	expect(steps[steps.length - 1]?.startBytes).toBe(0);
	for (const [index, step] of steps.entries()) {
		expect(step.bytesRead).toBe(SESSION_HEAD_BYTES + size - step.startBytes + (step.startBytes === 0 ? 0 : 1));
		const previous = steps[index - 1];
		if (previous !== undefined) expect(step.startBytes).toBeLessThan(previous.startBytes);
	}

	// The same branch and checkpoint, but without the completed assistant turn.
	truncateSync(path, openTurnEnd);
	const busyView = readSessionView(defaultTernIo(), path);
	expect(busyView).not.toBeNull();
	if (busyView === null) throw new Error("WAKEWINDOW1 open turn was unreadable");
	const busy = parseSessionView(busyView);
	expect(sessionJournalDecision(busy)).toBe("BUSY");
	expect(busy).toMatchObject({ status: "KNOWN", lastMessageRole: "user" });
}, 30_000);

test("WAKEWINDOW1: widening does not turn a hidden unresolved async job into IDLE", () => {
	const path = capSession([...endedTurn, leafPin("assistant-1")]);
	const view = readSessionView(defaultTernIo(), path);
	expect(view).not.toBeNull();
	if (view === null) throw new Error("WAKEWINDOW1 unsettled session was unreadable");
	const journal = parseSessionView(view);
	expect(sessionJournalDecision(journal)).toBe("UNKNOWN");
	expect(journal).toMatchObject({ status: "KNOWN", unresolvedAsyncTool: true,
		window: { anchored: true, leafProven: true } });
});

test("SESSIONCAP2: a busy journal above 512 MiB stays bounded and preserves appended-message proof", () => {
	const path = join(tailTmp.path, "busy-above-512m.jsonl");
	const fd = openSync(path, "w");
	try {
		writeSync(fd, JSON.stringify({ type: "session", version: 3, id: "large-busy", timestamp: stamp(0), cwd: "/repo" }) + "\n");
		writeSync(fd, nativeMessage("large-user", null, 1, userText("start")) + "\n");
		const filler = "x".repeat(PAD_RECORD_BYTES);
		let parent = "large-user";
		for (let n = 0; n < 8192; n++) {
			const id = `large-pad-${n}`;
			writeSync(fd, JSON.stringify({ type: "custom", id, parentId: parent, timestamp: stamp(2),
				customType: "memory_recall", data: filler }) + "\n");
			parent = id;
		}
		writeSync(fd, nativeMessage("large-assistant", parent, 3, callsTool("large-tool")) + "\n");
	} finally {
		closeSync(fd);
	}
	expect(statSync(path).size).toBeGreaterThan(512 * 1024 * 1024);
	const view = readSessionView(defaultTernIo(), path);
	if (view === null) throw new Error("SESSIONCAP2 busy journal was unreadable");
	const journal = parseSessionView(view);
	expect(sessionJournalDecision(journal)).toBe("BUSY");
	expect(view.readSteps?.reduce((total, step) => total + step.bytesRead, 0))
		.toBeLessThanOrEqual(SESSION_TAIL_WINDOW_BYTES + SESSION_HEAD_BYTES + 1);
	if (journal.status !== "KNOWN") throw new Error("SESSIONCAP2 active turn was not proven");
	const sent = { kind: "message" as const, marker: "kit-send-sessioncap2", objective: "",
		payload: "Read the pending mail.\nkit-send-sessioncap2" };
	const key = buildTernProofKey(view, journal, sent);
	const wrongPayload = buildTernProofKey(view, journal, { ...sent, payload: sent.payload + " different" });
	appendFileSync(path, nativeMessage("large-delivered", "large-assistant", 4, userText(sent.payload)) + "\n");
	const fresh = readSessionView(defaultTernIo(), path);
	if (fresh === null) throw new Error("SESSIONCAP2 appended journal was unreadable");
	expect(proveTernEntry(fresh, key)).toMatchObject({ status: "PROVEN", offset: view.fileSize, entryId: "large-delivered" });
	expect(proveTernEntry(fresh, wrongPayload).status).toBe("ABSENT");
}, fixtureDeadlineS(30) * 1000);
