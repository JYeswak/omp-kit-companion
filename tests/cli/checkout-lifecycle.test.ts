import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildOwnerStamp, checkoutOwnerRoot, checkoutSettleArgv, pruneStaleOwnerStamps, writeOwnerStamp, type CheckoutOwnerStampV1 } from "../../src/checkout-owners.ts";
import { listOwnWorkCheckouts, type SettleDeps } from "../../src/checkout-settle.ts";
import { respawnIntentPath, type SeatCheckoutSettlement, type SeatEndDeps } from "../../src/fleet-guard/seat-end.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

// FLEET_GUARD_MODULE lets scripts/plant-parent.sh run this suite against the parent extension.
const fleetGuard = (await import(process.env.FLEET_GUARD_MODULE ?? "../../extensions/fleet-guard.ts")).default;

const SEAT = "TealPuma";
const SESSION = "01a15012-af9e-7628-bee6-496084668412";
const OTHER_SESSION = "01a15012-af9e-7628-bee6-496084668413";
const START = "Mon Oct 19 01:00:00 2026";
const PID = 4242;
const NOW = Date.parse("2026-12-23T04:00:00Z");
const MAIN = "a".repeat(40);
const WIP = "b".repeat(40);
const REPO_ROOT = resolve(import.meta.dir, "..", "..");

afterEach(() => {
	cleanupAllOwnedTmp();
});

