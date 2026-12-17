import { afterAll, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import kitSaveGuard, { foreignHolds, type SaveGuardApi, type SaveGuardContext, type SaveGuardDeps } from "./kit-save-guard";
import { check as checkFleetGit } from "../src/fleet-guard/git";
import { isMutatingCall } from "./kit-flywheel-guard";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { defaultLiveness, defaultRunner, ownedScratch, owesRelease, releaseScratch, type InspectDeps } from "../src/scratch.ts";
import { fixtureGit } from "../tests/cli/lib/fixture-git.ts";
import { lastWriters, ledgerFileFor } from "../src/kit-write-ledger.ts";

/** No test here reads the Board: the guard gets an injected hold reader, empty unless a test supplies its own. */
const NO_HOLDS: SaveGuardDeps = { readHolds: async () => new Map<string, string>() };

let freshSeq = 0;
/** A unique empty child dir under an owned parent; the parent's cleanup removes it. */
function freshDir(parent: string, prefix: string): string {
	const dir = join(parent, `${prefix}${process.pid}-${++freshSeq}`);
	mkdirSync(dir);
	return dir;
}

// git rev-parse --show-toplevel resolves a symlinked TMPDIR (/var -> /private/var on macOS); the
// fixture's row.path must be the same real path or a checkout's own row never matches its root.
const base = realpathSync(ownedTmp("kit-save-guard").path);
const fixtureLedgerRoot = join(base, "ledger-state");
const guard = (pi: SaveGuardApi, deps: SaveGuardDeps = NO_HOLDS) =>
	kitSaveGuard(pi, { ledgerRoot: fixtureLedgerRoot, ...deps });

afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

const sh = (cwd: string, ...args: string[]) => fixtureGit(cwd, args);

/** Throwaway fleet repo; opt-in is real policy, and remote is a local bare upstream. */
function repo(opts: { remote?: boolean; fleet?: boolean } = {}): string {
	const root = freshDir(base, "repo-");
	sh(root, "init");
	if (opts.fleet !== false) {
		mkdirSync(join(root, ".omp"));
		writeFileSync(join(root, ".omp", "fleet.json"), '{"enabled":true}\n');
		sh(root, "add", ".omp/fleet.json");
	}
	sh(root, "commit", "--allow-empty", "-m", "init [test]");
	if (opts.remote) {
		const bare = freshDir(base, "bare-");
		sh(bare, "init", "--bare");
		sh(root, "remote", "add", "origin", bare);
		sh(root, "push", "-u", "origin", "main");
	}
	return root;
}

test("FIXTURELEAK1: missing fixture Git metadata never commits in its parent", () => {
	const parent = repo();
	const child = freshDir(parent, "child-");
	const parentHead = sh(parent, "rev-parse", "HEAD").stdout;
	expect(() => sh(child, "commit", "--allow-empty", "-m", "child only")).toThrow("not a git repository");
	expect(sh(parent, "rev-parse", "HEAD").stdout).toBe(parentHead);

	sh(child, "init");
	sh(child, "commit", "--allow-empty", "-m", "child only");
	expect(sh(child, "log", "-1", "--format=%s").stdout.trim()).toBe("child only");
	expect(sh(parent, "rev-parse", "HEAD").stdout).toBe(parentHead);
});

type Handler = (event: unknown, ctx: SaveGuardContext) => unknown;

interface FakeContext extends SaveGuardContext {
	sessionManager: { getSessionId(): string };
}

interface FakeSaveGuard {
	pi: SaveGuardApi;
	handlers: Map<string, Handler[]>;
	notices: { message: string; type?: string }[];
	ctx: FakeContext;
	emit(eventName: string, event: unknown): Promise<unknown[]>;
}


const mineAnswer = (unreleased: number, labels: string[]) => JSON.stringify({ data: { overall: unreleased > 0 ? "FINDINGS" : "OK",
	unreleased, dirs: labels.map((label) => ({ dir: `/x/${label}.1`, label, state: "unreleased", bin: "unbinned", bytes: 10, budget: null, overBudget: false })) } });

function fakePi(cwd: string): FakeSaveGuard {
	const handlers = new Map<string, Handler[]>();
	const notices: { message: string; type?: string }[] = [];
	const ctx: FakeContext = {
		cwd,
		sessionManager: { getSessionId: () => "session-1" },
		ui: { notify: (message: string, type?: string) => void notices.push({ message, type }) },
	};
	const pi = {
		on: (event: string, handler: unknown) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler as Handler]);
		},
		exec: async (command: string, args: string[], options?: { cwd?: string; timeout?: number }) => {
			// Git remains real; this bus is not evidence of an installed/native stop consumer.
			// The real census answers for the runner's seat (AGENT_NAME plus the omp session lease in its
			// ancestry), so an inherited seat's undisposed dirs would block every stop. Clean unless
			// a test supplies its own answer (scratchFake).
			if (command === "omp-kit" && args[0] === "scratch") return { code: 0, stdout: mineAnswer(0, []) };
			const child = Bun.spawnSync([command, ...args],
				{ cwd: options?.cwd, stdout: "pipe", stderr: "pipe" });
			return { stdout: child.stdout.toString(), code: child.exitCode ?? 127 };
		},
	} as unknown as SaveGuardApi;
	const emit = async (eventName: string, event: unknown): Promise<unknown[]> => {
		const results: unknown[] = [];
		for (const handler of handlers.get(eventName) ?? []) results.push(await handler(event, ctx));
		return results;
	};
	return { pi, handlers, notices, ctx, emit };
}


function writeEvent(toolName: string, details: unknown, isError = false, toolCallId = `${toolName}-1`): unknown {
	return {
		type: "tool_execution_end",
		toolCallId,
		toolName,
		result: { details },
		isError,
	};
}

async function emitPathToolCall(
	fake: FakeSaveGuard,
	toolName: string,
	file: string,
	toolCallId: string,
): Promise<void> {
	await fake.emit("tool_call", {
		type: "tool_call",
		toolCallId,
		toolName,
		input: { path: file },
	});
}

async function stop(fake: FakeSaveGuard, stopHookActive = false): Promise<unknown> {
	const results = await fake.emit("session_stop", {
		type: "session_stop",
		session_id: "session-1",
		turn_id: "turn-1",
		stop_hook_active: stopHookActive,
	});
	return results[0];
}

async function shutdown(fake: FakeSaveGuard): Promise<void> {
	await fake.emit("session_shutdown", { type: "session_shutdown" });
}

function reasonOf(result: unknown): string {
	if (typeof result !== "object" || result === null || !("reason" in result) || typeof result.reason !== "string") {
		return "";
	}
	return result.reason;
}
async function startSession(fake: FakeSaveGuard): Promise<void> {
	await fake.emit("session_start", { type: "session_start" });
	await claimFixture(fake);
}

function numberedLines(label: string, count: number): string {
	return Array.from({ length: count }, (_, index) => `${label} ${index + 1}\n`).join("");
}

function cfsiosFixture(): { root: string; file: string; base: string; held: string } {
	const root = repo({ remote: true });
	const file = join(root, "AGENTS.md");
	const base = numberedLines("base", 27);
	const held = numberedLines("held", 188);
	writeFileSync(file, base);
	sh(root, "add", "AGENTS.md");
	sh(root, "commit", "-m", "base AGENTS [test]");
	sh(root, "push");
	writeFileSync(file, held);
	expect(sh(root, "diff", "--numstat", "--", "AGENTS.md").stdout.trim()).toBe("188\t27\tAGENTS.md");
	return { root, file, base, held };
}

test("save guard observes start and stop without refreshing the shared Git index", async () => {
	const root = repo({ remote: true });
	const tracked = join(root, ".omp", "fleet.json");
	const index = join(root, ".git", "index");
	const fake = fakePi(root);
	await guard(fake.pi);
	// Unchanged bytes with different stat data force an ordinary status to refresh the index.
	utimesSync(tracked, 1_000, 1_000);
	const beforeStart = readFileSync(index);
	await fake.emit("session_start", { type: "session_start" });
	expect(readFileSync(index)).toEqual(beforeStart);
	await claimFixture(fake);

	const owned = join(root, "owned.txt");
	await ownWrite(fake, owned, "unsaved work must still be detected\n");
	utimesSync(tracked, 2_000, 2_000);
	const beforeStop = readFileSync(index);
	expect(reasonOf(await stop(fake))).toContain("owned.txt");
	expect(readFileSync(index)).toEqual(beforeStop);
	expect(existsSync(join(root, ".git", "index.lock"))).toBe(false);
});

test("save guard preserves a live writer's index lock while detecting unsaved work", async () => {
	const root = repo({ remote: true });
	const index = join(root, ".git", "index");
	const lock = join(root, ".git", "index.lock");
	const fd = openSync(lock, "wx");
	const before = readFileSync(index);
	try {
		const fake = fakePi(root);
		await guard(fake.pi);
		await fake.emit("session_start", { type: "session_start" });
		await claimFixture(fake);
		await ownWrite(fake, join(root, "owned.txt"), "unsaved while peer holds index\n");
		expect(reasonOf(await stop(fake))).toContain("owned.txt");
		expect(readFileSync(index)).toEqual(before);
		expect(existsSync(lock)).toBe(true);
		expect(readFileSync(lock).byteLength).toBe(0);
	} finally {
		closeSync(fd);
	}
});


