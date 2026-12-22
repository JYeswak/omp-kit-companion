// TESTONCE1 item 1 capsule: land exactParentCandidateGate reuses a green hosted PR CI verdict for
// the exact candidate sha and otherwise keeps the existing parent fresh-gate path.
// Run at tests/cli/testonce1.capsule.test.ts. plant-parent sets TESTONCE_LAND_MODULE to the parent module.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const landModule = await import(process.env.TESTONCE_LAND_MODULE ?? "../../src/land.ts") as typeof import("../../src/land.ts");
const gate = landModule.exactParentCandidateGate as unknown as (
	repo: string, candidate: string, base: string, policy: unknown,
) => Promise<{ code?: number; errors?: Array<{ code?: string; message?: string }> } | null>;

type Fixture = {
	work: string; repo: string; base: string; candidate: string;
	localLedger: string; gateFail: string;
};

const scratch = ownedTmp("testonce1-capsule").path;
const originalPath = process.env.PATH ?? "";
const originalGh = process.env.OMP_KIT_GH;
const originalScope = process.env.OMP_KIT_PR_CI_SCOPE;
delete process.env.OMP_KIT_GH;
delete process.env.OMP_KIT_PR_CI_SCOPE;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
afterAll(() => {
	process.env.PATH = originalPath;
	if (originalGh === undefined) delete process.env.OMP_KIT_GH;
	else process.env.OMP_KIT_GH = originalGh;
	if (originalScope === undefined) delete process.env.OMP_KIT_PR_CI_SCOPE;
	else process.env.OMP_KIT_PR_CI_SCOPE = originalScope;
	cleanupAllOwnedTmp();
});

async function git(repo: string, env: Record<string, string | undefined>, ...args: string[]) {
	const r = await runFixtureAsync(["git", ...args], { cwd: repo, env, floor_s: 30 });
	expect(r.rc, text(r.stdout) + text(r.stderr)).toBe(0);
	return text(r.stdout).trim();
}

function verdict(state: string, sha: string) {
	return { state, sha, pr: 7, url: null, detail: `fixture ${state}`, failed: [] };
}

function lines(path: string): string[] {
	return readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
}

async function fixture(name: string): Promise<Fixture> {
	const work = join(scratch, name), repo = join(work, "repo"), tmp = join(work, "tmp");
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(tmp, { recursive: true });
	const localLedger = join(work, "local-gate.log"), gateFail = join(work, "gate-fail");
	writeFileSync(localLedger, "");
	const env: Record<string, string | undefined> = { ...process.env, GIT_CEILING_DIRECTORIES: work, TMPDIR: tmp, OMP_KIT_RELEASE_VERDICT: "0" };
	for (const key of Object.keys(env)) if (key.startsWith("GIT_") && key !== "GIT_CEILING_DIRECTORIES") delete env[key];
	writeFileSync(join(repo, "scripts", "fresh-gate.sh"), `#!/bin/sh
printf 'local\\n' >> ${JSON.stringify(localLedger)}
if [ -f ${JSON.stringify(gateFail)} ]; then
  printf 'FRESH-GATE: RED commit=%s\\n' "$2"
  exit 1
fi
printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"
printf 'FRESH-GATE: COMPLETION complete ci=active\\n'
exit 0
`, { mode: 0o755 });
	chmodSync(join(repo, "scripts", "fresh-gate.sh"), 0o755);
	await git(repo, env, "init", "-q", "--template=", "-b", "main");
	await git(repo, env, "config", "user.email", "fixture@example.invalid");
	await git(repo, env, "config", "user.name", "fixture");
	await git(repo, env, "add", "scripts");
	await git(repo, env, "commit", "-qm", "[test] parent gate fixture");
	const base = await git(repo, env, "rev-parse", "HEAD");
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, "src", "feature.ts"), "export const feature = 1;\n");
	await git(repo, env, "add", "src/feature.ts");
	await git(repo, env, "commit", "-qm", "[test] reviewed candidate");
	const candidate = await git(repo, env, "rev-parse", "HEAD");
	return { work, repo, base, candidate, localLedger, gateFail };
}

test("TESTONCE1 planted: hosted PR CI green reuses the verdict and runs no local land gate", async () => {
	const f = await fixture("green");
	const refusal = await gate(f.repo, f.candidate, f.base, { readable: true, ci: verdict("green", f.candidate) });
	expect(refusal, JSON.stringify(refusal)).toBeNull();
	expect(lines(f.localLedger), "parent reran the land fresh-gate locally for a hosted-CI-green candidate").toHaveLength(0);
}, fixtureDeadlineS(60) * 1000);

test("TESTONCE1 control: a stale or different-head green verdict does not count", async () => {
	const f = await fixture("stale");
	const refusal = await gate(f.repo, f.candidate, f.base, { readable: true, ci: verdict("green", f.base) });
	expect(refusal, JSON.stringify(refusal)).toBeNull();
	expect(lines(f.localLedger), "a green verdict for another sha must not skip the parent gate").toHaveLength(1);
}, fixtureDeadlineS(60) * 1000);

test("TESTONCE1 control: non-green CI does not reuse and local gate failure refuses LAND_PUBLICATION_REFUSED", async () => {
	const f = await fixture("refused");
	writeFileSync(f.gateFail, "red\n");
	const refusal = await gate(f.repo, f.candidate, f.base, { readable: true, ci: verdict("pending", f.candidate) });
	expect(refusal, "a failed parent gate must refuse the land").not.toBeNull();
	expect(refusal?.errors?.[0]?.code, JSON.stringify(refusal)).toBe("LAND_PUBLICATION_REFUSED");
	expect(lines(f.localLedger), "a pending verdict must not skip the parent gate").toHaveLength(1);
}, fixtureDeadlineS(60) * 1000);

test("TESTONCE1 control: not-applicable scope and direct callers keep the existing parent gate path", async () => {
	const f = await fixture("not-applicable");
	const scoped = await gate(f.repo, f.candidate, f.base, { readable: true, ci: verdict("not-applicable", f.candidate) });
	expect(scoped, JSON.stringify(scoped)).toBeNull();
	expect(lines(f.localLedger), "not-applicable must keep the existing parent gate path").toHaveLength(1);
	writeFileSync(f.localLedger, "");
	const direct = await gate(f.repo, f.candidate, f.base, { readable: true });
	expect(direct, JSON.stringify(direct)).toBeNull();
	expect(lines(f.localLedger), "a direct caller without a supplied verdict must keep the parent gate path").toHaveLength(1);
}, fixtureDeadlineS(60) * 1000);
