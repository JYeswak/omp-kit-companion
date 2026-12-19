import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildTernProofKey, proveTernCliSend, proveTernEntry, routeSendTarget } from "../../src/send.ts";
import type { ComposerVerdict } from "../../src/send.ts";
import { parseSessionView, readSessionTail, SESSION_HEAD_BYTES, SESSION_TAIL_WINDOW_BYTES } from "../../src/session-journal.ts";
import type { SessionProofRange } from "../../src/session-journal.ts";
import type { SessionJournalView } from "../../src/session-journal.ts";
import type { TernObserverIo } from "../../src/plane-tern.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

/** TERNADDR1 and SESSIONCAP1 native prompt delivery and bounded journal proof. */

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-tern-native", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

const noWait = async (_ms: number) => {};
const EMPTY_PREFIXES: ReadonlySet<string> = new Set<string>();

function freshDir(prefix: string): string {
	const dir = join(scratch, `${prefix}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** Each test gets its own parent, so the sibling tern-pending ledger never leaks between tests. */
function dropDir(): string {
	const dir = join(freshDir("case"), "send-drop");
	mkdirSync(dir, { recursive: true });
	return dir;
}

function idleJournal(repo: string, uuid: string): string {
	return [
		JSON.stringify({ type: "session", id: uuid, cwd: repo, version: 3 }),
		JSON.stringify({ type: "message", id: "m1", parentId: null, message: { role: "user", content: "prior" } }),
		JSON.stringify({ type: "message", id: "m2", parentId: "m1", message: { role: "assistant", content: "done", stopReason: "stop" } }),
		"",
	].join("\n");
}

interface Taken { runs: string[][]; luaDispatches: number }

/** Owned inspect/process/identity responses; native ask journals its decoded prompt. */
interface TernFixture { io: TernObserverIo; taken: Taken; repo: string; sessionFile: string; tailReads: number[] }

const OVER_CAP = 64 * 1024 * 1024;

/** ~70 MiB of history, then a settled turn, the dispose exit omp writes before cancelling its jobs, and a leaf
 * pin (omp 18.10.3 writes none), so the bounded tail is anchored with a proven leaf (ompkit-774u.1.3). */
function overCapJournal(repo: string, uuid: string): string {
	const filler = "x".repeat(64 * 1024);
	const lines = [JSON.stringify({ type: "session", id: uuid, cwd: repo, version: 3 }),
		JSON.stringify({ type: "message", id: "m0", parentId: null, message: { role: "user", content: "first" } })];
	let parent = "m0";
	for (let n = 1; n <= 1_120; n++) {
		lines.push(JSON.stringify({ type: "custom", id: `pad-${n}`, parentId: parent, customType: "memory_recall", data: filler }));
		parent = `pad-${n}`;
	}
	lines.push(JSON.stringify({ type: "message", id: "m1", parentId: parent, message: { role: "user", content: "prior" } }),
		JSON.stringify({ type: "message", id: "m2", parentId: "m1", message: { role: "assistant", content: "done", stopReason: "stop" } }),
		JSON.stringify({ type: "custom", id: "exit-1", parentId: "m2", customType: "session_exit",
			data: { reason: "dispose", kind: "normal", recordedAt: "2026-10-20T02:00:00.000Z" } }),
		JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "exit-1", activeLeafId: "exit-1" }));
	return lines.join("\n") + "\n";
}

function ternFixture(opts: { overCap?: boolean; boundedReader?: boolean } = {}): TernFixture {
	const paneId = 5;
	const repo = freshDir("repo");
	const uuid = `sess-${Math.random().toString(36).slice(2)}`;
	const sessionFile = join(scratch, `session-${Math.random().toString(36).slice(2)}.jsonl`);
	let journal = opts.overCap ? overCapJournal(repo, uuid) : idleJournal(repo, uuid);
	const leafId = opts.overCap ? "exit-1" : "m2";
	writeFileSync(sessionFile, journal);
	const taken: Taken = { runs: [], luaDispatches: 0 };
	const tailReads: number[] = [];
	const userEntry = (content: string) => {
		const entry = JSON.stringify({ type: "message", id: `m-live-${taken.runs.length}`, parentId: leafId, message: { role: "user", content } }) + "\n";
		journal += entry;
		appendFileSync(sessionFile, entry);
	};
	const clients = [{ kind: "window", window: "2", identity: { hops: [{ method: "local" }] } }];
	const discovery = JSON.stringify({ clients, sessions: [], panes: [] });
	const inspect = JSON.stringify({ clients, sessions: [{ id: 7, name: "omp-test", tabs: [{ blocks: [{ id: paneId }] }] }],
		panes: [{ pane: paneId, cwd: repo, working: false, exited: null, omp_session_file: sessionFile }] });
	const proc = JSON.stringify({ pane: paneId, foreground: { argv: ["omp"], pid: 1234, cwd: repo, name: "omp" } });
	const io: TernObserverIo = {
		run(argv, env) {
			taken.runs.push([...argv]);
			if (argv[1] === "--window") return { code: 2, out: "" };
			if (argv.includes("carly") && (argv[1] !== "ctl" || env?.TERN_PANE !== "" || !env.TERN_WINDOW_KEY))
				return { code: 1, out: '{"ok":false,"error":"no Tern window on this machine shows this pane"}' };
			// The verdict read is not a turn: it reports the last tool answer, never an effect.
			if (argv.includes("carly") && argv.includes("ok")) return { code: 0, out: `{"ok":true}` };
			if (argv.includes("carly") && argv.includes("lua")) {
				taken.luaDispatches++;
				const groups = [...(argv[argv.length - 1] ?? "").matchAll(/string\.char\(([\d,]+)\)/g)].map((m) => m[1]!);
				userEntry(Buffer.from(groups[groups.length - 1]!.split(",").map(Number)).toString("utf8"));
				return { code: 0, out: "" };
			}
			if (argv.includes("paste") || argv.includes("keys")) throw new Error("composer transport is forbidden");
			if (argv[0] === "/bin/ps") return { code: 0, out: "Mon Oct 20 02:00:00 2026 omp AGENT_NAME=FixtureSeat" };
			if (argv[0] === "am") return { code: 0, out: JSON.stringify({ agent_name: "FixtureSeat", pane_id: `tern:${paneId}`, project_key: resolve(repo), binding: "verified-live" }) };
			if (argv.includes("process")) return { code: 0, out: proc };
			if (argv[1] === "inspect") return { code: 0, out: argv[2] === "--window" ? inspect : discovery };
			if (argv.includes("capture")) return { code: 0, out: "" };
			return { code: 1, out: "" };
		},
		// Whole reads stop at the 64 MiB parse cap, as defaultTernIo's do; past it only the bounded reader sees the file.
		readSessionFile(path) { return path === sessionFile && Buffer.byteLength(journal) <= OVER_CAP ? journal : null; },
		readSeatRecord: () => JSON.stringify({ schema: 1, pane_id: String(paneId), repo, session_id: uuid,
			session_file: sessionFile, pid: 4242, mode: "tui", tui: true, session_modes: null, goal: null,
			idle: true, has_pending_messages: false, editor_text: null, editor_sha256: null, async_jobs: null,
			updated_at: Date.now() }),
		...(opts.boundedReader === false ? {} : {
			readSessionTail(path: string, proof?: SessionProofRange): SessionJournalView | null {
				const view = path === sessionFile ? readSessionTail(path, undefined, proof) : null;
				if (view === null || view.fileSize <= OVER_CAP) return null;
				tailReads.push(view.head.length + view.tail.length);
				return view;
			},
		}),
		wait: noWait,
	};
	return { io, taken, repo, sessionFile, tailReads };
}


function send(fx: TernFixture, dir: string, extra: { windowKey?: string; composer?: (sessionFile: string) => ComposerVerdict } = {}) {
	return proveTernCliSend({ session: "omp-test", pane: "tern:5", message: "status update", dropDir: dir, cwd: fx.repo,
		knownPrefixes: EMPTY_PREFIXES, env: { AGENT_MAIL_PROJECT: fx.repo }, pollMs: 1, deadlineMs: 20, wait: noWait, io: fx.io, ...extra });
}


test("NATIVESEND1 TERNADDR1: no window key uses native ask and journal consumption", async () => {
	const fx = ternFixture();
	const dir = dropDir();
	const got = await send(fx, dir);
	expect(got).toMatchObject({ status: "OK", code: "PROVEN", sends: 1, drop_path: null });
	expect(got.offset).toBeGreaterThan(0);
	expect(fx.taken.luaDispatches).toBe(1);
	const turn = fx.taken.runs.find(argv => argv.includes("lua"));
	expect(turn?.slice(1, 4)).toEqual(["ctl", "carly", "lua"]);
	expect(fx.taken.runs.some(argv => argv.includes("paste") || argv.includes("keys"))).toBe(false);
	expect(readdirSync(dir)).toEqual([]);
});

test("control: a keyed seat keeps the one ctl turn, never pastes and never consults the composer record", async () => {
	const fx = ternFixture();
	let consulted = 0;
	const got = await send(fx, dropDir(), { windowKey: "/run/tern-fixture.sock", composer: () => { consulted++; return { state: "DRAFT" }; } });
	expect(got.status).toBe("OK");
	expect(fx.taken.luaDispatches).toBe(1);
	expect(fx.taken.runs.some(argv => argv.includes("paste") || argv.includes("keys"))).toBe(false);
	expect(consulted).toBe(0);
	expect(got.detail).not.toContain("paste");
});

test("control: a tmux pane still routes to the tmux (ntm) path and the Tern sender refuses it with zero io", async () => {
	expect(routeSendTarget("%54")).toEqual({ route: "tmux" });
	const fx = ternFixture();
	const got = await proveTernCliSend({ session: "omp-test", pane: "%54", message: "status update", dropDir: dropDir(),
		knownPrefixes: EMPTY_PREFIXES, pollMs: 1, deadlineMs: 20, wait: noWait, io: fx.io });
	expect(got.code).toBe("TERN_ROUTE_MISMATCH");
	expect(fx.taken.runs).toEqual([]);
});


test("SESSIONCAP1: a 70 MiB seat is observed, admitted and proven from bounded tail reads only", async () => {
	const fx = ternFixture({ overCap: true });
	const dir = dropDir();
	const got = await send(fx, dir);
	expect(got.status).toBe("OK");
	expect(got.code).toBe("PROVEN");
	expect(got.sends).toBe(1);
	expect(got.offset).toBeGreaterThan(OVER_CAP);
	expect(fx.taken.luaDispatches).toBe(1);
	expect(fx.taken.runs.some(argv => argv.includes("paste") || argv.includes("keys"))).toBe(false);
	// Observe (bracketed), eligibility, pre-effect re-read and proof: every read is bounded.
	expect(fx.tailReads.length).toBeGreaterThanOrEqual(4);
	for (const bytes of fx.tailReads) expect(bytes).toBeLessThanOrEqual(SESSION_TAIL_WINDOW_BYTES + SESSION_HEAD_BYTES);
	expect(readdirSync(dir)).toEqual([]);
});

test("control: the same 70 MiB seat without the bounded reader is never typed into", async () => {
	const fx = ternFixture({ overCap: true, boundedReader: false });
	const got = await send(fx, dropDir());
	expect(got.sends).toBe(0);
	expect(fx.taken.luaDispatches).toBe(0);
	expect(got.detail).toContain("session file unreadable");
});

test("SESSIONCAP1 proof: past the cap the pre-send pin is the cursor's last bytes plus the inode, so a replaced file never proves", () => {
	const repo = freshDir("repo");
	const path = join(scratch, `session-pin-${Math.random().toString(36).slice(2)}.jsonl`);
	const before = overCapJournal(repo, "sess-pin");
	writeFileSync(path, before);
	const view = readSessionTail(path)!;
	const journal = parseSessionView(view);
	expect(journal).toMatchObject({ status: "KNOWN", leafId: "exit-1", oracleBusy: false });
	if (journal.status !== "KNOWN") return;
	const key = buildTernProofKey(view, journal, { kind: "message", payload: "hi\n[kit-send-pin]", marker: "kit-send-pin", objective: "" });
	expect(key.prefixStart).toBe(key.cursorBytes - 64 * 1024);
	expect(key.fileIdentity).toBe(view.identity);
	const entry = JSON.stringify({ type: "message", id: "m-live", parentId: "exit-1", message: { role: "user", content: "hi\n[kit-send-pin]" } }) + "\n";
	// Rotated: byte-identical content plus the entry, renamed over the path as a new inode.
	const rotated = `${path}.rotated`;
	writeFileSync(rotated, before + entry);
	renameSync(rotated, path);
	expect(proveTernEntry(readSessionTail(path)!, key)).toEqual({ status: "UNCERTAIN", reason: "JOURNAL_REPLACED" });
	// Control: the same entry appended to the pinned inode proves at its offset.
	writeFileSync(path, before);
	const pinned = readSessionTail(path)!;
	const inPlace = buildTernProofKey(pinned, journal, { kind: "message", payload: "hi\n[kit-send-pin]", marker: "kit-send-pin", objective: "" });
	appendFileSync(path, entry);
	expect(proveTernEntry(readSessionTail(path)!, inPlace)).toEqual({ status: "PROVEN", offset: Buffer.byteLength(before),
		entryId: "m-live", steering: false });
	// A rewrite inside the pinned bytes on the same inode is a changed prefix.
	const tampered = Buffer.from(before + entry);
	tampered[Buffer.byteLength(before) - 10] = 0x20;
	writeFileSync(path, tampered);
	expect(proveTernEntry(readSessionTail(path)!, inPlace)).toMatchObject({ status: "UNCERTAIN" });
});

/** ~9 MiB of chained records after `parent`, enough to push a key's pinned range out of the 8 MiB tail. */
function growth(parent: string, tag: string): string {
	const filler = "y".repeat(64 * 1024);
	const lines: string[] = [];
	for (let n = 1; n <= 144; n++) {
		lines.push(JSON.stringify({ type: "custom", id: `${tag}-${n}`, parentId: parent, customType: "memory_recall", data: filler }));
		parent = `${tag}-${n}`;
	}
	return lines.join("\n") + "\n";
}

test("SESSIONCAP1 proof: a key whose pinned range left the 8 MiB tail still proves from a bounded range read", () => {
	const repo = freshDir("repo");
	const path = join(scratch, `session-grow-${Math.random().toString(36).slice(2)}.jsonl`);
	const before = overCapJournal(repo, "sess-grow");
	writeFileSync(path, before);
	const view = readSessionTail(path)!;
	const journal = parseSessionView(view);
	if (journal.status !== "KNOWN") throw new Error("fixture not KNOWN");
	const key = buildTernProofKey(view, journal, { kind: "message", payload: "hi\n[kit-send-grow]", marker: "kit-send-grow", objective: "" });
	const range = { start: key.prefixStart, cursor: key.cursorBytes };
	appendFileSync(path, JSON.stringify({ type: "message", id: "m-live", parentId: "exit-1", message: { role: "user", content: "hi\n[kit-send-grow]" } }) + "\n");
	const proven = { status: "PROVEN", offset: Buffer.byteLength(before), entryId: "m-live", steering: false };
	expect(proveTernEntry(readSessionTail(path, undefined, range)!, key)).toEqual(proven);
	appendFileSync(path, growth("m-live", "late"));
	const grown = readSessionTail(path, undefined, range)!;
	expect(grown.tailStart).toBeGreaterThan(key.cursorBytes);
	expect(proveTernEntry(grown, key)).toEqual(proven);
	// The bytes read stay bounded: the key's range plus one window after its cursor.
	expect(grown.proofRange!.bytes.length).toBeLessThanOrEqual(key.cursorBytes - key.prefixStart + SESSION_TAIL_WINDOW_BYTES);
	// Control: a same-size rewrite inside the pinned range never proves.
	const tampered = readFileSync(path);
	tampered[key.cursorBytes - 10] = 0x20;
	writeFileSync(path, tampered);
	expect(proveTernEntry(readSessionTail(path, undefined, range)!, key)).toEqual({ status: "UNCERTAIN", reason: "JOURNAL_PREFIX_CHANGED" });
	// Control: a replaced file (new inode, original bytes) is JOURNAL_REPLACED.
	tampered[key.cursorBytes - 10] = Buffer.from(before)[key.cursorBytes - 10]!;
	writeFileSync(`${path}.new`, tampered);
	renameSync(`${path}.new`, path);
	expect(proveTernEntry(readSessionTail(path, undefined, range)!, key)).toEqual({ status: "UNCERTAIN", reason: "JOURNAL_REPLACED" });
});

test("SESSIONCAP1 proof: a whole-read key of a small file still proves after the file grows past the cap", () => {
	const repo = freshDir("repo");
	const path = join(scratch, `session-small-${Math.random().toString(36).slice(2)}.jsonl`);
	const small = [JSON.stringify({ type: "session", id: "sess-small", cwd: repo, version: 3 }),
		JSON.stringify({ type: "message", id: "m1", parentId: null, message: { role: "user", content: "prior" } }),
		JSON.stringify({ type: "message", id: "m2", parentId: "m1", message: { role: "assistant", content: "done", stopReason: "stop" } })].join("\n") + "\n";
	writeFileSync(path, small);
	const key = buildTernProofKey(small, { sessionId: "sess-small", leafId: "m2" }, { kind: "message", payload: "hi\n[kit-send-small]", marker: "kit-send-small", objective: "" });
	const range = { start: key.prefixStart, cursor: key.cursorBytes };
	appendFileSync(path, JSON.stringify({ type: "message", id: "m-live", parentId: "m2", message: { role: "user", content: "hi\n[kit-send-small]" } }) + "\n");
	appendFileSync(path, growth("m-live", "a") + growth("a-144", "b") + growth("b-144", "c") + growth("c-144", "d")
		+ growth("d-144", "e") + growth("e-144", "f") + growth("f-144", "g") + growth("g-144", "h"));
	const view = readSessionTail(path, undefined, range)!;
	expect(view.fileSize).toBeGreaterThan(OVER_CAP);
	expect(proveTernEntry(view, key)).toEqual({ status: "PROVEN", offset: Buffer.byteLength(small), entryId: "m-live", steering: false });
	// Control: without the range the same view cannot prove and says so.
	expect(proveTernEntry(readSessionTail(path)!, key)).toEqual({ status: "UNCERTAIN", reason: "JOURNAL_PREFIX_BEYOND_WINDOW" });
});
