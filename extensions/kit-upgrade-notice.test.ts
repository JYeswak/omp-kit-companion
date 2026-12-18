import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readKitLoad } from "../src/kit-load-receipt.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import kitUpgradeNotice, {
	compareSemver,
	pluginLinkVersion,
	installedRelease,
	loadedRelease,
	sessionKey,
	upgradeGap,
	SELF_RESTART_COMMAND,
	SELF_RESTART_SCRIPT,
	upgradeNoticeMessage,
	type UpgradeNoticeApi,
	type UpgradeNoticeContext,
	type UpgradeNoticeDeps,
	UPGRADE_NOTICE,
} from "./kit-upgrade-notice.ts";

const LOADED = "/Users/josh/.local/opt/omp-kit/releases/0.2.57/extensions/kit-upgrade-notice.ts";
const INSTALLED_58 = "../releases/0.2.58/bin/omp-kit";
const INSTALLED_57 = "../releases/0.2.57/bin/omp-kit";

type Sent = { content: string; deliverAs: string | undefined };

function fakePi(ctx: UpgradeNoticeContext): { api: UpgradeNoticeApi; sent: Sent[]; handlers: Record<string, (e: unknown, c: UpgradeNoticeContext) => unknown> } {
	const sent: Sent[] = [];
	const handlers: Record<string, (e: unknown, c: UpgradeNoticeContext) => unknown> = {};
	return {
		sent,
		handlers,
		api: {
			on: (event: string, handler: (e: unknown, c: UpgradeNoticeContext) => unknown) => {
				handlers[event] = handler;
			},
			sendMessage: (message, options) => {
				sent.push({ content: message.content, deliverAs: options?.deliverAs });
			},
		} as UpgradeNoticeApi,
	};
}

function files(initial: Record<string, string> = {}, profileLinks: Record<string, string> = {}): {
	deps: Pick<UpgradeNoticeDeps, "readFile" | "writeFile" | "readlink" | "isTTY">;
	store: Record<string, string>;
	writes: string[];
} {
	const store: Record<string, string> = { ...initial };
	const writes: string[] = [];
	return {
		store,
		writes,
		deps: {
			isTTY: true,
			// NOTICEGATESLICE1: the gate reads the seat's kit-plugin link as well as the installed symlink, so this stub is
			// path-aware. A profile link resolves to a release DIRECTORY whose basename is the version; the default answers
			// the installed release, which is the state every pre-existing test assumes, and a test can override one path.
			readlink: (path: string) => path.includes("node_modules/omp-kit-companion")
				? profileLinks[path] ?? "../releases/0.2.58"
				: INSTALLED_58,
			readFile: (path) => store[path],
			writeFile: (path, content) => {
				writes.push(path);
				store[path] = content;
			},
		},
	};
}

const IDLE: UpgradeNoticeContext = { sessionManager: { getSessionId: () => "seat-1" }, isIdle: () => true };
const BUSY: UpgradeNoticeContext = { sessionManager: { getSessionId: () => "seat-1" }, isIdle: () => false };

