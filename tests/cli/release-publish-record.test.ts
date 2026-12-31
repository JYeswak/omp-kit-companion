import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import {
	createReleaseRecordFixture,
	RECORD_CUT_START,
	RECORD_PUBLISHED_AT,
	RECORD_REPO,
	RECORD_SOURCE,
	RECORD_VERSION,
	type ReleaseRecordFixture,
	type Route,
} from "./lib/release-record-fixture.ts";

const CHIEF = "@[local:user:josh+peachleopard]";

function ackFile(f: ReleaseRecordFixture, key: string): string {
	return join(f.root, ".git", "omp-kit", "autocut-page", "ack", `${createHash("sha256").update(key).digest("hex")}.json`);
}

function publishedRows(f: ReleaseRecordFixture): Array<Record<string, unknown>> {
	return f.rows().filter((row) => row.action === "PUBLISHED");
}

test("acknowledged publish records", async () => {
	for (const route of ["direct", "copied", "autocut"] as Route[]) {
		const f = createReleaseRecordFixture(`record-${route}`);
		try {
			const run = await f.run(route);
			expect(run.rc, run.err).toBe(0);
			expect(run.err).not.toContain("PUBLISH_RECORD_FAILED");
			const rows = publishedRows(f);
			expect(rows).toHaveLength(1);
			const row = rows[0]!;
			expect(row.mode).toBe("run");
			expect(row.repo).toBe(RECORD_REPO);
			expect(row.source).toBe(RECORD_SOURCE);
			expect(row.version).toBe(RECORD_VERSION);
			expect(row.cut_start).toBe(RECORD_CUT_START);
			expect(row.published_at).toBe(RECORD_PUBLISHED_AT);
			expect(row.installed_at).toBeNull();
			const cutter = row.cutter as Record<string, unknown>;
			expect(cutter.actor).toBe("ReleaseFixture");
			expect(cutter.route).toBe(route);
			expect(cutter.controller_sha256).toBe(f.controllerSha(f.controllerPath(route)));
			expect(String(cutter.controller_sha256)).toMatch(/^[0-9a-f]{64}$/);
			const calls = await f.waitForCalls(1, 8);
			expect(calls).toHaveLength(1);
			const call = calls[0]!;
			expect(call.key).toBe(`autocut-release:${RECORD_REPO}:${RECORD_VERSION}:PUBLISHED`);
			expect(call.args).toContain("releases");
			expect(call.args).toContain("--idempotency-key");
			expect(call.args).toContain("--as");
			expect(call.text).toContain(CHIEF);
			expect(call.text).toContain("RELEASE PUBLISHED");
			expect(call.text).toContain(`source=${RECORD_SOURCE}`);
			expect(call.text).toContain(`version=${RECORD_VERSION}`);
			expect(call.text).toContain(`published_at=${RECORD_PUBLISHED_AT}`);
			expect(call.args.join("\n")).not.toContain("published_at=");
			expect(await f.waitForFile(ackFile(f, call.key), 8)).toBe(true);
		} finally {
			f.cleanup();
		}
	}

	const modified = createReleaseRecordFixture("record-modified");
	try {
		const run = await modified.run("copied", { modifyController: true });
		expect(run.rc, run.err).toBe(0);
		const row = publishedRows(modified)[0]!;
		const cutter = row.cutter as Record<string, unknown>;
		expect(String(cutter.controller_sha256)).toBe(modified.controllerSha(modified.controllerPath("copied", true)));
		expect(String(cutter.controller_sha256)).not.toBe(modified.controllerSha(modified.controllerPath("direct")));
	} finally {
		modified.cleanup();
	}

	const unavailable = createReleaseRecordFixture("record-no-time");
	try {
		const run = await unavailable.run("direct", { publishedAt: null });
		expect(run.rc, run.err).toBe(0);
		const row = publishedRows(unavailable)[0]!;
		expect(row.published_at).toBeNull();
		expect(row.cut_start).toBe(RECORD_CUT_START);
		const calls = await unavailable.waitForCalls(1, 8);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.text).toContain("published_at=unavailable");
	} finally {
		unavailable.cleanup();
	}

	const unknownActor = createReleaseRecordFixture("record-unknown");
	try {
		const run = await unknownActor.run("direct", { env: { AGENT_NAME: "" } });
		expect(run.rc, run.err).toBe(0);
		const cutter = publishedRows(unknownActor)[0]!.cutter as Record<string, unknown>;
		expect(cutter.actor).toBe("unknown");
	} finally {
		unknownActor.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);

test("autocut draft resume records publication", async () => {
	const f = createReleaseRecordFixture("record-resume");
	try {
		const run = await f.run("autocut-resume");
		expect(run.rc, run.err).toBe(0);
		const rows = publishedRows(f);
		expect(rows).toHaveLength(1);
		const row = rows[0]!;
		expect(row.source).toBe(RECORD_SOURCE);
		expect(row.version).toBe(RECORD_VERSION);
		expect(row.published_at).toBe(RECORD_PUBLISHED_AT);
		expect(row.installed_at).toBeNull();
		const cutter = row.cutter as Record<string, unknown>;
		expect(cutter.route).toBe("autocut");
		expect(cutter.actor).toBe("ReleaseFixture");
		const calls = await f.waitForCalls(1, 8);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.key).toBe(`autocut-release:${RECORD_REPO}:${RECORD_VERSION}:PUBLISHED`);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);

test("replayed publish deduplicates", async () => {
	const f = createReleaseRecordFixture("record-replay");
	try {
		const first = await f.run("direct");
		expect(first.rc, first.err).toBe(0);
		expect(publishedRows(f)).toHaveLength(1);
		const calls = await f.waitForCalls(1, 8);
		expect(calls).toHaveLength(1);
		const key = calls[0]!.key;
		expect(key).toBe(`autocut-release:${RECORD_REPO}:${RECORD_VERSION}:PUBLISHED`);
		expect(await f.waitForFile(ackFile(f, key), 8)).toBe(true);

		const replay = await f.run("copied");
		expect(replay.rc, replay.err).toBe(0);
		expect(publishedRows(f)).toHaveLength(1);
		const quietUntil = Date.now() + fixtureDeadlineS(1) * 1000;
		while (Date.now() < quietUntil && f.vbCalls().length === 1) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		expect(f.vbCalls()).toHaveLength(1);

		const conflict = await f.run("direct", { source: "f".repeat(40) });
		expect(conflict.rc, conflict.err).toBe(0);
		expect(publishedRows(f)).toHaveLength(1);
		expect(publishedRows(f)[0]!.source).toBe(RECORD_SOURCE);
		expect(`${conflict.out}\n${conflict.err}`).toContain("PUBLISHED_RECORD_CONFLICT");
		expect(conflict.err).toContain("PUBLISH_RECORD_FAILED");
		expect(f.vbCalls()).toHaveLength(1);
	} finally {
		f.cleanup();
	}

	const retry = createReleaseRecordFixture("record-retry");
	try {
		const first = await retry.run("direct", { env: { FAKE_VB_FAIL: "1" } });
		expect(first.rc, first.err).toBe(0);
		expect(publishedRows(retry)).toHaveLength(1);
		const firstCalls = await retry.waitForCalls(1, 8);
		expect(firstCalls).toHaveLength(1);
		const key = firstCalls[0]!.key;
		expect(existsSync(ackFile(retry, key))).toBe(false);
		const replay = await retry.run("copied");
		expect(replay.rc, replay.err).toBe(0);
		expect(publishedRows(retry)).toHaveLength(1);
		const replayCalls = await retry.waitForCalls(2, 8);
		expect(replayCalls).toHaveLength(2);
		expect(replayCalls[1]!.key).toBe(key);
		expect(await retry.waitForFile(ackFile(retry, key), 8)).toBe(true);
	} finally {
		retry.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("held Board does not delay", async () => {
	const f = createReleaseRecordFixture("record-held");
	try {
		const holdFile = join(f.work.path, "release-board");
		const run = await f.run("direct", { env: { FAKE_VB_HOLD_FILE: holdFile } });
		const endedAt = Date.now();
		expect(run.rc, run.err).toBe(0);
		expect(publishedRows(f)).toHaveLength(1);
		expect(await f.waitForFile(join(f.vbDir, "started"), 4)).toBe(true);
		expect(existsSync(join(f.vbDir, "finished"))).toBe(false);
		writeFileSync(holdFile, "release\n");
		expect(await f.waitForFile(join(f.vbDir, "finished"), 4)).toBe(true);
		expect(Date.now()).toBeGreaterThanOrEqual(endedAt);
		const calls = await f.waitForCalls(1, 4);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.text).toContain("RELEASE PUBLISHED");
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);
