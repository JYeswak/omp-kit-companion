import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { brFindOpenMainRed } from "../../src/main-red-beads.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { pollRepos, readWorkflowShapes, validateGateList, type CiCacheFile, type CiFetchResponse } from "../../src/ci-cache.ts";
import {
	emptyMainRedState,
	newestObservation,
	parseBrCreateId,
	readGateListFile,
	resolveJobAuthority,
	runCiPollerMainRed,
	tickCheckReds,
	tickMainRed,
	tickStall,
	isWatchedGatePath,
	type CheckObservation,
	type GateListFile,
	type MainRedDeps,
	type MainRedStateFile,
} from "../../src/main-red.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Releaseongreen1c (MAINREDP0): the candidate's ci-poller tick opens
// check-keyed P0 beads and runs the stall watchdog. The parent tick wrote
// only a 10-run CI cache page and opened no bead; every box below replays
// Board-never-answers fixtures and asserts the Board-independent durable
// br effect. Timeouts ride the shared wallclock fixture deadline.
setDefaultTimeout(fixtureDeadlineS() * 1000);

const savedToken = process.env.GITHUB_TOKEN;
beforeEach(() => {
	process.env.GITHUB_TOKEN = "releaseongreen-red-main-fixture-token";
});
afterEach(() => {
	if (savedToken === undefined) delete process.env.GITHUB_TOKEN;
	else process.env.GITHUB_TOKEN = savedToken;
});

interface StoredBead {
	id: string;
	title: string;
	body: string;
	assignee: string | null;
	closed: string | null;
}

interface FixtureBoard {
	beads: Map<string, StoredBead>;
	notices: string[];
	openBead: MainRedDeps["openBead"];
	closeBead: MainRedDeps["closeBead"];
	notice: MainRedDeps["notice"];
}

function fixtureBoard(notice: MainRedDeps["notice"] | null = null): FixtureBoard {
	const beads = new Map<string, StoredBead>();
	const notices: string[] = [];
	let seq = 0;
	const board: FixtureBoard = {
		beads,
		notices,
		openBead: async (input) => {
			seq += 1;
			const id = `test-p0-${seq}`;
			beads.set(id, { id, title: input.title, body: input.body, assignee: input.assignee, closed: null });
			return id;
		},
		closeBead: async (beadId, comment) => {
			const bead = beads.get(beadId);
			if (bead === undefined) throw new Error(`unknown bead ${beadId}`);
			bead.closed = comment;
		},
		notice: notice ?? (async (message) => {
			notices.push(message);
		}),
	};
	return board;
}

/** The Board never answers: notices pend forever and must never block the tick. */
function neverAnsweringNotice(seen: string[]): MainRedDeps["notice"] {
	return (message) => {
		seen.push(message);
		return new Promise<void>(() => {});
	};
}

const GATE: GateListFile = {
	version: 1,
	checks: [
		{ name: "ci-fast", workflow: "ci.yml", job: "fast" },
		{ name: "lint-status", statusContext: "lint-status" },
	],
	stall: { windowS: 2400, qualifyOwner: null },
};

const SHA_A = "aaa00000000000000000000000000000000000001";
const SHA_B = "bbb00000000000000000000000000000000000002";
const SHA_C = "ccc00000000000000000000000000000000000003";

function failedRun(checkName: string, sha: string, attempt: number | null = 1, observedAtMs: number | null = null, seqId = 1): CheckObservation {
	return { checkName, sha, attempt, observedAtMs, seqId, conclusion: "failure", status: "completed",
		producer: { workflow: "ci.yml", job: "fast" },
		logUrl: `https://example.invalid/runs/1/attempts/${attempt ?? "unknown"}`, resultId: `check-run:1:${seqId}`,
		isStatus: false };
}

function greenRun(checkName: string, sha: string, attempt: number | null = 1, observedAtMs: number | null = null, seqId = 9): CheckObservation {
	return { ...failedRun(checkName, sha, attempt, observedAtMs, seqId), conclusion: "success", resultId: `check-run:9:${seqId}` };
}

function failedStatus(checkName: string, sha: string, observedAtMs: number | null = null, seqId = 5): CheckObservation {
	return { checkName, sha, attempt: null, observedAtMs, seqId, conclusion: "failure", status: "completed",
		producer: { statusContext: checkName },
		logUrl: "https://example.invalid/status/1", resultId: `status:${checkName}:${sha}`,
		isStatus: true };
}

