// SAVEGUARDBOARD1 (ompkit-i28cb): the save guard learns other holders from an injected Board hold
// reader and never asks the retired Agent Mail binary.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SaveGuardApi, SaveGuardContext, SaveGuardDeps, SaveGuardHold } from "./kit-save-guard";
import { run } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { fixtureGit } from "../tests/cli/lib/fixture-git.ts";

// Runtime-selected on purpose: scripts/plant-parent.sh points SAVE_GUARD_MODULE at the parent commit's module.
const saveGuard = await import(process.env.SAVE_GUARD_MODULE ?? "./kit-save-guard.ts");
const kitSaveGuard: (pi: SaveGuardApi, deps?: SaveGuardDeps) => Promise<void> = saveGuard.default;
const foreignHolds: (holds: readonly SaveGuardHold[], actor?: string, now?: number) => Map<string, string> = saveGuard.foreignHolds;

const base = ownedTmp("kit-save-guard-board").path;
afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

const text = new TextDecoder();
const git = (cwd: string, ...args: string[]) => fixtureGit(cwd, args).stdout;

let repoSeq = 0;
/** Throwaway fleet repo with a local bare upstream. */
function repo(): string {
	const root = join(base, `repo-${++repoSeq}`);
	const bare = join(base, `bare-${repoSeq}`);
	mkdirSync(join(root, ".omp"), { recursive: true });
	mkdirSync(bare);
	git(root, "init");
	writeFileSync(join(root, ".omp", "fleet.json"), '{"enabled":true}\n');
	git(root, "add", ".omp/fleet.json");
	git(root, "commit", "-m", "init [test]");
	git(bare, "init", "--bare");
	git(root, "remote", "add", "origin", bare);
	git(root, "push", "-u", "origin", "main");
	return root;
}

test("FIXTURELEAK1: inherited Git overrides cannot redirect the Board fixture", () => {
	const root = repo();
	const peer = repo();
	const peerGit = join(peer, ".git");
	const peerIndex = join(peerGit, "index");
	const before = readFileSync(peerIndex);
	const head = git(root, "rev-parse", "HEAD");
	const peerHead = git(peer, "rev-parse", "HEAD");
	writeFileSync(join(root, "owned.txt"), "only the fixture gets this file\n");
	const inherited = {
		...process.env,
		GIT_DIR: peerGit, GIT_COMMON_DIR: peerGit, GIT_WORK_TREE: peer, GIT_INDEX_FILE: peerIndex,
		GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "commit.cleanup", GIT_CONFIG_VALUE_0: "fixture-invalid",
	};
	fixtureGit(root, ["add", "owned.txt"], inherited);
	fixtureGit(root, ["commit", "-m", "fixture only"], inherited);
	expect(git(root, "rev-parse", "HEAD^")).toBe(head);
	expect(git(root, "show", "HEAD:owned.txt")).toBe("only the fixture gets this file\n");
	expect(git(root, "log", "-1", "--format=%an").trim()).toBe("t");
	expect(git(peer, "rev-parse", "HEAD")).toBe(peerHead);
	expect(readFileSync(peerIndex)).toEqual(before);
});

type Handler = (event: unknown, ctx: SaveGuardContext) => unknown;

interface Session {
	root: string;
	/** Every command name the guard handed to exec. */
	commands: string[];
	notices: string[];
	emit(eventName: string, event: unknown): Promise<unknown[]>;
}

