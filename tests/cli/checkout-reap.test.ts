import { afterEach, expect, test } from "bun:test";
import { closeSync, mkdirSync, openSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as CheckoutReap from "../../src/checkout-reap.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// CHECKOUT_REAP_MODULE lets scripts/plant-parent.sh run these tests against the parent commit's reaper.
const reap = (await import(process.env.CHECKOUT_REAP_MODULE ?? "../../src/checkout-reap.ts")) as typeof CheckoutReap;
type Row = CheckoutReap.CheckoutListRow;

afterEach(cleanupAllOwnedTmp);

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-06T00:00:00Z");
const GIT_ENV: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) GIT_ENV[key] = value;
GIT_ENV.GIT_CONFIG_GLOBAL = "/dev/null";
GIT_ENV.GIT_CONFIG_NOSYSTEM = "1";

const VALID_PATCH = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n one\n+two\n";
// Context that exists nowhere in the recorded HEAD tree: `git apply --check` refuses it.
const UNAPPLIABLE_PATCH = "diff --git a/missing.txt b/missing.txt\n--- a/missing.txt\n+++ b/missing.txt\n@@ -1 +1,2 @@\n absent\n+two\n";

function base(): string {
	return ownedTmp("checkout-reap", { root: join(import.meta.dir, "..", "..", "var", "agent-tmp") }).path;
}

function git(repo: string, ...args: string[]): string {
	const run = runSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=reap-test", "-c", "user.email=reap-test@example.com", ...args],
		{ cwd: repo, deadline_s: fixtureDeadlineS(), max_output_bytes: 1 << 20, env: GIT_ENV });
	expect(run.rc).toBe(0);
	return new TextDecoder().decode(run.stdout).trim();
}

/** A real source repository (archive verification exports its HEAD tree) holding a.txt. */
function sourceRepo(root: string): string {
	const source = join(root, "source");
	mkdirSync(source, { recursive: true });
	git(source, "init", "-q");
	writeFileSync(join(source, "a.txt"), "one\n");
	git(source, "add", "a.txt");
	git(source, "commit", "-qm", "seed [pending]");
	return source;
}

// What an ovnfs daemon restart leaves behind: `touched` an hour old on a checkout nobody has written in weeks.
function dirtyRow(name: string, source: string, session: string | null, extra: Partial<Row> = {}): Row {
	return { name, path: join("/checkouts", name), source, dirty: true, created: new Date(NOW - 20 * DAY).toISOString(),
		touched: new Date(NOW - 3_600_000).toISOString(), session, ...extra };
}

const CHANGED = { available: true, empty: false, paths: ["a.txt"] };

test("CHECKOUTREAP2 dirty orphan: no live owner is archived with a verified patch and removed, a live owner is refused and named", () => {
	const root = base();
	const source = sourceRepo(root);
	const rows = [dirtyRow("no-session", source, null), dirtyRow("dead-session", source, "s-dead"), dirtyRow("live-session", source, "s-live")];
	const owners: Record<string, CheckoutReap.OwnerState> = { "no-session": "none", "dead-session": "dead", "live-session": "live" };
	const removed: string[] = [];
	const result = reap.applyCheckoutReap({ now: NOW, idleDays: 7, archiveRoot: join(root, "archive"), tmpRoot: root, freeBytes: () => null,
		list: () => ({ rows }), diff: () => CHANGED, lastWriteMs: () => NOW - 8 * DAY, ownerState: (row) => owners[row.name] ?? "unknown",
		patchText: () => VALID_PATCH, rm: (name) => { removed.push(name); return true; } });
	expect([...result.reaped].sort()).toEqual(["dead-session", "no-session"]);
	expect([...removed].sort()).toEqual(["dead-session", "no-session"]);
	expect(result.kept).toEqual([{ name: "live-session", reason: "owner-live" }]);
	expect(result.archives.length).toBe(2);
	for (const dir of result.archives) {
		expect(readFileSync(join(dir, "checkout.patch"), "utf8")).toBe(VALID_PATCH);
		const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { sourceHead: string };
		expect(manifest.sourceHead).toBe(git(source, "rev-parse", "HEAD"));
	}
});

