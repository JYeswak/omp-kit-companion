/** Shared fixture and command helpers for the private-index-land test files (split for the per-file test budget). */
import { expect } from "bun:test";
import { copyTreeSync } from "./fixture-copy.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { fixtureDeadlineS, fixtureDiskObservation, runFixture, runFixtureAsync, seedFixtureRole } from "./fixture-process.ts";
import { pollUntil } from "../../src/kitlib/poll.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { COMMANDS } from "../../src/commands.ts";
import { boardChannel, boardChannelFileKey } from "../../src/fleet-guard/board-reservations.ts";
import { kitHookMemberFiles, kitRunnerBody } from "../../src/hook-trust.ts";

// PRBRANCH1 (J-2026-12-11-34): every fixture in this suite pushes to an isolated local bare remote that no
// pull request can carry. In-process land runs read the test process env, so the scope is declared here as
// well as in commandEnvironment; the seam is ignored on a GitHub origin, so it can never waive a real repo.
process.env.OMP_KIT_PR_CI_SCOPE ??= "not-applicable";

export type SchemaNode = { type?: string | string[]; required?: string[]; properties?: Record<string, SchemaNode>; items?: SchemaNode; enum?: unknown[];
	const?: unknown; allOf?: { if: SchemaNode; then?: SchemaNode; else?: SchemaNode }[] };

/** The checks the published schema makes, enough for land's data: type, enum, required, properties, items, const, if/then/else. */
export function schemaViolations(value: unknown, node: SchemaNode, at = "data"): string[] {
	const problems: string[] = [];
	if (node.enum && !node.enum.includes(value)) problems.push(`${at}: ${JSON.stringify(value)} not in enum`);
	if (node.const !== undefined && value !== node.const) problems.push(`${at}: not ${JSON.stringify(node.const)}`);
	const types = node.type === undefined ? [] : Array.isArray(node.type) ? node.type : [node.type];
	const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
	if (types.length > 0 && !types.includes(kind)) problems.push(`${at}: ${kind} is not ${types.join("|")}`);
	if (kind === "object") {
		const record = value as Record<string, unknown>;
		for (const key of node.required ?? []) if (!(key in record)) problems.push(`${at}.${key}: required`);
		for (const [key, child] of Object.entries(node.properties ?? {})) if (key in record) problems.push(...schemaViolations(record[key], child, `${at}.${key}`));
	}
	if (kind === "array" && node.items) (value as unknown[]).forEach((entry, index) => problems.push(...schemaViolations(entry, node.items!, `${at}[${index}]`)));
	for (const rule of node.allOf ?? []) {
		const matches = schemaViolations(value, rule.if, at).length === 0;
		const branch = matches ? rule.then : rule.else;
		if (branch) problems.push(...schemaViolations(value, branch, at));
	}
	return problems;
}

export const landSchema = COMMANDS.find((command) => command.name === "land")?.dataSchema as unknown as SchemaNode;

/** A real land response must satisfy the schema `omp-kit schema` publishes for it (ompkit-rhy9.9). */
export function expectLandSchema(data: unknown): void {
	expect(schemaViolations(data, landSchema)).toEqual([]);
}

export const repoRoot = resolve(import.meta.dir, "../..");
export const cliPath = join(repoRoot, "src", "cli.ts");
export const ownedScratch = ownedTmp("private-index-land", { autoCleanup: false });
process.once("exit", () => ownedScratch.cleanup());
export const scratch = ownedScratch.path;
// land's push-time scratch disposal gate scans the scratch roots for dirs the
// caller owns. Every land run here reads this empty fixture root instead of the
// real ~/Developer/*/var/agent-tmp roots, so a dir held by whoever runs the suite
// (or a dead owner whose pid a land child reuses) cannot change a test's result.
export const landScratchRoot = join(scratch, "land-scratch-root");
mkdirSync(landScratchRoot);
// The fixture counter is shared by these helpers and by test bodies that bump it (`peer-${fixtureNumber++}`),
// which an imported binding cannot do, so it lives on globalThis: one counter per process, however many
// of the split files a bun run loads, and no two fixtures or markers share a scratch name.
declare global {
	var fixtureNumber: number;
}
globalThis.fixtureNumber ??= 0;
// No per-file afterAll or shared cleanup registry: other suites call cleanupAllOwnedTmp(),
// while this module's cached template must remain valid until the shared Bun process exits.

