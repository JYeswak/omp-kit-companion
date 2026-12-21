/**
 * pr-bind: C07 native exact PR acknowledgement (ORACLES_CONVEYOR_v6.md section pr-open).
 * Before the writer retries, classify red affected hooks, reparent, remote denial, missing PR
 * binding, missing numbered identity, wrong head, stale review and exhausted hosted budget.
 * Red hooks stop before the PR, only a stale base admits a bound retest, a swapped head after
 * a vote or on the same number is refused, and a hosted budget hold never fans out or
 * downgrades to a retry/bypass. The parent lacks prOpenAck, so P_F04 names that absence.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as PrModule from "../../src/pr.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";

const { prOpenCommand, prOpenAck } = (await import(
	process.env["CONVEYOR_PARENT_MODULE"] ?? "../../src/pr.ts"
)) as Partial<typeof PrModule> & Pick<typeof PrModule, "prOpenCommand">;
const classify = prOpenAck as typeof PrModule.prOpenAck | undefined;

const ENV_KEYS = [
	"AGENT_NAME", "OMP_KIT_GH", "OMP_KIT_PR_CI_SCOPE", "PIPELINE_BR", "PR_BIND_MODE",
	"GIT_CEILING_DIRECTORIES", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "HOME",
	"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
];
const decoder = new TextDecoder();
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const base: PrModule.PrOpenAckInput = { candidate: SHA_A, number: 7, head: SHA_A, hooks: "green" };

function verdict(input: PrModule.PrOpenAckInput): PrModule.PrOpenAck {
	if (typeof classify !== "function") throw new Error("the native PR acknowledgement classifier is absent");
	return classify(input);
}

type Fixture = { work: string; bare: string; ghLog: string };

function git(cwd: string, args: string[]): string {
	const result = runFixture(["git", "-C", cwd, ...args], { cwd, floor_s: 30 });
	if (result.rc !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${decoder.decode(result.stderr)}`);
	return decoder.decode(result.stdout).trim();
}

function open(work: string) {
	const flags = new Map<string, string | true>([["--bead", "ompkit-lvx48z.9"], ["--repo", work]]);
	return prOpenCommand({ command: undefined as never, flags, json: true, robot: false } as never);
}

async function withRepo(mode: "lost-ack" | "budget" | "http-500", run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const scratch = ownedTmp("pr-bind", { bead: "ompkit-lvx48z.9" });
	const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
	try {
		const work = join(scratch.path, "work");
		const bare = join(scratch.path, "bare.git");
		const bin = join(scratch.path, "bin");
		mkdirSync(work, { recursive: true });
		mkdirSync(bin, { recursive: true });
		git(scratch.path, ["init", "-q", "--bare", bare]);
		git(work, ["init", "-q", "-b", "main"]);
		git(work, ["config", "user.email", "fixture@example.invalid"]);
		git(work, ["config", "user.name", "fixture"]);
		writeFileSync(join(work, "seed.txt"), "seed\n");
		git(work, ["add", "-A"]);
		git(work, ["commit", "-q", "-m", "seed base [test]"]);
		git(work, ["remote", "add", "origin", bare]);
		git(work, ["push", "-q", "origin", "main"]);
		writeFileSync(join(work, "candidate.txt"), "candidate\n");
		git(work, ["add", "candidate.txt"]);
		git(work, ["commit", "-q", "-m", "candidate change [test]"]);
		mkdirSync(join(work, ".git", "hooks"), { recursive: true });
		writeFileSync(join(work, ".git", "hooks", "40-omp-kit-fixture"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		const hook = join(work, ".git", "hooks", "pre-push");
		writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		chmodSync(hook, 0o755);
		const ghLog = join(scratch.path, "gh.log");
		const gh = join(bin, "gh");
		writeFileSync(gh, [
			"#!/bin/sh",
			`printf '%s\\n' "$*" >> '${ghLog}'`,
			"if [ \"$1 $2\" = \"pr list\" ]; then",
			`  case "$*" in *"--state all"*) sha=$(git -C '${work}' rev-parse HEAD); printf '[{"number":7,"url":"https://github.com/example/repo/pull/7","headRefOid":"%s"}]\\n' "$sha"; exit 0 ;; esac`,
			"  printf '[]\\n'; exit 0",
			"fi",
			"if [ \"$1 $2\" = \"pr create\" ]; then",
			"  case \"${PR_BIND_MODE:-}\" in",
			"    budget) printf 'The job was not started because your spending limit needs to be increased\\n' >&2; exit 1 ;;",
			"    http-500) printf 'HTTP 500: server error\\n' >&2; exit 1 ;;",
			"    lost-ack) exit 0 ;;",
			"  esac",
			"  printf 'https://github.com/example/repo/pull/7\\n'; exit 0",
			"fi",
			"if [ \"$1 $2\" = \"pr edit\" ]; then exit 0; fi",
			"exit 0",
		].join("\n") + "\n");
		chmodSync(gh, 0o755);
		for (const key of ENV_KEYS) delete process.env[key];
		process.env.AGENT_NAME = "DarkFern";
		process.env.OMP_KIT_GH = gh;
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		process.env.PR_BIND_MODE = mode;
		process.env.GIT_CEILING_DIRECTORIES = scratch.path;
		process.env.GIT_CONFIG_GLOBAL = "/dev/null";
		process.env.GIT_CONFIG_NOSYSTEM = "1";
		process.env.HOME = scratch.path;
		await run({ work, bare, ghLog });
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		scratch.cleanup();
	}
}

test("conveyor pr_open CONTROL", async () => {
	expect(verdict(base)).toEqual({ action: "accept", number: 7 });
	expect(verdict({ ...base, hooks: "red" })).toEqual({ action: "refuse", reason: "red-affected-hooks" });
	expect(verdict({ ...base, hooks: "unavailable" })).toEqual({ action: "refuse", reason: "hook-unavailable" });
	expect(verdict({ ...base, remote: "denied" })).toEqual({ action: "refuse", reason: "remote-denial" });
	expect(verdict({ ...base, reparent: true })).toEqual({ action: "refuse", reason: "reparent" });
	expect(verdict({ ...base, binding: "missing" })).toEqual({ action: "refuse", reason: "missing-binding" });
	expect(verdict({ ...base, number: null })).toEqual({ action: "refuse", reason: "missing-identity" });
	expect(verdict({ ...base, head: SHA_B })).toEqual({ action: "refuse", reason: "wrong-head" });
	expect(verdict({ ...base, reviewHead: SHA_A })).toEqual({ action: "accept", number: 7 });
	await withRepo("lost-ack", async ({ work, bare, ghLog }) => {
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		expect(result.data.pr).toMatchObject({ number: 7 });
		const calls = readFileSync(ghLog, "utf8").trim().split("\n");
		expect(calls.filter((line) => line.startsWith("pr create "))).toHaveLength(1);
		expect(calls.filter((line) => line.startsWith("pr edit "))).toHaveLength(0);
		expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"])).toBe("refs/heads/wip/darkfern/ompkit-lvx48z.9");
	});
}, fixtureDeadlineS(90) * 1000);

test("conveyor pr_open P_F04", async () => {
	if (typeof classify !== "function") {
		process.stderr.write("not ok P_F04\n");
		throw new Error("the native PR acknowledgement classifier is absent");
	}
	// Red affected hooks stop before the PR; hook absence is unavailable, never red or a create.
	expect(verdict({ ...base, hooks: "red" })).toEqual({ action: "refuse", reason: "red-affected-hooks" });
	expect(verdict({ ...base, hooks: "unavailable" })).toEqual({ action: "refuse", reason: "hook-unavailable" });
	// Only a stale base admits a bound retest; a missing binding refuses and a fresh base runs normally.
	expect(verdict({ ...base, ancestor: "stale", binding: "bound" })).toEqual({ action: "retest", base: "stale" });
	expect(verdict({ ...base, ancestor: "stale", binding: "missing" })).toEqual({ action: "refuse", reason: "missing-binding" });
	expect(verdict({ ...base, ancestor: "fresh" })).toEqual({ action: "accept", number: 7 });
	// Transport 500 asks for a retry that reads the exact head first; missing numbered identity refuses.
	expect(verdict({ ...base, remote: "http-500" })).toEqual({ action: "retry", reason: "transport-500", readHeadBeforeRetry: true });
	expect(verdict({ ...base, number: null })).toEqual({ action: "refuse", reason: "missing-identity" });
	expect(verdict({ ...base, reparent: true })).toEqual({ action: "refuse", reason: "reparent" });
	await withRepo("http-500", async ({ work, ghLog }) => {
		const result = await open(work);
		expect(result.code).toBe(2);
		expect(result.errors?.[0]?.code).toBe("PR_TRANSPORT_RETRY");
		const calls = readFileSync(ghLog, "utf8").trim().split("\n");
		expect(calls.filter((line) => line.startsWith("pr create "))).toHaveLength(1);
		expect(calls.filter((line) => line.startsWith("pr edit "))).toHaveLength(0);
	});
}, fixtureDeadlineS(90) * 1000);

test("conveyor pr_open P_U09", async () => {
	// Swap the head after the vote: the recorded reviewer sha no longer names the candidate.
	expect(verdict({ ...base, candidate: SHA_B, head: SHA_B, number: 9, reviewHead: SHA_A })).toEqual({ action: "refuse", reason: "stale-review" });
	// A stale vote blocks even a stale-base retest, so nothing advances toward land.
	expect(verdict({ ...base, candidate: SHA_B, head: SHA_B, number: 9, ancestor: "stale", binding: "bound", reviewHead: SHA_A })).toEqual({ action: "refuse", reason: "stale-review" });
	// The vote bound to the exact candidate still accepts; no vote is not a stale vote.
	expect(verdict({ ...base, candidate: SHA_B, head: SHA_B, number: 9, reviewHead: SHA_B })).toEqual({ action: "accept", number: 9 });
	expect(verdict({ ...base, reviewHead: null })).toEqual({ action: "accept", number: 7 });
});

test("conveyor pr_open P_U21", async () => {
	// A different head on the same number is not accepted, even when the number is bound.
	expect(verdict({ ...base, number: 12, head: SHA_B })).toEqual({ action: "refuse", reason: "wrong-head" });
	expect(verdict({ ...base, number: 12, head: null })).toEqual({ action: "refuse", reason: "wrong-head" });
	// The exact head on the same number accepts; a missing numbered identity refuses instead.
	expect(verdict({ ...base, number: 12, head: SHA_A })).toEqual({ action: "accept", number: 12 });
	expect(verdict({ ...base, number: null, head: SHA_A })).toEqual({ action: "refuse", reason: "missing-identity" });
});

test("conveyor pr_open P_H40", async () => {
	const hold = { action: "hold", reason: "hosted-budget-exhausted", create: false, routePromotion: false } as const;
	// Exhausted hosted minutes hold on a green candidate, never retry or bypass even with a 500/denial.
	expect(verdict({ ...base, hosted: "exhausted" })).toEqual(hold);
	expect(verdict({ ...base, hosted: "exhausted", remote: "http-500" })).toEqual(hold);
	expect(verdict({ ...base, hosted: "exhausted", remote: "denied" })).toEqual(hold);
	// Waiting on the same exhausted observation does not advance state.
	expect(verdict({ ...base, hosted: "exhausted" })).toEqual(verdict({ ...base, hosted: "exhausted" }));
	// Neighbor control: budget available accepts normally.
	expect(verdict({ ...base, hosted: "available" })).toEqual({ action: "accept", number: 7 });
	await withRepo("budget", async ({ work, ghLog }) => {
		const result = await open(work);
		expect(result.code).toBe(2);
		expect(result.errors?.[0]?.code).toBe("PR_HOSTED_BUDGET_EXHAUSTED");
		expect(result.data.ack).toBe("hold");
		const calls = readFileSync(ghLog, "utf8").trim().split("\n");
		expect(calls.filter((line) => line.startsWith("pr create "))).toHaveLength(1);
		expect(calls.filter((line) => line.startsWith("pr edit "))).toHaveLength(0);
	});
}, fixtureDeadlineS(90) * 1000);