test("CHECKOUTREAP2 dirty orphan: an owner that cannot be told is kept, and one that turns live before the delete is kept", () => {
	const root = base();
	const source = sourceRepo(root);
	const unknown = dirtyRow("unknown-owner", source, "s-unknown");
	const turning = dirtyRow("turns-live", source, null);
	const calls: Record<string, number> = {};
	const removed: string[] = [];
	const result = reap.applyCheckoutReap({ now: NOW, idleDays: 7, archiveRoot: join(root, "archive"), tmpRoot: root, freeBytes: () => null,
		list: () => ({ rows: [unknown, turning] }), diff: () => CHANGED, lastWriteMs: () => NOW - 8 * DAY, patchText: () => VALID_PATCH,
		// plan-time probe says nobody works in turns-live; the fresh act-time probe finds a process inside it
		ownerState: (row) => {
			calls[row.name] = (calls[row.name] ?? 0) + 1;
			if (row.name === "unknown-owner") return "unknown";
			return calls[row.name] === 1 ? "none" : "live";
		},
		rm: (name) => { removed.push(name); return true; } });
	expect(removed).toEqual([]);
	expect(result.reaped).toEqual([]);
	expect([...result.kept].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
		{ name: "turns-live", reason: "owner-live" }, { name: "unknown-owner", reason: "owner-unknown" }]);
	expect(calls["turns-live"]).toBe(2);
});

test("CHECKOUTREAD1 clean sessionless rows obey both the inventory and removal-time owner checks", () => {
	const root = base();
	const source = sourceRepo(root);
	const rows = ["initial-reader", "unavailable", "arriving-reader", "clear"].map(name =>
		dirtyRow(name, source, null, { dirty: false }));
	const seen = new Set<string>();
	const removed: string[] = [];
	const result = reap.applyCheckoutReap({ now: NOW, idleDays: 7, archiveRoot: join(root, "archive"), tmpRoot: root,
		list: () => ({ rows }), patchText: () => VALID_PATCH, freeBytes: () => null,
		ownerState(row) {
			if (row.name === "initial-reader") return "live";
			if (row.name === "unavailable") return "unknown";
			const again = seen.has(row.name);
			seen.add(row.name);
			return row.name === "arriving-reader" && again ? "live" : "none";
		},
		rm(name) { removed.push(name); return true; },
	});
	expect(removed).toEqual(["clear"]);
	expect(result.kept).toEqual(expect.arrayContaining([
		{ name: "initial-reader", reason: "owner-live" },
		{ name: "unavailable", reason: "owner-unknown" },
		{ name: "arriving-reader", reason: "owner-live" },
	]));
});

test.skipIf(process.platform !== "darwin")("CHECKOUTREAD1 the live native census protects a descriptor held outside the checkout cwd", () => {
	const path = join(base(), "checkout");
	mkdirSync(path);
	const file = join(path, "tracked.txt");
	writeFileSync(file, "still reading\n");
	const row = dirtyRow("fd-holder", path, null, { dirty: false, path });
	const fd = openSync(file, "r");
	try {
		expect(reap.makeDefaultOwnerState()(row)).toBe("live");
	} finally {
		closeSync(fd);
	}
	expect(reap.makeDefaultOwnerState()(row)).toBe("none");
});

