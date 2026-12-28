import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../tests/cli/fixture-process.ts";
import { fakeBoard } from "../tests/cli/lib/fake-board.ts";
import kitSeatIdentity, { exportBrAuthor, paneSeatName, validName } from "./kit-seat-identity";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const dirs: Array<{ path: string; cleanup(): void }> = [];
afterEach(() => { for (const d of dirs.splice(0)) d.cleanup(); });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** A home whose identity tree holds `files` ({"<project hash>/tern-<pane>": body}). */
function home(files: Record<string, string>): string {
	const dir = ownedTmp("seat-identity-test");
	dirs.push(dir);
	for (const [rel, body] of Object.entries(files)) {
		const path = join(dir.path, ".config", "agent-mail", "identity", rel);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, body);
	}
	return dir.path;
}

function freshHome(): string {
	const dir = ownedTmp("seat-identity-home");
	dirs.push(dir);
	return dir.path;
}

function sessionFile(h: string, header: Record<string, unknown>): string {
	const dir = join(h, ".session-fixtures");
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `${String(header.id ?? "session")}.jsonl`);
	writeFileSync(path, `${JSON.stringify({ type: "title", v: 1, title: "" })}\n${JSON.stringify({ type: "session", version: 3, cwd: h, ...header })}\n`);
	return path;
}

function storePath(h: string, sessionId: string): string {
	return join(h, ".local", "state", "omp-kit", "seat-names", `${sessionId}.json`);
}

async function load(
	env: Record<string, string | undefined>,
	h: string,
	notices: string[] = [],
	pi: unknown = {},
): Promise<Record<string, string | undefined>> {
	await kitSeatIdentity(pi, { env, home: h, notify: (line) => { notices.push(line); } });
	return env;
}

test("SEATNAME1: a restored seat without AGENT_NAME takes the one name its own pane's identity files give", async () => {
	const h = home({ "aaa/tern-929": '{"name":"OrangeRiver"}', "bbb/tern-929": '{"name":"orangeriver"}', "ccc/tern-930": '{"name":"Other"}' });
	expect((await load({ TERN_PANE: "929" }, h)).AGENT_NAME).toBe("OrangeRiver");
	// Swap the aliases without replacing the directories or changing the pane.
	const identity = join(h, ".config", "agent-mail", "identity");
	writeFileSync(join(identity, "aaa/tern-929"), '{"name":"orangeriver"}');
	writeFileSync(join(identity, "bbb/tern-929"), '{"name":"OrangeRiver"}');
	const restored = await load({ TERN_PANE: "929" }, h);
	expect([restored.AGENT_NAME, restored.BD_ACTOR, restored.BEADS_ACTOR]).toEqual(["OrangeRiver", "OrangeRiver", "OrangeRiver"]);
	// legacy bare-name body
	expect((await load({ TERN_PANE: "7" }, home({ "aaa/tern-7": "JadeDuck\n" }))).AGENT_NAME).toBe("JadeDuck");
});

test("SEATNAME1 planted: an existing AGENT_NAME is never replaced", async () => {
	const h = home({ "aaa/tern-929": '{"name":"OrangeRiver"}' });
	expect((await load({ TERN_PANE: "929", AGENT_NAME: "PeachLeopard" }, h)).AGENT_NAME).toBe("PeachLeopard");
	expect(paneSeatName({ TERN_PANE: "929", AGENT_NAME: "PeachLeopard" }, h)).toEqual({ kind: "kept", name: "PeachLeopard" });
});

