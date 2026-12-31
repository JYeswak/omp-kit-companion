// AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49) part (b): land closes the bead its published commit names.
// The verify entry point is always injected: these tests pin the call shape and both mappings, never a real close.
import { expect, jest, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { closeAfterLand, landCommandWithClose } from "../../src/land-close.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { digestBytes } from "../../src/hook-refresh.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import type { VerifyInput, VerifyResult } from "../../src/verify.ts";

// Git spawns dominate these fixtures; this bounds the fixture, not a product latency contract.
jest.setTimeout(120_000);

/** A real repository with one commit whose message is `message`; returns the repo path and the commit sha. */
function fixtureRepo(message: string): { repo: string; sha: string } {
	const repo = ownedTmp("land-close").path;
	const git = (...args: string[]) => {
		const result = runSync(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${result.rc}`);
		return new TextDecoder().decode(result.stdout);
	};
	git("init", "-q", "-b", "main");
	git("config", "user.name", "Fixture");
	git("config", "user.email", "fixture@example.invalid");
	git("config", "commit.gpgsign", "false");
	// The global template dir installs the kit's commit hooks; a fixture commit is about the message, not the gate.
	git("config", "core.hooksPath", join(repo, ".no-hooks"));
	writeFileSync(join(repo, "file.txt"), `${message}\n`);
	git("add", "file.txt");
	git("commit", "-q", "-m", message);
	return { repo, sha: git("rev-parse", "HEAD").trim() };
}

/** A full verify verdict: only `code` and `log` matter to the close mapping, the rest keeps the type honest. */
function verdict(code: VerifyResult["code"], log: string): VerifyResult {
	return { ok: code === "CLOSED", code, bead: "ompkit-fixture1", export: "0".repeat(40), replays: [], log, acts: [] };
}

type Call = { input: VerifyInput };

function fakeVerify(result: VerifyResult): { calls: Call[]; fn: (input: VerifyInput) => Promise<VerifyResult> } {
	const calls: Call[] = [];
	return {
		calls,
		fn: async (input: VerifyInput) => {
			calls.push({ input });
			return result;
		},
	};
}

test("a CLOSED verdict closes the bead and passes the exact verify inputs", async () => {
	const { repo, sha } = fixtureRepo("land the thing\n\nBead: ompkit-fixture1\n");
	const fake = fakeVerify(verdict("CLOSED", "box 1: pass"));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: { OMP_KIT_STATE: "/state", UNSET: undefined },
		verifyFn: fake.fn,
	});
	expect(fake.calls).toHaveLength(1);
	expect(fake.calls[0]!.input).toMatchObject({
		bead: "ompkit-fixture1", exportSha: sha, repo, actor: "FoggyTower", trackerRepo: repo,
	});
	// An unset variable is absent, never the string "undefined".
	expect(fake.calls[0]!.input.env).toEqual({ OMP_KIT_STATE: "/state" });
	expect(result).toMatchObject({ attempted: true, closed: true, code: "CLOSED", bead: "ompkit-fixture1" });
	expect(result.detail).toContain("closed ompkit-fixture1");
});

test("a trackerRepo is passed through unchanged", async () => {
	const { repo, sha } = fixtureRepo("Bead: ompkit-fixture1\n");
	const fake = fakeVerify(verdict("CLOSED", ""));
	await closeAfterLand({
		repo, trackerRepo: "/elsewhere/tracker", publishedSha: sha, actor: "FoggyTower", env: {},
		verifyFn: fake.fn,
	});
	expect(fake.calls[0]!.input.trackerRepo).toBe("/elsewhere/tracker");
});

test("a REWORK verdict is reported as published but not closed, naming the code", async () => {
	const { repo, sha } = fixtureRepo("land the thing\n\nBead: ompkit-fixture1\n");
	const fake = fakeVerify(verdict("REWORK", "box 2: expected 3, got 4"));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: {},
		verifyFn: fake.fn,
	});
	expect(fake.calls).toHaveLength(1);
	expect(result).toMatchObject({ attempted: true, closed: false, code: "REWORK", bead: "ompkit-fixture1" });
	expect(result.detail).toContain("published but not closed: REWORK");
	expect(result.detail).toContain("box 2: expected 3, got 4");
});

test("a gate refusal keeps verify's own code", async () => {
	const { repo, sha } = fixtureRepo("Bead: ompkit-fixture1\n");
	const fake = fakeVerify(verdict("APPROVAL_BY_AUTHOR", "the record names the assignee"));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: {},
		verifyFn: fake.fn,
	});
	expect(result).toMatchObject({ attempted: true, closed: false, code: "APPROVAL_BY_AUTHOR" });
	expect(result.detail).toContain("APPROVAL_BY_AUTHOR");
});

test("json detail stays one line", async () => {
	const { repo, sha } = fixtureRepo("Bead: ompkit-fixture1\n");
	const fake = fakeVerify(verdict("REWORK", "line one\nline two"));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: {}, json: true,
		verifyFn: fake.fn,
	});
	expect(result.detail).not.toContain("\n");
	expect(result.detail).toContain("REWORK");
});

test("a commit with no Bead trailer is not this module's business and verify is never called", async () => {
	const { repo, sha } = fixtureRepo("land the thing without a trailer\n");
	const fake = fakeVerify(verdict("CLOSED", ""));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: {},
		verifyFn: fake.fn,
	});
	expect(fake.calls).toHaveLength(0);
	expect(result).toEqual({ attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: expect.stringContaining("no `Bead:` trailer") });
});

test("a commit naming two distinct beads is refused and verify is never called", async () => {
	const { repo, sha } = fixtureRepo("land two things\n\nBead: ompkit-fixture1\nBead: ompkit-fixture2\n");
	const fake = fakeVerify(verdict("CLOSED", ""));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: {},
		verifyFn: fake.fn,
	});
	expect(fake.calls).toHaveLength(0);
	expect(result.attempted).toBe(false);
	expect(result.closed).toBe(false);
	expect(result.code).toBe("NO_BEAD_TRAILER");
	expect(result.bead).toBeNull();
	expect(result.detail).toContain("ompkit-fixture1");
	expect(result.detail).toContain("ompkit-fixture2");
});

test("the same bead repeated is one bead, not two", async () => {
	const { repo, sha } = fixtureRepo("land one thing\n\nBead: ompkit-fixture1\nBead: ompkit-fixture1\n");
	const fake = fakeVerify(verdict("CLOSED", ""));
	const result = await closeAfterLand({
		repo, publishedSha: sha, actor: "FoggyTower", env: {},
		verifyFn: fake.fn,
	});
	expect(fake.calls).toHaveLength(1);
	expect(result).toMatchObject({ attempted: true, closed: true, bead: "ompkit-fixture1" });
});

test("an unreadable commit message is a NO_BEAD_TRAILER, not a close", async () => {
	const fake = fakeVerify(verdict("CLOSED", ""));
	const result = await closeAfterLand({
		repo: "/nonexistent", publishedSha: "0".repeat(40), actor: "FoggyTower", env: {}, runGit: async () => null,
		verifyFn: fake.fn,
	});
	expect(fake.calls).toHaveLength(0);
	expect(result).toMatchObject({ attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null });
});

test("landCommandWithClose passes json through and appends the close detail to text", async () => {
	const { repo, sha } = fixtureRepo("land\n");
	const close = { attempted: true, closed: false, code: "REWORK", bead: "ompkit-fixture1", detail: "published but not closed: REWORK — box 2: fail" };
	const seen: (boolean | undefined)[] = [];
	const land = async () => ({ code: 0 as const, data: { overall: "PUSHED", pushed_sha: sha, text: "published the commit" }, verification: "PERFORMED" as const });
	const deps = {
		land, cwd: () => repo,
		close: async (input: { json?: boolean }) => { seen.push(input.json); return close; },
	};
	const parsed = (json: boolean) => ({ command: { name: "land" }, flags: new Map(), json, robot: false }) as unknown as ParsedCommand;
	const jsonResult = await landCommandWithClose(parsed(true), undefined, deps);
	const textResult = await landCommandWithClose(parsed(false), undefined, deps);
	expect(seen).toEqual([true, false]);
	expect(jsonResult.data.text).toBe("published the commit published but not closed: REWORK — box 2: fail");
	expect(textResult.data.text).toBe(jsonResult.data.text);
	expect(jsonResult.data.close).toEqual(close);
});

test("landCommandWithClose leaves land text unchanged when no bead close was attempted", async () => {
	const { repo, sha } = fixtureRepo("land\n");
	const land = async () => ({ code: 0 as const, data: { overall: "PUSHED", pushed_sha: sha, text: "published the commit" }, verification: "PERFORMED" as const });
	const result = await landCommandWithClose({ command: { name: "land" }, flags: new Map(), json: false, robot: false } as unknown as ParsedCommand, undefined, {
		land, cwd: () => repo,
		close: async () => ({ attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: "no bead" }),
	});
	expect(result.data.text).toBe("published the commit");
});

// HOOKCHAINLAND (ompkit-x9msas.78): a land that changes a shared-chain installer source refreshes
// the canonical repo's installed hook chain from the exact published tree; an unrelated land
// never rewrites installed bytes. The planted run imports the parent land-close module through
// LAND_HOOK_REFRESH_MODULE, which has no refresh and fails the planted byte-hash assertion.
const REPO_ROOT = resolve(import.meta.dir, "../..");
const CHAIN_INSTALLER = join(REPO_ROOT, "scripts", "install-commit-msg-bead.sh");

type LandCloseUnderTest = { landCommandWithClose: typeof landCommandWithClose };

function hookChainEnv(tmp: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string" && !key.startsWith("GIT_")) env[key] = value;
	}
	env.HOME = tmp;
	env.TMPDIR = tmp;
	env.GIT_CONFIG_GLOBAL = "/dev/null";
	env.GIT_CONFIG_NOSYSTEM = "1";
	return env;
}

/** Copy regular files only; the source tree may carry __pycache__ or other non-regular entries. */
function copyRegularTree(from: string, to: string): void {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		if (entry.name === "__pycache__" || entry.name === ".DS_Store") continue;
		const source = join(from, entry.name);
		const target = join(to, entry.name);
		if (entry.isDirectory()) copyRegularTree(source, target);
		else if (entry.isFile()) cpSync(source, target);
	}
}

interface HookChainFixture {
	owned: OwnedTmp;
	tmp: string;
	env: Record<string, string>;
	repo: string;
	baseSha: string;
	git(args: string[], quiet?: boolean): string;
}

/** An isolated canonical Git repo carrying the real install-commit-msg-bead.sh chain. */
async function seedHookChainFixture(label: string): Promise<HookChainFixture> {
	const owned = ownedTmp(label, { bead: "ompkit-x9msas.78" });
	const tmp = owned.path;
	const env = hookChainEnv(tmp);
	const repo = join(tmp, "canon");
	const emptyHooks = join(tmp, "empty-hooks");
	mkdirSync(repo, { recursive: true });
	mkdirSync(emptyHooks, { recursive: true });
	const decode = new TextDecoder();
	const git = (args: string[], quiet = false): string => {
		const argv = ["git", "-C", repo, ...(quiet ? ["-c", `core.hooksPath=${emptyHooks}`] : []), ...args];
		const result = runFixture(argv, { cwd: tmp, env, floor_s: 60 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} rc=${result.rc}: ${decode.decode(result.stderr)}`);
		return decode.decode(result.stdout).trim();
	};
	git(["init", "-q", "-b", "main", "--template="]);
	git(["config", "user.name", "Fixture"]);
	git(["config", "user.email", "fixture@example.invalid"]);
	git(["config", "commit.gpgsign", "false"]);
	copyRegularTree(join(REPO_ROOT, "scripts"), join(repo, "scripts"));
	mkdirSync(join(repo, "src"), { recursive: true });
	for (const rel of ["src/cc-credential-shapes.v1.json", "src/secret-output-policy.v1.json"]) {
		cpSync(join(REPO_ROOT, rel), join(repo, rel));
	}
	writeFileSync(join(repo, "README.md"), "canonical hook chain fixture\n");
	git(["add", "-A"]);
	git(["commit", "-q", "-m", "seed canonical fixture"], true);
	const baseSha = git(["rev-parse", "HEAD"]);
	const installed = await runFixtureAsync(["sh", CHAIN_INSTALLER, repo], { cwd: tmp, env, floor_s: 120 });
	if (installed.rc !== 0) {
		throw new Error(`installer rc=${installed.rc}: ${decode.decode(installed.stderr)} ${decode.decode(installed.stdout)}`);
	}
	return { owned, tmp, env, repo, baseSha, git };
}

function installedGateMember(repo: string): string {
	return join(repo, ".git", "hooks", "hooks.d", "commit-msg", "gate_event_replay.py");
}

function hooksTreeDigests(hooksDir: string): Record<string, string> {
	const digests: Record<string, string> = {};
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) digests[relative(hooksDir, full)] = digestBytes(readFileSync(full));
		}
	};
	walk(hooksDir);
	return digests;
}