// land reads reservations from the Board (ompkit-tnqyr.3). The fake Board runs out of process (these tests block in
// spawnSync, which would starve an in-process server); every fixture checkout has its own res/<project> channel and
// seed file, so seeds never cross. The server exits within 1 s of this process going away.
const landBoardHome = join(scratch, "board-home");
const landBoardSeeds = join(landBoardHome, "seeds");
mkdirSync(join(landBoardHome, "xdg", "board", "local"), { recursive: true });
mkdirSync(landBoardSeeds, { recursive: true });
writeFileSync(join(landBoardHome, "xdg", "board", "local", "t.json"), JSON.stringify({ token: "t" }));
const landBoardPortFile = join(landBoardHome, "port");
const BOARD_LIFETIME_S = 3000;
void runFixtureAsync(["bun", join(repoRoot, "tests", "cli", "lib", "fake-board-server.ts"), landBoardPortFile, landBoardSeeds, String(BOARD_LIFETIME_S)],
	{ cwd: repoRoot, floor_s: BOARD_LIFETIME_S + 600 }).catch(() => undefined);
const boardReady = await pollUntil(
	() => existsSync(landBoardPortFile) ? readFileSync(landBoardPortFile, "utf8") : "",
	{ deadline_s: fixtureDeadlineS(20), interval_s: 0.01, classify: url => url.startsWith("http") ? "success" : "retry" },
);
if (boardReady.outcome !== "success" || boardReady.observation_truncated || !boardReady.observation) {
	throw new Error("fake Board did not publish its readiness URL before the fixture deadline");
}
export const landBoardUrl = boardReady.observation;

/** The env a land run needs to reach the fake Board (BOARD_URL, its credential dir, a snapshot dir). */
export function landBoardEnv(stateName: string): Record<string, string> {
	return { BOARD_URL: landBoardUrl, XDG_CONFIG_HOME: join(landBoardHome, "xdg"), FLEET_BOARD_RES_STATE: join(landBoardHome, "state", stateName) };
}

let seedId = 1000;
/** Replace the project's open Board holds with `holds` ({agent, path, exclusive, remaining_seconds}). */
export function seedBoardHolds(cwd: string, holds: unknown): void {
	const channel = boardChannel(realpathSync(cwd));
	const rows = (Array.isArray(holds) ? holds : []).map((raw) => {
		const hold = raw as { agent: string; path: string; exclusive?: boolean; remaining_seconds?: number; reads?: number };
		return { id: seedId++, reads: hold.reads, path: hold.path, holder: hold.agent, exclusive: hold.exclusive !== false, until: Date.now() + (hold.remaining_seconds ?? 3600) * 1000 };
	});
	writeFileSync(join(landBoardSeeds, boardChannelFileKey(channel) + ".json"), JSON.stringify(rows));
}

export type Fixture = { work: string; fakeBin: string };


export type CommandOptions = {
	agent?: string;
	claimed?: string;
	amDir: string;
	reservationMode?: string;
	gitEnv?: NodeJS.ProcessEnv;
	tmuxPane?: string | null;
	ternPane?: string;
	ternAgent?: string;
	herdrEnv?: string;
	herdrPaneId?: string;
	registeredHerdrPane?: string;
	herdrAgent?: string;
	expectedAmProject?: string;
	subcommand?: string;
	timeoutMs?: number;
	/** PRBRANCH1: the fixture's pull-request CI scope. Absent declares `not-applicable` (an isolated local
	 * bare remote); `null` removes the declaration so the gate reads the origin itself. */
	prCiScope?: string | null;
};

