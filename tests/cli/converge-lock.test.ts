import { expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convergeRepository } from "../../src/converge.ts";
import { createCustodyRef, judgeStaleRefLock, unlinkCustodyRef } from "../../src/converge-lockfacts.ts";
import { incarnationSync } from "../../src/kitlib/proc.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { exactParentRun, exactParentSetup } from "./land-exact-parent.helpers.ts";
import { cliPath, fixture, git, remoteHead, scratch } from "./private-index-land.helpers.ts";

const ref = "refs/omp-kit/converge-lock";
const fixedNonce = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const decoder = new TextDecoder();

function writeAuthority(repo: string, content: string): string {
	const input = join(repo, ".git", "converge-test-authority");
	writeFileSync(input, content);
	const token = git(repo, ["hash-object", "-w", "--no-filters", "--", input]).trim();
	git(repo, ["update-ref", ref, token]);
	return token;
}

function exitedPid(repo: string): number {
	const child = runFixture(["sh", "-c", "printf '%s' \"$$\""], { cwd: repo });
	const pid = Number(decoder.decode(child.stdout));
	if (child.rc !== 0 || !Number.isSafeInteger(pid) || pid <= 1) throw new Error("Could not create an exited fixture PID");
	return pid;
}

function scopedAuthority(repo: string, pid: number, start: string, device: bigint): string {
	const dir = git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
	const boot = process.platform === "darwin"
		? decoder.decode(runFixture(["/usr/sbin/sysctl", "-n", "kern.bootsessionuuid"], { cwd: repo }).stdout)
		: readFileSync("/proc/sys/kernel/random/boot_id", "utf8");
	return writeAuthority(repo, `${pid}\nscope-v1:${JSON.stringify({
		dir, boot: boot.trim().toLowerCase(), dev: String(device), ino: String(statSync(dir, { bigint: true }).ino), start, nonce: fixedNonce,
	})}\n`);
}

test("CONVERGELOCK2: exact-parent land gives a recovery command for a dead cross-device lock and still excludes a live owner", async () => {
	const setup = exactParentSetup();
	const device = statSync(join(setup.work, ".git"), { bigint: true }).dev + 1n;
	const dead = scopedAuthority(setup.work, exitedPid(setup.work), "exited fixture process", device);
	// The existing exact-parent harness copies the real Git ref store through its ovnfs adapter.
	// The foreign device is planted in the token so this test does not need a second filesystem.
	const land = exactParentRun(setup, setup.reviewed);
	expect(land.body).toMatchObject({ data: { convergence: {
		reason: "CONVERGE_LOCK_UNVERIFIED",
		conflicts: [expect.objectContaining({ detail: expect.stringContaining("converge --repo PATH --apply --yes --no-fetch") })],
	} } });
	expect(remoteHead(setup.work)).toBe(setup.base);
	expect(git(setup.work, ["rev-parse", ref]).trim()).toBe(dead);

	const live = incarnationSync(process.pid);
	if (!live) throw new Error("Could not read the fixture process incarnation");
	const liveToken = scopedAuthority(setup.work, live.pid, live.start, device);
	const refused = await convergeRepository({ repo: setup.work, apply: true, fetch: false });
	expect(refused).toMatchObject({ reason: "CONVERGE_BUSY", applied: false });
	expect(git(setup.work, ["rev-parse", ref]).trim()).toBe(liveToken);
}, fixtureDeadlineS(35) * 1000);

test("CONVERGELOCK2-release: preserve stale authority on Git contention, then publish and release", async () => {
	const { work } = fixture();
	const pid = exitedPid(work), previous = writeAuthority(work, `${pid}\nabandoned-token\n`);
	const packedLock = join(work, ".git", "packed-refs.lock");
	git(work, ["commit", "-qm", "publish after lock recovery", "--allow-empty"]);
	const head = git(work, ["rev-parse", "HEAD"]).trim(), base = remoteHead(work);
	writeFileSync(packedLock, "", { flag: "wx" });
	try {
		const blocked = await convergeRepository({ repo: work, apply: true, push: true });
		// CONVERGELOCK1_B2 (.98): the empty holderless lock predates custody, so it is named stale and left untouched.
		expect(blocked).toMatchObject({ state: "REFUSED", reason: "CONVERGE_STALE_REF_LOCK", applied: false, pushed: false });
		expect(blocked.conflicts[0]?.detail).toContain(packedLock);
		expect(git(work, ["rev-parse", ref]).trim()).toBe(previous);
		expect(remoteHead(work)).toBe(base);
	} finally {
		unlinkSync(packedLock);
	}
	const recovered = await convergeRepository({ repo: work, apply: true, push: true });
	expect(recovered).toMatchObject({ reason: null, pushed: true });
	expect(remoteHead(work)).toBe(head);
	expect(git(work, ["for-each-ref", "--format=%(refname)", ref]).trim()).toBe("");
	expect(existsSync(join(work, ".git", "git_converge.lock"))).toBe(false);
}, fixtureDeadlineS(20) * 1000);

