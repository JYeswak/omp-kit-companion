import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { normalizeStart } from "../kitlib/proc.ts";
import { checkoutOwnerRoot, readOwnerStamps, type CheckoutOwnerStampV1, type StampsRead } from "../checkout-owners.ts";
import { productionSettleDeps, settleCheckout, type CheckoutOwnerStamp, type OwnWorkEntry, type SettleDeps, type SettleOutcome } from "../checkout-settle.ts";
import { createScratch, defaultBudgetLedgerPath, defaultLiveness, defaultRunner, parseOwnerFile, readBudgetLedger, releaseScratch, resolveCheckoutRoot, type InspectDeps, type ScratchReleaseResult } from "../scratch.ts";

/**
 * The end of a session's own scratch dir (ompkit-774u.15). A seat dir is `bin=throwaway`, and its owner disposes
 * it at the act: when the session that recorded it ends, the dir is released into the throwaway bin (the reaper
 * deletes released dirs; the kit never deletes in-process). A respawn is not an end: respawn_seat writes a
 * pid-keyed respawn-intent marker before it signals the old omp, and the successor inherits the dir, so a marker
 * that matches this very process skips the release.
 */

/** Same file the chief skill's respawn_seat.py writes (INTENT_TTL_S there is 900; the row's own ttl_s is what counts). */
export function respawnIntentPath(pid: number, env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
	const state = env.XDG_STATE_HOME && env.XDG_STATE_HOME !== "" ? env.XDG_STATE_HOME : join(home, ".local", "state");
	return join(state, "omp-kit-orchestration", `respawn-intent.${pid}.json`);
}

const INTENT_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

/**
 * True only when this pid's marker exists, names this pid AND this process start (pid reuse cannot borrow it),
 * is of kind respawn, and is younger than its ttl_s. Unreadable, malformed or future-dated is false.
 */
export function respawnIntentActive(pid: number, start: string | null, path: string, nowMs: number = Date.now()): boolean {
	if (start === null || start === "") return false;
	let row: unknown;
	try {
		row = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return false;
	}
	if (typeof row !== "object" || row === null) return false;
	const { pid: rowPid, start: rowStart, at, ttl_s: ttl, kind } = row as Record<string, unknown>;
	if (kind !== "respawn" || rowPid !== pid || rowStart !== start) return false;
	if (typeof at !== "string" || typeof ttl !== "number") return false;
	const parts = INTENT_TIME.exec(at);
	if (parts === null) return false;
	const atMs = Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), Number(parts[4]), Number(parts[5]), Number(parts[6]));
	const ageMs = nowMs - atMs;
	return ageMs >= 0 && ageMs < ttl * 1000;
}

export interface SeatEndDeps {
	/** Start string of a pid as `ps -o lstart=` prints it; null when unreadable. */
	startOf(pid: number): string | null;
	release(dir: string, agent: string, session: string): ScratchReleaseResult;
	env?: Record<string, string | undefined>;
	home?: string;
	now?: number;
}

export interface SeatEndSeat { dir: string; agent: string | undefined; session: string | undefined }

export type SeatEndOutcome = "released" | "skipped-respawn" | "skipped-not-recorded" | "skipped-other-session" | `refused-${string}`;

/**
 * Dispose a session's own dir when that session ends. Only the session that recorded the seat (agent and session id)
 * ends it: a subagent's or an unrecorded session's end never touches the dir.
 */
export function endSeat(seat: SeatEndSeat, pid: number, endingSession: string | undefined, deps: SeatEndDeps): SeatEndOutcome {
	if (seat.agent === undefined || seat.session === undefined) return "skipped-not-recorded";
	if (endingSession !== seat.session) return "skipped-other-session";
	const path = respawnIntentPath(pid, deps.env, deps.home);
	if (respawnIntentActive(pid, deps.startOf(pid), path, deps.now)) return "skipped-respawn";
	const released = deps.release(seat.dir, seat.agent, seat.session);
	return released.ok ? "released" : `refused-${released.reason}`;
}

