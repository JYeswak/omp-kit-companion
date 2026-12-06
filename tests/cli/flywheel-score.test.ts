import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { metricBeadSize, metricCloseFlow, metricCommitLinkage, metricFreshness, metricIndexIncidents, metricLandingHygiene, metricLessons, metricSelfPick, metricVerdictCloses, scoreFlywheel, tallyClaims } from "../../src/flywheel-score.ts";

const root = resolve(import.meta.dir, "../..");
const scratchRoot = join(root, "var/agent-tmp");

test("each metric grades A on the good shape and F on the bad shape", () => {
	const known = { "ompkit-aaa": true as const, "ompkit-bbb": true as const };
	expect(metricBeadSize([{ id: "a", status: "in_progress", acceptance_items: [{ checked: false }] }]).grade).toBe("A");
	expect(metricBeadSize([{ id: "a", status: "in_progress", acceptance_items: [{}, {}, {}, {}, {}, {}] }]).grade).toBe("F");
	expect(metricCommitLinkage(["[test] thing ompkit-aaa", "fix ompkit-bbb"], known).grade).toBe("A");
	expect(metricCommitLinkage(["random work", "more work"], known).grade).toBe("F");
	expect(metricSelfPick({ self: 9, dispatched: 1 }).grade).toBe("A");
	expect(metricSelfPick({ self: 0, dispatched: 9 }).grade).toBe("F");
	expect(metricLandingHygiene([{ subject: "[test] x ompkit-aaa", merge: false }], known).grade).toBe("A");
	expect(metricLandingHygiene([{ subject: "drive-by", merge: false }], known).grade).toBe("F");
	expect(metricIndexIncidents(0).grade).toBe("A");
	expect(metricIndexIncidents(2).grade).toBe("F");
	expect(metricCloseFlow(7, 7, 1).grade).toBe("A");
	expect(metricCloseFlow(7, 7, 3).grade).toBe("C");
	expect(metricFreshness(0, 5).grade).toBe("A");
	expect(metricFreshness(5, 5).grade).toBe("F");
	expect(metricVerdictCloses(9, 10).grade).toBe("A");
	expect(metricVerdictCloses(0, 10).grade).toBe("F");
	expect(metricLessons(10, 10).grade).toBe("A");
	expect(metricLessons(0, 10).grade).toBe("F");
});

test("dotted bead ids link in full; truncated prefixes do not", () => {
	const known = { "ompkit-rc-epic-land-fix-release-dogfood-rz5.113": true as const, "ompkit-2w7h": true as const };
	expect(metricCommitLinkage(["[test] thing ompkit-rc-epic-land-fix-release-dogfood-rz5.113", "fix ompkit-2w7h"], known).grade).toBe("A");
	expect(metricCommitLinkage(["[test] thing ompkit-rc-epic-land-fix-release-dogfood-rz5"], known).grade).toBe("F");
	expect(metricLandingHygiene([{ subject: "[test] x ompkit-rc-epic-land-fix-release-dogfood-rz5.113", merge: false }], known).grade).toBe("A");
});

test("bare rz ids resolve to exactly one tracker id", () => {
	const known = {
		"ompkit-rc-epic-land-fix-release-dogfood-rz9.99": true as const,
		"ompkit-rc-epic-land-fix-release-dogfood-rz9.97": true as const,
		"ompkit-other-epic-rz9.97": true as const,
		"ompkit-2w7h": true as const,
	};
	expect(metricCommitLinkage(["fix thing rz9.99"], known).grade).toBe("A");
	expect(metricCommitLinkage(["fix thing rz9.98"], known).grade).toBe("F");
	expect(metricCommitLinkage(["fix thing rz9.97"], known).grade).toBe("F");
});

test("tallyClaims separates self-picks from dispatches inside the window", () => {
	const since = Date.parse("2026-10-01T00:00:00.000Z");
	const events = [[
		{ event_type: "assignee_changed", actor: "SandyLake", new_value: "SandyLake", timestamp: "2026-10-06T00:00:00.000Z" },
		{ event_type: "assignee_changed", actor: "Coord", new_value: "Worker", timestamp: "2026-10-06T00:00:00.000Z" },
		{ event_type: "assignee_changed", actor: "SandyLake", new_value: "", timestamp: "2026-10-06T00:00:00.000Z" },
		{ event_type: "assignee_changed", actor: "Old", new_value: "Old", timestamp: "2020-01-01T00:00:00.000Z" },
		{ event_type: "status_changed", actor: "SandyLake", timestamp: "2026-10-06T00:00:00.000Z" },
	]];
	expect(tallyClaims(events, since)).toEqual({ self: 1, dispatched: 1 });
});

