import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type * as Restart from "../../src/restart-lifecycle.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";

// RESTART_MOD lets scripts/plant-parent.sh run these tests against the parent commit's module (absent there).
const mod = (await import(process.env.RESTART_MOD ?? "../../src/restart-lifecycle.ts")) as typeof Restart;

afterEach(cleanupAllOwnedTmp);

// A fixed window in the recent past: the future-skew rule must not depend on when the suite runs.
const BASE = Date.now() - 3_600_000;
const at = (offsetSeconds: number): string => new Date(BASE + offsetSeconds * 1000).toISOString();

function stateRoot(): string {
	return ownedTmp("restart-lifecycle").path;
}

function reads(over: Partial<Restart.RestartReads> = {}): Restart.RestartReads {
	return {
		agent: "seat-a",
		seat: "sess:1.0",
		session: "/home/u/.local/state/omp-kit/sessions/a.jsonl",
		goal: { id: "ompkit-zum7i.266.1", status: "working" },
		composer: "empty",
		paused: false,
		pause_reason: null,
		...over,
	};
}

/** The six-stage run with distinct before/after reads, so a round-trip assertion is not a constant copy. */
function lifecycle(): Restart.RestartAppendInput[] {
	const paused = reads({ paused: true, pause_reason: "operator asked for a hold", composer: "unknown", seat: null });
	const unobserved = reads({ goal: null, composer: "unknown", paused: true, pause_reason: "operator asked for a hold" });
	const relaunched = reads({ seat: "sess:2.0", goal: { id: "ompkit-zum7i.266.1", status: "working" },
		paused: true, pause_reason: "operator asked for a hold" });
	const resumed = reads({ seat: "sess:2.0", goal: { id: "ompkit-zum7i.266.1", status: "working" }, paused: false });
	return [
		{ restart: "r-1", stage: "started", at: at(0), before: paused, after: unobserved },
		{ restart: "r-1", stage: "exited", at: at(1), before: unobserved, after: unobserved },
		{ restart: "r-1", stage: "running", at: at(2), before: unobserved, after: relaunched },
		{ restart: "r-1", stage: "goal_resumed", at: at(3), before: relaunched, after: resumed },
		{ restart: "r-1", stage: "composer", at: at(4), before: resumed, after: resumed },
		{ restart: "r-1", stage: "first_wake", at: at(5), before: resumed, after: resumed },
	];
}

async function recordAll(root: string, inputs: Restart.RestartAppendInput[]): Promise<Restart.RestartWriteResult[]> {
	const results: Restart.RestartWriteResult[] = [];
	for (const input of inputs) results.push(await mod.recordRestartStage(root, input, { now: BASE + 6_000 }));
	return results;
}

const journalBytes = (root: string): Buffer => readFileSync(mod.restartJournalPath(root));

test("WRITER records the six stages in ladder order and reads back the exact before/after identity, goal, composer and pause", async () => {
	const root = stateRoot();
	const inputs = lifecycle();
	const results = await recordAll(root, inputs);
	for (const [index, result] of results.entries()) {
		expect(result.ok).toBe(true);
		if (!result.ok) continue;
		expect(result.stage).toBe(mod.RESTART_STAGES[index]!);
		expect(result.stage_index).toBe(index);
		expect(result.durable).toBe(true);
		expect(result.bytes).toBeGreaterThan(0);
	}
	const scan = mod.readRestartJournal(root);
	expect(scan.problems).toEqual([]);
	expect(scan.complete).toBe(true);
	expect(scan.missing).toBe(false);
	expect(scan.events.map(event => event.stage)).toEqual([...mod.RESTART_STAGES]);
	for (const [index, event] of scan.events.entries()) {
		expect(event.stage_index).toBe(index);
		expect(event.at).toBe(inputs[index]!.at!);
		expect(event.before).toEqual(inputs[index]!.before);
		expect(event.after).toEqual(inputs[index]!.after);
	}
	// One complete line per stage, canonical ISO times, and a journal that is wholly replayable.
	const text = journalBytes(root).toString("utf8");
	expect(text.split("\n").filter(line => line !== "")).toHaveLength(6);
	expect(text.endsWith("\n")).toBe(true);
	expect(scan.events[3]!.before.paused).toBe(true);
	expect(scan.events[3]!.after.paused).toBe(false);
});

