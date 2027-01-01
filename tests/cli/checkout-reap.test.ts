import { afterEach, expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as CheckoutReap from "../../src/checkout-reap.ts";
import { preserveCheckout, restorePreservedCheckout, supersessionVerdict, verifyPreservedArchive } from "../../src/checkout-preservation.ts";
import { isPreservedManifest } from "../../src/checkout-reap-schema.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { __testing as censusTesting, collectCensus, censusDoctorFinding, validateCensusSnapshot, writeCensusSignal, type CensusInput, type CensusListRow } from "../../src/checkout-census.ts";
import type { CheckoutOwnerStampV1 } from "../../src/checkout-owners.ts";
import { evaluateTick } from "../../src/tick-loop.ts";
import { validateJsonSchema } from "../../src/mcp-apply.ts";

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
	return { name, id: `native-${name}`, path: join("/checkouts", name), source, dirty: true, created: new Date(NOW - 20 * DAY).toISOString(),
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
		patchText: () => VALID_PATCH, rm: (name) => { removed.push(name); return true; }, readback: () => "absent" });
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
		rm(name) { removed.push(name); return true; }, readback: () => "absent",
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
}, fixtureDeadlineS(30) * 1000);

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
			ownerState: () => "none", patchText: () => patch, rm: (name) => { removed.push(name); return true; }, readback: () => "absent" });
		return { reaped: result.reaped, kept: result.kept, removed };
	};
	const bad = run(UNAPPLIABLE_PATCH);
	expect(bad.removed).toEqual([]);
	expect(bad.reaped).toEqual([]);
	expect(bad.kept).toEqual([{ name: "orphan", reason: "archive-unverifiable" }]);
	// control: the same checkout with an appliable patch is removed
	expect(run(VALID_PATCH).reaped).toEqual(["orphan"]);
});

function gitWith(env: Record<string, string>, cwd: string, ...args: string[]): string {
	const run = runSync(["git", ...args], { cwd, deadline_s: fixtureDeadlineS(), max_output_bytes: 1 << 20, env: { ...GIT_ENV, ...env } });
	expect(run.rc).toBe(0);
	return new TextDecoder().decode(run.stdout).trim();
}

function initPreserveSource(root: string, name: string): { source: string; baseOid: string } {
	const source = join(root, name);
	mkdirSync(source, { recursive: true });
	git(source, "init", "-q");
	writeFileSync(join(source, "a.txt"), "one\n");
	writeFileSync(join(source, "b.bin"), Buffer.from([0, 1, 2, 255, 10, 0]));
	writeFileSync(join(source, "keep.txt"), "keep\n");
	writeFileSync(join(source, ".gitignore"), "ignored/\n*.log\n");
	git(source, "add", "-A");
	git(source, "commit", "-qm", "seed [pending]");
	return { source, baseOid: git(source, "rev-parse", "HEAD") };
}
function cloneCheckout(root: string, source: string, name: string): string {
	const path = join(root, name);
	git(root, "clone", "-q", source, path);
	return path;
}
function committed(repo: string, message: string): string {
	git(repo, "add", "-A");
	git(repo, "commit", "-qm", message);
	return git(repo, "rev-parse", "HEAD");
}
function realRow(name: string, path: string, source: string): Row {
	return { name, id: `native-${name}`, path, source, dirty: true, created: new Date(NOW - 20 * DAY).toISOString(),
		touched: new Date(NOW - 8 * DAY).toISOString(), session: null };
}

