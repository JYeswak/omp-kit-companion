import { afterEach, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";
import { appendReapReceipt } from "../../src/index-lock.ts";
import { writeOmpTestRecord } from "../../src/omp-recert.ts";
import { recordTestReceipt } from "../../src/omp-watch.ts";
import { writeRchSocketBaseline } from "../../src/diagnostics.ts";
import { checkoutStampFromTool, writeCheckoutStamp } from "../../src/fleet-guard/checkout-lifecycle.ts";
import {
	cleanupOffNotice,
	defaultStateRootPath,
	ensureStateRootDir,
	inspectStateRoot,
	usersLockStateRefusal,
} from "../../src/state-root.ts";

/**
 * STATEUMASK1 (ompkit-h3pto.15): a fresh HOME under umask 022 must never birth a 0755 state root.
 * Every creator funnels through ensureStateRootDir (missing levels are created 0700); the lock then
 * succeeds. An existing owned directory that is not 0700 is refused with its exact repair command,
 * never chmodded; foreign owners and symlinks stay refusals. A refused cleanup names since + reason + fix.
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
	expect(receipt).toEqual({ path: root, created: true, mode: "0700" });
	expect(modeOf(root)).toBe("0700");
	expect(modeOf(join(root, ".."))).toBe("0700");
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

test("existing-0755-leaf: refused with the exact repair command and never chmodded", () => {
	const { root } = freshRoot("refuse-mode");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	expect(modeOf(root)).toBe("0755");
	let error: unknown = null;
	try { ensureStateRootDir(root); } catch (caught) { error = caught; }
	expect(String(error)).toContain("STATE_ROOT_PERMISSIVE");
	expect(String(error)).toContain(`mode=0755; fix: chmod 700 ${root}`);
	expect(modeOf(root)).toBe("0755");
	expect(inspectStateRoot(root)?.problem).toBe("MODE");
	let lockCode: string | undefined;
	try { tryPrivateLock({ namespace: "stateumask1", name: "refused-root" }); }
	catch (caught) {
		if (caught !== null && typeof caught === "object" && "code" in caught && typeof caught.code === "string") lockCode = caught.code;
	}
	expect(lockCode).toBe("PERMISSIVE_MODE");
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

test("managed-kit-root-ledger: an existing owned 0755 kit root keeps its mode and still gets its receipt", () => {
	const { root } = freshRoot("managed-ledger");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	withUmask022();
	const ok = appendReapReceipt(join(root, "index-lock-ledger.jsonl"), {
		repo: "/repo", lock: "index.lock", movedTo: "index.lock.reaped", dev: 1, ino: 2,
		sizeBytes: 0, mtimeMs: 1, ageMs: 2, staleAfterMs: 3, atMs: "t", checks: "c", guardClean: true,
	});
	expect(ok).toBe(true);
	expect(modeOf(root)).toBe("0755");
	expect(readFileSync(join(root, "index-lock-ledger.jsonl"), "utf8")).toContain("GITLOCK_REAPED");
});

test("creation-only-receipt: custom existing 0755 dir is reported untouched, managed root still refuses", () => {
	const { xdg, root } = freshRoot("creation-only");
	const custom = join(xdg, "custom-cache");
	mkdirSync(custom, { recursive: true });
	chmodSync(custom, 0o755);
	const receipt = ensureStateRootDir(custom, { creationOnly: true });
	expect(receipt).toEqual({ path: custom, created: false, mode: "0755" });
	expect(modeOf(custom)).toBe("0755");

	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o755);
	expect(() => ensureStateRootDir(root, { creationOnly: true })).toThrow("STATE_ROOT_PERMISSIVE");
	expect(modeOf(root)).toBe("0755");
});

test("checkout-stamp: fresh root and checkouts dir are 0700; an existing 0755 install keeps working, unchanged", () => {
	const { root } = freshRoot("checkout-stamp");
	withUmask022();
	const stamp = checkoutStampFromTool({ name: "macb", path: "/x", source: "/y", seat: "OrangeRiver", session: "session-1", pid: 1, now: Date.parse("2026-12-23T00:00:00Z") });
	const path = writeCheckoutStamp(stamp);
	expect(path).toBe(join(root, "checkouts", "macb.json"));
	expect(modeOf(root)).toBe("0700");
	expect(modeOf(join(root, "checkouts"))).toBe("0700");
	expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ name: "macb", schema: 1, path: "/x" });

	const { root: older } = freshRoot("checkout-stamp-older");
	mkdirSync(join(older, "checkouts"), { recursive: true });
	for (const dir of [older, join(older, "checkouts")]) chmodSync(dir, 0o755);
	expect(JSON.parse(readFileSync(writeCheckoutStamp(stamp), "utf8"))).toMatchObject({ name: "macb" });
	expect(writeOmpTestRecord(older, { omp_version: "1.0.0", scope: "fast", verdict: "PASS", recorded_at: "2026-12-23T00:00:00.000Z" }).omp_version).toBe("1.0.0");
	expect([modeOf(older), modeOf(join(older, "checkouts"))]).toEqual(["0755", "0755"]);
	// Still named, never silent: the same root stays a doctor finding and a refusal for strict writers.
	expect(inspectStateRoot(older)?.problem).toBe("MODE");
	expect(() => ensureStateRootDir(older)).toThrow("STATE_ROOT_PERMISSIVE");
});

test("foreign-owner-and-symlink: refusal, never chmod", () => {
	const { root } = freshRoot("refuse");
	mkdirSync(root, { recursive: true });
	chmodSync(root, 0o700);
	expect(() => ensureStateRootDir(root, { uid: 123456789 })).toThrow("STATE_ROOT_FOREIGN_OWNER");
	expect(modeOf(root)).toBe("0700");

	const { root: root2 } = freshRoot("symlink");
	mkdirSync(root2, { recursive: true, mode: 0o700 });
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
