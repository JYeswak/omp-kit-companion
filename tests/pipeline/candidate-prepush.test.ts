/**
 * candidate-prepush (PUSHCHECK1 ompkit-huwrf): a wip branch is a review candidate, not a landing.
 * A failed or missing local fast gate is recorded as a PR note and never stops the push; hosted CI
 * on the exact commit is the pre-land gate.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as PrModule from "../../src/pr.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";

const { prOpenCommand } = (await import(
	process.env["CONVEYOR_PARENT_MODULE"] ?? "../../src/pr.ts"
)) as Partial<typeof PrModule> & Pick<typeof PrModule, "prOpenCommand">;

const ENV_KEYS = [
	"AGENT_NAME", "OMP_KIT_GH", "OMP_KIT_PR_CI_SCOPE", "PIPELINE_BR", "FAKE_BR_DIR", "BR_LOG",
	"HOOK_LOG", "FIXTURE_GATE_MODE", "GIT_CEILING_DIRECTORIES", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM",
	"HOME", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
];
const decoder = new TextDecoder();

type Fixture = {
	work: string;
	bare: string;
	ghLog: string;
	brLog: string;
	hookLog: string;
};

function git(cwd: string, args: string[]): string {
	const result = runFixture(["git", "-C", cwd, ...args], { cwd, floor_s: 30 });
	if (result.rc !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${decoder.decode(result.stderr)}`);
	return decoder.decode(result.stdout).trim();
}

function linesOf(count: number): string {
	return `${Array.from({ length: count }, (_, index) => `export const line${String(index)} = ${String(index)};`).join("\n")}\n`;
}

function open(work: string) {
	const flags = new Map<string, string | true>([["--bead", "ompkit-lvx48z.8"], ["--repo", work]]);
	return prOpenCommand({ command: undefined as never, flags, json: true, robot: false } as never);
}

async function withRepo(mode: string, candidateLines: number, run: (fixture: Fixture) => Promise<void>): Promise<void> {
	const scratch = ownedTmp("candidate-prepush", { bead: "ompkit-lvx48z.8" });
	const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
	try {
		const work = join(scratch.path, "work");
		const bare = join(scratch.path, "bare.git");
		const bin = join(scratch.path, "bin");
		mkdirSync(join(work, "src"), { recursive: true });
		mkdirSync(join(work, "scripts"), { recursive: true });
		mkdirSync(join(work, ".beads"), { recursive: true });
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(work, ".beads", "beads.db"), "");
		writeFileSync(join(work, "src", "over.ts"), linesOf(800));
		for (const modulePath of ["build-manifest.sh", "ttsr-harness.ts", "affected-tests.ts", "check-staged-module-size.sh", "module-size-check.ts"]) writeFileSync(join(work, "scripts", modulePath), "");
		writeFileSync(join(work, "scripts", "fresh-gate.sh"), [
			"#!/bin/sh",
			"commit=",
			"while [ $# -gt 0 ]; do",
			"  case \"$1\" in",
			"    --commit) commit=$2; shift 2 ;;",
			"    --base) shift 2 ;;",
			"    *) shift ;;",
			"  esac",
			"done",
			"case \"${FIXTURE_GATE_MODE:-green}\" in",
			"  green) printf 'FRESH-GATE: GREEN commit=%s\\n' \"$commit\" ;;",
			"  overcap) n=$(awk 'END{print NR}' src/over.ts); if [ \"$n\" -gt 800 ]; then printf 'FRESH-GATE: RED commit=%s: src/over.ts exceeds 800 lines\\n' \"$commit\" >&2; exit 1; fi; printf 'FRESH-GATE: GREEN commit=%s\\n' \"$commit\" ;;",
			"  unjudged) printf 'FRESH-GATE: UNJUDGED commit=%s: no failing test named\\n' \"$commit\" >&2; exit 1 ;;",
			"  noverdict) printf 'gate finished without a verdict\\n'; exit 0 ;;",
			"  malformed) printf 'FRESH-GATE: GREEN commit=0000000000000000000000000000000000000000\\n' ;;",
			"  unavailable) printf 'gate crashed\\n' >&2; exit 3 ;;",
			"  *) printf 'unknown fixture gate mode\\n' >&2; exit 99 ;;",
			"esac",
		].join("\n") + "\n");
		chmodSync(join(work, "scripts", "fresh-gate.sh"), 0o755);
		git(scratch.path, ["init", "-q", "--bare", bare]);
		git(work, ["init", "-q", "-b", "main"]);
		git(work, ["config", "user.email", "fixture@example.invalid"]);
		git(work, ["config", "user.name", "fixture"]);
		git(work, ["add", "-A"]);
		git(work, ["commit", "-q", "-m", "seed base [test]"]);
		git(work, ["remote", "add", "origin", bare]);
		git(work, ["push", "-q", "origin", "main"]);
		writeFileSync(join(work, "src", "over.ts"), linesOf(candidateLines));
		git(work, ["add", "src/over.ts"]);
		git(work, ["commit", "-q", "-m", "candidate over-cap [test]"]);
		// This hook is green: only the exact-HEAD proof added by pr open can stop the push.
		const hookLog = join(scratch.path, "hook.log");
		mkdirSync(join(work, ".git", "hooks"), { recursive: true });
		writeFileSync(join(work, ".git", "hooks", "40-omp-kit-fixture"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		const hook = join(work, ".git", "hooks", "pre-push");
		writeFileSync(hook, `#!/bin/sh\nprintf 'hook\\n' >> '${hookLog}'\nexit 0\n`, { mode: 0o755 });
		chmodSync(hook, 0o755);
		const ghLog = join(scratch.path, "gh.log");
		const gh = join(bin, "gh");
		writeFileSync(gh, [
			"#!/bin/sh",
			`printf '%s\\n' "$*" >> '${ghLog}'`,
			"if [ \"$1 $2\" = \"pr list\" ]; then printf '[]\\n'; exit 0; fi",
			"if [ \"$1 $2\" = \"pr create\" ]; then printf 'https://github.com/example/repo/pull/7\\n'; exit 0; fi",
			"if [ \"$1 $2\" = \"pr edit\" ]; then exit 0; fi",
			"exit 0",
		].join("\n") + "\n");
		chmodSync(gh, 0o755);
		const brLog = join(scratch.path, "br.log");
		const br = join(bin, "br");
		writeFileSync(br, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${brLog}'\nexit 1\n`);
		chmodSync(br, 0o755);
		for (const key of ENV_KEYS) delete process.env[key];
		process.env.AGENT_NAME = "DarkFern";
		process.env.OMP_KIT_GH = gh;
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		process.env.PIPELINE_BR = br;
		process.env.FAKE_BR_DIR = bin;
		process.env.BR_LOG = brLog;
		process.env.HOOK_LOG = hookLog;
		process.env.FIXTURE_GATE_MODE = mode;
		process.env.GIT_CEILING_DIRECTORIES = scratch.path;
		process.env.GIT_CONFIG_GLOBAL = "/dev/null";
		process.env.GIT_CONFIG_NOSYSTEM = "1";
		process.env.HOME = scratch.path;
		await run({ work, bare, ghLog, brLog, hookLog });
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		scratch.cleanup();
	}
}

function wipRefs(bare: string): string {
	return git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]);
}

test("conveyor candidate_prepush CONTROL", async () => {
	await withRepo("overcap", 801, async ({ work, bare, ghLog }) => {
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		expect(wipRefs(bare)).toContain("refs/heads/wip/");
		expect(existsSync(ghLog)).toBe(true);
		expect(readFileSync(ghLog, "utf8")).toContain("fast gate");
	});
	await withRepo("green", 801, async ({ work, bare, ghLog }) => {
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		expect(wipRefs(bare)).toContain("refs/heads/wip/");
		expect(existsSync(ghLog)).toBe(true);
	});
}, fixtureDeadlineS(90) * 1000);

test("conveyor candidate_prepush P_U13", async () => {
	await withRepo("noverdict", 801, async ({ work, bare, ghLog }) => {
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		expect(wipRefs(bare)).toContain("refs/heads/wip/");
		expect(readFileSync(ghLog, "utf8")).toContain("Notes:");
	});
}, fixtureDeadlineS(90) * 1000);

test("conveyor candidate_prepush PRGATEMULTI a failed fast gate is a note, not a refusal", async () => {
	await withRepo("overcap", 801, async ({ work, ghLog }) => {
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		expect(readFileSync(ghLog, "utf8")).toContain("fast gate");
	});
}, fixtureDeadlineS(90) * 1000);

test("conveyor candidate_prepush P_U25", async () => {
	await withRepo("malformed", 801, async ({ work, bare, ghLog }) => {
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		expect(wipRefs(bare)).toContain("refs/heads/wip/");
		expect(readFileSync(ghLog, "utf8")).toContain("Notes:");
	});
}, fixtureDeadlineS(90) * 1000);

test("conveyor candidate_prepush P_U28", async () => {
	await withRepo("overcap", 801, async ({ work, bare, ghLog }) => {
		const result = await open(work);
		if (result.code !== 0 || wipRefs(bare) === "" || !existsSync(ghLog)) {
			process.stderr.write("not ok P_U28\n");
			throw new Error("a candidate with a failing fast gate was not published to its wip branch");
		}
		expect(result.code).toBe(0);
		expect(wipRefs(bare)).toContain("refs/heads/wip/");
		expect(existsSync(ghLog)).toBe(true);
	});
}, fixtureDeadlineS(90) * 1000);
