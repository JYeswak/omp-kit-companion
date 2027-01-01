import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { checkoutPrivateOids } from "../../src/checkout-settle-broker.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import {
	cancelSeatCheckout, createPipelineCheckoutClient, listOwnWorkCheckouts, settleAfterLand, settleCheckout, settleStampedName,
	stampFilePath, wipAncestryCheck, writeOwnerStampFile,
	type CheckoutOwnerStamp, type OwnerVerdict, type SettleDeps, type SettleOutcome,
} from "../../src/checkout-settle.ts";
import { settlePipelineCheckout, settlePipelineReplayCheckouts, stampPipelineCheckout } from "../../src/checkout-settle-wire.ts";

const scratch = ownedTmp("checkout-settle-test", process.env.GRADE_WAVE_SCRATCH === undefined
	? {} : { root: process.env.GRADE_WAVE_SCRATCH });
let ownerRoot = "";
beforeAll(() => {
	ownerRoot = join(scratch.path, "owner");
	mkdirSync(join(ownerRoot, "stamps"), { recursive: true });
	mkdirSync(join(ownerRoot, "receipts"), { recursive: true });
});
afterAll(() => {
	scratch.cleanup();
});

const NAME = "w1-build";
const INSTANCE = "inst-7f3c2a";
const MAIN = "a".repeat(40);
const WIP = "b".repeat(40);

type WorldOpts = {
	untracked?: string[];
	ignored?: string[];
	staged?: string[];
	diffPaths?: string[];
	head?: string;
	owner?: OwnerVerdict;
	filesNull?: boolean;
	diffAvailable?: boolean;
	commitsNull?: boolean;
	preserve?: "ok" | "fail" | "none";
	touchChanged?: boolean;
	alwaysExists?: boolean;
	readStamp?: () => CheckoutOwnerStamp | null;
};

type World = {
	deps: SettleDeps;
	rows: Array<{ name: string; id?: string | null; touched: string | null; path?: string; source?: string; created?: string | null }>;
	stamp: CheckoutOwnerStamp;
	removed: () => boolean;
	archived: () => boolean;
	archiveCalls: () => number;
	removedCalls: () => Array<{ name: string; touched: string | null; instance: string }>;
	receipts: () => number;
};

function makeWorld(opts: WorldOpts = {}): World {
	const rows = [{ name: NAME, id: INSTANCE, touched: "2026-12-23T00:00:00Z", path: join(scratch.path, NAME), source: scratch.path, created: "2026-12-23T00:00:00.000Z" }];
	const stamp: CheckoutOwnerStamp = { schema_version: 1, instance: INSTANCE, ovnfs_instance: INSTANCE, name: NAME, seat: "SeatA", session: "sess-1", pid: 2147483646, process_start: "start-1", expires_at: "2026-12-23T08:00:00Z" };
	let removed = false;
	let archived = false;
	let archiveCalls = 0;
	let receiptCount = 0;
	let removals: Array<{ name: string; touched: string | null; instance: string }> = [];
	const deps: SettleDeps = {
		ownerRoot,
		now: () => Date.parse("2026-12-23T04:00:00Z"),
		readStamp: opts.readStamp ?? (() => stamp),
		writeStamp: (next) => { Object.assign(stamp, next); return true; },
		list: () => ({ rows: rows.filter((row) => !removed) }),
		diff: () => ({ available: opts.diffAvailable !== false, changes: (opts.diffPaths ?? []).map((path) => ({ path, status: "M" })) }),
		fileState: () => opts.filesNull === true ? null : {
			untracked: opts.untracked ?? [], ignored: opts.ignored ?? [], staged: opts.staged ?? [], private_oids: [],
		},
		privateCommits: () => opts.commitsNull === true ? null : { head: opts.head ?? MAIN, base: MAIN, branch: "main", wip: WIP },
		freshMain: () => MAIN,
		isAncestor: (oid, tip) => oid === tip || (oid === WIP && tip === MAIN),
		...(opts.preserve === "none" ? {} : { preserve: () => { archiveCalls += 1; archived = true; return { ok: opts.preserve !== "fail", archive_dir: "/fixtures/archive", reason: opts.preserve === "fail" ? "verify-failed" : "" }; } }),
		remove: (name, fence) => {
			removals.push({ name, touched: fence.touched, instance: fence.instance });
			if (opts.touchChanged === true) return false;
			if (fence.touched !== rows[0]?.touched) return false;
			removed = true;
			return true;
		},
		exists: () => opts.alwaysExists === true || !removed,
		ownerVerdict: () => opts.owner ?? "dead",
		respawnIntent: () => false,
		appendReceipt: (receipt) => { receiptCount += 1; writeFileSync(join(ownerRoot, "receipts", `test-${Date.now()}-${receiptCount}.json`), JSON.stringify(receipt)); },
	};
	return { deps, rows, stamp, removed: () => removed, archived: () => archived, archiveCalls: () => archiveCalls, removedCalls: () => removals, receipts: () => receiptCount };
}