test("check keyed p0", async () => {
	const seen: string[] = [];
	const board = fixtureBoard(neverAnsweringNotice(seen));
	const state: MainRedStateFile = emptyMainRedState();
	const nowMs = 1_000_000;

	// One failed gate check opens one P0 keyed by check name in the same
	// tick, even though the Board never answers the notice.
	const reds = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_A, observations: [failedRun("ci-fast", SHA_A)],
		trailerOwnerFor: () => "trailer-owner",
		nowMs,
	}, board);
	expect(reds.opened).toHaveLength(1);
	const beadId = reds.opened[0] as string;
	const incident = state.reds["ci-fast"];
	expect(incident?.beadId).toBe(beadId);
	expect(incident?.sha).toBe(SHA_A);
	expect(incident?.attempt).toBe(1);
	const stored = board.beads.get(beadId);
	expect(stored?.body).toContain(SHA_A);
	expect(stored?.body).toContain("https://example.invalid/runs/1/attempts/1");
	expect(stored?.body).toContain("trailer-owner");
	expect(stored?.assignee).toBe("trailer-owner");
	// The notice was issued (Board-independent record); the pending Board
	// answer did not block the tick reaching this assertion.
	expect(seen).toHaveLength(1);

	// A failed commit status is handled immediately in the same tick.
	const statusTick = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_A, observations: [failedRun("ci-fast", SHA_A), failedStatus("lint-status", SHA_A)],
		trailerOwnerFor: () => null,
		nowMs: nowMs + 1000,
	}, board);
	expect(statusTick.opened).toHaveLength(1);
	expect(state.reds["lint-status"]?.sha).toBe(SHA_A);

	// The key is the check name, not the SHA: the newest observation wins by
	// real ordering (attempt, result time, API id) with no color preference.
	// A rerun attempt outranks an older attempt even when the older is newer
	// by wall clock and red: attempt 2 red beats attempt 1 green.
	const rerunRed = failedRun("ci-fast", SHA_A, 2, 1000, 3);
	const firstGreen = greenRun("ci-fast", SHA_A, 1, 2000, 4);
	expect(newestObservation([firstGreen, rerunRed])).toBe(rerunRed);
	// Full ties resolve by higher API id in both color directions: no thumb
	// on the scale for red.
	const tieRed = failedRun("ci-fast", SHA_A, 1, 1000, 7);
	const tieGreen = greenRun("ci-fast", SHA_A, 1, 1000, 8);
	expect(newestObservation([tieRed, tieGreen])).toBe(tieGreen);
	expect(newestObservation([tieGreen, tieRed])).toBe(tieGreen);
	const tieRedNewer = failedRun("ci-fast", SHA_A, 1, 1000, 10);
	const tieGreenOlder = greenRun("ci-fast", SHA_A, 1, 1000, 9);
	expect(newestObservation([tieGreenOlder, tieRedNewer])).toBe(tieRedNewer);
	// Unknown attempts sort below any numbered attempt; later result time
	// wins among unknowns (status ordering by updated_at).
	const unknownOld = failedStatus("lint-status", SHA_A, 1000, 5);
	const unknownNew = { ...greenRun("lint-status", SHA_A, null, 2000, 6), isStatus: true };
	expect(newestObservation([unknownOld, unknownNew])).toBe(unknownNew);
	expect(newestObservation([failedRun("ci-fast", SHA_A, 1, 5000, 2), failedRun("ci-fast", SHA_A, null, 6000, 3)])?.attempt).toBe(1);

	// Only an exact-authority green on the bound newest main SHA closes it.
	const foreignGreen = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_A,
		observations: [{ ...greenRun("ci-fast", SHA_A), producer: { workflow: "evil.yml", job: "fast" } }],
		trailerOwnerFor: () => null,
		nowMs: nowMs + 2000,
	}, board);
	expect(foreignGreen.closed).toHaveLength(0);
	expect(state.reds["ci-fast"]).toBeDefined();

	const closed = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_A, observations: [greenRun("ci-fast", SHA_A), failedStatus("lint-status", SHA_A)],
		trailerOwnerFor: () => null,
		nowMs: nowMs + 3000,
	}, board);
	expect(closed.closed).toEqual([beadId]);
	expect(state.reds["ci-fast"]).toBeUndefined();
	expect(board.beads.get(beadId)?.closed).toContain(SHA_A);
}, fixtureDeadlineS() * 1000);

