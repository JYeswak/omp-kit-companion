// SKEWRED1 (ompkit-5ugt3): installed-vs-main skew. Fixture git repos (own git
// init, GIT_CEILING_DIRECTORIES) with pinned committer dates and an injected
// clock, so no wallclock is read and no timing is asserted.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { inspectReleaseSkew } from "../../src/release-skew.ts";
import { runFixture } from "./fixture-process.ts";

const decoder = new TextDecoder();
const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("doctor-skew-test", { root: scratchRoot });
afterAll(() => scratch.cleanup());

// Fixed clock: every lag below is exact, never measured.
const T0 = Date.parse("2026-12-10T12:00:00Z");
const HOUR_MS = 3_600_000;
const stamp = (ms: number) => new Date(ms).toISOString();

function git(repo: string, args: string[], extraEnv: Record<string, string | undefined> = {}): string {
	const result = runFixture(["git", "-c", "init.templateDir=", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
		{ cwd: repo, env: {
			...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
			GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0",
			GIT_CEILING_DIRECTORIES: scratch.path, GIT_TERMINAL_PROMPT: "0",
			...extraEnv,
		}, label: `git ${args[0]}` });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${decoder.decode(result.stderr)}`);
	return decoder.decode(result.stdout);
}

/** Base commit at T0-1h, tagged v1.2.3, then one unreleased commit dated exactly T0. */
function skewedRepo(name: string): { repo: string; oldest: string } {
	const repo = join(scratch.path, name);
	mkdirSync(repo, { recursive: true });
	git(repo, ["init", "--quiet", "-b", "main"]);
	git(repo, ["config", "user.email", "fixture@example.invalid"]);
	git(repo, ["config", "user.name", "fixture"]);
	writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "1.2.4" }) + "\n");
	writeFileSync(join(repo, "notes.txt"), "base\n");
	git(repo, ["add", "-A"]);
	const baseEnv = { GIT_AUTHOR_DATE: stamp(T0 - HOUR_MS), GIT_COMMITTER_DATE: stamp(T0 - HOUR_MS) };
	git(repo, ["commit", "--quiet", "-m", "base [test]"], baseEnv);
	git(repo, ["tag", "v1.2.3"]);
	writeFileSync(join(repo, "notes.txt"), "base\nunreleased\n");
	git(repo, ["add", "notes.txt"]);
	git(repo, ["commit", "--quiet", "-m", "unreleased [test]"], { GIT_AUTHOR_DATE: stamp(T0), GIT_COMMITTER_DATE: stamp(T0) });
	const oldest = git(repo, ["rev-parse", "HEAD"]).trim();
	git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
	return { repo, oldest };
}

test("25 h lag is FAIL naming installed version, main version, short sha and age", () => {
	const { repo, oldest } = skewedRepo("lag-25h");
	const row = inspectReleaseSkew({ repo, installedVersion: "1.2.3", nowMs: T0 + 25 * HOUR_MS });
	expect(row.component).toBe("release_skew");
	expect(row.status).toBe("FAIL");
	expect(row.reason).toContain("1.2.3");
	expect(row.reason).toContain("1.2.4");
	expect(row.reason).toContain(oldest.slice(0, 12));
	expect(row.reason).toContain("25 h");
	expect(row.reason).toContain("omp-kit update");
	expect(row.evidence).toMatchObject({ installed_version: "1.2.3", release_tag: "v1.2.3", oldest_unreleased: oldest, main_version: "1.2.4" });
});

test("23 h lag is OK: the check cannot pass by always reporting RED", () => {
	const { repo } = skewedRepo("lag-23h");
	const row = inspectReleaseSkew({ repo, installedVersion: "1.2.3", nowMs: T0 + 23 * HOUR_MS });
	expect(row.status).toBe("OK");
	expect(row.reason).toContain("1.2.3");
	expect(row.reason).toContain("23 h");
});

test("installed tag at the tip is OK: nothing unreleased", () => {
	const { repo } = skewedRepo("at-tip");
	git(repo, ["tag", "v1.2.5"]);
	const row = inspectReleaseSkew({ repo, installedVersion: "1.2.5", nowMs: T0 + 25 * HOUR_MS });
	expect(row.status).toBe("OK");
	expect(row.reason).toContain("1.2.5");
});

test("missing origin/main is UNVERIFIED, never GREEN", () => {
	const { repo } = skewedRepo("no-origin");
	git(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);
	const row = inspectReleaseSkew({ repo, installedVersion: "1.2.3", nowMs: T0 + 25 * HOUR_MS });
	expect(row.status).toBe("UNVERIFIED");
	expect(row.status).not.toBe("OK");
	expect(row.reason).toContain("refs/remotes/origin/main");
	expect(row.reason).toContain("no fetch was performed");
});

test("missing release tag is UNVERIFIED, never GREEN", () => {
	const { repo } = skewedRepo("no-tag");
	const row = inspectReleaseSkew({ repo, installedVersion: "9.9.9", nowMs: T0 + 25 * HOUR_MS });
	expect(row.status).toBe("UNVERIFIED");
	expect(row.reason).toContain("v9.9.9");
});

test("a non-checkout kit root is UNVERIFIED", () => {
	const plain = join(scratch.path, "plain");
	mkdirSync(plain, { recursive: true });
	const row = inspectReleaseSkew({ repo: plain, installedVersion: "1.2.3", nowMs: T0 + 25 * HOUR_MS });
	expect(row.status).toBe("UNVERIFIED");
});
