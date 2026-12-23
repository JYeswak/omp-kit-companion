import { run as kitlibRun, runSync as kitlibRunSync } from "./kitlib/run.ts";
import { previewText } from "../extensions/secret-output-guard.ts";

/** `reviewed_diff_sha256` and `published_diff_sha256` are the full-index diffs either side of the rebase.
 * They differ whenever the tip shifted a hunk's line numbers or index blobs; the verbatim patch-id is the
 * identity the approval follows, while range-diff remains the evidence shown when a hunk changed. */
export type RetestRecord = {
	status: "PASS" | "FAIL" | "UNRUN";
	selected: string[]; ran: number; failed: number; rc: number | null; detail: string;
};
export type RebaseRecord = {
	from: string; to: string; base: string; range_diff: "IDENTICAL"; range_diff_evidence?: string; commits: number;
	reviewed_diff_sha256: string; published_diff_sha256: string;
	reviewed_patch_id: string; published_patch_id: string; patch_id: string;
	inherited_trunk_paths?: string[];
	retest?: RetestRecord;
};

type GitResult = { code: number; out: string; err: string; interrupted: boolean };

function gitEnvironment(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (typeof value === "string") env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	env.GIT_NO_REPLACE_OBJECTS = "1";
	return env;
}

function gitSync(repo: string, args: string[]): GitResult {
	const run = kitlibRunSync(["git", ...args], {
		cwd: repo, env: gitEnvironment(), deadline_s: 30, max_output_bytes: 8 * 1024 * 1024,
	});
	return {
		code: run.rc ?? 1,
		out: new TextDecoder().decode(run.stdout),
		err: new TextDecoder().decode(run.stderr),
		interrupted: run.timed_out || run.killed,
	};
}

/** One path's before/after identity from `git diff-tree -r --raw -z`: the two blobs and the two modes,
 * which is what range-diff cannot see through a binary patch. */
export type RawDiffEntry = { path: string; oldMode: string; newMode: string; oldBlob: string; newBlob: string };

/** Parse `git diff-tree -r --raw -z --no-renames --no-abbrev` (`:oldmode newmode oldblob newblob status\0path\0`). */
export function parseRawDiff(out: string): RawDiffEntry[] {
	const fields = out.split("\0");
	const entries: RawDiffEntry[] = [];
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const header = fields[index] ?? "";
		if (!header.startsWith(":")) continue;
		const [oldMode, newMode, oldBlob, newBlob] = header.slice(1).split(" ").slice(0, 4);
		const path = fields[index + 1] ?? "";
		if (oldMode === undefined || newMode === undefined || oldBlob === undefined || newBlob === undefined || path === "") continue;
		entries.push({ path, oldMode, newMode, oldBlob, newBlob });
	}
	return entries;
}

/** Paths whose diff carries no line counts (`-` added and deleted): git treats their content as binary, and
 * range-diff renders them as "Binary files differ", so the patch text cannot distinguish them. */
export function parseNumstatBinary(out: string): string[] {
	const paths: string[] = [];
	for (const row of out.split("\0")) {
		const [added, deleted, ...rest] = row.split("\t");
		if (added !== "-" || deleted !== "-") continue;
		const path = rest.join("\t");
		if (path !== "") paths.push(path);
	}
	return paths;
}

/**
 * The gap range-diff leaves: it compares patch text, so a binary blob or a mode change can slip through.
 * Returns the first path whose identity diverges, or null. Rules: both sides must touch the same paths and
 * publish the same mode; a path git calls binary (`binaryPaths`, counted on the reviewed side) must publish
 * the reviewed blob exactly, because its content is invisible to the patch text and a merge driver can build
 * a third blob nobody reviewed; a text path may publish a different blob when its base blob moved — that is
 * the legitimate re-parent whose hunk offsets shifted, which range-diff already judged.
 */