test("control red main", async () => {
	const seen: string[] = [];
	const board = fixtureBoard(neverAnsweringNotice(seen));
	const state: MainRedStateFile = emptyMainRedState();
	const nowMs = 2_000_000;

	await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_A, observations: [failedRun("ci-fast", SHA_A)],
		trailerOwnerFor: () => null,
		nowMs,
	}, board);
	const firstId = state.reds["ci-fast"]?.beadId;
	expect(firstId).toBeDefined();

	// A second failure of the same check keeps one P0 across SHAs.
	const second = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_B, observations: [failedRun("ci-fast", SHA_B, 1)],
		trailerOwnerFor: () => null,
		nowMs: nowMs + 1000,
	}, board);
	expect(second.opened).toHaveLength(0);
	expect(state.reds["ci-fast"]?.beadId).toBe(firstId);
	expect(state.reds["ci-fast"]?.sha).toBe(SHA_B);
	expect(state.reds["ci-fast"]?.evidenceShas).toEqual([SHA_A, SHA_B]);
	expect([...board.beads.values()].filter((bead) => bead.closed === null)).toHaveLength(1);

	// A paginated check list is fully read into persisted cursors: the
	// parent read one 10-run page; the candidate follows rel=next pages.
	const seenUrls: string[] = [];
	const cache: CiCacheFile = { version: 1, repos: {} };
	const fetch = async (url: string): Promise<CiFetchResponse> => {
		seenUrls.push(url);
		if (!url.includes("page=2")) {
			return { status: 200,
				headers: { link: `<https://api.example.invalid/runs?page=2>; rel="next", <https://api.example.invalid/runs?page=2>; rel="last"` },
				json: async () => ({ workflow_runs: [
					{ id: 1, name: "ci", head_branch: "main", head_sha: SHA_A, status: "completed", conclusion: "failure", created_at: "2026-12-23T00:00:00Z", updated_at: "2026-12-23T00:01:00Z" },
					{ id: 2, name: "ci", head_branch: "main", head_sha: SHA_B, status: "completed", conclusion: "failure", created_at: "2026-12-23T00:02:00Z", updated_at: "2026-12-23T00:03:00Z" },
				] }) };
		}
		return { status: 200, headers: {},
			json: async () => ({ workflow_runs: [
				{ id: 3, name: "ci", head_branch: "main", head_sha: SHA_C, status: "completed", conclusion: "success", created_at: "2026-12-23T00:04:00Z", updated_at: "2026-12-23T00:05:00Z" },
			] }) };
	};
	const pollResult = await pollRepos({ fetch, nowMs }, cache, ["o/r"]);
	expect(pollResult.repos["o/r"]?.runs).toBe(3);
	expect(cache.repos["o/r"]?.runs).toHaveLength(3);
	expect(cache.repos["o/r"]?.pages_read).toBe(2);
	expect(cache.repos["o/r"]?.cursor_next).toBeNull();
	expect(seenUrls[0]).toContain("per_page=100");

	// The P0 bead is durably created in the tracker in the same tick even
	// when the Board never answers; notice completion is not the assertion.
	const pending: string[] = [];
	const silent = fixtureBoard(neverAnsweringNotice(pending));
	const fresh: MainRedStateFile = emptyMainRedState();
	const ticked = await tickMainRed(fresh, {
		gate: GATE, mainSha: SHA_A, observations: [failedRun("ci-fast", SHA_A)],
		trailerOwnerFor: () => null, currentBoundGreen: false, nowMs,
	}, silent);
	expect(ticked.opened).toHaveLength(1);
	expect(silent.beads.size).toBe(1);

	// A same-name stale green (older SHA) cannot close the bound newest SHA.
	const stale = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_B, observations: [greenRun("ci-fast", SHA_A)],
		trailerOwnerFor: () => null,
		nowMs: nowMs + 2000,
	}, board);
	expect(stale.closed).toHaveLength(0);
	expect(state.reds["ci-fast"]?.beadId).toBe(firstId);

	// An exact-authority green on the bound newest main SHA closes it.
	const done = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_B, observations: [greenRun("ci-fast", SHA_B)],
		trailerOwnerFor: () => null,
		nowMs: nowMs + 3000,
	}, board);
	expect(done.closed).toEqual([firstId]);
}, fixtureDeadlineS() * 1000);