test("SEATNAME1 planted: ambiguity, malformed names, a missing or foreign pane keep the pane judge refusing and the extension taking a new valid name", async () => {
	const cases: Array<[Record<string, string | undefined>, Record<string, string>, string]> = [
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"OrangeRiver"}', "bbb/tern-929": '{"name":"JadeHorizon"}' }, "bound to"],
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"../evil"}' }, "malformed"],
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"Orange River"}' }, "malformed"],
		[{ TERN_PANE: "929" }, { "aaa/tern-930": '{"name":"Other"}' }, "no identity file"],
		[{ TERN_PANE: "../929" }, { "aaa/tern-929": '{"name":"OrangeRiver"}' }, "no Tern pane"],
		[{}, { "aaa/tern-929": '{"name":"OrangeRiver"}' }, "no Tern pane"],
	];
	for (const [env, files, why] of cases) {
		const h = home(files);
		const seat = paneSeatName(env, h);
		expect(seat.kind, JSON.stringify(files)).toBe("none");
		expect(seat.kind === "none" ? seat.why : "", JSON.stringify(files)).toContain(why);
		const notices: string[] = [];
		const loaded = await load({ ...env }, h, notices);
		expect(validName(loaded.AGENT_NAME ?? ""), JSON.stringify(files)).toBe(true);
		expect(loaded.AGENT_NAME, JSON.stringify(files)).not.toBe("OrangeRiver");
		expect(notices, JSON.stringify(files)).toHaveLength(1);
		expect(notices[0]).toContain(loaded.AGENT_NAME!);
	}
	expect(paneSeatName({ TERN_PANE: "929" }, join(home({}), "missing")).kind).toBe("none");
});

// BRAUTHOR1 (ompkit-poiha): br names the author of a comment from --author, --actor, BD_ACTOR, BEADS_ACTOR and then the OS user, and
// never from AGENT_NAME, so a seat's unflagged `br comments add` read as the OS user. The seat names itself for br at plugin load.
test("PUSHIDENTITY1: a hyphenated fleet seat (Name-wN) restores from its pane file and exports as br author", async () => {
	const h = home({ "aaa/tern-929": '{"name":"RoseSquirrel-w1"}' });
	expect((await load({ TERN_PANE: "929" }, h)).AGENT_NAME).toBe("RoseSquirrel-w1");
	const kept = await load({ AGENT_NAME: "RoseSquirrel-w1" }, h);
	expect([kept.BD_ACTOR, kept.BEADS_ACTOR]).toEqual(["RoseSquirrel-w1", "RoseSquirrel-w1"]);
});

test("PUSHIDENTITY1 planted: separator-only and edge separators stay malformed at every gate", async () => {
	for (const bad of ["-", "---", "-lead", "lead-", "a--b", ""]) expect(validName(bad), bad).toBe(false);
	for (const good of ["a", "OrangeRiver", "RoseSquirrel-w1", "a-b-c-9"]) expect(validName(good), good).toBe(true);
	for (const bad of ["-lead", "lead-", "---"]) {
		const h = home({ "aaa/tern-929": JSON.stringify({ name: bad }) });
		expect(paneSeatName({ TERN_PANE: "929" }, h).kind, bad).toBe("none");
	}
	const loaded = await load({ AGENT_NAME: "-lead" }, home({}));
	expect(validName(loaded.AGENT_NAME ?? "")).toBe(true);
	expect(loaded.AGENT_NAME).not.toBe("-lead");
	expect([loaded.BD_ACTOR, loaded.BEADS_ACTOR]).toEqual([loaded.AGENT_NAME, loaded.AGENT_NAME]);
	const invalid: Record<string, string | undefined> = { AGENT_NAME: "-lead" };
	exportBrAuthor(invalid);
	expect([invalid.BD_ACTOR, invalid.BEADS_ACTOR]).toEqual([undefined, undefined]);
});

test("PUSHIDENTITY1 planted: a hyphen does not admit spaces or path traversal in seat names", async () => {
	const h = home({ "aaa/tern-929": '{"name":"RoseSquirrel w1"}' });
	expect(paneSeatName({ TERN_PANE: "929" }, h).kind).toBe("none");
	const loaded = await load({ AGENT_NAME: "Rose Squirrel-w1" }, h);
	expect(validName(loaded.AGENT_NAME ?? "")).toBe(true);
	expect(loaded.AGENT_NAME).not.toBe("Rose Squirrel-w1");
	expect([loaded.BD_ACTOR, loaded.BEADS_ACTOR]).toEqual([loaded.AGENT_NAME, loaded.AGENT_NAME]);
});

test("BRAUTHOR1: a seat with a name exports it as BD_ACTOR and BEADS_ACTOR, whether AGENT_NAME was set or recovered from its pane", async () => {
	const h = home({ "aaa/tern-929": '{"name":"OrangeRiver"}' });
	const kept = await load({ AGENT_NAME: "FuchsiaGoose" }, h);
	expect([kept.BD_ACTOR, kept.BEADS_ACTOR]).toEqual(["FuchsiaGoose", "FuchsiaGoose"]);
	const recovered = await load({ TERN_PANE: "929" }, h);
	expect([recovered.AGENT_NAME, recovered.BD_ACTOR, recovered.BEADS_ACTOR]).toEqual(["OrangeRiver", "OrangeRiver", "OrangeRiver"]);
});

