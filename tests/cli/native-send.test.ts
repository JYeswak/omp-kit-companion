/**
 * NATIVESEND1a (ompkit-5197gm.8): repo send path goes through kit-seat request channel.
 * - planted: bare zsh pane is refused NO_SEAT and receives nothing.
 * - planted: omp pane with no fresh seat heartbeat is refused NO_SEAT and writes no request.
 * - control: omp pane receives exactly one request-file delivery and a typed delivered receipt.
 */
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { seatInboxDir } from "../../extensions/kit-seat.ts";
import { proveSend, type SendExec } from "../../src/send.ts";
import { SEAT_RECORD_STALE_MS } from "../../src/plane-tern.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness, type Harness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

function fakeTmuxPane(command: string, paneId: string, calls: string[][]): SendExec {
	return {
		run(argv) {
			calls.push([...argv]);
			if (argv.includes("#{pane_current_command}")) return { code: 0, out: `${command}\n` };
			if (argv.includes("#{pane_id}")) return { code: 0, out: `${paneId}\n` };
			if (argv.includes("capture-pane")) return { code: 0, out: "" };
			return { code: 0, out: "" };
		},
	};
}

function senderEnv(h: Harness): NodeJS.ProcessEnv {
	return { ...h.env, HOME: h.root, KIT_SEAT_STATE_DIR: h.stateDir, TMUX_TMPDIR: join(h.root, "managed") };
}

function dropDirOf(h: Harness): string {
	const dir = join(h.root, "send-drop");
	mkdirSync(dir, { recursive: true });
	return dir;
}

test("planted negative: a send to a bare zsh pane is refused NO_SEAT and types nothing", async () => {
	const h = await makeHarness({ idle: true, pane: "424242" });
	await h.fire("session_start"); // even a published record cannot make a shell pane a seat
	const calls: string[][] = [];
	const result = await proveSend({
		session: "s", pane: "%424242", message: "hello", dropDir: dropDirOf(h),
		exec: fakeTmuxPane("zsh", "%424242", calls), env: senderEnv(h),
		pollMs: 1, deadlineMs: 50, wait: async () => {}, knownPrefixes: new Set(), now: () => 1_000,
	});
	expect(result).toMatchObject({ status: "ADMISSION_REFUSED", code: "NO_SEAT", sends: 0, drop_path: null });
	expect(result.detail).toContain("NO_SEAT");
	expect(calls.some((argv) => argv[0] === "ntm" || argv.includes("send-keys") || argv.includes("paste"))).toBe(false);
	expect(existsSync(seatInboxDir(h.stateDir, h.pane))).toBe(false);
	expect(h.sent).toEqual([]);
	expect(readdirSync(dropDirOf(h))).toEqual([]);
}, fixtureDeadlineS() * 1000);

test("planted negative: an omp pane with no fresh seat heartbeat is refused NO_SEAT and writes no request", async () => {
	const h = await makeHarness({ idle: true, pane: "424242" });
	await h.fire("session_start"); // record updated_at = 1_000
	const calls: string[][] = [];
	const staleNow = 1_000 + SEAT_RECORD_STALE_MS + 1;
	const result = await proveSend({
		session: "s", pane: "%424242", message: "hello", dropDir: dropDirOf(h),
		exec: fakeTmuxPane("omp", "%424242", calls), env: senderEnv(h),
		pollMs: 1, deadlineMs: 50, wait: async () => {}, knownPrefixes: new Set(), now: () => staleNow,
	});
	expect(result).toMatchObject({ status: "ADMISSION_REFUSED", code: "NO_SEAT", sends: 0, drop_path: null });
	expect(result.detail).toContain("NO_SEAT");
	expect(calls.some((argv) => argv[0] === "ntm" || argv.includes("send-keys") || argv.includes("paste"))).toBe(false);
	expect(existsSync(seatInboxDir(h.stateDir, h.pane))).toBe(false);
	expect(h.sent).toEqual([]);
}, fixtureDeadlineS() * 1000);

test("control: an omp pane gets exactly one request-file delivery and a typed delivered receipt", async () => {
	const h = await makeHarness({ idle: true, pane: "424242" });
	await h.fire("session_start");
	const calls: string[][] = [];
	let clock = 1_000;
	let captured: { name: string; raw: string }[] = [];
	let drained = false;
	const wait = async (ms: number) => {
		clock += ms;
		if (drained) return;
		const inbox = seatInboxDir(h.stateDir, h.pane);
		captured = existsSync(inbox)
			? readdirSync(inbox)
				.filter((name) => name.endsWith(".json") && !name.endsWith(".receipt.json"))
				.map((name) => ({ name, raw: readFileSync(join(inbox, name), "utf8") }))
			: [];
		await h.tick(); // kit-seat drains: pi.sendMessage + accepted receipt
		await h.fire("turn_start"); // delivered receipt
		drained = true;
	};
	const result = await proveSend({
		session: "s", pane: "%424242", message: "hello", dropDir: dropDirOf(h),
		exec: fakeTmuxPane("omp", "%424242", calls), env: senderEnv(h),
		pollMs: 1, deadlineMs: 50, wait, knownPrefixes: new Set(), now: () => clock,
	});
	expect(captured).toHaveLength(1);
	const rawRequest = captured[0]!.raw;
	const request = JSON.parse(rawRequest) as {
		request_id: string; schema: number; pane_id: string; kind: string; repo: string;
		session_id: string; session_file: string; payload: { content: string; deliverAs: string; triggerTurn: boolean };
	};
	expect(request).toMatchObject({
		schema: 1, pane_id: "424242", kind: "message", repo: realpathSync(h.repo),
		session_id: h.sessionId, session_file: realpathSync(h.sessionFile),
		payload: { deliverAs: "followUp", triggerTurn: true },
	});
	expect(request.payload.content).toContain("hello");
	expect(result).toMatchObject({ status: "OK", sends: 1, drop_path: null });
	expect(result.marker).toMatch(/^kit-send-[0-9a-f]{12}$/);
	expect(h.sent).toHaveLength(1);
	expect(h.sent[0]).toMatchObject({ customType: "kit-seat", deliverAs: "followUp", triggerTurn: true });
	expect(h.sent[0]!.content).toBe(request.payload.content);
	const receipt = h.receiptOf(request.request_id);
	expect(receipt).toMatchObject({
		schema: 1, request_id: request.request_id, status: "delivered", ok: true, code: "OK", observed: "turn_start",
	});
	expect(receipt?.payload_sha256).toBe(createHash("sha256").update(rawRequest).digest("hex"));
	expect(calls.some((argv) => argv[0] === "ntm" || argv.includes("send-keys") || argv.includes("paste"))).toBe(false);
	expect(h.requestExists(request.request_id)).toBe(false);
	expect(readdirSync(dropDirOf(h))).toEqual([]);
}, fixtureDeadlineS() * 1000);