test("poller stall p0", async () => {
	const seen: string[] = [];
	const board = fixtureBoard(neverAnsweringNotice(seen));
	const state: MainRedStateFile = emptyMainRedState();
	const firstObserved = 3_000_000;

	// The parent opens no P0 when newest main has no hosted green; the
	// candidate keeps one open stall incident across main tip moves.
	const opened0 = await tickStall(state, {
		mainSha: SHA_A, currentBoundGreen: false, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved,
	}, board);
	expect(opened0.opened).toHaveLength(0);
	expect(state.stall?.firstObservedMs).toBe(firstObserved);

	// Main advances before the window: the clock never resets per SHA, the
	// latest SHA appends as evidence, and no per-SHA P0 opens.
	const moved = await tickStall(state, {
		mainSha: SHA_B, currentBoundGreen: false, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved + 1000,
	}, board);
	expect(moved.opened).toHaveLength(0);
	expect(state.stall?.firstObservedMs).toBe(firstObserved);
	expect(state.stall?.latestSha).toBe(SHA_B);
	expect(state.stall?.evidenceShas).toEqual([SHA_A, SHA_B]);
	expect(state.stall?.beadId).toBeNull();

	// At 2400 s since first observed exactly one P0 opens, assigned from
	// poller config, with one best-effort vb notice.
	const fired = await tickStall(state, {
		mainSha: SHA_B, currentBoundGreen: false, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved + 2_400_000,
	}, board);
	expect(fired.opened).toHaveLength(1);
	const stallId = fired.opened[0] as string;
	expect(state.stall?.beadId).toBe(stallId);
	expect(board.beads.get(stallId)?.assignee).toBe("qa-owner");
	expect(seen).toHaveLength(1);

	// An older authoritative green does not close it: the latest SHA is
	// still without a bound-authority green.
	const older = await tickStall(state, {
		mainSha: SHA_B, currentBoundGreen: false, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved + 2_401_000,
	}, board);
	expect(older.closed).toHaveLength(0);
	expect(older.opened).toHaveLength(0);

	// A current bound-authority green closes it.
	const cleared = await tickStall(state, {
		mainSha: SHA_B, currentBoundGreen: true, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved + 2_402_000,
	}, board);
	expect(cleared.closed).toEqual([stallId]);
	expect(state.stall).toBeNull();
}, fixtureDeadlineS() * 1000);

test("control stall owner fallback", async () => {
	const board = fixtureBoard();
	const state: MainRedStateFile = emptyMainRedState();
	const firstObserved = 4_000_000;

	// A configured owner assigns the stall P0.
	await tickStall(state, {
		mainSha: SHA_A, currentBoundGreen: false, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved,
	}, board);
	const withOwner = await tickStall(state, {
		mainSha: SHA_A, currentBoundGreen: false, qualifyOwner: "qa-owner", windowMs: 2_400_000, nowMs: firstObserved + 2_400_000,
	}, board);
	expect(withOwner.opened).toHaveLength(1);
	expect(board.beads.get(withOwner.opened[0] as string)?.assignee).toBe("qa-owner");

	// With none configured the P0 opens unassigned at P0 severity.
	const unassigned = fixtureBoard();
	const fresh: MainRedStateFile = emptyMainRedState();
	await tickStall(fresh, {
		mainSha: SHA_A, currentBoundGreen: false, qualifyOwner: null, windowMs: 2_400_000, nowMs: firstObserved,
	}, unassigned);
	const fired = await tickStall(fresh, {
		mainSha: SHA_A, currentBoundGreen: false, qualifyOwner: null, windowMs: 2_400_000, nowMs: firstObserved + 2_400_000,
	}, unassigned);
	expect(fired.opened).toHaveLength(1);
	expect(unassigned.beads.get(fired.opened[0] as string)?.assignee).toBeNull();

	// Hosted green before 2400 s opens none.
	const early: MainRedStateFile = emptyMainRedState();
	await tickStall(early, {
		mainSha: SHA_A, currentBoundGreen: false, qualifyOwner: null, windowMs: 2_400_000, nowMs: firstObserved,
	}, board);
	const calmed = await tickStall(early, {
		mainSha: SHA_A, currentBoundGreen: true, qualifyOwner: null, windowMs: 2_400_000, nowMs: firstObserved + 1000,
	}, board);
	expect(calmed.opened).toHaveLength(0);
	expect(early.stall).toBeNull();

	// Main advancing every <2400 s for >2400 s still yields exactly one P0.
	const rolling: MainRedStateFile = emptyMainRedState();
	let totalOpened = 0;
	const shas = [SHA_A, SHA_B, SHA_C, SHA_A, SHA_B, SHA_C];
	for (let index = 0; index < shas.length; index += 1) {
		const ticked = await tickStall(rolling, {
			mainSha: shas[index] as string, currentBoundGreen: false, qualifyOwner: null,
			windowMs: 2_400_000, nowMs: firstObserved + index * 500_000,
		}, board);
		totalOpened += ticked.opened.length;
	}
	expect(totalOpened).toBe(1);
	expect(rolling.stall?.beadId).not.toBeNull();
	// Duplicates open one P0: further ticks reuse the recorded bead.
	const duplicate = await tickStall(rolling, {
		mainSha: SHA_C, currentBoundGreen: false, qualifyOwner: null,
		windowMs: 2_400_000, nowMs: firstObserved + 3_100_000,
	}, board);
	expect(duplicate.opened).toHaveLength(0);

	// Only a current bound-authority green closes it.
	const stays = await tickStall(rolling, {
		mainSha: SHA_C, currentBoundGreen: false, qualifyOwner: null,
		windowMs: 2_400_000, nowMs: firstObserved + 3_200_000,
	}, board);
	expect(stays.closed).toHaveLength(0);
	const stallId = rolling.stall?.beadId as string;
	const closes = await tickStall(rolling, {
		mainSha: SHA_C, currentBoundGreen: true, qualifyOwner: null,
		windowMs: 2_400_000, nowMs: firstObserved + 3_300_000,
	}, board);
	expect(closes.closed).toEqual([stallId]);
}, fixtureDeadlineS() * 1000);

