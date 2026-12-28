// Seat-facing reservation verbs on the Board adapter (bead ompkit-tnqyr.3).
import { realpathSync } from "node:fs";
import { runSync } from "./kitlib/run.ts";
import { BoardReservations, ReservationReleaseUnverified, resolveBoardScope } from "./fleet-guard/board-reservations.ts";
import { beadOfReason } from "./fleet-guard/bead-holds.ts";
import type { Hold } from "./fleet-guard/board-reservations.ts";
import { staleHolds, type EndedHold } from "./fleet-guard/reservation-owner.ts";
import { storedSessionSeatName } from "../extensions/kit-seat-identity.ts";

export interface ReservationRequest {
	verb: "reserve" | "release" | "reservations";
	globs: string[];
	project?: string;
	reason?: string;
	ttl?: number;
	checkStaged?: boolean;
	holder?: string;
	/** `--stale MINUTES`: also list every open hold older than this. `true` is the flag with no value. */
	stale?: string | true;
}

/** A `--stale` limit: undefined when absent, null when it is not a whole number of minutes, else the limit. */
function staleLimit(raw: string | true | undefined): number | null | undefined {
	if (raw === undefined) return undefined;
	if (typeof raw !== "string" || !/^[0-9]+$/.test(raw)) return null;
	return Number(raw);
}

export interface ReservationOutcome {
	code: number;
	data: Record<string, unknown>;
	error?: { code: string; message: string; remediation: string };
}

/** Seats reach one checkout through several spellings (symlinks); the channel keys on the real path. */
function realpathOr(path: string): string {
	try { return realpathSync(path); } catch { return path; }
}

function projectRoot(project: string | undefined): string {
	if (project) return realpathOr(project);
	const r = runSync(["git", "rev-parse", "--show-toplevel"], { cwd: process.cwd(), deadline_s: 10 });
	return realpathOr(r.rc === 0 ? new TextDecoder().decode(r.stdout).trim() : process.cwd());
}

function stagedPaths(root: string): string[] {
	const r = runSync(["git", "-C", root, "diff", "--cached", "--name-only", "--diff-filter=ACMRTD"], { cwd: root, deadline_s: 30 });
	if (r.rc !== 0) throw new Error("cannot list staged paths");
	return new TextDecoder().decode(r.stdout).split("\n").map((p) => p.trim()).filter(Boolean);
}

/** RESERVELITE1: an ovnfs checkout is an isolated worker copy; a foreign hold there is a notice, not custody. */
function isOvnfsCheckout(root: string): boolean {
	const r = runSync(["git", "-C", root, "config", "--local", "--get", "ovnfs.checkout"], { cwd: root, deadline_s: 10 });
	return r.rc === 0 && new TextDecoder().decode(r.stdout).trim() !== "";
}

