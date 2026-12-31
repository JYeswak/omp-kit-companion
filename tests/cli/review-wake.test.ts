// PRREVIEWWAKE1 (ompkit-review-wake-ydmoff): green PR wakes recorded reviewer, escalates to next live seat after 10 minutes,
// and pr open refuses a reviewer that has no live seat (seat-names + tern inspect).
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { liveSeatsFromSnapshot, resolveLiveSeat } from "../../src/live-seat.ts";
import { emptyReviewWakeState, readReviewWakeState, reviewFirstAction, sweepReviewWakes, waitingReviewForSeat } from "../../src/review-wake.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = join(import.meta.dir, "..", "..");
const CLI = join(ROOT, "src", "cli.ts");

test("live seat resolver joins seat-names to tern panes and refuses an unknown name", () => {
	const scratch = ownedTmp("live-seat");
	try {
		const names = join(scratch.path, "seat-names");
		mkdirSync(names, { recursive: true });
		writeFileSync(join(names, "live.json"), JSON.stringify({ schema: 1, name: "LiveSeat" }));
		const snapshot = { panes: [{ pane: "41", omp_session_file: join(scratch.path, "session_live.jsonl") }] };
		expect(liveSeatsFromSnapshot(snapshot, names).map(row => row.name)).toEqual(["LiveSeat"]);
		const io = { run: () => ({ code: 0, out: JSON.stringify(snapshot) }) };
		const env = { TERN_PANE: "41" };
		expect(resolveLiveSeat("LiveSeat", { env, io, seatNamesDir: names })?.pane).toBe("41");
		expect(resolveLiveSeat("GhostSeat", { env, io, seatNamesDir: names })).toBeNull();
	} finally {
		scratch.cleanup();
	}
});

test("pr open --reviewer refuses a name with no live seat before pushing", () => {
	const scratch = ownedTmp("pr-reviewer-live");
	const previous = { ...process.env };
	try {
		const repo = join(scratch.path, "repo");
		const bin = join(scratch.path, "bin");
		const names = join(scratch.path, "seat-names");
		mkdirSync(repo, { recursive: true });
		mkdirSync(bin, { recursive: true });
		mkdirSync(names, { recursive: true });
		writeFileSync(join(names, "live.json"), JSON.stringify({ schema: 1, name: "LiveSeat" }));
		const fakeSnapshot = JSON.stringify({ panes: [{ pane: "41", omp_session_file: join(scratch.path, "session_live.jsonl") }] });
		writeFileSync(join(bin, "tern"), `#!/bin/sh\ncat <<'JSONATEOYZ'\n${fakeSnapshot}\nJSONATEOYZ\n`, { mode: 0o755 });
		chmodSync(join(bin, "tern"), 0o755);
		runSync(["git", "-C", repo, "init", "-q"], { deadline_s: fixtureDeadlineS(30) });
		process.env.OMP_KIT_SEAT_NAMES_DIR = names;
		process.env.TERN_PANE = "41";
		process.env.AGENT_NAME = "AuthorSeat";
		process.env.PATH = `${bin}:${previous.PATH ?? ""}`;
		const result = runSync(["bun", CLI, "pr", "open", "--bead", "ompkit-x", "--reviewer", "GhostSeat", "--repo", repo, "--json"], {
			cwd: repo, deadline_s: fixtureDeadlineS(30), env: { ...process.env } as Record<string, string>,
		});
		const body = JSON.parse(new TextDecoder().decode(result.stdout)) as { errors?: Array<{ code?: string }> };
		expect(result.rc).toBe(2);
		expect(body.errors?.[0]?.code).toBe("PR_REVIEWER_NOT_LIVE");
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
		for (const [key, value] of Object.entries(previous)) if (value !== undefined) process.env[key] = value;
		scratch.cleanup();
	}
});

test("a green PR with a silent reviewer wakes the next live seat after 10 minutes, once per head", () => {
	const pr = { number: 41, head: "a".repeat(40), url: "https://example.test/pull/41", body: "Bead: ompkit-x\nReviewer: Alice\n", checks: [{ name: "ci", conclusion: "SUCCESS" }] };
	const live = [{ name: "Alice", pane: "1", sessionFile: "a.jsonl" }, { name: "Bob", pane: "2", sessionFile: "b.jsonl" }];
	const wakes: Array<{ reviewer: string; text: string; key: string }> = [];
	let state = emptyReviewWakeState();
	let now = 1_000_000;
	const deps = {
		now: () => now,
		listPrs: () => [pr],
		liveSeats: () => live,
		createWake: (input: { reviewer: string; text: string; key: string }) => { wakes.push(input); return { ok: true, taskId: `task-${wakes.length}` }; },
		taskState: () => "ready",
		readState: () => state,
		writeState: (next: typeof state) => { state = next; },
	};
	const first = sweepReviewWakes(deps);
	expect(first.created).toEqual([41]);
	expect(wakes).toHaveLength(1);
	expect(wakes[0]?.reviewer).toBe("Alice");
	expect(wakes[0]?.text).toContain("PR: 41");
	expect(wakes[0]?.text).toContain("Bead: ompkit-x");
	expect(wakes[0]?.text).toContain(`Head: ${"a".repeat(40)}`);
	expect(sweepReviewWakes(deps).created).toEqual([]);
	expect(wakes).toHaveLength(1);
	now += 10 * 60 * 1000;
	const escalated = sweepReviewWakes(deps);
	expect(escalated.escalated).toEqual([{ pr: 41, to: "Bob" }]);
	expect(wakes).toHaveLength(2);
	expect(wakes[1]?.reviewer).toBe("Bob");
	expect(wakes[1]?.text).toContain("Alice did not answer");
	expect(waitingReviewForSeat(state, "Bob", now)?.pr).toBe(41);
});

test("next offers a waiting review before other work", () => {
	const scratch = ownedTmp("review-first");
	try {
		const state = emptyReviewWakeState();
		state.wakes[`41:${"a".repeat(40)}`] = {
			pr: 41, head: "a".repeat(40), bead: "ompkit-x", reviewer: "Alice", taskId: "t1", wokeAt: 1_000_000,
		};
		const path = join(scratch.path, ".git", "omp-kit", "review-wakes.json");
		mkdirSync(join(scratch.path, ".git", "omp-kit"), { recursive: true });
		writeFileSync(path, JSON.stringify(state));
		const previous = process.env.OMP_KIT_REVIEW_WAKES;
		process.env.OMP_KIT_REVIEW_WAKES = path;
		try {
			expect(readReviewWakeState(scratch.path).wakes[`41:${"a".repeat(40)}`]?.reviewer).toBe("Alice");
			const action = reviewFirstAction(scratch.path, "Alice", 1_000_001);
			expect(action?.station).toBe("grade");
			expect(action?.why).toContain("#41");
			expect(action?.commands[0]).toContain("gh pr view 41");
			expect(reviewFirstAction(scratch.path, "Bob", 1_000_001)).toBeNull();
		} finally {
			if (previous === undefined) delete process.env.OMP_KIT_REVIEW_WAKES;
			else process.env.OMP_KIT_REVIEW_WAKES = previous;
		}
	} finally {
		scratch.cleanup();
	}
});