export function commandEnvironment(cwd: string, holds: unknown, options: CommandOptions): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.GIT_INDEX_FILE;
	Object.assign(env, options.gitEnv);
	env.PATH = `${options.amDir}:${env.PATH ?? "/usr/bin:/bin"}`;
	env.FULL_SUITE_VERDICT_CACHE_DIR = join(cwd, "var", "agent-tmp", "full-suite-verdicts");
	env.OMP_KIT_SCRATCH_ROOTS = landScratchRoot;
	// PRBRANCH1 (J-2026-12-11-34): these fixtures push to an isolated local bare remote that no pull request
	// can carry, so the fixture declares that scope here rather than the gate refusing before the behaviour
	// under test. The seam is ignored on a GitHub origin, so it can never waive a real repository, and the
	// dedicated pr-ci-gate cases set OMP_KIT_GH to exercise the refusals.
	if (options.prCiScope === undefined) env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
	else if (options.prCiScope === null) delete env.OMP_KIT_PR_CI_SCOPE;
	else env.OMP_KIT_PR_CI_SCOPE = options.prCiScope;
	// HOSTEDRED1: these fixtures land, so they admit disk and take the fleet lock. Both read ambient
	// host state by default (the volume's free space, the shared lock dir under $HOME), which passes on a
	// roomy dev machine and refuses on a nearly-full hosted runner. Control both readings the way
	// land-exact-parent.helpers already does: forced free space beside this case root, and a per-cwd
	// state home so the lock never touches the operator's dir and repeated commands in the same cwd
	// share their Board snapshot while distinct fixtures stay disjoint. Explicit values (a forced-low-free
	// case, a lock-contention case) still win via ??=.
	const cwdKey = createHash("sha256").update(realpathSync(cwd)).digest("hex").slice(0, 16);
	for (const [key, value] of Object.entries(fixtureDiskObservation(cwd))) env[key] ??= value;
	// Isolate HOME and XDG_STATE_HOME from the runner; a case's explicit value wins, the runner's inherited value never does.
	if (env.HOME === undefined || env.HOME === process.env.HOME) {
		env.HOME = join(scratch, `home-${cwdKey}`);
		seedFixtureRole(env.HOME);
	}
	if (env.XDG_STATE_HOME === undefined || env.XDG_STATE_HOME === process.env.XDG_STATE_HOME) {
		env.XDG_STATE_HOME = join(scratch, `xdg-state-${cwdKey}`);
	}

	if (options.tmuxPane === null) delete env.TMUX_PANE;
	else env.TMUX_PANE = options.tmuxPane ?? "%60";
	env.AGENT_NAME = options.claimed ?? "DarkFern";
	env.FAKE_AGENT = options.agent ?? "DarkFern";
	delete env.TERN_PANE;
	delete env.HERDR_ENV;
	delete env.HERDR_PANE_ID;
	if (options.ternPane !== undefined) env.TERN_PANE = options.ternPane;
	if (options.herdrEnv !== undefined) env.HERDR_ENV = options.herdrEnv;
	if (options.herdrPaneId !== undefined) env.HERDR_PANE_ID = options.herdrPaneId;
	if (options.ternAgent !== undefined) env.FAKE_TERN_AGENT = options.ternAgent;
	// land passes `git rev-parse --show-toplevel`, which is a realpath: under a symlinked temp root (/tmp ->
	// /private/tmp, the default when TMPDIR is unset) a plain cwd never matched and every land read OWNER_UNKNOWN.
	env.FAKE_AM_PROJECT = options.expectedAmProject ?? realpathSync(cwd);
	env.FAKE_TERN_PANE = options.ternPane ?? "";
	env.FAKE_HERDR_PANE = options.registeredHerdrPane ?? options.herdrPaneId ?? "";
	env.FAKE_HERDR_AGENT = options.herdrAgent ?? options.agent ?? "DarkFern";
	env.FAKE_HOLDS_JSON = JSON.stringify(holds);
	env.FAKE_AM_MODE = options.reservationMode ?? "ok";
	seedBoardHolds(cwd, holds);
	env.BOARD_URL = options.reservationMode === "unavailable" ? "http://127.0.0.1:1/api/board" : landBoardUrl;
	env.XDG_CONFIG_HOME = join(landBoardHome, "xdg");
	env.FLEET_BOARD_RES_STATE = join(landBoardHome, "state", cwdKey);
	return env;
}

/** One land command's own deadline (command() below). A test's cap never cuts it off first. */
export const LAND_COMMAND_DEADLINE_MS = 30_000;

