// TESTONCE1 item 1 capsule: land exactParentCandidateGate reuses a green hosted PR CI verdict for
// the exact candidate sha and otherwise keeps the existing parent fresh-gate path.
// Run at tests/cli/testonce1.capsule.test.ts. plant-parent sets TESTONCE_LAND_MODULE to the parent module.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const landModule = await import(process.env.TESTONCE_LAND_MODULE ?? "../../src/land.ts") as typeof import("../../src/land.ts");
const reuseModule = await import(process.env.TESTONCE1_MODULE ?? "../../src/land-ci-reuse.ts") as typeof import("../../src/land-ci-reuse.ts");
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
type ReuseFixture = {
	work: string; repo: string; bare: string; base: string; candidate: string; localLedger: string; fakeBin: string;
	env: Record<string, string | undefined>;
};

async function reuseFixture(name: string): Promise<ReuseFixture> {
	const work = join(scratch, `reuse-${name}`), repo = join(work, "repo"), bare = join(work, "origin.git");
	const fakeBin = join(work, "bin"), tmp = join(work, "tmp");
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(fakeBin, { recursive: true });
	mkdirSync(tmp, { recursive: true });
	const localLedger = join(work, "local-gate.log");
	writeFileSync(localLedger, "");
	writeFileSync(join(repo, "scripts", "fresh-gate.sh"), `#!/bin/sh
printf 'local\\n' >> ${JSON.stringify(localLedger)}
printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"
printf 'FRESH-GATE: COMPLETION complete ci=active\\n'
exit 0
`, { mode: 0o755 });
	chmodSync(join(repo, "scripts", "fresh-gate.sh"), 0o755);
	writeFileSync(join(repo, ".github", "workflows", "ci.yml"), "name: CI\non:\n  pull_request:\n");
	const env: Record<string, string | undefined> = { ...process.env, GIT_CEILING_DIRECTORIES: work, TMPDIR: tmp, OMP_KIT_RELEASE_VERDICT: "0" };
	for (const key of Object.keys(env)) if (key.startsWith("GIT_") && key !== "GIT_CEILING_DIRECTORIES") delete env[key];
	await git(repo, env, "init", "-q", "--template=", "-b", "main");
	await git(repo, env, "config", "user.email", "fixture@example.invalid");
	await git(repo, env, "config", "user.name", "fixture");
	await git(repo, env, "add", "scripts", ".github/workflows");
	await git(repo, env, "commit", "-qm", "[test] parent gate fixture");
	const base = await git(repo, env, "rev-parse", "HEAD");
	await git(work, env, "init", "-q", "--bare", "--template=", "-b", "main", bare);
	await git(repo, env, "remote", "add", "origin", bare);
	await git(repo, env, "push", "-q", "origin", "main:refs/heads/main");
	await git(repo, env, "update-ref", "refs/remotes/origin/main", base);
	await git(repo, env, "switch", "-q", "-c", "reviewed");
	writeFileSync(join(repo, "src", "feature.ts"), "export const feature = 1;\n");
	await git(repo, env, "add", "src/feature.ts");
	await git(repo, env, "commit", "-qm", "[test] reviewed candidate");
	const candidate = await git(repo, env, "rev-parse", "HEAD");
	await git(repo, env, "switch", "-q", "main");
	return { work, repo, bare, base, candidate, localLedger, fakeBin, env };
}

type ReuseVerdict = { kind: "eligible" | "unbound" | "not-applicable" | "none"; verdict?: { sha?: string; baseRefOid?: string | null; joined?: boolean }; reason?: string };