function publishedLand(sha: string, base: string): () => Promise<{
	code: 0; data: { overall: string; commit: string; pushed_sha: string; base: string; text: string }; verification: "PERFORMED";
}> {
	return async () => ({ code: 0 as const, data: { overall: "PUSHED", commit: sha, pushed_sha: sha, base, text: "published the commit" }, verification: "PERFORMED" as const });
}

const hookLandCommand = { command: { name: "land" }, flags: new Map(), json: true, robot: false } as unknown as ParsedCommand;

async function landCloseUnderTest(): Promise<LandCloseUnderTest> {
	return (await import(process.env.LAND_HOOK_REFRESH_MODULE ?? "../../src/land-close.ts")) as LandCloseUnderTest;
}

type HookRefreshReceiptView = {
	required: boolean;
	ok: boolean;
	code: string;
	published_sha: string;
	changed_sources: string[];
	artifacts: { member: string; source: string | null; before_sha256: string | null; after_sha256: string | null; changed: boolean }[];
	detail: string;
	remedy?: string;
};

test("HOOKCHAINLAND unrelated land preserves canonical installed bytes", async () => {
	const fixture = await seedHookChainFixture("hookchainland-unrelated");
	try {
		const member = installedGateMember(fixture.repo);
		const hooksDir = join(fixture.repo, ".git", "hooks");
		const beforeTree = hooksTreeDigests(hooksDir);
		const beforeMember = digestBytes(readFileSync(member));
		writeFileSync(join(fixture.repo, "README.md"), "unrelated landed note\n");
		fixture.git(["add", "README.md"]);
		fixture.git(["commit", "-q", "-m", "unrelated land"], true);
		const newSha = fixture.git(["rev-parse", "HEAD"]);
		const mod = await landCloseUnderTest();
		let closeCalls = 0;
		const result = await mod.landCommandWithClose(hookLandCommand, undefined, {
			land: publishedLand(newSha, fixture.baseSha) as never,
			cwd: () => fixture.repo,
			close: async () => {
				closeCalls += 1;
				return { attempted: true, closed: true, code: "CLOSED", bead: "ompkit-fixture1", detail: "published and closed" };
			},
		});
		const receipt = result.data.hook_refresh as HookRefreshReceiptView;
		expect(receipt.ok).toBe(true);
		expect(receipt.required).toBe(false);
		expect(receipt.code).toBe("UNCHANGED");
		expect(closeCalls).toBe(1);
		expect(hooksTreeDigests(hooksDir)).toEqual(beforeTree);
		expect(digestBytes(readFileSync(member))).toBe(beforeMember);
	} finally {
		fixture.owned.cleanup();
	}
}, fixtureDeadlineS(240) * 1000);