test("stock absent and explicit-off policies allow stops without any local fleet tools", async () => {
	for (const enabled of [undefined, false]) {
		const root = repo({ fleet: false });
		if (enabled === false) {
			mkdirSync(join(root, ".omp"));
			writeFileSync(join(root, ".omp", "fleet.json"), '{"enabled":false}\n');
		}
		const fake = fakePi(root);
		const commands: string[] = [];
		fake.pi.exec = async command => {
			commands.push(command);
			throw new Error(`stock repo must not invoke ${command}`);
		};
		await guard(fake.pi);
		await fake.emit("session_start", { type: "session_start" });
		const file = join(root, "stock.txt");
		await emitPathToolCall(fake, "write", file, "stock-write");
		writeFileSync(file, "stock user work\n");
		await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }, false, "stock-write"));
		await fake.emit("tool_call", { toolCallId: "stock-claim", toolName: "bash", input: {
			command: `br --db '${join(root, ".beads", "beads.db")}' --actor FixtureOwner update stock-bead --claim`,
		} });
		await fake.emit("tool_execution_end", writeEvent("bash", { exitCode: 0 }, false, "stock-claim"));
		expect(await stop(fake)).toBeUndefined();
		expect(await stop(fake, true)).toBeUndefined();
		await shutdown(fake);
		expect(commands).toEqual([]);
		expect(fake.notices).toEqual([]);
	}
});

test("a nested stock Git repository does not inherit the containing fleet policy", async () => {
	const parent = repo();
	const nested = freshDir(parent, "stock-");
	sh(nested, "init");
	const fake = fakePi(nested);
	const commands: string[] = [];
	fake.pi.exec = async command => {
		commands.push(command);
		throw new Error(`nested stock repo must not invoke ${command}`);
	};
	await guard(fake.pi);
	await fake.emit("session_start", { type: "session_start" });
	await ownWrite(fake, join(nested, "nested.txt"), "nested stock work\n");
	expect(await stop(fake)).toBeUndefined();
	await shutdown(fake);
	expect(commands).toEqual([]);
	expect(fake.notices).toEqual([]);
});

test("malformed fleet policy is explicit and cannot silently disable the stop gate", async () => {
	for (const contents of ["{", "{}", '{"enabled":"false"}', '{"enabled":null}']) {
		const root = repo({ fleet: false });
		mkdirSync(join(root, ".omp"));
		writeFileSync(join(root, ".omp", "fleet.json"), contents);
		const fake = fakePi(root);
		const commands: string[] = [];
		fake.pi.exec = async command => {
			commands.push(command);
			throw new Error(`unavailable policy must not invoke ${command}`);
		};
		await guard(fake.pi);
		await fake.emit("session_start", { type: "session_start" });
		await ownWrite(fake, join(root, "pending.txt"), "work with an invalid policy\n");
		const result = await stop(fake);
		expect(result).toMatchObject({ decision: "block" });
		expect(reasonOf(result)).toContain("fleet policy unavailable");
		expect(reasonOf(result)).toContain(".omp/fleet.json");
		expect(isMutatingCall({ toolName: "bash", input: { command: reasonOf(result) } })).toBe(false);
		await shutdown(fake);
		expect(commands).toEqual([]);
		expect(fake.notices).toEqual([{ message: expect.stringContaining("fleet policy unavailable"), type: "warning" }]);
	}
});

test("explicitly disabling fleet policy before stop suppresses further fleet lookups and save demands", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await ownWrite(fake, join(root, "before-off.txt"), "owned while opted in\n");
	writeFileSync(join(root, ".omp", "fleet.json"), '{"enabled":false}\n');
	const commands: string[] = [];
	fake.pi.exec = async command => {
		commands.push(command);
		throw new Error(`disabled repo must not invoke ${command}`);
	};
	expect(await stop(fake)).toBeUndefined();
	await shutdown(fake);
	expect(commands).toEqual([]);
	expect(fake.notices).toEqual([]);
});

test("session_stop drains in-flight path attribution before checking owned work", async () => {
	const root = repo({ remote: true });
	const file = join(root, "concurrent-write.txt");
	const secondFile = join(root, "second-concurrent-write.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "write", file, "write-1");
	await emitPathToolCall(fake, "write", secondFile, "write-2");
	writeFileSync(file, "owned\n");
	writeFileSync(secondFile, "owned too\n");

	let signalEntered!: () => void;
	const entered = new Promise<void>(resolve => { signalEntered = resolve; });
	let releaseLookup!: () => void;
	const lookup = new Promise<void>(resolve => { releaseLookup = resolve; });
	const originalExec = fake.pi.exec.bind(fake.pi);
	fake.pi.exec = async (command, args, options) => {
		if (command === "git" && args.includes("--show-toplevel")) {
			signalEntered();
			await lookup;
		}
		return originalExec(command, args, options);
	};

	const toolEvent = fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));
	const eventState = await Promise.race([
		entered.then(() => "path lookup started"),
		toolEvent.then(() => "tool event completed"),
	]);
	const stopEvent = stop(fake);
	let secondToolEvent: Promise<unknown[]> | undefined;
	if (eventState === "path lookup started") {
		secondToolEvent = fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: secondFile }, false, "write-2"));
	}
	releaseLookup();
	await Promise.all([toolEvent, ...(secondToolEvent ? [secondToolEvent] : [])]);

	const result = await stopEvent;
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("concurrent-write.txt");
	if (eventState === "path lookup started") {
		expect(reasonOf(result)).toContain("second-concurrent-write.txt");
	}
});


test("re-prompts for this session's write, edit, and applied ast_edit paths", async () => {
	const root = repo({ remote: true });
	const writePath = join(root, "write.txt");
	const editPath = join(root, "edit.txt");
	const astPath = join(root, "ast.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "write", writePath, "write-1");
	await emitPathToolCall(fake, "edit", editPath, "edit-1");
	await emitPathToolCall(fake, "ast_edit", astPath, "ast_edit-1");
	writeFileSync(writePath, "written\n");
	writeFileSync(editPath, "edited\n");
	writeFileSync(astPath, "rewritten\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: writePath }));
	await fake.emit("tool_execution_end", writeEvent("edit", { path: editPath, diff: "+edited" }));
	await fake.emit("tool_execution_end", writeEvent("ast_edit", {
		applied: true,
		searchPath: root,
		fileReplacements: [{ path: "ast.txt", count: 1 }],
	}));

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	const reason = reasonOf(result);
	expect(reason).toContain(root);
	expect(reason).toContain("write.txt");
	expect(reason).toContain("edit.txt");
	expect(reason).toContain("ast.txt");
	expect(reason).toContain("ahead=0");
	expect(offeredPaths(result)).toEqual(["ast.txt", "edit.txt", "write.txt"]);
	expect(isMutatingCall({ toolName: "bash", input: { command: reason } })).toBe(true);
	expect(reason).toContain("commit --only");
	expect(reason).not.toContain("git push");
	expect(reason).toContain("Publication qualification is UNKNOWN");
});

test("foreign dirty files, failed writes, and commits do not block this session", async () => {
	const root = repo({ remote: true });
	writeFileSync(join(root, "foreign-dirty.txt"), "other session\n");
	writeFileSync(join(root, "foreign-commit.txt"), "other session commit\n");
	sh(root, "add", "foreign-commit.txt");
	sh(root, "commit", "-m", "foreign [test]");
	const fake = fakePi(root);
	await guard(fake.pi);
	await fake.emit("tool_execution_end", writeEvent("write", {
		resolvedPath: join(root, "foreign-dirty.txt"),
	}, true));

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});

test("ignored paths and var/agent-tmp paths do not count as owned work", async () => {
	const root = repo({ remote: true });
	writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
	sh(root, "add", ".gitignore");
	sh(root, "commit", "-m", "ignore fixture [test]");
	sh(root, "push");
	const ignoredPath = join(root, "ignored.txt");
	const tempPath = join(root, "var", "agent-tmp", "session", "scratch.txt");
	mkdirSync(join(root, "var", "agent-tmp", "session"), { recursive: true });
	writeFileSync(ignoredPath, "ignored\n");
	writeFileSync(tempPath, "scratch\n");
	const fake = fakePi(root);
	await guard(fake.pi);
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: ignoredPath }));
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: tempPath }));

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});

test("committed and pushed owned work stays silent", async () => {
	const root = repo({ remote: true });
	const file = join(root, "published.txt");
	writeFileSync(file, "published\n");
	const fake = fakePi(root);
	await guard(fake.pi);
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));
	sh(root, "add", "published.txt");
	sh(root, "commit", "-m", "published [test]");
	sh(root, "push");

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});
test("a pre-existing unpushed commit is not attributed to this session", async () => {
	const root = repo({ remote: true });
	const file = join(root, "pre-existing.txt");
	writeFileSync(file, "pre-existing\n");
	sh(root, "add", "pre-existing.txt");
	sh(root, "commit", "-m", "pre-existing [test]");
	const fake = fakePi(root);
	await guard(fake.pi);
	await emitPathToolCall(fake, "write", file, "write-1");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});