test("BRAUTHOR1 planted: a BD_ACTOR or BEADS_ACTOR the seat set is kept, a blank one is replaced, and no valid name sets nothing", async () => {
	const h = home({});
	const set = await load({ AGENT_NAME: "FuchsiaGoose", BD_ACTOR: "SomeoneElse", BEADS_ACTOR: "   " }, h);
	expect([set.BD_ACTOR, set.BEADS_ACTOR]).toEqual(["SomeoneElse", "FuchsiaGoose"]);
	for (const env of [{}, { AGENT_NAME: "" }, { AGENT_NAME: "Orange River" }, { AGENT_NAME: "../evil" }] as Array<Record<string, string | undefined>>) {
		const direct: Record<string, string | undefined> = { ...env };
		exportBrAuthor(direct);
		expect([direct.BD_ACTOR, direct.BEADS_ACTOR], JSON.stringify(env)).toEqual([undefined, undefined]);
		const loaded = await load({ ...env }, freshHome());
		expect(validName(loaded.AGENT_NAME ?? ""), JSON.stringify(env)).toBe(true);
		expect([loaded.BD_ACTOR, loaded.BEADS_ACTOR], JSON.stringify(env)).toEqual([loaded.AGENT_NAME, loaded.AGENT_NAME]);
	}
	const human = await load({ BD_ACTOR: "josh" }, freshHome());
	expect(human.BD_ACTOR).toBe("josh");
});

const commitHook = resolve(import.meta.dir, "../scripts/check-staged-board-reservations.sh");
test("SEATNAME2: a fresh HOME and stock terminal gets a name; checkout reserve and commit work without AGENT_NAME_REQUIRED", async () => {
	const h = freshHome();
	const repo = join(h, "repo");
	mkdirSync(repo, { recursive: true });
	const baseEnv: Record<string, string> = {
		PATH: process.env.PATH ?? "", HOME: h, XDG_CONFIG_HOME: join(h, ".config"),
		GIT_CEILING_DIRECTORIES: h, GIT_CONFIG_GLOBAL: "/dev/null",
	};
	const git = (...args: string[]) => runFixtureAsync(["git", ...args], { cwd: repo, env: baseEnv, floor_s: 30 });
	expect((await git("init", "-q")).rc).toBe(0);
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, "src", "x.ts"), "export const x = 1;\n");
	expect((await git("add", "src/x.ts")).rc).toBe(0);
	mkdirSync(join(h, ".config", "board", "local"), { recursive: true });
	writeFileSync(join(h, ".config", "board", "local", "local.json"), JSON.stringify({ token: `fixture-${process.pid}` }));
	const board = fakeBoard();
	try {
		const sessionId = "01a2bddd-430f-7160-bb85-ac1cfcba525b";
		mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
		writeFileSync(join(repo, ".git", "hooks", "pre-commit"), `#!/bin/sh\nexec sh ${JSON.stringify(commitHook)}\n`, { mode: 0o755 });
		const env: Record<string, string | undefined> = {
			...baseEnv, PI_SESSION_ID: sessionId, PI_SESSION_FILE: sessionFile(h, { id: sessionId }),
			BOARD_URL: board.url, FLEET_BOARD_RES_STATE: join(h, ".local", "share", "omp-kit", "board-res"),
			OMP_KIT_BIN: `bun ${CLI}`,
		};
		const cli = (args: string[]) => runFixtureAsync(["bun", CLI, ...args], { cwd: repo, env, floor_s: 30 });
		const before = await cli(["reserve", "src/x.ts", "--reason", "ompkit-8eljnn", "--project", repo, "--json"]);
		expect(before.rc).toBe(1);
		expect(text(before.stdout)).toContain("AGENT_NAME_REQUIRED");
		const commitBefore = await runFixtureAsync(
			["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.net", "-c", "commit.gpgsign=false", "commit", "-m", "unidentified commit [test]"],
			{ cwd: repo, env, floor_s: 30 },
		);
		expect(commitBefore.rc).not.toBe(0);
		expect(text(commitBefore.stderr)).toContain("staged-board-reservations: REFUSED");
		expect(text(commitBefore.stderr)).toContain("AGENT_NAME_REQUIRED");
		const notices: string[] = [];
		await kitSeatIdentity({}, { env, home: h, notify: (line) => { notices.push(line); } });
		expect(validName(env.AGENT_NAME ?? "")).toBe(true);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain(env.AGENT_NAME!);
		const reserved = await cli(["reserve", "src/x.ts", "--reason", "ompkit-8eljnn", "--project", repo, "--json"]);
		expect(reserved.rc, text(reserved.stdout) + text(reserved.stderr)).toBe(0);
		expect(text(reserved.stdout)).toContain('"granted"');
		const check = await cli(["reservations", "--check-staged", "--project", repo, "--json"]);
		expect(check.rc, text(check.stdout) + text(check.stderr)).toBe(0);
		const commit = await runFixtureAsync(
			["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.net", "-c", "commit.gpgsign=false", "commit", "-m", "seat named without env [test]"],
			{ cwd: repo, env, floor_s: 30 },
		);
		expect(commit.rc, text(commit.stderr)).toBe(0);
	} finally {
		board.stop();
	}
}, fixtureDeadlineS(90) * 1_000);

