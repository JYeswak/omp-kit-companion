import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import kitComposerState, { composerRecordPath, type ComposerStateContext, type ComposerStateRecord } from "./kit-composer-state";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { runFixture } from "../tests/cli/fixture-process.ts";

let freshSeq = 0;
/** A unique empty child dir under an owned parent; the parent's cleanup removes it. */
function freshDir(parent: string, prefix: string): string {
	const dir = join(parent, `${prefix}${process.pid}-${++freshSeq}`);
	mkdirSync(dir);
	return dir;
}

const base = realpathSync(ownedTmp("kit-composer-state").path);
afterAll(() => rmSync(base, { recursive: true, force: true }));

function policyRepo(optedIn: boolean): string {
	const cwd = freshDir(base, "repo-");
	const git = runFixture(["git", "init", "--quiet"], { cwd, env: { ...process.env, GIT_CEILING_DIRECTORIES: base } });
	if (git.rc !== 0) throw new Error(new TextDecoder().decode(git.stderr));
	if (optedIn) {
		mkdirSync(join(cwd, ".omp"));
		writeFileSync(join(cwd, ".omp", "fleet.json"), JSON.stringify({ enabled: true }));
	}
	return cwd;
}

async function seat(opts: { cwd?: string; pane?: string; registry?: unknown } = {},
	runner: typeof kitComposerState = kitComposerState) {
	const handlers = new Map<string, ((event: never, ctx: ComposerStateContext) => unknown)[]>();
	const home = freshDir(base, "home-");
	const registryPath = join(home, ".local", "state", "omp-kit", "cc", "seats.v1.json");
	mkdirSync(dirname(registryPath), { recursive: true });
	writeFileSync(registryPath, JSON.stringify(opts.registry ?? { schema_version: "omp-kit.cc.seats.v1", sessions: [] }));
	const sessionFile = join(home, "session.jsonl");
	writeFileSync(sessionFile, "");
	const state = { text: "", at: 1_000, intervals: 0, cleared: 0 };
	const ticks: Array<() => unknown> = [];
	const ctx: ComposerStateContext = {
		cwd: opts.cwd ?? base, mode: "tui", hasUI: true, isIdle: () => true,
		ui: { getEditorText: () => state.text },
		sessionManager: { getSessionFile: () => sessionFile },
		setInterval: (cb: () => unknown) => { ticks.push(cb); return ++state.intervals; },
		clearTimer: () => void ++state.cleared,
	};
	const deps = { home, env: { TERN_PANE: opts.pane }, now: () => state.at, pid: 4242 };
	await runner({ on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]) }, deps);
	const fire = async (event: string) => { for (const h of handlers.get(event) ?? []) await h(undefined as never, ctx); };
	const tick = async () => { for (const cb of ticks) await cb(); };
	const path = composerRecordPath(home, realpathSync(sessionFile));
	const record = () => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as ComposerStateRecord : null;
	return { state, fire, tick, record, path, sessionFile };
}

/** An empty composer's additive RESUMEENTER1 fields: the digest of "" and zero code points. */
const EMPTY_DIGEST = { sha256: createHash("sha256").update("").digest("hex"), chars: 0 };