export function patchIdentityDrift(reviewed: RawDiffEntry[], published: RawDiffEntry[], binaryPaths: string[] = []): string | null {
	const byPath = (entries: RawDiffEntry[]) => new Map(entries.map((entry) => [entry.path, entry]));
	const was = byPath(reviewed);
	const now = byPath(published);
	for (const path of was.keys()) if (!now.has(path)) return `${path} was reviewed and is not published`;
	for (const path of now.keys()) if (!was.has(path)) return `${path} is published and was not reviewed`;
	for (const [path, before] of was) {
		const after = now.get(path) as RawDiffEntry;
		if (before.newMode !== after.newMode) return `${path} publishes mode ${after.newMode} instead of the reviewed ${before.newMode}`;
		if (before.newBlob === after.newBlob) continue;
		if (binaryPaths.includes(path))
			return `${path} is binary, so git range-diff cannot compare it: it publishes blob ${after.newBlob.slice(0, 12)} instead of the reviewed ${before.newBlob.slice(0, 12)}`;
		if (before.oldBlob === after.oldBlob)
			return `${path} keeps base blob ${before.oldBlob.slice(0, 12)} but publishes ${after.newBlob.slice(0, 12)} instead of the reviewed ${before.newBlob.slice(0, 12)}`;
	}
	return null;
}

/**
 * Exact identity of one patch (git patch-id --verbatim): index lines and hunk offsets do not change it,
 * while whitespace, hunk text and context changes do. Feed the same full-context diff bytes used for the
 * review binding so this helper never sees a narrower patch than the gate.
 */
export async function verbatimPatchIdFromDiff(repo: string, diff: Uint8Array, deadlineS = 30): Promise<string | null> {
	if (diff.byteLength === 0) return null;
	const result = await kitlibRun(["git", "patch-id", "--verbatim"], {
		cwd: repo, env: gitEnvironment(), stdin: diff, deadline_s: deadlineS, max_output_bytes: 8 * 1024,
	});
	if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated) return null;
	const first = new TextDecoder().decode(result.stdout).trim().split(/\s+/)[0] ?? "";
	return /^[0-9a-f]{40,64}$/.test(first) ? first : null;
}

function retestUnrun(selected: string[], detail: string, ran = 0, rc: number | null = null): RetestRecord {
	return { status: "UNRUN", selected, ran, failed: 0, rc, detail };
}

/** The reviewed patch a re-parent must carry unchanged: the reviewed commit and its parent. */
export type ReviewedPatch = { parent: string; commit: string };

