import { expect, test } from "bun:test";
import { resolve } from "node:path";

// Planted negative: scripts/plant-parent.sh supplies the parent module path here, which lacks the
// sub-agent guard, so the sub-agent cases must fail there.
const noticeModule = process.env.NOTICE_MODULE ?? resolve(import.meta.dir, "kit-upgrade-notice.ts");
const notice = await import(noticeModule);

const LOADED = "/Users/josh/.local/opt/omp-kit/releases/0.2.57/extensions/kit-upgrade-notice.ts";
const INSTALLED = "../releases/0.2.58/bin/omp-kit";

function harness(sessionFile: string, kind?: "main" | "sub", sessionId = "seat-1") {
	const store: Record<string, string> = {};
	const writes: string[] = [];
	const sent: unknown[] = [];
	const handlers: Record<string, (e: unknown, c: unknown) => unknown> = {};
	const api = {
		on: (event: string, handler: (e: unknown, c: unknown) => unknown) => {
			handlers[event] = handler;
		},
		sendMessage: (message: unknown) => {
			sent.push(message);
		},
	};
	const deps = {
		selfPath: LOADED,
		home: "/h",
		isTTY: true,
		readlink: (path: string) => (path.includes("node_modules/omp-kit-companion") ? "../releases/0.2.58" : INSTALLED),
		readFile: (path: string) => store[path],
		writeFile: (path: string, content: string) => {
			writes.push(path);
			store[path] = content;
		},
		isFile: () => true,
	};
	const ctx = {
		mode: "tui",
		isIdle: () => true,
		sessionManager: { getSessionId: () => sessionId, getSessionFile: () => sessionFile },
		...(kind ? { agent: { kind } } : {}),
	};
	return { api, deps, ctx, sent, writes, handlers };
}

const NESTED = "/h/.omp/profiles/muse/agent/sessions/-Developer/2026-12-09T02-08-46-234Z_01a2588f-749a-774c-9f82-0a2beb010570/Rest.jsonl";
const SEAT_FILE = "/h/.omp/profiles/muse/agent/sessions/-Developer/2026-12-09T02-08-46-234Z_01a2588f-749a-774c-9f82-0a2beb010570.jsonl";

test("UPGNOTICESUB1 a task sub-agent session gets no notice and writes no marker; a behind seat gets exactly one", async () => {
	// Primary shape: the sub-agent session file is nested under the parent session directory.
	const nested = harness(NESTED);
	await notice.default(nested.api, nested.deps);
	nested.handlers.session_start!(null, nested.ctx);
	nested.handlers.tool_execution_end!(null, nested.ctx);
	expect(nested.sent.length).toBe(0);
	expect(nested.writes.length).toBe(0);

	// Secondary shape: agent kind sub, ordinary-looking session path.
	const kindSub = harness(SEAT_FILE, "sub", "sub-agent-1");
	await notice.default(kindSub.api, kindSub.deps);
	kindSub.handlers.session_start!(null, kindSub.ctx);
	kindSub.handlers.tool_execution_end!(null, kindSub.ctx);
	expect(kindSub.sent.length).toBe(0);
	expect(kindSub.writes.length).toBe(0);

	// The seat itself is behind and still gets exactly one notice, with a marker.
	const seat = harness(SEAT_FILE, "main");
	await notice.default(seat.api, seat.deps);
	seat.handlers.session_start!(null, seat.ctx);
	seat.handlers.tool_execution_end!(null, seat.ctx);
	seat.handlers.tool_execution_end!(null, seat.ctx);
	expect(seat.sent.length).toBe(1);
	expect(seat.writes.length).toBe(1);
});

test("UPGNOTICESUB1 a later session id in the same seat process gets no second notice", async () => {
	const seat = harness(SEAT_FILE, "main", "seat-1");
	await notice.default(seat.api, seat.deps);
	seat.handlers.session_start!(null, seat.ctx);
	seat.handlers.tool_execution_end!(null, seat.ctx);
	const later = { ...seat.ctx, sessionManager: { getSessionId: () => "seat-2", getSessionFile: () => SEAT_FILE } };
	seat.handlers.tool_execution_end!(null, later);
	expect(seat.sent.length).toBe(1);
	expect(seat.writes.length).toBe(1);
});
