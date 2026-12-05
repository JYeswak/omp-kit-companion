import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { ROOT, decode, fixture, originMain, publishEvidence } from "./release-fixture.ts";
import type { Fixture } from "./release-fixture.ts";
afterAll(cleanupAllOwnedTmp);

// NEXTVERRESERVE1 (ompkit-jx8bw): after the gate and the reproduction passed, the live advance of v0.2.168 was refused by
// land with RESERVATION_REQUIRED for every path of the advance commit, because land needs the caller to hold the paths
// exclusively. The advance must reserve exactly the commit's paths in the land repository, land, and release exactly
// those paths whatever land answered. The land stub here fails the way land does unless a reserve happened first; the
// planted run selects the parent commit's release-local.sh through RELEASE_LOCAL_SCRIPT.
const script = resolve(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh"));

function setup(label: string, { landRefuses = false, reserveRefuses = false } = {}) {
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
	const held = join(f.work, "held");
	const stub = (name: string, body: string) => {
		const path = join(f.work, "bin", name);
		writeFileSync(path, `#!/bin/sh\nprintf '%s\\t${name}\\t%s\\n' "$PWD" "$*" >>"${log}"\n${body}\n`);
		chmodSync(path, 0o755);
		return path;
	};
	f.env.RELEASE_RESERVE_CMD = stub("reserve-stub", reserveRefuses
		? `echo "RESERVATION_CONFLICT: held by a peer" >&2\nexit 1`
		: `: >"${held}"`);
	f.env.RELEASE_RELEASE_CMD = stub("release-stub", `rm "${held}"`);
	f.env.RELEASE_LAND_CMD = stub("land-stub", `[ -f "${held}" ] || { echo "RESERVATION_REQUIRED: the caller holds no exclusive reservation" >&2; exit 93; }
[ -z "${landRefuses ? "1" : ""}" ] || { echo "LAND_PUBLICATION_REFUSED: stub refusal" >&2; exit 1; }
git push -q origin "$2:refs/heads/main"`);
	return { f, log, held, before: originMain(f) };
}

const calls = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => line.split("\t")) : []);

function advanceFresh(f: Fixture) {
	copyFileSync(script, join(f.repo, "scripts/release-local.sh"));
	return runFixture(["bash", join(f.repo, "scripts/release-local.sh"), "--advance-only", "--fresh-main", "--version", "1.2.4"],
		{ cwd: f.repo, env: f.env, floor_s: 240 });
}

test("the advance reserves exactly the commit's paths, lands, then releases exactly those paths", () => {
	const { f, log, held, before } = setup("advance-reserve-order");
	const result = advanceFresh(f);
	const output = decode(result.stdout) + decode(result.stderr);
	expect(result.rc, output).toBe(0);
	const sha = originMain(f);
	expect(sha).not.toBe(before);
	const paths = f.git(f.origin, "diff", "--name-only", `${sha}^`, sha).split("\n");
	expect(paths.length).toBeGreaterThan(1);
	expect(calls(log)).toEqual([
		[f.repo, "reserve-stub", `${paths.join(" ")} --reason ompkit-d8qic --ttl 3600`],
		[f.repo, "land-stub", `--exact-parent ${sha} --apply --yes`],
		[f.repo, "release-stub", paths.join(" ")],
	]);
	expect(existsSync(held)).toBe(false);
}, fixtureDeadlineS(240) * 1_000);

test("a land refusal still releases the reservation and is reported as the land refusal", () => {
	const { f, log, held, before } = setup("advance-reserve-land-refused", { landRefuses: true });
	const result = advanceFresh(f);
	const stderr = decode(result.stderr);
	expect(result.rc, stderr).toBe(5);
	expect(stderr).toContain("NEXT_VERSION_LAND_REFUSED");
	expect(calls(log).map((call) => call[1])).toEqual(["reserve-stub", "land-stub", "release-stub"]);
	expect(existsSync(held)).toBe(false);
	expect(originMain(f)).toBe(before);
}, fixtureDeadlineS(240) * 1_000);

test("a reserve refusal exits 5 with its own code, never calls land and prints the resume line", () => {
	const { f, log, before } = setup("advance-reserve-refused", { reserveRefuses: true });
	const result = advanceFresh(f);
	const stderr = decode(result.stderr);
	expect(result.rc, stderr).toBe(5);
	expect(stderr).toContain("RESERVATION_CONFLICT: held by a peer");
	expect(stderr).toContain("NEXT_VERSION_RESERVE_REFUSED");
	expect(stderr).toContain("--exact-parent");
	expect(calls(log).map((call) => call[1])).toEqual(["reserve-stub", "release-stub"]);
	expect(originMain(f)).toBe(before);
}, fixtureDeadlineS(240) * 1_000);
