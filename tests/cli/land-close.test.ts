// AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49) part (b): land closes the bead its published commit names.
// The verify entry point is always injected: these tests pin the call shape and both mappings, never a real close.
import { expect, jest, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAfterLand, landCommandWithClose } from "../../src/land-close.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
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
