import { expect, test } from "bun:test";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createFixture,
	fixtureDeadlineS,
	writeLog,
	type PageFixture,
} from "./lib/autocut-page-fixture.ts";

const CHIEF = "@[local:user:josh+peachleopard]";
const UK = "unknown";
const isSingleLine = (text: string) => text.trimEnd().split("\n").length === 1;

const waitRow = (at: string, reason: string, extra: Record<string, unknown> = {}) => ({
	at, mode: "run", action: "WAIT", reason, dry_run: false, ...extra,
});

test("failed pages and recent wait", async () => {
	const f = createFixture("page-failed");
	try {
		const run = await f.runAutocut(["run", "--now"]);
		expect(run.rc).toBe(4);
		expect(run.err).toContain("fixture archive refusal");
		const failed = f.lastRow();
		expect(failed?.action).toBe("FAILED");
		expect(failed?.source).toBe(f.candidate);
		expect(failed?.version).toBe("0.1.1");
		expect(String(failed?.reason)).toContain("fixture archive refusal");
		const calls = await f.waitForCalls(1, 4);
		expect(calls.length).toBe(1);
		const call = calls[0]!;
		expect(call.args.slice(0, 3)).toEqual(["post", "releases", "-"]);
		expect(call.args).toContain("--url");
		expect(call.args).toContain("http://127.0.0.1:4178/api/board");
		expect(call.args).toContain("--no-sync");
		expect(call.args).toContain("--as");
		expect(call.args).toContain("omp-kit-autocut");
		expect(call.key).toBe(`autocut-release:fixture/repo:${f.candidate}:0.1.1:FAILED`);
		expect(call.args.join("\n")).not.toContain("archive refusal");
		expect(call.text).toContain(CHIEF);
		expect(call.text).toContain("RELEASE FAILED");
		expect(call.text).toContain(`source=${f.candidate}`);
		expect(call.text).toContain("version=0.1.1");
		expect(call.text).toContain("fixture archive refusal");
		expect(isSingleLine(call.text)).toBe(true);
		expect(call.text.length).toBeLessThanOrEqual(600);
		const diag = await f.waitForDiag((doc) => doc.status === "delivered");
		expect(diag.action).toBe("FAILED");
		expect((diag.board as Record<string, unknown>)?.ok).toBe(true);
		expect(statSync(f.diagPath).size).toBeLessThanOrEqual(4096);
		expect(JSON.stringify(diag)).not.toContain("fixture-secret-token-never-persisted");
		// Recent WAIT: a live failure's CUTTING just reset the clock, so an ordinary WAIT is quiet.
		f.git(["-C", f.repo, "tag", "v0.1.1", f.candidate]);
		const waited = await f.runAutocut(["run"]);
		expect(waited.rc).toBe(0);
		expect(f.lastRow()?.action).toBe("WAIT");
		const recent = await f.waitForDiag((doc) => doc.status === "recent-wait");
		expect(recent.action).toBe("WAIT");
		expect(f.vbCalls().length).toBe(1);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("repeated failure adds no post", async () => {
	const f = createFixture("page-repeat");
	try {
		const at = "2026-12-31T00:00:00Z";
		const source1 = "a".repeat(40);
		const source2 = "b".repeat(40);
		const source3 = "c".repeat(40);
		const row = { at, mode: "run", action: "FAILED", reason: "first archive refusal", source: source1, version: "0.1.1", dry_run: false };
		await f.dispatchRow(row);
		let calls = await f.waitForCalls(1);
		expect(calls).toHaveLength(1);
		const key1 = calls[0]!.key;
		const first = await f.waitForDiag((doc) => doc.status === "delivered" && doc.key === key1);
		expect(first.status).toBe("delivered");
		expect(key1).toBe(`autocut-release:fixture/repo:${source1}:0.1.1:FAILED`);
		await f.dispatchRow({ ...row, reason: "a different reason for the same fingerprint" });
		await f.waitForDiag((doc) => doc.status === "already-delivered" && doc.key === key1);
		expect(f.vbCalls()).toHaveLength(1);
		await f.dispatchRow({ ...row, source: source2, version: "0.1.2" });
		calls = await f.waitForCalls(2);
		expect(calls).toHaveLength(2);
		expect(calls[1]!.key).toBe(`autocut-release:fixture/repo:${source2}:0.1.2:FAILED`);
		await f.waitForDiag((doc) => doc.status === "delivered" && doc.key === calls[1]!.key);
		const retryRow = { ...row, source: source3 };
		await f.dispatchRow(retryRow, { FAKE_VB_FAIL: "1" });
		const key3 = `autocut-release:fixture/repo:${source3}:0.1.1:FAILED`;
		await f.waitForDiag((doc) => doc.status === "unconfirmed" && doc.key === key3);
		calls = f.vbCalls();
		expect(calls).toHaveLength(3);
		expect(calls[2]!.key).toBe(key3);
		await f.dispatchRow(retryRow);
		calls = await f.waitForCalls(4);
		expect(calls).toHaveLength(4);
		expect(calls[3]!.key).toBe(key3);
		await f.waitForDiag((doc) => doc.status === "delivered" && doc.key === key3);
		await f.dispatchRow(retryRow);
		await f.waitForDiag((doc) => doc.status === "already-delivered" && doc.key === key3);
		expect(f.vbCalls()).toHaveLength(4);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("refused and overdue waiting pages", async () => {
	const refused = createFixture("page-refused", {
		releases: '[[{"tag_name":"v0.1.0-beta","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n',
	});
	try {
		const run = await refused.runAutocut(["run"]);
		expect(run.rc).toBe(4);
		expect(run.err).toContain("autocut: no published base release");
		const row = refused.lastRow();
		expect(row?.action).toBe("REFUSED");
		expect(row?.reason).toBe("no published base release");
		const calls = await refused.waitForCalls(1);
		expect(calls).toHaveLength(1);
		const call = calls[0]!;
		expect(call.text).toContain(CHIEF);
		expect(call.text).toContain("RELEASE REFUSED");
		expect(call.text).toContain(`source=${UK}`);
		expect(call.text).toContain(`version=${UK}`);
		expect(call.text).toContain("no published base release");
		expect(call.key).toBe(`autocut-release:fixture/repo:${UK}:${UK}:REFUSED`);
		expect(call.args.join("\n")).not.toContain("no published base release");
		const diag = await refused.waitForDiag((doc) => doc.status === "delivered");
		expect(diag.action).toBe("REFUSED");
	} finally {
		refused.cleanup();
	}

	const t0 = "2026-12-30T00:00:00Z";
	const day = createFixture("page-overdue-day");
	try {
		writeLog(day.logPath, [waitRow(t0, "no candidate one")]);
		await day.dispatchRow(waitRow("2026-12-31T01:00:00Z", "no candidate one"));
		const calls = await day.waitForCalls(1);
		expect(calls).toHaveLength(1);
		const call = calls[0]!;
		expect(call.text).toContain(CHIEF);
		expect(call.text).toContain("RELEASE WAIT_NO_PASS");
		expect(call.text).toContain(`source=${UK}`);
		expect(call.text).toContain(`version=${UK}`);
		expect(call.text).toContain("no candidate one");
		expect(call.key).toBe(`autocut-release:fixture/repo:${UK}:${UK}:WAIT_NO_PASS:2026-12-31`);
		expect(call.args.join("\n")).not.toContain("no candidate one");
		await day.waitForDiag((doc) => doc.status === "delivered" && doc.key === call.key);
		await day.dispatchRow(waitRow("2026-12-31T05:00:00Z", "changed candidate reason", { source: "f".repeat(40), version: "0.9.9" }));
		await day.waitForDiag((doc) => doc.status === "already-delivered" && doc.key === call.key);
		expect(day.vbCalls()).toHaveLength(1);
		await day.dispatchRow(waitRow("2027-01-01T02:00:00Z", "second day reason"));
		const nextDay = await day.waitForCalls(2);
		expect(nextDay).toHaveLength(2);
		expect(nextDay[1]!.key).toBe(`autocut-release:fixture/repo:${UK}:${UK}:WAIT_NO_PASS:2027-01-01`);
		expect(nextDay[1]!.text).toContain("second day reason");
	} finally {
		day.cleanup();
	}

	const recent = createFixture("page-overdue-reset");
	try {
		writeLog(recent.logPath, [
			waitRow(t0, "first wait"),
			{ at: "2026-12-30T02:00:00Z", mode: "run", action: "CUTTING", reason: "live cut" },
		]);
		await recent.dispatchRow(waitRow("2026-12-31T01:00:00Z", "recent cut waits"));
		await recent.waitForDiag((doc) => doc.status === "recent-wait");
		expect(recent.vbCalls()).toHaveLength(0);
	} finally {
		recent.cleanup();
	}

	const floor = createFixture("page-overdue-floor");
	try {
		writeLog(floor.logPath, [{
			at: "2026-12-30T02:00:00Z", mode: "run", action: "WAIT", dry_run: false,
			reason: "candidate ready but v0.1.0 is 1h old (< 12h floor; --now cuts anyway)", source: "d".repeat(40), version: "0.1.1",
		}]);
		await floor.dispatchRow(waitRow("2026-12-31T01:00:00Z", "floor reset waits"));
		await floor.waitForDiag((doc) => doc.status === "recent-wait");
		expect(floor.vbCalls()).toHaveLength(0);
	} finally {
		floor.cleanup();
	}

	const ignored = createFixture("page-overdue-ignored");
	try {
		writeLog(ignored.logPath, [
			waitRow(t0, "first wait"),
			{ at: "2026-12-30T20:00:00Z", mode: "plan", action: "CUTTING", reason: "plan only" },
			{ at: "2026-12-30T20:00:00Z", mode: "run", action: "CUTTING", reason: "dry run cut", dry_run: true },
			{ at: "2026-12-30T20:00:00Z", mode: "run", action: "ADVANCE_PENDING", reason: "advance pending" },
			waitRow("2026-12-30T21:00:00Z", "ordinary later wait"),
		]);
		await ignored.dispatchRow(waitRow("2026-12-31T01:00:00Z", "still no qualified selection"));
		const calls = await ignored.waitForCalls(1);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.text).toContain("RELEASE WAIT_NO_PASS");
	} finally {
		ignored.cleanup();
	}

	const boundary = createFixture("page-overdue-boundary");
	try {
		writeLog(boundary.logPath, [waitRow(t0, "first wait")]);
		await boundary.dispatchRow(waitRow("2026-12-31T00:00:00Z", "exactly 24h"));
		await boundary.waitForDiag((doc) => doc.status === "recent-wait");
		expect(boundary.vbCalls()).toHaveLength(0);
		await boundary.dispatchRow(waitRow("2026-12-31T00:00:01Z", "over 24h"));
		const calls = await boundary.waitForCalls(1);
		expect(calls).toHaveLength(1);
	} finally {
		boundary.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);

test("notifier is detached and bounded", async () => {
	const held = createFixture("page-detached");
	try {
		const holdFile = join(held.work.path, "release-board");
		const run = await held.runAutocut(["run", "--now"], { FAKE_VB_HOLD_FILE: holdFile });
		const endedAt = Date.now();
		expect(run.rc).toBe(4);
		expect(await held.waitForFile(join(held.vbDir, "started"), 4)).toBe(true);
		expect(existsSync(join(held.vbDir, "finished"))).toBe(false);
		writeFileSync(holdFile, "release\n");
		expect(await held.waitForFile(join(held.vbDir, "finished"), 4)).toBe(true);
		const completedAt = Date.now();
		expect(completedAt).toBeGreaterThanOrEqual(endedAt);
		const diag = await held.waitForDiag((doc) => doc.status === "delivered");
		expect(diag.status).toBe("delivered");
	} finally {
		held.cleanup();
	}

	const bounded = createFixture("page-bounded");
	try {
		const started = Date.now();
		const run = await bounded.runAutocut(["run", "--now"], { FAKE_VB_SLEEP_S: "30" });
		const returnedAt = Date.now();
		expect(run.rc).toBe(4);
		expect(returnedAt - started).toBeLessThan(fixtureDeadlineS(4) * 1000);
		const diag = await bounded.waitForDiag((doc) => doc.status === "timeout", 8);
		const diagAt = Date.now();
		expect(diag.timed_out).toBe(true);
		expect(diag.killed).toBe(true);
		expect(existsSync(join(bounded.vbDir, "started"))).toBe(true);
		expect(existsSync(join(bounded.vbDir, "finished"))).toBe(false);
		// 2.0 s post deadline + 0.2 s grace + 2 s scheduler/startup headroom (measured product bound).
		const maxCancelMs = 2200 + 2000;
		const vbStartedAt = statSync(join(bounded.vbDir, "started")).mtimeMs;
		expect(diagAt - vbStartedAt).toBeLessThan(maxCancelMs);
	} finally {
		bounded.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);