test("planted: an empty composer is published as empty, keyed by the session file's realpath", async () => {
	const s = await seat();
	await s.fire("session_start");
	expect(s.record()).toEqual({ schema: 1, session_file: realpathSync(s.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true, ...EMPTY_DIGEST });
	expect(s.state.intervals).toBe(1);
});

test("a draft is published as not empty, and the record never carries its text", async () => {
	const s = await seat();
	s.state.text = "please also check the inbox";
	await s.fire("session_start");
	expect(s.record()?.empty).toBe(false);
	expect(readFileSync(s.path, "utf8")).not.toContain("inbox");
});

test("planted RESUMEENTER1: the record carries the draft's sha256 and code-point count, so a helper can prove its own paste", async () => {
	const s = await seat();
	const line = "/goal resume — é";
	s.state.text = line;
	await s.fire("session_start");
	const rec = s.record();
	expect(rec?.sha256).toBe(createHash("sha256").update(line, "utf8").digest("hex"));
	expect(rec?.chars).toBe(16);
	s.state.text = `${line} `;
	await s.tick();
	expect(s.record()?.sha256).not.toBe(rec?.sha256);
	expect(readFileSync(s.path, "utf8")).not.toContain("goal resume");
});

test("a turn boundary republishes the composer as it is now", async () => {
	const s = await seat();
	await s.fire("session_start");
	s.state.text = "typed after the turn";
	await s.fire("agent_end");
	expect(s.record()?.empty).toBe(false);
	s.state.text = "  ";
	await s.fire("agent_start");
	expect(s.record()?.empty).toBe(true);
});

test("unchanged samples and turn events leave the record alone until the 10-second heartbeat", async () => {
	const s = await seat();
	await s.fire("session_start");
	const inode = statSync(s.path).ino;
	s.state.at = 6_000;
	await s.tick();
	await s.fire("agent_end");
	expect(s.record()?.at).toBe(1_000);
	expect(statSync(s.path).ino).toBe(inode);
	s.state.at = 11_000;
	await s.tick();
	expect(s.record()?.at).toBe(11_000);
	s.state.at = 12_000;
	s.state.text = "changed before the next heartbeat";
	await s.fire("agent_end");
	expect(s.record()).toMatchObject({ at: 12_000, empty: false });
});

test("startup reaps stale files from dead writers but keeps live, fresh and foreign files", async () => {
	const s = await seat();
	s.state.at = 60_000;
	const dir = dirname(s.path);
	mkdirSync(dir, { recursive: true });
	const dead = 2_147_483_647; // Above the kernel's allocatable PID range on Darwin and Linux.
	const stale = 44_999;
	const boundary = 45_000;
	const entries = [
		{ name: "1111111111111111.json", pid: dead, at: stale, keep: false },
		{ name: `1111111111111111.json.${dead}.tmp`, pid: dead, at: stale, keep: false },
		{ name: "2222222222222222.json", pid: process.pid, at: stale, keep: true },
		{ name: `2222222222222222.json.${process.pid}.tmp`, pid: process.pid, at: stale, keep: true },
		{ name: "3333333333333333.json", pid: dead, at: boundary, keep: true },
		{ name: `3333333333333333.json.${dead}.tmp`, pid: dead, at: boundary, keep: true },
		{ name: "unrelated.json", pid: dead, at: stale, keep: true },
	];
	for (const { name, pid, at } of entries) {
		const file = join(dir, name);
		writeFileSync(file, JSON.stringify({ schema: 1, pid, at }));
		utimesSync(file, at / 1000, at / 1000);
	}
	await s.fire("session_start");
	expect(s.record()?.at).toBe(60_000);
	for (const { name, keep } of entries) expect(existsSync(join(dir, name)), name).toBe(keep);
});

test("shutdown removes the record and clears the interval", async () => {
	const s = await seat();
	await s.fire("session_start");
	expect(s.record()).not.toBeNull();
	await s.fire("session_shutdown");
	expect(s.record()).toBeNull();
	expect(s.state.cleared).toBe(1);
});

function registeredSeat(repo: string) {
	return { schema_version: "omp-kit.cc.seats.v1",
		sessions: [{ plane: "tern", repo, session: "omp-chief", tern_session: "Default",
			seats: [{ pane: "tern:1756641624081", role: "chief" }] }] };
}

test("historical RESTARTRACE1: the session_start-only gate misses a seat re-listed after restart", async () => {
	// The old decision is kept independently of the live extension, which now publishes without waiting for registration.
	// The old decision is a committed exported test input
	// (extensions/kit-composer-state.session-start-only.ts): publication runs have no ancestor
	// history, so materializing it via `git show` fails before the negative behavior (publication02a2
	// log810-820). Provenance: git blob 146f450e441f3aea9833c70455999d2c6b9b1244, the pre-rewrite
	// production decision (parent side of the RESTARTRACE1 rewrite 6fe186b1aa; re-verify with
	// `git log --oneline --find-object=146f450e441f3aea9833c70455999d2c6b9b1244 --
	// extensions/kit-composer-state.ts` and `git hash-object` on the fixture). The blob-sha1
	// assertion below pins the fixture bytes to that exact production module. Old logic checks
	// opt-in once and arms the interval only if on then, so a seat unlisted at start never
	// publishes even after the registry lists it.
	const repoRoot = join(import.meta.dir, "..");
	const oldSource = readFileSync(join(repoRoot, "extensions", "kit-composer-state.session-start-only.ts"), "utf8");
	const oldBytes = Buffer.from(oldSource, "utf8");
	const blobId = createHash("sha1").update(`blob ${oldBytes.length}\0`).update(oldBytes).digest("hex");
	expect(blobId).toBe("146f450e441f3aea9833c70455999d2c6b9b1244");
	const oldDir = freshDir(base, "old-decision-");
	writeFileSync(join(oldDir, "kit-composer-state.ts"), oldSource);
	writeFileSync(join(oldDir, "fleet-policy.ts"), readFileSync(join(repoRoot, "extensions", "fleet-policy.ts")));
	writeFileSync(join(oldDir, "kit-guard-optin.ts"), readFileSync(join(repoRoot, "extensions", "kit-guard-optin.ts")));
	// Dynamic import: the old decision has no static path; its bytes are materialized into the
	// fixture tmp dir at test time, so no static import can name it.
	const oldImpl: { default: typeof kitComposerState } = await import(pathToFileURL(join(oldDir, "kit-composer-state.ts")).href);
	// Paired control: the old production module is live through this same wiring — a seat listed at
	// start publishes on session_start. The late-listing silence below is the old session_start-only
	// decision, not a dead module or an empty tick array.
	const chiefCwd = policyRepo(false);
	const listedRepo = policyRepo(true);
	const live = await seat({ cwd: chiefCwd, pane: "1756641624081", registry: registeredSeat(listedRepo) }, oldImpl.default);
	await live.fire("session_start");
	expect(live.record()).toEqual({ schema: 1, session_file: realpathSync(live.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true });
	const s = await seat({ cwd: chiefCwd, pane: "1756641624081",
		registry: { schema_version: "omp-kit.cc.seats.v1", sessions: [] } }, oldImpl.default);
	await s.fire("session_start");
	expect(s.record()).toBeNull();
	expect(s.state.intervals).toBe(0);
	const registryPath = join(dirname(s.sessionFile), ".local", "state", "omp-kit", "cc", "seats.v1.json");
	writeFileSync(registryPath, JSON.stringify(registeredSeat(listedRepo)));
	await s.tick();
	expect(s.record()).toBeNull();
});