function expectRefusal(outcome: SettleOutcome, code: string): void {
	expect(outcome.ok).toBe(false);
	if (outcome.ok) throw new Error(`expected refusal ${code}, got ${outcome.code}`);
	expect(outcome.code).toBe(code);
	expect(outcome.removed).toBe(false);
}

test("exit-cleanup control", async () => {
	// T2 pipeline client create/read/seal/reopen/cancel and timeout; both predicates required.
	const ops = {
		create: async (input: { name: string }) => ({ instance: INSTANCE, name: input.name }),
		read: async () => ({ content: "sealed-bytes" }),
		seal: async () => ({ snapshot: "snap-1" }),
		reopen: async (pair: { name: string; instance: string }) => ({ name: pair.name, instance: pair.instance }),
		cancel: async () => ({ removed: true }),
	};
	const client = createPipelineCheckoutClient({ ops, timeoutMs: fixtureDeadlineS(5) * 1_000 });
	expect(await client.create({ name: NAME, purpose: "build" })).toEqual({ ok: true, value: { instance: INSTANCE, name: NAME } });
	expect(await client.read({ name: NAME, instance: INSTANCE })).toEqual({ ok: true, value: { content: "sealed-bytes" } });
	expect(await client.seal({ name: NAME, instance: INSTANCE })).toEqual({ ok: true, value: { snapshot: "snap-1" } });
	expect(await client.reopen({ name: NAME, instance: INSTANCE })).toEqual({ ok: true, value: { name: NAME, instance: INSTANCE } });
	expect(await client.cancel({ name: NAME, instance: INSTANCE })).toEqual({ ok: true, value: { removed: true } });
	const missingId = await client.read({ name: NAME, instance: "" });
	expect(missingId.ok).toBe(false); if (!missingId.ok) expect(missingId.code).toBe("CHECKOUT_INSTANCE_REQUIRED");
	const slowClient = createPipelineCheckoutClient({ ops: { ...ops, read: () => Promise.withResolvers<{ content: string }>().promise }, timeoutMs: 0 }); // product-deadline: zero timeout exercises the client timeout path against a never-resolving read, so no wall-clock bound is required
	const timed = await slowClient.read({ name: NAME, instance: INSTANCE });
	expect(timed.ok).toBe(false); if (!timed.ok) expect(timed.code).toBe("CLIENT_TIMEOUT");

	// Clean-only removal succeeds without any preservation route; exact pair removes.
	const cleanWorld = makeWorld({ preserve: "none" });
	const clean = settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: cleanWorld.deps });
	expect(clean.ok).toBe(true); if (clean.ok) { expect(clean.removed).toBe(true); expect(clean.archived).toBe(false); }
	expect(cleanWorld.archiveCalls()).toBe(0);
	expect(cleanWorld.removed()).toBe(true);

	// Fenced seat-job cancellation: name+instance required, ID-only refused, exact pair removes.
	const cancelWorld = makeWorld({ preserve: "none" });
	expectRefusal(cancelSeatCheckout({ name: NAME, instance: null, deps: cancelWorld.deps }), "CHECKOUT_INSTANCE_REQUIRED");
	expectRefusal(cancelSeatCheckout({ name: NAME, instance: "wrong-instance", deps: cancelWorld.deps }), "OWNER_STAMP_MISMATCH");
	const cancelled = cancelSeatCheckout({ name: NAME, instance: INSTANCE, deps: cancelWorld.deps });
	expect(cancelled.ok).toBe(true); if (cancelled.ok) expect(cancelled.code).toBe("SETTLED");

	// Same-turn land on fresh main: exact ancestry settles clean instance and deletes the WIP branch.
	const landWorld = makeWorld({ preserve: "none" });
	const landed = settleAfterLand({
		name: NAME, instance: INSTANCE, result: { overall: "PUSHED", commit: MAIN }, freshMain: MAIN, wipOid: WIP,
		isAncestor: (oid, tip) => oid === WIP && tip === MAIN, deleteBranch: () => true, deps: landWorld.deps,
	});
	expect(landed.ancestry).toEqual({ delete: true, reason: "ANCESTOR" });
	expect(landed.branchDeleted).toBe(true);
	expect(landed.settled?.ok).toBe(true);

	// WIP ancestry and CAS: divergent branch remains; a changed touched fence refuses removal.
	expect(wipAncestryCheck({ wipOid: WIP, freshMainOid: MAIN, isAncestor: () => false })).toEqual({ delete: false, reason: "DIVERGENT_WIP" });
	const casWorld = makeWorld({ preserve: "none", touchChanged: true });
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: casWorld.deps }), "REMOVE_REFUSED");

	// Chief rule 32305: own work not on main is retained, never archived or removed, with one own_work_list entry.
	const dirtyWorld = makeWorld({ untracked: ["notes/new.txt"], preserve: "ok" });
	const dirty = settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: dirtyWorld.deps });
	expectRefusal(dirty, "OWN_WORK_RETAINED");
	expect(dirtyWorld.archiveCalls()).toBe(0);
	expect(dirtyWorld.removedCalls()).toHaveLength(0);
	expect(dirtyWorld.removed()).toBe(false);
	expect(dirty.own_work_list).toHaveLength(1);
	expect(dirty.own_work_list[0]).toMatchObject({ name: NAME, reason: "own-work-list", owner_instance: INSTANCE, owner_pid: 2147483646, last_author_seat: "SeatA", diff_paths: 0 });
	expect(typeof dirty.own_work_list[0]?.age_hours).toBe("number");
	expect(dirty.own_work_list[0]?.lines_not_on_main).toBeNull();
	const listed = listOwnWorkCheckouts(ownerRoot).filter((entry) => entry.name === NAME);
	expect(listed).toHaveLength(1);
	expect(listed[0]).toMatchObject({ reason: "own-work-list", source: scratch.path, ticket: null });

	// Handoff changes owner without removal; a different session remains in custody.
	const handoffWorld = makeWorld({ preserve: "none" });
	const handoff = settleCheckout({ name: NAME, instance: INSTANCE, result: "handoff", targetSeat: "SeatB", targetSession: "sess-2", deps: handoffWorld.deps });
	expect(handoff.ok).toBe(true); if (handoff.ok) expect(handoff.code).toBe("HANDED_OFF");
	expect(handoffWorld.stamp.seat).toBe("SeatB");
	expect(handoffWorld.removed()).toBe(false);
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", session: "sess-other", deps: handoffWorld.deps }), "CHECKOUT_DIFFERENT_SESSION");

	// Expired owner may remove; proven dead removes; pipeline legacy unstamped checkout is retained, never raw-removed.
	const expiredWorld = makeWorld({ preserve: "none", owner: "expired" });
	expect(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: expiredWorld.deps }).ok).toBe(true);
	const legacyRemove: Array<{ name: string; touched: string | null }> = [];
	const legacyDeps: SettleDeps = { ...makeWorld({ preserve: "none" }).deps, readStamp: () => null, remove: (name, fence) => { legacyRemove.push({ name, touched: fence.touched }); return true; } };
	const pipeline = settlePipelineReplayCheckouts({ checkouts: [{ name: "legacy-replay", role: "replay" }, { name: "keep", role: "builder" }], repo: scratch.path, env: {}, deps: legacyDeps });
	expect(pipeline.kept.map((entry) => entry.name)).toEqual(["legacy-replay", "keep"]);
	expect(pipeline.remaining).toBe(1);
	expect(legacyRemove).toHaveLength(0);
	expect(settleStampedName({ name: NAME, result: "abandoned", deps: { ...makeWorld().deps, readStamp: () => null } })).toBeNull();
});

