/**
 * SEATSTATE1a headless and record boxes (ompkit-5197gm.5):
 *  - planted: a headless (`--mode json`) seat with the extension loaded answers a mode request
 *    with SEAT_NOT_TUI and never throws. The real `omp --mode json` child is driven through a
 *    mock provider; a unit harness proves the same refusal with a JSON context.
 *  - the seat record carries the TUI-gated mode/editor state, idle/pending, async-job snapshot,
 *    goal_updated/mode_changed wiring, and is removed at shutdown.
 */
import { afterAll, expect, test, type Server } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatReceiptPath, seatRecordPath, seatRequestPath } from "../../extensions/kit-seat.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { makeHarness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

test("planted: a JSON-mode context with the extension loaded refuses a mode request with SEAT_NOT_TUI and never throws", async () => {
	const h = await makeHarness({ mode: "json", sessionModes: false });
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	await h.fire("session_start");
	expect(h.setCalls).toEqual([]);
	expect(h.receiptOf(request.requestId)).toMatchObject({
		status: "refused",
		ok: false,
		code: "SEAT_NOT_TUI",
		state: null,
		request_id: request.requestId,
		payload_sha256: request.sha256,
	});
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("planted: a real `omp --mode json` seat with the extension loaded answers a mode request with SEAT_NOT_TUI", async () => {
	const omp = Bun.which("omp");
	expect(omp).not.toBeNull();
	const owned = ownedTmp("kit-seat-native");
	const root = realpathSync(owned.path);
	const home = join(root, "home");
	const project = join(root, "project");
	const stateDir = join(root, "state");
	const pane = "515151";
	const sessionId = "22222222-2222-4222-8222-222222222222";
	for (const dir of [home, project, stateDir]) mkdirSync(dir, { recursive: true });
	const sessionFile = join(root, "session.jsonl");
	const timestamp = new Date().toISOString();
	writeFileSync(sessionFile, [
		{ type: "session", version: 3, id: sessionId, timestamp, cwd: project },
		{ type: "message", id: "11111111", parentId: null, timestamp, message: {
			role: "user", content: [{ type: "text", text: "Seed history for the headless seat." }], timestamp: Date.now(),
		} },
	].map(row => JSON.stringify(row)).join("\n") + "\n");
	let server: Server | undefined;
	try {
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/chat/completions")) {
					return new Response("not found", { status: 404 });
				}
				await request.text();
				const chunk = {
					id: "seat", object: "chat.completion.chunk", created: 0, model: "mock",
					choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
				};
				return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
			},
		});
		const agentDir = join(home, ".omp", "agent");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "config.yml"), "async:\n  enabled: false\nmodelRoles:\n  task: mock/mock\n  smol: mock/mock\ndisabledProviders:\n  - ollama\n  - llama.cpp\n  - lm-studio\n");
		writeFileSync(join(agentDir, "models.yml"), `providers:\n  mock:\n    baseUrl: http://127.0.0.1:${server.port}/v1\n    apiKey: sk-mock\n    api: openai-completions\n    models:\n      - id: mock\n        name: mock\n        supportsTools: true\n        contextWindow: 128000\n        maxTokens: 4096\n`);
		const requestId = "headless-mode-1";
		const request = {
			schema: 1,
			request_id: requestId,
			nonce: "headless-nonce",
			repo: project,
			session_id: sessionId,
			session_file: sessionFile,
			pane_id: pane,
			kind: "mode",
			payload: { mode: "plan", action: "enter" },
			created_at: Date.now(),
		};
		const requestPath = seatRequestPath(stateDir, pane, requestId);
		mkdirSync(join(stateDir, "requests", pane), { recursive: true });
		writeFileSync(requestPath, JSON.stringify(request));
		const extension = resolve("extensions/kit-seat.ts");
		const env: Record<string, string> = {
			HOME: home,
			TMPDIR: join(root, "tmp"),
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			XDG_CONFIG_HOME: join(home, ".config"),
			XDG_STATE_HOME: join(home, ".local", "state"),
			XDG_DATA_HOME: join(home, ".local", "share"),
			XDG_CACHE_HOME: join(home, ".cache"),
			TERM: "dumb",
			NO_COLOR: "1",
			TERN_PANE: pane,
			KIT_SEAT_STATE_DIR: stateDir,
		};
		mkdirSync(join(root, "tmp"), { recursive: true });
		const result = await runFixtureAsync([
			omp!, "--mode", "json", "-p", "--no-title", "--no-lsp", "--no-skills", "--no-rules",
			"--no-extensions", "-e", extension, "--model", "mock/mock",
			"--approval-mode", "yolo", "--resume", sessionFile, "Say ok.",
		], { cwd: project, env, floor_s: 60 });
		const stdout = new TextDecoder().decode(result.stdout);
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, `omp rc=${result.rc}\n${stdout}\n${stderr}`).toBe(0);
		const receiptPath = seatReceiptPath(stateDir, pane, requestId);
		expect(existsSync(receiptPath), `no receipt; stdout=${stdout}\nstderr=${stderr}`).toBe(true);
		const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as Record<string, unknown>;
		expect(receipt).toMatchObject({
			status: "refused",
			ok: false,
			code: "SEAT_NOT_TUI",
			state: null,
			request_id: requestId,
			pane_id: pane,
			nonce: "headless-nonce",
		});
	} finally {
		await server?.stop(true);
		owned.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("the seat record publishes TUI-gated mode and editor state, wires goal_updated/mode_changed, and is removed at shutdown", async () => {
	const h = await makeHarness({ editorText: "draft line", pendingMessages: true, idle: false });
	await h.fire("session_start");
	const recordPath = seatRecordPath(h.stateDir, realpathSync(h.sessionFile), h.pane);
	const record = () => JSON.parse(readFileSync(recordPath, "utf8")) as Record<string, unknown>;
	expect(record()).toMatchObject({
		schema: 1,
		pane_id: h.pane,
		repo: realpathSync(h.repo),
		session_id: h.sessionId,
		session_file: realpathSync(h.sessionFile),
		mode: "tui",
		tui: true,
		session_modes: h.modeState,
		editor_text: "draft line",
		idle: false,
		has_pending_messages: true,
		async_jobs: { running: [], recent: [] },
	});
	await h.fire("goal_updated", { goal: { id: "g1", status: "active" }, state: { enabled: true } });
	expect(record().goal).toEqual({ goal: { id: "g1", status: "active" }, state: { enabled: true } });
	h.modeState.plan.status = "active";
	await h.fire("mode_changed", { type: "mode_changed", state: h.modeState });
	expect(record().session_modes).toEqual(h.modeState);
	await h.fire("session_shutdown");
	expect(existsSync(recordPath)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("a headless seat record carries no session modes or editor text and records when TUI is unavailable", async () => {
	const h = await makeHarness({ mode: "json", sessionModes: false, editorText: "ignored" });
	await h.fire("session_start");
	const recordPath = seatRecordPath(h.stateDir, realpathSync(h.sessionFile), h.pane);
	const record = JSON.parse(readFileSync(recordPath, "utf8")) as Record<string, unknown>;
	expect(record).toMatchObject({
		mode: "json",
		tui: false,
		session_modes: null,
		editor_text: null,
		session_id: h.sessionId,
		session_file: realpathSync(h.sessionFile),
	});
}, fixtureDeadlineS() * 1000);