test("SEATNAME3: a git hook sees the same seat name from bash and from an eval commit", async () => {
	const h = freshHome();
	const repo = join(h, "repo");
	mkdirSync(repo, { recursive: true });
	const baseEnv: Record<string, string> = {
		PATH: process.env.PATH ?? "", HOME: h, XDG_CONFIG_HOME: join(h, ".config"),
		GIT_CEILING_DIRECTORIES: h, GIT_CONFIG_GLOBAL: "/dev/null",
	};
	const git = (...args: string[]) => runFixtureAsync(["git", ...args], { cwd: repo, env: baseEnv, floor_s: 30 });
	expect((await git("init", "-q")).rc).toBe(0);
	mkdirSync(join(h, ".config", "board", "local"), { recursive: true });
	writeFileSync(join(h, ".config", "board", "local", "local.json"), JSON.stringify({ token: `fixture-${process.pid}` }));
	const board = fakeBoard();
	try {
		const sessionId = "01a2be00-0000-7000-8000-000000000050";
		const file = sessionFile(h, { id: sessionId });
		const sessionEnv: Record<string, string | undefined> = { ...baseEnv, PI_SESSION_ID: sessionId, PI_SESSION_FILE: file };
		await load(sessionEnv, h);
		const seatName = sessionEnv.AGENT_NAME;
		expect(validName(seatName ?? "")).toBe(true);
		const boardEnv = {
			BOARD_URL: board.url, FLEET_BOARD_RES_STATE: join(h, ".local", "share", "omp-kit", "board-res"),
			OMP_KIT_BIN: `bun ${CLI}`, OMP_KIT_GATE_EVENTS_SKIP: "1",
		};
		const hookLog = join(h, "hook-agent.log");
		const chain = join(h, "chain");
		const members = join(chain, "hooks.d", "pre-commit");
		mkdirSync(members, { recursive: true });
		const boardHook = resolve(import.meta.dir, "../scripts/check-staged-board-reservations.sh");
		const gateReplay = resolve(import.meta.dir, "../scripts/gate_event_replay.py");
		const printHook = join(members, "00-print-agent");
		writeFileSync(printHook, `#!/bin/sh\nprintf 'hook-agent=%s\\n' "\${AGENT_NAME:-}" >> ${JSON.stringify(hookLog)}\nexit 0\n`, { mode: 0o755 });
		chmodSync(printHook, 0o755);
		const reservationsHook = join(members, "50-omp-kit-board-reservations");
		writeFileSync(reservationsHook, `#!/bin/sh\nexec sh ${JSON.stringify(boardHook)}\n`, { mode: 0o755 });
		chmodSync(reservationsHook, 0o755);
		const preCommit = join(repo, ".git", "hooks", "pre-commit");
		mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
		writeFileSync(preCommit, `#!/bin/sh\nexec python3 -B ${JSON.stringify(gateReplay)} --chain ${JSON.stringify(chain)} pre-commit "$@"\n`, { mode: 0o755 });
		chmodSync(preCommit, 0o755);
		const bashEnv: Record<string, string | undefined> = { ...baseEnv, ...boardEnv, AGENT_NAME: seatName };
		const evalEnv: Record<string, string | undefined> = { ...baseEnv, ...boardEnv, PI_SESSION_FILE: file };
		expect("AGENT_NAME" in evalEnv).toBe(false);
		expect("PI_SESSION_ID" in evalEnv).toBe(false);
		mkdirSync(join(repo, "src"), { recursive: true });
		writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
		writeFileSync(join(repo, "src", "b.ts"), "export const b = 2;\n");
		expect((await git("add", "src/a.ts", "src/b.ts")).rc).toBe(0);
		const reserve = await runFixtureAsync(
			["bun", CLI, "reserve", "src/**", "--reason", "ompkit-8eljnn", "--project", repo, "--json"],
			{ cwd: repo, env: bashEnv, floor_s: 30 },
		);
		expect(reserve.rc, text(reserve.stdout) + text(reserve.stderr)).toBe(0);
		const commitArgs = (message: string) => [
			"git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.net", "-c", "commit.gpgsign=false",
			"commit", "-m", message,
		];
		expect((await git("reset", "src/b.ts")).rc).toBe(0);
		const fromBash = await runFixtureAsync(commitArgs("bash hook path [test]"), { cwd: repo, env: bashEnv, floor_s: 30 });
		expect(fromBash.rc, text(fromBash.stderr)).toBe(0);
		expect((await git("add", "src/b.ts")).rc).toBe(0);
		const fromEval = await runFixtureAsync(commitArgs("eval hook path [test]"), { cwd: repo, env: evalEnv, floor_s: 30 });
		expect(fromEval.rc, text(fromEval.stdout) + text(fromEval.stderr)).toBe(0);
		const hookNames = readFileSync(hookLog, "utf8").trim().split("\n");
		expect(hookNames).toEqual([`hook-agent=${seatName}`, `hook-agent=${seatName}`]);
		const directGate = await runFixtureAsync(
			["bun", CLI, "reservations", "--check-staged", "--project", repo, "--json"],
			{ cwd: repo, env: evalEnv, floor_s: 30 },
		);
		expect(directGate.rc, text(directGate.stdout) + text(directGate.stderr)).toBe(0);
		expect(text(directGate.stdout)).not.toContain("AGENT_NAME_REQUIRED");
	} finally {
		board.stop();
	}
}, fixtureDeadlineS(90) * 1_000);