test("KITLOADWITNESS1 binds the loaded module to a new native activation at the same PID", async () => {
	const work = ownedTmp("kit-activation");
	try {
		const home = work.path;
		const release = join(home, ".local", "opt", "omp-kit", "releases", "0.2.58");
		const entry = "extensions/kit-upgrade-notice.ts";
		const path = join(release, entry);
		mkdirSync(join(release, "extensions"), { recursive: true });
		const build = await Bun.build({
			entrypoints: [join(import.meta.dir, "kit-upgrade-notice.ts")], target: "bun", format: "esm", minify: false,
		});
		expect(build.success).toBe(true);
		const bytes = new Uint8Array(await build.outputs[0]!.arrayBuffer());
		const digest = createHash("sha256").update(bytes).digest("hex");
		writeFileSync(path, bytes);
		const manifest = JSON.stringify({
			schema_version: 1, version: "0.2.58", source_tag: "v0.2.58",
			files: [{ path: "bin/omp-kit", sha256: "a".repeat(64) }, { path: entry, sha256: digest }],
		});
		writeFileSync(join(release, "release-manifest.json"), manifest);
		const proof = join(home, ".local", "opt", "omp-kit", "verified-releases");
		mkdirSync(proof, { mode: 0o700 });
		const manifestSha256 = createHash("sha256").update(manifest).digest("hex");
		writeFileSync(join(proof, "0.2.58.json"), JSON.stringify({
			schema_version: 1, version: "0.2.58", archive_sha256: "a".repeat(64), manifest_sha256: manifestSha256,
		}), { mode: 0o600 });
		const sessionFile = join(home, "seat.jsonl");
		const entries = [{ type: "custom", customType: "session_activation", id: "before",
			timestamp: "2026-12-12T16:02:17.284Z" }];
		const persist = () => writeFileSync(sessionFile, `${entries.map(row => JSON.stringify(row)).join("\n")}\n`);
		const ctx: UpgradeNoticeContext = { mode: "tui", sessionManager: {
			getSessionId: () => "seat-1", getSessionFile: () => sessionFile, getEntries: () => entries,
		} };
		// The runtime-produced bundle must load from its installed path, not from the checkout.
		const { default: packaged }: { default: typeof kitUpgradeNotice } = await import(pathToFileURL(path).href);
		const start = fakePi(ctx);
		const deps = { home, isTTY: false };
		await packaged(start.api, deps);
		start.handlers.session_start!(null, ctx);
		expect(readKitLoad(home, process.pid)).toBeNull(); // OMP has not created a durable journal yet.
		persist();
		start.handlers.tool_execution_end!(null, ctx);
		expect(readKitLoad(home, process.pid, sessionFile)).toMatchObject({
			pid: process.pid, sessionFile: realpathSync(sessionFile), activationId: "before", version: "0.2.58", bundleSha256: digest, manifestSha256,
		});
		entries.push({ type: "custom", customType: "session_exit", id: "exit", timestamp: "2026-12-12T16:02:21.000Z" });
		persist();
		expect(readKitLoad(home, process.pid, sessionFile)).toBeNull();
		entries.push({ type: "custom", customType: "session_activation", id: "after", timestamp: "2026-12-12T16:02:22.355Z" });
		persist();
		const reload = fakePi(ctx);
		await packaged(reload.api, deps);
		reload.handlers.session_start!(null, ctx);
		start.handlers.session_shutdown!(null, ctx); // A teardown cannot remove the newer witness.
		expect(readKitLoad(home, process.pid, sessionFile)).toMatchObject({ pid: process.pid, activationId: "after", bundleSha256: digest });
		expect([...start.sent, ...reload.sent]).toEqual([]);
		reload.handlers.session_shutdown!(null, ctx);
		expect(readKitLoad(home, process.pid)).toBeNull();
	} finally { work.cleanup(); }
});

test("behind: installed newer than loaded reads a gap with both versions", () => {
	expect(upgradeGap("0.2.57", "0.2.58")).toEqual({ installed: "0.2.58", loaded: "0.2.57" });
});

test("planted (a): an up-to-date seat reads no gap", () => {
	expect(upgradeGap("0.2.57", "0.2.57")).toBeNull();
});

test("planted (b): a seat ahead of the install (rollback) reads no gap", () => {
	expect(upgradeGap("0.2.58", "0.2.57")).toBeNull();
});

test("planted (c): unknown either side reads no gap, never a notice", () => {
	expect(upgradeGap(null, "0.2.58")).toBeNull();
	expect(upgradeGap("0.2.57", null)).toBeNull();
});

test("loaded: installed extension path parses; checkout and junk paths read null", () => {
	expect(loadedRelease(LOADED)).toBe("0.2.57");
	expect(loadedRelease("/Users/josh/Developer/omp-kit-companion/extensions/kit-upgrade-notice.ts")).toBeNull();
	expect(loadedRelease("/x/releases/nightly/extensions/kit-upgrade-notice.ts")).toBeNull();
	expect(loadedRelease(undefined)).toBeNull();
	expect(loadedRelease("")).toBeNull();
});

test("installed: exact kit symlink target parses; anything else reads null", () => {
	expect(installedRelease(INSTALLED_58)).toBe("0.2.58");
	expect(installedRelease("../releases/0.2.58/bin/omp-kit ")).toBeNull();
	expect(installedRelease("/usr/local/bin/omp-kit")).toBeNull();
	expect(installedRelease("../releases/0.2.58/bin/omp-kit-extra")).toBeNull();
});

test("semver: numeric comparison (0.2.7 < 0.2.55 < 0.2.57); lexicographic order would lie", () => {
	expect(compareSemver("0.2.7", "0.2.55") < 0).toBe(true);
	expect(compareSemver("0.2.55", "0.2.57") < 0).toBe(true);
	expect(compareSemver("0.2.57", "0.2.57")).toBe(0);
	expect(upgradeGap("0.2.7", "0.2.55")).toEqual({ installed: "0.2.55", loaded: "0.2.7" });
});