test("WRITER refuses a stage out of ladder order and writes no record", async () => {
	const root = stateRoot();
	const started = await mod.recordRestartStage(root, { restart: "r-2", stage: "running", at: at(0), before: reads(), after: reads() },
		{ now: BASE + 60_000 });
	expect(started).toMatchObject({ ok: false, code: "STAGE_OUT_OF_ORDER" });
	expect(mod.restartJournalPath(root)).toBeDefined();
	expect(statSync(mod.restartJournalPath(root)).size).toBe(0);
	expect(mod.readRestartJournal(root).events).toEqual([]);
});

test("WRITER refuses a repeated stage, a skipped stage and a restart already past first_wake", async () => {
	const root = stateRoot();
	const [first] = await recordAll(root, lifecycle().slice(0, 1));
	expect(first!.ok).toBe(true);
	const before = journalBytes(root);
	const repeat = await mod.recordRestartStage(root, { restart: "r-1", stage: "started", at: at(1), before: reads(), after: reads() },
		{ now: BASE + 60_000 });
	expect(repeat).toMatchObject({ ok: false, code: "STAGE_OUT_OF_ORDER" });
	const skip = await mod.recordRestartStage(root, { restart: "r-1", stage: "running", at: at(1), before: reads(), after: reads() },
		{ now: BASE + 60_000 });
	expect(skip).toMatchObject({ ok: false, code: "STAGE_OUT_OF_ORDER" });
	expect(journalBytes(root)).toEqual(before);

	const rest = lifecycle().slice(1);
	expect((await recordAll(root, rest)).every(result => result.ok)).toBe(true);
	const again = await mod.recordRestartStage(root, { restart: "r-1", stage: "started", at: at(9), before: reads(), after: reads() },
		{ now: BASE + 60_000 });
	expect(again).toMatchObject({ ok: false, code: "RESTART_COMPLETE" });
	// A new restart id starts its own ladder in the same journal.
	const next = await mod.recordRestartStage(root, { restart: "r-3", stage: "started", at: at(10), before: reads(), after: reads() },
		{ now: BASE + 60_000 });
	expect(next).toMatchObject({ ok: true, restart: "r-3", stage: "started", stage_index: 0 });
	expect(mod.readRestartJournal(root).events).toHaveLength(7);
});

test("WRITER refuses a seat identity change, including a before read that does not continue the previous stage", async () => {
	const root = stateRoot();
	const [first] = await recordAll(root, lifecycle().slice(0, 1));
	expect(first!.ok).toBe(true);
	const before = journalBytes(root);
	const otherAgent = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "exited", at: at(1), before: reads(), after: reads({ agent: "seat-b" }) }, { now: BASE + 60_000 });
	expect(otherAgent).toMatchObject({ ok: false, code: "SEAT_CHANGED" });
	const brokenChain = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "exited", at: at(1), before: reads({ agent: "seat-b" }), after: reads({ agent: "seat-b" }) },
		{ now: BASE + 60_000 });
	expect(brokenChain).toMatchObject({ ok: false, code: "SEAT_CHANGED" });
	expect(journalBytes(root)).toEqual(before);
});

test("WRITER refuses a resumed-goal claim its own readback disproves, and an unsent draft at first wake", async () => {
	const root = stateRoot();
	const [started, exited, running] = await recordAll(root, lifecycle().slice(0, 3));
	expect([started!.ok, exited!.ok, running!.ok]).toEqual([true, true, true]);
	const before = journalBytes(root);
	const unobserved = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "goal_resumed", at: at(3), before: reads(), after: reads({ goal: null }) }, { now: BASE + 60_000 });
	expect(unobserved).toMatchObject({ ok: false, code: "GOAL_NOT_RESUMED" });
	const stillPaused = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "goal_resumed", at: at(3), before: reads(), after: reads({ paused: true, pause_reason: "hold" }) },
		{ now: BASE + 60_000 });
	expect(stillPaused).toMatchObject({ ok: false, code: "RESUMED_WHILE_PAUSED" });
	expect(journalBytes(root)).toEqual(before);

	const resumed = lifecycle().slice(3);
	expect((await recordAll(root, resumed.slice(0, 2))).every(result => result.ok)).toBe(true);
	const draft = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "first_wake", at: at(5), before: reads(), after: reads({ composer: "draft" }) }, { now: BASE + 60_000 });
	expect(draft).toMatchObject({ ok: false, code: "DRAFT_AT_WAKE" });
	const empty = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "first_wake", at: at(5), before: reads(), after: reads() }, { now: BASE + 60_000 });
	expect(empty).toMatchObject({ ok: true, stage: "first_wake", stage_index: 5 });
});

