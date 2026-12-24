/** Hard stops for a wip-branch publication (PUSHCHECK1, ompkit-huwrf): changed-blob credential shapes,
 * and foreign Board reservations on the changed paths. The publication push bypasses hooks, so these
 * explicit checks replace the bypassed scan; the local fast gate and missing verdict are only notes. */
import { runSync as kitlibRunSync } from "./kitlib/run.ts";
import credentialCatalog from "./cc-credential-shapes.v1.json";
import { createCcCredentialScreen, type CcCredentialScreen } from "./cc-credentials.ts";
import { looksSecret } from "./mcp-sources.ts";
import { holdCovers } from "./fleet-guard/git.ts";
import { sameHolder } from "./fleet-guard/holder.ts";
import { readBoardHoldsSync } from "./fleet-guard/board-read.ts";

const decoder = new TextDecoder();
const MAX_SECRET_SCAN_BYTES = 1_048_576;
const MAX_SECRET_SCAN_TOTAL_BYTES = 8 * 1_048_576;
let credentialShapeScreen: CcCredentialScreen | undefined;

function gitOut(repo: string, args: readonly string[], deadlineS = 60): { rc: number | null; out: string } {
	try {
		const run = kitlibRunSync(["git", "-C", repo, ...args], { cwd: repo, deadline_s: deadlineS, max_output_bytes: 8 * 1024 * 1024 });
		return { rc: run.rc, out: decoder.decode(run.stdout) };
	} catch {
		return { rc: 127, out: "" };
	}
}

/** Paths the candidate changes against its base (ACMR blobs only); null when git cannot judge the range. */
export function changedCandidatePaths(repo: string, sha: string, baseCommit: string | null, base: string): string[] | null {
	let baseRev = baseCommit;
	if (baseRev === null) {
		const merge = gitOut(repo, ["merge-base", `origin/${base}`, sha]);
		if (merge.rc === 0 && merge.out.trim() !== "") baseRev = merge.out.trim();
	}
	if (baseRev !== null) {
		const merge = gitOut(repo, ["merge-base", baseRev, sha]);
		if (merge.rc === 0 && merge.out.trim() !== "") baseRev = merge.out.trim();
	}
	const args = baseRev === null
		? ["diff-tree", "--root", "--no-commit-id", "-r", "--name-only", "-z", "--diff-filter=ACMR", sha]
		: ["diff", "--name-only", "-z", "--diff-filter=ACMR", baseRev, sha];
	try {
		const run = kitlibRunSync(["git", "-C", repo, ...args], { cwd: repo, deadline_s: 60, max_output_bytes: 8 * 1024 * 1024 });
		if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return null;
		return decoder.decode(run.stdout).split("\0").filter(Boolean);
	} catch {
		return null;
	}
}

export type SecretScanResult =
	| { unavailable: string }
	| { hit: { path: string; shape: string } | null; note: string | null };

/** The repo's own credential-shape screen over the changed blobs only, bounded and size-capped. */
export function candidateSecretScan(repo: string, sha: string, paths: readonly string[]): SecretScanResult {
	try {
		credentialShapeScreen ??= createCcCredentialScreen(credentialCatalog);
	} catch (error) {
		return { unavailable: `credential shape screen unavailable: ${error instanceof Error ? error.message : String(error)}` };
	}
	const screen = credentialShapeScreen;
	let total = 0;
	let skipped = 0;
	for (const path of paths) {
		let sizeRun;
		try {
			sizeRun = kitlibRunSync(["git", "-C", repo, "cat-file", "-s", `${sha}:${path}`], { cwd: repo, deadline_s: 30, max_output_bytes: 1024 });
		} catch {
			return { unavailable: `could not measure changed blob ${path}` };
		}
		if (sizeRun.rc !== 0 || sizeRun.timed_out || sizeRun.killed || sizeRun.truncated) return { unavailable: `could not measure changed blob ${path}` };
		const size = Number(decoder.decode(sizeRun.stdout).trim());
		if (!Number.isSafeInteger(size) || size < 0) return { unavailable: `unreadable size for changed blob ${path}` };
		if (size > MAX_SECRET_SCAN_BYTES || total + size > MAX_SECRET_SCAN_TOTAL_BYTES) {
			skipped += 1;
			continue;
		}
		let blobRun;
		try {
			blobRun = kitlibRunSync(["git", "-C", repo, "cat-file", "blob", `${sha}:${path}`], { cwd: repo, deadline_s: 30, max_output_bytes: MAX_SECRET_SCAN_BYTES + 1 });
		} catch {
			return { unavailable: `could not read changed blob ${path}` };
		}
		if (blobRun.rc !== 0 || blobRun.timed_out || blobRun.killed || blobRun.truncated) return { unavailable: `could not read changed blob ${path}` };
		const buffer = Buffer.from(blobRun.stdout);
		total += buffer.length;
		if (buffer.subarray(0, 8192).includes(0)) continue;
		for (const line of decoder.decode(buffer).split(/\r?\n/)) {
			let shape: string | null;
			try {
				shape = screen(line);
			} catch (error) {
				return { unavailable: `credential shape screen failed: ${error instanceof Error ? error.message : String(error)}` };
			}
			if (shape === null && looksSecret(line)) shape = "looks-secret";
			if (shape !== null) return { hit: { path, shape }, note: skipped > 0 ? `secret scan skipped ${String(skipped)} changed file(s) over the size cap` : null };
		}
	}
	return { hit: null, note: skipped > 0 ? `secret scan skipped ${String(skipped)} changed file(s) over the size cap` : null };
}

export type ForeignReservation = { path: string; holder: string; hold_id: string; bead: string };
export type ReservationCheck = { foreign?: ForeignReservation; note?: string };

/** The Board's live exclusive holds on the changed paths; only a foreign holder refuses, an outage is a note. */
export function candidateForeignReservation(repo: string, paths: readonly string[], agent: string): ReservationCheck {
	if (paths.length === 0) return {};
	const read = readBoardHoldsSync(repo, 4);
	if (!read.ok) return { note: `reservation check unavailable (${read.code}: ${read.why}); Board outages never block a pull request` };
	const now = Date.now();
	const live = read.holds.filter((hold) => hold.exclusive && hold.until > now);
	for (const path of paths) {
		const held = live.find((hold) => !sameHolder(hold.holder, agent) && holdCovers(hold.path, path));
		if (held === undefined) continue;
		return { foreign: { path, holder: held.holder, hold_id: held.id, bead: held.bead } };
	}
	return {};
}