test("br create output shape", () => {
	// The real `br create` prints `✓ Created <id>: <title>`: the parser
	// returns the id from that shape, tolerates log noise around it, keeps
	// accepting a bare id, and yields null (caller throws with evidence)
	// for failure output instead of recording garbage.
	expect(parseBrCreateId("✓ Created ompkit-vn0ney: Probe title\n")).toBe("ompkit-vn0ney");
	expect(parseBrCreateId("some log line\n✓ Created br-abc_1.2: Title here\n")).toBe("br-abc_1.2");
	expect(parseBrCreateId("ompkit-vn0ney\n")).toBe("ompkit-vn0ney");
	expect(parseBrCreateId("")).toBeNull();
	expect(parseBrCreateId("error: unknown flag --bogus\n")).toBeNull();
	expect(parseBrCreateId("Created:\n")).toBeNull();
}, fixtureDeadlineS() * 1000);

test("close advances across SHAs", async () => {
	const board = fixtureBoard();
	const state: MainRedStateFile = emptyMainRedState();
	const gate: GateListFile = {
		version: 1,
		checks: [{ name: "fast-tests", workflow: "CI", job: "fast-tests" }],
		stall: { windowS: 2400, qualifyOwner: null },
	};
	const nowMs = 5_000_000;
	const redA: CheckObservation = { checkName: "fast-tests", sha: SHA_A, attempt: 1,
		observedAtMs: 1000, seqId: 11, conclusion: "failure", status: "completed",
		producer: { workflow: "CI", job: "fast-tests" },
		logUrl: "https://example.invalid/runs/11", resultId: "check-run:11", isStatus: false };
	const greenA: CheckObservation = { ...redA, conclusion: "success", observedAtMs: 1500, seqId: 12, resultId: "check-run:12" };
	const greenB: CheckObservation = { ...redA, sha: SHA_B, conclusion: "success", observedAtMs: 2500, seqId: 13, resultId: "check-run:13" };
	const foreignB: CheckObservation = { ...greenB, producer: { workflow: "Evil", job: "fast-tests" } };

	// Red on SHA_A opens the P0 bound to tip SHA_A.
	await tickCheckReds(state, { gate, mainSha: SHA_A, observations: [redA],
		trailerOwnerFor: () => "owner-a", nowMs }, board);
	const beadId = state.reds["fast-tests"]?.beadId;
	expect(beadId).toBeDefined();

	// Main advances; only a stale same-name green is observed. The P0 stays
	// open AND the binding advances to the new tip.
	const stale = await tickCheckReds(state, { gate, mainSha: SHA_B, observations: [greenA],
		trailerOwnerFor: () => null, nowMs: nowMs + 1000 }, board);
	expect(stale.closed).toHaveLength(0);
	expect(state.reds["fast-tests"]?.beadId).toBe(beadId);
	expect(state.reds["fast-tests"]?.sha).toBe(SHA_B);
	expect(state.reds["fast-tests"]?.evidenceShas).toEqual([SHA_A, SHA_B]);

	// A foreign green on the bound tip cannot close either.
	const foreign = await tickCheckReds(state, { gate, mainSha: SHA_B, observations: [foreignB],
		trailerOwnerFor: () => null, nowMs: nowMs + 2000 }, board);
	expect(foreign.closed).toHaveLength(0);
	expect(state.reds["fast-tests"]?.beadId).toBe(beadId);

	// The exact-authority green on the newer bound main SHA closes it:
	// red SHA_A then green SHA_B is a close, not a stuck P0.
	const done = await tickCheckReds(state, { gate, mainSha: SHA_B, observations: [greenB],
		trailerOwnerFor: () => null, nowMs: nowMs + 3000 }, board);
	expect(done.closed).toEqual([beadId]);
	expect(state.reds["fast-tests"]).toBeUndefined();
}, fixtureDeadlineS() * 1000);

