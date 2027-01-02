/**
 * CLAIMWITNESS1 (ompkit-jxgpxy): claim/preflight runs each planted [build] witness against the
 * current parent tree with the verify judge. A witness that fails by assertion at the parent is
 * admitted; module-load-only, parent-passing, and no-output witnesses are refused by name.
 *
 * The module under test arrives via PREFLIGHT_MODULE so plant-parent can point at the parent
 * commit's copy.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { preflightBead as PreflightBead } from "../../src/preflight.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const { preflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts") as { preflightBead: typeof PreflightBead };
const scratch = ownedTmp("claim-witness-test");
const base = scratch.path;
afterAll(() => scratch.cleanup());
const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } as Record<string, string>;

async function git(cwd: string, args: string[]): Promise<void> {
	const result = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", "-c", "init.defaultBranch=main", ...args], {
		cwd, deadline_s: fixtureDeadlineS(60), env, max_output_bytes: 1024 * 1024,
	});
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${result.rc}: ${new TextDecoder().decode(result.stderr).slice(0, 300)}`);
}

async function repoWith(name: string, files: Record<string, string>): Promise<string> {
	const dir = join(base, name);
	mkdirSync(dir, { recursive: true });
	await git(dir, ["init", "-q"]);
	for (const [file, contents] of Object.entries(files)) {
		mkdirSync(join(dir, file, ".."), { recursive: true });
		writeFileSync(join(dir, file), contents);
	}
	await git(dir, ["add", "-A"]);
	await git(dir, ["commit", "-qm", "parent tree fixture"]);
	return dir;
}

async function claim(repo: string, acceptance: string, id = "kit-witness", labels: string[] = []) {
	const bead = {
		id, status: "open", assignee: null, updated_at: "2027-01-01T00:00:00Z", labels,
		acceptance_criteria: acceptance, description: "GOAL: x", comments: [] as unknown[],
	};
	const read = async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [bead];
		if (args[0] === "dep") return [];
		if (args[0] === "list") return [];
		return [];
	};
	return preflightBead("claim", repo, id, { actor: "Claimer", env, read });
}

const NOTICE_REMEDY = "Your test must fail by an assertion at the parent. If it imports a file that only your change creates, it can't be judged and the close will stop.";
const witnessGate = (envResult: { findings: { gate: string; code: string; detail: string; remedy: string; blocking: boolean }[] }) => envResult.findings.filter(finding => finding.gate === "claim-witness");

test("CLAIMWITNESS1 claim admits a planted witness that fails by assertion at the parent tree", async () => {
	const repo = await repoWith("valid-assertion", {
		"src/feature.ts": "export const enabled = false;\n",
		"tests/feature.test.ts": [
			'import { expect, test } from "bun:test";',
			'import { enabled } from "../src/feature.ts";',
			'test("new behavior", () => { expect(enabled).toBe(true); });',
			"",
		].join("\n"),
	});
	const acceptance = "- [ ] [a] [build] planted: new behavior enabled `bun test ./tests/feature.test.ts` -> 0 fail\n";
	const envResult = await claim(repo, acceptance);
	expect(envResult.findings.filter(finding => finding.blocking), JSON.stringify(envResult.findings)).toEqual([]);
	expect(envResult.ok).toBe(true);
	expect(witnessGate(envResult)).toEqual([]);
}, fixtureDeadlineS(120) * 1000);

test("CLAIMWITNESS1 claim admits a module-load-only planted witness as a non-blocking notice", async () => {
	const repo = await repoWith("module-load", {
		"tests/load.test.ts": [
			'import { expect, test } from "bun:test";',
			'import { added } from "../src/candidate-only.ts";',
			'test("new export", () => { expect(added).toBe(true); });',
			"",
		].join("\n"),
	});
	const acceptance = "- [ ] [a] [build] planted: candidate-only export works `bun test ./tests/load.test.ts` -> 0 fail\n";
	const envResult = await claim(repo, acceptance);
	expect(envResult.ok).toBe(true);
	const notices = witnessGate(envResult);
	expect(notices.map(finding => finding.code)).toEqual(["WITNESS_LOAD_FAILURE"]);
	expect(notices[0]!.blocking).toBe(false);
	expect(notices[0]!.detail).toContain("box [a]");
	expect(notices[0]!.detail).toContain("module load");
	expect(notices[0]!.remedy).toBe(NOTICE_REMEDY);
}, fixtureDeadlineS(120) * 1000);

test("CLAIMWITNESS1 claim refuses a planted witness that passes identically at the parent tree", async () => {
	const repo = await repoWith("parent-passes", {
		"tests/passes.test.ts": [
			'import { expect, test } from "bun:test";',
			'test("already true", () => { expect(1).toBe(1); });',
			"",
		].join("\n"),
	});
	const acceptance = [
		"- [ ] [a] [build] control: unchanged neighbor `true` -> rc 0",
		"- [ ] [b] [build] planted: behavior passes at parent `bun test ./tests/passes.test.ts` -> 0 fail",
		"",
	].join("\n");
	const envResult = await claim(repo, acceptance);
	expect(envResult.ok).toBe(false);
	const refusals = witnessGate(envResult);
	expect(refusals.map(finding => finding.code)).toEqual(["VACUOUS_WITNESS"]);
	expect(refusals[0]!.blocking).toBe(true);
	expect(refusals[0]!.detail).toContain("box [b]");
	expect(refusals[0]!.detail).toContain("passes identically");
}, fixtureDeadlineS(120) * 1000);

test("CLAIMWITNESS1 claim notices a silent planted witness with no recognized assertion output", async () => {
	const repo = await repoWith("silent-grep", { "src/feature.ts": "export const marker = 'OLD';\n" });
	const acceptance = "- [ ] [a] [build] planted: marker is gone `grep -q 'NEW_MARKER' src/feature.ts` -> rc 0\n";
	const envResult = await claim(repo, acceptance);
	expect(envResult.ok).toBe(true);
	const notices = witnessGate(envResult);
	expect(notices.map(finding => finding.code)).toEqual(["WITNESS_UNJUDGED"]);
	expect(notices[0]!.blocking).toBe(false);
	expect(notices[0]!.detail).toContain("box [a]");
	expect(notices[0]!.detail).toContain("no recognized assertion output");
	expect(notices[0]!.remedy).toBe(NOTICE_REMEDY);
}, fixtureDeadlineS(120) * 1000);

test("CLAIMWITNESS1 claim recognizes a missing new test file's fallback 1 fail output", async () => {
	const repo = await repoWith("missing-fallback", { "README.md": "fixture\n" });
	const acceptance = "- [ ] [a] [build] planted: new test file fails until added `bun test ./tests/cli/missing.test.ts -t CLAIMWITNESS1 || { echo \"1 fail\"; exit 1; }` -> 0 fail\n";
	const envResult = await claim(repo, acceptance);
	expect(envResult.findings.filter(finding => finding.blocking), JSON.stringify(envResult.findings)).toEqual([]);
	expect(envResult.ok).toBe(true);
	expect(witnessGate(envResult)).toEqual([]);
}, fixtureDeadlineS(120) * 1000);

test("CLAIMNOTICE1 missing new test file without fallback is a non-blocking load notice", async () => {
	const repo = await repoWith("notice-missing-test", { "README.md": "fixture\n" });
	const acceptance = "- [ ] [a] [build] planted: new test file exists `bun test ./tests/cli/absent.test.ts` -> 0 fail\n";
	const envResult = await claim(repo, acceptance);
	expect(envResult.ok).toBe(true);
	const notices = witnessGate(envResult);
	expect(notices.map(finding => finding.code)).toEqual(["WITNESS_LOAD_FAILURE"]);
	expect(notices[0]!.blocking).toBe(false);
	expect(notices[0]!.remedy).toBe(NOTICE_REMEDY);
}, fixtureDeadlineS(120) * 1000);

test("CLAIMNOTICE1 a planted witness already green at the parent still blocks VACUOUS_WITNESS", async () => {
	const repo = await repoWith("notice-vacuous", {
		"tests/passes.test.ts": [
			'import { expect, test } from "bun:test";',
			'test("already true", () => { expect(1).toBe(1); });',
			"",
		].join("\n"),
	});
	const acceptance = "- [ ] [a] [build] planted: behavior passes at parent `bun test ./tests/passes.test.ts` -> 0 fail\n";
	const envResult = await claim(repo, acceptance);
	expect(envResult.ok).toBe(false);
	const refusals = witnessGate(envResult);
	expect(refusals.map(finding => finding.code)).toEqual(["VACUOUS_WITNESS"]);
	expect(refusals[0]!.blocking).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("CLAIMWITNESS1 existing claim behavior is unchanged without a planted witness", async () => {
	const repo = await repoWith("existing-claim", { "README.md": "fixture\n" });
	const control = "- [ ] [a] [build] control: existing behavior `true` -> rc 0\n";
	const admitted = await claim(repo, control);
	expect(admitted.ok).toBe(true);
	expect(witnessGate(admitted)).toEqual([]);
	const gated = await claim(repo, control, "kit-gated", ["human-gate"]);
	expect(gated.ok).toBe(false);
	expect(gated.findings.map(finding => finding.code)).toContain("GATED_LABEL");
	expect(witnessGate(gated)).toEqual([]);
}, fixtureDeadlineS(120) * 1000);
