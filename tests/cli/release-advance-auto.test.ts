import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { ROOT, decode, fixture, originMain, publishEvidence, showMain } from "./release-fixture.ts";
import type { Fixture } from "./release-fixture.ts";
afterAll(cleanupAllOwnedTmp);

// NEXTVERAUTO1 (ompkit-e9b76): after a publish, the hosted-main advance is committed, reproduced independently at the
// published source and landed through RELEASE_LAND_CMD (`omp-kit land --exact-parent`) run in the canonical
// repository. 2026-12-04: v0.2.167 published and its 0.2.168 advance waited ~40 minutes for a person to commit,
// review and land it. The planted run executes this test against the parent commit's release-local.sh.
const script = resolve(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh"));

/** A published v1.2.4 whose hosted main moved on, a land stub that publishes like land does, and an optional later tool drift. */
function setup(label: string, { drift = false, refuse = false } = {}) {
	// No fullTree fixture: it cpSyncs the repo tree, which fails on this checkout's sockets and is not needed without hooks.
	const f = fixture(label, "1.2.4");
	const source = f.git(f.repo, "rev-parse", "HEAD");
	f.git(f.repo, "tag", "v1.2.4", source); f.git(f.repo, "push", "-q", "origin", "v1.2.4");
	// Work that landed after the tagged source keeps its fragment for the next release.
	writeFileSync(join(f.repo, "changelog.d/later.md"), "### Added\n\n- Landed after the tag.\n");
	f.git(f.repo, "add", "."); f.git(f.repo, "commit", "-qm", "later work"); f.git(f.repo, "push", "-q", "origin", "main");
	publishEvidence(f);
	f.env.AGENT_NAME = "fixture";
	// advance_from_hosted_main installs hooks in its clone with the clone's own scripts; the fixture has no hooks to install.
	for (const name of ["install-commit-msg-bead.sh", "install-pre-push-gate.sh"])
		writeFileSync(join(f.repo, "scripts", name), "#!/bin/sh\nexit 0\n");
	if (drift) {
		// A newer stamp tool that the reproduction at the published source does not have.
		const stamp = join(f.repo, "scripts/stamp-release-line.sh");
		writeFileSync(stamp, `${readFileSync(stamp, "utf8")}printf 'drift\\n' >>"$README"\n`);
	}
	f.git(f.repo, "add", "scripts"); f.git(f.repo, "commit", "-qm", "advance tooling");
	f.git(f.repo, "push", "-q", "origin", "main");
	const stub = join(f.work, "bin/land-stub");
	const log = join(f.work, "land.log");
	writeFileSync(stub, `#!/bin/sh
printf '%s\\t%s\\n' "$PWD" "$*" >>"${log}"
[ "$1" = --exact-parent ] && [ "$3" = --apply ] && [ "$4" = --yes ] || exit 97
git cat-file -e "$2^{commit}" || exit 96
[ -z "${refuse ? "1" : ""}" ] || { echo "LAND_PUBLICATION_REFUSED: stub refusal" >&2; exit 1; }
git push -q origin "$2:refs/heads/main"
`);
	chmodSync(stub, 0o755);
	f.env.RELEASE_LAND_CMD = stub;
	// The advance reserves the commit's paths before land; the Board is never touched by a fixture.
	f.env.RELEASE_RESERVE_CMD = "true"; f.env.RELEASE_RELEASE_CMD = "true";
	return { f, source, log, before: originMain(f) };
}

/** The shipped hosted-main advance entry: what the default publish tail and autocut both start. */
function advanceFresh(f: Fixture) {
	copyFileSync(script, join(f.repo, "scripts/release-local.sh"));
	return runFixture(["bash", join(f.repo, "scripts/release-local.sh"), "--advance-only", "--fresh-main", "--version", "1.2.4"],
		{ cwd: f.repo, env: f.env, floor_s: 240 });
}

const landCalls = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

test("a reproduced advance is landed once, from the canonical repository, with --exact-parent", () => {
	const { f, log, before } = setup("advance-auto-land");
	const result = advanceFresh(f);
	const output = decode(result.stdout) + decode(result.stderr);
	expect(result.rc, output).toBe(0);
	const sha = originMain(f);
	expect(sha).not.toBe(before);
	// Exactly one land call, in the canonical repository, naming the advance commit.
	expect(landCalls(log)).toEqual([`${f.repo}\t--exact-parent ${sha} --apply --yes`]);
	expect(f.git(f.origin, "show", "-s", "--format=%P", sha)).toBe(before);
	expect(output).toContain("next-version reproduction matches");
	expect(JSON.parse(showMain(f, "package.json")).version).toBe("1.2.5");
	expect(showMain(f, "README.md")).toContain("\nCurrent release: v1.2.4\n");
	expect(showMain(f, "CHANGELOG.md")).toContain("Shipped in the tagged source.");
	expect(f.git(f.origin, "ls-tree", "-r", "--name-only", "main", "--", "changelog.d")).toBe("changelog.d/later.md");
}, fixtureDeadlineS(240) * 1_000);

test("an advance that the independent reproduction does not match is refused and land is never called", () => {
	const { f, log, before } = setup("advance-auto-mismatch", { drift: true });
	const result = advanceFresh(f);
	const stderr = decode(result.stderr);
	expect(result.rc, stderr).toBe(5);
	expect(stderr).toContain("NEXT_VERSION_REPRODUCTION_MISMATCH");
	expect(landCalls(log)).toEqual([]);
	expect(originMain(f)).toBe(before);
}, fixtureDeadlineS(240) * 1_000);

test("a land refusal leaves the release published, names the advance commit and is not retried", () => {
	const { f, log, before, source } = setup("advance-auto-refused", { refuse: true });
	const result = advanceFresh(f);
	const stderr = decode(result.stderr);
	expect(result.rc, stderr).toBe(5);
	const calls = landCalls(log);
	expect(calls).toHaveLength(1);
	const sha = calls[0]!.split("\t")[1]!.split(" ")[1]!;
	expect(sha).toMatch(/^[0-9a-f]{40}$/);
	expect(stderr).toContain(`NEXT_VERSION_LAND_REFUSED: advance ${sha}`);
	expect(stderr).toContain("LAND_PUBLICATION_REFUSED: stub refusal");
	expect(originMain(f)).toBe(before);
	expect(f.git(f.origin, "rev-parse", "refs/tags/v1.2.4^{commit}")).toBe(source);
}, fixtureDeadlineS(240) * 1_000);

test("a manual --advance-only in the checkout still publishes by its own push and never calls land", () => {
	const { f, log, before } = setup("advance-auto-manual");
	copyFileSync(script, join(f.repo, "scripts/release-local.sh"));
	const result = runFixture(["bash", join(f.repo, "scripts/release-local.sh"), "--advance-only", "--version", "1.2.4"],
		{ cwd: f.repo, env: f.env, floor_s: 240 });
	expect(result.rc, decode(result.stderr)).toBe(0);
	expect(landCalls(log)).toEqual([]);
	expect(f.git(f.origin, "show", "-s", "--format=%P", originMain(f))).toBe(before);
	expect(JSON.parse(showMain(f, "package.json")).version).toBe("1.2.5");
}, fixtureDeadlineS(240) * 1_000);