// SELFRESTART1 (ompkit-v66l.33): the acceptance filter is a regex, so the name is written as
// "message fleet:" for it to match, and the stock half is asserted here with the fleet half.
test("message fleet: the three self-restart steps in order, each with its exact command", () => {
	const msg = upgradeNoticeMessage("0.2.58", "0.2.57", true);
	expect(msg).toContain("omp-kit 0.2.58 is installed; this seat runs 0.2.57; upgrade now");
	const save = msg.indexOf("Then save your work: `git commit --only");
	const run = msg.indexOf("2. Run the self-restart helper: `python3 ~/.claude/skills/omp-kit-orchestration/scripts/self_restart.py`");
	const final = msg.indexOf("3. If the helper prints a `keep:` line, run that printed line as your one final tool call, then end your turn.");
	expect(save).toBeGreaterThan(-1);
	expect(run).toBeGreaterThan(save);
	expect(final).toBeGreaterThan(run);
	expect(SELF_RESTART_COMMAND).toBe("python3 ~/.claude/skills/omp-kit-orchestration/scripts/self_restart.py");
	expect(msg).toContain("`[pending]` commit");
	expect(msg).toContain("it records the request and returns at once");
	expect(msg).toContain("once this pane is idle with an empty composer");
	expect(msg).toContain("If it prints no `keep:` line, end your turn with no further tool call.");
	expect(msg).not.toContain("3. End your turn with no further tool call:");
	// SELFRESTARTBUSY1 (ompkit-1ra0d.221): parking the tool call holds the turn, so the pane never
	// idles and the watcher can never send /restart. The old "leave it running" text retired with that.
	expect(msg).not.toContain("Leave that command running");
	expect(msg).not.toContain("holds this tool call");
	// SUBAGENTRESTART1 (ompkit-o2iif): a task subagent that read this notice restarted its parent seat mid-work.
	const sub = msg.indexOf("A background task subagent is not the seat: ignore this notice and finish your task.");
	expect(sub).toBeGreaterThan(final);
	expect(msg).toContain("the helper refuses a subagent (REFUSED_SUBAGENT)");
	// Retired steps: no seat waits on the chief's sentinel, and no hand-written handoff ledger.
	expect(msg).not.toContain("loop_sentinel");
	expect(msg).not.toContain("handoff");
	// Stock mode names only how to restart omp: no fleet helper, no keep line, no fleet-only command.
	const stock = upgradeNoticeMessage("0.2.58", "0.2.57", false);
	expect(stock).toContain("omp --resume");
	expect(stock).not.toContain(SELF_RESTART_COMMAND);
	expect(stock).not.toContain("keep:");
	expect(stock).not.toContain("respawn_seat");
});

test("LIVEAGENTS1 (J-2026-11-08-02): step 1 keeps agents running on omp >= 18.18.1 and collects them first on older omp", () => {
	// ompkit-fp72.120.16.243 (J-2026-11-05-01): CrimsonHorizon self-restarted on this notice while two background
	// agents ran on an older omp; both were aborted mid-work. omp 18.18.1's /restart keeps them.
	const msg = upgradeNoticeMessage("0.2.91", "0.2.90", true);
	const wait = msg.indexOf("1. On omp 18.18.1 or later, running background task agents keep working across the restart.");
	const older = msg.indexOf("On an older omp, first collect each running agent's result");
	const save = msg.indexOf("Then save your work:");
	const run = msg.indexOf("2. Run the self-restart helper:");
	expect(wait).toBeGreaterThan(-1);
	expect(older).toBeGreaterThan(wait);
	expect(save).toBeGreaterThan(older);
	expect(run).toBeGreaterThan(save);
	expect(msg).toContain("REFUSED_LIVE_AGENTS");
});

test("message (stock): only how to restart omp; no fleet command, sentinel or handoff", () => {
	const msg = upgradeNoticeMessage("0.2.58", "0.2.57");
	expect(msg).toBe(
		"kit-upgrade-notice UPGRADE_NOTICE: omp-kit 0.2.58 is installed; this seat runs 0.2.57; upgrade now.\n" +
			"To load the new release, restart omp: save your work, exit omp, then start it again with `omp --resume` " +
			"to continue this session on 0.2.58.",
	);
	for (const fleetOnly of ["self_restart", "respawn_seat", "loop_sentinel", "handoff", "git commit --only"]) {
		expect(msg).not.toContain(fleetOnly);
	}
});