test("HOOKCHAINLAND changing installed source refreshes canonical installed bytes", async () => {
	const fixture = await seedHookChainFixture("hookchainland-refresh");
	try {
		const member = installedGateMember(fixture.repo);
		const beforeMember = digestBytes(readFileSync(member));
		const landedSource = join(fixture.repo, "scripts", "gate_event_replay.py");
		writeFileSync(landedSource, `${readFileSync(landedSource, "utf8")}\n# HOOKCHAINLAND landed launcher change\n`);
		fixture.git(["add", "scripts/gate_event_replay.py"]);
		fixture.git(["commit", "-q", "-m", "land gate event launcher change"], true);
		const newSha = fixture.git(["rev-parse", "HEAD"]);
		const landedBytes = readFileSync(landedSource);
		const landedDigest = digestBytes(landedBytes);
		expect(landedDigest).not.toBe(beforeMember);
		const mod = await landCloseUnderTest();
		let closeCalls = 0;
		const result = await mod.landCommandWithClose(hookLandCommand, undefined, {
			land: publishedLand(newSha, fixture.baseSha) as never,
			cwd: () => fixture.repo,
			close: async () => {
				closeCalls += 1;
				return { attempted: true, closed: true, code: "CLOSED", bead: "ompkit-fixture1", detail: "published and closed" };
			},
		});
		const receipt = result.data.hook_refresh as HookRefreshReceiptView;
		expect(receipt.ok).toBe(true);
		expect(receipt.required).toBe(true);
		expect(receipt.code).toBe("REFRESHED");
		expect(receipt.published_sha).toBe(newSha);
		expect(receipt.changed_sources).toContain("scripts/gate_event_replay.py");
		const artifact = receipt.artifacts.find(entry => entry.source === "scripts/gate_event_replay.py");
		expect(artifact).toBeDefined();
		expect(artifact?.before_sha256).toBe(beforeMember);
		expect(artifact?.after_sha256).toBe(landedDigest);
		expect(artifact?.before_sha256).not.toBe(artifact?.after_sha256);
		expect(artifact?.changed).toBe(true);
		// The receipt carries the installed launcher alongside the changed member.
		expect(receipt.artifacts.some(entry => entry.source === null && entry.member.endsWith("hooks/commit-msg"))).toBe(true);
		expect(readFileSync(member)).toEqual(landedBytes);
		expect(digestBytes(readFileSync(member))).toBe(landedDigest);
		expect(closeCalls).toBe(1);
	} finally {
		fixture.owned.cleanup();
	}
}, fixtureDeadlineS(240) * 1000);

