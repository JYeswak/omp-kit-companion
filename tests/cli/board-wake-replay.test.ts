import { afterEach, expect, test } from "bun:test";
import { ACTOR, cleanups, mention, seat, seedCursor, setup, taskState } from "./board-wake-fixture";

afterEach(() => { for (const c of cleanups.splice(0)) c(); });

// The Board can emit a new event cursor that still points at an old message id;
// freshness is judged by the message id against the stored feed cursor.
const STALE_CURSOR = "118197";
const OLD_MESSAGE = "73155";
const AUTHOR = "local:user:josh+RosePine";

test("INBOXREPLAY1 stale-mention re-emitted after the cursor produces zero wakes", async () => {
	const { home, board } = setup([]);
	seedCursor(home, STALE_CURSOR);
	board.push({
		cursor: 118198, id: OLD_MESSAGE, by: AUTHOR,
		text: `@[${ACTOR}] re-emitted mention from an old thread`,
	});
	const s = seat(home, board);
	await s.start();
	await s.tick();
	expect(s.sent).toHaveLength(0);
	const state = taskState(home);
	expect(state.cursor).toBe("118198");
	expect(state.delivered).not.toContain(OLD_MESSAGE);
	s.stop();
});

test("INBOXREPLAY1 new-event on an old thread wakes once and is delivered", async () => {
	const { home, board } = setup([]);
	seedCursor(home, STALE_CURSOR);
	board.push(
		{
			cursor: 118198, id: OLD_MESSAGE, by: AUTHOR,
			text: `@[${ACTOR}] re-emitted root mention`,
		},
		{
			cursor: 118199, id: "118199", by: AUTHOR, re: OLD_MESSAGE,
			text: "new reply on the old thread",
		},
	);
	const s = seat(home, board);
	await s.start();
	await s.tick();
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
	expect(s.sent[0]!.content).toContain("#118199 ");
	expect(s.sent[0]!.content).not.toContain(`#${OLD_MESSAGE} `);
	const state = taskState(home);
	expect(state.delivered).toContain("118199");
	expect(state.delivered).not.toContain(OLD_MESSAGE);
	s.stop();
});

test("INBOXREPLAY1 control new mention above the cursor wakes exactly once", async () => {
	const { home, board } = setup([]);
	seedCursor(home, STALE_CURSOR);
	board.push(mention(118200, "fresh directive"));
	const s = seat(home, board);
	await s.start();
	await s.tick();
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
	expect(s.sent[0]!.content).toContain("#118200 ");
	expect(s.sent[0]!.content).toContain("fresh directive");
	const state = taskState(home);
	expect(state.cursor).toBe("118200");
	expect(state.delivered).toContain("118200");
	s.stop();
});