test("mode: the installed self-restart helper under home selects fleet text; its absence selects stock", async () => {
	for (const installed of [true, false]) {
		const f = files();
		const probed: string[] = [];
		const { api, sent, handlers } = fakePi(IDLE);
		await kitUpgradeNotice(api, {
			selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps,
			isFile: (path) => { probed.push(path); return installed; },
		});
		handlers["session_start"]!(null, IDLE);
		expect(probed).toEqual([`/h/${SELF_RESTART_SCRIPT}`]);
		expect(sent.length).toBe(1);
		expect(sent[0]!.content).toBe(upgradeNoticeMessage("0.2.58", "0.2.57", installed));
		expect(sent[0]!.content.includes(SELF_RESTART_COMMAND)).toBe(installed);
	}
});

// J-2026-11-09-03: every seat upgrades now. PAUSEDRESTART1 told a paused seat (the lead included, 2026-11-08 and
// 2026-11-09) to "stay paused" and wait for the lead. Planted: stopped-project and paused-goal seats get the
// fleet upgrade steps; the helper keeps a paused goal paused across the restart.
test("planted: stopped-project and paused-goal seats get the same upgrade-now notice as active seats", async () => {
	const config = JSON.stringify({ sessions: [
		{ session: "omp-test", repo: "/projects/stopped", pullEnabled: false },
		{ session: "active", repo: "/projects/active", pullEnabled: true },
	] });
	for (const [cwd, modes] of [
		["/projects/stopped", ["goal"]],
		["/projects/active", ["goal", "goal_paused"]],
		["/projects/active", ["goal_paused", "goal"]],
	] as const) {
		const ctx: UpgradeNoticeContext = {
			...IDLE, cwd, sessionManager: {
				getSessionId: () => "seat-1",
				getEntries: () => modes.map((mode) => ({ type: "mode_change", mode })),
			},
		};
		const f = files({ "/h/.config/omp-kit/fleet-watch.json": config });
		const { api, sent, handlers } = fakePi(ctx);
		await kitUpgradeNotice(api, { selfPath: LOADED, home: "/h", ...f.deps, isFile: () => true });
		handlers["session_start"]!(null, ctx);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.content).toBe(upgradeNoticeMessage("0.2.58", "0.2.57", true));
		expect(sent[0]!.content).not.toContain("stay paused");
	}
});

test("regex: a 1 MiB non-matching path completes without hanging", () => {
	const big = `/x/releases/${"9".repeat(1024 * 1024)}/extensions/kit-upgrade-notice.ts`;
	expect(loadedRelease(big)).toBeNull();
	expect(installedRelease(`../releases/${"8".repeat(1024 * 1024)}/bin/omp-kit`)).toBeNull();
});

test("live: a behind first session gets one notice; a later session gets none even after memory reset", async () => {
	const f = files();
	const processSent = new Set<string>();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, home: "/h", sentMemory: processSent, ...f.deps });
	handlers["session_start"]!(null, IDLE);
	expect(sent).toHaveLength(1);
	expect(sent[0]!.content).toContain("0.2.58 is installed; this seat runs 0.2.57");
	expect(sent[0]!.deliverAs).toBe("nextTurn");

	processSent.clear();
	const laterSession: UpgradeNoticeContext = {
		sessionManager: { getSessionId: () => "seat-2" },
		isIdle: () => true,
	};
	handlers["session_start"]!(null, laterSession);
	expect(sent).toHaveLength(1);
	expect(f.writes).toHaveLength(1);
});

for (const outcome of ["reconciled", "compensated", "compensated during observation"] as const) {
	test(`NOTICEPOSTCHECK1: a pending candidate never consumes a notice (${outcome})`, async () => {
		const temp = ownedTmp("notice-postcheck");
		try {
			const home = temp.path;
			const prefix = join(home, ".local", "opt", "omp-kit");
			const state = join(home, ".local", "state", "omp-kit");
			const stable = join(prefix, "bin", "omp-kit");
			const pending = join(state, "kit-update.pending.json");
			const marker = join(state, `upgrade-notice-${sessionKey("seat-1")}.json`);
			mkdirSync(join(prefix, "bin"), { recursive: true });
			mkdirSync(state, { recursive: true });
			for (const version of ["0.2.57", "0.2.58"]) {
				const bin = join(prefix, "releases", version, "bin");
				mkdirSync(bin, { recursive: true });
				writeFileSync(join(bin, "omp-kit"), "fixture");
			}
			writeFileSync(pending, JSON.stringify({ state: "PENDING", scope: "kit", kitVersion: "0.2.57" }));
			symlinkSync(INSTALLED_58, stable);
			const complete = () => {
				if (outcome !== "reconciled") {
					symlinkSync(INSTALLED_57, `${stable}.next`);
					renameSync(`${stable}.next`, stable);
				}
				unlinkSync(pending);
			};
			const { api, sent, handlers } = fakePi(IDLE);
			await kitUpgradeNotice(api, {
				selfPath: LOADED, home, isTTY: true,
				...(outcome === "compensated during observation" ? { readlink: (path: string) => {
					const target = readlinkSync(path);
					if (existsSync(pending)) complete();
					return target;
				} } : {}),
			});
			handlers["session_start"]!(null, IDLE);
			expect(sent).toEqual([]);
			expect(existsSync(marker)).toBe(false);

			if (outcome !== "compensated during observation") complete();
			handlers["tool_execution_end"]!(null, IDLE);
			handlers["tool_execution_end"]!(null, IDLE);
			expect(sent).toHaveLength(outcome === "reconciled" ? 1 : 0);
			expect(existsSync(marker)).toBe(outcome === "reconciled");
		} finally {
			temp.cleanup();
		}
	});
}