test("unknown bead ids never count as linked; distinct ids count once per commit", () => {
	const known = { "ompkit-aaa": true as const, "ompkit-bbb": true as const };
	expect(metricCommitLinkage(["work ompkit-zzz (not a real bead)"], known).grade).toBe("F");
	expect(metricLandingHygiene([{ subject: "two ompkit-aaa and ompkit-aaa again", merge: false }], known).grade).toBe("A");
	expect(metricLandingHygiene([
		{ subject: "two ompkit-aaa ompkit-bbb", merge: false },
		{ subject: "drive-by with no bead", merge: false },
	], known).grade).toBe("F");
});

test("scoreFlywheel aggregates a planted good week to straight A", () => {
	const now = Date.parse("2026-10-06T12:00:00.000Z");
	const day = "2026-10-05T12:00:00.000Z";
	const issues = [
		{ id: "ompkit-aaa", status: "in_progress", updated_at: day, acceptance_items: [{ checked: true }, { checked: false }] },
		{ id: "ompkit-bbb", status: "closed", created_at: day, updated_at: day },
	];
	const run = (cmd: string[]) => {
		const text = cmd.join(" ");
		if (text.includes(" list ")) return { code: 0, stdout: JSON.stringify({ issues }) };
		if (text.includes("audit log")) return { code: 0, stdout: JSON.stringify({ events: [
			{ event_type: "assignee_changed", actor: "SandyLake", new_value: "SandyLake", timestamp: day },
		] }) };
		if (text.includes(" search ")) return { code: 0, stdout: JSON.stringify({ issues: [] }) };
		if (text.includes("comments")) return { code: 0, stdout: JSON.stringify([
			{ author: "SandyLake", body: "VERDICT box1 PASS\nLesson: plant fixtures first", created_at: day },
		]) };
		const sep = String.fromCharCode(1);
		if (cmd[0] === "git") return { code: 0, stdout: ["aaa1", "[test] x ompkit-aaa", "p0"].join(sep) + "\n" + ["bbb2", "fix ompkit-bbb", "p0"].join(sep) + "\n" };
		throw new Error("unexpected command " + text);
	};
	const grades = Object.fromEntries(scoreFlywheel({ repo: "/repo", beadsDb: "/db", now }, run).map(m => [m.metric, m.grade]));
	expect(grades["bead-size"]).toBe("A");
	expect(grades["commit-linkage"]).toBe("A");
	expect(grades["self-pick"]).toBe("A");
	expect(grades["landing-hygiene"]).toBe("A");
	expect(grades["index-incidents"]).toBe("A");
	expect(grades["close-flow"]).toBe("A");
	expect(grades["freshness"]).toBe("A");
 	expect(grades["verdict-closes"]).toBe("A");
 	expect(grades["lessons"]).toBe("A");
 });

 test("planted: verdict and lesson count from the text field br actually emits", () => {
 	const now = Date.parse("2026-10-06T12:00:00.000Z");
 	const day = "2026-10-05T12:00:00.000Z";
 	const issues = [
 		{ id: "ompkit-aaa", status: "in_progress", updated_at: day, acceptance_items: [{ checked: true }] },
 		{ id: "ompkit-bbb", status: "closed", created_at: day, updated_at: day },
 	];
 	const run = (cmd: string[]) => {
 		const text = cmd.join(" ");
 		if (text.includes(" list ")) return { code: 0, stdout: JSON.stringify({ issues }) };
 		if (text.includes("audit log")) return { code: 0, stdout: JSON.stringify({ events: [] }) };
 		if (text.includes(" search ")) return { code: 0, stdout: JSON.stringify({ issues: [] }) };
 		if (text.includes("comments")) return { code: 0, stdout: JSON.stringify([
 			{ id: 1, issue_id: "ompkit-bbb", author: "SandyLake", text: "VERDICT box1 PASS\nlesson: plant fixtures first", created_at: day },
 		]) };
 		const sep = String.fromCharCode(1);
 		if (cmd[0] === "git") return { code: 0, stdout: ["aaa1", "[test] x ompkit-aaa", "p0"].join(sep) + "\n" };
 		throw new Error("unexpected command " + text);
 	};
 	const grades = Object.fromEntries(scoreFlywheel({ repo: "/repo", beadsDb: "/db", now }, run).map(m => [m.metric, m.grade]));
 	expect(grades["verdict-closes"]).toBe("A");
 	expect(grades["lessons"]).toBe("A");
 });

test("empty samples grade N/A, never A", () => {
	const known = { "ompkit-aaa": true as const };
	expect(metricBeadSize([]).grade).toBe("N/A");
	expect(metricCommitLinkage([], known).grade).toBe("N/A");
	expect(metricSelfPick({ self: 0, dispatched: 0 }).grade).toBe("N/A");
	expect(metricLandingHygiene([], known).grade).toBe("N/A");
	expect(metricCloseFlow(0, 0, null).grade).toBe("N/A");
	expect(metricFreshness(0, 0).grade).toBe("N/A");
	expect(metricVerdictCloses(0, 0).grade).toBe("N/A");
	expect(metricLessons(0, 0).grade).toBe("N/A");
});

