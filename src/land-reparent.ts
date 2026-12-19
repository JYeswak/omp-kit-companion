import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp, type OwnedTmp } from "./kitlib/tmp.ts";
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

type RetestTree = { cwd: string; cleanup: () => void };

async function exportRetestTree(repo: string, revision: string, deadlineS = 120): Promise<RetestTree | null> {
	let scratch: OwnedTmp;
	try {
		const root = join(repo, "var", "agent-tmp");
		mkdirSync(root, { recursive: true });
		scratch = ownedTmp("land-retest", { root });
	} catch { return null; }
	const cleanup = (): void => { try { scratch.cleanup(); } catch { /* owned-temp exit hook retries */ } };
	try {
		const tree = join(scratch.path, "tree");
		mkdirSync(tree);
		const tar = join(scratch.path, "tree.tar");
		const packed = await kitlibRun(["git", "-C", repo, "archive", "--format=tar", "-o", tar, revision], {
			cwd: repo, env: gitEnvironment(), deadline_s: deadlineS, max_output_bytes: 64 * 1024,
		});
		if (packed.rc !== 0 || packed.timed_out || packed.killed) { cleanup(); return null; }
		const unpacked = await kitlibRun(["tar", "-xf", tar, "-C", tree], {
			cwd: repo, env: gitEnvironment(), deadline_s: deadlineS, max_output_bytes: 64 * 1024,
		});
		if (unpacked.rc !== 0 || unpacked.timed_out || unpacked.killed) { cleanup(); return null; }
		return { cwd: tree, cleanup };
	} catch { cleanup(); return null; }
}

const RETEST_DEADLINE_S = 600;

/**
 * Re-run the affected tests selected for the reviewed patch on the re-parented tree. This is deliberately
 * narrower than a full gate: the approval and gate verdict may follow the verbatim patch-id only when at
 * least one selected test actually ran and passed; an empty selection returns UNRUN so land runs the full gate.
 */