test("SEATNAME2: kill and resume of the same session keeps its stored name", async () => {
	const h = freshHome();
	const sessionId = "01a2be00-0000-7000-8000-000000000001";
	const file = sessionFile(h, { id: sessionId });
	const first: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: sessionId, PI_SESSION_FILE: file };
	const firstNotices: string[] = [];
	await load(first, h, firstNotices);
	expect(validName(first.AGENT_NAME ?? "")).toBe(true);
	expect(firstNotices).toHaveLength(1);
	expect(existsSync(storePath(h, sessionId))).toBe(true);
	const resumed: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: sessionId, PI_SESSION_FILE: file };
	const resumedNotices: string[] = [];
	await load(resumed, h, resumedNotices);
	expect(resumed.AGENT_NAME).toBe(first.AGENT_NAME);
	expect(resumedNotices).toEqual([]);
});

test("SEATNAME2: two sessions started at once get two different names", async () => {
	const h = freshHome();
	const idA = "01a2be00-0000-7000-8000-00000000000a";
	const idB = "01a2be00-0000-7000-8000-00000000000b";
	const envA: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: idA, PI_SESSION_FILE: sessionFile(h, { id: idA }) };
	const envB: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: idB, PI_SESSION_FILE: sessionFile(h, { id: idB }) };
	const noticesA: string[] = [];
	const noticesB: string[] = [];
	await Promise.all([load(envA, h, noticesA), load(envB, h, noticesB)]);
	expect(validName(envA.AGENT_NAME ?? "")).toBe(true);
	expect(validName(envB.AGENT_NAME ?? "")).toBe(true);
	expect(envA.AGENT_NAME).not.toBe(envB.AGENT_NAME);
	expect([noticesA.length, noticesB.length]).toEqual([1, 1]);
	expect(readFileSync(storePath(h, idA), "utf8")).toContain(envA.AGENT_NAME!);
	expect(readFileSync(storePath(h, idB), "utf8")).toContain(envB.AGENT_NAME!);
});