/** A temp home with kit releases 0.2.57 and 0.2.58, the stable link on 0.2.58 and an optional hold file in the state dir. */
function heldHome(hold: Record<string, unknown> | null): { home: string; holdFile: string; marker: string; cleanup: () => void } {
	const temp = ownedTmp("notice-hold");
	const home = temp.path;
	const prefix = join(home, ".local", "opt", "omp-kit");
	const state = join(home, ".local", "state", "omp-kit");
	mkdirSync(join(prefix, "bin"), { recursive: true });
	mkdirSync(state, { recursive: true });
	for (const version of ["0.2.57", "0.2.58"]) {
		const bin = join(prefix, "releases", version, "bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "omp-kit"), "fixture");
	}
	symlinkSync(INSTALLED_58, join(prefix, "bin", "omp-kit"));
	const holdFile = join(state, "upgrade-hold.json");
	if (hold !== null) writeFileSync(holdFile, JSON.stringify(hold));
	return { home, holdFile, marker: join(state, `upgrade-notice-${sessionKey("seat-1")}.json`), cleanup: temp.cleanup };
}

test("UPGRADEHOLD1: a fleet hold sends no notice and consumes no marker; deleting the file lets the notice through once", async () => {
	const held = heldHome({ reason: "consent prompt pending", by: "PeachLeopard", until: new Date(Date.now() + 3_600_000).toISOString() });
	try {
		const { api, sent, handlers } = fakePi(IDLE);
		await kitUpgradeNotice(api, { selfPath: LOADED, home: held.home, isTTY: true });
		handlers["session_start"]!(null, IDLE);
		handlers["tool_execution_end"]!(null, IDLE);
		expect(sent).toEqual([]);
		expect(existsSync(held.marker)).toBe(false);
		unlinkSync(held.holdFile);
		handlers["tool_execution_end"]!(null, IDLE);
		handlers["tool_execution_end"]!(null, IDLE);
		expect(sent).toHaveLength(1);
		expect(existsSync(held.marker)).toBe(true);
	} finally {
		held.cleanup();
	}
});

test("UPGRADEHOLD1: an expired hold, and a hold file that cannot be read as one only for a day, never block for good", async () => {
	const expired = heldHome({ reason: "consent prompt pending", by: "PeachLeopard", until: new Date(Date.now() - 3_600_000).toISOString() });
	try {
		const { api, sent, handlers } = fakePi(IDLE);
		await kitUpgradeNotice(api, { selfPath: LOADED, home: expired.home, isTTY: true });
		handlers["session_start"]!(null, IDLE);
		expect(sent).toHaveLength(1);
	} finally {
		expired.cleanup();
	}
	const junk = heldHome(null);
	try {
		writeFileSync(junk.holdFile, "not json");
		const fresh = fakePi(IDLE);
		await kitUpgradeNotice(fresh.api, { selfPath: LOADED, home: junk.home, isTTY: true });
		fresh.handlers["session_start"]!(null, IDLE);
		expect(fresh.sent).toEqual([]);
		utimesSync(junk.holdFile, new Date(Date.now() - 2 * 24 * 3_600_000), new Date(Date.now() - 2 * 24 * 3_600_000));
		fresh.handlers["tool_execution_end"]!(null, IDLE);
		fresh.handlers["tool_execution_end"]!(null, IDLE);
		expect(fresh.sent).toHaveLength(1);
	} finally {
		junk.cleanup();
	}
});

test("planted (d): busy delivery goes aside, idle goes nextTurn", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(BUSY);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-9", home: "/h", ...f.deps });
	handlers["session_start"]!(null, BUSY);
	expect(sent.length).toBe(1);
	expect(sent[0]!.deliverAs).toBe("aside");
});

