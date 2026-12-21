import { afterEach, expect, test } from "bun:test";
import { mkdirSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";

const repo = resolve(import.meta.dir, "../..");
const script = resolve(repo, process.env.NOTICE_READBACK ?? "scripts/notice-subagent-readback.py");
const decoder = new TextDecoder();
const parentTimestamp = "2026-12-06T02:51:18.813Z";
const earlier = "2026-12-06T02:51:18.573Z";
const later = "2026-12-06T02:51:19.000Z";
const notice = {
	type: "custom_message", customType: "kit-upgrade-notice",
	content: "kit-upgrade-notice UPGRADE_NOTICE: omp-kit 0.2.171 is installed; this seat runs 0.2.167; upgrade now.\nAt your next turn boundary, ...",
	display: true, details: { behavior: "UPGRADE_NOTICE" }, attribution: "agent", id: "d24eda62",
	parentId: "fd60aaf6", timestamp: parentTimestamp, runtime: { version: "19.4.3" },
};

function put(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
}

function jsonl(path: string, rows: unknown[]) {
	return put(path, rows.map(row => JSON.stringify(row) + "\n").join(""));
}

const homes: OwnedTmp[] = [];
afterEach(() => {
	for (const home of homes.splice(0)) home.cleanup();
});

function fixture() {
	const scratch = ownedTmp("notice-subagent-readback");
	homes.push(scratch);
	const home = scratch.path;
	const sessions = join(home, ".omp/profiles/claude/agent/sessions/-Developer");
	const parent = join(sessions, "owning-seat.jsonl");
	const nested = join(sessions, "2026-12-03T16-17-16-121Z_01a23cb2-1f59-770b-a0cc-9ce3db56287f");
	function child(name: string, timestamp: string, records: unknown[] = []) {
		return jsonl(join(nested, name), [
			{ type: "title", title: "SplatReview" },
			{ type: "session", version: 3, id: "01a24943-52ad-77d7-93bf-c23c466e4776", timestamp,
				cwd: "/Users/josh/Developer", parentSession: parent },
			...records,
		]);
	}
	return {
		parent, nested, child,
		release(version: string, token = "UPGNOTICESUB2") {
			put(join(home, ".local/opt/omp-kit/releases", version, "CHANGELOG.md"), `- ${token}\n`);
		},
		parentNotice(loaded: string, timestamp = parentTimestamp) {
			return { ...notice, content: notice.content.replace("0.2.167", loaded), timestamp };
		},
		run(rc: number, stdout: string, ...args: string[]) {
			const result = runFixture(["python3", script, ...args], {
				cwd: repo, env: { PATH: process.env.PATH, HOME: home },
			});
			expect(decoder.decode(result.stdout).trim(), decoder.decode(result.stderr)).toBe(stdout);
			expect(result.rc).toBe(rc);
		},
	};
}

test("attributes only a clean child started after its fixed parent's actual notice record", () => {
	const f = fixture();
	f.release("0.2.168");
	f.release("0.2.167");
	jsonl(f.parent, [notice]);
	f.child("SplatReview.jsonl", later);
	f.child("earlier.jsonl", earlier, [notice]);
	f.child("simultaneous.jsonl", parentTimestamp, [notice]);
	jsonl(join(dirname(f.parent), "top-level.jsonl"), [notice]);
	f.child("changes.jsonl", later, [notice]);
	const stale = f.child("stale.jsonl", later, [notice]);
	utimesSync(stale, 1, 1);
	f.run(0, "scanned=3 attributed=1 notices=0 skipped=0 fix=0.2.167", "--days", "1");
});

test("an old seat does not provide evidence, even across a version digit boundary", () => {
	const f = fixture();
	f.release("0.2.10");
	f.release("0.2.11");
	f.release("0.2.9", "NOTUPGNOTICESUB2");
	jsonl(f.parent, [f.parentNotice("0.2.9"), { ...notice, content: "bad parent notice text" }]);
	f.child("clean.jsonl", later);
	f.run(1, "scanned=1 attributed=0 notices=0 skipped=0 fix=0.2.10");
});

test("a notice in an attributed child fails, even when its content cannot be parsed", () => {
	const f = fixture();
	f.release("0.2.167");
	jsonl(f.parent, [notice]);
	f.child("leaked.jsonl", later, [notice, { ...notice, content: "malformed notice content" }]);
	f.child("second-leak.jsonl", later, [{ ...notice, content: "malformed notice content" }]);
	f.run(1, "scanned=2 attributed=2 notices=2 skipped=0 fix=0.2.167");
});

test("refuses when no installed release records the fix", () => {
	const f = fixture();
	f.release("0.2.167", "other fix");
	f.child("clean.jsonl", later);
	f.run(1, "scanned=0 attributed=0 notices=0 skipped=0 fix=none");
});

test("deadline zero reports incomplete evidence with counts", () => {
	const f = fixture();
	f.release("0.2.167");
	jsonl(f.parent, [notice]);
	f.child("clean.jsonl", later);
	f.run(1, "deadline\nscanned=0 attributed=0 notices=0 skipped=0 fix=none", "--deadline", "0");
});

test("attributes a clean child after a large parent notice", () => {
	const f = fixture();
	f.release("0.2.168");
	f.release("0.2.167");
	jsonl(f.parent, [notice]);
	truncateSync(f.parent, 20 * 1024 * 1024);
	f.child("clean.jsonl", later);
	f.run(0, "scanned=1 attributed=1 notices=0 skipped=0 fix=0.2.167", "--days", "1");
});

test("oversize files and missing early headers cannot provide clean evidence", () => {
	const f = fixture();
	f.release("0.2.167");
	jsonl(f.parent, [notice]);
	const oversized = f.child("big.jsonl", later);
	truncateSync(oversized, 64 * 1024 * 1024);
	jsonl(join(f.nested, "late-header.jsonl"), [
		...Array.from({ length: 5 }, () => ({ type: "title" })),
		{ type: "session", timestamp: later, parentSession: f.parent },
	]);
	f.run(1, "scanned=2 attributed=0 notices=0 skipped=2 fix=0.2.167");
});