test("exit-cleanup plants", async () => {
	// Plant 1: ID-only cancellation cannot reach removal.
	const idOnlyWorld = makeWorld({ preserve: "none" });
	expectRefusal(cancelSeatCheckout({ name: NAME, instance: "", deps: idOnlyWorld.deps }), "CHECKOUT_INSTANCE_REQUIRED");
	expect(idOnlyWorld.removedCalls()).toHaveLength(0);

	// Plant 2: every own-work class is RETAINED with an own_work_list entry; preserve and remove never run.
	for (const opts of [
		{ untracked: ["notes/u.txt"] },
		{ ignored: ["var/agent-tmp/cache.bin"] },
		{ staged: ["src/only-staged.ts"] },
		{ diffPaths: ["src/work.ts"] },
	] as WorldOpts[]) {
		for (const preserve of ["none", "fail", "ok"] as const) {
			const world = makeWorld({ ...opts, preserve });
			const refused = settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: world.deps });
			expectRefusal(refused, "OWN_WORK_RETAINED");
			expect(refused.own_work_list).toHaveLength(1);
			expect(refused.own_work_list[0]).toMatchObject({ name: NAME, reason: "own-work-list", owner_instance: INSTANCE });
			expect(refused.custody?.clean).toBe(false);
			expect(world.archiveCalls()).toBe(0);
			expect(world.archived()).toBe(false);
			expect(world.removed()).toBe(false);
			expect(world.removedCalls()).toHaveLength(0);
		}
	}
	// Own payload is retained for a landed settle too; unknown custody retains with a list entry.
	for (const opts of [{ untracked: ["u"] }, { ignored: ["i"] }, { staged: ["s"] }] as WorldOpts[]) {
		const world = makeWorld({ ...opts, preserve: "ok" });
		const refused = settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: world.deps });
		expectRefusal(refused, "OWN_WORK_RETAINED");
		expect(refused.own_work_list).toHaveLength(1);
		expect(world.archiveCalls()).toBe(0);
		expect(world.removed()).toBe(false);
	}
	for (const opts of [{ filesNull: true }, { diffAvailable: false }, { commitsNull: true }] as WorldOpts[]) {
		const world = makeWorld({ ...opts, preserve: "ok" });
		const refused = settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: world.deps });
		expectRefusal(refused, "OWN_WORK_RETAINED");
		expect(refused.own_work_list).toHaveLength(1);
		expect(refused.own_work_list[0]?.reason).toBe("own-work-list");
		expect(world.archiveCalls()).toBe(0);
		expect(world.removed()).toBe(false);
	}
	const unlandedWorld = makeWorld({ head: "c".repeat(40), preserve: "none" });
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: unlandedWorld.deps }), "OWN_WORK_RETAINED");
	expect(unlandedWorld.removed()).toBe(false);

	// Plant 3: live or unreadable owner state is never treated as dead; divergent WIP is never deleted.
	for (const [owner, code] of [["live", "CHECKOUT_OWNER_ACTIVE"], ["unknown", "OWNER_STATE_UNPROVEN"]] as const) {
		const world = makeWorld({ owner, preserve: "none" });
		expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: world.deps }), code);
		expect(world.removedCalls()).toHaveLength(0);
	}
	const divergent = wipAncestryCheck({ wipOid: WIP, freshMainOid: MAIN, isAncestor: () => false });
	expect(divergent.delete).toBe(false);
	expect(divergent.reason).toBe("DIVERGENT_WIP");

	// Plant 4: own-work RETAINED list (shared own_work_list shape) survives readback; respawn intent retains custody.
	const ownListed = listOwnWorkCheckouts(ownerRoot).filter((entry) => entry.name === NAME);
	expect(ownListed.length).toBeGreaterThan(0);
	expect(Object.keys(ownListed[0] ?? {}).sort()).toEqual(["age_hours", "diff_paths", "last_author_seat", "lines_not_on_main", "name", "owner_instance", "owner_pid", "path", "reason", "source", "ticket"].sort());
	// Readback still finding the instance is an unverified removal; respawn intent retains custody.
	const ghostWorld = makeWorld({ preserve: "none", alwaysExists: true });
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: ghostWorld.deps }), "REMOVAL_UNVERIFIED");
	const respawnWorld = makeWorld({ preserve: "ok", untracked: ["u"] });
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: { ...respawnWorld.deps, respawnIntent: () => true } }), "CHECKOUT_RESPAWN_PENDING");
	expect(respawnWorld.removed()).toBe(false);
	const mismatchWorld = makeWorld({ preserve: "none", readStamp: () => ({ schema_version: 1, instance: "other-instance", name: NAME }) });
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "landed", deps: mismatchWorld.deps }), "OWNER_STAMP_MISMATCH");
	writeOwnerStampFile(join(scratch.path, "stamp-check"), { schema_version: 1, instance: INSTANCE, name: NAME });
	expect(stampFilePath(join(scratch.path, "stamp-check"), INSTANCE)).toContain(`${INSTANCE}.json`);

	// Defect 1: a commit followed by `git reset --hard HEAD~1` lives only in the reflog; capture sees it
	// as unlanded own work, so the checkout is retained (never archived or removed) and listed.
	const repo = join(scratch.path, "reflog-repo");
	mkdirSync(repo, { recursive: true });
	const gitEnv = {
		...process.env,
		GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
	} as Record<string, string>;
	const git = (args: string[]): string => {
		const out = runSync(["git", "-C", repo, ...args], { cwd: repo, env: gitEnv, deadline_s: fixtureDeadlineS(20), max_output_bytes: 1 << 20 });
		if (out.rc !== 0 || out.timed_out || out.truncated) throw new Error(`git ${args.join(" ")} failed rc=${out.rc} ${new TextDecoder().decode(out.stderr)}`);
		return new TextDecoder().decode(out.stdout).trim();
	};
	git(["init", "-q", "-b", "main"]);
	writeFileSync(join(repo, "a.txt"), "one\n");
	git(["add", "a.txt"]);
	git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "--no-verify", "-m", "first"]);
	const mainTip = git(["rev-parse", "HEAD"]);
	writeFileSync(join(repo, "a.txt"), "two\n");
	git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "--no-verify", "-am", "own reflog commit"]);
	const reflogCommit = git(["rev-parse", "HEAD"]);
	git(["reset", "--hard", "-q", "HEAD~1"]);
	expect(git(["rev-parse", "HEAD"])).toBe(mainTip);
	expect(git(["status", "--porcelain"])).toBe("");
	const privateOids = checkoutPrivateOids(repo, repo, mainTip);
	expect(privateOids).not.toBeNull();
	expect(privateOids ?? []).toContain(reflogCommit);
	const reflogWorld = makeWorld({ preserve: "ok" });
	const reflogOutcome = settleCheckout({
		name: NAME, instance: INSTANCE, result: "abandoned",
		deps: {
			...reflogWorld.deps,
			captureCustody: () => ({ known: true, clean: false, diff_paths: [], untracked: [], ignored: [], staged: [], unlanded: [reflogCommit], head: mainTip, base: mainTip, reachable: true, unknown_reason: null }),
		},
	});
	expectRefusal(reflogOutcome, "OWN_WORK_RETAINED");
	expect(reflogOutcome.own_work_list).toHaveLength(1);
	expect(reflogOutcome.own_work_list[0]).toMatchObject({ name: NAME, reason: "own-work-list", owner_instance: INSTANCE });
	expect(reflogWorld.archiveCalls()).toBe(0);
	expect(reflogWorld.removedCalls()).toHaveLength(0);
	expect(reflogWorld.removed()).toBe(false);

	// Defect 2: a retained own-work entry is cleared by a later removed receipt for that name+instance,
	// even when the removed receipt's own_work_list is empty.
	const clearRoot = join(scratch.path, "clear-owner");
	const clearReceipts = join(clearRoot, "receipts");
	mkdirSync(clearReceipts, { recursive: true });
	const entry = { name: "clear-me", path: "/fixture/clear-me", source: scratch.path, age_hours: 1, lines_not_on_main: null, diff_paths: 1, ticket: null, last_author_seat: "SeatA", owner_instance: "inst-clear", owner_pid: 2, reason: "own-work-list" };
	writeFileSync(join(clearReceipts, "000-retain.json"), JSON.stringify({ schema_version: 1, kind: "settle", name: "clear-me", instance: "inst-clear", removed: false, own_work_list: [entry], code: "OWN_WORK_RETAINED" }));
	expect(listOwnWorkCheckouts(clearRoot).map((row) => row.name)).toEqual(["clear-me"]);
	writeFileSync(join(clearReceipts, "001-remove.json"), JSON.stringify({ schema_version: 1, kind: "settle", name: "clear-me", instance: "inst-clear", removed: true, own_work_list: [], code: "SETTLED" }));
	expect(listOwnWorkCheckouts(clearRoot).map((row) => row.name)).toEqual([]);
});