test("an unpushed commit touching an owned path blocks and reports its count", async () => {
	const root = repo({ remote: true });
	const file = join(root, "owned-commit.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "write", file, "write-1");
	writeFileSync(file, "committed but not pushed\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));
	sh(root, "add", "owned-commit.txt");
	sh(root, "commit", "-m", "owned [test]");

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("ahead=1");
	expect(reasonOf(result)).toContain("owned-commit.txt");
});

test("third stop attempt warns once and shutdown remains a backstop", async () => {
	const root = repo({ remote: true });
	const file = join(root, "still-dirty.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "edit", file, "edit-1");
	writeFileSync(file, "unsaved\n");
	await fake.emit("tool_execution_end", writeEvent("edit", { path: file, diff: "+unsaved" }));

	expect(await stop(fake, false)).toMatchObject({ decision: "block" });
	expect(await stop(fake, true)).toMatchObject({ decision: "block" });
	expect(await stop(fake, true)).toBeUndefined();
	expect(fake.notices).toHaveLength(1);
	expect(fake.notices[0]?.type).toBe("warning");
	expect(fake.notices[0]?.message).toContain("still-dirty.txt");

	await shutdown(fake);
	expect(fake.notices).toHaveLength(1);
});
test("an unchanged finding is not re-demanded on the next wake", async () => {
	const root = repo({ remote: true });
	const file = join(root, "wake-dedup.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "write", file, "write-1");
	writeFileSync(file, "unsaved\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));

	expect(await stop(fake, false)).toMatchObject({ decision: "block" });
	expect(await stop(fake, true)).toMatchObject({ decision: "block" });
	expect(await stop(fake, true)).toBeUndefined();
	expect(fake.notices).toHaveLength(1);
	// A new wake with the same unsaved bytes must not restart the demand cycle.
	expect(await stop(fake, false)).toBeUndefined();
	expect(fake.notices).toHaveLength(1);
	// Positive control: new own bytes re-arm the demand on the next wake.
	await emitPathToolCall(fake, "write", file, "write-2");
	writeFileSync(file, "unsaved plus more\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }, false, "write-2"));
	expect(await stop(fake, false)).toMatchObject({ decision: "block" });
});

test("shutdown warns about owned dirty work when no stop hook runs", async () => {
	const root = repo({ remote: true });
	const file = join(root, "shutdown-only.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "write", file, "write-1");
	writeFileSync(file, "unsaved\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));
	await shutdown(fake);

	expect(fake.notices).toHaveLength(1);
	expect(fake.notices[0]?.type).toBe("warning");
	expect(fake.notices[0]?.message).toContain("shutdown-only.txt");
});
/** cfsios-style mixed AGENTS.md: the session inserts one line inside held foreign work. */
async function sessionLineOnHeldWork(): Promise<{ root: string; file: string; base: string; fake: FakeSaveGuard }> {
	const { root, file, base, held } = cfsiosFixture();
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	const insertionPoint = held.indexOf("held 95\n");
	await emitPathToolCall(fake, "edit", file, "cfsios-edit");
	writeFileSync(file, `${held.slice(0, insertionPoint)}session-owned line\n${held.slice(insertionPoint)}`);
	expect(sh(root, "diff", "--numstat", "--", "AGENTS.md").stdout.trim()).toBe("189\t27\tAGENTS.md");
	await fake.emit("tool_execution_end", writeEvent("edit", {
		path: file,
		diff: "+session-owned line",
	}, false, "cfsios-edit"));
	return { root, file, base, fake };
}

test("cfsios mixed AGENTS.md hunk blocks", async () => {
	const { fake } = await sessionLineOnHeldWork();
	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("AGENTS.md");
});

test("a bead comment recording a candidate sha does not silence mixed unpublished work", async () => {
	const { root, base, fake } = await sessionLineOnHeldWork();
	const sha = publishFromClone(root, { "AGENTS.md": `${base}session-owned line\n` }, "side-candidate", "side-candidate");
	const toolCallId = "bead-comment-candidate";
	const command = `br comments add ompkit-xa5s.3 "candidate ${sha} for AGENTS.md"`;
	await fake.emit("tool_call", { type: "tool_call", toolCallId, toolName: "bash", input: { command } });
	await fake.emit("tool_execution_end", {
		type: "tool_execution_end",
		toolCallId,
		toolName: "bash",
		result: { details: {} },
		isError: false,
	});

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("AGENTS.md");
});

test("mixed work goes silent once origin main holds the session's hunk while the peer hunk stays local", async () => {
	const { root, base, fake } = await sessionLineOnHeldWork();
	publishFromClone(root, {
		"AGENTS.md": `${base}session-owned line\n`,
		"unrelated.txt": "peer-published change\n",
	}, "hunk-on-origin");
	expect(sh(root, "diff", "--numstat", "--", "AGENTS.md").stdout).not.toBe("");
	expect(sh(root, "--literal-pathspecs", "diff", "--numstat", "@{u}", "--", "AGENTS.md").stdout).not.toBe("");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});

test("mixed work still blocks when origin main's commit lacks the session's hunk", async () => {
	const { root, base, fake } = await sessionLineOnHeldWork();
	publishFromClone(root, {
		"AGENTS.md": `${base}some other line\n`,
		"unrelated.txt": "peer-published change\n",
	}, "other-hunk-on-origin");
	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("AGENTS.md");
});

test("a wholly owned tracked file keeps the plain commit-only prompt", async () => {
	const root = repo({ remote: true });
	const file = join(root, "AGENTS.md");
	const base = "base line\n";
	writeFileSync(file, base);
	sh(root, "add", "AGENTS.md");
	sh(root, "commit", "-m", "base AGENTS [test]");
	sh(root, "push");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await emitPathToolCall(fake, "edit", file, "plain-edit");
	writeFileSync(file, `${base}session-owned line\n`);
	await fake.emit("tool_execution_end", writeEvent("edit", {
		path: file,
		diff: "+session-owned line",
	}, false, "plain-edit"));
	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	const reason = reasonOf(result);
	expect(isMutatingCall({ toolName: "bash", input: { command: reason } })).toBe(true);
	expect(reason).toContain("commit --only");
});
test("sequential edits compose to the final content and keep the plain commit-only prompt", async () => {
	const root = repo({ remote: true });
	const file = join(root, "sequential.txt");
	writeFileSync(file, "");
	sh(root, "add", "sequential.txt");
	sh(root, "commit", "-m", "base sequential file [test]");
	sh(root, "push");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);

	await emitPathToolCall(fake, "edit", file, "sequential-alpha");
	writeFileSync(file, "alpha\n");
	await fake.emit("tool_execution_end", writeEvent("edit", {
		path: file,
		diff: "@@ -0,0 +1 @@\n+alpha",
	}, false, "sequential-alpha"));

	await emitPathToolCall(fake, "edit", file, "sequential-beta");
	writeFileSync(file, "beta\n");
	await fake.emit("tool_execution_end", writeEvent("edit", {
		path: file,
		diff: "@@ -1 +1 @@\n-alpha\n+beta",
	}, false, "sequential-beta"));

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	const reason = reasonOf(result);
	expect(isMutatingCall({ toolName: "bash", input: { command: reason } })).toBe(true);
	expect(reason).toContain("commit --only");
});

test("an unreported foreign write is omitted instead of authorizing a whole-file commit", async () => {
	const root = repo({ remote: true });
	const file = join(root, "foreign-after-session.txt");
	const baseline = "base\n";
	writeFileSync(file, baseline);
	sh(root, "add", "foreign-after-session.txt");
	sh(root, "commit", "-m", "base foreign-after-session [test]");
	sh(root, "push");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);

	await emitPathToolCall(fake, "edit", file, "owned-hunk");
	writeFileSync(file, `${baseline}session hunk\n`);
	await fake.emit("tool_execution_end", writeEvent("edit", {
		path: file,
		diff: "+session hunk",
	}, false, "owned-hunk"));

	// No tool_call or tool_execution_end represents this second writer.
	writeFileSync(file, `${baseline}session hunk\nforeign write\n`);

	const result = await stop(fake);
	expect(result).toBeUndefined();
	expect(fake.notices).toHaveLength(1);
	expect(fake.notices[0]?.message).toContain("foreign-after-session.txt");
	expect(fake.notices[0]?.message).toContain("current bytes differ");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

/** Commit `files` on top of origin's `ref` from a separate clone, push it, and fetch it into `root`. */
function publishFromClone(root: string, files: Record<string, string | null>, label: string, ref = "main"): string {
	const bare = sh(root, "remote", "get-url", "origin").stdout.trim();
	const clone = freshDir(base, `clone-${label}-`);
	sh(clone, "clone", "--quiet", bare, ".");
	for (const [relativePath, contents] of Object.entries(files)) {
		if (contents === null) rmSync(join(clone, relativePath));
		else writeFileSync(join(clone, relativePath), contents);
		sh(clone, "add", "--", relativePath);
	}
	sh(clone, "commit", "-m", `${label} [test]`);
	sh(clone, "push", "origin", `HEAD:refs/heads/${ref}`);
	sh(root, "fetch", "origin");
	return sh(clone, "rev-parse", "HEAD").stdout.trim();
}

async function sessionEditsTrackedFile(): Promise<{ root: string; file: string; fake: FakeSaveGuard; landed: string }> {
	const root = repo({ remote: true });
	const file = join(root, "AGENTS.md");
	const base = "base line\n";
	writeFileSync(file, base);
	sh(root, "add", "AGENTS.md");
	sh(root, "commit", "-m", "base AGENTS [test]");
	sh(root, "push");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await emitPathToolCall(fake, "edit", file, "landed-edit");
	const landed = `${base}session-owned line\n`;
	writeFileSync(file, landed);
	await fake.emit("tool_execution_end", writeEvent("edit", { path: file, diff: "+session-owned line" }, false, "landed-edit"));
	return { root, file, fake, landed };
}

test("owned work already published on upstream stays silent while local main lags behind", async () => {
	const { root, fake, landed } = await sessionEditsTrackedFile();
	publishFromClone(root, { "AGENTS.md": landed }, "landed");
	expect(sh(root, "rev-list", "--count", "HEAD..@{u}").stdout.trim()).toBe("1");

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});

async function saveForReviewFixture(kind: "exact" | "wrong" | "checkout-only" | "lookalike" | "symbolic" | "unavailable" | "wip") {
	const root = repo({ remote: true });
	const source = repo();
	const fake = fakePi(root);
	const name = "save-for-review";
	const row = { name, path: root, source, dirty: false, created: null, touched: null, session: null };
	sh(root, "config", "ovnfs.checkout", name);
	const lookalike = kind === "lookalike" ? repo() : undefined;
	sh(root, "config", "ovnfs.source", lookalike ?? source);
	await guard(fake.pi, { ...NO_HOLDS, listCheckouts: async () => kind === "unavailable"
		? { unavailable: "unavailable" } : { rows: [row] } });
	await startSession(fake);
	const file = join(root, "ops plan.txt");
	await ownWrite(fake, file, "complete own work\n");
	sh(root, "add", "--", "ops plan.txt");
	sh(root, "commit", "-m", "save authored work [test]");
	const head = sh(root, "rev-parse", "HEAD").stdout.trim();
	const ref = `refs/review/fixture-open/${head}`;
	if (lookalike) {
		sh(lookalike, "fetch", root, "HEAD");
		sh(lookalike, "update-ref", ref, head);
	} else if (kind === "checkout-only") sh(root, "update-ref", ref, head);
	else if (kind === "wip") {
		sh(source, "fetch", root, "HEAD");
		sh(source, "update-ref", "refs/remotes/origin/wip/rosesquirrel-w1/ompkit-fixture", head);
	} else if (kind === "wrong") sh(source, "update-ref", ref, "HEAD");
	else {
		sh(source, "fetch", root, "HEAD");
		if (kind === "symbolic") {
			sh(source, "update-ref", "refs/review-other/fixture", head);
			sh(source, "symbolic-ref", ref, "refs/review-other/fixture");
		} else sh(source, "update-ref", ref, head);
	}
	return { fake, file, root };
}

test("SaveForReview: exact clean canonical custody ends stop and shutdown without a save prompt", async () => {
	const { fake, root } = await saveForReviewFixture("exact");
	expect(sh(root, "rev-list", "--count", "@{u}..HEAD").stdout.trim()).toBe("1");
	expect(await stop(fake)).toBeUndefined();
	await shutdown(fake);
	expect(fake.notices).toEqual([]);
});

for (const kind of ["wrong", "checkout-only", "lookalike", "symbolic", "unavailable"] as const) {
	test(`SaveForReviewRefusal: ${kind} is not usable byte custody`, async () => {
		const { fake } = await saveForReviewFixture(kind);
		const result = await stop(fake);
		expect(result).toMatchObject({ decision: "block" });
		expect(offeredPaths(result)).toEqual(["ops plan.txt"]);
		expect(reasonOf(result)).toContain("no push is authorized");
	});
}

test("SaveForReview: a permitted pushed wip branch is byte custody and ends the save prompt", async () => {
	const { fake } = await saveForReviewFixture("wip");
	expect(await stop(fake)).toBeUndefined();
	await shutdown(fake);
	expect(fake.notices).toEqual([]);
});

test("SaveForReviewRefusal: a wip ref on a different commit is not custody", async () => {
	const root = repo({ remote: true });
	const source = repo();
	const fake = fakePi(root);
	const name = "save-for-review";
	const row = { name, path: root, source, dirty: false, created: null, touched: null, session: null };
	sh(root, "config", "ovnfs.checkout", name);
	sh(root, "config", "ovnfs.source", source);
	await guard(fake.pi, { ...NO_HOLDS, listCheckouts: async () => ({ rows: [row] }) });
	await startSession(fake);
	const file = join(root, "ops plan.txt");
	await ownWrite(fake, file, "complete own work\n");
	sh(root, "add", "--", "ops plan.txt");
	sh(root, "commit", "-m", "save authored work [test]");
	sh(source, "fetch", root, "HEAD");
	sh(source, "update-ref", "refs/remotes/origin/wip/rosesquirrel-w1/ompkit-fixture", "HEAD~0");
	sh(root, "commit", "--allow-empty", "-m", "a later commit moves head off the ref [test]");

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(offeredPaths(result)).toEqual(["ops plan.txt"]);
});

test("SaveForReviewRefusal: a new edit after the exact save still blocks", async () => {
	const { fake, file } = await saveForReviewFixture("exact");
	await ownWrite(fake, file, "complete own work\nnew unsaved line\n", "new-edit");
	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(offeredPaths(result)).toEqual(["ops plan.txt"]);
	expect(reasonOf(result)).toContain("no push is authorized");
});

test("SaveForReviewRefusal: raw bytes changed even though Git hides the edit", async () => {
	const { fake, file, root } = await saveForReviewFixture("exact");
	sh(root, "update-index", "--assume-unchanged", "--", "ops plan.txt");
	writeFileSync(file, "later writer bytes\n");
	expect(sh(root, "status", "--porcelain").stdout).toBe("");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("current bytes differ");
});

test("a further edit after publishing upstream still blocks", async () => {
	const { root, file, fake, landed } = await sessionEditsTrackedFile();
	publishFromClone(root, { "AGENTS.md": landed }, "landed-then-edited");
	await emitPathToolCall(fake, "edit", file, "after-publish");
	writeFileSync(file, `${landed}unpublished line\n`);
	await fake.emit("tool_execution_end", writeEvent("edit", { path: file }, false, "after-publish"));

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("AGENTS.md");
});

test("a local commit whose content already landed upstream under a different sha stays silent", async () => {
	const { root, fake, landed } = await sessionEditsTrackedFile();
	publishFromClone(root, { "AGENTS.md": landed }, "landed-elsewhere");
	sh(root, "commit", "-am", "redundant local duplicate [test]");
	expect(sh(root, "rev-list", "--count", "@{u}..HEAD").stdout.trim()).toBe("1");
	expect(sh(root, "status", "--porcelain").stdout).toBe("");

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});

test("a local commit with an extra unpushed hunk beyond the upstream copy still blocks", async () => {
	const { root, file, fake, landed } = await sessionEditsTrackedFile();
	publishFromClone(root, { "AGENTS.md": landed }, "landed-then-extra");
	await emitPathToolCall(fake, "edit", file, "extra-before-commit");
	writeFileSync(file, `${landed}unpushed hunk\n`);
	await fake.emit("tool_execution_end", writeEvent("edit", { path: file }, false, "extra-before-commit"));
	sh(root, "commit", "-am", "extra hunk [test]");

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("ahead=1");
	expect(reasonOf(result)).toContain("AGENTS.md");
});

test("a branch without upstream stays silent once its commit is in origin/main", async () => {
	const root = repo({ remote: true });
	sh(root, "branch", "--unset-upstream");
	const file = join(root, "no-upstream.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await emitPathToolCall(fake, "write", file, "write-1");
	writeFileSync(file, "landed without upstream\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));
	sh(root, "add", "no-upstream.txt");
	sh(root, "commit", "-m", "landed [test]");
	sh(root, "push", "origin", "main");
	expect(Bun.spawnSync(["git", "rev-parse", "--verify", "@{u}"], { cwd: root }).exitCode).not.toBe(0);

	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toEqual([]);
});

test("a branch without upstream still blocks on a commit missing from origin/main", async () => {
	const root = repo({ remote: true });
	sh(root, "branch", "--unset-upstream");
	const file = join(root, "no-upstream-unpushed.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await emitPathToolCall(fake, "write", file, "write-1");
	writeFileSync(file, "not on origin\n");
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }));
	sh(root, "add", "no-upstream-unpushed.txt");
	sh(root, "commit", "-m", "unpushed [test]");

	const result = await stop(fake);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("no-upstream-unpushed.txt");
});

/** The first paths clause is the actionable set; omitted paths remain diagnostic only. */
function offeredPaths(result: unknown): string[] {
	const reason = reasonOf(result);
	const start = reason.indexOf(" paths [");
	if (start < 0) return [];
	const begin = start + " paths ".length;
	// A literal ']' in a filename is not the end of the JSON paths clause.
	for (let end = reason.indexOf("]", begin); end >= 0; end = reason.indexOf("]", end + 1)) {
		try {
			const paths: unknown = JSON.parse(reason.slice(begin, end + 1));
			if (Array.isArray(paths) && paths.every(path => typeof path === "string")) return paths;
		} catch { /* try the next complete JSON boundary */ }
	}
	return [];
}

async function ownWrite(fake: FakeSaveGuard, file: string, contents: string | Uint8Array, id = file): Promise<void> {
	await emitPathToolCall(fake, "write", file, id);
	writeFileSync(file, contents);
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }, false, id));
}

async function exerciseFixtureLedger(isolated: boolean): Promise<void> {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	const ambient = freshDir(base, "ambient-state-");
	const prior = { actor: process.env.BR_ACTOR, state: process.env.XDG_STATE_HOME };
	process.env.BR_ACTOR = "FixtureLedgerOwner";
	process.env.XDG_STATE_HOME = ambient;
	try {
		await (isolated ? guard(fake.pi) : kitSaveGuard(fake.pi, NO_HOLDS));
		await startSession(fake);
		await ownWrite(fake, join(root, "write.txt"), "fixture write\n");
		const defaultLedgerRoot = join(ambient, "omp-kit");
		const intended = isolated ? fixtureLedgerRoot : defaultLedgerRoot;
		const other = isolated ? defaultLedgerRoot : fixtureLedgerRoot;
		expect(lastWriters(intended, root).get("write.txt")).toMatchObject({
			agent: "FixtureLedgerOwner", session: "session-1", repo: root,
		});
		expect(existsSync(ledgerFileFor(other, root))).toBe(false);
	} finally {
		if (prior.actor === undefined) delete process.env.BR_ACTOR;
		else process.env.BR_ACTOR = prior.actor;
		if (prior.state === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = prior.state;
	}
}

test("FixtureLedgerIsolation: fixture writes do not enter inherited state", async () => {
	await exerciseFixtureLedger(true);
});

test("FixtureLedgerIsolationPlant: the omitted isolation root reproduces the ambient ledger write", async () => {
	await exerciseFixtureLedger(false);
});

test("OWNER1 a: twenty read paths and one actual edit offer exactly one path", async () => {
	const root = repo({ remote: true });
	for (let index = 0; index < 20; index++) writeFileSync(join(root, `read-${index}.txt`), "peer bytes\n");
	sh(root, "add", ".");
	sh(root, "commit", "-m", "read fixtures [test]");
	sh(root, "push");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	for (let index = 0; index < 20; index++) {
		const file = join(root, `read-${index}.txt`);
		await fake.emit("tool_call", { toolCallId: `read-${index}`, toolName: "read", input: { path: file } });
		await fake.emit("tool_execution_end", writeEvent("read", { path: file }, false, `read-${index}`));
	}
	await ownWrite(fake, join(root, "read-7.txt"), "session bytes\n");
	expect(offeredPaths(await stop(fake))).toEqual(["read-7.txt"]);
});

test("OWNER1 b: peer replacement removes the old owned path from save commands", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	const file = join(root, "old-owned.txt");
	await ownWrite(fake, file, "my old bytes\n");
	writeFileSync(file, "peer replacement\n");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toHaveLength(1);
	expect(fake.notices[0]?.message).toContain("old-owned.txt");
	expect(fake.notices[0]?.message).toContain("current bytes differ");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
	await stop(fake, true);
	expect(fake.notices).toHaveLength(1);
});

test("OWNER1 c: locally created then origin-retired file is archive-or-drop, never commit", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await ownWrite(fake, join(root, "retired.txt"), "session-created\n");
	publishFromClone(root, { "retired.txt": "session-created\n" }, "publish-created");
	publishFromClone(root, { "retired.txt": null }, "retire-created");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices).toHaveLength(1);
	expect(fake.notices[0]?.message).toContain("retired.txt");
	expect(fake.notices[0]?.message).toContain("retired upstream: archive (refs/preserve) or drop");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("OWNER1 d: twenty-five historical writes with two current own files offer exactly two", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	for (let index = 0; index < 25; index++) {
		const file = join(root, `historical-${index}.txt`);
		await ownWrite(fake, file, `session ${index}\n`);
		if (index !== 3 && index !== 21) writeFileSync(file, `peer ${index}\n`);
	}
	const result = await stop(fake);
	expect(offeredPaths(result)).toEqual(["historical-21.txt", "historical-3.txt"]);
	for (let index = 0; index < 25; index++) {
		if (index !== 3 && index !== 21) expect(reasonOf(result)).toContain(`"historical-${index}.txt": current bytes differ`);
	}
	const commands = reasonOf(result).split(";").filter(command => isMutatingCall({ toolName: "bash", input: { command } }));
	expect(commands).toHaveLength(1);
	expect(commands[0]).toContain("'historical-21.txt' 'historical-3.txt'");
});

test("successful no-op writes and result-only events cannot manufacture ownership", async () => {
	const root = repo({ remote: true });
	const file = join(root, "no-op.txt");
	writeFileSync(file, "pre-existing foreign bytes\n");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await ownWrite(fake, file, "pre-existing foreign bytes\n");
	expect(await stop(fake)).toBeUndefined();
	await fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }, false, "no-before"));
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("write attribution unavailable");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("byte attribution distinguishes invalid UTF-8 bytes that decode to the same text", async () => {
	const root = repo({ remote: true });
	const file = join(root, "binary.dat");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await ownWrite(fake, file, new Uint8Array([0xff]));
	writeFileSync(file, new Uint8Array([0xfe]));
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("current bytes differ");
});

test("a current foreign Board hold routes dirty files without a write or save demand", async () => {
	const root = repo({ remote: true });
	const file = join(root, "held.txt");
	writeFileSync(file, "peer half-finished work\n");
	const fake = fakePi(root);
	await guard(fake.pi, { readHolds: async () => new Map([["held.txt", "PeerHolder"]]) });
	await startSession(fake);
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("held by PeerHolder");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("a peer write during queued repository lookup is not captured as this session's result", async () => {
	const root = repo({ remote: true });
	const file = join(root, "queued.txt");
	const fake = fakePi(root);
	await guard(fake.pi);
	await claimFixture(fake);
	await emitPathToolCall(fake, "write", file, "queued-write");
	writeFileSync(file, "session result\n");
	let entered!: () => void;
	let release!: () => void;
	const lookupStarted = new Promise<void>(resolve => { entered = resolve; });
	const lookupReleased = new Promise<void>(resolve => { release = resolve; });
	const gitExec = fake.pi.exec.bind(fake.pi);
	fake.pi.exec = async (command, args, options) => {
		if (command === "git" && args.includes("--show-toplevel")) {
			entered();
			await lookupReleased;
		}
		return gitExec(command, args, options);
	};
	const resultEvent = fake.emit("tool_execution_end", writeEvent("write", { resolvedPath: file }, false, "queued-write"));
	await lookupStarted;
	writeFileSync(file, "peer result during lookup\n");
	release();
	await resultEvent;
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("current bytes differ");
});

test("an unreadable hold authority cannot suppress a real known-byte save", async () => {
	const root = repo({ remote: true });
	const file = join(root, "still-owned.txt");
	const fake = fakePi(root);
	await guard(fake.pi, { readHolds: async () => { throw new Error("BOARD_UNAVAILABLE"); } });
	await startSession(fake);
	await ownWrite(fake, file, "current own bytes\n");
	const result = await stop(fake);
	expect(offeredPaths(result)).toEqual(["still-owned.txt"]);
	expect(isMutatingCall({ toolName: "bash", input: { command: reasonOf(result) } })).toBe(true);
	expect(reasonOf(result)).toContain("commit --only");
	expect(reasonOf(result)).not.toContain("held by");
	expect(reasonOf(result)).not.toContain("git push");
});

/** Native CLI response fixture only: production executes bounded read-only br commands. */
async function claimFixture(fake: FakeSaveGuard, id = "fixture-open"): Promise<{ setStatus(status: string): void }> {
	const row = { id, status: "in_progress", assignee: "FixtureOwner" };
	const previous = fake.pi.exec.bind(fake.pi);
	fake.pi.exec = async (command, args, options) => {
		if (command === "br" && args[args.indexOf("show") + 1] === id) {
			expect(args).toContain("--no-auto-import");
			expect(args).toContain("--no-auto-flush");
			return { code: 0, stdout: JSON.stringify([row]) };
		}
		return previous(command, args, options);
	};
	const toolCallId = `claim-${id}`;
	await fake.emit("tool_call", { toolCallId, toolName: "bash", input: {
		command: `br --db '${join(fake.ctx.cwd, ".beads", "beads.db")}' --actor FixtureOwner update ${id} --claim`,
	} });
	await fake.emit("tool_execution_end", writeEvent("bash", { exitCode: 0 }, false, toolCallId));
	return { setStatus: status => { row.status = status; } };
}

test("a closed native bead removes still-current own bytes from all save commands", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await fake.emit("session_start", { type: "session_start" });
	const bead = await claimFixture(fake);
	await ownWrite(fake, join(root, "closed.txt"), "owned bytes\n");
	bead.setStatus("closed");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("fixture-open is closed, not open");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("known open-bead saves stay separate instead of spanning two native beads", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	await ownWrite(fake, join(root, "first-bead.txt"), "first\n");
	await claimFixture(fake, "fixture-second");
	await ownWrite(fake, join(root, "second-bead.txt"), "second\n");
	const result = await stop(fake);
	expect(offeredPaths(result)).toEqual(["first-bead.txt", "second-bead.txt"]);
	const commands = reasonOf(result).split(";").filter(command => isMutatingCall({ toolName: "bash", input: { command } }));
	expect(commands).toHaveLength(2);
	expect(commands[0]).toContain("'first-bead.txt'");
	expect(commands[0]).not.toContain("'second-bead.txt'");
	expect(commands[1]).toContain("'second-bead.txt'");
	expect(commands[1]).not.toContain("'first-bead.txt'");
});

test("writes to one file under two native beads require whole-file owner handoff", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	const file = join(root, "cross-bead.txt");
	await ownWrite(fake, file, "first bead\n");
	await claimFixture(fake, "fixture-second");
	await ownWrite(fake, file, "second bead\n");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("writes span native beads");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("the bead actor's own exclusive hold with an open bead retains the real local-save positive", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi, { readHolds: async (_root, actor) => foreignHolds(
		[{ path: "holder.txt", holder: "FixtureOwner", exclusive: true, until: Date.now() + 300_000 }], actor) });
	await startSession(fake);
	await ownWrite(fake, join(root, "holder.txt"), "holder's current own bytes\n");
	const result = await stop(fake);
	expect(offeredPaths(result)).toEqual(["holder.txt"]);
	expect(isMutatingCall({ toolName: "bash", input: { command: reasonOf(result) } })).toBe(true);
	expect(reasonOf(result)).toContain("commit --only");
	expect(reasonOf(result)).not.toContain("git push");
});

test("an actual byte write without a native bead binding is explained, never offered as commit", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await fake.emit("session_start", { type: "session_start" });
	await ownWrite(fake, join(root, "unbound.txt"), "actual session bytes\n");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("no native open-bead association");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("resumed native actors bind one active bead but never guess between two", async () => {
	const previousActor = process.env.BR_ACTOR;
	const previousDb = process.env.BEADS_DB;
	try {
		process.env.BR_ACTOR = "FixtureOwner";
		for (const [count, protocol] of [[1, "envelope"], [2, "envelope"], [1, "legacy-array"], [2, "legacy-array"]] as const) {
			const root = repo({ remote: true });
			process.env.BEADS_DB = join(root, "native-tracker.db");
			const fake = fakePi(root);
			const previous = fake.pi.exec.bind(fake.pi);
			fake.pi.exec = async (command, args, options) => {
				if (command !== "br") return previous(command, args, options);
				expect(args).toContain("--no-auto-import");
				expect(args).toContain("--no-auto-flush");
				const rows = Array.from({ length: args.includes("list") ? count : 1 }, (_, index) => ({
					id: `resumed-${index}`, status: "in_progress", assignee: "FixtureOwner",
				}));
				return { code: 0, stdout: JSON.stringify(args.includes("list") && protocol === "envelope"
					? { issues: rows, total: rows.length, limit: 2, offset: 0, has_more: false }
					: rows) };
			};
			await guard(fake.pi);
			await fake.emit("session_start", { type: "session_start" });
			await ownWrite(fake, join(root, "resumed.txt"), "resumed own bytes\n");
			const result = await stop(fake);
			if (count === 1) {
				expect(offeredPaths(result)).toEqual(["resumed.txt"]);
				expect(isMutatingCall({ toolName: "bash", input: { command: reasonOf(result) } })).toBe(true);
				expect(reasonOf(result)).toContain("commit --only");
			} else {
				expect(result).toBeUndefined();
				expect(fake.notices[0]?.message).toContain("no native open-bead association");
			}
		}
	} finally {
		if (previousActor === undefined) delete process.env.BR_ACTOR;
		else process.env.BR_ACTOR = previousActor;
		if (previousDb === undefined) delete process.env.BEADS_DB;
		else process.env.BEADS_DB = previousDb;
	}
});

test("native resume refuses partial or inconsistent list pages even with one visible issue", async () => {
	const previousActor = process.env.BR_ACTOR;
	const previousDb = process.env.BEADS_DB;
	const row = { id: "partial-list", status: "in_progress", assignee: "FixtureOwner" };
	const complete = { issues: [row], total: 1, limit: 2, offset: 0, has_more: false };
	const { has_more: _hasMore, ...missingHasMore } = complete;
	const { offset: _offset, ...missingOffset } = complete;
	try {
		process.env.BR_ACTOR = "FixtureOwner";
		for (const page of [
			{ ...complete, has_more: true },
			{ ...complete, offset: 1 },
			{ ...complete, total: 2 },
			missingHasMore,
			missingOffset,
		]) {
			const root = repo({ remote: true });
			process.env.BEADS_DB = join(root, "native-tracker.db");
			const fake = fakePi(root);
			const previous = fake.pi.exec.bind(fake.pi);
			fake.pi.exec = async (command, args, options) => command === "br"
				? { code: 0, stdout: JSON.stringify(args.includes("list") ? page : [row]) }
				: previous(command, args, options);
			await guard(fake.pi);
			await fake.emit("session_start", { type: "session_start" });
			await ownWrite(fake, join(root, "partial.txt"), "actual own bytes with incomplete native attribution\n");
			expect(await stop(fake)).toBeUndefined();
			expect(fake.notices[0]?.message).toContain("no native open-bead association");
			expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
		}
	} finally {
		if (previousActor === undefined) delete process.env.BR_ACTOR;
		else process.env.BR_ACTOR = previousActor;
		if (previousDb === undefined) delete process.env.BEADS_DB;
		else process.env.BEADS_DB = previousDb;
	}
});

test("a failed native claim cannot leave the old bead attached to later writes", async () => {
	const root = repo({ remote: true });
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);
	const toolCallId = "failed-claim";
	await fake.emit("tool_call", { toolCallId, toolName: "bash", input: {
		command: `br --db '${join(root, ".beads", "beads.db")}' --actor FixtureOwner update refused-bead --claim`,
	} });
	await fake.emit("tool_execution_end", writeEvent("bash", { exitCode: 1 }, false, toolCallId));
	await ownWrite(fake, join(root, "after-refusal.txt"), "new task bytes\n");
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain("no native open-bead association");
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("glob holds also prevent a foreign dirty-path save demand", async () => {
	const root = repo({ remote: true });
	mkdirSync(join(root, "held"), { recursive: true });
	writeFileSync(join(root, "held", "peer.txt"), "peer bytes\n");
	const fake = fakePi(root);
	await guard(fake.pi, { readHolds: async () => new Map([["held/**", "GlobHolder"]]) });
	await startSession(fake);
	expect(await stop(fake)).toBeUndefined();
	expect(fake.notices[0]?.message).toContain('"held/peer.txt": held by GlobHolder');
	expect(isMutatingCall({ toolName: "bash", input: { command: fake.notices[0]?.message } })).toBe(false);
});

test("red and stale native tip-CI rows name the run but never authorize a push", async () => {
	for (const stale of [false, true]) {
		const root = repo({ remote: true });
		const head = sh(root, "rev-parse", "HEAD").stdout.trim();
		sh(root, "remote", "set-url", "origin", "https://github.com/Fixture/Repo.git");
		const fake = fakePi(root);
		const previous = fake.pi.exec.bind(fake.pi);
		fake.pi.exec = async (command, args, options) => command === "omp-kit"
			? { code: 0, stdout: JSON.stringify({ ok: true, data: { repos: {
				"Fixture/Repo": { stale, runs: [{
					id: 9001, sha: head, status: "completed", conclusion: "failure", stale,
				}] },
			} } }) }
			: previous(command, args, options);
		await guard(fake.pi);
		await startSession(fake);
		await ownWrite(fake, join(root, "ci-blocked.txt"), "owned but unpublished\n");
		const result = await stop(fake);
		expect(offeredPaths(result)).toEqual(["ci-blocked.txt"]);
		expect(reasonOf(result)).toContain(stale ? "CI UNKNOWN/stale run 9001" : "CI RED run 9001");
		expect(reasonOf(result)).not.toContain("git push");
	}
});

test("offered per-bead recipe saves a new own file without restaging tracked or peer bytes", async () => {
	const root = repo({ remote: true });
	const peerPaths = ["peer-staged.txt", "literal-peer.txt", "bracketa.txt"];
	for (const file of ["tracked-own.txt", "peer-unstaged.txt", ...peerPaths]) {
		writeFileSync(join(root, file), "baseline\n");
	}
	sh(root, "add", ".");
	sh(root, "commit", "-m", "recipe baseline [test]");
	sh(root, "push");
	// The emitted recipe executes verbatim in this owned fixture, with fixture-local identity/hooks.
	sh(root, "config", "user.name", "Save Guard Recipe Fixture");
	sh(root, "config", "user.email", "fixture@example.invalid");
	sh(root, "config", "core.hooksPath", "/dev/null");
	const fake = fakePi(root);
	await guard(fake.pi);
	await startSession(fake);

	await ownWrite(fake, join(root, "tracked-own.txt"), "own intermediate index bytes\n");
	sh(root, "add", "--", "tracked-own.txt");
	await ownWrite(fake, join(root, "tracked-own.txt"), "own final working bytes\n");
	await ownWrite(fake, join(root, "already-staged.txt"), "own staged creation\n");
	sh(root, "add", "--", "already-staged.txt");
	await ownWrite(fake, join(root, "already-staged.txt"), "own final staged creation\n");
	const newFile = "new owned's file.txt";
	await ownWrite(fake, join(root, newFile), "new own bytes\n");
	const globOwn = "literal*.txt";
	const bracketOwn = "bracket[ab].txt";
	await ownWrite(fake, join(root, globOwn), "literal wildcard own bytes\n");
	await ownWrite(fake, join(root, bracketOwn), "literal bracket own bytes\n");

	for (const file of peerPaths) {
		writeFileSync(join(root, file), `peer index bytes: ${file}\n`);
		sh(root, "add", "--", file);
		writeFileSync(join(root, file), `peer working bytes beyond index: ${file}\n`);
	}
	writeFileSync(join(root, "peer-unstaged.txt"), "peer unstaged bytes\n");
	const peerUntrackedFile = "literal-new-peer.txt";
	writeFileSync(join(root, peerUntrackedFile), "peer untracked bytes\n");
	const trackedIndex = sh(root, "rev-parse", ":tracked-own.txt").stdout;
	const stagedCreationIndex = sh(root, "rev-parse", ":already-staged.txt").stdout;
	const peerIndex = sh(root, "diff", "--cached", "--binary", "--", ...peerPaths).stdout;
	const peerWorking = sh(root, "diff", "--binary", "--", ...peerPaths, "peer-unstaged.txt").stdout;
	const peerUntracked = sh(root, "hash-object", "--", peerUntrackedFile).stdout;

	const result = await stop(fake);
	const expectedPaths = ["already-staged.txt", bracketOwn, globOwn, newFile, "tracked-own.txt"].sort();
	expect(offeredPaths(result)).toEqual(expectedPaths);
	expect(reasonOf(result)).not.toContain("git push");
	const commands = reasonOf(result).split(";").map(step => step.trim()).filter(step => step.startsWith("git "));
	expect(commands.some(command => command.includes(" commit --only "))).toBe(true);
	expect(commands.every(command => command.includes(" add -- ") || command.includes(" commit --only "))).toBe(true);
	for (const command of commands) {
		if (command.includes(" commit --only ")) {
			const previousAgent = process.env.AGENT_NAME;
			try {
				delete process.env.AGENT_NAME;
				expect(checkFleetGit({ command }, { cwd: root })).toMatchObject({ block: true });
			} finally {
				if (previousAgent === undefined) delete process.env.AGENT_NAME;
				else process.env.AGENT_NAME = previousAgent;
			}
		}
		const child = Bun.spawnSync(["sh", "-c", command.replace("<msg> [level]", "save attributed fixture [test]")],
			{ cwd: root, stdout: "pipe", stderr: "pipe" });
		expect({ code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() }).toMatchObject({ code: 0 });
		if (command.includes(" add -- ")) {
			expect(sh(root, "rev-parse", ":tracked-own.txt").stdout).toBe(trackedIndex);
			expect(sh(root, "rev-parse", ":already-staged.txt").stdout).toBe(stagedCreationIndex);
			expect(sh(root, "diff", "--cached", "--binary", "--", ...peerPaths).stdout).toBe(peerIndex);
		}
	}

	expect(sh(root, "show", `HEAD:${newFile}`).stdout).toBe("new own bytes\n");
	expect(sh(root, "show", "HEAD:tracked-own.txt").stdout).toBe("own final working bytes\n");
	expect(sh(root, "show", "HEAD:already-staged.txt").stdout).toBe("own final staged creation\n");
	expect(sh(root, "show", `HEAD:${globOwn}`).stdout).toBe("literal wildcard own bytes\n");
	expect(sh(root, "show", `HEAD:${bracketOwn}`).stdout).toBe("literal bracket own bytes\n");
	expect(sh(root, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD").stdout.trim().split("\n").sort())
		.toEqual(expectedPaths);
	expect(sh(root, "diff", "--cached", "--binary", "--", ...peerPaths).stdout).toBe(peerIndex);
	expect(sh(root, "diff", "--binary", "--", ...peerPaths, "peer-unstaged.txt").stdout).toBe(peerWorking);
	expect(sh(root, "hash-object", "--", peerUntrackedFile).stdout).toBe(peerUntracked);
	expect(sh(root, "status", "--porcelain=v1", "--", peerUntrackedFile).stdout).toBe(`?? ${peerUntrackedFile}\n`);
});

// ompkit-774u.15 P0: the save path refuses to complete while the session holds an undisposed dir.
function scratchFake(root: string, answer: { code: number; stdout: string } | Error): FakeSaveGuard {
	const fake = fakePi(root);
	const realExec = fake.pi.exec.bind(fake.pi);
	fake.pi.exec = ((command: string, args: string[], options?: { cwd?: string; timeout?: number }) =>
		command === "omp-kit" && args[0] === "scratch"
			? (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer))
			: realExec(command, args, options)) as SaveGuardApi["exec"];
	return fake;
}

test("SAVEGUARDATTR1: the stop consumes a named census, ignores a foreign PID collision, and blocks on owned scratch until release", async () => {
	const root = repo();
	const foreignRepo = repo();
	const home = freshDir(base, "attr-home-");
	const foreignRoot = join(foreignRepo, "var", "agent-tmp");
	const ownRoot = join(root, "var", "agent-tmp");
	mkdirSync(foreignRoot, { recursive: true });
	mkdirSync(ownRoot, { recursive: true });
	const foreign = freshDir(foreignRoot, "foreign-legacy-");
	const foreignOwner = `pid=${process.pid}\nlabel=foreign-legacy\nrepo=${foreignRepo}\ncreated=2026-01-01T00:00:00Z\n`;
	writeFileSync(join(foreign, ".owner"), foreignOwner);
	writeFileSync(join(foreign, "payload"), "keep");
	const fake = fakePi(root);
	const session = fake.ctx.sessionManager.getSessionId();
	const agent = "FixtureSeat";
	const deps: InspectDeps = {
		liveness: defaultLiveness(), run: defaultRunner,
		callerSeat: () => ({ agent, own: session, main: session, sessions: [session] }),
	};
	const realExec = fake.pi.exec.bind(fake.pi);
	const prior = { roots: process.env.OMP_KIT_SCRATCH_ROOTS, state: process.env.XDG_STATE_HOME };
	process.env.OMP_KIT_SCRATCH_ROOTS = [foreignRoot, ownRoot].join(delimiter);
	process.env.XDG_STATE_HOME = join(home, "state");
	fake.pi.exec = (async (command: string, args: string[], options?: { cwd?: string; timeout?: number }) => {
		if (command !== "omp-kit" || args[0] !== "scratch") return realExec(command, args, options);
		expect(args).toEqual(["scratch", "mine", "--session", session, "--json"]);
		const dirs = ownedScratch(home, deps);
		return { code: 0, stdout: JSON.stringify({ data: { dirs, unreleased: dirs.filter(owesRelease).length } }) };
	}) as SaveGuardApi["exec"];
	try {
		await guard(fake.pi);
		await fake.emit("session_start", { type: "session_start" });
		expect(await stop(fake)).toBeUndefined();
		const own = freshDir(ownRoot, "owed-");
		writeFileSync(join(own, ".owner"), `pid=1\nlabel=own-work\nrepo=${root}\ncreated=2026-01-01T00:00:00Z\nagent=${agent}\nsession=${session}\n`);
		const blocked = await stop(fake);
		expect(blocked).toMatchObject({ decision: "block" });
		expect(reasonOf(blocked)).toContain("own-work");
		expect(reasonOf(blocked)).not.toContain("foreign-legacy");
		expect(releaseScratch(own, home, deps, { bin: "throwaway" })).toMatchObject({ ok: true });
		expect(await stop(fake)).toBeUndefined();
		expect(readFileSync(join(foreign, ".owner"), "utf8")).toBe(foreignOwner);
		expect(readFileSync(join(foreign, "payload"), "utf8")).toBe("keep");
		expect(existsSync(join(foreign, ".omp-kit-release"))).toBe(false);
	} finally {
		for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", prior.roots], ["XDG_STATE_HOME", prior.state]] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}, 30_000);

test("session_stop blocks while scratch mine reports an undisposed dir, and ends clean once it is binned", async () => {
	const root = repo();
	const fake = scratchFake(root, { code: 0, stdout: mineAnswer(1, ["owed"]) });
	await guard(fake.pi);
	await fake.emit("session_start", { type: "session_start" });
	const blocked = await stop(fake);
	expect(blocked).toMatchObject({ decision: "block" });
	expect(reasonOf(blocked)).toContain("undisposed scratch");
	expect(reasonOf(blocked)).toContain("owed");
	expect(reasonOf(blocked)).toContain("omp-kit scratch release DIR");
	const clean = scratchFake(root, { code: 0, stdout: mineAnswer(0, []) });
	await guard(clean.pi);
	await clean.emit("session_start", { type: "session_start" });
	expect(await stop(clean)).toBeUndefined();
}, 30_000);

test("planted negatives: a failed, timed-out-shaped, or unparseable mine never blocks the session end", async () => {
	for (const answer of [{ code: 1, stdout: "" }, { code: 0, stdout: "" }, { code: 0, stdout: "{}" },
		{ code: 0, stdout: JSON.stringify({ data: { unreleased: "many" } }) }, new Error("spawn ENOENT")]) {
		const root = repo();
		const fake = scratchFake(root, answer);
		await guard(fake.pi);
		await fake.emit("session_start", { type: "session_start" });
		expect(await stop(fake), JSON.stringify(answer)).toBeUndefined();
	}
}, 30_000);

test("binning one dir and leaving another restarts the retry budget with the new demand", async () => {
	const root = repo();
	const fake = scratchFake(root, { code: 0, stdout: mineAnswer(1, ["first"]) });
	await guard(fake.pi);
	await fake.emit("session_start", { type: "session_start" });
	expect(await stop(fake)).toMatchObject({ decision: "block" });
	expect(await stop(fake)).toMatchObject({ decision: "block" });
	expect(await stop(fake)).toBeUndefined();
	const second = { code: 0, stdout: mineAnswer(1, ["second"]) };
	fake.pi.exec = ((command: string, args: string[], options?: { cwd?: string; timeout?: number }) =>
		command === "omp-kit" && args[0] === "scratch"
			? Promise.resolve(second)
			: Promise.resolve({ code: 127, stdout: "" })) as SaveGuardApi["exec"];
	const reblocked = await stop(fake);
	expect(reblocked).toMatchObject({ decision: "block" });
	expect(reasonOf(reblocked)).toContain("second");
	expect(reasonOf(reblocked)).not.toContain("first");
}, 30_000);

// SCRATCHSIBLING1 (ompkit-fp72.120.16.214): every background agent shares the seat's omp process, so a bare census from
// the extension cannot tell them apart; on 2026-11-04 an ending agent was told to dispose of the lead's live TMPDIR
// (lead-hooks2.13390). The stop asks as the ending session: a subagent as itself, the main session as itself, so the main
// session still blocks on its own undisposed dir exactly as before.
async function stopAsSession(session: string): Promise<{ result: unknown; calls: string[][] }> {
	const root = repo();
	const fake = fakePi(root);
	fake.ctx.sessionManager = { getSessionId: () => session };
	const calls: string[][] = [];
	const realExec = fake.pi.exec.bind(fake.pi);
	fake.pi.exec = ((command: string, args: string[], options?: { cwd?: string; timeout?: number }) => {
		if (!(command === "omp-kit" && args[0] === "scratch")) return realExec(command, args, options);
		calls.push([command, ...args]);
		return Promise.resolve({ code: 0, stdout: mineAnswer(1, ["own"]) });
	}) as SaveGuardApi["exec"];
	await guard(fake.pi);
	await fake.emit("session_start", { type: "session_start" });
	const [result] = await fake.emit("session_stop", { type: "session_stop", session_id: session, turn_id: "turn-1", stop_hook_active: false });
	return { result, calls };
}

test("SCRATCHSIBLING1: a background agent's stop asks the census as its own session", async () => {
	const sub = "01a1a751-0cd4-7400-9971-c4c20abcaa82";
	const { result, calls } = await stopAsSession(sub);
	expect(calls).toEqual([["omp-kit", "scratch", "mine", "--session", sub, "--json"]]);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("own");
}, 30_000);

test("SCRATCHSIBLING1: the main session's stop still blocks on its own undisposed dir, asked as the main session", async () => {
	const main = "01a18ccb-7da0-7214-b51b-de1a4b4bf039";
	const { result, calls } = await stopAsSession(main);
	expect(calls).toEqual([["omp-kit", "scratch", "mine", "--session", main, "--json"]]);
	expect(result).toMatchObject({ decision: "block" });
	expect(reasonOf(result)).toContain("undisposed scratch");
	expect(reasonOf(result)).toContain("omp-kit scratch release DIR");
}, 30_000);

// GUARDTMP1 (ompkit-so0li): on macOS /var is a symlink to /private/var, so a
// tmpdir repo is spelled /var/... by $TMPDIR but /private/var/... by
// `git rev-parse --show-toplevel`. Attribution must canonicalize before the
// inside-repo check, or the write is silently skipped (fail-open).
test("tmpdir repos attribute identically under /var and /private/var spellings", async () => {
	const root = repo({ remote: true });
	const unresolved = root;
	const canonical = realpathSync(root);
	const spellings = [...new Set([unresolved, canonical])];
	for (const cwdSpelling of spellings) {
		for (const pathSpelling of spellings) {
			const name = `tmpdir-owned-${spellings.indexOf(cwdSpelling)}-${spellings.indexOf(pathSpelling)}.txt`;
			const fake = scratchFake(cwdSpelling, { code: 0, stdout: mineAnswer(0, []) });
			await guard(fake.pi);
			await startSession(fake);
			await ownWrite(fake, join(pathSpelling, name), "session bytes\n", `tmpdir-${name}`);
			const result = await stop(fake);
			expect(result, `cwd=${cwdSpelling} path=${pathSpelling}`).toMatchObject({ decision: "block" });
			expect(offeredPaths(result), `cwd=${cwdSpelling} path=${pathSpelling}`).toEqual([name]);
		}
	}
}, 30_000);

test("tmpdir negative: writes outside the repo still do not attribute", async () => {
	const root = repo({ remote: true });
	const outside = freshDir(base, "outside-");
	const fake = scratchFake(root, { code: 0, stdout: mineAnswer(0, []) });
	await guard(fake.pi);
	await startSession(fake);
	await ownWrite(fake, join(realpathSync(outside), "stray.txt"), "stray\n", "stray-1");
	expect(await stop(fake)).toBeUndefined();
}, 30_000);

for (const debt of ["none", "owed", "unavailable"] as const) {
	test(`REPOGONE: an enrolled active cwd can disappear; scratch census ${debt}`, async () => {
		const root = repo();
		const fake = fakePi(root);
		const previous = fake.pi.exec.bind(fake.pi);
		const census: Array<{ args: string[]; cwd?: string }> = [];
		fake.pi.exec = async (command, args, options) => {
			if (command !== "omp-kit" || args[0] !== "scratch") return previous(command, args, options);
			census.push({ args, cwd: options?.cwd });
			if (debt === "unavailable") throw Object.assign(new Error("missing census executable"), { code: "ENOENT" });
			return { code: 0, stdout: debt === "owed" ? mineAnswer(1, ["ending-session-debt"]) : mineAnswer(0, []) };
		};
		await guard(fake.pi);
		await startSession(fake);
		await ownWrite(fake, join(root, "owned.txt"), "current bytes\n");
		const retired = `${root}-retired`;
		renameSync(root, retired);
		for (let n = 0; n < 2; n++) {
			const result = await stop(fake);
			if (debt === "owed") expect(reasonOf(result)).toContain("ending-session-debt");
			else expect(result).toBeUndefined();
		}
		await shutdown(fake);
		expect(fake.notices.filter(({ message }) => message.includes("REPO_GONE"))).toHaveLength(1);
		expect(census).toEqual(Array.from({ length: 2 }, () => ({
			args: ["scratch", "mine", "--session", "session-1", "--json"], cwd: "/",
		})));
		expect(readFileSync(join(retired, "owned.txt"), "utf8")).toBe("current bytes\n");
	}, 30_000);
}

for (const scenario of ["unrelated", "malformed"] as const) {
	test(`REPOGONE: ${scenario} cwd is not authorized by a prior opt-in`, async () => {
		const root = repo();
		const fake = fakePi(root);
		await guard(fake.pi);
		await startSession(fake);
		if (scenario === "unrelated") fake.ctx.cwd = join(base, "never-verified");
		else writeFileSync(join(root, ".omp", "fleet.json"), '{"enabled":"invalid"}\n');
		expect(reasonOf(await stop(fake))).toContain("fleet policy unavailable");
		expect(fake.notices).toEqual([]);
	}, 30_000);
}

for (const scenario of ["removed-before-spawn", "cwd-lost-at-spawn", "git-executable-missing", "active-cwd-with-survivor"] as const) {
	test(`REPOGONE: ${scenario} preserves the surviving save and the ending session's scratch check`, async () => {
		const hub = realpathSync(repo({ remote: true }));
		const target = realpathSync(repo({ remote: true }));
		const peer = join(hub, "peer.txt");
		writeFileSync(peer, "peer bytes\n");
		const retired = `${target}-retired`;
		const emptyPath = freshDir(base, "missing-git-path-");
		const fake = fakePi(scenario === "active-cwd-with-survivor" ? target : hub);
		await guard(fake.pi);
		await startSession(fake);
		await ownWrite(fake, join(hub, "survivor.txt"), "surviving own bytes\n");
		await ownWrite(fake, join(target, "target.txt"), "target bytes\n");
		const previous = fake.pi.exec.bind(fake.pi);
		const realExec = promisify(execFile);
		let injected = false;
		let census = 0;
		fake.pi.exec = async (command, args, options) => {
			if (command === "omp-kit" && args[0] === "scratch") {
				census++;
				expect(args).toEqual(["scratch", "mine", "--session", "session-1", "--json"]);
				return { code: 0, stdout: mineAnswer(0, []) };
			}
			if (command === "git" && options?.cwd === target && !injected) {
				injected = true;
				if (scenario === "cwd-lost-at-spawn") renameSync(target, retired);
				const result = await realExec(command, args, {
					cwd: target, env: { ...process.env, PATH: scenario === "git-executable-missing" ? emptyPath : process.env.PATH },
				});
				return { code: 0, stdout: result.stdout };
			}
			return previous(command, args, options);
		};
		if (scenario === "removed-before-spawn" || scenario === "active-cwd-with-survivor") renameSync(target, retired);
		const result = await stop(fake);
		expect(offeredPaths(result)).toEqual(["survivor.txt"]);
		expect(readFileSync(peer, "utf8")).toBe("peer bytes\n");
		expect(census).toBe(1);
		expect(injected).toBe(scenario === "cwd-lost-at-spawn" || scenario === "git-executable-missing");
		if (scenario === "git-executable-missing") {
			expect(reasonOf(result)).toContain("GIT_UNAVAILABLE");
			expect(existsSync(target)).toBe(true);
			expect(fake.notices.some(({ message }) => message.includes("REPO_GONE"))).toBe(false);
		} else {
			expect(fake.notices.filter(({ message }) => message.includes("REPO_GONE"))).toHaveLength(1);
			expect(readFileSync(join(retired, "target.txt"), "utf8")).toBe("target bytes\n");
		}
	}, 30_000);
}