test("SEATNAME2: a continued session carries its parent's name, while a plain fork gets its own", async () => {
	const h = freshHome();
	const parentId = "01a2be00-0000-7000-8000-000000000010";
	const parentFile = sessionFile(h, { id: parentId });
	const parentEnv: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: parentId, PI_SESSION_FILE: parentFile };
	await load(parentEnv, h);
	const parentName = parentEnv.AGENT_NAME;
	expect(validName(parentName ?? "")).toBe(true);
	const childId = "01a2be00-0000-7000-8000-000000000011";
	const childEnv: Record<string, string | undefined> = {
		HOME: h, PI_SESSION_ID: childId, PI_SESSION_FILE: sessionFile(h, { id: childId, continuationOf: parentId }),
	};
	const childNotices: string[] = [];
	await load(childEnv, h, childNotices);
	expect(childEnv.AGENT_NAME).toBe(parentName);
	expect(childNotices).toEqual([]);
	const forkId = "01a2be00-0000-7000-8000-000000000012";
	const forkEnv: Record<string, string | undefined> = {
		HOME: h, PI_SESSION_ID: forkId,
		PI_SESSION_FILE: sessionFile(h, { id: forkId, parentSession: parentFile, forkTrigger: "task" }),
	};
	await load(forkEnv, h);
	expect(validName(forkEnv.AGENT_NAME ?? "")).toBe(true);
	expect(forkEnv.AGENT_NAME).not.toBe(parentName);
});

test("SEATNAME2: a corrupt or unreadable store falls back to a new name, says so once, and never refuses", async () => {
	const h = freshHome();
	const corruptId = "01a2be00-0000-7000-8000-000000000020";
	const corruptFile = sessionFile(h, { id: corruptId });
	const corruptPath = storePath(h, corruptId);
	mkdirSync(join(corruptPath, ".."), { recursive: true });
	writeFileSync(corruptPath, "{not json");
	const env: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: corruptId, PI_SESSION_FILE: corruptFile };
	const notices: string[] = [];
	await load(env, h, notices);
	expect(validName(env.AGENT_NAME ?? "")).toBe(true);
	expect(notices).toHaveLength(1);
	expect(notices[0]).toMatch(/corrupt/i);
	expect(notices[0]).toContain(env.AGENT_NAME!);
	expect(JSON.parse(readFileSync(corruptPath, "utf8")).name).toBe(env.AGENT_NAME!);
	const again: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: corruptId, PI_SESSION_FILE: corruptFile };
	const againNotices: string[] = [];
	await load(again, h, againNotices);
	expect(again.AGENT_NAME).toBe(env.AGENT_NAME);
	expect(againNotices).toEqual([]);

	const unreadableId = "01a2be00-0000-7000-8000-000000000021";
	const unreadableFile = sessionFile(h, { id: unreadableId });
	const unreadablePath = storePath(h, unreadableId);
	mkdirSync(join(unreadablePath, ".."), { recursive: true });
	writeFileSync(unreadablePath, JSON.stringify({ schema: 1, session_id: unreadableId, name: "AmberHeron" }));
	chmodSync(unreadablePath, 0o000);
	try {
		const unreadableEnv: Record<string, string | undefined> = { HOME: h, PI_SESSION_ID: unreadableId, PI_SESSION_FILE: unreadableFile };
		const unreadableNotices: string[] = [];
		await load(unreadableEnv, h, unreadableNotices);
		expect(validName(unreadableEnv.AGENT_NAME ?? "")).toBe(true);
		expect(unreadableEnv.AGENT_NAME).not.toBe("AmberHeron");
		expect(unreadableNotices).toHaveLength(1);
		expect(unreadableNotices[0]).toMatch(/unreadable/i);
		expect(unreadableNotices[0]).toContain(unreadableEnv.AGENT_NAME!);
	} finally {
		chmodSync(unreadablePath, 0o600);
	}
});

