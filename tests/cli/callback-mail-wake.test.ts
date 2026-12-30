import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMailWake } from "../../extensions/kit-mail-wake.ts";
import { seatInboxDir } from "../../extensions/kit-seat.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// CALLBACKNATIVE1b (ompkit-5197gm.31): mail-wake delivers through the seat request/receipt
// channel. A non-running coordinator gets an undelivered NO_SEAT receipt, and no terminal
// sender (omp-kit send or ntm send) is spawned.

const scratch = ownedTmp("callback-mail-wake");
afterAll(() => scratch.cleanup());

const ask = (to: string, subject = "QUESTION ompkit-5197gm.31: wake receipt?") =>
	({ project_key: "", sender_name: "RusticPine", to: [to], subject, body_md: "b", ack_required: true });
const sent = (id: number) => [{ type: "text", text: JSON.stringify({ deliveries: [{ payload: { id, subject: "s" } }], count: 1 }) }];

function mailFixture() {
	const root = join(scratch.path, `fixture-${process.pid}-${Math.random().toString(16).slice(2, 10)}`);
	const repo = join(root, "repo");
	const stateDir = join(root, "seat");
	mkdirSync(repo, { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	const identity = join(root, ".config", "agent-mail", "identity", createHash("sha1").update(repo).digest("hex").slice(0, 12));
	mkdirSync(identity, { recursive: true });
	writeFileSync(join(identity, "tern-5"), JSON.stringify({ name: "JadeThrush" }));
	const fleetWatchPath = join(root, "fleet-watch.json");
	writeFileSync(fleetWatchPath, JSON.stringify({ sessions: [{ session: "fixture", repo }] }));
	const rosterPath = join(root, "fleet-roster.json");
	writeFileSync(rosterPath, JSON.stringify({ chiefs: { lead: "RusticPine" }, sessions: { fixture: { director: "RusticPine", workers: ["JadeThrush"] } } }));
	const calls: Array<{ command: string; args: string[] }> = [];
	const exec = async (command: string, args: string[]) => {
		calls.push({ command, args });
		if (command === "tern") return { code: 0, stdout: JSON.stringify({ sessions: [{ tabs: [{ name: "fixture", blocks: [{ id: 5, cwd: repo, live: true }] }] }], panes: [] }), stderr: "" };
		if (command === "am") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
		return { code: 127, stdout: "", stderr: "unexpected command" };
	};
	const ledgerPath = join(root, "mail-wake.jsonl");
	let clock = 2_000;
	const now = () => clock;
	const writeRecord = () => {
		const records = join(stateDir, "records");
		mkdirSync(records, { recursive: true });
		const sessionFile = join(root, "coordinator-session.jsonl");
		writeFileSync(sessionFile, '{"type":"session","id":"sess-5"}\n');
		writeFileSync(join(records, "pane-5.json"), JSON.stringify({
			schema: 1, pane_id: "5", repo, session_id: "sess-5", session_file: sessionFile,
			pid: 4242, mode: "goal", tui: true, session_modes: null, goal: null, idle: true, has_pending_messages: false,
			editor_text: null, editor_sha256: null, async_jobs: null, updated_at: clock,
		}));
	};
	const deliverReceipt = () => {
		const inbox = seatInboxDir(stateDir, "5");
		if (!existsSync(inbox)) return;
		for (const name of readdirSync(inbox)) {
			if (!name.endsWith(".json") || name.endsWith(".receipt.json")) continue;
			const raw = readFileSync(join(inbox, name), "utf8");
			const req = JSON.parse(raw) as { request_id: string; nonce: string; repo: string; session_id: string; session_file: string; pane_id: string };
			writeFileSync(join(inbox, `${req.request_id}.receipt.json`), JSON.stringify({
				schema: 1, request_id: req.request_id, payload_sha256: createHash("sha256").update(raw).digest("hex"),
				repo: req.repo, session_id: req.session_id, session_file: req.session_file, pane_id: req.pane_id, nonce: req.nonce,
				status: "delivered", ok: true, code: "OK", state: null, written_at: clock, observed: "turn_start",
			}));
		}
	};
	const wake = createMailWake({
		exec, home: root, env: { KIT_SEAT_STATE_DIR: stateDir, HOME: root }, rosterPath, fleetWatchPath, ledgerPath,
		fastWaitMs: 1_000, untilDeliveredS: 30, pollMs: 1, now, wait: async () => { deliverReceipt(); },
	});
	const ledger = () => existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
	const requests = () => {
		const inbox = seatInboxDir(stateDir, "5");
		return existsSync(inbox)
			? readdirSync(inbox).filter(name => name.endsWith(".json") && !name.endsWith(".receipt.json"))
				.map(name => JSON.parse(readFileSync(join(inbox, name), "utf8")) as { pane_id: string; payload: { content: string } })
			: [];
	};
	return { root, repo, stateDir, calls, wake, ledger, requests, writeRecord };
}

test("planted negative: a non-running coordinator returns an undelivered receipt and spawns no sender", async () => {
	const f = mailFixture();
	const args = { ...ask("JadeThrush"), project_key: f.repo };
	expect(await f.wake.beforeSend("mail-1", "send_message", args, f.repo)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "mail-1", content: sent(9001), isError: false });
	await f.wake.settled();
	const text = JSON.stringify(patch);
	expect(text).toContain("UNSIGNALED: mail 9001 to JadeThrush");
	expect(text).toContain("NO_SEAT");
	expect(f.ledger()).toMatchObject([{
		message_id: 9001, status: "WAKE_UNDELIVERED", code: "NO_SEAT", recipient: "JadeThrush",
		request_id: null, request_path: null, receipt_path: null, receipt: null,
	}]);
	expect(f.requests()).toEqual([]);
	expect(f.calls.some(call => call.command === "omp-kit" || call.command === "ntm")).toBe(false);
}, fixtureDeadlineS() * 1000);

test("control: a running coordinator receives one seat request and its delivered receipt", async () => {
	const f = mailFixture();
	f.writeRecord();
	const args = { ...ask("JadeThrush", "QUESTION ompkit-5197gm.31: control"), project_key: f.repo };
	expect(await f.wake.beforeSend("mail-2", "send_message", args, f.repo)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "mail-2", content: sent(9002), isError: false });
	await f.wake.settled();
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 9002 -> JadeThrush at tern:5 (fixture, ");
	expect(f.requests()).toHaveLength(1);
	expect(f.requests()[0]).toMatchObject({ pane_id: "5", payload: { content: "MAIL 9002 from RusticPine: QUESTION ompkit-5197gm.31: control" } });
	expect(f.ledger()).toMatchObject([{ message_id: 9002, status: "WAKE_DELIVERED", recipient: "JadeThrush", seat: "tern:5" }]);
	expect(f.calls.some(call => call.command === "omp-kit" || call.command === "ntm")).toBe(false);
}, fixtureDeadlineS() * 1000);