export function command(cwd: string, args: string[], holds: unknown, options: CommandOptions) {
	const env = commandEnvironment(cwd, holds, options);
	const result = runFixture(["bun", cliPath, options.subcommand ?? "land", ...args, "--json"], {
		cwd, env: stringEnvironment(env), floor_s: (options.timeoutMs ?? LAND_COMMAND_DEADLINE_MS) / 1000,
	});
	const decoder = new TextDecoder();
	const stdout = decoder.decode(result.stdout);
	const stderr = decoder.decode(result.stderr);
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(stdout);
	} catch {
		throw new Error(`land command emitted invalid JSON (status ${result.rc}): ${stdout}\n${stderr}`);
	}
	return { status: result.rc === null || result.rc < 0 ? 1 : result.rc, body };
}

// GATEFLAKE1: the shared fixture primitive owns load scaling and timeout diagnostics.
// Fault delay is passed only to the planted template operation, never selected by a test name.
export const plantedSpawnSleepS = Number(process.env.OMP_KIT_TEST_SPAWN_SLEEP ?? "0");
if (!Number.isFinite(plantedSpawnSleepS) || plantedSpawnSleepS < 0)
	throw new Error(`OMP_KIT_TEST_SPAWN_SLEEP must be a non-negative number of seconds, got ${process.env.OMP_KIT_TEST_SPAWN_SLEEP}`);


// The enclosing test must not expire before one fixture command can report its own deadline.
// Explicit per-test caps remain unchanged.
export const LAND_DEFAULT_TIMEOUT_MS = Math.round(fixtureDeadlineS(Math.max(5, LAND_COMMAND_DEADLINE_MS / 1000)) * 1000);

// DEADLINETESTS1: fixture git ops measure p95 0.73 s (commit, n=30, load1 12-13), yet five full-suite
// verdicts since 2026-11-02 hit the old 10 s floor in `git commit` at load1 8.9-14.9. The floor is 20 s:
// still under the 30 s land command floor and the case default, so a hung git reports its own deadline.
const GIT_FIXTURE_FLOOR_S = 20;

// FIXTUREHERMETIC1: the operator's global init.templatedir installs a commit-msg
// verification-level gate that refuses this fixture's throwaway subjects. The template
// build passes an explicit empty templates directory, so its `init` and `clone` never
// copy operator hooks into the fixture repos every copy inherits
// (the house form: tests/pipeline/harness.ts, claude-save.test.ts). The flag stays
// unmasked on every call so a client's `git -c init.templatedir=...` wins as it always did.
const FIXTURE_TEMPLATES = join(ownedTmp("land1-git-templates").path, "empty");
mkdirSync(FIXTURE_TEMPLATES, { recursive: true });

export function git(cwd: string, args: string[], planted = false): string {
	const gitArgv = ["git", "-c", `init.templatedir=${FIXTURE_TEMPLATES}`, "-c", "core.hooksPath=/dev/null", "-c", "user.name=LAND1 test", "-c", "user.email=land1@example.invalid", ...args];
	const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" };
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] ??= value;
	const run = runFixture(gitArgv, { cwd, env, label: `git ${args[0]}`, floor_s: GIT_FIXTURE_FLOOR_S,
		planted_sleep_s: planted ? plantedSpawnSleepS : 0 });
	const decode = new TextDecoder();
	if (run.rc !== 0) throw new Error(`git ${args.join(" ")} failed (${run.rc}): ${decode.decode(run.stderr)}`);
	return decode.decode(run.stdout);
}
export function remoteHead(cwd: string): string {
	const output = git(cwd, ["ls-remote", "--refs", "origin", "refs/heads/main"]).trim();
	const [sha, ref] = output.split("\t");
	if (!sha || ref !== "refs/heads/main") throw new Error(`unexpected origin/main response: ${output}`);
	return sha;
}

export function stringEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
	const environment: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) if (value !== undefined) environment[key] = value;
	return environment;
}
export function verdictPath(work: string, tree: string, role: "base" | "main", env: NodeJS.ProcessEnv, checks?: string): string {
	const cache = env.FULL_SUITE_VERDICT_CACHE_DIR ?? join(work, "var", "agent-tmp", "full-suite-verdicts");
	const args = ["path", "--repo", work, "--cache-dir", cache, "--tree", tree, "--role", role, "--judge-root", work];
	if (checks !== undefined) args.push("--checks", checks);
	const result = runFixture(["python3", join(work, "scripts", "full-suite-verdict-store.py"), ...args],
		{ cwd: work, env: stringEnvironment(env), floor_s: 30 });
	const decoder = new TextDecoder();
	if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated)
		throw new Error(`verdict-store path failed: ${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`);
	return decoder.decode(result.stdout).trim();
}