test("planted (e): an up-to-date seat gets none on either event", async () => {
	const f = files();
	f.deps.readlink = () => INSTALLED_57;
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	handlers["session_start"]!(null, IDLE);
	handlers["tool_execution_end"]!(null, IDLE);
	expect(sent).toEqual([]);
	expect(f.writes).toEqual([]);
});

test("planted (f): a newer release re-notices once; the old release never repeats", async () => {
	const f = files();
	const first = fakePi(IDLE);
	await kitUpgradeNotice(first.api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	first.handlers["session_start"]!(null, IDLE);
	expect(first.sent.length).toBe(1);
	const second = fakePi(IDLE);
	await kitUpgradeNotice(second.api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	second.handlers["session_start"]!(null, IDLE);
	expect(second.sent).toEqual([]);
	// The seat's own kit-plugin link moves with the installed release, so this override stays path-aware: a stub that
	// answers the kit-symlink shape for the profile path would read as an uninterpretable link and withhold the notice.
	f.deps.readlink = (path: string) => path.includes("node_modules/omp-kit-companion")
		? "../releases/0.2.59" : "../releases/0.2.59/bin/omp-kit";
	const third = fakePi(IDLE);
	await kitUpgradeNotice(third.api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	third.handlers["session_start"]!(null, IDLE);
	expect(third.sent.length).toBe(1);
	expect(third.sent[0]!.content).toContain("0.2.59 is installed");
});

test("planted (g): source-checkout path and missing symlink never notice", async () => {
	for (const deps of [
		{ selfPath: "/Users/josh/Developer/omp-kit-companion/extensions/kit-upgrade-notice.ts" },
		{ selfPath: LOADED, readlink: () => { throw new Error("ENOENT"); } },
	]) {
		const f = files();
		const { api, sent, handlers } = fakePi(IDLE);
		await kitUpgradeNotice(api, { selfPath: deps.selfPath, session: "seat-1", home: "/h", ...f.deps, ...deps });
		handlers["session_start"]!(null, IDLE);
		handlers["tool_execution_end"]!(null, IDLE);
		expect(sent).toEqual([]);
	}
});

test("markers: corrupt JSON reads as unsent, then records the send", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	handlers["session_start"]!(null, IDLE);
	expect(sent.length).toBe(1);
	const marker = Object.keys(f.store)[0]!;
	f.store[marker] = "not json{{{";
	const again = fakePi(IDLE);
	await kitUpgradeNotice(again.api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	again.handlers["session_start"]!(null, IDLE);
	expect(again.sent.length).toBe(1);
	expect(JSON.parse(f.store[marker]!)).toEqual(["0.2.58"]);
});

test("planted (h): a headless print-mode run never notices and never consumes the marker", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps, isTTY: false });
	handlers["session_start"]!(null, IDLE);
	handlers["tool_execution_end"]!(null, IDLE);
	expect(sent).toEqual([]);
	expect(f.writes).toEqual([]);
});

test("planted (i): a run with no session identity never notices", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi({ isIdle: () => true });
	await kitUpgradeNotice(api, { selfPath: LOADED, home: "/h", ...f.deps, isTTY: true });
	handlers["session_start"]!(null, { isIdle: () => true });
	expect(sent).toEqual([]);
	expect(f.writes).toEqual([]);
});

test("sessionKey: stable, hex, distinct per seat", () => {
	expect(sessionKey("seat-1")).toBe(sessionKey("seat-1"));
	expect(sessionKey("seat-1")).toMatch(/^[0-9a-f]{16}$/);
	expect(sessionKey("seat-1")).not.toBe(sessionKey("seat-2"));
	expect(UPGRADE_NOTICE).toBe("UPGRADE_NOTICE");
});

// UPGRADENOTES1 (ompkit-1ra0d.209): the notice lists what changed between the seat's release and
// the installed one, read from the installed release's CHANGELOG.md.
const CHANGELOG_125 = [
	"# Changelog",
	"",
	"## [1.2.5] - 2026-11-01",
	"",
	"### Added",
	"",
	"- new flag `--frobnicate` on `omp-kit sync`.",
	"- faster restarts on macOS.",
	"",
	"## [1.2.4] - 2026-10-20",
	"",
	"### Fixed",
	"",
	"- repair the stalled tick loop.",
	"",
	"## [1.2.3] - 2026-10-01",
	"",
	"### Fixed",
	"",
	"- old news the seat already runs.",
	"",
].join("\n");