/** Raw `git diff-tree` entries for one side of a re-parent comparison, or null when unreadable. */
function reparentRawEntries(repo: string, from: string, to: string): RawDiffEntry[] | null {
	const raw = gitSync(repo, ["diff-tree", "-r", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-commit-id", from, to]);
	if (raw.code !== 0 || raw.interrupted) return null;
	return parseRawDiff(raw.out);
}

/** Binary paths of the reviewed pair (the numstat leg of the drift comparison), or null when unreadable. */
function reviewedBinaryPaths(repo: string, from: string, to: string): string[] | null {
	const numstat = gitSync(repo, ["diff-tree", "-r", "--numstat", "-z", "--no-renames", "--no-commit-id", from, to]);
	if (numstat.code !== 0 || numstat.interrupted) return null;
	return parseNumstatBinary(numstat.out);
}

/**
 * RELEASEONGREEN1 (ompkit-x9msas.115): after an unchanged re-parent, land runs only the fast
 * checks and leaves the test result to the push CI run. The successor carries no local test
 * tier here: no `bun test` child and no remote selection ever start. Content identity is proven
 * upstream — git range-diff IDENTICAL plus a null `patchIdentityDrift` in `rebaseReviewedCandidate`
 * (src/land.ts), byte-equal transplant in `prepareReviewedChain` — so this step binds that proof
 * to the exact SHAs the caller presents: both pairs must be well-formed single commits, and the
 * same drift comparison run over the presented pairs must agree. Anything else FAILs so land
 * refuses publication. Nothing here carries a gate (ran stays 0), so the successor still faces
 * the full fast-only gate before publication.
 */
export async function retestReparentedCandidate(repo: string, base: string, candidate: string, reviewed: ReviewedPatch): Promise<RetestRecord> {
	if (reviewed === undefined || reviewed === null)
		return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: "re-parent verification is missing the reviewed patch binding; nothing was proven" };
	const resolved = gitSync(repo, ["rev-parse", `${base}^{commit}`, `${candidate}^{commit}`, `${reviewed.parent}^{commit}`, `${reviewed.commit}^{commit}`]);
	const [baseCommit, candidateCommit, reviewedParent, reviewedCommit] = resolved.out.trim().split("\n");
	if (resolved.code !== 0 || resolved.interrupted || !baseCommit || !candidateCommit || !reviewedParent || !reviewedCommit)
		return retestUnrun([], "base, candidate, or reviewed SHAs are unreadable; full gate required");
	const soleParent = (child: string, parent: string, label: string): string | null => {
		const parents = gitSync(repo, ["show", "-s", "--format=%P", child]);
		if (parents.code !== 0 || parents.interrupted) return `${label} ${child.slice(0, 12)} has no readable parent`;
		if (parents.out.trim() !== parent) return `${label} ${child.slice(0, 12)} is not a single commit on ${parent.slice(0, 12)}`;
		return null;
	};
	for (const [child, parent, label] of [[candidateCommit, baseCommit, "successor"], [reviewedCommit, reviewedParent, "reviewed"]] as const) {
		const bad = soleParent(child, parent, label);
		if (bad !== null)
			return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: `re-parent binding is not a clean single-commit re-parent: ${bad}` };
		const count = gitSync(repo, ["rev-list", "--count", `${parent}..${child}`]);
		if (count.code !== 0 || count.interrupted || count.out.trim() !== "1")
			return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: `re-parent binding is not a clean single-commit re-parent: ${label} ${child.slice(0, 12)} is not one commit ahead of ${parent.slice(0, 12)}` };
	}
	const range = gitSync(repo, ["range-diff", "--no-color", "--no-notes", `${reviewedParent}..${reviewedCommit}`, `${baseCommit}..${candidateCommit}`]);
	const pairs = range.code === 0 && !range.interrupted ? range.out.split("\n").filter((line) => /^\d+:\s/.test(line)) : [];
	if (pairs.length !== 1 || !/^\d+:\s+[0-9a-f]{4,64}\s=\s\d+:\s+[0-9a-f]{4,64}\s/.test(pairs[0] ?? ""))
		return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: `the re-parented commit does not carry the reviewed patch: git range-diff reports ${previewText(range.out.trim() || "no range-diff output", 300)}` };
	const changedRun = gitSync(repo, ["diff", "--no-renames", "--name-only", baseCommit, candidateCommit]);
	const changed = changedRun.code !== 0 || changedRun.interrupted ? [] :
		changedRun.out.split("\n").map((line) => line.trim()).filter((line) => line !== "");
	const reviewedEntries = reparentRawEntries(repo, reviewedParent, reviewedCommit);
	const publishedEntries = reparentRawEntries(repo, baseCommit, candidateCommit);
	const binaryPaths = reviewedBinaryPaths(repo, reviewedParent, reviewedCommit);
	if (reviewedEntries === null || publishedEntries === null || binaryPaths === null)
		return { status: "FAIL", selected: changed, ran: 0, failed: 1, rc: 1, detail: "re-parent verification could not read the reviewed or successor patch; nothing was proven" };
	const drift = patchIdentityDrift(reviewedEntries, publishedEntries, binaryPaths);
	if (drift !== null)
		return { status: "FAIL", selected: changed, ran: 0, failed: 1, rc: 1, detail: `the re-parented commit does not carry the reviewed patch: ${drift}` };
	return { status: "PASS", selected: changed, ran: 0, failed: 0, rc: 0,
		detail: `fast-only: reviewed ${reviewedCommit.slice(0, 12)} carried unchanged as ${candidateCommit.slice(0, 12)} onto ${baseCommit.slice(0, 12)}; no local test tier ran` };
}

