// Streaming reads of a repository's tracker rows, kept out of planning-score.ts so the
// planning module stays under its measured module ceiling.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { parseTrackerRows } from "./plan-verdict.ts";

type PlanningBead = Record<string, unknown>;
const MAX_TRACKER_BYTES = 64 * 1_048_576;

function regularFile(path: string): boolean {
	try {
		const stat = lstatSync(path);
		return stat.isFile() && !stat.isSymbolicLink();
	} catch {
		return false;
	}
}

function readTrackerFd(fd: number): PlanningBead[] | null {
	const rows: PlanningBead[] = [], chunk = Buffer.allocUnsafe(64 * 1024);
	let pending: Buffer[] = [], pendingBytes = 0;
	const flush = (tail: Buffer | null): boolean => {
		if (pendingBytes + (tail?.length ?? 0) > MAX_TRACKER_BYTES) return false;
		if (tail?.length) pending.push(tail);
		const line = pending.length === 1 ? pending[0]! : Buffer.concat(pending); pending = []; pendingBytes = 0;
		for (const row of parseTrackerRows(line.toString("utf8"))) rows.push(row);
		return true;
	};
	try {
		for (;;) {
			const count = readSync(fd, chunk, 0, chunk.length, null); if (count === 0) return flush(null) ? rows : null;
			const view = chunk.subarray(0, count); let start = 0;
			for (let end = view.indexOf(0x0a); end >= 0; start = end + 1, end = view.indexOf(0x0a, start)) if (!flush(view.subarray(start, end))) return null;
			if (start < count) { const rest = Buffer.from(view.subarray(start)); pending.push(rest); pendingBytes += rest.length; if (pendingBytes > MAX_TRACKER_BYTES) return null; }
		}
	} catch { return null; }
}

function readIssuesFile(path: string): PlanningBead[] | null {
	let fd: number | undefined;
	try {
		if (!regularFile(path)) return null;
		const opened = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
		fd = opened;
		return fstatSync(opened).isFile() ? readTrackerFd(opened) : null;
	} catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}

export function readIssues(root: string): PlanningBead[] | null {
	const path = join(root, ".beads", "issues.jsonl"); return regularFile(path) ? readIssuesFile(path) : null;
}