test("UPGRADENOTES1: sections newer than the seat list newest-first; the seat's own section is excluded", () => {
	const msg = upgradeNoticeMessage("1.2.5", "1.2.3", true, { path: "/p/releases/1.2.5/CHANGELOG.md", text: CHANGELOG_125 });
	const head = msg.indexOf("What changed since 1.2.3:");
	expect(head).toBeGreaterThan(-1);
	const five = msg.indexOf("- new flag `--frobnicate`", head);
	const fast = msg.indexOf("- faster restarts on macOS.", head);
	const fix = msg.indexOf("- repair the stalled tick loop.", head);
	expect(five).toBeGreaterThan(head);
	expect(fast).toBeGreaterThan(five);
	expect(fix).toBeGreaterThan(fast);
	expect(msg).not.toContain("old news the seat already runs");
});

test("UPGRADENOTES1: an over-cap changelog ends with the 'and N more' line naming the path", () => {
	const bullets = Array.from({ length: 60 }, (_, i) => `- change number ${i}.`).join("\n");
	const text = `## [1.2.5]\n\n${bullets}\n`;
	const path = "/p/releases/1.2.5/CHANGELOG.md";
	const msg = upgradeNoticeMessage("1.2.5", "1.2.4", false, { path, text });
	expect(msg).toContain("What changed since 1.2.4:");
	expect(msg).toContain(`and 20 more; full notes: ${path}`);
	expect(msg).not.toContain("- change number 59.");
});

test("UPGRADENOTES1: a missing changelog yields today's exact notice", () => {
	expect(upgradeNoticeMessage("0.2.58", "0.2.57")).toBe(
		"kit-upgrade-notice UPGRADE_NOTICE: omp-kit 0.2.58 is installed; this seat runs 0.2.57; upgrade now.\n" +
			"To load the new release, restart omp: save your work, exit omp, then start it again with `omp --resume` " +
			"to continue this session on 0.2.58.",
	);
	const fleet = upgradeNoticeMessage("0.2.58", "0.2.57", true, { path: "/p/CHANGELOG.md", text: undefined });
	expect(fleet).not.toContain("What changed since");
});

test("UPGRADENOTES1 planted: today's notice has no changelog lines", () => {
	for (const msg of [upgradeNoticeMessage("0.2.58", "0.2.57"), upgradeNoticeMessage("0.2.58", "0.2.57", true)]) {
		expect(msg).not.toContain("What changed since");
		expect(msg).not.toContain("full notes:");
	}
});

test("UPGRADENOTES1: the handler reads the installed release's changelog through readFile", async () => {
	const f = files({ "/h/.local/opt/omp-kit/releases/0.2.58/CHANGELOG.md": "## [0.2.58]\n\n- installed news.\n" });
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	handlers["session_start"]!(null, IDLE);
	expect(sent.length).toBe(1);
	expect(sent[0]!.content).toContain("What changed since 0.2.57:");
	expect(sent[0]!.content).toContain("- installed news.");
});

// NOTICEGATESLICE1 (ompkit-v66l.22.4.2): a seat whose own kit-plugin link still points at the release it already runs would
// be told to restart onto a release it does not load, so it restarts, loads nothing new, and repeats. The gate suppresses
// only that case: an absent link is not a stale one, and the control below proves a current link still notifies.

test("NOTICEGATESLICE1 control: a seat whose own kit-plugin link is CURRENT for the installed release is notified as today", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	handlers["session_start"]!(null, IDLE);
	expect(sent).toHaveLength(1);
	expect(sent[0]!.content).toContain("0.2.58 is installed");
	expect(f.writes).toHaveLength(1);
});

test("NOTICEGATESLICE1-stale planted: a seat whose own kit-plugin link still points at the previous release gets no notice and consumes no marker", async () => {
	const f = files({}, { "/h/.omp/plugins/node_modules/omp-kit-companion": "../releases/0.2.57" });
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	handlers["session_start"]!(null, IDLE);
	expect(sent).toEqual([]);
	// Not merely deferred: the one-notice marker must stay unconsumed so the notice still arrives after the relink.
	expect(f.writes).toEqual([]);
});

test("NOTICEGATESLICE1 control: a seat with no kit-plugin link at all is still notified, because an absent link is not a stale one", async () => {
	const f = files();
	f.deps.readlink = (path: string) => {
		if (path.includes("node_modules/omp-kit-companion")) throw new Error("ENOENT");
		return INSTALLED_58;
	};
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, { selfPath: LOADED, session: "seat-1", home: "/h", ...f.deps });
	handlers["session_start"]!(null, IDLE);
	expect(sent).toHaveLength(1);
	expect(f.writes).toHaveLength(1);
});