test("WRITER refuses a timestamp that moves backwards or runs ahead of the writer clock", async () => {
	const root = stateRoot();
	const [first] = await recordAll(root, lifecycle().slice(0, 1));
	expect(first!.ok).toBe(true);
	const backwards = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "exited", at: at(-30), before: reads(), after: reads() }, { now: BASE + 60_000 });
	expect(backwards).toMatchObject({ ok: false, code: "TIMESTAMP_REGRESSION" });
	const ahead = await mod.recordRestartStage(root,
		{ restart: "r-4", stage: "started", at: at(3_600), before: reads(), after: reads() }, { now: BASE });
	expect(ahead).toMatchObject({ ok: false, code: "FUTURE_TIMESTAMP" });
	const malformed = await mod.recordRestartStage(root,
		{ restart: "r-4", stage: "started", at: "2026-12-08 00:00", before: reads(), after: reads() }, { now: BASE });
	expect(malformed).toMatchObject({ ok: false, code: "INVALID_RECORD" });
	expect(mod.readRestartJournal(root).events).toHaveLength(1);
});

test("WRITER refuses a malformed record and a journal at its byte cap without touching the file", async () => {
	const root = stateRoot();
	const unknownStage = await mod.recordRestartStage(root,
		{ restart: "r-5", stage: "reboot" as Restart.RestartStage, at: at(0), before: reads(), after: reads() }, { now: BASE + 60_000 });
	expect(unknownStage).toMatchObject({ ok: false, code: "INVALID_RECORD" });
	const emptyAgent = await mod.recordRestartStage(root,
		{ restart: "r-5", stage: "started", at: at(0), before: reads({ agent: "" }), after: reads({ agent: "" }) }, { now: BASE + 60_000 });
	expect(emptyAgent).toMatchObject({ ok: false, code: "INVALID_RECORD" });
	const staleReason = await mod.recordRestartStage(root,
		{ restart: "r-5", stage: "started", at: at(0), before: reads({ pause_reason: "old hold" }), after: reads() }, { now: BASE + 60_000 });
	expect(staleReason).toMatchObject({ ok: false, code: "INVALID_RECORD" });

	writeFileSync(mod.restartJournalPath(root), Buffer.alloc(mod.RESTART_JOURNAL_MAX_BYTES));
	const full = await mod.recordRestartStage(root,
		{ restart: "r-5", stage: "started", at: at(0), before: reads(), after: reads() }, { now: BASE + 60_000 });
	expect(full).toMatchObject({ ok: false, code: "JOURNAL_FULL" });
	expect(statSync(mod.restartJournalPath(root)).size).toBe(mod.RESTART_JOURNAL_MAX_BYTES);
});

test("WRITER refuses to append over unparseable history and reports the problems instead of hiding them", async () => {
	const root = stateRoot();
	const [first] = await recordAll(root, lifecycle().slice(0, 1));
	expect(first!.ok).toBe(true);
	appendFileSync(mod.restartJournalPath(root), "{\"half\":\n");
	const before = journalBytes(root);
	const refused = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "exited", at: at(1), before: reads(), after: reads() }, { now: BASE + 60_000 });
	expect(refused).toMatchObject({ ok: false, code: "JOURNAL_UNREADABLE" });
	expect(journalBytes(root)).toEqual(before);
	const scan = mod.readRestartJournal(root);
	expect(scan.complete).toBe(false);
	expect(scan.events).toHaveLength(1);
	expect(scan.problems.join(" ")).toContain("INVALID_JSON");
	// A torn last line is refused before any append and stays evidence, never a repaired or overwritten tail.
	appendFileSync(mod.restartJournalPath(root), "{\"torn\":");
	const torn = await mod.recordRestartStage(root,
		{ restart: "r-1", stage: "exited", at: at(1), before: reads(), after: reads() }, { now: BASE + 60_000 });
	expect(torn).toMatchObject({ ok: false, code: "WRITE_FAILED" });
	if (!torn.ok) expect(torn.reason).toContain("TORN_TAIL");
	expect(mod.readRestartJournal(root).problems).toContain("TORN_TAIL");
});