test("preserve-then-reap control", () => {
	const root = base();
	const { source, baseOid } = initPreserveSource(root, "control-source");
	const archiveRoot = join(root, "archive");
	const DAY_MS = 10 * 1024 * 1024 * 1024;

	// T3 checkout-base binary and ignored/private-byte restore.
	const co1 = cloneCheckout(root, source, "co-binary");
	writeFileSync(join(co1, "b.bin"), Buffer.from([9, 8, 0, 255, 7, 1, 2, 3]));
	writeFileSync(join(co1, "a.txt"), "changed\n");
	mkdirSync(join(co1, "ignored"), { recursive: true });
	writeFileSync(join(co1, "ignored", "private.bin"), Buffer.from([0, 255, 1, 2, 3]));
	chmodSync(join(co1, "ignored", "private.bin"), 0o600);
	committed(co1, "binary work [pending]");
	writeFileSync(join(co1, "untracked.txt"), "private bytes\n");
	const r1 = preserveCheckout({ name: "control-binary", checkoutPath: co1, sourceRepo: source, archiveRoot, now: NOW, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r1.reason).toBe("archive-verified");
	expect(r1.verified).toBe(true);
	expect(isPreservedManifest(JSON.parse(readFileSync(join(r1.archiveDir, "manifest.json"), "utf8")))).toBe(true);
	expect(r1.manifest?.base.commit).toBe(baseOid);
	expect(r1.manifest?.privateData.some((entry) => entry.path === "ignored/private.bin" && entry.type === "file")).toBe(true);
	expect(r1.manifest?.privateData.some((entry) => entry.path === "untracked.txt")).toBe(true);
	expect(verifyPreservedArchive(r1.archiveDir).verified).toBe(true);
	// Atomic archive: no staging directory is left beside the complete archive.
	expect(readdirSync(dirname(r1.archiveDir)).every((entry) => !entry.startsWith(".control-binary-"))).toBe(true);
	const restore1 = join(root, "restore-binary");
	const rr1 = restorePreservedCheckout(r1.archiveDir, restore1, { sourceRepo: source });
	expect(rr1.reason).toBe("restore-verified");
	expect(rr1.verified).toBe(true);
	expect(readFileSync(join(restore1, "b.bin"))).toEqual(Buffer.from([9, 8, 0, 255, 7, 1, 2, 3]));
	expect(readFileSync(join(restore1, "ignored", "private.bin"))).toEqual(Buffer.from([0, 255, 1, 2, 3]));
	expect(statSync(join(restore1, "ignored", "private.bin")).mode & 0o777).toBe(0o600);
	expect(readFileSync(join(restore1, "untracked.txt"), "utf8")).toBe("private bytes\n");

	// Staged-only blob/index restore with a base-identical working file.
	const co2 = cloneCheckout(root, source, "co-staged");
	const stagedOid = (() => {
		writeFileSync(join(co2, "a.txt"), "staged bytes\n");
		git(co2, "add", "a.txt");
		const oid = git(co2, "rev-parse", ":a.txt");
		writeFileSync(join(co2, "a.txt"), "one\n");
		git(co2, "update-index", "--skip-worktree", "--", "keep.txt");
		return oid;
	})();
	const r2 = preserveCheckout({ name: "control-staged", checkoutPath: co2, sourceRepo: source, archiveRoot, now: NOW + 1000, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r2.verified).toBe(true);
	expect(r2.manifest?.index).not.toBeNull();
	const idx2 = JSON.parse(readFileSync(join(r2.archiveDir, r2.manifest!.index!.file), "utf8")) as { entries: { path: string; oid: string; skipWorktree: boolean }[] };
	expect(idx2.entries.find((entry) => entry.path === "a.txt")?.oid).toBe(stagedOid);
	expect(idx2.entries.find((entry) => entry.path === "keep.txt")?.skipWorktree).toBe(true);
	const restore2 = join(root, "restore-staged");
	const rr2 = restorePreservedCheckout(r2.archiveDir, restore2, { sourceRepo: source });
	expect(rr2.verified).toBe(true);
	expect(rr2.isolatedIndex).not.toBeNull();
	expect(rr2.objectStore).not.toBeNull();
	const idxEnv2 = { GIT_DIR: rr2.objectStore!, GIT_INDEX_FILE: rr2.isolatedIndex!, GIT_WORK_TREE: restore2 };
	expect(gitWith(idxEnv2, restore2, "ls-files", "--stage", "-z")).toContain(`${stagedOid} 0\ta.txt`);
	expect(gitWith(idxEnv2, restore2, "ls-files", "-v", "-z")).toContain("S keep.txt");
	expect(readFileSync(join(restore2, "a.txt"), "utf8")).toBe("one\n");

	// Non-HEAD roots.
	const co3 = cloneCheckout(root, source, "co-roots");
	git(co3, "checkout", "-q", "-b", "feature");
	writeFileSync(join(co3, "feature.txt"), "unique\n");
	const featureOid = committed(co3, "feature work [pending]");
	git(co3, "checkout", "-q", "--detach", baseOid);
	const r3 = preserveCheckout({ name: "control-roots", checkoutPath: co3, sourceRepo: source, archiveRoot, now: NOW + 2000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS });
	expect(r3.reason).toBe("archive-verified");
	expect(r3.verified).toBe(true);
	expect(r3.manifest?.roots.unlanded).toContain(featureOid);
	expect(r3.manifest?.bundle?.roots).toContain(featureOid);
	const rr3 = restorePreservedCheckout(r3.archiveDir, join(root, "restore-roots"), { sourceRepo: source });
	expect(rr3.verified).toBe(true);
	expect(rr3.commitsDir).not.toBeNull();
	expect(git(rr3.commitsDir!, "cat-file", "-e", `${featureOid}^{commit}`)).toBe("");

	// Whitespace-divergent supersession refusal.
	const left = join(root, "super-left"), right = join(root, "super-right");
	mkdirSync(left); mkdirSync(right);
	writeFileSync(join(left, "w.txt"), "alpha beta\n");
	writeFileSync(join(right, "w.txt"), "alpha   beta\n");
	expect(supersessionVerdict(left, right)).toMatchObject({ equivalent: false, reason: "supersession-whitespace-divergent" });
	writeFileSync(join(right, "w.txt"), "alpha beta\n");
	expect(supersessionVerdict(left, right)).toMatchObject({ equivalent: true, reason: "supersession-equivalent" });

	// Ref conflict and alternate bundle: the existing anchor is never clobbered.
	const co5 = cloneCheckout(root, source, "co-conflict");
	writeFileSync(join(co5, "a.txt"), "conflict commit\n");
	const conflictOid = committed(co5, "conflict work [pending]");
	git(source, "fetch", "-q", co5, "HEAD:refs/heads/donor");
	git(source, "update-ref", "refs/omp-kit/preserved/control-conflict", baseOid);
	const r5 = preserveCheckout({ name: "control-conflict", checkoutPath: co5, sourceRepo: source, archiveRoot, now: NOW + 3000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS });
	expect(r5.reason).toBe("archive-verified");
	expect(r5.verified).toBe(true);
	expect(r5.manifest?.anchor).toMatchObject({ status: "conflict", existingOid: baseOid });
	expect(r5.manifest?.bundle?.verified).toBe(true);
	expect(git(source, "rev-parse", "refs/omp-kit/preserved/control-conflict")).toBe(baseOid);
	const rr5 = restorePreservedCheckout(r5.archiveDir, join(root, "restore-conflict"), { sourceRepo: source });
	expect(rr5.verified).toBe(true);
	expect(git(rr5.commitsDir!, "cat-file", "-e", `${conflictOid}^{commit}`)).toBe("");

	// Empty-worktree receipt.
	const co6 = cloneCheckout(root, source, "co-empty");
	const r6 = preserveCheckout({ name: "control-empty", checkoutPath: co6, sourceRepo: source, archiveRoot, now: NOW + 4000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS });
	expect(r6.reason).toBe("archive-verified");
	expect(r6.verified).toBe(true);
	expect(r6.emptyWorktree).toBe(true);
	expect(r6.manifest?.emptyWorktree).toBe(true);
	expect(r6.manifest?.patch).toBeNull();
	const rr6 = restorePreservedCheckout(r6.archiveDir, join(root, "restore-empty"), { sourceRepo: source });
	expect(rr6.verified).toBe(true);
	expect(readFileSync(join(root, "restore-empty", "a.txt"), "utf8")).toBe("one\n");

	// Offsite fallback when local capacity is exhausted.
	const offsiteRoot = join(root, "offsite");
	const r7 = preserveCheckout({ name: "control-offsite", checkoutPath: co1, sourceRepo: source, archiveRoot: join(root, "archive-offsite"), now: NOW + 5000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => 1024, floorBytes: 0, offsiteRoot });
	expect(r7.reason).toBe("offsite-archive-verified");
	expect(r7.verified).toBe(true);
	expect(r7.offsite).toBe(true);
	expect(r7.archiveDir.startsWith(offsiteRoot)).toBe(true);
	expect(verifyPreservedArchive(r7.archiveDir).verified).toBe(true);
	expect(existsSync(join(root, "archive-offsite"))).toBe(false);
	// A local archive that fails verification falls back to the verified offsite copy.
	let verifyCalls = 0;
	const rOffVerify = preserveCheckout({ name: "control-offsite-verify", checkoutPath: co1, sourceRepo: source,
		archiveRoot: join(root, "archive-verify-fail"), offsiteRoot: join(root, "offsite-verify"), now: NOW + 5100,
		baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS,
		verify: (dir) => { verifyCalls++; return verifyCalls === 1 ? { verified: false, reason: "simulated-local-failure", manifest: null } : verifyPreservedArchive(dir); } });
	expect(rOffVerify.verified).toBe(true);
	expect(rOffVerify.offsite).toBe(true);
	expect(rOffVerify.archiveDir.startsWith(join(root, "offsite-verify"))).toBe(true);
	expect(verifyCalls).toBe(2);
	const rRefuseVerify = preserveCheckout({ name: "control-verify-refuse", checkoutPath: co1, sourceRepo: source,
		archiveRoot: join(root, "archive-verify-refuse"), now: NOW + 5200, baseCommit: baseOid, authoritativeTip: baseOid,
		freeBytes: () => DAY_MS, verify: () => ({ verified: false, reason: "simulated-local-failure", manifest: null }) });
	expect(rRefuseVerify.verified).toBe(false);
	expect(rRefuseVerify.reason).toBe("simulated-local-failure");
	expect(existsSync(rRefuseVerify.archiveDir)).toBe(false);

	// Preserve before remove: a failed capacity/admission retains the checkout and names the refusal.
	const removed: string[] = [];
	const keptAp = reap.applyCheckoutReap({ now: NOW + 6000, idleDays: 7, archiveRoot: join(root, "archive-reap"), tmpRoot: root,
		freeBytes: () => DAY_MS, list: () => ({ rows: [realRow("control-reap", co6, source)] }), diff: () => CHANGED,
		lastWriteMs: () => NOW - 8 * DAY, ownerState: () => "none", baseCommit: () => baseOid, authoritativeTip: baseOid,
		rm: (name) => { removed.push(name); return true; }, readback: () => "absent" });
	expect(keptAp.reaped).toEqual(["control-reap"]);
	expect(removed).toEqual(["control-reap"]);
	expect(keptAp.archives.length).toBe(1);
	expect(isPreservedManifest(JSON.parse(readFileSync(join(keptAp.archives[0]!, "manifest.json"), "utf8")))).toBe(true);
	const removedRefuse: string[] = [];
	const refused = reap.applyCheckoutReap({ now: NOW + 7000, idleDays: 7, archiveRoot: join(root, "archive-refuse"), tmpRoot: root,
		freeBytes: () => 1024, list: () => ({ rows: [realRow("refuse-remove", co6, source)] }), diff: () => CHANGED,
		lastWriteMs: () => NOW - 8 * DAY, ownerState: () => "none", baseCommit: () => baseOid, authoritativeTip: baseOid,
		rm: (name) => { removedRefuse.push(name); return true; } });
	expect(refused.reaped).toEqual([]);
	expect(removedRefuse).toEqual([]);
	expect(refused.kept).toEqual([{ name: "refuse-remove", reason: "archive-capacity-refused" }]);
	expect(existsSync(co6)).toBe(true);
	cleanupAllOwnedTmp();
}, fixtureDeadlineS(180) * 1000);

test("preserve-then-reap symlink and skip-worktree restore", () => {
	const root = base();
	const { source, baseOid } = initPreserveSource(root, "symlink-source");
	const archiveRoot = join(root, "archive");
	const DAY_MS = 10 * 1024 * 1024 * 1024;

	// Commit symlinks to source, then clone; skip-worktree absence is relative to that HEAD.
	symlinkSync("a.txt", join(source, "tracked-link"));
	symlinkSync("missing-target", join(source, "dangling-link"));
	const baseOid2 = committed(source, "tracked symlinks [pending]");
	void baseOid;
	const co = cloneCheckout(root, source, "co-symlink");
	expect(lstatSync(join(co, "tracked-link")).isSymbolicLink()).toBe(true);
	expect(readlinkSync(join(co, "dangling-link"))).toBe("missing-target");

	// skip-worktree path is absent from the worktree but present in the index.
	git(co, "update-index", "--skip-worktree", "--", "keep.txt");
	rmSync(join(co, "keep.txt"));
	expect(existsSync(join(co, "keep.txt"))).toBe(false);

	// Change a tracked file so the checkout is dirty and preservation is meaningful.
	writeFileSync(join(co, "a.txt"), "changed\n");
	const r = preserveCheckout({ name: "symlink-dangling", checkoutPath: co, sourceRepo: source, archiveRoot, now: NOW, baseCommit: baseOid2, freeBytes: () => DAY_MS });
	expect(r.verified).toBe(true);
	expect(r.reason).toBe("archive-verified");

	// Dangling symlink must survive in the archive, not disappear via existsSync.
	const archiveBase = join(r.archiveDir, "base");
	expect(lstatSync(join(archiveBase, "dangling-link")).isSymbolicLink()).toBe(true);
	expect(readlinkSync(join(archiveBase, "dangling-link"))).toBe("missing-target");

	const restoreDir = join(root, "restore-symlink");
	const rr = restorePreservedCheckout(r.archiveDir, restoreDir, { sourceRepo: source });
	expect(rr.verified).toBe(true);
	// Restored worktree keeps the symlinks and the skip-worktree absence.
	expect(lstatSync(join(restoreDir, "tracked-link")).isSymbolicLink()).toBe(true);
	expect(lstatSync(join(restoreDir, "dangling-link")).isSymbolicLink()).toBe(true);
	expect(readlinkSync(join(restoreDir, "dangling-link"))).toBe("missing-target");
	expect(existsSync(join(restoreDir, "keep.txt"))).toBe(false);
	const idxEnv = { GIT_DIR: rr.objectStore!, GIT_INDEX_FILE: rr.isolatedIndex!, GIT_WORK_TREE: restoreDir };
	expect(gitWith(idxEnv, restoreDir, "ls-files", "-v", "-z")).toContain("S keep.txt");
	cleanupAllOwnedTmp();
}, fixtureDeadlineS(180) * 1000);

test("preserve-then-reap plants", () => {
	const root = base();
	const { source, baseOid } = initPreserveSource(root, "plant-source");
	const archiveRoot = join(root, "archive");
	const DAY_MS = 10 * 1024 * 1024 * 1024;

	// Missed staged-only: base-identical working file, staged blob and index flag restored independently.
	const co1 = cloneCheckout(root, source, "pco-staged");
	writeFileSync(join(co1, "a.txt"), "plant staged\n");
	git(co1, "add", "a.txt");
	const plantStagedOid = git(co1, "rev-parse", ":a.txt");
	writeFileSync(join(co1, "a.txt"), "one\n");
	git(co1, "update-index", "--assume-unchanged", "--", "keep.txt");
	const r1 = preserveCheckout({ name: "plant-staged", checkoutPath: co1, sourceRepo: source, archiveRoot, now: NOW, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r1.verified).toBe(true);
	expect(r1.manifest?.index).not.toBeNull();
	const saveIdx = JSON.parse(readFileSync(join(r1.archiveDir, r1.manifest!.index!.file), "utf8")) as { entries: { path: string; oid: string; assumeUnchanged: boolean }[] };
	expect(saveIdx.entries.find((entry) => entry.path === "a.txt")?.oid).toBe(plantStagedOid);
	expect(saveIdx.entries.find((entry) => entry.path === "keep.txt")?.assumeUnchanged).toBe(true);
	const restore1 = join(root, "prestore-staged");
	const rr1 = restorePreservedCheckout(r1.archiveDir, restore1, { sourceRepo: source });
	expect(rr1.verified).toBe(true);
	expect(readFileSync(join(restore1, "a.txt"), "utf8")).toBe("one\n");
	const idxEnv1 = { GIT_DIR: rr1.objectStore!, GIT_INDEX_FILE: rr1.isolatedIndex!, GIT_WORK_TREE: restore1 };
	expect(gitWith(idxEnv1, restore1, "ls-files", "--stage", "-z")).toContain(`${plantStagedOid} 0\ta.txt`);
	expect(gitWith(idxEnv1, restore1, "ls-files", "-v", "-z")).toContain("h keep.txt");

	// Missed ignored-only: ignored bytes/mode are preserved even with no tracked patch.
	const co2 = cloneCheckout(root, source, "pco-ignored");
	mkdirSync(join(co2, "ignored"), { recursive: true });
	writeFileSync(join(co2, "ignored", "only.bin"), Buffer.from([0, 9, 8, 255]));
	chmodSync(join(co2, "ignored", "only.bin"), 0o600);
	const r2 = preserveCheckout({ name: "plant-ignored", checkoutPath: co2, sourceRepo: source, archiveRoot, now: NOW + 1000, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r2.verified).toBe(true);
	expect(r2.emptyWorktree).toBe(false);
	expect(r2.manifest?.patch).toBeNull();
	expect(r2.manifest?.privateData.some((entry) => entry.path === "ignored/only.bin")).toBe(true);
	const restore2 = join(root, "prestore-ignored");
	expect(restorePreservedCheckout(r2.archiveDir, restore2, { sourceRepo: source }).verified).toBe(true);
	expect(readFileSync(join(restore2, "ignored", "only.bin"))).toEqual(Buffer.from([0, 9, 8, 255]));
	expect(statSync(join(restore2, "ignored", "only.bin")).mode & 0o777).toBe(0o600);

	// Missed non-HEAD work: a branch root not on the authoritative tip is preserved in the bundle and reachable after restore.
	const co3 = cloneCheckout(root, source, "pco-roots");
	git(co3, "checkout", "-q", "-b", "feature");
	writeFileSync(join(co3, "feature.txt"), "plant unique\n");
	const plantFeature = committed(co3, "plant feature [pending]");
	git(co3, "checkout", "-q", "--detach", baseOid);
	const r3 = preserveCheckout({ name: "plant-roots", checkoutPath: co3, sourceRepo: source, archiveRoot, now: NOW + 2000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS });
	expect(r3.verified).toBe(true);
	expect(r3.manifest?.roots.unlanded).toContain(plantFeature);
	expect(r3.manifest?.bundle?.roots).toContain(plantFeature);
	const rr3 = restorePreservedCheckout(r3.archiveDir, join(root, "prestore-roots"), { sourceRepo: source });
	expect(rr3.verified).toBe(true);
	expect(git(rr3.commitsDir!, "cat-file", "-e", `${plantFeature}^{commit}`)).toBe("");

	// Failed verification: a corrupted patch fails verification and removal is refused.
	const co4 = cloneCheckout(root, source, "pco-corrupt");
	writeFileSync(join(co4, "a.txt"), "corrupt work\n");
	committed(co4, "corrupt work [pending]");
	const r4 = preserveCheckout({ name: "plant-corrupt", checkoutPath: co4, sourceRepo: source, archiveRoot, now: NOW + 3000, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r4.verified).toBe(true);
	const patchPath4 = join(r4.archiveDir, "checkout.patch");
	writeFileSync(patchPath4, `${readFileSync(patchPath4, "utf8")}corrupt\n`);
	expect(verifyPreservedArchive(r4.archiveDir).verified).toBe(false);
	const rr4 = restorePreservedCheckout(r4.archiveDir, join(root, "prestore-corrupt"), { sourceRepo: source });
	expect(rr4.verified).toBe(false);
	expect(rr4.reason).toBe("payload-mismatch: checkout.patch");

	// Wrong base: the captured base tree is the actual diff base, not HEAD; a tampered base refuses.
	const r5 = preserveCheckout({ name: "plant-wrongbase", checkoutPath: co4, sourceRepo: source, archiveRoot, now: NOW + 4500, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r5.verified).toBe(true);
	const baseFile = join(r5.archiveDir, "base", "a.txt");
	writeFileSync(baseFile, `${readFileSync(baseFile, "utf8")}tampered\n`);
	expect(verifyPreservedArchive(r5.archiveDir).verified).toBe(false);
	expect(restorePreservedCheckout(r5.archiveDir, join(root, "prestore-wrongbase"), { sourceRepo: source }).verified).toBe(false);

	// Missing base entry with missingOk=false: a dropped payload entry plus missing base file is refused.
	const rMissing = preserveCheckout({ name: "plant-missingbase", checkoutPath: co3, sourceRepo: source, archiveRoot, now: NOW + 5000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS });
	expect(rMissing.verified).toBe(true);
	rmSync(join(rMissing.archiveDir, "base", "keep.txt"));
	const missingManifestPath = join(rMissing.archiveDir, "manifest.json");
	const missingManifest = JSON.parse(readFileSync(missingManifestPath, "utf8")) as { payload: { path: string }[] };
	missingManifest.payload = missingManifest.payload.filter((entry) => entry.path !== "base/keep.txt");
	writeFileSync(missingManifestPath, `${JSON.stringify(missingManifest, null, 2)}\n`);
	expect(verifyPreservedArchive(rMissing.archiveDir)).toMatchObject({ verified: false, reason: "base-entry-missing: keep.txt" });
	expect(restorePreservedCheckout(rMissing.archiveDir, join(root, "prestore-missingbase"), { sourceRepo: source }).verified).toBe(false);

	// Symlink restore does not chmod its target and handles a dangling symlink.
	const symlinkOutside = join(root, "symlink-outside.txt");
	writeFileSync(symlinkOutside, "outside\n");
	chmodSync(symlinkOutside, 0o600);
	mkdirSync(join(co4, "ignored"), { recursive: true });
	symlinkSync(symlinkOutside, join(co4, "ignored", "target-link"));
	symlinkSync("../missing-dangling", join(co4, "ignored", "dangling-link"));
	const rSymlink = preserveCheckout({ name: "plant-symlink", checkoutPath: co4, sourceRepo: source, archiveRoot, now: NOW + 5500, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(rSymlink.verified).toBe(true);
	const restoreSymlink = join(root, "prestore-symlink");
	const rrSymlink = restorePreservedCheckout(rSymlink.archiveDir, restoreSymlink, { sourceRepo: source });
	expect(rrSymlink.verified).toBe(true);
	expect(lstatSync(join(restoreSymlink, "ignored", "target-link")).isSymbolicLink()).toBe(true);
	expect(readlinkSync(join(restoreSymlink, "ignored", "target-link"))).toBe(symlinkOutside);
	expect(statSync(symlinkOutside).mode & 0o777).toBe(0o600);
	expect(lstatSync(join(restoreSymlink, "ignored", "dangling-link")).isSymbolicLink()).toBe(true);
	expect(readlinkSync(join(restoreSymlink, "ignored", "dangling-link"))).toBe("../missing-dangling");
	expect(existsSync(join(restoreSymlink, "ignored", "missing-dangling"))).toBe(false);

	// Ref clobber: a pre-existing preserved ref pointing elsewhere stays unchanged; the alternate bundle is verified.
	const co6 = cloneCheckout(root, source, "pco-conflict");
	writeFileSync(join(co6, "a.txt"), "clobber work\n");
	const clobberHead = committed(co6, "clobber work [pending]");
	git(source, "fetch", "-q", co6, "HEAD:refs/heads/donor-plant");
	git(source, "update-ref", "refs/omp-kit/preserved/plant-conflict", baseOid);
	const r6 = preserveCheckout({ name: "plant-conflict", checkoutPath: co6, sourceRepo: source, archiveRoot, now: NOW + 5000, baseCommit: baseOid, authoritativeTip: baseOid, freeBytes: () => DAY_MS });
	expect(r6.verified).toBe(true);
	expect(r6.manifest?.anchor).toMatchObject({ status: "conflict", existingOid: baseOid });
	expect(r6.manifest?.bundle?.verified).toBe(true);
	expect(git(source, "rev-parse", "refs/omp-kit/preserved/plant-conflict")).toBe(baseOid);
	const rr6 = restorePreservedCheckout(r6.archiveDir, join(root, "prestore-conflict"), { sourceRepo: source });
	expect(rr6.verified).toBe(true);
	expect(git(rr6.commitsDir!, "cat-file", "-e", `${clobberHead}^{commit}`)).toBe("");

	// Partial manifest: a dropped payload entry or missing payload file refuses custody.
	writeFileSync(join(co2, "a.txt"), "partial work\n");
	committed(co2, "partial work [pending]");
	writeFileSync(join(co2, "untracked-partial.txt"), "partial payload\n");
	const r7 = preserveCheckout({ name: "plant-partial", checkoutPath: co2, sourceRepo: source, archiveRoot, now: NOW + 6000, baseCommit: baseOid, freeBytes: () => DAY_MS });
	expect(r7.verified).toBe(true);
	const manifestPath7 = join(r7.archiveDir, "manifest.json");
	const originalManifest7 = readFileSync(manifestPath7, "utf8");
	const partial = JSON.parse(originalManifest7) as { payload: { path: string }[] };
	partial.payload = partial.payload.filter((entry) => entry.path !== "private/untracked-partial.txt");
	writeFileSync(manifestPath7, `${JSON.stringify(partial, null, 2)}\n`);
	expect(verifyPreservedArchive(r7.archiveDir)).toMatchObject({ verified: false, reason: "payload-count-mismatch" });
	writeFileSync(manifestPath7, originalManifest7);
	rmSync(join(r7.archiveDir, "private", "untracked-partial.txt"));
	expect(verifyPreservedArchive(r7.archiveDir)).toMatchObject({ verified: false, reason: "payload-count-mismatch" });
	expect(restorePreservedCheckout(r7.archiveDir, join(root, "prestore-partial"), { sourceRepo: source }).verified).toBe(false);

	// Whitespace-only supersession false positive: normalized text matches, byte-exact verdict refuses.
	const superLeft = join(root, "psuper-left"), superRight = join(root, "psuper-right");
	mkdirSync(superLeft); mkdirSync(superRight);
	const leftText = "line one\nline two\n";
	const rightText = "line   one\nline\ttwo\n";
	writeFileSync(join(superLeft, "w.txt"), leftText);
	writeFileSync(join(superRight, "w.txt"), rightText);
	expect(leftText.replace(/\s+/g, "")).toBe(rightText.replace(/\s+/g, ""));
	const whitespace = supersessionVerdict(superLeft, superRight);
	expect(whitespace.equivalent).toBe(false);
	expect(whitespace.reason).toBe("supersession-whitespace-divergent");
	expect(whitespace.differences).toEqual(["whitespace: w.txt"]);
	cleanupAllOwnedTmp();
}, fixtureDeadlineS(180) * 1000);

// ---------------------------------------------------------------------------------------------------
// OVNFS-REAPER1 (ompkit-4ssfue.3): bounded executor, cursor/receipt, packaged broker/reaper assets.
// The fixtures and controls live in checkout-reap-service.helpers.ts; these two boxes stay here.
// The reaper module is the injected `reap` (CHECKOUT_REAP_MODULE), so the planted box runs red at the
// parent, whose executor lacks the identity-fenced remover and the allocated-size probe.
import {
	REAPER_CONTROLS, budgetControl, cursorControl, fingerprintControl, isolationControl, leaseControl,
	ownerLiveControl, ownWorkControl, reaperInstaller, unmeasuredControl,
} from "./checkout-reap-service.helpers.ts";
import * as reapService from "../../src/checkout-reap-service.ts";

test("reaper-service control", () => {
	for (const [name, check] of REAPER_CONTROLS) expect([name, check()]).toEqual([name, true]);
	cleanupAllOwnedTmp();
}, fixtureDeadlineS(180) * 1000);

test("reaper-service plants", () => {
	for (const [name, check] of REAPER_CONTROLS) expect([name, check()]).toEqual([name, true]);

	// Each seam omits one fence or budget rule; the named control assertion must fail, then hold again restored.
	const plants: [string, keyof typeof reapService.__testing, () => boolean][] = [
		["lease fence", "skipLeaseFence", leaseControl],
		["stamp owner fence", "skipStampFence", ownerLiveControl],
		["fingerprint fence", "skipFingerprintFence", fingerprintControl],
		["budget guard", "ignoreBudget", budgetControl],
		["row error isolation", "abortRunOnRowError", isolationControl],
		["unmeasured bytes", "coerceUnmeasuredToZero", unmeasuredControl],
		["cursor resume", "skipCursor", cursorControl],
		["identity fence on remove", "skipFenceIdOnRemove", leaseControl],
		["own-work gate", "skipOwnWorkGate", ownWorkControl],
	];
	for (const [label, seam, check] of plants) {
		let held = false;
		try {
			reapService.__testing[seam] = true;
			held = check();
		} catch {
			held = false;
		} finally {
			reapService.__testing[seam] = false;
		}
		expect([label, held]).toEqual([label, false]);
		expect([label, check()]).toEqual([label, true]);
	}
	expect(reapService.__testing.skipAlarm).toBe(false);

	// Packaged installer refusals: each refuses with its named code and preserves custody.
	for (const mutation of ["missing-template", "missing-asset", "failed-bootstrap", "duplicate-service", "name-reuse", "changed-bytes"] as const)
		expect([mutation, reaperInstaller(mutation)]).toEqual([mutation, true]);
	cleanupAllOwnedTmp();
}, fixtureDeadlineS(180) * 1000);

// OVNFS-CENSUS1 (ompkit-4ssfue.5): scoped census, growth/loss guard, bytes, chief/doctor readback and schema.
const CENSUS_NOW = Date.parse("2026-12-23T12:00:00Z");
const OID_A = "a".repeat(40);
const OID_B = "b".repeat(40);
function censusStamp(name: string, expiresMs = CENSUS_NOW + DAY): CheckoutOwnerStampV1 {
	const at = new Date(expiresMs).toISOString();
	return { schema_version: 1, instance: "00000000-0000-4000-8000-000000000001", name, source: "/repo", base: null, seat: "seat-a", session: "session-census", pid: 4242, process_start: "seed", bead: "ompkit-census.1", purpose: "build", created_at: "2026-12-20T00:00:00.000Z", expires_at: at, expected_end: at };
}
function censusRow(name: string, extra: Partial<CensusListRow> = {}): CensusListRow {
	return { name, path: `/checkouts/${name}`, source: "/repo", dirty: false, created: "2026-12-22T00:00:00.000Z", touched: "2026-12-23T11:00:00.000Z", session: "session-census", ...extra };
}
function censusInput(over: Partial<CensusInput> = {}): CensusInput {
	return { now: CENSUS_NOW, source: "/repo", rows: [censusRow("a"), censusRow("b")], stamps: [censusStamp("a"), censusStamp("b")], serviceReceipts: [], terminalReceipts: [], unlandedFor: () => [], reachableOnMain: () => false, sizeFor: () => 1024, refsBytes: 100, bundlesBytes: 50, archivesBytes: 200, baseline: { at: new Date(CENSUS_NOW - 60_000).toISOString(), total: 2 }, ...over };
}
function censusCliEnv(home: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = home; env.XDG_STATE_HOME = join(home, ".local", "state");
	return env;
}

test("checkout-census control", async () => {
	const g0 = collectCensus(censusInput());
	expect(g0.baseline).toEqual({ status: "fresh", at: new Date(CENSUS_NOW - 60_000).toISOString(), total: 2, growth: 0 });
	expect([g0.verdict.status, g0.verdict.exit_code, g0.verdict.code]).toEqual(["OK", 0, "OK"]);
	const g1 = collectCensus(censusInput({ baseline: { at: new Date(CENSUS_NOW - 60_000).toISOString(), total: 1 } }));
	expect([g1.baseline.growth, g1.verdict.exit_code, g1.verdict.code]).toEqual([1, 1, "GROWTH"]);
	expect(collectCensus(censusInput({ baseline: null })).baseline).toEqual({ status: "missing", at: null, total: null, growth: null });
	const stale = collectCensus(censusInput({ baseline: { at: new Date(CENSUS_NOW - 2 * DAY).toISOString(), total: 1 } }));
	expect([stale.baseline.status, stale.baseline.growth, stale.verdict.exit_code]).toEqual(["stale", null, 0]);

	// T5 loss 0/2 vs 1/2 with duplicate expected OID, consuming service and terminal custody receipts.
	const lossInput = censusInput({
		unlandedFor: (row) => row.name === "a" ? [OID_A, OID_A] : [OID_B],
		serviceReceipts: [{ preserved_oids: [OID_A, OID_B] }],
		terminalReceipts: [{ schema_version: 1, kind: "settle", name: "removed", at: "2026-12-23T10:00:00.000Z", custody: { unlanded: [OID_A, OID_B] } }],
	});
	const l0 = collectCensus(lossInput);
	expect(l0.lost_commits).toMatchObject({ lost: 0, denominator: 2, expected_oids: [OID_A, OID_B] });
	expect(l0.receipts).toEqual({ service: 1, terminal: 1, invalid_terminal: 0 });
	expect([l0.verdict.exit_code, l0.verdict.code]).toEqual([0, "OK"]);
	const l1 = collectCensus({ ...lossInput, serviceReceipts: [{ preserved_oids: [OID_B] }] });
	expect(l1.lost_commits).toMatchObject({ lost: 1, denominator: 2, lost_oids: [OID_A] });
	expect([l1.verdict.exit_code, l1.verdict.code]).toEqual([1, "LOST_COMMITS"]);

	// T5 unknown owner/touched/size vs measured zero bytes.
	const unk = collectCensus(censusInput({
		rows: [censusRow("a", { touched: null }), censusRow("b", { touched: null })],
		stamps: [censusStamp("b")], sizeFor: () => null,
		refsBytes: null, bundlesBytes: null, archivesBytes: null,
	}));
	expect(unk.counts.unknown).toEqual({ owner: 1, touched: 2, size: 2 });
	expect(unk.bytes).toMatchObject({ rows: 0, unknown_rows: 5, total: null });
	expect(unk.rows[0]).toMatchObject({ size_bytes: null, size_known: false, touched_known: false, owner: "unknown" });
	const zero = collectCensus(censusInput({
		stamps: [], rows: [censusRow("a")], unlandedFor: () => [], sizeFor: () => 0,
		refsBytes: 0, bundlesBytes: 0, archivesBytes: 0, baseline: { at: new Date(CENSUS_NOW - 60_000).toISOString(), total: 1 },
	}));
	expect(zero.bytes).toMatchObject({ rows: 0, unknown_rows: 0, total: 0 });
	expect(zero.counts.unknown).toEqual({ owner: 1, touched: 0, size: 0 });

	// T5 one orphan threshold: non-live unlanded row fires; live owner with unlanded stays quiet.
	const orphan = collectCensus(censusInput({ stamps: [censusStamp("b")], unlandedFor: (row) => row.name === "a" ? [OID_A] : [] }));
	expect(orphan.thresholds).toEqual({ orphaned_unlanded: 1, lost_commits: 1, growth: 1 });
	expect(orphan.counts.orphaned_unlanded).toBe(1);
	expect([orphan.verdict.status, orphan.verdict.exit_code, orphan.verdict.code]).toEqual(["FINDINGS", 1, "ORPHANED_UNLANDED"]);
	const live = collectCensus(censusInput({ unlandedFor: (row) => row.name === "a" ? [OID_A] : [], serviceReceipts: [{ preserved_oids: [OID_A] }] }));
	expect([live.counts.orphaned_unlanded, live.verdict.exit_code]).toEqual([0, 0]);

	// Chief/doctor readback from the same snapshot.
	const root = base();
	const stateDir = join(root, "chief-state");
	const signalPath = writeCensusSignal(orphan, stateDir);
	expect(signalPath).toBe(join(stateDir, "signals", "checkout-census.json"));
	const tick = evaluateTick(stateDir);
	expect(tick.signals.census).toMatchObject({ status: "RED" });
	expect(tick.signals.census?.reason).toContain("ORPHANED_UNLANDED");
	const doctor = censusDoctorFinding(orphan, "/repo");
	expect(doctor.status).toBe("FAIL");
	expect(doctor.reason).toContain("orphaned_unlanded=1");
	expect(doctor.reason).toContain("lost_commits=1/1");
	expect(doctor.recommended_action).toContain("omp-kit checkouts census --source /repo");
	expect(censusDoctorFinding(g0, "/repo")).toMatchObject({ status: "OK", component: "checkouts" });
	// T11 published schema (valid and invalid fixtures) and CLI refusal next action.
	const schema = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "src", "checkout-census.schema.json"), "utf8")) as unknown;
	expect(validateJsonSchema(orphan, schema)).toEqual([]);
	expect(validateJsonSchema({ ...orphan, counts: { ...orphan.counts, orphaned_unlanded: -1 } }, schema).length).toBeGreaterThan(0);
	expect(validateCensusSnapshot(orphan)).toEqual([]);
	expect(validateCensusSnapshot({ ...orphan, rows: "not-rows" }).length).toBeGreaterThan(0);
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const refusal = await runFixture([process.execPath, join(import.meta.dir, "..", "..", "src", "cli.ts"),
		"checkouts", "census", "--source", "relative/dir", "--json"],
		{ cwd: join(import.meta.dir, "..", ".."), env: censusCliEnv(home), floor_s: fixtureDeadlineS(30) });
	expect(refusal.rc).toBe(2);
	const envelope = JSON.parse(new TextDecoder().decode(refusal.stdout)) as { data: { census: unknown }; errors: { code: string; remediation: string }[] };
	expect(envelope.data.census).toBeNull();
	expect(envelope.errors[0]).toMatchObject({ code: "CENSUS_SOURCE_INVALID" });
	expect(envelope.errors[0]?.remediation).toContain("--source ABS_DIR");
	expect(envelope.errors[0]?.remediation).toContain("no checkout was changed");
}, fixtureDeadlineS(90) * 1000);

test("checkout-census plants", () => {
	const plantedInput = censusInput({
		rows: [censusRow("a")], stamps: [], unlandedFor: () => [OID_A],
		serviceReceipts: [{ preserved_oids: [OID_A] }], sizeFor: () => null,
		refsBytes: 0, bundlesBytes: 0, archivesBytes: 0,
		baseline: { at: new Date(CENSUS_NOW - 60_000).toISOString(), total: 1 },
	});
	const control = (): boolean => {
		const snapshot = collectCensus(plantedInput);
		return snapshot.counts.orphaned_unlanded === 1 && snapshot.verdict.exit_code === 1
			&& snapshot.verdict.code === "ORPHANED_UNLANDED" && snapshot.bytes.total === null
			&& snapshot.counts.unknown.size === 1 && snapshot.lost_commits.denominator === 1;
	};
	expect(control()).toBe(true);
	try {
		censusTesting.clampOrphans = true;
		const clamped = collectCensus(plantedInput);
		expect(clamped.counts.orphaned_unlanded).toBe(0);
		expect([clamped.verdict.exit_code, clamped.verdict.code]).toEqual([0, "OK"]);
		expect(control()).toBe(false);
	} finally { censusTesting.clampOrphans = false; }
	try {
		// Plant 2: coerce unknown bytes to zero; row size, unknown count and total assertion fail.
		censusTesting.coerceUnknownBytes = true;
		const coerced = collectCensus(plantedInput);
		expect(coerced.rows[0]?.size_bytes).toBe(0);
		expect(coerced.counts.unknown.size).toBe(0);
		expect(coerced.bytes).toMatchObject({ unknown_rows: 0, total: 0 });
		expect(control()).toBe(false);
	} finally { censusTesting.coerceUnknownBytes = false; }
	try {
		// Plant 3: omit the expected OID; denominator drops from 1 to 0 and the loss assertion fails.
		censusTesting.omitExpectedOid = true;
		const omitted = collectCensus(plantedInput);
		expect(omitted.lost_commits.denominator).toBe(0);
		expect(omitted.lost_commits.expected_oids).toEqual([]);
		expect(control()).toBe(false);
	} finally { censusTesting.omitExpectedOid = false; }
	expect(control()).toBe(true);
}, fixtureDeadlineS(60) * 1000);