for (const planted of ["clean control", "ignored file", "staged change", "reflog-only commit", "foreign incarnation", "pinned overlay", "mutated overlay"] as const) {
	test(`pipeline custody: ${planted}`, async () => {
		const tmp = ownedTmp("pipeline-custody");
		try {
			const repo = join(tmp.path, "repo");
			const checkout = join(tmp.path, "checkout");
			const receipt = join(tmp.path, "rm.receipt");
			const binary = join(tmp.path, "ovnfs");
			const env = {
				...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
				XDG_STATE_HOME: join(tmp.path, "state"),
				GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fix@example.invalid",
				GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fix@example.invalid",
				GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", PIPELINE_OVNFS: binary,
			};
			mkdirSync(repo);
			const git = (cwd: string, ...args: string[]): string => {
				const result = runSync(["git", "-C", cwd, ...args], { env, deadline_s: fixtureDeadlineS(15), max_output_bytes: 64 * 1024 });
				if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
				return new TextDecoder().decode(result.stdout).trim();
			};
			git(repo, "init", "-qb", "main");
			writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
			writeFileSync(join(repo, "file.txt"), "original\n");
			git(repo, "add", ".");
			git(repo, "commit", "-q", "--no-verify", "-m", "base");
			const base = git(repo, "rev-parse", "HEAD");
			git(repo, "update-ref", "refs/remotes/origin/main", base);
			git(repo, "clone", "-qs", repo, checkout);
			const touched = "2026-01-01T00:00:00Z";
			const nativeId = planted === "foreign incarnation" ? "replacement" : "created";
			const listing = JSON.stringify({ checkouts: [{ name: NAME, id: nativeId, path: checkout, source: repo, touched }] });
			writeFileSync(binary, `#!/bin/sh
case "$1" in
ls) if [ -d '${checkout}' ]; then printf '%s\\n' '${listing}'; else echo '{"checkouts":[]}'; fi;;
diff) echo '{"changes":[]}';;
rm) printf '%s\\n' "$*" > '${receipt}'
    [ "$*" = 'rm ${NAME} --if-id ${nativeId} --if-touched ${touched}' ] || exit 4
    mv '${checkout}' '${join(tmp.path, "removed")}';;
*) exit 2;;
esac
`, { mode: 0o700 });
			const isOverlay = planted === "pinned overlay" || planted === "mutated overlay";
			const context = { name: NAME, repo, env, run: "bead-stamp#1", ticket: "bead-stamp", role: isOverlay ? "parent" : "builder" };
			expect(stampPipelineCheckout({ ...context, path: checkout, base, seat: "TestSeat", ovnfsId: "created" })).toEqual({ ok: true });
			let privateOid: string | undefined;
			if (planted === "ignored file") writeFileSync(join(checkout, "ignored.txt"), "keep ignored\n");
			if (planted === "staged change") {
				writeFileSync(join(checkout, "file.txt"), "keep staged\n");
				git(checkout, "add", "file.txt");
			}
			if (planted === "reflog-only commit") {
				git(checkout, "checkout", "-q", "--detach", base);
				writeFileSync(join(checkout, "file.txt"), "keep reflog\n");
				git(checkout, "commit", "-q", "--no-verify", "-am", "private");
				privateOid = git(checkout, "rev-parse", "HEAD");
				git(checkout, "checkout", "-q", "--detach", base);
				expect(git(checkout, "for-each-ref", "--format=%(objectname)")).not.toContain(privateOid);
			}
			let parentOverlay: { candidate: string; includes: (path: string) => boolean } | undefined;
			if (isOverlay) {
				writeFileSync(join(repo, "file.txt"), "pinned test bytes\n");
				git(repo, "commit", "-q", "--no-verify", "-am", "candidate test");
				parentOverlay = { candidate: git(repo, "rev-parse", "HEAD"), includes: path => path === "file.txt" };
				writeFileSync(join(checkout, "file.txt"), planted === "mutated overlay" ? "keep edited overlay\n" : "pinned test bytes\n");
			}
			const outcome = await settlePipelineCheckout({ ...context, parentOverlay });
			if (planted === "clean control" || planted === "pinned overlay") {
				expect(outcome).toMatchObject({ code: "SETTLED", removed: true });
				expect(existsSync(checkout)).toBe(false);
				expect(readFileSync(receipt, "utf8")).toContain(`--if-id created --if-touched ${touched}`);
				if (parentOverlay !== undefined) {
					expect(git(repo, "rev-parse", `refs/omp-kit/pipeline/bead-stamp/parent-overlay/${parentOverlay.candidate}`))
						.toBe(parentOverlay.candidate);
				}
			} else {
				expect(existsSync(checkout)).toBe(true);
				expect(existsSync(receipt)).toBe(false);
				if (planted === "foreign incarnation") {
					expect(outcome).toMatchObject({ code: "CHECKOUT_STATE_UNREADABLE" });
				} else {
					expect(outcome).toMatchObject({ code: "OWN_WORK_RETAINED", own_work_list: [{ name: NAME }] });
					if (planted === "ignored file") expect(readFileSync(join(checkout, "ignored.txt"), "utf8")).toBe("keep ignored\n");
					if (planted === "staged change") expect(git(checkout, "show", ":file.txt")).toBe("keep staged");
					if (planted === "mutated overlay") expect(readFileSync(join(checkout, "file.txt"), "utf8")).toBe("keep edited overlay\n");
					if (privateOid !== undefined) expect(git(checkout, "show", `${privateOid}:file.txt`)).toBe("keep reflog");
				}
			}
		} finally {
			tmp.cleanup();
		}
	}, fixtureDeadlineS(45) * 1000);
}