test("HOOKCHAINLAND failing landed installer emits HOOK_CHAIN_STALE without auto-close", async () => {
	const fixture = await seedHookChainFixture("hookchainland-stale");
	try {
		const installerInRepo = join(fixture.repo, "scripts", "install-commit-msg-bead.sh");
		const original = readFileSync(installerInRepo, "utf8");
		writeFileSync(installerInRepo, original.replace("set -eu\n", "set -eu\nexit 1\n"));
		fixture.git(["add", "scripts/install-commit-msg-bead.sh"]);
		fixture.git(["commit", "-q", "-m", "land broken installer"], true);
		const newSha = fixture.git(["rev-parse", "HEAD"]);
		const mod = await landCloseUnderTest();
		let closeCalls = 0;
		const result = await mod.landCommandWithClose(hookLandCommand, undefined, {
			land: publishedLand(newSha, fixture.baseSha) as never,
			cwd: () => fixture.repo,
			close: async () => {
				closeCalls += 1;
				return { attempted: true, closed: true, code: "CLOSED", bead: "ompkit-fixture1", detail: "published and closed" };
			},
		});
		const receipt = result.data.hook_refresh as HookRefreshReceiptView;
		expect(result.data.overall).toBe("PUSHED");
		expect(result.data.pushed_sha).toBe(newSha);
		expect(receipt.ok).toBe(false);
		expect(receipt.code).toBe("HOOK_CHAIN_STALE");
		expect(receipt.detail).toContain("exact-source installer exited");
		expect(receipt.remedy ?? "").toContain(newSha);
		expect(closeCalls).toBe(0);
		expect((result.data.close as { attempted: boolean }).attempted).toBe(false);
		expect((result.data.close as { code: string }).code).toBe("HOOK_CHAIN_STALE");
		expect(result.errors?.some(error => error.code === "HOOK_CHAIN_STALE")).toBe(true);
	} finally {
		fixture.owned.cleanup();
	}
}, fixtureDeadlineS(240) * 1000);