/** A started session with one claimed open bead (actor FixtureOwner), over a guard built with `deps`. */
async function session(deps: SaveGuardDeps): Promise<Session> {
	const root = repo();
	const handlers = new Map<string, Handler[]>();
	const commands: string[] = [];
	const notices: string[] = [];
	const ctx: SaveGuardContext = {
		cwd: root,
		sessionManager: { getSessionId: () => "session-1" },
		ui: { notify: (message: string) => void notices.push(message) },
	};
	const pi = {
		on: (event: string, handler: unknown) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler as Handler]);
		},
		exec: async (command: string, args: string[], options?: { cwd?: string }) => {
			commands.push(command);
			// What the retired Agent Mail stub answers; a guard that still asks it learns no holder.
			if (command === "am") return { code: 69, stdout: "" };
			if (command === "br") return { code: 0, stdout: JSON.stringify([{ id: "fixture-open", status: "in_progress", assignee: "FixtureOwner" }]) };
			if (command === "omp-kit") {
				return args[0] === "scratch"
					? { code: 0, stdout: JSON.stringify({ data: { overall: "OK", unreleased: 0, dirs: [] } }) }
					: { code: 1, stdout: "" };
			}
			if (command !== "git") return { code: 127, stdout: "" };
			const result = await run([command, ...args], { cwd: options?.cwd, deadline_s: 30 });
			return { code: result.rc ?? 127, stdout: text.decode(result.stdout) };
		},
	} as unknown as SaveGuardApi;
	const emit = async (eventName: string, event: unknown): Promise<unknown[]> => {
		const results: unknown[] = [];
		for (const handler of handlers.get(eventName) ?? []) results.push(await handler(event, ctx));
		return results;
	};
	await kitSaveGuard(pi, { ledgerRoot: join(base, "ledger-state"), ...deps });
	await emit("session_start", { type: "session_start" });
	await emit("tool_call", { toolCallId: "claim", toolName: "bash", input: {
		command: `br --db '${join(root, ".beads", "beads.db")}' --actor FixtureOwner update fixture-open --claim`,
	} });
	await emit("tool_execution_end", { type: "tool_execution_end", toolCallId: "claim", toolName: "bash", result: { details: { exitCode: 0 } }, isError: false });
	return { root, commands, notices, emit };
}

async function ownWrite(fake: Session, name: string): Promise<void> {
	const file = join(fake.root, name);
	await fake.emit("tool_call", { type: "tool_call", toolCallId: name, toolName: "write", input: { path: file } });
	writeFileSync(file, "this session's bytes\n");
	await fake.emit("tool_execution_end", { type: "tool_execution_end", toolCallId: name, toolName: "write", result: { details: { resolvedPath: file } }, isError: false });
}

async function stopReason(fake: Session): Promise<string | undefined> {
	const [result] = await fake.emit("session_stop", { type: "session_stop", session_id: "session-1", turn_id: "turn-1", stop_hook_active: false });
	return typeof result === "object" && result !== null && "reason" in result && typeof result.reason === "string" ? result.reason : undefined;
}

test("a Board hold by another holder on a dirty owned file is named in the notice, and am is never asked", async () => {
	const fake = await session({ readHolds: async () => new Map([["owned.txt", "PeerSeat"]]) });
	await ownWrite(fake, "owned.txt");
	expect(await stopReason(fake)).toBeUndefined();
	expect(fake.notices.join("\n")).toContain('"owned.txt": held by PeerSeat');
	expect(fake.commands).toContain("git");
	expect(fake.commands).not.toContain("am");
});

test("a hold reader that throws names no holder, and the guard still demands the save", async () => {
	const fake = await session({ readHolds: async () => { throw new Error("BOARD_UNAVAILABLE"); } });
	await ownWrite(fake, "owned.txt");
	const reason = await stopReason(fake);
	expect(reason).toContain('"owned.txt"');
	expect(reason).toContain("commit --only");
	expect(`${reason}\n${fake.notices.join("\n")}`).not.toContain("held by");
	expect(fake.commands).not.toContain("am");
});

test("only another holder's exclusive, unexpired, repo-relative hold counts as foreign", () => {
	const now = 1_765_000_000_000;
	const hold = (path: string, holder: string, exclusive = true, until = now + 1): SaveGuardHold => ({ path, holder, exclusive, until });
	expect(foreignHolds([
		hold("src/**", "PeerSeat"),
		hold("shared.txt", "PeerSeat", false),
		hold("lapsed.txt", "PeerSeat", true, now),
		hold("mine.txt", "FixtureOwner"),
		hold("/abs.txt", "PeerSeat"),
		hold("../outside.txt", "PeerSeat"),
	], "FixtureOwner", now)).toEqual(new Map([["src/**", "PeerSeat"]]));
});