function instanceFor(index: number): string {
	return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function nativeInstanceFor(name: string): string {
	return `native-${name}`;
}

function stampAt(root: string, source: string, input: {
	index: number;
	name: string;
	seat?: string;
	session?: string;
	ageMs?: number;
	pid?: number;
	process_start?: string;
}): CheckoutOwnerStampV1 {
	const stamp = { ...buildOwnerStamp({
		instance: instanceFor(input.index),
		name: input.name,
		source,
		base: null,
		seat: input.seat ?? SEAT,
		session: input.session ?? SESSION,
		pid: input.pid ?? PID,
		process_start: input.process_start ?? START,
		bead: "ompkit-4ssfue.6",
		purpose: "build",
		nowMs: NOW - (input.ageMs ?? 0),
		leaseMs: 8 * 3_600_000,
	}), ovnfs_instance: nativeInstanceFor(input.name) };
	writeOwnerStamp(root, stamp);
	return stamp;
}

interface Fixture {
	root: string;
	repo: string;
	home: string;
	state: string;
	ownerRoot: string;
	env: Record<string, string>;
}

async function makeFixture(): Promise<Fixture> {
	const temp = ownedTmp("source-prevention", { root: join(REPO_ROOT, "var", "agent-tmp") });
	const root = temp.path;
	const repo = join(root, "repo");
	mkdirSync(join(repo, ".omp"), { recursive: true });
	writeFileSync(join(repo, ".omp", "fleet.json"), '{"enabled":true}\n');
	const gitEnv: Record<string, string> = {
		HOME: join(root, "home"),
		GIT_CEILING_DIRECTORIES: root,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_SYSTEM: "/dev/null",
	};
	const init = await runFixtureAsync(["git", "init", "-q"], { cwd: repo, env: gitEnv, floor_s: fixtureDeadlineS(5) });
	expect(init.rc).toBe(0);
	const home = join(root, "home");
	const state = join(root, "state");
	mkdirSync(home, { recursive: true });
	mkdirSync(state, { recursive: true });
	const ownerRoot = checkoutOwnerRoot({ home, xdgStateHome: state });
	mkdirSync(join(ownerRoot, "stamps"), { recursive: true });
	return { root, repo: resolve(repo), home: resolve(home), state: resolve(state), ownerRoot, env: { AGENT_NAME: SEAT, XDG_STATE_HOME: resolve(state), HOME: resolve(home) } };
}

interface World {
	overrides: Partial<SettleDeps>;
	removed: string[];
	removedFences: Array<{ name: string; touched: string | null; instance: string }>;
	archived: string[];
	order: string[];
	existing: Set<string>;
}

function makeWorld(root: string, input: { names: string[]; unlanded?: string[]; archiveFail?: string[] } = { names: [] }): World {
	const existing = new Set(input.names);
	const unlanded = new Set(input.unlanded ?? []);
	const archiveFail = new Set(input.archiveFail ?? []);
	const removed: string[] = [];
	const removedFences: Array<{ name: string; touched: string | null; instance: string }> = [];
	const archived: string[] = [];
	const order: string[] = [];
	const overrides: Partial<SettleDeps> = {
		now: () => NOW,
		list: () => ({ rows: [...existing].map((name) => ({ name, id: nativeInstanceFor(name), touched: `touched-${name}`, path: join(root, "checkouts", name), source: root, created: new Date(NOW - 2 * 3_600_000).toISOString() })) }),
		exists: (name) => existing.has(name),
		captureCustody: (name) => {
			const dirty = unlanded.has(name);
			const diffPaths = dirty ? ["src/unlanded.ts"] : [];
			const unlandedOids = dirty ? [WIP] : [];
			const head = dirty ? WIP : MAIN;
			const reachable = !dirty;
			return {
				known: true,
				clean: diffPaths.length === 0 && unlandedOids.length === 0 && reachable,
				diff_paths: diffPaths,
				untracked: [],
				ignored: [],
				staged: [],
				unlanded: unlandedOids,
				head,
				base: MAIN,
				reachable,
				unknown_reason: null,
			};
		},
		preserve: (name) => {
			order.push(`archive:${name}`);
			if (archiveFail.has(name)) return { ok: false, reason: "archive-verification-failed" };
			const archiveDir = join(root, "archive", name);
			mkdirSync(archiveDir, { recursive: true });
			writeFileSync(join(archiveDir, "checkout.patch"), `preserved:${name}\n`);
			archived.push(name);
			return { ok: true, archive_dir: archiveDir };
		},
		remove: (name, fence) => {
			order.push(`remove:${name}`);
			removedFences.push({ name, touched: fence.touched, instance: fence.instance });
			if (!existing.has(name)) return false;
			existing.delete(name);
			removed.push(name);
			return true;
		},
	};
	return { overrides, removed, removedFences, archived, order, existing };
}

interface GuardHarness {
	handlers: Record<string, Array<(event: unknown, context: unknown) => unknown>>;
	ctx: { cwd: string; sessionManager: { getSessionId: () => string } };
	settlements: SeatCheckoutSettlement[];
	released: string[];
	run: () => Promise<void>;
	shutdown: () => Promise<void>;
	toolCall: (command: string, toolCallId?: string) => Promise<{ block?: boolean; reason?: string } | undefined>;
}

async function harness(fixture: Fixture, opts: {
	overrides?: Partial<SettleDeps>;
	ownerRoot?: string;
	session?: string;
	seatEnd?: Partial<SeatEndDeps>;
	listCheckouts?: () => { rows: Array<{ name: string; path: string; source: string; dirty: boolean; created: string | null; touched: string | null; session: string | null }> };
} = {}): Promise<GuardHarness> {
	const handlers: Record<string, Array<(event: unknown, context: unknown) => unknown>> = {};
	const pi = { setLabel() {}, on(ev: string, h: (event: unknown, context: unknown) => unknown) { (handlers[ev] ??= []).push(h); } };
	const settlements: SeatCheckoutSettlement[] = [];
	const released: string[] = [];
	const session = opts.session ?? SESSION;
	const ctx = { cwd: fixture.repo, sessionManager: { getSessionId: () => session } };
	const seatEnd: SeatEndDeps = {
		startOf: () => START,
		env: fixture.env,
		home: fixture.home,
		now: NOW,
		release: (dir, agent, ending) => {
			released.push(`${dir} ${agent} ${ending}`);
			return { ok: true, changed: true, dir, reason: "owner-released", ownerPid: PID };
		},
		...opts.seatEnd,
	};
	const deps = {
		cwd: fixture.repo,
		pid: PID,
		env: fixture.env,
		seatEnd,
		seatScratch: { ledgerPath: join(fixture.root, "scratch-ledger.json"), now: NOW },
		listCheckouts: opts.listCheckouts ?? (() => ({ rows: [] })),
		observeSettlement: (result: SeatCheckoutSettlement) => { settlements.push(result); },
		...(opts.ownerRoot === undefined ? { ownerRoot: fixture.ownerRoot } : { ownerRoot: opts.ownerRoot }),
		...(opts.overrides === undefined ? {} : { settlementDeps: () => opts.overrides! }),
	};
	await fleetGuard(pi as never, deps as never);
	const run = async (): Promise<void> => {
		for (const h of handlers.session_start ?? []) await h({}, ctx);
	};
	const shutdown = async (): Promise<void> => {
		for (const h of handlers.session_shutdown ?? []) await h({}, ctx);
	};
	const toolCall = async (command: string, toolCallId = "call-1") => {
		const h = handlers.tool_call?.[0];
		return await h?.({ toolName: "bash", toolCallId, input: { command } }, ctx) as { block?: boolean; reason?: string } | undefined;
	};
	return { handlers, ctx, settlements, released, run, shutdown, toolCall };
}

function receipts(fixture: Fixture): Array<Record<string, unknown>> {
	const dir = join(fixture.ownerRoot, "receipts");
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((entry) => entry.endsWith(".json")).sort().map((entry) => JSON.parse(readFileSync(join(dir, entry), "utf8")) as Record<string, unknown>);
}

function stampFile(fixture: Fixture, stamp: CheckoutOwnerStampV1): string {
	return join(fixture.ownerRoot, "stamps", `${stamp.instance}.json`);
}

function plantRespawn(fixture: Fixture): void {
	const path = respawnIntentPath(PID, fixture.env, fixture.home);
	mkdirSync(join(fixture.state, "omp-kit-orchestration"), { recursive: true });
	writeFileSync(path, JSON.stringify({
		pid: PID, start: START, agent: SEAT, session: SESSION, block: "b",
		at: new Date(NOW - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
		ttl_s: 900, kind: "respawn",
	}));
}

test("source-prevention control", async () => {
	// T2 exact shutdown settlement: own clean settles/removes; own unlanded work is retained in place with one own_work_list entry and no archive/remove; a foreign owner is kept.
	const fixture = await makeFixture();
	const clean = stampAt(fixture.ownerRoot, fixture.repo, { index: 1, name: "own-clean", ageMs: 3_000 });
	const unlanded = stampAt(fixture.ownerRoot, fixture.repo, { index: 2, name: "own-unlanded", ageMs: 2_000 });
	const foreign = stampAt(fixture.ownerRoot, fixture.repo, { index: 3, name: "foreign", seat: "OtherSeat", session: OTHER_SESSION, ageMs: 1_000 });
	const world = makeWorld(fixture.root, { names: [clean.name, unlanded.name, foreign.name], unlanded: [unlanded.name] });
	const guard = await harness(fixture, { overrides: world.overrides });
	await guard.run();
	await guard.shutdown();

	expect(world.removed).toEqual([clean.name]);
	expect(world.removed).not.toContain(unlanded.name);
	expect(world.removed).not.toContain(foreign.name);
	expect(world.archived).toEqual([]);
	expect(world.order).toEqual([`remove:${clean.name}`]);
	expect(world.removedFences.find((fence) => fence.name === clean.name)).toEqual({ name: clean.name, touched: `touched-${clean.name}`, instance: nativeInstanceFor(clean.name) });
	expect(world.existing.has(unlanded.name)).toBe(true);
	expect(existsSync(stampFile(fixture, unlanded))).toBe(true);
	expect(existsSync(stampFile(fixture, foreign))).toBe(true);
	expect(existsSync(join(fixture.root, "archive", unlanded.name))).toBe(false);
	const written = receipts(fixture);
	const cleanReceipt = written.find((entry) => entry.instance === clean.instance);
	const unlandedReceipt = written.find((entry) => entry.instance === unlanded.instance);
	expect(cleanReceipt).toMatchObject({ schema_version: 1, kind: "settle", result: "abandoned", name: clean.name, instance: clean.instance, removed: true, archived: false, code: "SETTLED" });
	expect(unlandedReceipt).toMatchObject({ schema_version: 1, kind: "settle", result: "abandoned", name: unlanded.name, instance: unlanded.instance, removed: false, archived: false, code: "OWN_WORK_RETAINED" });
	expect(unlandedReceipt?.own_work_list).toHaveLength(1);
	const listed = listOwnWorkCheckouts(fixture.ownerRoot);
	expect(listed).toHaveLength(1);
	expect(listed[0]).toMatchObject({
		name: unlanded.name, path: join(fixture.root, "checkouts", unlanded.name), source: fixture.root,
		lines_not_on_main: null, diff_paths: 1, ticket: "ompkit-4ssfue.6", last_author_seat: SEAT,
		owner_instance: unlanded.instance, owner_pid: PID, reason: "own-work-list",
	});
	expect(listed[0]?.age_hours).toBe(2);
	expect(guard.settlements.at(-1)?.state).toBe("settled");
	expect(guard.settlements.at(-1)?.kept).toContainEqual({ name: unlanded.name, instance: unlanded.instance, reason: "OWN_WORK_RETAINED" });
	expect(guard.settlements.at(-1)?.own_work_list).toHaveLength(1);

	// Uncommitted work is retained in place; preserve and removal never run even when a preservation seam exists.
	const failureFixture = await makeFixture();
	const dirty = stampAt(failureFixture.ownerRoot, failureFixture.repo, { index: 4, name: "own-dirty" });
	const failureWorld = makeWorld(failureFixture.root, { names: [dirty.name], unlanded: [dirty.name], archiveFail: [dirty.name] });
	const failureGuard = await harness(failureFixture, { overrides: failureWorld.overrides });
	await failureGuard.run();
	await failureGuard.shutdown();
	expect(failureWorld.removed).toEqual([]);
	expect(failureWorld.archived).toEqual([]);
	expect(failureWorld.order).toEqual([]);
	expect(failureWorld.existing.has(dirty.name)).toBe(true);
	expect(failureGuard.settlements.at(-1)?.kept).toContainEqual({ name: dirty.name, instance: dirty.instance, reason: "OWN_WORK_RETAINED" });
	expect(listOwnWorkCheckouts(failureFixture.ownerRoot).filter((entry) => entry.name === dirty.name)).toHaveLength(1);
	const dirtyReceipt = receipts(failureFixture).find((entry) => entry.instance === dirty.instance);
	expect(dirtyReceipt).toMatchObject({ removed: false, archived: false, code: "OWN_WORK_RETAINED", custody: { unlanded: [WIP] } });

	// Active respawn keeps both the checkout and the seat scratch dir.
	const respawnFixture = await makeFixture();
	const respawned = stampAt(respawnFixture.ownerRoot, respawnFixture.repo, { index: 5, name: "own-respawn" });
	const respawnWorld = makeWorld(respawnFixture.root, { names: [respawned.name] });
	plantRespawn(respawnFixture);
	const respawnGuard = await harness(respawnFixture, { overrides: respawnWorld.overrides });
	await respawnGuard.run();
	await respawnGuard.shutdown();
	expect(respawnWorld.removed).toEqual([]);
	expect(respawnWorld.existing.has(respawned.name)).toBe(true);
	expect(respawnGuard.released).toEqual([]);
	expect(respawnGuard.settlements.at(-1)?.state).toBe("skipped-respawn");
	expect(respawnGuard.settlements.at(-1)?.kept).toContainEqual({ name: respawned.name, instance: respawned.instance, reason: "CHECKOUT_RESPAWN_PENDING" });
	expect(receipts(respawnFixture)).toEqual([]);

	// Running child with inherited session keeps its clean checkout at parent shutdown.
	const childFixture = await makeFixture();
	const childPid = 5252;
	const childStart = "Mon Oct 19 02:00:00 2026";
	const child = stampAt(childFixture.ownerRoot, childFixture.repo, { index: 7, name: "own-child", pid: childPid, process_start: childStart, ageMs: 1_000 });
	const childWorld = makeWorld(childFixture.root, { names: [child.name] });
	const childGuard = await harness(childFixture, {
		overrides: childWorld.overrides,
		seatEnd: { startOf: (candidatePid) => candidatePid === childPid ? childStart : candidatePid === PID ? START : null },
	});
	await childGuard.run();
	await childGuard.shutdown();
	expect(childWorld.removed).toEqual([]);
	expect(childWorld.existing.has(child.name)).toBe(true);
	expect(childGuard.settlements.at(-1)?.kept).toContainEqual({ name: child.name, instance: child.instance, reason: "CHECKOUT_OWNER_ACTIVE" });

	// T1 stamped admission via guard: seat 8 admits, slot 9 refuses with the oldest stamp and its exact settle argv.
	// Acceptance: create eight, remove checkouts with the named stale-stamp remedy, ninth allowed.
	const capFixture = await makeFixture();
	const seeds = Array.from({ length: 8 }, (_, index) => stampAt(capFixture.ownerRoot, capFixture.repo, {
		index: 10 + index, name: `seed-0${index}`, ageMs: (8 - index) * 1_000,
	}));
	const present = new Set(seeds.map((stamp) => stamp.name));
	const capGuard = await harness(capFixture, {
		listCheckouts: () => ({ rows: [...present].map((name) => ({ name, path: join(capFixture.root, "checkouts", name), source: capFixture.repo, dirty: false, created: new Date(NOW - 8_000).toISOString(), touched: new Date(NOW).toISOString(), session: null })) }),
	});
	await capGuard.run();
	const atCap = await capGuard.toolCall("ovnfs new --name fresh");
	expect(atCap?.block).toBe(true);
	expect(atCap?.reason ?? "").toContain("checkout creation cap 8");
	expect(atCap?.reason ?? "").toContain(`oldest: ${seeds[0]!.name}`);
	expect(atCap?.reason ?? "").toContain(`settle the oldest instance first: ${checkoutSettleArgv(seeds[0]!.name).join(" ")}`);
	// Remove the oldest checkout and prune its stale stamp with the named remedy; slot 9 is then admitted.
	present.delete(seeds[0]!.name);
	const pruned = pruneStaleOwnerStamps(capFixture.ownerRoot, present, SEAT);
	expect(pruned.map((stamp) => stamp.name)).toContain(seeds[0]!.name);
	expect(existsSync(stampFile(capFixture, seeds[0]!))).toBe(false);
	const below = await capGuard.toolCall("ovnfs new --name fresh", "call-2");
	expect(below).toBeUndefined();
}, fixtureDeadlineS(60) * 1000);

test("source-prevention plants", async () => {
	// Plant 1: omitting shutdown settlement leaks the named instance (no removal, no receipt); own unlanded work must be retained with one entry and never archived/removed.
	const fixture = await makeFixture();
	const leaked = stampAt(fixture.ownerRoot, fixture.repo, { index: 20, name: "own-leak", ageMs: 2_000 });
	const retained = stampAt(fixture.ownerRoot, fixture.repo, { index: 21, name: "own-retain", ageMs: 1_000 });
	const foreign = stampAt(fixture.ownerRoot, fixture.repo, { index: 22, name: "foreign-owner", seat: "OtherSeat", session: OTHER_SESSION });
	const world = makeWorld(fixture.root, { names: [leaked.name, retained.name, foreign.name], unlanded: [retained.name] });
	const guard = await harness(fixture, { overrides: world.overrides });
	await guard.run();
	await guard.shutdown();
	expect(world.removed).toEqual([leaked.name]);
	expect(world.removed).not.toContain(retained.name);
	expect(world.existing.has(leaked.name)).toBe(false);
	expect(world.existing.has(retained.name)).toBe(true);
	expect(world.existing.has(foreign.name)).toBe(true);
	expect(existsSync(stampFile(fixture, foreign))).toBe(true);
	expect(world.archived).toEqual([]);
	expect(world.order).toEqual([`remove:${leaked.name}`]);
	expect(existsSync(join(fixture.root, "archive", retained.name))).toBe(false);
	const written = receipts(fixture);
	expect(written).toHaveLength(2);
	expect(written.map((entry) => entry.instance).sort()).toEqual([leaked.instance, retained.instance].sort());
	expect(written.find((entry) => entry.instance === retained.instance)).toMatchObject({ removed: false, archived: false, code: "OWN_WORK_RETAINED", custody: { unlanded: [WIP] }, own_work_list: [{ name: retained.name, reason: "own-work-list", owner_instance: retained.instance, owner_pid: PID, last_author_seat: SEAT }] });
	const listed = listOwnWorkCheckouts(fixture.ownerRoot);
	expect(listed).toHaveLength(1);
	expect(listed[0]).toMatchObject({ name: retained.name, reason: "own-work-list", owner_instance: retained.instance, owner_pid: PID, last_author_seat: SEAT, ticket: "ompkit-4ssfue.6", lines_not_on_main: null, diff_paths: 1 });

	// Plant 2: an uncommitted-work lane end leaves the checkout in place with one own_work_list entry, no archive and no removal.
	const blockedFixture = await makeFixture();
	const blocked = stampAt(blockedFixture.ownerRoot, blockedFixture.repo, { index: 23, name: "own-blocked" });
	const blockedWorld = makeWorld(blockedFixture.root, { names: [blocked.name], unlanded: [blocked.name], archiveFail: [blocked.name] });
	const blockedGuard = await harness(blockedFixture, { overrides: blockedWorld.overrides });
	await blockedGuard.run();
	await blockedGuard.shutdown();
	expect(blockedWorld.removed).toEqual([]);
	expect(blockedWorld.archived).toEqual([]);
	expect(blockedWorld.order).toEqual([]);
	expect(blockedWorld.existing.has(blocked.name)).toBe(true);
	expect(blockedGuard.settlements.at(-1)?.kept).toContainEqual({ name: blocked.name, instance: blocked.instance, reason: "OWN_WORK_RETAINED" });
	expect(listOwnWorkCheckouts(blockedFixture.ownerRoot).filter((entry) => entry.name === blocked.name)).toHaveLength(1);
	expect(receipts(blockedFixture).find((entry) => entry.instance === blocked.instance)).toMatchObject({ removed: false, archived: false, code: "OWN_WORK_RETAINED" });

	// Plant 3: an active respawn keeps the stamped checkout and reports the pending state.
	const respawnFixture = await makeFixture();
	const kept = stampAt(respawnFixture.ownerRoot, respawnFixture.repo, { index: 24, name: "own-kept" });
	const respawnWorld = makeWorld(respawnFixture.root, { names: [kept.name] });
	plantRespawn(respawnFixture);
	const respawnGuard = await harness(respawnFixture, { overrides: respawnWorld.overrides });
	await respawnGuard.run();
	await respawnGuard.shutdown();
	expect(respawnWorld.removed).toEqual([]);
	expect(respawnGuard.released).toEqual([]);
	expect(respawnGuard.settlements.at(-1)?.state).toBe("skipped-respawn");
	expect(respawnGuard.settlements.at(-1)?.kept).toContainEqual({ name: kept.name, instance: kept.instance, reason: "CHECKOUT_RESPAWN_PENDING" });

	// Plant 4: a guard without the owner cap admits slot 9; the candidate refuses it with the oldest stamp's settle argv.
	const capFixture = await makeFixture();
	const seeds = Array.from({ length: 8 }, (_, index) => stampAt(capFixture.ownerRoot, capFixture.repo, {
		index: 30 + index, name: `cap-0${index}`, ageMs: (8 - index) * 1_000,
	}));
	const present = new Set(seeds.map((stamp) => stamp.name));
	const capGuard = await harness(capFixture, {
		listCheckouts: () => ({ rows: [...present].map((name) => ({ name, path: join(capFixture.root, "checkouts", name), source: capFixture.repo, dirty: false, created: new Date(NOW - 8_000).toISOString(), touched: new Date(NOW).toISOString(), session: null })) }),
	});
	await capGuard.run();
	const refusal = await capGuard.toolCall("ovnfs new --name over-cap");
	expect(refusal?.block).toBe(true);
	expect(refusal?.reason ?? "").toContain(`oldest: ${seeds[0]!.name}`);
	expect(refusal?.reason ?? "").toContain(`settle the oldest instance first: ${checkoutSettleArgv(seeds[0]!.name).join(" ")}`);
}, fixtureDeadlineS(60) * 1000);