export async function retestReparentedCandidate(repo: string, base: string, candidate: string): Promise<RetestRecord> {
	const changedRun = gitSync(repo, ["diff", "--no-renames", "--name-only", base, candidate]);
	if (changedRun.code !== 0 || changedRun.interrupted)
		return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: `changed paths unreadable: ${previewText(changedRun.err.trim() || `git exited ${String(changedRun.code)}`, 300)}` };
	const changed = changedRun.out.split("\n").map((line) => line.trim()).filter((line) => line !== "");
	if (changed.length === 0) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no changed paths; full gate required" };
	const selectorInBase = gitSync(repo, ["cat-file", "-e", `${base}:scripts/affected-tests.ts`]).code === 0;
	const selectorInCandidate = gitSync(repo, ["cat-file", "-e", `${candidate}:scripts/affected-tests.ts`]).code === 0;
	if (!selectorInBase && !selectorInCandidate) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no affected-tests selector in either tree; full gate required" };
	const baseTree = await exportRetestTree(repo, base);
	if (baseTree === null) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: `base ${base.slice(0, 12)} could not be exported for the re-test` };
	const candidateTree = await exportRetestTree(repo, candidate);
	if (candidateTree === null) {
		baseTree.cleanup();
		return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: `candidate ${candidate.slice(0, 12)} could not be exported for the re-test` };
	}
	try {
		const baseSelector = join(baseTree.cwd, "scripts", "affected-tests.ts");
		const candidateSelector = join(candidateTree.cwd, "scripts", "affected-tests.ts");
		const selector = existsSync(baseSelector) ? baseSelector : existsSync(candidateSelector) ? candidateSelector : null;
		if (selector === null) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no affected-tests selector in the tree; full gate required" };
		const selectorRun = await kitlibRun(["bun", "run", "--no-env-file", "--config=/dev/null", selector,
			"--root", candidateTree.cwd, ...changed.flatMap((path) => ["--changed-file", path])], {
			cwd: baseTree.cwd, env: { ...gitEnvironment(), FRESH_GATE_REPO: repo }, deadline_s: 120, max_output_bytes: 1024 * 1024,
		});
		if (selectorRun.rc !== 0 || selectorRun.timed_out || selectorRun.killed || selectorRun.truncated || selectorRun.total_truncated)
			return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: selectorRun.rc, detail: `affected-tests selector failed (rc ${String(selectorRun.rc)}): ${previewText(new TextDecoder().decode(selectorRun.stderr).trim(), 300)}` };
		const affected = new TextDecoder().decode(selectorRun.stdout).split("\n").map((line) => line.trim()).filter((file) => file !== "" && existsSync(join(candidateTree.cwd, file)));
		// A reviewed patch that changes its own tests proves those exact files on the successor first; the full
		// affected selection can reach every CLI test through a shared module and is what the gate's focused tier
		// already budgets, not what a bounded re-test should run. Code-only patches keep the affected selection.
		const changedTests = changed.filter((file) => /\.test\.(?:ts|tsx|js|sh|py)$/.test(file) && existsSync(join(candidateTree.cwd, file)));
		const selected = changedTests.length > 0 ? changedTests : affected;
		if (selected.length === 0) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no affected tests selected; full gate required" };
		const scratchDir = join(candidateTree.cwd, "var", "agent-tmp");
		mkdirSync(scratchDir, { recursive: true });
		if (!existsSync(join(candidateTree.cwd, ".git"))) gitSync(candidateTree.cwd, ["init", "-q"]);
		const env = { ...gitEnvironment(), FRESH_GATE_REPO: repo, TMPDIR: scratchDir };
		const deadlineAt = Date.now() + RETEST_DEADLINE_S * 1000;
		let ran = 0;
		let failed = 0;
		let rc: number | null = 0;
		const failures: string[] = [];
		for (const file of selected) {
			const remainingMs = deadlineAt - Date.now();
			if (remainingMs <= 0) return { status: "UNRUN", selected, ran, failed, rc: null, detail: `re-test budget ${String(RETEST_DEADLINE_S)}s exhausted` };
			const local = `./${file}`;
			const argv = file.endsWith(".test.sh") || (file.endsWith(".sh") && file.includes(".test."))
				? ["sh", local]
				: file.endsWith(".py") ? ["python3", local]
				: ["bun", "test", "--timeout=120000", "--path-ignore-patterns", "var/agent-tmp/**", local];
			const result = await kitlibRun(argv, { cwd: candidateTree.cwd, env, deadline_s: Math.max(1, remainingMs / 1000), max_output_bytes: 4 * 1024 * 1024 });
			ran += 1;
			if (result.rc !== 0 || result.timed_out || result.killed) {
				failed += 1;
				rc = result.rc;
				const output = `${new TextDecoder().decode(result.stdout)}\n${new TextDecoder().decode(result.stderr)}`;
				const names = [...output.matchAll(/\((?:fail|FAIL)\)\s+([^\n]+)/g)].map((match) => match[1]?.trim() ?? "").filter((name) => name !== "");
				const errors = [...output.matchAll(/^error:\s*(.+)$/gm)].map((match) => match[1]?.trim() ?? "").filter((line) => line !== "");
				const why = names.length > 0 ? names.slice(0, 3).join(", ") : errors.length > 0 ? errors.slice(0, 2).join("; ") : `rc ${String(result.rc)}`;
				failures.push(`${file}: ${why}`);
				break;
			}
		}
		return failed === 0
			? { status: "PASS", selected, ran, failed: 0, rc: 0, detail: `${String(ran)} selected file(s) green` }
			: { status: "FAIL", selected, ran, failed, rc, detail: `red re-test: ${failures.join("; ").slice(0, 400)}` };
	} catch (error) {
		return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: `re-test failed to run: ${previewText(error instanceof Error ? error.message : String(error), 300)}` };
	} finally {
		baseTree.cleanup();
		candidateTree.cleanup();
	}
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
