/** Hard stops for a wip-branch publication (PUSHCHECK1, ompkit-huwrf, J-2026-12-21-27 "rip the gates"):
 * credential shapes anywhere in the published commit range, blobs the scan cannot read or fit in its
 * bounds, and foreign Board reservations on the changed paths. The publication push bypasses hooks, so
 * these explicit checks replace the bypassed scan; the local fast gate and missing verdict are only notes. */
import { run as kitlibRun, runSync as kitlibRunSync } from "./kitlib/run.ts";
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

/** The merge base of the candidate and the base branch: the last commit the push shares with base. */
export function candidateBaseRev(repo: string, sha: string, baseCommit: string | null, base: string): string | null {
	let baseRev = baseCommit;
	if (baseRev === null) {
		const merge = gitOut(repo, ["merge-base", `origin/${base}`, sha]);
		if (merge.rc === 0 && merge.out.trim() !== "") baseRev = merge.out.trim();
	}
	if (baseRev !== null) {
		const merge = gitOut(repo, ["merge-base", baseRev, sha]);
		if (merge.rc === 0 && merge.out.trim() !== "") baseRev = merge.out.trim();
	}
	return baseRev;
}

/** Paths the candidate changes against its base (ACMR blobs only); null when git cannot judge the range. */
export function changedCandidatePaths(repo: string, sha: string, baseCommit: string | null, base: string): string[] | null {
	const baseRev = candidateBaseRev(repo, sha, baseCommit, base);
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

export type SecretScanHit = { path: string; commit: string; shape: string };
export type SecretScanResult =
	| { unavailable: string }
	| { hit: SecretScanHit | null; notes: string[] };

type PublishedObject = { oid: string; path: string };

function parsePublishedObjects(output: string): PublishedObject[] {
	const objects: PublishedObject[] = [];
	for (const line of output.split("\n")) {
		const space = line.indexOf(" ");
		if (space < 0) continue; // commit/tag objects carry no path
		const path = line.slice(space + 1);
		if (path === "") continue;
		objects.push({ oid: line.slice(0, space), path });
	}
	return objects;
}

function pathForMissingBlob(repo: string, baseRev: string, sha: string, oid: string): string | null {
	const commits = gitOut(repo, ["rev-list", `${baseRev}..${sha}`]);
	if (commits.rc !== 0) return null;
	for (const commit of commits.out.split("\n").map((line) => line.trim()).filter(Boolean)) {
		const tree = gitOut(repo, ["ls-tree", "-r", "-z", "--full-tree", commit]);
		if (tree.rc !== 0) continue;
		for (const row of tree.out.split("\0")) {
			const tab = row.indexOf("\t");
			if (tab < 0) continue;
			const oidField = row.slice(0, tab).split(" ")[2];
			if (oidField === oid) return row.slice(tab + 1);
		}
	}
	return null;
}

/** The first commit in the published range whose tree holds the matched blob at the reported path. */
function commitForBlobPath(repo: string, baseRev: string, sha: string, path: string, oid: string): string | null {
	const commits = gitOut(repo, ["rev-list", "--reverse", `${baseRev}..${sha}`, "--", path]);
	if (commits.rc !== 0) return null;
	for (const commit of commits.out.split("\n").map((line) => line.trim()).filter(Boolean)) {
		const at = gitOut(repo, ["rev-parse", "--verify", "--quiet", `${commit}:${path}`]);
		if (at.rc === 0 && at.out.trim() === oid) return commit;
	}
	return null;
}

/** The repo's own credential-shape screen over every blob the push publishes (base..sha, history
 * included), bounded and size-capped. Anything the scan cannot read or fit refuses; binary blobs are
 * named in the notes rather than silently skipped. */
export async function candidateSecretScan(repo: string, sha: string, baseRev: string): Promise<SecretScanResult> {
	try {
		credentialShapeScreen ??= createCcCredentialScreen(credentialCatalog);
	} catch (error) {
		return { unavailable: `credential shape screen unavailable: ${error instanceof Error ? error.message : String(error)}` };
	}
	const screen = credentialShapeScreen;
	let listRun;
	try {
		listRun = await kitlibRun(["git", "-C", repo, "rev-list", "--objects", `${baseRev}..${sha}`], { cwd: repo, deadline_s: 60, max_output_bytes: 16 * 1024 * 1024 });
	} catch {
		return { unavailable: `could not list the published objects of ${baseRev.slice(0, 12)}..${sha.slice(0, 12)} for the credential scan` };
	}
	if (listRun.rc !== 0 || listRun.timed_out || listRun.killed || listRun.truncated) {
		const missing = gitOut(repo, ["rev-list", "--objects", "--missing=print", `${baseRev}..${sha}`]);
		if (missing.rc === 0) {
			for (const line of missing.out.split("\n")) {
				const trimmed = line.trim();
				if (!trimmed.startsWith("?")) continue;
				const oid = trimmed.slice(1).trim();
				if (!/^[0-9a-f]{40,64}$/.test(oid)) continue;
				const path = pathForMissingBlob(repo, baseRev, sha, oid);
				if (path !== null) return { unavailable: `published blob ${path} is unreadable for the credential scan` };
			}
		}
		return { unavailable: `could not list the published objects of ${baseRev.slice(0, 12)}..${sha.slice(0, 12)} for the credential scan` };
	}
	const objects = parsePublishedObjects(decoder.decode(listRun.stdout));
	if (objects.length === 0) return { hit: null, notes: [] };
	const uniqueOids = [...new Set(objects.map((entry) => entry.oid))];
	let checkRun;
	try {
		checkRun = await kitlibRun(["git", "-C", repo, "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
			cwd: repo, deadline_s: 60, max_output_bytes: 32 * 1024 * 1024, stdin: `${uniqueOids.join("\n")}\n`,
		});
	} catch {
		return { unavailable: `could not inspect the published blobs for the credential scan (for example ${objects[0]!.path})` };
	}
	if (checkRun.rc !== 0 || checkRun.timed_out || checkRun.killed || checkRun.truncated)
		return { unavailable: `could not inspect the published blobs for the credential scan (for example ${objects[0]!.path})` };
	const meta = new Map<string, { type: string; size: number }>();
	for (const line of decoder.decode(checkRun.stdout).split("\n")) {
		const parts = line.trim().split(" ");
		if (parts.length < 3) continue;
		const oid = parts[0]!;
		const type = parts[1]!;
		const size = Number(parts[2]);
		if (!Number.isSafeInteger(size) || size < 0) continue;
		meta.set(oid, { type, size });
	}
	let total = 0;
	const binaryPaths: string[] = [];
	for (const { oid, path } of objects) {
		const entry = meta.get(oid);
		if (entry === undefined) return { unavailable: `published blob ${path} is unreadable for the credential scan` };
		if (entry.type !== "blob") continue;
		if (entry.size > MAX_SECRET_SCAN_BYTES)
			return { unavailable: `published blob ${path} is ${String(entry.size)} bytes, over the ${String(MAX_SECRET_SCAN_BYTES)}-byte secret scan cap` };
		if (total + entry.size > MAX_SECRET_SCAN_TOTAL_BYTES)
			return { unavailable: `the published blobs exceed the ${String(MAX_SECRET_SCAN_TOTAL_BYTES)}-byte secret scan cap at ${path}` };
		let blobRun;
		try {
			blobRun = kitlibRunSync(["git", "-C", repo, "cat-file", "blob", oid], { cwd: repo, deadline_s: 30, max_output_bytes: MAX_SECRET_SCAN_BYTES + 1 });
		} catch {
			return { unavailable: `could not read published blob ${path}` };
		}
		if (blobRun.rc !== 0 || blobRun.timed_out || blobRun.killed || blobRun.truncated) return { unavailable: `could not read published blob ${path}` };
		const buffer = blobRun.stdout;
		total += buffer.length;
		if (buffer.subarray(0, 8192).includes(0)) {
			binaryPaths.push(path);
			continue;
		}
		for (const line of decoder.decode(buffer).split(/\r?\n/)) {
			let shape: string | null;
			try {
				shape = screen(line);
			} catch (error) {
				return { unavailable: `credential shape screen failed: ${error instanceof Error ? error.message : String(error)}` };
			}
			if (shape === null && looksSecret(line)) shape = "looks-secret";
			if (shape !== null) {
				const commit = commitForBlobPath(repo, baseRev, sha, path, oid) ?? sha;
				return { hit: { path, commit, shape }, notes: [] };
			}
		}
	}
	const notes = binaryPaths.length > 0 ? [`binary published blob(s) not text-scanned: ${binaryPaths.join(", ")}`] : [];
	return { hit: null, notes };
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