test("gate list matches real workflows", () => {
	const repoRoot = join(import.meta.dir, "..", "..");
	const gate = readGateListFile(join(repoRoot, ".github", "main-gate-checks.json"));
	expect(gate).not.toBeNull();
	const shapes = readWorkflowShapes(join(repoRoot, ".github", "workflows"));
	expect(shapes.length).toBeGreaterThan(0);
	// Every configured gate check resolves to a real workflow display name
	// and a real job id: fictitious ci-fast/ci-long-core/qualify-release
	// entries fail here.
	expect(validateGateList(gate as GateListFile, shapes)).toEqual([]);

	// A gate naming a missing workflow or job is reported, not matched.
	const bad = validateGateList({ version: 1, checks: [
		{ name: "ghost", workflow: "No Such Workflow", job: "fast" },
		{ name: "badjob", workflow: shapes[0]?.workflowName ?? "", job: "no-such-job" },
	], stall: null } as unknown as GateListFile, shapes);
	expect(bad).toHaveLength(2);
	expect(bad[0]).toContain("No Such Workflow");
	expect(bad[1]).toContain("no-such-job");
}, fixtureDeadlineS() * 1000);

test("jobs authority feeds newest ordering", async () => {
	// The Jobs API resolves exact workflow_name + run_attempt per check-run;
	// failures degrade to the hint with unknown attempt, never to a throw.
	const okFetch = (async (url: string) => {
		if (url.includes("/actions/jobs/77")) {
			return { status: 200, headers: {},
				json: async () => ({ workflow_name: "CI", run_attempt: 2, head_sha: SHA_A }) };
		}
		return { status: 404, headers: {}, json: async () => ({}) };
	});
	const authority = await resolveJobAuthority(okFetch, "o/r", 77, {});
	expect(authority).toEqual({ workflow: "CI", attempt: 2, headSha: SHA_A });
	expect(await resolveJobAuthority(okFetch, "o/r", 78, {})).toBeNull();

	// End to end through the poller body: the resolved attempt reaches the
	// durable bead record, and a Jobs outage still opens the P0.
	const gate: GateListFile = {
		version: 1,
		checks: [{ name: "fast-tests", workflow: "CI", job: "fast-tests" }],
		stall: { windowS: 2400, qualifyOwner: "qa-owner" },
	};
	const board = fixtureBoard();
	const bodyFetch = (async (url: string) => {
		if (url.includes("/actions/jobs/")) {
			return { status: 200, headers: {},
				json: async () => ({ workflow_name: "CI", run_attempt: 2, head_sha: SHA_A }) };
		}
		if (url.includes("/check-runs")) {
			return { status: 200, headers: {},
				json: async () => ({ check_runs: [{ id: 77, name: "fast-tests", head_sha: SHA_A,
					status: "completed", conclusion: "failure", html_url: "https://example.invalid/runs/77",
					started_at: "2026-12-23T00:00:00Z", completed_at: "2026-12-23T00:01:00Z" }] }) };
		}
		return { status: 200, headers: {}, json: async () => [] };
	});
	const ticked = await runCiPollerMainRed(emptyMainRedState(), gate,
		[{ repo: "o/r", path: null, mainSha: SHA_A }],
		() => "CI",
		{ fetch: bodyFetch, authHeaders: () => ({}), trailerOwner: () => "owner-a",
			openBead: board.openBead, closeBead: board.closeBead, notice: board.notice },
		6_000_000);
	expect(ticked.opened).toHaveLength(1);
	expect(board.beads.get(ticked.opened[0] as string)?.body).toContain("attempt: 2");
}, fixtureDeadlineS() * 1000);

test("br recovery query handles in_progress, unknown shape and refusal", async () => {
	const binDir = ownedTmp("mainred-br").path;
	const root = ownedTmp("mainred-repo").path;
	const bin = join(binDir, "br");
	const repo = join(root, "repo");
	mkdirSync(join(repo, ".beads"), { recursive: true });
	const fake = async (body: string, rc = 0) => {
		writeFileSync(bin, `#!/bin/sh\nprintf '%s' '${body}'\nexit ${rc}\n`);
		chmodSync(bin, 0o755);
		const old = process.env.PATH;
		process.env.PATH = `${binDir}:${old ?? ""}`;
		try { return await brFindOpenMainRed(repo, "ci-fast"); }
		finally { process.env.PATH = old; }
	};
	expect(await fake(JSON.stringify({ issues: [{ id: "p0", title: "P0 main red: ci-fast x", status: "in_progress" }] }))).toBe("p0");
	await expect(fake(JSON.stringify({ unexpected: [] }))).rejects.toThrow("MAIN_RED_OPEN_QUERY_UNKNOWN");
	await expect(fake("{}", 1)).rejects.toThrow("MAIN_RED_OPEN_QUERY_UNKNOWN");
});