test("CUSTODYSETTLE1 settlement binds the validated stamp to the native instance and write generation", () => {
	const cleanWorld = makeWorld({ preserve: "none" });
	const settled = settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: cleanWorld.deps });
	expect(settled.ok).toBe(true);
	expect(cleanWorld.removedCalls()).toEqual([{ name: NAME, touched: "2026-12-23T00:00:00Z", instance: INSTANCE }]);

	const unboundWorld = makeWorld({ preserve: "none", readStamp: () => ({ schema_version: 1, instance: INSTANCE, name: NAME }) });
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: unboundWorld.deps }), "OWNER_STAMP_NATIVE_INSTANCE_MISSING");
	expect(unboundWorld.removedCalls()).toHaveLength(0);

	const successorWorld = makeWorld({ preserve: "none" });
	successorWorld.rows[0]!.id = "successor-instance";
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: successorWorld.deps }), "CHECKOUT_NATIVE_INSTANCE_MISMATCH");
	expect(successorWorld.removedCalls()).toHaveLength(0);

	const noGenerationWorld = makeWorld({ preserve: "none" });
	noGenerationWorld.rows[0]!.touched = null;
	expectRefusal(settleCheckout({ name: NAME, instance: INSTANCE, result: "abandoned", deps: noGenerationWorld.deps }), "CHECKOUT_GENERATION_UNPROVEN");
	expect(noGenerationWorld.removedCalls()).toHaveLength(0);
});

