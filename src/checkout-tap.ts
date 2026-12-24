/**
 * checkout-tap: helper `ovnfs new` on the live state and mount uses the one schema-1 owner
 * ledger (`<state>/omp-kit/ovnfs-owner/stamps`, the exact reader used by checkout-broker,
 * the reaper and the pipeline). It checks the per-seat cap over LIVE stamps only and warns
 * (dead stamps are counted separately); it then stamps the owner after creation. It never
 * writes a second tap record, never removes or clears a checkout, and never sweeps.
 */
import { basename, isAbsolute, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import {
	CHECKOUT_OWNER_CAP, OWNER_BEAD_PATTERN, OWNER_DEFAULT_LEASE_MS, OWNER_SEAT_PATTERN, OWNER_SESSION_PATTERN,
	activeStampsForSeat, buildOwnerStamp, checkoutOwnerRoot, instanceId, ownerStampPath, readOwnerStamps,
	writeOwnerStamp, type CheckoutOwnerStampV1,
} from "./checkout-owners.ts";
import { ownerVerdictOf } from "./checkout-settle.ts";
import { incarnationSync } from "./kitlib/proc.ts";
import { OVNFS_NAME_PATTERN } from "./ovnfs-checkouts.ts";
import { serviceHome } from "./service.ts";

export const TAP_DEFAULT_PURPOSE = "verify" as const;
export const TAP_OWNER_LEASE_MS = OWNER_DEFAULT_LEASE_MS;
export const __testing = { skipCap: false, countDeadAsLive: false, skipStamp: false, omitTicket: false, skipUnreadableStart: false };

export type TapOwner = { seat: string; session: string | null; ticket: string | null; pid: number; process_start: string; owner_state: "known" | "unknown" };
export type TapResult<T> = ({ ok: true } & T) | { ok: false; code: string; message: string; data?: Record<string, unknown> };
export type TapCapResult = { owner: TapOwner; live: number; dead: number; unknown: number; cap: number; warning: string | null };
export const tapCommandData = {
	type: "object", required: ["overall"],
	properties: { overall: { enum: ["OK", "FINDINGS", "NOT_RUN"] }, result: {} },
} as const;

function ownerRoot(home: string, xdgStateHome?: string): string {
	return checkoutOwnerRoot({ home, ...(xdgStateHome === undefined ? {} : { xdgStateHome }) });
}

export function ownerFromEnv(env: NodeJS.ProcessEnv, options: { pid?: number; processStart?: string; parentPid?: number } = {}): TapOwner {
	const rawSeat = (env.AGENT_NAME ?? env.OMP_PROFILE ?? "").trim();
	const seat = rawSeat !== "" && OWNER_SEAT_PATTERN.test(rawSeat) ? rawSeat : "unknown";
	const rawSession = (env.PI_SESSION_ID ?? env.OMP_BASH_SESSION?.split("@", 1)[0] ?? "").trim();
	const session = rawSession !== "" && OWNER_SESSION_PATTERN.test(rawSession) ? rawSession : null;
	const rawTicket = (env.OMP_KIT_TICKET ?? env.OMP_KIT_BEAD ?? env.BEAD ?? env.TICKET ?? env.PI_TOOL_CALL_ID ?? "").trim();
	const ticket = rawTicket === "" ? null : rawTicket.slice(0, 128);
	const sessionPid = env.OMP_BASH_SESSION?.split("@").slice(1).join("@") ?? "";
	const envPid = Number.parseInt(env.PI_TERMINAL_OWNER_PID ?? sessionPid, 10);
	const pid = options.pid ?? (Number.isInteger(envPid) && envPid > 1 ? envPid : (options.parentPid ?? process.ppid));
	let start = options.processStart;
	if (start === undefined) {
		try { start = incarnationSync(pid)?.start ?? ""; } catch { start = ""; }
	}
	const unreadable = start.trim() === "" || start.trim() === "unknown";
	if (unreadable && __testing.skipUnreadableStart) start = "";
	else if (unreadable) start = "unknown";
	return { seat, session, ticket, pid, process_start: start, owner_state: unreadable ? "unknown" : "known" };
}

function capStatus(root: string, owner: TapOwner, now: number): TapCapResult {
	const stamps = activeStampsForSeat(readOwnerStamps(root).stamps, owner.seat);
	let live = 0;
	let dead = 0;
	let unknown = 0;
	let oldestLive: CheckoutOwnerStampV1 | null = null;
	for (const stamp of stamps) {
		if (stamp.process_start.trim() === "unknown") { unknown++; continue; }
		const verdict = ownerVerdictOf(stamp, now);
		if (verdict === "live") { live++; if (oldestLive === null) oldestLive = stamp; }
		else if (verdict === "dead" || verdict === "expired") dead++;
		else unknown++;
	}
	const countedLive = live + (__testing.countDeadAsLive ? dead : 0);
	const warning = !__testing.skipCap && countedLive >= CHECKOUT_OWNER_CAP
		? `Seat ${owner.seat} has ${countedLive} live stamped checkouts (cap ${CHECKOUT_OWNER_CAP}); ${dead} dead and ${unknown} unknown are counted separately; cap is warning-only for one day before gating${oldestLive === null ? "" : `; oldest live is ${oldestLive.name}`}.`
		: null;
	return { owner, live, dead, unknown, cap: CHECKOUT_OWNER_CAP, warning };
}

/** Check only the LIVE schema-1 stamps for this owner seat; dead stamps are counted separately. Warning only. */
export function tapBegin(input: {
	home: string; xdgStateHome?: string; env: NodeJS.ProcessEnv; now?: number; pid?: number; processStart?: string; parentPid?: number;
}): TapResult<TapCapResult> {
	let root: string;
	try { root = ownerRoot(input.home, input.xdgStateHome); }
	catch (error) { return { ok: false, code: "TAP_STATE_UNAVAILABLE", message: error instanceof Error ? error.message : "owner state root is unavailable" }; }
	const owner = ownerFromEnv(input.env, {
		...(input.pid === undefined ? {} : { pid: input.pid }),
		...(input.processStart === undefined ? {} : { processStart: input.processStart }),
		...(input.parentPid === undefined ? {} : { parentPid: input.parentPid }),
	});
	return { ok: true, ...capStatus(root, owner, input.now ?? Date.now()) };
}

function parseNewOutput(output: string): { path: string | null; name: string | null } {
	const text = output.trim();
	if (text === "") return { path: null, name: null };
	if (text.startsWith("{")) {
		try {
			const found = findCheckoutObject(JSON.parse(text) as unknown);
			if (found) return { path: found.path ?? null, name: found.name ?? null };
		} catch { /* fall through to the plain path line */ }
	}
	const last = text.split("\n").map(line => line.trim()).filter(Boolean).pop() ?? "";
	if (last.startsWith("/")) return { path: last, name: basename(last) };
	return { path: null, name: OVNFS_NAME_PATTERN.test(last) ? last : null };
}
function findCheckoutObject(value: unknown): { path?: string; name?: string } | null {
	if (Array.isArray(value)) {
		for (const item of value) { const found = findCheckoutObject(item); if (found) return found; }
		return null;
	}
	if (value === null || typeof value !== "object") return null;
	const rec = value as Record<string, unknown>;
	if (typeof rec.path === "string" && isAbsolute(rec.path)) return { path: rec.path, ...(typeof rec.name === "string" ? { name: rec.name } : {}) };
	for (const item of Object.values(rec)) { const found = findCheckoutObject(item); if (found) return found; }
	return null;
}

/** Stamp the created helper checkout in the existing schema-1 owner ledger. No removal ever. */
export function tapBind(input: {
	home: string; xdgStateHome?: string; env: NodeJS.ProcessEnv; cwd: string; output?: string; name?: string | null;
	now?: number; pid?: number; processStart?: string; parentPid?: number;
}): TapResult<{ stamp: CheckoutOwnerStampV1; owner: TapOwner; path: string | null; live: number; dead: number; unknown: number; warning: string | null; owner_state: "known" | "unknown"; warnings: string[] }> {
	let root: string;
	try { root = ownerRoot(input.home, input.xdgStateHome); }
	catch (error) { return { ok: false, code: "TAP_STATE_UNAVAILABLE", message: error instanceof Error ? error.message : "owner state root is unavailable" }; }
	const parsed = parseNewOutput(input.output ?? "");
	const wantedName = parsed.name ?? (typeof input.name === "string" && input.name !== "" ? input.name : null);
	if (wantedName === null || !OVNFS_NAME_PATTERN.test(wantedName)) {
		return { ok: false, code: "TAP_NAME_UNRESOLVED", message: "could not resolve the created checkout name from ovnfs new output" };
	}
	const owner = ownerFromEnv(input.env, {
		...(input.pid === undefined ? {} : { pid: input.pid }),
		...(input.processStart === undefined ? {} : { processStart: input.processStart }),
		...(input.parentPid === undefined ? {} : { parentPid: input.parentPid }),
	});
	const source = resolve(input.cwd);
	const rawTicket = !__testing.omitTicket && owner.ticket !== null ? owner.ticket.slice(0, 64) : "";
	const bead = OWNER_BEAD_PATTERN.test(rawTicket) ? rawTicket : "unknown";
	const nowMs = input.now ?? Date.now();
	const cap = capStatus(root, owner, nowMs);
	const baseStamp = buildOwnerStamp({
		instance: instanceId(), name: wantedName, source, base: null, seat: owner.seat, session: owner.session,
		pid: owner.pid, process_start: owner.process_start, bead, purpose: TAP_DEFAULT_PURPOSE, nowMs, leaseMs: TAP_OWNER_LEASE_MS,
	});
	const stamp = owner.owner_state === "unknown" ? { ...baseStamp, owner_state: "unknown" as const } : baseStamp;
	if (!__testing.skipStamp) {
		try { writeOwnerStamp(root, stamp); }
		catch (error) {
			return { ok: false, code: "TAP_STAMP_FAILED", message: `owner stamp could not be written; checkout retained: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}` };
		}
	}
	const warnings: string[] = [];
	if (cap.warning !== null) warnings.push(cap.warning);
	if (owner.owner_state === "unknown") warnings.push(`Owner unknown: process start for pid ${owner.pid} was unreadable; checkout stamped as owner unknown.`);
	return { ok: true, stamp, owner, path: parsed.path, live: cap.live, dead: cap.dead, unknown: cap.unknown, warning: cap.warning, owner_state: owner.owner_state, warnings };
}

export async function tapCommand(request: ParsedCommand): Promise<CliResult> {
	const action = request.flags.get("--action");
	let home: string;
	try { home = serviceHome(); } catch {
		return { code: 3, data: { overall: "NOT_RUN" }, errors: [{ code: "HOME_UNAVAILABLE", message: "checkout tap needs an absolute HOME", remediation: "Run with an absolute HOME; no checkout was changed." }], verification: "NOT_RUN" };
	}
	const xdg = process.env.XDG_STATE_HOME;
	const xdgOpt = xdg === undefined ? {} : { xdgStateHome: xdg };
	const cwdFlag = request.flags.get("--cwd");
	const cwd = typeof cwdFlag === "string" && cwdFlag !== "" ? resolve(cwdFlag) : process.cwd();
	if (action === "begin") {
		const result = tapBegin({ home, ...xdgOpt, env: process.env });
		if (!result.ok) return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: result.code, message: result.message, remediation: "Repair the owner state directory; no checkout was created." }], verification: "NOT_RUN" };
		return {
			code: 0,
			data: { overall: "OK", result: { owner: result.owner, live: result.live, dead: result.dead, unknown: result.unknown, cap: result.cap, warning: result.warning } },
			warnings: result.warning === null ? [] : [result.warning],
			verification: "PERFORMED",
		};
	}
	if (action === "bind") {
		const outputFlag = request.flags.get("--output");
		const nameFlag = request.flags.get("--name");
		const result = tapBind({
			home, ...xdgOpt, env: process.env, cwd,
			...(typeof outputFlag === "string" ? { output: outputFlag } : {}),
			...(typeof nameFlag === "string" ? { name: nameFlag } : {}),
		});
		if (!result.ok) {
			return {
				code: 1, data: { overall: "FINDINGS", result: { bound: false, code: result.code, ...(result.data ?? {}) } },
				errors: [{ code: result.code, message: result.message, remediation: "The checkout was not removed; repair the owner state and retry the stamp." }], verification: "UNVERIFIED",
			};
		}
		return {
			code: 0,
			data: { overall: "OK", result: { bound: true, name: result.stamp.name, instance: result.stamp.instance, stamp_path: ownerStampPath(ownerRoot(home, xdg), result.stamp.instance), live: result.live, dead: result.dead, unknown: result.unknown, warning: result.warning, owner_state: result.owner_state } },
			warnings: result.warnings,
			verification: "PERFORMED",
		};
	}
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "TAP_ACTION_INVALID", message: `Unknown checkout tap action: ${String(action)}`, remediation: "Pass --action begin|bind; checkout tap never removes or clears a checkout." }], verification: "NOT_RUN" };
}