test("real check-run fixtures cover every watched gate and open the two red tickets", async () => {
	const gate = readGateListFile(join(import.meta.dir, "..", "..", ".github", "main-gate-checks.json"));
	expect(gate).not.toBeNull();
	const red = await Bun.file(join(import.meta.dir, "..", "fixtures", "main-red", "02388cc5-red.json")).json() as { check_runs: Record<string, unknown>[] };
	const green = await Bun.file(join(import.meta.dir, "..", "fixtures", "main-red", "e2227b1c-green.json")).json() as { check_runs: Record<string, unknown>[] };
	const names = new Set(red.check_runs.map((row) => row.name));
	for (const check of gate!.checks) expect(names.has(check.name), `missing watched gate ${check.name}`).toBe(true);
	const observations = (fixture: { check_runs: Record<string, unknown>[] }, sha: string): CheckObservation[] => fixture.check_runs
		.filter((row) => typeof row.name === "string")
		.map((row) => ({
			checkName: row.name as string, sha, attempt: null, observedAtMs: null, seqId: typeof row.id === "number" ? row.id : 0,
			conclusion: typeof row.conclusion === "string" || row.conclusion === null ? row.conclusion : null,
			status: typeof row.status === "string" ? row.status : "unknown",
			producer: { workflow: (gate!.checks.find((check) => check.name === row.name)?.workflow ?? "CI"), job: row.name as string },
			logUrl: typeof row.html_url === "string" ? row.html_url : "", resultId: `check-run:${String(row.id)}`, isStatus: false,
		}));
	const redBoard = fixtureBoard();
	const redState = emptyMainRedState();
	await tickCheckReds(redState, { gate: gate!, mainSha: "02388cc5f2808b0f283151b69663d08e21caadf2", observations: observations(red, "02388cc5f2808b0f283151b69663d08e21caadf2"), trailerOwnerFor: () => null, nowMs: 1_000 }, redBoard);
	expect(redBoard.beads.size).toBe(2);
	expect([...redBoard.beads.values()].some((bead) => bead.title.includes("fast-tests (4)"))).toBe(true);
	const greenBoard = fixtureBoard();
	await tickCheckReds(emptyMainRedState(), { gate: gate!, mainSha: "e2227b1ce15446cb5c589455239ba6ec55fef045", observations: observations(green, "e2227b1ce15446cb5c589455239ba6ec55fef045"), trailerOwnerFor: () => null, nowMs: 1_000 }, greenBoard);
	expect(greenBoard.beads.size).toBe(0);
});

test("b0bf real red names stock-extensions and long-suites, not the overall checks", async () => {
	const gate = readGateListFile(join(import.meta.dir, "..", "..", ".github", "main-gate-checks.json"))!;
	const fixture = await Bun.file(join(import.meta.dir, "..", "fixtures", "main-red", "b0bf0fcd-red.json")).json() as { check_runs: Record<string, unknown>[] };
	const sha = "b0bf0fcd429c8626b9864374f6df8d4e251cd5a6";
	const observations: CheckObservation[] = fixture.check_runs.filter((row) => typeof row.name === "string").map((row) => ({
		checkName: row.name as string, sha, attempt: null, observedAtMs: null, seqId: typeof row.id === "number" ? row.id : 0,
		conclusion: typeof row.conclusion === "string" || row.conclusion === null ? row.conclusion : null,
		status: typeof row.status === "string" ? row.status : "unknown",
		producer: { workflow: row.name === "long-gate" ? "CI long tier" : "CI", job: row.name as string },
		logUrl: typeof row.html_url === "string" ? row.html_url : "", resultId: `check-run:${String(row.id)}`, isStatus: false,
	}));
	const board = fixtureBoard();
	await tickCheckReds(emptyMainRedState(), { gate, mainSha: sha, observations, trailerOwnerFor: () => null, nowMs: 1_000 }, board);
	expect(board.beads.size).toBe(2);
	const titles = [...board.beads.values()].map((bead) => bead.title).join("\n");
	expect(titles).toContain("(stock-extensions)");
	expect(titles).toContain("(long-suites (ubuntu-24.04, core-6))");
});

