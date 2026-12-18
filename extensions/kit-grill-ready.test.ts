import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GRILL_READY_ENV, grillReadyTools, isGrillReady, recordGrillReady } from "../src/grill-ready.ts";
import { CHIEF_NO_BLOCKING_ASK, type FlywheelToolCallResult } from "./kit-flywheel-guard";
import { createFlywheelHost } from "../tests/fleet-guard/kit-flywheel-host";
import { ownedTmp } from "../src/kitlib/tmp.ts";

const base = ownedTmp("kit-grill-ready").path;

afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

let seq = 0;
const CHIEF = "PeachLeopard";
const SESSION = "sess-grill-1";
const START_TOOLS = ["ask", "bash", "read"];

const roster = {
	chiefs: { lead: CHIEF, peers: [] as string[] },
	sessions: { "omp-test": { seats: {} } },
};

function chiefHome(extraEnv: Record<string, string | undefined> = {}): { home: string; env: Record<string, string | undefined> } {
	const home = join(base, `grill-home-${process.pid}-${++seq}`);
	mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
	writeFileSync(join(home, ".config", "omp-kit", "fleet-roster.json"), JSON.stringify(roster));
	return { home, env: { AGENT_NAME: CHIEF, ...extraEnv } };
}

async function askResult(home: string, env: Record<string, string | undefined>, sessionId: string, sub = false) {
	const h = await createFlywheelHost(base, { home, env });
	const ctx = { ...h.ctx(base), sessionManager: { getSessionId: () => sessionId }, ...(sub ? { agent: { kind: "sub" as const } } : {}) };
	const [result] = await h.emit("tool_call", { toolCallId: "ask-grill", toolName: "ask", input: { question: "Which option?" } }, ctx);
	return result as FlywheelToolCallResult | undefined;
}

describe("GRILLREADY1 marker", () => {
	test("recorded marker for the session lets the chief ask through", async () => {
		const { home, env } = chiefHome();
		recordGrillReady(home, SESSION);
		expect((await askResult(home, env, SESSION))?.block).not.toBe(true);
	});
	test("absent marker keeps the CHIEFNOASK1 refusal", async () => {
		const { home, env } = chiefHome();
		const result = await askResult(home, env, SESSION);
		expect(result?.block).toBe(true);
		expect(String(result?.reason ?? "")).toContain(CHIEF_NO_BLOCKING_ASK);
	});
	test("a marker for another session does not allow this session's ask", async () => {
		const { home, env } = chiefHome();
		recordGrillReady(home, "sess-other");
		const result = await askResult(home, env, SESSION);
		expect(result?.block).toBe(true);
		expect(String(result?.reason ?? "")).toContain(CHIEF_NO_BLOCKING_ASK);
	});
	test("env override naming the session allows the ask without a file", async () => {
		const { home, env } = chiefHome({ [GRILL_READY_ENV]: `sess-other,${SESSION}` });
		expect((await askResult(home, env, SESSION))?.block).not.toBe(true);
	});
	test("sub sessions still pass without a marker", async () => {
		const { home, env } = chiefHome();
		expect((await askResult(home, env, SESSION, true))?.block).not.toBe(true);
	});
	test("marker checks are per-session and fail closed", () => {
		const { home } = chiefHome();
		expect(isGrillReady(home, {}, null)).toBe(false);
		expect(isGrillReady(home, {}, "")).toBe(false);
		expect(isGrillReady(home, {}, "..")).toBe(false);
		expect(isGrillReady(home, {}, "a/b")).toBe(false);
		recordGrillReady(home, SESSION);
		expect(isGrillReady(home, {}, SESSION)).toBe(true);
		expect(isGrillReady(home, {}, "sess-other")).toBe(false);
	});
});

describe("GRILLREADY1 tools", () => {
	test("session start hides ask from the chief model without a marker", async () => {
		const { home, env } = chiefHome();
		const h = await createFlywheelHost(base, { home, env, activeTools: START_TOOLS });
		const ctx = { ...h.ctx(base), sessionManager: { getSessionId: () => SESSION } };
		await h.emit("session_start", {}, ctx);
		expect(h.shaped.at(-1)).toEqual(["bash", "read"]);
	});
	test("session start restores ask with a recorded marker", async () => {
		const { home, env } = chiefHome();
		recordGrillReady(home, SESSION);
		const h = await createFlywheelHost(base, { home, env, activeTools: START_TOOLS });
		const ctx = { ...h.ctx(base), sessionManager: { getSessionId: () => SESSION } };
		await h.emit("session_start", {}, ctx);
		expect(h.shaped.at(-1)).toEqual(START_TOOLS);
	});
	test("every turn re-shapes: a marker recorded mid-session restores ask", async () => {
		const { home, env } = chiefHome();
		const h = await createFlywheelHost(base, { home, env, activeTools: START_TOOLS });
		const ctx = { ...h.ctx(base), sessionManager: { getSessionId: () => SESSION } };
		await h.emit("session_start", {}, ctx);
		expect(h.shaped.at(-1)).toEqual(["bash", "read"]);
		recordGrillReady(home, SESSION);
		await h.emit("tool_call", { toolCallId: "turn-1", toolName: "read", input: { path: "notes.md" } }, ctx);
		expect(h.shaped.at(-1)).toEqual(START_TOOLS);
	});
	test("a turn without a marker keeps ask hidden", async () => {
		const { home, env } = chiefHome();
		const h = await createFlywheelHost(base, { home, env, activeTools: START_TOOLS });
		const ctx = { ...h.ctx(base), sessionManager: { getSessionId: () => SESSION } };
		await h.emit("session_start", {}, ctx);
		await h.emit("tool_call", { toolCallId: "turn-2", toolName: "read", input: { path: "notes.md" } }, ctx);
		expect(h.shaped.at(-1)).toEqual(["bash", "read"]);
	});
	test("non-chief seats keep ask visible without a marker", async () => {
		const { home } = chiefHome();
		const env = { AGENT_NAME: "SilverCondor" };
		const h = await createFlywheelHost(base, { home, env, activeTools: START_TOOLS });
		const ctx = { ...h.ctx(base), sessionManager: { getSessionId: () => SESSION } };
		await h.emit("session_start", {}, ctx);
		expect(h.shaped.at(-1)).toEqual(START_TOOLS);
	});
	test("shaping only hides ask and copies the list", () => {
		expect(grillReadyTools(["Ask", "bash"], true, false)).toEqual(["bash"]);
		expect(grillReadyTools(START_TOOLS, true, true)).toEqual(START_TOOLS);
		expect(grillReadyTools(START_TOOLS, false, false)).toEqual(START_TOOLS);
	});
});