test("CHECKOUTREAP2 idle clock: a restart-rewritten touched does not reset idleness, a recent real write refuses", () => {
	const root = base();
	const source = sourceRepo(root);
	const diffCalls: string[] = [];
	const write: Record<string, number | null> = {
		"restarted": NOW - 8 * DAY, // touched an hour ago (restart), content unchanged for 8 days
		"written-yesterday": NOW - 3_600_000 * 20,
		"clock-unknown": null,
	};
	const rows = [dirtyRow("restarted", source, null), dirtyRow("written-yesterday", source, null, { touched: new Date(NOW - 30 * DAY).toISOString() }),
		dirtyRow("clock-unknown", source, null)];
	const plan = reap.planCheckoutReap({ now: NOW, idleDays: 7, list: () => ({ rows }), diff: (name) => { diffCalls.push(name); return CHANGED; },
		lastWriteMs: (row) => write[row.name] ?? null, ownerState: () => "none" });
	const byName = Object.fromEntries(plan.rows.map((row) => [row.name, row]));
	expect(byName.restarted?.eligible).toBe(true);
	expect(byName.restarted?.reason).toBe("idle-dirty-orphan-eligible");
	expect(Math.round(byName.restarted?.idleHours ?? 0)).toBe(192);
	expect(byName["written-yesterday"]?.eligible).toBe(false);
	expect(byName["written-yesterday"]?.reason).toBe("active-write-recently");
	expect(byName["clock-unknown"]?.eligible).toBe(false);
	expect(byName["clock-unknown"]?.reason).toBe("write-clock-unknown");
	// a checkout written inside the bar is refused before its (slow) diff is read
	expect(diffCalls).not.toContain("written-yesterday");
});

test("CHECKOUTREAP2 idle clock: the production clock reads changed-path mtimes, not touched", () => {
	const root = base();
	const source = sourceRepo(root);
	const checkout = (name: string, fileAge: number | null, dirAge: number): Row => {
		const path = join(root, "checkouts", name);
		mkdirSync(path, { recursive: true });
		if (fileAge !== null) {
			writeFileSync(join(path, "a.txt"), "changed\n");
			utimesSync(join(path, "a.txt"), new Date(NOW - fileAge), new Date(NOW - fileAge));
		}
		utimesSync(path, new Date(NOW - dirAge), new Date(NOW - dirAge));
		return dirtyRow(name, source, null, { path });
	};
	const rows = [checkout("file-old", 8 * DAY, 8 * DAY), checkout("file-new", 3_600_000, 8 * DAY),
		checkout("deleted-old", null, 8 * DAY), checkout("deleted-new", null, 3_600_000),
		dirtyRow("young", source, null, { created: new Date(NOW - DAY).toISOString() })];
	const diffCalls: string[] = [];
	const plan = reap.planCheckoutReap({ now: NOW, idleDays: 7, list: () => ({ rows }), ownerState: () => "none",
		diff: (name) => { diffCalls.push(name); return CHANGED; } });
	const verdict = Object.fromEntries(plan.rows.map((row) => [row.name, row.reason]));
	expect(verdict).toEqual({ "file-old": "idle-dirty-orphan-eligible", "file-new": "active-write-recently",
		"deleted-old": "idle-dirty-orphan-eligible", "deleted-new": "active-write-recently", young: "active-write-recently" });
	// a deleted path is dated by its surviving parent directory; a young checkout needs no diff at all
	expect(diffCalls).not.toContain("young");
});

test("CHECKOUTREAP2 unverifiable patch: a patch that fails git apply --check is refused and the checkout is kept", () => {
	const root = base();
	const source = sourceRepo(root);
	const run = (patch: string): { reaped: string[]; kept: { name: string; reason: string }[]; removed: string[] } => {
		const removed: string[] = [];
		const result = reap.applyCheckoutReap({ now: NOW, idleDays: 7, archiveRoot: join(root, `archive-${patch.length}`), tmpRoot: root, freeBytes: () => null,
			list: () => ({ rows: [dirtyRow("orphan", source, null)] }), diff: () => CHANGED, lastWriteMs: () => NOW - 8 * DAY,
			ownerState: () => "none", patchText: () => patch, rm: (name) => { removed.push(name); return true; } });
		return { reaped: result.reaped, kept: result.kept, removed };
	};
	const bad = run(UNAPPLIABLE_PATCH);
	expect(bad.removed).toEqual([]);
	expect(bad.reaped).toEqual([]);
	expect(bad.kept).toEqual([{ name: "orphan", reason: "archive-unverifiable" }]);
	// control: the same checkout with an appliable patch is removed
	expect(run(VALID_PATCH).reaped).toEqual(["orphan"]);
});
