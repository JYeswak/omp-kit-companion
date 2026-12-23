import { afterEach, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";
import { appendReapReceipt } from "../../src/index-lock.ts";
import { writeOmpTestRecord } from "../../src/omp-recert.ts";
import { recordTestReceipt } from "../../src/omp-watch.ts";
import { writeRchSocketBaseline } from "../../src/diagnostics.ts";
import {
	cleanupOffNotice,
	defaultStateRootPath,
	ensureStateRootDir,
	inspectStateRoot,
	usersLockStateRefusal,
} from "../../src/state-root.ts";

/**
 * STATEUMASK1 (ompkit-h3pto.15): a fresh HOME under umask 022 must never birth a 0755 state root.
 * Every creator funnels through ensureStateRootDir (mode 0700 survives any umask); the lock then
 * succeeds. An existing owned 0755 leaf is tightened once with a receipt; foreign owners and
 * symlinks stay refusals. A refused cleanup names since + reason + fix.
 */
const owned: { cleanup: () => void }[] = [];
afterEach(() => {
	for (const item of owned.splice(0)) item.cleanup();
});

const savedUmask = process.umask();
const savedXdg = process.env.XDG_STATE_HOME;
afterEach(() => {
	process.umask(savedUmask);
	if (savedXdg === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = savedXdg;
});

function freshRoot(label: string): { xdg: string; root: string } {
	const base = ownedTmp(`stateumask1-${label}`, { autoCleanup: false });
	owned.push(base);
	const xdg = join(base.path, "xdg");
	const root = join(xdg, "omp-kit");
	process.env.XDG_STATE_HOME = xdg;
	return { xdg, root };
}

const modeOf = (path: string): string => `0${(statSync(path).mode & 0o777).toString(8)}`;

function withUmask022(): void {
	process.umask(0o022);
}

test("umask-022-fresh-home: the shared creator births the root 0700", () => {
	const { root } = freshRoot("create");
	withUmask022();
	const receipt = ensureStateRootDir(root);
	expect(receipt.created).toBe(true);
	expect(receipt.repaired).toBe(false);
	expect(modeOf(root)).toBe("0700");
});

test("umask-022-fresh-home: ledger receipt creator births the root 0700, then the lock takes", () => {
	const { root } = freshRoot("ledger");
	withUmask022();
	const ok = appendReapReceipt(join(root, "index-lock-ledger.jsonl"), {
		repo: "/repo", lock: "index.lock", movedTo: "index.lock.reaped", dev: 1, ino: 2,
		sizeBytes: 0, mtimeMs: 1, ageMs: 2, staleAfterMs: 3, atMs: "t", checks: "c", guardClean: true,
	});
	expect(ok).toBe(true);
	expect(modeOf(root)).toBe("0700");
	const lock = tryPrivateLock({ namespace: "stateumask1", name: "ledger-then-lock" });
	expect(lock).not.toBeNull();
	lock?.release();
});

test("umask-022-fresh-home: recert, watch receipt and socket baseline creators birth the root 0700", () => {
	const { root } = freshRoot("recert");
	withUmask022();
	writeOmpTestRecord(root, { omp_version: "v1", scope: "quick", verdict: "pass", recorded_at: "t" });
	expect(modeOf(root)).toBe("0700");

	const { root: root2 } = freshRoot("watch");
	withUmask022();
	expect(recordTestReceipt(root2, { schema_version: 1, location: "loc", package_root: "pkg" } as never)).toBe(true);
	expect(modeOf(root2)).toBe("0700");

	const { root: root3 } = freshRoot("baseline");
	withUmask022();
	expect(writeRchSocketBaseline(root3, { path: "s", ino: 1, at: new Date(0).toISOString() })).toBe(true);
	expect(modeOf(root3)).toBe("0700");

	const lock = tryPrivateLock({ namespace: "stateumask1", name: "creators-then-lock" });
	expect(lock).not.toBeNull();
	lock?.release();
});

test("existing-0755-leaf: tightened to 0700 once, and the receipt says so", () => {
	const { root } = freshRoot("repair");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	expect(modeOf(root)).toBe("0755");
	const receipt = ensureStateRootDir(root);
	expect(receipt).toMatchObject({ created: false, repaired: true, previous_mode: "0755", mode: "0700" });
	expect(modeOf(root)).toBe("0700");
	expect(inspectStateRoot(root)).toBeNull();
	const log = JSON.parse(readFileSync(join(root, ".mode-repairs.jsonl"), "utf8").trim().split("\n").pop()!);
	expect(log).toMatchObject({ previous_mode: "0755", mode: "0700" });
	expect(typeof log.at).toBe("string");
	const again = ensureStateRootDir(root);
	expect(again.repaired).toBe(false);
	expect(readFileSync(join(root, ".mode-repairs.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
});

test("caller-supplied-ledger: existing custom 0755 ledger parent is never chmodded", () => {
	const { xdg } = freshRoot("custom-ledger");
	// The managed kit root is join(xdg, "omp-kit"); a caller-supplied ledger lives beside it.
	const custom = join(xdg, "custom-ledgers");
	mkdirSync(custom, { recursive: true });
	chmodSync(custom, 0o755);
	withUmask022();
	const ok = appendReapReceipt(join(custom, "ledger.jsonl"), {
		repo: "/repo", lock: "index.lock", movedTo: "index.lock.reaped", dev: 1, ino: 2,
		sizeBytes: 0, mtimeMs: 1, ageMs: 2, staleAfterMs: 3, atMs: "t", checks: "c", guardClean: true,
	});
	expect(ok).toBe(true);
	expect(modeOf(custom)).toBe("0755");
	expect(readFileSync(join(custom, "ledger.jsonl"), "utf8")).toContain("GITLOCK_REAPED");
});

test("managed-kit-root-ledger: existing owned 0755 kit root is still tightened once", () => {
	const { root } = freshRoot("managed-ledger");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	withUmask022();
	const ok = appendReapReceipt(join(root, "index-lock-ledger.jsonl"), {
		repo: "/repo", lock: "index.lock", movedTo: "index.lock.reaped", dev: 1, ino: 2,
		sizeBytes: 0, mtimeMs: 1, ageMs: 2, staleAfterMs: 3, atMs: "t", checks: "c", guardClean: true,
	});
	expect(ok).toBe(true);
	expect(modeOf(root)).toBe("0700");
});

test("creation-only-receipt: repair:false reports the actual surviving mode", () => {
	const { root } = freshRoot("creation-only");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	const receipt = ensureStateRootDir(root, { repair: false });
	expect(receipt).toMatchObject({ created: false, repaired: false, previous_mode: null, mode: "0755" });
	expect(modeOf(root)).toBe("0755");
});

test("foreign-owner-and-symlink: refusal, never chmod", () => {
	const { root } = freshRoot("refuse");
	mkdirSync(root, { recursive: true });
	expect(() => ensureStateRootDir(root, { uid: 123456789 })).toThrow("STATE_ROOT_FOREIGN_OWNER");
	expect(modeOf(root)).not.toBe("0700");

	const { root: root2 } = freshRoot("symlink");
	const target = join(root2, "real");
	mkdirSync(target, { recursive: true });
	chmodSync(target, 0o755);
	symlinkSync(target, join(root2, "link"));
	expect(() => ensureStateRootDir(join(root2, "link"))).toThrow("STATE_ROOT_SYMLINK");
	expect(modeOf(target)).toBe("0755");
});

test("refused-cleanup-is-visible: notice names since, reason and the fix command", () => {
	const { root } = freshRoot("notice");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	expect(defaultStateRootPath()).toBe(root);
	const issue = inspectStateRoot(root)!;
	expect(issue.problem).toBe("MODE");
	const notice = cleanupOffNotice(root, issue);
	expect(notice).toContain("cleanup is off");
	expect(notice).toContain("since");
	expect(notice).toContain("PERMISSIVE_MODE");
	expect(notice).toContain(`chmod 700 ${root}`);

	const mapped = usersLockStateRefusal("users-lock-refused:PERMISSIVE_MODE")!;
	expect(mapped.path).toBe(root);
	expect(mapped.notice).toContain("cleanup is off");
	expect(usersLockStateRefusal("users-lock-busy")).toBeNull();
	expect(usersLockStateRefusal("users-lock-refused:DEADLINE")).toBeNull();
});
