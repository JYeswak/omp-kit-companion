import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { ROOT, decode, fixture, originMain, publishEvidence } from "./release-fixture.ts";
import type { Fixture } from "./release-fixture.ts";
afterAll(cleanupAllOwnedTmp);

// NEXTVERRESERVE1 (ompkit-jx8bw) pinned the reserve -> land -> release handoff because the live advance of v0.2.168
// called land, which refused with RESERVATION_REQUIRED for every path of the advance commit. ADVANCEPR1
// (ompkit-advancepr1-oy70c) removed the land call: land refuses a commit no pull request carries (LAND_PR_CI_UNAVAILABLE),
// so the advance now publishes its own pull request and ends pending with `NEXT_VERSION_PR_PENDING <url>` for the
// reviewed, CI-green train to land. land - and therefore the exclusive reservation it needed - has no caller left, so
// these tests keep this harness's property (the advance never moves main, under any answer) against the new step: the
// stubbed reserve and land commands must never be called at all. The planted run mutates the shipped script into the
// retired behaviour (push main instead of ending pending) and must break the control assertion.
const script = resolve(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh"));

const PENDING = "\tprintf 'NEXT_VERSION_PR_PENDING %s\\n' \"$pr_url\"\n\texit 3";
const RETIRED = "\tgit -C \"$land_repo\" push -q origin \"$NEXT_SHA:refs/heads/main\"\n\texit 0";

function setup(label: string, { prRefuses = false } = {}) {
	const f = fixture(label, "1.2.4");
	const source = f.git(f.repo, "rev-parse", "HEAD");
	f.git(f.repo, "tag", "v1.2.4", source); f.git(f.repo, "push", "-q", "origin", "v1.2.4");
	writeFileSync(join(f.repo, "changelog.d/later.md"), "### Added\n\n- Landed after the tag.\n");
	f.git(f.repo, "add", "."); f.git(f.repo, "commit", "-qm", "later work"); f.git(f.repo, "push", "-q", "origin", "main");
	publishEvidence(f);
	f.env.AGENT_NAME = "fixture";
	for (const name of ["install-commit-msg-bead.sh", "install-pre-push-gate.sh"])
		writeFileSync(join(f.repo, "scripts", name), "#!/bin/sh\nexit 0\n");
	f.git(f.repo, "add", "scripts"); f.git(f.repo, "commit", "-qm", "advance tooling");
	f.git(f.repo, "push", "-q", "origin", "main");

	const log = join(f.work, "calls.log");
	const stub = (name: string, body: string) => {
		const path = join(f.work, "bin", name);
		writeFileSync(path, `#!/bin/sh\nprintf '%s\\t${name}\\t%s\\n' "$PWD" "$*" >>"${log}"\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	};
	// Retired commands stay stubbed and loud: any call is evidence the advance went back to land.
	f.env.RELEASE_RESERVE_CMD = stub("reserve-stub", `echo "RESERVATION_REQUIRED: the caller holds no exclusive reservation" >&2\nexit 93`);
	f.env.RELEASE_RELEASE_CMD = stub("release-stub", `:`);
	f.env.RELEASE_LAND_CMD = stub("land-stub", `git push -q origin "$2:refs/heads/main"`);
	// The advance publishes its own PR from a throwaway checkout whose HEAD is the advance commit.
	f.env.RELEASE_PR_CMD = stub("pr-stub", prRefuses
		? `printf '{"ok":false,"errors":[{"code":"PR_PUSH_REFUSED","message":"stub refusal"}]}\\n'\nexit 2`
		: `printf '{"ok":true,"data":{"overall":"PUSHED","pr":{"number":1,"url":"https://example.invalid/pr/1"}}}\\n'`);
	return { f, log, before: originMain(f) };
}

const calls = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => line.split("\t")) : []);

function advanceFresh(f: Fixture, { retired = false } = {}) {
	const path = join(f.repo, "scripts/release-local.sh");
	copyFileSync(script, path);
	if (retired) {
		const bytes = readFileSync(path, "utf8");
		if (!bytes.includes(PENDING)) throw new Error("the shipped advance no longer ends pending; update this planted mutant");
		writeFileSync(path, bytes.replace(PENDING, RETIRED));
	}
	return runFixture(["bash", path, "--advance-only", "--fresh-main", "--version", "1.2.4"],
		{ cwd: f.repo, env: f.env, floor_s: 240 });
}

test("the advance opens exactly one PR for the exact commit, never reserves or lands, and never moves main", () => {
	const { f, log, before } = setup("advance-pr-order");
	const result = advanceFresh(f);
	const output = decode(result.stdout) + decode(result.stderr);
	expect(result.rc, output).toBe(3);
	expect(output).toContain("NEXT_VERSION_PR_PENDING https://example.invalid/pr/1");
	const all = calls(log);
	expect(all.map((call) => call[1])).toEqual(["pr-stub"]);
	expect(all[0]![0]).not.toBe(f.repo);
	expect(all[0]![2]).toBe("--bead ompkit-d8qic --slug next-version-1.2.5 --json");
	expect(originMain(f)).toBe(before);
}, fixtureDeadlineS(240) * 1_000);

test("a refused PR open exits 5 as the PR refusal, never reserves or lands, and is not retried", () => {
	const { f, log, before } = setup("advance-pr-refused", { prRefuses: true });
	const result = advanceFresh(f);
	const stderr = decode(result.stderr);
	expect(result.rc, stderr).toBe(5);
	expect(stderr).toContain("NEXT_VERSION_PR_REFUSED");
	expect(stderr).toContain("PR_PUSH_REFUSED");
	expect(calls(log).map((call) => call[1])).toEqual(["pr-stub"]);
	expect(originMain(f)).toBe(before);
}, fixtureDeadlineS(240) * 1_000);

test("planted: the retired push-main advance breaks the pending control", () => {
	const { f, before } = setup("advance-pr-retired");
	const result = advanceFresh(f, { retired: true });
	const output = decode(result.stdout) + decode(result.stderr);
	expect(output, output).not.toContain("NEXT_VERSION_PR_PENDING");
	expect(originMain(f)).not.toBe(before);
}, fixtureDeadlineS(240) * 1_000);