test("CUSTODYSETTLE2 unknown native readback after acknowledged removal is unverified; successful absence settles", () => {
	const okWorld = makeWorld({ preserve: "none" });
	const seenInstances: Array<string | null | undefined> = [];
	const settled = settleCheckout({
		name: NAME, instance: INSTANCE, result: "abandoned",
		deps: {
			...okWorld.deps,
			exists: (name, instance) => { seenInstances.push(instance); return okWorld.deps.exists!(name, instance); },
		},
	});
	expect(settled.ok).toBe(true);
	if (settled.ok) expect(settled.code).toBe("SETTLED");
	expect(seenInstances).toContain(INSTANCE);

	const unavailableWorld = makeWorld({ preserve: "none" });
	let acknowledged = false;
	const unverifiedReceipts: Array<{ code: string }> = [];
	const unverified = settleCheckout({
		name: NAME, instance: INSTANCE, result: "abandoned",
		deps: {
			...unavailableWorld.deps,
			remove: () => { acknowledged = true; return true; },
			exists: (_name, instance) => { expect(instance).toBe(INSTANCE); return acknowledged ? "unknown" : "present"; },
			appendReceipt: (receipt) => { unverifiedReceipts.push(receipt); },
		},
	});
	expect(unverified.ok).toBe(false);
	if (!unverified.ok) {
		expect(unverified.code).toBe("REMOVAL_UNVERIFIED");
		expect(unverified.attempted).toBe(true);
		expect(unverified.readback).toBe("unknown");
		expect(unverified.removed).toBe(false);
	}
	expect(acknowledged).toBe(true);
	expect(unverifiedReceipts).toEqual([]);

	const absentWorld = makeWorld({ preserve: "none" });
	let absentAcknowledged = false;
	const absentReceipts: Array<{ code: string }> = [];
	const absent = settleCheckout({
		name: NAME, instance: INSTANCE, result: "abandoned",
		deps: {
			...absentWorld.deps,
			remove: () => { absentAcknowledged = true; return true; },
			exists: (_name, instance) => { expect(instance).toBe(INSTANCE); return absentAcknowledged ? "absent" : "present"; },
			appendReceipt: (receipt) => { absentReceipts.push(receipt); },
		},
	});
	expect(absent.ok).toBe(true);
	if (absent.ok) expect(absent.code).toBe("SETTLED");
	expect(absentAcknowledged).toBe(true);
	expect(absentReceipts.map((receipt) => receipt.code)).toEqual(["SETTLED"]);
});