test("gate inner-prefix lists stay equal to workflow needs", async () => {
	const gate = readGateListFile(join(import.meta.dir, "..", "..", ".github", "main-gate-checks.json"))!;
	const needsFor = (text: string, job: string): string[] => {
		const start = text.indexOf(`\n  ${job}:`);
		expect(start, `missing job ${job}`).toBeGreaterThan(-1);
		const match = /^    needs: \[([^\]]+)\]/m.exec(text.slice(start));
		expect(match, `missing needs for ${job}`).not.toBeNull();
		return match![1].split(",").map((name) => name.trim()).filter((name) => name !== "resolve-omp-versions");
	};
	const ci = await Bun.file(join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml")).text();
	const long = await Bun.file(join(import.meta.dir, "..", "..", ".github", "workflows", "ci-long.yml")).text();
	expect([...gate.checks.find((check) => check.job === "cli-contracts")!.innerPrefixes!].sort()).toEqual(needsFor(ci, "cli-contracts").sort());
	expect([...gate.checks.find((check) => check.job === "long-gate")!.innerPrefixes!].sort()).toEqual(needsFor(long, "long-gate").sort());
});

test("a recovered inner-titled ticket prevents a duplicate after state loss", async () => {
	const gate = readGateListFile(join(import.meta.dir, "..", "..", ".github", "main-gate-checks.json"))!;
	const board = fixtureBoard();
	board.openBead = async () => { throw new Error("must not open a duplicate"); };
	const sha = "02388cc5f2808b0f283151b69663d08e21caadf2";
	const observations = [
		{ ...failedRun("cli-contracts (ubuntu-24.04)", sha), producer: { workflow: "CI", job: "cli-contracts (ubuntu-24.04)" } },
		{ ...failedRun("stock-extensions", sha), producer: { workflow: "CI", job: "stock-extensions" } },
	];
	await tickCheckReds(emptyMainRedState(), { gate, mainSha: sha, observations, trailerOwnerFor: () => null, nowMs: 1_000 },
		{ ...board, findOpenBead: async () => "existing-p0" });
	expect(board.beads.size).toBe(0);
});

test("older inner red cannot name the ticket for a newer overall red", async () => {
	const gate = readGateListFile(join(import.meta.dir, "..", "..", ".github", "main-gate-checks.json"))!;
	const board = fixtureBoard();
	const newer = { ...failedRun("cli-contracts (ubuntu-24.04)", SHA_B), producer: { workflow: "CI", job: "cli-contracts (ubuntu-24.04)" } };
	const older = { ...failedRun("stock-extensions", SHA_A), producer: { workflow: "CI", job: "stock-extensions" } };
	await tickCheckReds(emptyMainRedState(), { gate, mainSha: SHA_B, observations: [newer, older], trailerOwnerFor: (sha) => sha === SHA_A ? "wrong-old-owner" : "right-owner", nowMs: 1_000 }, board);
	expect(board.beads.size).toBe(1);
	const bead = [...board.beads.values()][0]!;
	expect(bead.title).not.toContain("stock-extensions");
	expect(bead.assignee).toBe("right-owner");
});

test("gate path ownership is exact, not a prefix match", () => {
	const gatePath = "/Users/josh/Developer/omp-kit-companion/.github/main-gate-checks.json";
	expect(isWatchedGatePath(gatePath, "/Users/josh/Developer/omp-kit-companion")).toBe(true);
	expect(isWatchedGatePath(gatePath, "/Users/josh/Developer/omp-kit")).toBe(false);
});

test("skipped, neutral and cancelled conclusions are not red evidence", async () => {
	for (const conclusion of ["skipped", "neutral", "cancelled"]) {
		const board = fixtureBoard();
		const state = emptyMainRedState();
		const observation = { ...failedRun("ci-fast", SHA_A), conclusion, status: "completed" };
		await tickCheckReds(state, {
			gate: GATE, mainSha: SHA_A, observations: [observation], trailerOwnerFor: () => null, nowMs: 1_000,
		}, board);
		expect(state.reds).toEqual({});
		expect(board.beads.size).toBe(0);
	}
});

test("damaged-state recovery reuses an existing open ticket", async () => {
	const board = fixtureBoard();
	const state = emptyMainRedState();
	const result = await tickCheckReds(state, {
		gate: GATE, mainSha: SHA_A, observations: [failedRun("ci-fast", SHA_A)],
		trailerOwnerFor: () => null, nowMs: 1_000,
	}, {
		...board,
		findOpenBead: async () => "existing-p0",
	});
	expect(result.opened).toEqual([]);
	expect(board.beads.size).toBe(0);
	expect(state.reds["ci-fast"]?.beadId).toBe("existing-p0");
});