export interface SeatCheckoutSettlementOpts {
	env?: Record<string, string | undefined>;
	home?: string;
	now?: number;
	ownerRoot?: string;
	readStamps?: (root: string) => StampsRead;
	/** Test seam: overlay per-stamp settlement deps (list/diff/archive/remove/exists). */
	settleDeps?: (stamp: CheckoutOwnerStampV1) => Partial<SettleDeps>;
}

export interface SeatCheckoutSettlement {
	state: "settled" | "skipped-not-recorded" | "skipped-other-session" | "skipped-respawn" | "no-owned-stamps";
	settled: SettleOutcome[];
	kept: Array<{ name: string; instance: string; reason: string }>;
	own_work_list: OwnWorkEntry[];
}

/**
 * OVNFS-GUARD1: route a seat's ending session to the .4 settlement contract. Only stamps
 * owned by this exact seat and session are settled; foreign owners stay untouched, and an
 * active respawn intent keeps both the checkouts and the seat. Dirty, unlanded or unknown
 * own work is retained in place by settleCheckout under OWN_WORK_RETAINED with one
 * own_work_list entry and no archive or removal; only proven-clean checkouts are removed.
 */
export function settleSeatCheckouts(
	seat: { agent: string | undefined; session: string | undefined },
	pid: number,
	endingSession: string | undefined,
	deps: SeatEndDeps & SeatCheckoutSettlementOpts,
): SeatCheckoutSettlement {
	const skipped = (state: SeatCheckoutSettlement["state"]): SeatCheckoutSettlement => ({ state, settled: [], kept: [], own_work_list: [] });
	if (seat.agent === undefined || seat.session === undefined) return skipped("skipped-not-recorded");
	if (endingSession !== seat.session) return skipped("skipped-other-session");
	const home = deps.home ?? homedir();
	const env = deps.env ?? process.env;
	const ownerRoot = deps.ownerRoot ?? checkoutOwnerRoot({ home, xdgStateHome: env.XDG_STATE_HOME });
	const read = (deps.readStamps ?? readOwnerStamps)(ownerRoot);
	const own = read.stamps.filter((stamp) => stamp.seat === seat.agent && stamp.session === seat.session);
	if (own.length === 0) return skipped("no-owned-stamps");
	const now = deps.now ?? Date.now();
	const path = respawnIntentPath(pid, env, home);
	if (respawnIntentActive(pid, deps.startOf(pid), path, now)) {
		return { state: "skipped-respawn", settled: [], kept: own.map((stamp) => ({ name: stamp.name, instance: stamp.instance, reason: "CHECKOUT_RESPAWN_PENDING" })), own_work_list: [] };
	}
	const settled: SettleOutcome[] = [];
	const kept: SeatCheckoutSettlement["kept"] = [];
	const ownWorkList: OwnWorkEntry[] = [];
	for (const stamp of own) {
		const base = productionSettleDeps({ cwd: stamp.source, home, xdgStateHome: env.XDG_STATE_HOME });
		const respawnIntent = (candidate: CheckoutOwnerStamp): boolean => {
			const stampPid = typeof candidate.pid === "number" && candidate.pid > 1 ? candidate.pid : pid;
			const stampStart = typeof candidate.process_start === "string" && candidate.process_start !== ""
				? candidate.process_start : deps.startOf(stampPid);
			return respawnIntentActive(stampPid, stampStart, respawnIntentPath(stampPid, env, home), now);
		};
		const childLiveness = (candidate: CheckoutOwnerStamp): "live" | "dead" | "unknown" => {
			const candidatePid = typeof candidate.pid === "number" && candidate.pid > 1 ? candidate.pid : null;
			if (candidatePid === null || candidatePid === pid) return "dead";
			let start: string | null;
			try { start = deps.startOf(candidatePid); } catch { start = null; }
			if (start === null || start === "") return "unknown";
			const expected = typeof candidate.process_start === "string" ? candidate.process_start : "";
			if (expected === "") return "unknown";
			return normalizeStart(start) === normalizeStart(expected) ? "live" : "dead";
		};
		const ownStamp = (candidate: CheckoutOwnerStamp): boolean => candidate.session === seat.session && candidate.seat === seat.agent;
		const ownerLive = (candidate: CheckoutOwnerStamp): boolean => {
			if (ownStamp(candidate)) return childLiveness(candidate) === "live";
			return base.ownerLive?.(candidate) ?? false;
		};
		const ownerVerdict = (candidate: CheckoutOwnerStamp, nowMs: number) => {
			if (ownStamp(candidate)) return childLiveness(candidate);
			return base.ownerVerdict?.(candidate, nowMs) ?? "unknown" as const;
		};
		const settleDeps: SettleDeps = {
			...base,
			ownerRoot,
			respawnIntent,
			ownerLive,
			ownerVerdict,
			...(deps.settleDeps?.(stamp) ?? {}),
		};
		const outcome = settleCheckout({ name: stamp.name, instance: stamp.instance, result: "abandoned", session: seat.session, deps: settleDeps });
		if (outcome.ok) settled.push(outcome);
		else {
			kept.push({ name: stamp.name, instance: stamp.instance, reason: outcome.code });
			ownWorkList.push(...outcome.own_work_list);
		}
	}
	return { state: "settled", settled, kept, own_work_list: ownWorkList };
}