test("CONVERGELOCK2-release: a competing token survives release and the result names CONVERGE_LOCK_LOST", async () => {
	const { work } = fixture();
	const base = remoteHead(work);
	const pid = exitedPid(work);
	writeAuthority(work, `${pid}\nabandoned-token\n`);
	git(work, ["commit", "-qm", "publish only after admission", "--allow-empty"]);
	let competitor = "";
	const result = await convergeRepository({ repo: work, push: true, beforePush: () => {
		competitor = writeAuthority(work, `${process.pid}\nreplacement-unique-token\n`);
		return { allow: false, reason: "fixture stopped before publication" };
	} });
	expect(result).toMatchObject({ state: "REFUSED", reason: "CONVERGE_LOCK_LOST", applied: true, pushed: false });
	expect(git(work, ["rev-parse", ref]).trim()).toBe(competitor);
	expect(remoteHead(work)).toBe(base);
}, fixtureDeadlineS(15) * 1000);

test("CONVERGELOCK2-consent: push implies apply but requires --yes in CI", () => {
	const { work } = fixture();
	const base = remoteHead(work);
	git(work, ["commit", "-qm", "confirm before publishing", "--allow-empty"]);
	const head = git(work, ["rev-parse", "HEAD"]).trim();
	const args = [process.execPath, "--no-env-file", cliPath, "converge", "--repo", work, "--push", "--json"];
	const options = { cwd: work, env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, CI: "1",
		GIT_CEILING_DIRECTORIES: scratch, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } };
	const refused = runFixture(args, options);
	const refusedOutput = decoder.decode(refused.stdout);
	expect(refused.rc, refusedOutput || decoder.decode(refused.stderr)).toBe(2);
	expect(JSON.parse(refusedOutput)).toMatchObject({ errors: [expect.objectContaining({ code: "CONSENT_REQUIRED" })] });
	expect(remoteHead(work)).toBe(base);

	const accepted = runFixture([...args, "--yes"], options);
	const acceptedOutput = decoder.decode(accepted.stdout);
	expect(accepted.rc, acceptedOutput || decoder.decode(accepted.stderr)).toBe(0);
	expect(JSON.parse(acceptedOutput)).toMatchObject({ data: { applied: true, pushed: true } });
	expect(remoteHead(work)).toBe(head);
}, fixtureDeadlineS(20) * 1000);
test("CONVERGELOCK2-custody: the verdict follows the filesystem clock, not Date.now", () => {
	// Runners carry APFS/ext4 nanosecond timestamps, so a 50 ms filesystem margin is unambiguous.
	// The stale and holder rows need a clear/holding `lsof` answer within its 5 s bound; the
	// newer-than-custody rows return before `lsof` runs, so they hold on any machine.
	const dir = join(scratch, `custody-skew.${process.pid}`);
	mkdirSync(dir, { recursive: true });
	const lock = join(dir, "packed-refs.lock");
	writeFileSync(lock, "");
	const custody = createCustodyRef(dir);
	expect(custody).not.toBeNull();
	if (custody === null) throw new Error("custody reference was not created");
	// Explicit custody pins the reference, so the offsets stay exact no matter how long the test runs.
	const older = new Date(Number(custody.mtimeNs - 50_000_000n) / 1e6);
	const newer = new Date(Number(custody.mtimeNs + 50_000_000n) / 1e6);
	const realNow = Date.now;
	try {
		// The lock predates custody by 50 ms of filesystem time: stale under either CPU skew.
		utimesSync(lock, older, older);
		try {
			for (const skewMs of [-50, 50]) {
				Date.now = () => realNow() + skewMs;
				expect(judgeStaleRefLock(lock, custody.mtimeNs)).toBe("stale");
			}
		} finally { Date.now = realNow; }
		// The lock is dated 50 ms after custody (filesystem ahead of the CPU clock): held under either skew.
		utimesSync(lock, newer, newer);
		try {
			for (const skewMs of [-50, 50]) {
				Date.now = () => realNow() + skewMs;
				expect(judgeStaleRefLock(lock, custody.mtimeNs)).toBe("held");
			}
		} finally { Date.now = realNow; }
		// A process holding the lock open is live contention even when the lock predates custody.
		utimesSync(lock, older, older);
		const held = openSync(lock, "r");
		try {
			expect(judgeStaleRefLock(lock, custody.mtimeNs)).toBe("held");
		} finally { closeSync(held); }
		// The omitted-custody form takes custody at call time: a fresh lock is stale, a future lock is held.
		const fresh = join(dir, "fresh.lock");
		writeFileSync(fresh, "");
		const aged = new Date(Date.now() - 10_000);
		utimesSync(fresh, aged, aged);
		expect(judgeStaleRefLock(fresh)).toBe("stale");
		const future = join(dir, "future.lock");
		writeFileSync(future, "");
		utimesSync(future, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
		expect(judgeStaleRefLock(future)).toBe("held");
	} finally {
		Date.now = realNow;
		unlinkCustodyRef(custody);
	}
}, fixtureDeadlineS(20) * 1000);