const END_READS = (): Restart.RestartReads => reads({
	seat: "sess:2.0",
	goal: { id: "ompkit-zum7i.266.1", status: "working" },
	composer: "empty",
	paused: false,
	pause_reason: null,
});

async function recordedLifecycle(prefix: string, count = 6): Promise<Restart.RestartEvent[]> {
	const root = stateRoot();
	const inputs = lifecycle().slice(0, count).map(input => ({ ...input, restart: prefix }));
	const results = await recordAll(root, inputs);
	expect(results.every(result => result.ok)).toBe(true);
	return mod.readRestartJournal(root).events;
}

test("CHECKER control: a complete lifecycle reaching its end state inside the bound is ok", async () => {
	const events = await recordedLifecycle("r-check-ok");
	const result = mod.checkRestartEndState(events, END_READS(), { now: BASE + 6_000, max_ms: 10_000 });
	expect(result).toEqual({
		ok: true,
		code: "RESTART_COMPLETE",
		restart: "r-check-ok",
		stage: "first_wake",
		stage_index: 5,
		elapsed_ms: 5_000,
		bound_ms: 10_000,
	});
});

test("CHECKER planted miss: a lifecycle that stops before first_wake is RESTART_INCOMPLETE, never success", async () => {
	const root = stateRoot();
	const inputs = lifecycle().slice(0, 5).map(input => ({ ...input, restart: "r-check-miss" }));
	expect((await recordAll(root, inputs)).every(result => result.ok)).toBe(true);
	const events = mod.readRestartJournal(root).events;
	const inside = mod.checkRestartEndState(events, END_READS(), { now: BASE + 6_000, max_ms: 10_000 });
	expect(inside.ok).toBe(false);
	if (inside.ok) return;
	expect(inside.code).toBe("RESTART_INCOMPLETE");
	expect(inside.missing).toEqual(["first_wake"]);
	expect(inside.reason).toContain("RESTART_INCOMPLETE");
	expect(inside.reason).toContain("end state absent");

	const exhausted = mod.checkRestartEndState(events, END_READS(), { now: BASE + 20_000, max_ms: 10_000 });
	expect(exhausted.ok).toBe(false);
	if (exhausted.ok) return;
	expect(exhausted.code).toBe("RESTART_INCOMPLETE");
	expect(exhausted.reason).toContain("bound 10000ms exhausted");
});

test("CHECKER early and no events never report false success, including malformed, extra or mismatched evidence", async () => {
	const empty = mod.checkRestartEndState([], END_READS(), { now: BASE + 20_000, max_ms: 10_000 });
	expect(empty).toMatchObject({ ok: false, code: "RESTART_INCOMPLETE", restart: null });
	if (!empty.ok) expect(empty.reason).toContain("end state absent");

	const full = await recordedLifecycle("r-check-guard");
	const early = mod.checkRestartEndState(full, END_READS(), { now: BASE + 3_000, max_ms: 10_000 });
	expect(early).toMatchObject({ ok: false, code: "RESTART_INCOMPLETE" });

	const overBound = mod.checkRestartEndState(full, END_READS(), { now: BASE + 6_000, max_ms: 4_000 });
	expect(overBound.ok).toBe(false);
	if (!overBound.ok) expect(overBound.reason).toContain("bound 4000ms exhausted");

	const malformed = mod.checkRestartEndState([...full, { stage: "first_wake" }], END_READS(), { now: BASE + 6_000, max_ms: 10_000 });
	expect(malformed).toMatchObject({ ok: false, code: "RESTART_INCOMPLETE" });
	if (!malformed.ok) expect(malformed.reason).toContain("malformed");

	const extra = mod.checkRestartEndState([...full, full[5]!], END_READS(), { now: BASE + 6_000, max_ms: 10_000 });
	expect(extra).toMatchObject({ ok: false, code: "RESTART_INCOMPLETE" });
	if (!extra.ok) expect(extra.reason).toContain("extra");

	const draftState = mod.checkRestartEndState(full, { ...END_READS(), composer: "draft" }, { now: BASE + 6_000, max_ms: 10_000 });
	expect(draftState.ok).toBe(false);
	if (!draftState.ok) expect(draftState.code).toBe("RESTART_INCOMPLETE");

	const missingState = mod.checkRestartEndState(full, null, { now: BASE + 6_000, max_ms: 10_000 });
	expect(missingState).toMatchObject({ ok: false, code: "RESTART_INCOMPLETE" });
});