/** Real dependencies: ps for the start string, and the kit's own release with the seat identity the extension already knows. */
export function liveSeatEndDeps(home: string = homedir()): SeatEndDeps {
	const liveness = defaultLiveness();
	return {
		startOf: pid => liveness.processStart(pid),
		release: (dir, agent, session) => releaseScratch(dir, home, { liveness, run: defaultRunner,
			callerSeat: () => ({ agent, sessions: [session], main: session }) }, { bin: "throwaway" }),
		home,
	};
}

/** The seat dir label: `<repo>/var/agent-tmp/omp.<pid>`, the same spelling the guard always used. */
export const SEAT_SCRATCH_LABEL = "omp";

/** Test seam for the seat-dir creation; everything live unless a test plants a ledger or clock. */
export interface SeatScratchOpts { ledgerPath?: string; now?: number }

/** Either the owned seat dir, or the refusal reason that keeps today's blocks byte-identical. */
export type SeatScratchResult = { dir: string } | { refuse: string };

/** Allocate under the seat identified at startup, or under the PID for an unseated session. */
export function createSeatScratch(repo: string, opts: SeatScratchOpts = {},
	identity?: { agent: string; session: string }): SeatScratchResult {
	const liveness = defaultLiveness();
	const deps: InspectDeps = { liveness, run: defaultRunner,
		callerSeat: () => identity
			? { agent: identity.agent, sessions: [identity.session], main: identity.session }
			: { agent: null, sessions: [], main: null },
		...(opts.now !== undefined ? { now: opts.now } : {}) };
	const ledgerPath = opts.ledgerPath ?? defaultBudgetLedgerPath();
	const created = createScratch(SEAT_SCRATCH_LABEL, repo, deps, { bin: "throwaway" }, false, ledgerPath);
	if (created.ok) return { dir: created.dir };
	if (created.reason !== "directory-create-failed") return { refuse: created.reason };
	// Same-process re-init: the dir is already ours when its owner names this incarnation. Inside an ovnfs checkout
	// createScratch made it under the checkout's canonical source repository, so that is where it is looked for.
	const located = resolveCheckoutRoot(resolve(repo));
	const owning = located.kind === "checkout" ? located.source : resolve(repo);
	const dir = join(owning, "var", "agent-tmp", `${SEAT_SCRATCH_LABEL}.${process.pid}`);
	let text: string;
	try { text = readFileSync(join(dir, ".owner"), "utf8"); }
	catch { return { refuse: created.reason }; }
	const owner = parseOwnerFile(text);
	const start = liveness.processStart(process.pid);
	const budget = readBudgetLedger(ledgerPath)?.dirs[dir];
	if (owner === null || owner.pid !== process.pid || owner.processStart === null || start === null
		|| normalizeStart(owner.processStart) !== normalizeStart(start)
		|| owner.agent !== (identity?.agent ?? null) || owner.session !== (identity?.session ?? null)
		|| !budget || budget.released || budget.agent !== (identity?.agent ?? `pid:${process.pid}`)) {
		return { refuse: created.reason };
	}
	return { dir };
}
