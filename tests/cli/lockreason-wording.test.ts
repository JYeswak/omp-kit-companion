import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { releaseScratch, type InspectDeps } from "../../src/scratch.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

/**
 * LOCKREASON1 (ompkit-4vn15, test follow-up ompkit-lockreason-test-90lz0).
 *
 * deleteReleasedNow used to hard-code the busy detail for every reason, so a TYPED refusal - the
 * users lock could not be taken because the state dir carries a group or other bit - was reported
 * as contention: "a `scratch use` holds the dir's users lock; retire it with --now", naming the
 * command that had just failed as the remedy.
 *
 * This pins the wording in-process. Driving the CLI instead needed three process spawns plus a
 * nested bun and did not fit the fast shard (fast-tests (2) went red at da1d3aca6a with that
 * version); one releaseScratch call reaches the same branch in milliseconds.
 *
 * The lock's state dir is <XDG_STATE_HOME>/omp-kit, so a permissive state root means that
 * subdirectory exists with a group or other bit. A 0755 parent whose omp-kit child is absent is
 * NOT the failing condition: the kit creates a missing child 0700 and the lock succeeds.
 */
const root = ownedTmp("lockreason-wording", { autoCleanup: false }).path;
const savedStateHome = process.env.XDG_STATE_HOME;
const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;

afterEach(() => {
	if (savedStateHome === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = savedStateHome;
	if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
	else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
});

const live = {
	signalAlive: () => true, psVisible: () => true, processStart: () => "Mon Oct 20 06:00:00 2026",
	probe: (owner: { pid: number; start: string }) => ({
		state: "live" as const,
		evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: owner.start, stat: "S", signal0: null, reason: "planted" },
	}),
};

/** A state root whose own `omp-kit` directory carries the mode the lock actually checks. */
function stateRoot(label: string, mode: number): string {
	const base = join(root, label);
	const state = join(base, "omp-kit");
	mkdirSync(state, { recursive: true });
	chmodSync(base, 0o700);
	chmodSync(state, mode);
	return base;
}

interface ReleasedFixture { dir: string; scratchRoot: string; home: string }

/** A released scratch dir built by hand: the release path only needs the owner record and the marker. */
function releasedScratch(label: string): ReleasedFixture {
	const base = join(root, label);
	const scratchRoot = join(base, "agent-tmp");
	const dir = join(scratchRoot, `released.${label}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".owner"),
		JSON.stringify({ pid: process.pid, label, repo: base, created: "2026-12-14T00:00:00.000Z" }));
	writeFileSync(join(dir, ".omp-kit-release"), JSON.stringify({ at: "2026-12-14T00:00:00.000Z" }));
	return { dir, scratchRoot, home: base };
}

function releaseUnder(fixture: ReleasedFixture, stateHome: string) {
	process.env.XDG_STATE_HOME = stateHome;
	process.env.OMP_KIT_SCRATCH_ROOTS = fixture.scratchRoot;
	const deps: InspectDeps = {
		liveness: live, run: () => ({ code: 1, stdout: "", stderr: "" }), now: Date.parse("2026-12-14T00:00:00.000Z"),
	};
	return releaseScratch(fixture.dir, fixture.home, deps, { bin: "throwaway", now: true });
}

test("refusal-detail-is-not-contention: a refused users lock is named as a refusal, not as a `scratch use`", () => {
	const fixture = releasedScratch("permissive");
	const released = releaseUnder(fixture, stateRoot("permissive-state", 0o755));

	expect(released.ok).toBe(false);
	expect(released.reason).toBe("users-lock-refused:PERMISSIVE_MODE");
	// The defect: the old detail asserted contention and prescribed the command that had just failed.
	expect(released.detail).not.toContain("a `scratch use` holds");
	expect(released.detail).toContain("not contention");
	expect(released.detail).toContain("chmod 700");
});

test("planted: with the wording split removed, the same refusal claims contention again", () => {
	const helperPath = join(import.meta.dir, "..", "..", "src", "scratch.ts");
	const needle = '\t\tconst contended = reason === undefined || reason === "users-lock-busy";';
	if (!readFileSync(helperPath, "utf8").includes(needle)) throw new Error("LOCKREASON1 mutation site changed");

	const mutantDir = join(root, "mutant");
	mkdirSync(mutantDir, { recursive: true });
	const preload = join(mutantDir, "flatten-reason.ts");
	const marker = join(mutantDir, "loaded");
	writeFileSync(preload, `
import { readFileSync, writeFileSync } from "node:fs";
const helperPath = ${JSON.stringify(helperPath)};
const needle = ${JSON.stringify(needle)};
const marker = ${JSON.stringify(marker)};
Bun.plugin({
	name: "lockreason-mutation",
	setup(builder) {
		builder.onLoad({ filter: /src\\/scratch\\.ts$/ }, () => {
			const source = readFileSync(helperPath, "utf8");
			if (!source.includes(needle)) throw new Error("LOCKREASON1 mutation site changed");
			writeFileSync(marker, "wording-flattened");
			return { contents: source.replace(needle, "\\t\\tconst contended = true;"), loader: "ts" };
		});
	},
});
`);

	const result = runFixture([
		"bun", "test", "--timeout", "60000", "--preload", preload,
		"--test-name-pattern", "refusal-detail-is-not-contention", join(import.meta.dir, "lockreason-wording.test.ts"),
	], { cwd: join(import.meta.dir, "..", ".."), floor_s: 60, label: "lockreason-plant" });
	const decode = new TextDecoder();
	const output = `${decode.decode(result.stdout)}\n${decode.decode(result.stderr)}`;
	expect(readFileSync(marker, "utf8")).toBe("wording-flattened");
	expect(result.rc).toBe(1);
	// With the split removed the same refusal is reported as contention, and the reason collapses
	// to the busy verdict too - which is what the fixed branch is there to prevent.
	expect(output).toContain("now-held-users-lock-busy");
	expect(output).not.toContain("not contention");
}, fixtureDeadlineS(120) * 1_000);

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});