test("SEATNAME2: legacy per-pane files are imported once and never overwrite an already stored name", async () => {
	const h = freshHome();
	const legacyConfig = join(h, ".config", "agent-mail", "identity", "restore-20261228");
	const legacyState = join(h, ".local", "state", "omp-seat");
	mkdirSync(legacyConfig, { recursive: true });
	mkdirSync(legacyState, { recursive: true });
	writeFileSync(join(legacyConfig, "tern-929"), '{"name":"AmberHeron"}');
	writeFileSync(join(legacyState, "pane-929"), "AmberHeron\n");
	const sessionId = "01a2be00-0000-7000-8000-000000000030";
	const file = sessionFile(h, { id: sessionId });
	const env: Record<string, string | undefined> = { HOME: h, TERN_PANE: "929", PI_SESSION_ID: sessionId, PI_SESSION_FILE: file };
	const notices: string[] = [];
	await load(env, h, notices);
	expect(env.AGENT_NAME).toBe("AmberHeron");
	expect(notices).toEqual([]);
	expect(JSON.parse(readFileSync(storePath(h, sessionId), "utf8")).name).toBe("AmberHeron");
	// Changing the legacy pane files later never overwrites the session's stored name.
	writeFileSync(join(legacyConfig, "tern-929"), '{"name":"JadeDuck"}');
	writeFileSync(join(legacyState, "pane-929"), "JadeDuck\n");
	const again: Record<string, string | undefined> = { HOME: h, TERN_PANE: "929", PI_SESSION_ID: sessionId, PI_SESSION_FILE: file };
	await load(again, h);
	expect(again.AGENT_NAME).toBe("AmberHeron");

	// The ~/.local/state/omp-seat store alone also imports.
	const h2 = freshHome();
	mkdirSync(join(h2, ".local", "state", "omp-seat"), { recursive: true });
	writeFileSync(join(h2, ".local", "state", "omp-seat", "pane-930"), "RusticPine");
	const id2 = "01a2be00-0000-7000-8000-000000000031";
	const env2: Record<string, string | undefined> = {
		HOME: h2, TERN_PANE: "930", PI_SESSION_ID: id2, PI_SESSION_FILE: sessionFile(h2, { id: id2 }),
	};
	await load(env2, h2);
	expect(env2.AGENT_NAME).toBe("RusticPine");
});

test("SEATNAME2: session_start resolves the session name and the new-name notice is shown once", async () => {
	const h = freshHome();
	const sessionId = "01a2be00-0000-7000-8000-000000000040";
	const file = sessionFile(h, { id: sessionId });
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const pi = { on(name: string, handler: (event: unknown, ctx: unknown) => unknown) { const rows = handlers.get(name) ?? []; rows.push(handler); handlers.set(name, rows); } };
	const fire = async (ctx: unknown) => {
		for (const handler of handlers.get("session_start") ?? []) await handler({ type: "session_start" }, ctx);
	};
	const env: Record<string, string | undefined> = { HOME: h };
	await kitSeatIdentity(pi, { env, home: h });
	const uiNotices: string[] = [];
	const ctx = {
		sessionManager: { getSessionId: () => sessionId, getSessionFile: () => file },
		ui: { notify: (line: string) => { uiNotices.push(line); } },
	};
	await fire(ctx);
	expect(validName(env.AGENT_NAME ?? "")).toBe(true);
	expect(uiNotices).toHaveLength(1);
	expect(uiNotices[0]).toContain(env.AGENT_NAME!);
	await fire(ctx);
	expect(uiNotices).toHaveLength(1);
	// Resuming the same session from another process keeps its stored name and shows no new notice.
	const resumedEnv: Record<string, string | undefined> = { HOME: h };
	const resumedNotices: string[] = [];
	await kitSeatIdentity(pi, { env: resumedEnv, home: h, notify: (line) => { resumedNotices.push(line); } });
	uiNotices.length = 0;
	await fire({ sessionManager: { getSessionId: () => sessionId, getSessionFile: () => file }, ui: { notify: (line: string) => { uiNotices.push(line); } } });
	expect(resumedEnv.AGENT_NAME).toBe(env.AGENT_NAME);
	expect([...resumedNotices, ...uiNotices]).toEqual([]);
});
