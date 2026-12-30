// Seat-facing reservation verbs on the Board adapter (bead ompkit-tnqyr.3).
import { closeSync, constants, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { runSync } from "./kitlib/run.ts";
import { BoardReservations, ReservationReleaseUnverified, resolveBoardScope } from "./fleet-guard/board-reservations.ts";
import { beadOfReason } from "./fleet-guard/bead-holds.ts";
import type { Hold } from "./fleet-guard/board-reservations.ts";
import { staleHolds, type EndedHold } from "./fleet-guard/reservation-owner.ts";
import { storedSessionSeatName } from "../extensions/kit-seat-identity.ts";
import { resolveSeatNameFromSessionFileSync } from "./seat-from-session.ts";

export interface ReservationRequest {
	verb: "reserve" | "release" | "reservations";
	globs: string[];
	project?: string;
	reason?: string;
	ttl?: number;
	checkStaged?: boolean;
	/** `--create`: the caller creates these paths; record `created: true` and write nothing. */
	create?: boolean;
	holder?: string;
	/** `--stale MINUTES`: also list every open hold older than this. `true` is the flag with no value. */
	stale?: string | true;
	/** Environment to read the acting identity from; defaults to this process. */
	env?: Record<string, string | undefined>;
}

interface SessionHead { id: string | null; parentSession: string | null; continuationOf: string | null }
const SESSION_HEAD_BYTES = 8192;
const TIMESTAMP_SESSION_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[A-Za-z0-9._-]+\.jsonl$/;
const BOOLEAN_SUBAGENT = /^(?:1|true|yes|on)$/i;
const OFF_SUBAGENT = /^(?:0|false|no|off)$/i;

/** The session file's `type: session` header fields, from a bounded head read; null when absent or unreadable. */
function readSessionHead(path: string | undefined): SessionHead | null {
	if (!path || !isAbsolute(path)) return null;
	let fd: number | null = null;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		const bytes = Buffer.alloc(SESSION_HEAD_BYTES);
		const text = bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0)).toString("utf8");
		for (const line of text.split("\n")) {
			if (!line) continue;
			let record: unknown;
			try { record = JSON.parse(line); } catch { continue; }
			if (typeof record !== "object" || record === null) continue;
			const row = record as Record<string, unknown>;
			if (row.type !== "session") continue;
			const field = (key: string) => typeof row[key] === "string" && (row[key] as string).trim() !== "" ? (row[key] as string).trim() : null;
			return { id: field("id"), parentSession: field("parentSession"), continuationOf: field("continuationOf") };
		}
	} catch { /* unreadable session file carries no lineage marker */ }
	finally {
		if (fd !== null) { try { closeSync(fd); } catch { /* already closed */ } }
	}
	return null;
}

function safeTaskName(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const name = raw.trim().slice(0, 64).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	return name === "" ? null : name;
}

function storedSeatNameOf(env: Record<string, string | undefined>, sessionFile: string): string {
	const head = readSessionHead(sessionFile);
	return storedSessionSeatName({ ...env, PI_SESSION_FILE: sessionFile, PI_SESSION_ID: head?.id ?? "" }) ?? "";
}

export interface SubagentActor { parent: string; task: string; holder: string }

/**
 * SUBAGENTIDENT1: an OMP task subagent runs in-process under its parent seat's inherited AGENT_NAME, so the CLI
 * gives it its own `<parent>/<task>` identity. A caller is marked by `PI_SUBAGENT` or by the task-session lineage
 * omp writes: PI_SESSION_FILE's header names the parent session file, and the task transcript sits in the parent's
 * artifacts directory (or is not a timestamped seat session file). The parent seat's own holds stay its own.
 */
