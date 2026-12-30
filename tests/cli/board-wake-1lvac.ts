import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACTOR, seat, setup } from "./board-wake-fixture";

test("BOARDWAKE1 an unmentioned reply in an addressed thread wakes once; unrelated and re-emitted replies stay quiet", async () => {
	const author = "local:user:josh+RosePine";
	const { home, board } = setup([]);
	const first = seat(home, board);
	await first.start();
	board.push(
		{ cursor: 1, id: "root", by: author, text: `@[${ACTOR}] please review` },
		{ cursor: 2, id: "unrelated", by: author, text: "unrelated root" },
		{ cursor: 3, id: "noise", re: "unrelated", by: author, text: "reply in an unrelated thread" },
	);
	await first.tick();
	board.push({ cursor: 4, id: "reply", re: "root", by: author, text: "answer without a repeated mention" });
	await first.tick();
	expect(first.sent.map(m => m.content.match(/#[a-z]+ /g))).toEqual([["#root "], ["#reply "]]);
	board.push(
		{ cursor: 5, id: "reply", re: "root", by: author, text: "re-emitted reply" },
		{ cursor: 6, id: "noise", re: "unrelated", by: author, text: "unrelated again" },
	);
	await first.tick();
	expect(first.sent).toHaveLength(2);
	first.stop();
	board.push({ cursor: 7, id: "reply", re: "root", by: author, text: "duplicate after restart" });
	const next = seat(home, board);
	await next.start();
	await next.tick();
	expect(next.sent).toHaveLength(0);
	const ledger = readFileSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
	expect(ledger.map(row => [row.message_id, row.cursor, row.status])).toEqual([["root", "1", "WOKEN_INPROCESS"], ["reply", "4", "WOKEN_INPROCESS"]]);
});