// GATEFLAKE1 (ompkit-ll72v): every fixture is a directory copy of one Git-built template (its own bare
// origin, clone, base commit and upstream), so a fixture no longer costs seven serial git spawns.
// The 61 fixture() calls were 427 spawns; the template costs 5 once, built at module load so its
// spawns run under their own deadline and not inside one test's timeout. Each copy is a distinct
// real repository: its origin URL is rewritten to its own bare copy, the base commit is pushed, and
// the copied index needs a stat refresh (more work for land, not less).
export const templateRoot = join(scratch, "template");
export const templateBare = join(templateRoot, "origin.git");
export const templateWork = join(templateRoot, "work");
// A failed build (a TIMEOUT_UNDER_LOAD included) fails module load, where bun runs no afterAll.
try {
	mkdirSync(templateRoot);
	git(templateRoot, ["init", "--bare", "--initial-branch=main", templateBare]);
	git(templateRoot, ["clone", templateBare, templateWork], true);
	writeFileSync(join(templateWork, ".git", "config"),
		readFileSync(join(templateWork, ".git", "config"), "utf8") + "[user]\n\tname = LAND1 test\n\temail = land1@example.invalid\n");
	// land keeps its full-suite gate scratch (src/land.ts) and this file's verdict cache under var/agent-tmp/,
	// which a kit checkout never shows as untracked. The fixture repository ignores it itself, as the kit's
	// own .gitignore does, instead of borrowing the caller's global excludes: a hermetic suite HOME has none,
	// and then `git status` grew a `?? var/` line that no land change caused.
	// A bare template under an explicit empty init.templatedir has no hooks/ to clone, and fixture
	// helpers install their own hooks in the work tree and in each bare origin: both keep an empty one.
	mkdirSync(join(templateWork, ".git", "hooks"), { recursive: true });
	// PRHOOKGATE1 (ompkit-y6j5k.2.2): a checkout that carries the kit hook chain is judged by its own
	// pre-push chain. Install the exact legacy kit chain (runner + verified member set + replay helper);
	// the dedicated hook-gate cases remove it to exercise the hookless and canonical routes.
	const fixtureRunner = kitRunnerBody();
	const fixtureMembers = kitHookMemberFiles("pre-push");
	if (fixtureRunner === null || fixtureMembers === null) throw new Error("kit pre-push hooks are unavailable");
	writeFileSync(join(templateWork, ".git", "hooks", "pre-push"), fixtureRunner, { mode: 0o755 });
	mkdirSync(join(templateWork, ".git", "hooks", "hooks.d", "pre-push"), { recursive: true });
	mkdirSync(join(templateWork, ".git", "hooks", "hooks.d", "commit-msg"), { recursive: true });
	const fixtureCommitMsgMembers = kitHookMemberFiles("commit-msg");
	if (fixtureCommitMsgMembers === null) throw new Error("kit commit-msg hooks are unavailable");
	for (const member of fixtureCommitMsgMembers) {
		const dest = join(templateWork, ".git", "hooks", "hooks.d", "commit-msg", member.name);
		mkdirSync(dirname(dest), { recursive: true });
		writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
		chmodSync(dest, member.executable ? 0o755 : 0o644);
	}
	for (const member of fixtureMembers) {
		const dest = join(templateWork, ".git", "hooks", "hooks.d", "pre-push", member.name);
		writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
		chmodSync(dest, member.executable ? 0o755 : 0o644);
	}
	mkdirSync(join(templateWork, ".git", "info"), { recursive: true });
	writeFileSync(join(templateWork, ".git", "info", "exclude"), "/var/agent-tmp/\n", { flag: "a" });
	mkdirSync(join(templateWork, "var", "agent-tmp"), { recursive: true });
	writeFileSync(join(templateWork, "owned.txt"), "base owned\n");
	writeFileSync(join(templateWork, "peer.txt"), "peer baseline\n");
	writeFileSync(join(templateWork, "untouched.txt"), "untouched baseline\n");
	mkdirSync(join(templateWork, "tests", "cli"), { recursive: true });
	writeFileSync(join(templateWork, "suite-contract.txt"), "PASS\n");
	writeFileSync(join(templateWork, "tests", "cli", "land-suite.test.sh"), "#!/bin/sh\nset -eu\nif grep -Fxq SLOW suite-contract.txt; then sleep 10; fi\ngrep -Fxq PASS suite-contract.txt\n", { mode: 0o755 });
	mkdirSync(join(templateWork, "scripts"), { recursive: true });
	mkdirSync(join(templateWork, ".github"), { recursive: true });
	// The JUDGING_FILES closure of scripts/suite-metrics.py: a fixture missing one cannot run its gate.
	// JUDGECLOSURE1: derive the closure from suite-metrics.py, never a literal copy (a new judged file broke 15 cases).
	const judgingFiles = runFixture(["python3", join(repoRoot, "scripts", "suite-metrics.py"), "judging-files"], { cwd: repoRoot, floor_s: 30 });
	if (judgingFiles.rc !== 0 || judgingFiles.timed_out || judgingFiles.killed || judgingFiles.truncated || judgingFiles.total_truncated)
		throw new Error(`judging-files failed: ${new TextDecoder().decode(judgingFiles.stderr)}`);
	// Beyond the judge: the push gate and the helpers it imports.
	const gateFiles = [...new Set([...new TextDecoder().decode(judgingFiles.stdout).trim().split("\n"),
		"scripts/pre-push-gate.sh", "scripts/regexploit-gate.py", "scripts/kitlib_io.py", "scripts/kitlib_jsonl.py", "scripts/kitlib_lock.py"])];
	if (existsSync(join(repoRoot, "scripts", "gate-ci-only.tsv"))) gateFiles.push("scripts/gate-ci-only.tsv");
	for (const path of gateFiles) {
		mkdirSync(join(templateWork, path, ".."), { recursive: true });
		writeFileSync(join(templateWork, path), readFileSync(join(repoRoot, path)), { mode: path.endsWith(".sh") ? 0o755 : 0o644 });
	}
	git(templateWork, ["add", "-A"], true);
	git(templateWork, ["commit", "-m", "base [test]"], true);
	git(templateWork, ["push", "-u", "origin", "HEAD:refs/heads/main"], true);
} catch (error) {
	ownedScratch.cleanup();
	throw error;
}