function reuseGhStub(f: ReuseFixture, options: {
	head?: string;
	baseRefOid?: string | null | "omit";
	checks?: Array<{ name: string; bucket: string }>;
} = {}): string {
	const head = options.head ?? f.candidate;
	const baseRefOid = options.baseRefOid === undefined ? f.base : options.baseRefOid;
	const checks = options.checks ?? [{ name: "verify", bucket: "pass" }, { name: "cli-contracts (ubuntu-24.04)", bucket: "pass" }];
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: head }]);
	const view: Record<string, unknown> = { headRefOid: head, baseRefName: "main", url: "https://example.invalid/pr/7", headRefName: "wip/fixture" };
	if (baseRefOid !== "omit") view.baseRefOid = baseRefOid;
	const rows = JSON.stringify(checks.map(row => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
	const script = join(f.fakeBin, "gh");
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${JSON.stringify(view)}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${rows}\nJSON\nexit 0; fi`,
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

async function advanceReuseBase(f: ReuseFixture): Promise<string> {
	await git(f.repo, f.env, "switch", "-q", "-c", "peer", f.base);
	writeFileSync(join(f.repo, "peer.txt"), "peer advance\n");
	await git(f.repo, f.env, "add", "peer.txt");
	await git(f.repo, f.env, "commit", "-qm", "[test] peer advance");
	const peer = await git(f.repo, f.env, "rev-parse", "HEAD");
	await git(f.repo, f.env, "push", "-q", "origin", "peer:refs/heads/main");
	await git(f.repo, f.env, "update-ref", "refs/remotes/origin/main", peer);
	await git(f.repo, f.env, "switch", "-q", "main");
	return peer;
}

test("TESTONCE1-default-reuse: proven exact-parent hosted green reuses by default", async () => {
	const savedEnv = process.env.OMP_KIT_LAND_REUSE_PR_CI;
	const savedGh = process.env.OMP_KIT_GH;
	delete process.env.OMP_KIT_LAND_REUSE_PR_CI;
	const reuse = reuseModule.exactCandidateGreenPrCi as unknown as (
		repo: string, candidate: string, supplied?: unknown, allowedBase?: string,
	) => ReuseVerdict | null;
	try {
		const f = await reuseFixture("selectors");
		process.env.OMP_KIT_GH = reuseGhStub(f);
		const eligible = reuse(f.repo, f.candidate);
		expect(eligible?.kind, JSON.stringify(eligible)).toBe("eligible");
		expect(eligible?.verdict?.sha).toBe(f.candidate);
		expect(eligible?.verdict?.baseRefOid).toBe(f.base);
		// An explicitly supplied legacy fixture verdict without binding info still counts for the exact sha.
		const supplied = reuse(f.repo, f.candidate, verdict("green", f.candidate));
		expect(supplied?.kind, JSON.stringify(supplied)).toBe("eligible");
		// Missing baseRefOid binding is unbound, never eligible.
		process.env.OMP_KIT_GH = reuseGhStub(f, { baseRefOid: "omit" });
		const missingBase = reuse(f.repo, f.candidate);
		expect(missingBase?.kind, JSON.stringify(missingBase)).toBe("unbound");
		// A base that is not the candidate's actual parent is unbound.
		process.env.OMP_KIT_GH = reuseGhStub(f, { baseRefOid: "1".repeat(40) });
		const wrongBase = reuse(f.repo, f.candidate);
		expect(wrongBase?.kind, JSON.stringify(wrongBase)).toBe("unbound");
		// A different PR head is not the exact candidate.
		process.env.OMP_KIT_GH = reuseGhStub(f, { head: f.base });
		const wrongHead = reuse(f.repo, f.candidate);
		expect(wrongHead?.kind, JSON.stringify(wrongHead)).not.toBe("eligible");
		// A green rollup with no passing cli-contracts join is unbound.
		process.env.OMP_KIT_GH = reuseGhStub(f, { checks: [{ name: "verify", bucket: "pass" }] });
		const missingJoin = reuse(f.repo, f.candidate);
		expect(missingJoin?.kind, JSON.stringify(missingJoin)).toBe("unbound");
		// A supplied green verdict whose binding is present but wrong is unbound.
		const suppliedWrong = reuse(f.repo, f.candidate, { state: "green", sha: f.candidate, pr: 7, url: null, detail: "fixture", failed: [], baseRefOid: "1".repeat(40), joined: true });
		expect(suppliedWrong?.kind, JSON.stringify(suppliedWrong)).toBe("unbound");
		// A moved hosted main tip is not the candidate's actual parent: unbound, not eligible.
		process.env.OMP_KIT_GH = reuseGhStub(f);
		await advanceReuseBase(f);
		const moved = reuse(f.repo, f.candidate);
		expect(moved?.kind, JSON.stringify(moved)).toBe("unbound");
	} finally {
		if (savedGh === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = savedGh;
		if (savedEnv === undefined) delete process.env.OMP_KIT_LAND_REUSE_PR_CI;
		else process.env.OMP_KIT_LAND_REUSE_PR_CI = savedEnv;
	}
}, fixtureDeadlineS(120) * 1000);

test("TESTONCE1 e2e: default reuse skips the local gate and moved base refuses it", async () => {
	const savedEnv = process.env.OMP_KIT_LAND_REUSE_PR_CI;
	const savedGh = process.env.OMP_KIT_GH;
	delete process.env.OMP_KIT_LAND_REUSE_PR_CI;
	try {
		const f = await reuseFixture("e2e-reuse");
		process.env.OMP_KIT_GH = reuseGhStub(f);
		const reused = await gate(f.repo, f.candidate, f.base, { readable: true });
		expect(reused, JSON.stringify(reused)).toBeNull();
		expect(lines(f.localLedger), "default exact-parent reuse must skip the local fresh gate").toHaveLength(0);
		const moved = await reuseFixture("e2e-moved");
		process.env.OMP_KIT_GH = reuseGhStub(moved);
		const peer = await advanceReuseBase(moved);
		const refusal = await gate(moved.repo, moved.candidate, peer, { readable: true });
		expect(refusal, "a moved hosted base must refuse rather than run the local fresh gate").not.toBeNull();
		expect(refusal?.errors?.[0]?.code, JSON.stringify(refusal)).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(lines(moved.localLedger), "an unbound hosted green must not fall back to the local fresh gate").toHaveLength(0);
	} finally {
		if (savedGh === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = savedGh;
		if (savedEnv === undefined) delete process.env.OMP_KIT_LAND_REUSE_PR_CI;
		else process.env.OMP_KIT_LAND_REUSE_PR_CI = savedEnv;
	}
}, fixtureDeadlineS(120) * 1000);