/** Verify a re-parented successor against the reviewed commit and its sole parent.
 * The reviewed sha is required outright: deriving it from the successor would compare the successor with itself. */
export async function retestSingleReparent(repo: string, base: string, successor: string, reviewed: string): Promise<RetestRecord> {
	const parent = gitSync(repo, ["show", "-s", "--format=%P", reviewed]);
	return retestReparentedCandidate(repo, base, successor, { parent: parent.code === 0 && !parent.interrupted ? parent.out.trim() : "", commit: reviewed });
}


/** Evidence that a land result is a clean re-parent of the approved candidate on a moved tip. */
export type CleanReparentProof = { base: string };

/**
 * LANDREPARENT1: accept a merge queue's re-parented publication only when land's own result proves
 * the successor carries the approved candidate's patch unchanged: overall PUSHED, a single-commit
 * range-diff IDENTICAL, the approved candidate as root_candidate, the published SHA as candidate,
 * the reviewed diff digest bound to the approval, and a verbatim patch-id/receipt that agree when present.
 * Every other differing or unproven SHA stays BLOCKED:pr-land-unverified.
 */
export function cleanMergeQueueReparent(envelope: unknown, approved: string, landed: string, approvedDiff: string): CleanReparentProof | null {
	if (typeof envelope !== "object" || envelope === null) return null;
	if (!("ok" in envelope) || envelope.ok !== true || !("meta" in envelope) || !("data" in envelope)) return null;
	const meta = envelope.meta;
	if (typeof meta !== "object" || meta === null || !("verification" in meta) || meta.verification !== "PERFORMED") return null;
	const data = envelope.data;
	if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
	if (!("overall" in data) || data.overall !== "PUSHED") return null;
	if (!("exact_parent_rebase" in data)) return null;
	const rebase = data.exact_parent_rebase;
	if (typeof rebase !== "object" || rebase === null || Array.isArray(rebase)) return null;
	const fullOid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40,64}$/i.test(value);
	if (!("range_diff" in rebase) || rebase.range_diff !== "IDENTICAL") return null;
	if (!("root_candidate" in rebase) || !fullOid(rebase.root_candidate) || rebase.root_candidate.toLowerCase() !== approved.toLowerCase()) return null;
	if (!("candidate" in rebase) || !fullOid(rebase.candidate) || rebase.candidate.toLowerCase() !== landed.toLowerCase()) return null;
	if (!("base" in rebase) || !fullOid(rebase.base)) return null;
	if (!("commits" in rebase) || rebase.commits !== 1) return null;
	const sha256 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
	if (approvedDiff === "") return null;
	const approvedDigest = approvedDiff.toLowerCase();
	let reviewedDigestBound = false;
	if ("reviewed_diff_sha256" in rebase) {
		if (!sha256(rebase.reviewed_diff_sha256)) return null;
		if (rebase.reviewed_diff_sha256.toLowerCase() !== approvedDigest) return null;
		reviewedDigestBound = true;
	}
	const patchIds: string[] = [];
	for (const key of ["patch_id", "reviewed_patch_id", "published_patch_id"] as const) {
		if (!(key in rebase)) continue;
		const value = rebase[key];
		if (!fullOid(value)) return null;
		patchIds.push(value.toLowerCase());
	}
	if (patchIds.length > 0 && patchIds.some((value) => value !== patchIds[0])) return null;
	if ("published_diff_sha256" in rebase) {
		if (!sha256(rebase.published_diff_sha256)) return null;
		if (patchIds.length === 0 && rebase.published_diff_sha256.toLowerCase() !== approvedDigest) return null;
	} else if (patchIds.length === 0) return null;
	if ("exact_parent_receipt" in data) {
		const receipt = data.exact_parent_receipt;
		if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return null;
		if (!("old_sha" in receipt) || !fullOid(receipt.old_sha) || receipt.old_sha.toLowerCase() !== approved.toLowerCase()) return null;
		if (!("new_sha" in receipt) || !fullOid(receipt.new_sha) || receipt.new_sha.toLowerCase() !== landed.toLowerCase()) return null;
		if (!("patch_id" in receipt) || !fullOid(receipt.patch_id)) return null;
		if (patchIds.length > 0 && receipt.patch_id.toLowerCase() !== patchIds[0]) return null;
		for (const key of ["reviewed_patch_id", "published_patch_id"] as const) {
			if (!(key in receipt)) continue;
			if (!fullOid(receipt[key]) || receipt[key].toLowerCase() !== receipt.patch_id.toLowerCase()) return null;
		}
		if ("reviewed_diff_sha256" in receipt) {
			if (!sha256(receipt.reviewed_diff_sha256) || receipt.reviewed_diff_sha256.toLowerCase() !== approvedDigest) return null;
			reviewedDigestBound = true;
		}
		if ("published_diff_sha256" in receipt && !sha256(receipt.published_diff_sha256)) return null;
		let gateReused: boolean | null = null;
		let gateRanOnSuccessor = false;
		if ("gate" in receipt) {
			const gate = receipt.gate;
			if (typeof gate === "object" && gate !== null && !Array.isArray(gate)) {
				if ("reused" in gate && typeof gate.reused === "boolean") gateReused = gate.reused;
				if ("ran_on_successor" in gate && gate.ran_on_successor === true) gateRanOnSuccessor = true;
			}
			const gateVerdict = typeof gate === "string"
				? gate
				: typeof gate === "object" && gate !== null && !Array.isArray(gate) && "verdict" in gate && typeof gate.verdict === "string"
					? gate.verdict
					: null;
			if (gateVerdict !== null && gateVerdict !== "PASS") return null;
		}
		if ("gate_verdict" in receipt && receipt.gate_verdict !== "PASS") return null;
		const fullGateRan = gateReused === false && gateRanOnSuccessor;
		if ("retest" in receipt && receipt.retest !== null) {
			if (typeof receipt.retest !== "object" || Array.isArray(receipt.retest) || !("status" in receipt.retest) || typeof receipt.retest.status !== "string") return null;
			// A full gate proves the successor, but it never retroactively makes a red selected-test re-test acceptable.
			if (receipt.retest.status !== "PASS" && !(fullGateRan && receipt.retest.status === "UNRUN")) return null;
		}
		if ("retest_status" in receipt && receipt.retest_status !== "PASS" && !(fullGateRan && receipt.retest_status === "UNRUN")) return null;
	}
	if (!reviewedDigestBound) return null;
	return { base: rebase.base };
}

/** The audit summary of a re-parent receipt, narrowed before it reaches the break-glass bead comment. */
export function reparentReceiptSummary(data: Record<string, unknown>): { old_sha: string; new_sha: string; patch_id: string; retest_status: string } | null {
	const value = data.exact_parent_receipt;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	if (!("old_sha" in value) || typeof value.old_sha !== "string" || !("new_sha" in value) || typeof value.new_sha !== "string") return null;
	const patchId = "patch_id" in value && typeof value.patch_id === "string" ? value.patch_id : "unreadable";
	let retestStatus = "UNRUN";
	if ("retest" in value && typeof value.retest === "object" && value.retest !== null && !Array.isArray(value.retest) && "status" in value.retest && typeof value.retest.status === "string") retestStatus = value.retest.status;
	return { old_sha: value.old_sha, new_sha: value.new_sha, patch_id: patchId, retest_status: retestStatus };
}