export function fixture({ qualificationSuite }: { qualificationSuite?: string } = {}): Fixture {
	const id = fixtureNumber++;
	const bare = join(scratch, `origin-${id}.git`);
	const work = join(scratch, `work-${id}`);
	copyTreeSync(templateBare, bare);
	mkdirSync(join(bare, "hooks"), { recursive: true });
	copyTreeSync(templateWork, work);
	if (qualificationSuite !== undefined) {
		// Use only the selected specimen in this fixture's main-role verdict.
		unlinkSync(join(work, "tests/cli/land-suite.test.sh"));
		const body = qualificationSuite.endsWith(".sh")
			? "#!/bin/sh\nset -eu\ngrep -Fxq 'candidate owned content' owned.txt\n"
			: 'import { expect, test } from "bun:test";\nimport { readFileSync } from "node:fs";\n'
				+ 'test("qualified candidate bytes", () => expect(readFileSync("owned.txt", "utf8")).toBe("candidate owned content\\n"));\n';
		writeFileSync(join(work, qualificationSuite), body, { mode: 0o755 });
	}
	const configPath = join(work, ".git", "config");
	const config = readFileSync(configPath, "utf8");
	if (!config.includes(templateBare)) throw new Error(`template config does not name its origin ${templateBare}`);
	writeFileSync(configPath, config.replaceAll(templateBare, bare));
	const fakeBin = join(scratch, `fake-am-${id}`);
	mkdirSync(fakeBin);
	const fakeAm = join(fakeBin, "am");
	writeFileSync(fakeAm, String.raw`#!/bin/sh
case "$1 $2" in
  "agents resolve-pane")
    if [ "$FAKE_AM_MODE" = "unregistered" ] || [ "$4" != "$FAKE_AM_PROJECT" ]; then exit 1; fi
    case "$6" in
      tern:*) [ "$6" = "tern:$FAKE_TERN_PANE" ] || exit 1; agent="$FAKE_TERN_AGENT" ;;
      herdr:*) [ "$6" = "herdr:$FAKE_HERDR_PANE" ] || exit 1; agent="$FAKE_HERDR_AGENT" ;;
      *) agent="$FAKE_AGENT" ;;
    esac
    if [ "$FAKE_AM_MODE" = "ambiguous" ]; then printf '{"agent_name":["%s","OtherAgent"]}\n' "$agent"; exit 0; fi
    if [ -z "$agent" ]; then agent="$FAKE_AGENT"; fi
    printf '{"agent_name":"%s"}\n' "$agent" ;;
  "robot reservations")
    case "$FAKE_AM_MODE" in
      unavailable) exit 7 ;;
      unreadable) printf 'not-json\n' ;;
      stale) printf '{"my_reservations":%s,"reservation_read_attestation":{"state":"stale","database_matches_server":true,"storage_root_matches_server":true}}\n' "$FAKE_HOLDS_JSON" ;;
      database-mismatch) printf '{"my_reservations":%s,"reservation_read_attestation":{"state":"current","database_matches_server":false,"storage_root_matches_server":true}}\n' "$FAKE_HOLDS_JSON" ;;
      storage-mismatch) printf '{"my_reservations":%s,"reservation_read_attestation":{"state":"current","database_matches_server":true,"storage_root_matches_server":false}}\n' "$FAKE_HOLDS_JSON" ;;
      *) printf '{"my_reservations":%s,"reservation_read_attestation":{"state":"current","database_matches_server":true,"storage_root_matches_server":true}}\n' "$FAKE_HOLDS_JSON" ;;
    esac ;;
  *) exit 2 ;;
esac
`);
	chmodSync(fakeAm, 0o755);
	return { work, fakeBin };
}