export async function runReservation(req: ReservationRequest, board: BoardReservations = new BoardReservations()): Promise<ReservationOutcome> {
	const holder = req.holder ?? (process.env.AGENT_NAME?.trim() || storedSessionSeatName(process.env) || "");
	const root = projectRoot(req.project);
	const needHolder = req.verb !== "reservations" || req.checkStaged;
	if (needHolder && !holder) {
		return { code: 1, data: { overall: "REFUSED" }, error: { code: "AGENT_NAME_REQUIRED", message: "AGENT_NAME names the holder", remediation: "Run from a seat with AGENT_NAME set; nothing was changed." } };
	}
	if (req.verb === "reserve" && !req.reason) return { code: 1, data: { overall: "REFUSED" }, error: { code: "REASON_REQUIRED", message: "reserve needs --reason BEAD", remediation: "Pass --reason with the bead id; nothing was reserved." } };
	let channel: string | null = null;
	try {
		const project = await resolveBoardScope(root);
		channel = project.channel;
		if (req.verb === "reserve") {
			const grant = await board.reserve(project, holder, req.globs, req.ttl ?? 3600, req.reason);
			const refused = grant.conflicts.length > 0 && grant.granted.length < req.globs.length;
			return { code: refused ? 1 : 0, data: { overall: refused ? "REFUSED" : "CHANGED", channel, granted: grant.granted, conflicts: grant.conflicts },
				...(refused ? { error: { code: "RESERVATION_CONFLICT", message: grant.conflicts.map((h) => `${h.path} is held by ${h.holder}${h.bead ? ` (bead ${h.bead})` : ""}`).join("; "), remediation: "Wait, or ask the holder to release; granted paths (if any) stay held until released." } } : {}) };
		}
		if (req.verb === "release") {
			// WIPLIMIT1: `release --reason BEAD` completes only that bead's holds; without a bead reason
			// every hold in scope is released, exactly as before.
			const released = await board.release(project, holder, req.globs, req.reason === undefined ? "" : beadOfReason(req.reason));
			return { code: 0, data: { overall: released > 0 ? "CHANGED" : "UNCHANGED", channel, released } };
		}
		if (req.checkStaged) {
			const refused: Array<{ path: string; holders: string[] }> = [];
			const contacts = new Set<string>();
			const paths = stagedPaths(root);
			const verdicts = await board.checkMany(project, holder, paths);
			for (const [index, path] of paths.entries()) {
				const conflicts = verdicts[index]!.conflicts;
				for (const conflict of conflicts) contacts.add(conflict.holder);
				if (conflicts.length) refused.push({ path, holders: [...new Set(conflicts.map((h: Hold) => h.holder + (h.bead ? ` (bead ${h.bead})` : "")))] });
			}
			if (refused.length && isOvnfsCheckout(root)) {
				const holders = [...contacts];
				const who = holders.join(", ");
				const notice = `${who} ${holders.length > 1 ? "are" : "is"} also working on it, commit proceeds: ${refused.map((row) => row.path).join(", ")}`;
				process.stderr.write(`${notice}\n`);
				return { code: 0, data: { overall: "OK", channel, notices: refused, notice } };
			}
			return { code: refused.length ? 1 : 0, data: { overall: refused.length ? "REFUSED" : "OK", channel, refused },
				...(refused.length ? { error: { code: "RESERVED_BY_OTHER", message: refused.map((r) => `${r.path} held by ${r.holders.join(", ")}`).join("; "), remediation: "Unstage those paths or wait for the holder to release." } } : {}) };
		}
		const limit = staleLimit(req.stale);
		if (limit === null) return { code: 1, data: { overall: "REFUSED" }, error: {
			code: "STALE_LIMIT_INVALID", message: "--stale takes a whole number of minutes", remediation: "Pass --stale MINUTES (0 or more); nothing was listed." } };
		if (limit !== undefined && req.checkStaged) return { code: 1, data: { overall: "REFUSED" }, error: {
			code: "STALE_LIMIT_INVALID", message: "--stale lists open holds and cannot combine with --check-staged", remediation: "Run them as two commands." } };
		const ended: EndedHold[] = [];
		const holds = await board.attestedOpen(project, ended);
		// A keyed project (the shared scratch channel) reports only its own ended holds.
		const mine = project.key === undefined ? ended : ended.filter((row) => row.path.startsWith(project.key + "/"));
		const stale = limit === undefined ? undefined : staleHolds(holds, Date.now(), limit);
		return { code: 0, data: { overall: "OK", channel, holds,
			...(mine.length ? { ended: mine } : {}), ...(stale === undefined ? {} : { stale_limit_minutes: limit, stale }) } };
	} catch (error) {
		if (error instanceof ReservationReleaseUnverified) {
			return { code: 1, data: { overall: "UNVERIFIED", channel, confirmed_released: error.confirmedReleased }, error: {
				code: "BOARD_RESERVATION_UNRESOLVED", message: error.message,
				remediation: "Read the exact native task and current claim before retrying. Do not assume an unresolved hold is absent.",
			} };
		}
		return { code: 1, data: { overall: "UNVERIFIED", channel, snapshot_age_s: channel === null ? null : board.snapshotAgeS(channel) }, error: { code: "BOARD_UNAVAILABLE", message: String(error), remediation: "Check the Board server (BOARD_URL) and, in a checkout, its source project mapping." } };
	}
}
