import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import kitComposerState, { composerRecordPath, type ComposerStateContext, type ComposerStateRecord } from "./kit-composer-state";
import { ownedTmp } from "../src/kitlib/tmp.ts";

let freshSeq = 0;
/** A unique empty child dir under an owned parent; the parent's cleanup removes it. */
function freshDir(parent: string, prefix: string): string {
	const dir = join(parent, `${prefix}${process.pid}-${++freshSeq}`);
	mkdirSync(dir);
	return dir;
}

const base = realpathSync(ownedTmp("kit-composer-state").path);
afterAll(() => rmSync(base, { recursive: true, force: true }));

function repo(optedIn: boolean | undefined): string {
	const cwd = freshDir(base, "repo-");
	const git = Bun.spawnSync(["git", "init", "--quiet", cwd]);
	if (git.exitCode !== 0) throw new Error(git.stderr.toString());
	if (optedIn !== undefined) {
		mkdirSync(join(cwd, ".omp"));
		writeFileSync(join(cwd, ".omp", "fleet.json"), JSON.stringify({ enabled: optedIn }));
	}
	return cwd;
}

async function seat(opts: { optedIn?: boolean; mode?: string; cwd?: string; env?: Record<string, string | undefined>;
registry?: unknown; malformedRegistry?: boolean; registryOverride?: boolean } = {},
	runner: typeof kitComposerState = kitComposerState) {
	const handlers = new Map<string, ((event: never, ctx: ComposerStateContext) => unknown)[]>();
	const home = freshDir(base, "home-");
	const registryPath = opts.registryOverride ? join(home, "custom-seats.json") : join(home, ".local", "state", "omp-kit", "cc", "seats.v1.json");
	if (opts.registry !== undefined || opts.malformedRegistry) {
		mkdirSync(join(registryPath, ".."), { recursive: true });
		writeFileSync(registryPath, opts.malformedRegistry ? "{" : JSON.stringify(opts.registry));
	}
	const sessionFile = join(home, "session.jsonl");
	writeFileSync(sessionFile, "");
	const state = { text: "", intervals: 0, cleared: 0 };
	const ticks: Array<() => unknown> = [];
	const ctx: ComposerStateContext = {
		cwd: opts.cwd ?? repo(opts.optedIn ?? true), mode: opts.mode ?? "tui", hasUI: true, isIdle: () => true,
		ui: { getEditorText: () => state.text },
		sessionManager: { getSessionFile: () => sessionFile },
		setInterval: (cb: () => unknown) => { ticks.push(cb); return ++state.intervals; },
		clearTimer: () => void ++state.cleared,
	};
	await runner({ on: (event, handler) => void handlers.set(event, [...(handlers.get(event) ?? []), handler]) },
		{ home, env: { ...opts.env, ...(opts.registryOverride ? { CC_SEATS: registryPath } : {}) }, now: () => 1_000, pid: 4242 });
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

// COMPOSERANY1 (ompkit-eryua): the fleet opt-in no longer decides publication. A repo that never opted in
// publishes exactly like a fleet repo, so a restart helper can read any pane's composer; the non-interactive
// clause is unchanged and remains the control that keeps RPC and headless runs silent.
test("COMPOSERANY1 planted: a repo that never opted into the fleet publishes, and a non-interactive mode stays silent", async () => {
	const off = await seat({ optedIn: false });
	await off.fire("session_start");
	await off.fire("agent_end");
	expect(off.record()).toEqual({ schema: 1, session_file: realpathSync(off.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true, ...EMPTY_DIGEST });
	const rpc = await seat({ mode: "rpc" });
	await rpc.fire("session_start");
	expect(rpc.record()).toBeNull();
	const headless = await seat({ mode: "tui" });
	await headless.fire("session_start");
	expect(headless.record()).not.toBeNull();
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

const chiefCwd = repo(undefined);

test("planted: a registered chief publishes from a cwd outside its policy repo", async () => {
	const s = await seat({ cwd: chiefCwd, env: { TERN_PANE: "1756641624081" }, registry: registeredSeat(repo(true)) });
	await s.fire("session_start");
	expect(s.record()).toEqual({ schema: 1, session_file: realpathSync(s.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true, ...EMPTY_DIGEST });
});

// WAKEPENDING1 (ompkit-774u.99): the two skillgrowth seats sit on blocks past 2^53. A JS number
// cannot carry them, so the pane stays an exact decimal string when the registry is consulted.
test("WAKEPENDING1: a registered seat on a 64-bit block publishes from outside its policy repo", async () => {
	for (const pane of ["9374092541034498", "9374096836001793"]) {
		const policy = repo(true);
		const registry = { schema_version: "omp-kit.cc.seats.v1",
			sessions: [{ plane: "tern", repo: policy, session: "omp-chief", tern_session: "Default",
				seats: [{ pane: `tern:${pane}`, role: "chief" }] }] };
		const s = await seat({ cwd: chiefCwd, env: { TERN_PANE: pane }, registry });
		await s.fire("session_start");
		expect(s.record()).toMatchObject({ empty: true, idle: true });
	}
});

// COMPOSERANY1: an unregistered pane outside any fleet repo is exactly the case Joshua hit - his own tab -
// so it must publish. The interval still arms, and every tick still refreshes the record.
test("COMPOSERANY1 planted: an unregistered pane outside the policy repo publishes on every tick", async () => {
	const s = await seat({ cwd: chiefCwd, env: { TERN_PANE: "99" }, registry: registeredSeat(repo(true)) });
	await s.fire("session_start");
	expect(s.state.intervals).toBe(1);
	expect(s.record()).toEqual({ schema: 1, session_file: realpathSync(s.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true, ...EMPTY_DIGEST });
	s.state.text = "a draft in a pane nobody registered";
	await s.tick();
	expect(s.record()).toMatchObject({ empty: false, chars: "a draft in a pane nobody registered".length });
});

// COMPOSERANY1 supersedes the RESTARTRACE1 wait: 2026-10-26 17:26:51Z was a seat whose registry listing lagged
// its process, and the fix then was to re-check the registry every tick. With the opt-in gate gone there is no
// listing to wait for, so the record exists at session_start and a later listing cannot change it. The old
// implementation is still exercised by the blob-pinned negative below, which is what proves the behavior moved.
test("COMPOSERANY1: a seat unlisted in the registry publishes at session_start and a later listing changes nothing", async () => {
	const policyRepo = repo(true);
	const s = await seat({ cwd: chiefCwd, env: { TERN_PANE: "1756641624081" },
		registry: { schema_version: "omp-kit.cc.seats.v1", sessions: [] } });
	await s.fire("session_start");
	const first = s.record();
	expect(first).toEqual({ schema: 1, session_file: realpathSync(s.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true, ...EMPTY_DIGEST });
	const registryPath = join(dirname(s.sessionFile), ".local", "state", "omp-kit", "cc", "seats.v1.json");
	writeFileSync(registryPath, JSON.stringify(registeredSeat(policyRepo)));
	await s.tick();
	expect(s.record()).toEqual(first);
});

test("planted negative: the admitted first-tick publish FAILS under the old session_start-only decision", async () => {
	// Box 2, second clause: run the SAME admitted scenario against the actual pre-rewrite production
	// decision with real policy helpers and real session_start wiring through the seat harness.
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
	const listedRepo = repo(true);
	const live = await seat({ cwd: chiefCwd, env: { TERN_PANE: "1756641624081" }, registry: registeredSeat(listedRepo) }, oldImpl.default);
	await live.fire("session_start");
	expect(live.record()).toEqual({ schema: 1, session_file: realpathSync(live.sessionFile), pid: 4242, at: 1_000, empty: true, idle: true });
	const s = await seat({ cwd: chiefCwd, env: { TERN_PANE: "1756641624081" },
		registry: { schema_version: "omp-kit.cc.seats.v1", sessions: [] } }, oldImpl.default);
	await s.fire("session_start");
	expect(s.record()).toBeNull();
	expect(s.state.intervals).toBe(0);
	const registryPath = join(dirname(s.sessionFile), ".local", "state", "omp-kit", "cc", "seats.v1.json");
	writeFileSync(registryPath, JSON.stringify(registeredSeat(repo(true))));
	await s.tick();
	expect(s.record()).toBeNull();
});

// COMPOSERANY1: the registry is no longer read at all, so no registry shape - missing, wrong schema, null
// session, unparseable file, unreadable CC_SEATS path - can suppress a record. This is the negative that would
// catch a regression reintroducing a registry-dependent gate.
test("COMPOSERANY1 planted: no registry shape can suppress publication", async () => {
	for (const registry of [undefined, {}, { schema_version: "wrong", sessions: [] },
		{ schema_version: "omp-kit.cc.seats.v1", sessions: [null] }]) {
		const s = await seat({ cwd: repo(undefined), env: { TERN_PANE: "1756641624081" }, registry });
		await s.fire("session_start");
		expect(s.record()?.empty).toBe(true);
	}
	const malformed = await seat({ cwd: repo(undefined), env: { TERN_PANE: "1756641624081" }, malformedRegistry: true });
	await malformed.fire("session_start");
	expect(malformed.record()?.empty).toBe(true);
	const unreadable = await seat({ cwd: chiefCwd, env: { TERN_PANE: "1756641624081", CC_SEATS: base } });
	await unreadable.fire("session_start");
	expect(unreadable.record()?.empty).toBe(true);
});

test("COMPOSERANY1: CC_SEATS and an opted-out registered repo both publish", async () => {
	const on = await seat({ cwd: repo(undefined), env: { TERN_PANE: "1756641624081" },
		registryOverride: true, registry: registeredSeat(repo(true)) });
	await on.fire("session_start");
	expect(on.record()?.empty).toBe(true);
	const off = await seat({ env: { TERN_PANE: "1756641624081" }, registry: registeredSeat(repo(false)) });
	await off.fire("session_start");
	expect(off.record()?.empty).toBe(true);
});

test("a malformed registry preserves an opted-in cwd", async () => {
	const s = await seat({ env: { TERN_PANE: "1756641624081" }, malformedRegistry: true });
	await s.fire("session_start");
	expect(s.record()?.empty).toBe(true);
});