export function landArgs(...paths: string[]): string[] {
	return [...paths.flatMap((path) => ["--paths", path]), "--message", "feat(land): publish reserved fixture [test]", "--apply", "--yes"];
}

export function responseCode(body: Record<string, unknown>): string | undefined {
	const errors = body.errors;
	if (!Array.isArray(errors) || errors.length === 0) return undefined;
	const first = errors[0];
	return first !== null && typeof first === "object" && "code" in first && typeof first.code === "string" ? first.code : undefined;
}

export function registerPushCheck(work: string, body: string): string {
	mkdirSync(join(work, ".omp"), { recursive: true });
	const path = join(work, ".omp", "push-check");
	writeFileSync(path, body, { mode: 0o755 });
	git(work, ["add", "--", ".omp/push-check"]);
	git(work, ["commit", "-m", "register push check [test]"]);
	git(work, ["push", "origin", "HEAD:refs/heads/main"]);
	return createHash("sha256").update(body).digest("hex");
}


/** Selected-hunk patch mode (ompkit-rhy9.8): caller patch, peer advance, stale checkout. */
export const SERVICE_BASE = Array.from({ length: 30 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`).join("\n") + "\n";

export function numberedLines(from: number, to: number): string[] {
	const out: string[] = [];
	for (let i = from; i <= to; i++) out.push(`line${String(i).padStart(2, "0")}`);
	return out;
}

export function writeServiceLines(work: string, mutate: (lines: string[]) => void): void {
	const lines = readFileSync(join(work, "service.txt"), "utf8").split("\n");
	mutate(lines);
	writeFileSync(join(work, "service.txt"), lines.join("\n"));
}

export type HunkSetup = { work: string; fakeBin: string; bare: string; base: string; caller: string; patch: string; checkContent: string; checkAdded: string };

export function hunkSetup(peer: "shift" | "conflict" | "none"): HunkSetup {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	const checkContent = join(scratch, `patch-check-content-${fixtureNumber}.txt`);
	const checkAdded = join(scratch, `patch-check-added-${fixtureNumber}.txt`);
	registerPushCheck(work, [
		"#!/bin/bash",
		"set -eu",
		'git -C "$OMP_LAND_REPOSITORY" show "$OMP_LAND_CANDIDATE_SHA:service.txt" > "$OMP_LAND_CHECK_CONTENT_FILE"',
		'git -C "$OMP_LAND_REPOSITORY" show "$OMP_LAND_CANDIDATE_SHA:feature/added.txt" > "$OMP_LAND_CHECK_ADDED_FILE"',
		"exit 0",
	].join("\n") + "\n");
	writeFileSync(join(work, "service.txt"), SERVICE_BASE);
	git(work, ["add", "service.txt"]);
	git(work, ["commit", "-m", "service base [test]"]);
	git(work, ["push", "origin", "HEAD:refs/heads/main"]);
	const base = remoteHead(work);
	const caller = join(scratch, `caller-${fixtureNumber}`);
	// --no-hardlinks: a local clone hardlinks object files and verifies them;
	// that verification fails on checkouts whose filesystem does not preserve
	// hardlink identity (ovnfs), breaking every export-tree run. Copying is
	// slower but identical and hermetic.
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", bare, caller]);
	git(caller, ["config", "user.name", "caller"]);
	git(caller, ["config", "user.email", "caller@example.invalid"]);
	if (peer !== "none") {
		const peerDir = join(scratch, `peer-${fixtureNumber}`);
		git(scratch, ["clone", "--no-hardlinks", "--branch", "main", bare, peerDir]);
		git(peerDir, ["config", "user.name", "peer"]);
		git(peerDir, ["config", "user.email", "peer@example.invalid"]);
		writeServiceLines(peerDir, (lines) => {
			lines.unshift("peer header 1", "peer header 2", "peer header 3");
			if (peer === "shift") {
				lines[19] = "peer changed line17";
				lines[23] = "peer changed region";
			} else {
				lines[10] = "peer other A11"; lines[11] = "peer other A12"; lines[12] = "peer other A13"; lines[13] = "peer other A14"; lines[14] = "peer other A15";
			}
		});
		git(peerDir, ["add", "service.txt"]);
		git(peerDir, ["commit", "-m", "peer advance [test]"]);
		git(peerDir, ["push", "origin", "HEAD:refs/heads/main"]);
	}
	writeServiceLines(caller, (lines) => {
		lines[10] = "caller new A11"; lines[11] = "caller new A12"; lines[12] = "caller new A13"; lines[13] = "caller new A14"; lines[14] = "caller new A15";
	});
	mkdirSync(join(caller, "feature"), { recursive: true });
	writeFileSync(join(caller, "feature", "added.txt"), "caller added file\n");
	git(caller, ["add", "service.txt", join("feature", "added.txt")]);
	git(caller, ["commit", "-m", "caller selection [test]"]);
	const patch = join(scratch, `caller-${fixtureNumber}.patch`);
	writeFileSync(patch, git(caller, ["diff", base, "HEAD"]));
	return { work, fakeBin, bare, base, caller, patch, checkContent, checkAdded };
}

export function patchHold(): unknown[] {
	return [
		{ agent: "DarkFern", path: "service.txt", exclusive: true, remaining_seconds: 3600 },
		{ agent: "DarkFern", path: "feature/added.txt", exclusive: true, remaining_seconds: 3600 },
	];
}

export const EXPECTED_SERVICE = ["peer header 1", "peer header 2", "peer header 3", ...numberedLines(1, 10),
	"caller new A11", "caller new A12", "caller new A13", "caller new A14", "caller new A15",
	"line16", "peer changed line17", "line18", "line19", "line20", "peer changed region", ...numberedLines(22, 30)].join("\n") + "\n";


/** Actual-parent publication qualification (ompkit-rhy9.10): the candidate is
 * qualified against its real construction parent, never a dispatch seed. */

export function actualParentSetup(): { work: string; fakeBin: string; seed: string; parent: string } {
	const { work, fakeBin } = fixture();
	const seed = remoteHead(work);
	const origin = git(work, ["remote", "get-url", "origin"]).trim();
	const peerDir = join(scratch, `actual-parent-peer-${fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", origin, peerDir]);
	git(peerDir, ["config", "user.name", "actual-parent peer"]);
	git(peerDir, ["config", "user.email", "actual-parent-peer@example.invalid"]);
	writeFileSync(join(peerDir, "owned.txt"), "actual parent bytes\n");
	git(peerDir, ["add", "--", "owned.txt"]);
	git(peerDir, ["commit", "-m", "actual parent advances owned bytes [test]"]);
	git(peerDir, ["push", "origin", "HEAD:refs/heads/main"]);
	const parent = remoteHead(work);
	expect(parent).not.toBe(seed);
	git(work, ["fetch", "origin"]);
	git(work, ["merge", "--ff-only", "origin/main"]);
	expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(parent);
	return { work, fakeBin, seed, parent };
}