// A seat running under `--profile X` loads THAT profile's link, not the shared default's. Gating on the default alone would
// silence a correctly relinked profile seat and let a stale profile seat restart onto nothing - the original bug, live.
// The profile comes from the seat's own command line, not from the module path, so the fixture names it the way a pane does.
const PROFILE_ARGS = "omp --profile codex --resume abc";

test("NOTICEGATESLICE1 profile planted: a profile seat whose OWN link is stale gets no notice, even when the default link is current", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, {
		selfPath: LOADED, seatArgs: PROFILE_ARGS, session: "seat-1", home: "/h", ...f.deps,
		readlink: (path: string) => path.includes("node_modules/omp-kit-companion")
			? (path.includes("/profiles/") ? "../releases/0.2.57" : "../releases/0.2.58")
			: INSTALLED_58,
	});
	handlers["session_start"]!(null, IDLE);
	expect(sent).toEqual([]);
	expect(f.writes).toEqual([]);
});

test("NOTICEGATESLICE1 profile control: a profile seat whose OWN link is current is notified, even when the default link is stale", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, {
		selfPath: LOADED, seatArgs: PROFILE_ARGS, session: "seat-1", home: "/h", ...f.deps,
		readlink: (path: string) => path.includes("node_modules/omp-kit-companion")
			? (path.includes("/profiles/") ? "../releases/0.2.58" : "../releases/0.2.57")
			: INSTALLED_58,
	});
	handlers["session_start"]!(null, IDLE);
	expect(sent).toHaveLength(1);
	expect(f.writes).toHaveLength(1);
});

// NOTICEGATESLICE1-NITS (ompkit-v66l.22.4.2.1): seats on this host are launched as `omp --restore .../.omp/profiles/<name>/agent/sessions/...`
// as well as with `--profile X`; seatProfile resolves both forms, so the committed evidence has to cover the restore form real
// seats use, and the notice's own comment must not claim the shared default link is the only one that gates.
const RESTORE_ARGS = "omp --restore /Users/josh/.omp/profiles/claude/agent/sessions/2026-12-01T00-06-50-997Z_abc.jsonl";

test("NOTICEGATESLICE1 source: the notice no longer claims only the shared default link is required", () => {
	const source = readFileSync(join(import.meta.dir, "kit-upgrade-notice.ts"), "utf8");
	expect(source).not.toContain("Only the shared default is required");
	expect(source).toContain("not the shared default");
});

test("NOTICEGATESLICE1-restore planted: a seat launched with --restore .../.omp/profiles/<name>/ whose OWN link is stale gets no notice, even when the default link is current", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, {
		selfPath: LOADED, seatArgs: RESTORE_ARGS, session: "seat-1", home: "/h", ...f.deps,
		readlink: (path: string) => path.includes("node_modules/omp-kit-companion")
			? (path.includes("/profiles/claude/") ? "../releases/0.2.57" : "../releases/0.2.58")
			: INSTALLED_58,
	});
	handlers["session_start"]!(null, IDLE);
	expect(sent).toEqual([]);
	expect(f.writes).toEqual([]);
});

test("NOTICEGATESLICE1-restore control: a seat launched with --restore .../.omp/profiles/<name>/ whose OWN link is current is notified, even when the default link is stale", async () => {
	const f = files();
	const { api, sent, handlers } = fakePi(IDLE);
	await kitUpgradeNotice(api, {
		selfPath: LOADED, seatArgs: RESTORE_ARGS, session: "seat-1", home: "/h", ...f.deps,
		readlink: (path: string) => path.includes("node_modules/omp-kit-companion")
			? (path.includes("/profiles/claude/") ? "../releases/0.2.58" : "../releases/0.2.57")
			: INSTALLED_58,
	});
	handlers["session_start"]!(null, IDLE);
	expect(sent).toHaveLength(1);
	expect(f.writes).toHaveLength(1);
});


test("NOTICEGATESLICE1 planted: a relative link target whose basename is not a version suppresses instead of resolving against cwd", () => {
	// The reader deliberately ANSWERS with a version: if the relative guard were removed, this would resolve against the
	// process cwd and return 9.9.9. A reader returning nothing could not tell the guard from a missing file.
	expect(pluginLinkVersion("../releases/current", () => JSON.stringify({ version: "9.9.9" }))).toBeNull();
	expect(pluginLinkVersion("0.2.58", () => undefined)).toBe("0.2.58");
});