test("planted 0/0 week: every denominator metric reads N/A", () => {
	const run = (cmd: string[]) => {
		const text = cmd.join(" ");
		if (text.includes(" list ")) return { code: 0, stdout: JSON.stringify({ issues: [] }) };
		if (text.includes(" search ")) return { code: 0, stdout: JSON.stringify({ issues: [] }) };
		if (cmd[0] === "git") return { code: 0, stdout: "" };
		throw new Error("unexpected command " + text);
	};
	const grades = Object.fromEntries(scoreFlywheel({ repo: "/repo", beadsDb: "/db", now: Date.now() }, run).map(m => [m.metric, m.grade]));
	expect(grades["bead-size"]).toBe("N/A");
	expect(grades["commit-linkage"]).toBe("N/A");
	expect(grades["self-pick"]).toBe("N/A");
	expect(grades["landing-hygiene"]).toBe("N/A");
	expect(grades["index-incidents"]).toBe("A");
	expect(grades["close-flow"]).toBe("N/A");
	expect(grades["freshness"]).toBe("N/A");
	expect(grades["verdict-closes"]).toBe("N/A");
	expect(grades["lessons"]).toBe("N/A");
});

test("git reads run scrubbed of GIT_DIR and GIT_WORK_TREE", () => {
	const seen: Record<string, string>[] = [];
	const run = (cmd: string[], env?: Record<string, string>) => {
		if (cmd[0] === "git") {
			if (env) seen.push(env);
			return { code: 0, stdout: "" };
		}
		return { code: 0, stdout: JSON.stringify({ issues: [] }) };
	};
	const savedDir = process.env.GIT_DIR, savedWork = process.env.GIT_WORK_TREE;
	process.env.GIT_DIR = "/poisoned";
	process.env.GIT_WORK_TREE = "/poisoned";
	try {
		scoreFlywheel({ repo: "/repo", beadsDb: "/db", now: Date.now() }, run);
	} finally {
		if (savedDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = savedDir;
		if (savedWork === undefined) delete process.env.GIT_WORK_TREE; else process.env.GIT_WORK_TREE = savedWork;
	}
	expect(seen.length).toBe(1);
	expect(seen[0]).not.toHaveProperty("GIT_DIR");
	expect(seen[0]).not.toHaveProperty("GIT_WORK_TREE");
});

// SCORECACHE1 (ompkit-kutup): the cache and the deadline. The module under test is loaded through
// SCORE_MODULE so the planted box can point it at the parent commit's copy.
const scoreModule = await import(process.env.SCORE_MODULE ?? "../../src/flywheel-score.ts");
const cachedScore: typeof scoreFlywheel = scoreModule.scoreFlywheel;

const cacheNow = Date.parse("2026-10-06T12:00:00.000Z");
const cacheDay = "2026-10-05T12:00:00.000Z";

/** Two in-progress and two closed beads touched in the window; counts every call by kind. */
function countingRun() {
	const calls = { total: 0, perIssue: 0 };
	const issues = [
		{ id: "ompkit-aaa", status: "in_progress", updated_at: cacheDay, acceptance_items: [{ checked: true }] },
		{ id: "ompkit-bbb", status: "in_progress", updated_at: cacheDay, acceptance_items: [{ checked: true }] },
		{ id: "ompkit-ccc", status: "closed", created_at: cacheDay, updated_at: cacheDay },
		{ id: "ompkit-ddd", status: "closed", created_at: cacheDay, updated_at: cacheDay },
	];
	const run = (cmd: string[]) => {
		calls.total++;
		const text = cmd.join(" ");
		if (text.includes(" list ")) return { code: 0, stdout: JSON.stringify({ issues }) };
		if (text.includes("audit log")) { calls.perIssue++; return { code: 0, stdout: JSON.stringify({ events: [] }) }; }
		if (text.includes(" search ")) return { code: 0, stdout: JSON.stringify({ issues: [] }) };
		if (text.includes("comments")) { calls.perIssue++; return { code: 0, stdout: JSON.stringify([{ text: "VERDICT box1 PASS\nlesson: x", created_at: cacheDay }]) }; }
		if (cmd[0] === "git") return { code: 0, stdout: ["aaa1", "[test] x ompkit-aaa", "p0"].join(String.fromCharCode(1)) + "\n" };
		throw new Error("unexpected command " + text);
	};
	return { run, calls };
}

function cacheFixture() {
	const dir = ownedTmp("flywheel-cache").path;
	const repo = join(dir, "repo");
	mkdirSync(repo);
	return { dir, repo, cacheDir: join(dir, "cache"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("cache: a second run inside the window makes zero RunFn calls and returns the first result", () => {
	const fixture = cacheFixture();
	try {
		const { run, calls } = countingRun();
		const input = { repo: fixture.repo, beadsDb: "/db", now: cacheNow, cacheDir: fixture.cacheDir, head: () => "h1", trackerFingerprint: () => "t1" };
		const first = cachedScore(input, run);
		const callsAfterFirst = calls.total;
		expect(callsAfterFirst).toBeGreaterThan(0);
		// self-pick has no claims, so the first result carries a NaN value that must survive the JSON round trip.
		expect(first.some((metric: { value: number }) => Number.isNaN(metric.value))).toBe(true);
		const second = cachedScore({ ...input, now: cacheNow + 60_000 }, run);
		expect(calls.total).toBe(callsAfterFirst);
		expect(second).toEqual(first);
	} finally {
		fixture.cleanup();
	}
});

test("cache: a new bead, a new HEAD or an expired entry recomputes", () => {
	const fixture = cacheFixture();
	try {
		const { run, calls } = countingRun();
		let head = "h1", fingerprint = "t1";
		const input = { repo: fixture.repo, beadsDb: "/db", now: cacheNow, cacheDir: fixture.cacheDir, cacheTtlMs: 1000, head: () => head, trackerFingerprint: () => fingerprint };
		cachedScore(input, run);
		let seen = calls.total;
		fingerprint = "t2"; // a new bead changes the tracker fingerprint
		cachedScore(input, run);
		expect(calls.total).toBeGreaterThan(seen);
		seen = calls.total;
		head = "h2";
		cachedScore(input, run);
		expect(calls.total).toBeGreaterThan(seen);
		seen = calls.total;
		cachedScore(input, run);
		expect(calls.total).toBe(seen); // same key again, still inside the window
		cachedScore({ ...input, now: cacheNow + 5000 }, run);
		expect(calls.total).toBeGreaterThan(seen); // past cacheTtlMs
	} finally {
		fixture.cleanup();
	}
});

test("cache: no cacheDir means no cache and no key work", () => {
	const { run, calls } = countingRun();
	const input = { repo: "/repo", beadsDb: "/db", now: cacheNow, head: () => { throw new Error("head must not be read without a cache"); } };
	cachedScore(input, run);
	const seen = calls.total;
	cachedScore(input, run);
	expect(calls.total).toBe(seen * 2);
});

test("cache: a clock past the deadline stops per-issue calls, prints UNKNOWN and is never cached", () => {
	const fixture = cacheFixture();
	try {
		const { run, calls } = countingRun();
		// The clock reads one second per per-issue call issued so far; the 2500 ms deadline therefore allows three.
		const input = {
			repo: fixture.repo, beadsDb: "/db", now: cacheNow, cacheDir: fixture.cacheDir, head: () => "h1", trackerFingerprint: () => "t1",
			deadlineMs: 2500, clock: () => calls.perIssue * 1000,
		};
		const metrics = cachedScore(input, run);
		expect(calls.perIssue).toBe(3);
		const byName = Object.fromEntries(metrics.map((metric: { metric: string }) => [metric.metric, metric]));
		for (const name of ["self-pick", "verdict-closes", "lessons"]) {
			expect(byName[name].display).toBe("UNKNOWN");
			expect(byName[name].grade).toBe("N/A");
			expect(byName[name].detail).toBe("deadline 2500 reached after 3 of 6 calls");
		}
		expect(byName["bead-size"].grade).toBe("A");
		expect(byName["commit-linkage"].grade).toBe("A");
		// A truncated result is not a result to reuse: the next run issues per-issue calls again.
		cachedScore(input, run);
		expect(calls.perIssue).toBeGreaterThan(3);
	} finally {
		fixture.cleanup();
	}
});

test("cache: the audit calls finishing inside the deadline leave self-pick scored", () => {
	const { run, calls } = countingRun();
	// Four audit calls then comments; the deadline lands on the second comments call.
	const metrics = cachedScore({ repo: "/repo", beadsDb: "/db", now: cacheNow, deadlineMs: 4500, clock: () => calls.perIssue * 1000 }, run);
	expect(calls.perIssue).toBe(5);
	const byName = Object.fromEntries(metrics.map((metric: { metric: string }) => [metric.metric, metric]));
	expect(byName["self-pick"].display).not.toBe("UNKNOWN");
	expect(byName["verdict-closes"].display).toBe("UNKNOWN");
	expect(byName["verdict-closes"].detail).toBe("deadline 4500 reached after 5 of 6 calls");
});