export function subagentActor(env: Record<string, string | undefined> = process.env): SubagentActor | null {
	const marker = env.PI_SUBAGENT?.trim() ?? "";
	const marked = marker !== "" && !OFF_SUBAGENT.test(marker);
	const sessionFile = env.PI_SESSION_FILE?.trim();
	const file = sessionFile && isAbsolute(sessionFile) ? sessionFile : undefined;
	const head = readSessionHead(file);
	const lineageParent = head?.parentSession && isAbsolute(head.parentSession) && head.parentSession.endsWith(".jsonl") ? head.parentSession : null;
	const lineage = head !== null && head.continuationOf === null && lineageParent !== null && file !== undefined
		&& (resolve(dirname(file)) === resolve(lineageParent.slice(0, -".jsonl".length)) || !TIMESTAMP_SESSION_FILE.test(basename(file)));
	if (!marked && !lineage) return null;
	let parent = env.AGENT_NAME?.trim() ?? "";
	if (!parent && lineageParent !== null) parent = storedSeatNameOf(env, lineageParent);
	if (!parent && lineageParent === null) parent = storedSessionSeatName(env) ?? "";
	let task = marked && !BOOLEAN_SUBAGENT.test(marker) ? safeTaskName(marker) : null;
	if (task === null && file) task = safeTaskName(basename(file).replace(/\.jsonl$/, ""));
	if (task === null && head?.id) task = safeTaskName(head.id);
	if (task === null && env.PI_SESSION_ID) task = safeTaskName(env.PI_SESSION_ID);
	if (task === null) task = "subagent";
	return parent === "" ? { parent, task, holder: "" } : { parent, task, holder: `${parent}/${task}` };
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
	const env = req.env ?? process.env;
	const actor = subagentActor(env);
	const needHolder = req.verb !== "reservations" || req.checkStaged;
	let holder: string;
	if (actor) {
		if (needHolder && !actor.holder) {
			return { code: 1, data: { overall: "REFUSED" }, error: { code: "SUBAGENT_PARENT_UNKNOWN", message: "A task subagent is marked but its parent seat name cannot be read", remediation: "Run from a seat with AGENT_NAME set; nothing was changed." } };
		}
		const requested = req.holder?.trim();
		if (needHolder && requested !== undefined && requested.toLowerCase() !== actor.holder.toLowerCase()) {
			return { code: 1, data: { overall: "REFUSED" }, error: { code: "SUBAGENT_HOLDER_REFUSED", message: `A task subagent acts only as ${actor.holder}, never as ${requested}`, remediation: `Let the parent seat ${actor.parent} run the command itself, or act as ${actor.holder}; nothing was changed.` } };
		}
		holder = actor.holder;
	} else if (req.holder !== undefined) {
		holder = req.holder;
	} else {
		const explicit = env.AGENT_NAME?.trim() || "";
		if (explicit !== "") holder = explicit;
		else if (req.checkStaged) holder = resolveSeatNameFromSessionFileSync({ env })?.name ?? storedSessionSeatName(env) ?? "";
		else holder = storedSessionSeatName(env) || "";
	}
	const root = projectRoot(req.project);
	if (needHolder && !holder) {
		const remediation = req.checkStaged
			? "Name the holder with --holder or AGENT_NAME, or commit from a live OMP session whose session file is uniquely bound to a Tern pane with a seat identity; nothing was changed."
			: "Run from a seat with AGENT_NAME set; nothing was changed.";
		return { code: 1, data: { overall: "REFUSED" }, error: { code: "AGENT_NAME_REQUIRED", message: "AGENT_NAME names the holder", remediation } };
	}
	if (req.verb === "reserve" && !req.reason) return { code: 1, data: { overall: "REFUSED" }, error: { code: "REASON_REQUIRED", message: "reserve needs --reason BEAD", remediation: "Pass --reason with the bead id; nothing was reserved." } };
	let channel: string | null = null;
	try {
		const project = await resolveBoardScope(root);
		channel = project.channel;
		if (req.verb === "reserve") {
			const grant = await board.reserve(project, holder, req.globs, req.ttl ?? 3600, req.reason, { create: req.create === true });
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
			const verdicts = await board.checkMany(project, actor ? [holder, actor.parent] : holder, paths);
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
