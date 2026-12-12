// Seat-facing reservation verbs on the Board adapter (bead ompkit-tnqyr.3).
import { realpathSync } from "node:fs";
import { runSync } from "./kitlib/run.ts";
import { BoardReservations, ReservationReleaseUnverified, resolveBoardScope } from "./fleet-guard/board-reservations.ts";
import type { Hold } from "./fleet-guard/board-reservations.ts";

export interface ReservationRequest {
	verb: "reserve" | "release" | "reservations";
	globs: string[];
	project?: string;
	reason?: string;
	ttl?: number;
	checkStaged?: boolean;
	paths?: readonly string[];
	holder?: string;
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

export async function runReservation(req: ReservationRequest, board: BoardReservations = new BoardReservations()): Promise<ReservationOutcome> {
	const holder = req.holder ?? process.env.AGENT_NAME ?? "";
	const root = projectRoot(req.project);
	if (req.paths?.length && req.checkStaged) {
		return { code: 1, data: { overall: "REFUSED" }, error: { code: "PATH_AND_STAGED", message: "--path judges named paths; --check-staged judges the index", remediation: "Pass one of --path or --check-staged; nothing was read." } };
	}
	const needHolder = req.verb !== "reservations" || req.checkStaged || Boolean(req.paths?.length);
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
				...(refused ? { error: { code: "RESERVATION_CONFLICT", message: `held by ${[...new Set(grant.conflicts.map((h) => h.holder))].join(", ")}`, remediation: "Wait, or ask the holder to release; granted paths (if any) stay held until released." } } : {}) };
		}
		if (req.verb === "release") {
			const released = await board.release(project, holder, req.globs);
			return { code: 0, data: { overall: released > 0 ? "CHANGED" : "UNCHANGED", channel, released } };
		}
		if (req.paths?.length) {
			const verdicts = await board.checkMany(project, holder, req.paths);
			const rows = req.paths.map((path, index) => {
				const verdict = verdicts[index]!;
				return { path, covered: verdict.covered, conflicts: verdict.conflicts.map((hold) => ({ id: hold.id, holder: hold.holder, path: hold.path, exclusive: hold.exclusive, until: new Date(hold.until).toISOString() })) };
			});
			return { code: 0, data: { overall: "OK", channel, verdicts: rows } };
		}
		if (req.checkStaged) {
			const refused: Array<{ path: string; holders: string[] }> = [];
			const paths = stagedPaths(root);
			const verdicts = await board.checkMany(project, holder, paths);
			for (const [index, path] of paths.entries()) {
				const conflicts = verdicts[index]!.conflicts;
				if (conflicts.length) refused.push({ path, holders: [...new Set(conflicts.map((h: Hold) => h.holder))] });
			}
			return { code: refused.length ? 1 : 0, data: { overall: refused.length ? "REFUSED" : "OK", channel, refused },
				...(refused.length ? { error: { code: "RESERVED_BY_OTHER", message: refused.map((r) => `${r.path} held by ${r.holders.join(", ")}`).join("; "), remediation: "Unstage those paths or wait for the holder to release." } } : {}) };
		}
		const holds = await board.attestedOpen(project);
		return { code: 0, data: { overall: "OK", channel, holds } };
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
