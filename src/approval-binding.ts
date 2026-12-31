import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { runSyncToFile } from "./kitlib/run-file-sink.ts";
import { runSync } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import type { RunSyncOptions } from "./kitlib/run.ts";
import { acceptanceDigest, readReceipt } from "./self-replay-receipt.ts";
import type { DoneBinding, ParsedBox } from "./self-replay-receipt.ts";
import { inspectVerifyLedger, resolveVerifyStateRoot } from "./verify-ledger.ts";
import type { VerifyProjectedAttempt } from "./verify-ledger.ts";

/**
 * AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49): a review approval binds the acceptance digest and the change
 * identity at approval time. `verify` then admits any actor's close, the author included, because the one real hazard —
 * boxes edited after the reviewer approved them — is detected: the reviewer's judgement is recorded once, the closing
 * program recomputes the digest, and a diff that no longer matches the approved change is refused rather than closed.
 *
 * The record is written by `omp-kit review approve` under the reviewer's own identity; the state dir is per-seat, as
 * the self-replay receipt is (SELFREPLAYGATE1). A record that names the bead's assignee as its reviewer is refused:
 * an author never approves their own change.
 */
export const APPROVAL_RECORD_SCHEMA = 1;
const BEAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** The change classes AGENTS.md rule 2 keeps behind a separate non-author approval. */
export type ChangeClass = "test" | "oracle" | "gate" | "authority";

export const CHANGE_CLASSES: readonly ChangeClass[] = ["test", "oracle", "gate", "authority"];

/** One commit's identity: what the reviewer approved, durable across a tree-identical re-parent. */
export interface ChangeIdentity {
	commit: string;
	tree: string;
	/** sha256 of `git diff-tree --root -p <commit>` — the same bytes `land --approved-diff` names. */
	patch_sha256: string;
	/**
	 * `git patch-id --verbatim` of the same diff-tree bytes: the hunk text and context lines, with index
	 * lines and hunk offsets ignored. A trivial rebase (D1, J-2026-12-21-05) that only moves lines above
	 * the hunk keeps this equal while `patch_sha256` changes; any hunk or context edit changes it.
	 */
	patch_id: string;
	paths: string[];
	classes: ChangeClass[];
}

/** The reviewer's approval: the acceptance it approved and the change it approved, recorded once. */
export interface ApprovalRecord {
	schema: typeof APPROVAL_RECORD_SCHEMA;
	bead: string;
	export: string;
	tree: string;
	patch_sha256: string;
	/**
	 * `git patch-id --verbatim` of the reviewed diff, recorded with every new approval. Older schema-1
	 * records carry no `patch_id`; they stay readable and the check recomputes it from `record.export`
	 * when that commit is still readable, falling back to the tree/raw checks when it is not.
	 */
	patch_id?: string;
	acceptance_sha256: string;
	approved_classes: ChangeClass[];
	reviewer: string;
	time: string;
}

/** Path rules per class, matched against repo-relative paths. Order fixes the class order in a record. */
const CLASS_RULES: readonly (readonly [ChangeClass, RegExp])[] = [
	["test", /^tests\//],
	["test", /\.(test|spec)\.(ts|tsx|js|mjs|cjs|py|sh)$/],
	["oracle", /^scripts\/.*(oracle|golden|fixture|replay|plant-parent|ratchet|baseline)/],
	// The close gate itself and the land path are gate code (AGENTS.md rule 2): a change to them carries the same
	// authority as a gate script, so a `test` approval alone never admits it (gate-challenger finding, 23:57Z).
	["gate", /^(src\/(preflight|verify|land|land-reparent|land-close|approval-binding|approval-command|self-replay-receipt|cli|commands)\.ts|scripts\/.*(gate|selftest|check-|pre-commit|pre-push|hooks?|lint))/],
	["gate", /^src\/(?:heavy|kitlib\/load|service-run|bead-pipeline)\.ts$/],
	["authority", /^(extensions|rules|\.omp|\.github\/workflows|\.beads)\//],
];

/** The classes a change touches, in a fixed order so a record and its recheck compare as sets. */
export function classifyChangePaths(paths: readonly string[]): ChangeClass[] {
	return CHANGE_CLASSES.filter(cls => paths.some(path => CLASS_RULES.some(([rule, pattern]) => rule === cls && pattern.test(path))));
}

/** `<kit state>/approval/<bead>.json`, or null when the state root or bead id is unusable. */
export function approvalPath(env: Readonly<Record<string, string | undefined>>, bead: string): string | null {
	const root = resolveVerifyStateRoot(env);
	if (root === null || !BEAD_ID.test(bead)) return null;
	return join(root, "approval", `${bead}.json`);
}

/**
 * APPROVALPERCOMMIT1 (ompkit-x9msas.120): `<kit state>/approval/<bead>.<export-sha>.json`, one record per
 * approved export so two approvals on one ticket stay valid side by side instead of overwriting each
 * other at the single per-ticket file. Null when the state root or bead id is unusable, or when the
 * export is not a full commit object name. The sha is lowercased for the file name; the record's own
 * `export` field is still the source of truth and is matched case-insensitively on read.
 */
export function approvalExportPath(env: Readonly<Record<string, string | undefined>>, bead: string, exportSha: string): string | null {
	const root = resolveVerifyStateRoot(env);
	if (root === null || !BEAD_ID.test(bead)) return null;
	const sha = exportSha.trim().toLowerCase();
	if (!/^[0-9a-f]{40,64}$/.test(sha)) return null;
	return join(root, "approval", `${bead}.${sha}.json`);
}

function isChangeClass(value: unknown): value is ChangeClass {
	return typeof value === "string" && (CHANGE_CLASSES as readonly string[]).includes(value);
}

/**
 * A schema-1 approval record for this bead, or false for anything else. `patch_id` is optional:
 * records written before APPROVALCARRY-PATCHID lack it and stay valid, and the identity check
 * recomputes it from `record.export` when that commit is readable. A present `patch_id` must be
 * a full 40-64 hex patch-id; a malformed one invalidates the whole record rather than being ignored.
 */
export function approvalRecordValid(value: unknown, bead: string): value is ApprovalRecord {
	if (value === null || typeof value !== "object") return false;
	const r = value as Record<string, unknown>;
	return r.schema === APPROVAL_RECORD_SCHEMA && r.bead === bead && typeof r.export === "string" && /^[0-9a-f]{40,64}$/.test(r.export)
		&& typeof r.tree === "string" && /^[0-9a-f]{40,64}$/.test(r.tree)
		&& typeof r.patch_sha256 === "string" && HEX64.test(r.patch_sha256)
		&& (r.patch_id === undefined || (typeof r.patch_id === "string" && /^[0-9a-f]{40,64}$/.test(r.patch_id)))
		&& typeof r.acceptance_sha256 === "string" && HEX64.test(r.acceptance_sha256)
		&& Array.isArray(r.approved_classes) && r.approved_classes.every(isChangeClass)
		&& typeof r.reviewer === "string" && r.reviewer.trim() !== ""
		&& typeof r.time === "string" && r.time !== "";
}

/**
 * Atomically replace the bead's approval record; returns the legacy path, or null when it cannot be placed.
 * APPROVALPERCOMMIT1 (ompkit-x9msas.120): the record lands twice — once under the per-export file for its
 * exact export, once under the legacy per-ticket file as the latest — so a second approval on the same
 * ticket never deletes the first. Readers take the exact-export record first and fall back to the
 * latest, so records written before the per-export file existed keep binding.
 */
export function writeApproval(env: Readonly<Record<string, string | undefined>>, record: ApprovalRecord): string | null {
	const path = approvalPath(env, record.bead);
	const exact = approvalExportPath(env, record.bead, record.export);
	if (path === null || exact === null) return null;
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
	atomicReplaceBytes(exact, bytes, { mode: 0o600, durability: "none" });
	atomicReplaceBytes(path, bytes, { mode: 0o600, durability: "none" });
	return path;
}

/**
 * The approval record for one exact export, or null when absent, unreadable, not a schema-1 record
 * for that bead, or naming a different export. The file name already scopes the read; the
 * case-insensitive export match guards against a stale or hand-placed file under the same name.
 */
export function readApprovalForExport(env: Readonly<Record<string, string | undefined>>, bead: string, exportSha: string): ApprovalRecord | null {
	const path = approvalExportPath(env, bead, exportSha);
	if (path === null) return null;
	try {
		const doc: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!approvalRecordValid(doc, bead)) return null;
		return doc.export.toLowerCase() === exportSha.trim().toLowerCase() ? doc : null;
	} catch {
		return null;
	}
}

/**
 * The bead's approval record, or null when absent, unreadable or not a schema-1 record for that bead.
 * APPROVALPERCOMMIT1 (ompkit-x9msas.120): when a full export sha is given, the exact-export record is
 * read first and the legacy latest file is the fallback; without one, the latest is read as before.
 * The binding checks are unchanged, so an exact record for another export still refuses — a fallback
 * hit never counts one export's approval for another.
 */
export function readApproval(env: Readonly<Record<string, string | undefined>>, bead: string, exportSha?: string | null): ApprovalRecord | null {
	if (typeof exportSha === "string" && exportSha.trim() !== "") {
		const exact = readApprovalForExport(env, bead, exportSha);
		if (exact !== null) return exact;
	}
	const path = approvalPath(env, bead);
	if (path === null) return null;
	try {
		const doc: unknown = JSON.parse(readFileSync(path, "utf8"));
		return approvalRecordValid(doc, bead) ? doc : null;
	} catch {
		return null;
	}
}

/** The exact command that records an approval, quoted the same way in every refusal. */
export function approvalCommand(bead: string, exportSha?: string | null): string {
	return `omp-kit review approve ${bead} --export ${exportSha ?? "<sha>"} --json`;
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

// More than four times the observed 59.8 MB tracker export, without spooling a multi-GB patch.
const PATCH_SPOOL_LIMIT = 256 * 1024 * 1024;

export class ApprovalIdentityError extends Error {
	constructor(message: string, readonly remediation: string, options?: ErrorOptions) {
		super(message, options);
	}
}

/**
 * Hash one commit's diff and take its `git patch-id --verbatim` from the same bytes.
 * The spool descriptor is fed straight to `git patch-id` as stdin (no whole-diff
 * buffer is ever materialised), so the two identities can never drift apart.
 * An empty patch has no patch-id and refuses; a computed value that is not a
 * 40-64 hex patch-id also refuses, rather than being recorded as an identity
 * that can never match.
 */
function hashPatch(repo: string, commit: string, options: RunSyncOptions, limit: number): { patch_sha256: string; patch_id: string } {
	const command = ["git", "-C", repo, "diff-tree", "--no-commit-id", "--root", "-p", "-r", commit, "--"];
	let digest: string | undefined;
	let patchId: string | undefined;
	const result = runSyncToFile(command, { ...options, max_stdout_bytes: limit }, (fd, bytes) => {
		const hash = createHash("sha256");
		const chunk = Buffer.allocUnsafe(Math.min(bytes, 64 * 1024));
		for (let offset = 0; offset < bytes;) {
			const read = readSync(fd, chunk, 0, Math.min(chunk.length, bytes - offset), offset);
			if (read === 0) throw new Error("patch spool ended before its reported size");
			hash.update(chunk.subarray(0, read));
			offset += read;
		}
		digest = hash.digest("hex");
		if (bytes > 0) {
			// The spool descriptor is copied to an owned temp file (chunked, never
			// buffered whole) and `git patch-id` reads it back through a constant-shell
			// stdin redirect of the same shape runSyncToFile uses for its own child:
			// the shell only redirects stdin from a path argv supplies, argv carries
			// no shell text, and the diff is never held in memory.
			const scratch = ownedTmp("approval-patch-id");
			try {
				const spoolPath = join(scratch.path, "patch.diff");
				const out = openSync(spoolPath, "wx+", 0o600);
				try {
					const chunk = Buffer.allocUnsafe(Math.min(bytes, 64 * 1024));
					let offset = 0;
					while (offset < bytes) {
						const read = readSync(fd, chunk, 0, Math.min(chunk.length, bytes - offset), offset);
						if (read === 0) throw new Error("patch spool ended before its reported size");
						let written = 0;
						while (written < read) {
							const n = writeSync(out, chunk, written, read - written, offset + written);
							if (n === 0) throw new Error("patch spool copy stalled");
							written += n;
						}
						offset += read;
					}
				} finally {
					closeSync(out);
				}
				const shell = process.platform === "darwin" ? ["/bin/zsh", "-f"] : ["/bin/sh"];
				const spawned = runSync([...shell, "-c", 'file=$1; shift; exec "$@" < "$file"',
					"kitlib-patch-id", spoolPath, "git", "-C", repo, "patch-id", "--verbatim"],
					{ ...options, max_output_bytes: 8 * 1024 });
				const first = spawned.rc === 0 ? text(spawned.stdout).trim().split(/\s+/)[0] : undefined;
				if (first === undefined || !/^[0-9a-f]{40,64}$/.test(first))
					throw new ApprovalIdentityError(`git patch-id --verbatim did not answer for export ${commit}`,
						"Resolve the reported Git error before retrying.");
				patchId = first;
			} finally {
				scratch.cleanup();
			}
		}
	});
	// The file sink marks its kernel cap as truncated even when the pipe capture did not kill Git.
	if (result.truncated && !result.killed)
		throw new ApprovalIdentityError(`Patch for export ${commit} is at least ${limit} bytes; the patch spool limit is ${limit} bytes`,
			"Split the export into smaller patches and approve the new commits.");
	if (result.rc !== 0 || digest === undefined) {
		const reason = result.timed_out ? "timed out" : result.truncated ? "Git diagnostics exceeded the capture limit"
			: text(result.stderr).trim() || `Git exited with status ${result.rc} without a complete patch`;
		throw new Error(reason);
	}
	if (patchId === undefined)
		throw new ApprovalIdentityError(`Patch for export ${commit} is empty; an empty change has no patch-id to bind`,
			"Approve a commit that changes something, or do not approve an empty export.");
	return { patch_sha256: digest, patch_id: patchId };
}

/** One commit's tree, patch digest and changed paths; null when git cannot read the commit tree. */
export function changeIdentity(repo: string, commit: string, env: Readonly<Record<string, string>> = process.env as Record<string, string>, patchSpoolLimit = PATCH_SPOOL_LIMIT): ChangeIdentity | null {
	const options = { deadline_s: 60, max_output_bytes: 1 << 22, env: { ...env } };
	const git = (args: string[]) => runSync(["git", "-C", repo, ...args], options);
	const tree = git(["rev-parse", `${commit}^{tree}`]);
	if (tree.rc !== 0) return null;
	const paths = git(["diff-tree", "--no-commit-id", "--root", "-r", "--name-only", commit, "--"]);
	if (paths.rc !== 0) {
		const reason = paths.timed_out ? "timed out" : paths.truncated ? "changed paths or Git diagnostics exceeded 4 MiB"
			: text(paths.stderr).trim() || `Git exited with status ${paths.rc}`;
		throw new ApprovalIdentityError(`Cannot list changed paths for export ${commit}: ${reason}`,
			"Resolve the reported Git path-list error before retrying. If the path list exceeds 4 MiB, split the export.");
	}
	let patchFacts: { patch_sha256: string; patch_id: string };
	try {
		patchFacts = hashPatch(repo, commit, options, Math.min(patchSpoolLimit, PATCH_SPOOL_LIMIT));
	} catch (error) {
		if (error instanceof ApprovalIdentityError) throw error;
		throw new ApprovalIdentityError(`Cannot hash the patch for export ${commit}: ${error instanceof Error ? error.message : String(error)}`,
			"Resolve the reported Git or temporary storage error before retrying.", { cause: error });
	}
	const changed = text(paths.stdout).split("\n").map(line => line.trim()).filter(line => line !== "");
	return {
		commit,
		tree: text(tree.stdout).trim(),
		patch_sha256: patchFacts.patch_sha256,
		patch_id: patchFacts.patch_id,
		paths: changed,
		classes: classifyChangePaths(changed),
	};
}

export type ApprovalCode = "APPROVAL_MISSING" | "APPROVAL_BY_AUTHOR" | "ACCEPTANCE_CHANGED_SINCE_APPROVAL" | "APPROVAL_BINDS_OTHER_DIFF" | "GATE_APPROVAL_REQUIRED";

export interface ApprovalFinding { code: ApprovalCode; detail: string; remedy: string; fix: string[] }

export interface ApprovalInput {
	bead: string;
	assignee: string | null;
	/** Informational only: the caller's name is a free string, so it never decides a refusal; the record does. */
	actor: string | null;
	/** The bead's parsed acceptance boxes: the digest is recomputed from them at every close. */
	boxes: readonly ParsedBox[];
	record: ApprovalRecord | null;
	/** The export commit under judgement, when the caller knows it (verify does; a standalone preflight may not). */
	identity: ChangeIdentity | null;
	/**
	 * The patch-id of the record's `export`, recomputed by the caller for a record written before
	 * `patch_id` was recorded. `approvalFindings` stays pure and never spawns git; `closeGate` fills
	 * this only when the record lacks `patch_id` and the reviewed commit is still readable.
	 */
	recordPatchId?: string | null;
}

/**
 * Every refusal that stops a close when the approval does not bind the acceptance and the change. Empty means the
 * record binds them and any actor may close (the reviewer is still the one who judged [v] boxes, and [live]/[after]
 * boxes still go to a non-author readback — those are verify's own unchanged rules).
 */
export function approvalFindings(input: ApprovalInput): ApprovalFinding[] {
	const out: ApprovalFinding[] = [];
	const command = approvalCommand(input.bead, input.identity?.commit ?? null);
	if (input.record === null) {
		// Strict at this trust level: `--actor` and a verifier label are strings any caller can type, so NO close is
		// admitted without a recorded approval. The record is the boundary, never the caller's name.
		out.push({
			code: "APPROVAL_MISSING",
			detail: `${input.bead} has no review approval binding its acceptance and change`,
			remedy: `the reviewer runs \`${command}\` on the exact export (it records the acceptance digest and the change identity), then close again`,
			fix: [],
		});
		return out;
	}
	const record = input.record;
	const assignee = input.assignee?.trim().toLowerCase() ?? "";
	if (assignee !== "" && record.reviewer.trim().toLowerCase() === assignee) {
		out.push({
			code: "APPROVAL_BY_AUTHOR",
			detail: `the approval record for ${input.bead} names ${record.reviewer}, its assignee; an author never approves their own change`,
			remedy: `a different registered seat runs \`${command}\``,
			fix: [],
		});
	}
	const digest = acceptanceDigest(input.boxes);
	if (record.acceptance_sha256 !== digest) {
		out.push({
			code: "ACCEPTANCE_CHANGED_SINCE_APPROVAL",
			detail: `${input.bead}'s acceptance boxes changed after the approval recorded at ${record.time} (approved ${record.acceptance_sha256.slice(0, 12)}, now ${digest.slice(0, 12)})`,
			remedy: `the reviewer re-records approval on the current boxes with \`${command}\`, or the boxes revert to the approved text`,
			fix: [],
		});
	}
	const identity = input.identity;
	if (identity !== null) {
		// A trivial rebase (D1, J-2026-12-21-05) moves lines above the hunk, so the tree and the raw
		// diff-tree bytes change while the hunk text and its context lines do not. Admit it when the
		// verbatim patch-id matches; a record written before patch_id existed recomputes the reviewed
		// commit's patch-id when it is still readable, and falls back to tree/raw alone when it is not.
		const recordedPatchId = record.patch_id ?? input.recordPatchId;
		const bindsSameChange = identity.tree === record.tree
			|| identity.patch_sha256 === record.patch_sha256
			|| (recordedPatchId !== undefined && identity.patch_id === recordedPatchId);
		if (!bindsSameChange) {
			out.push({
				code: "APPROVAL_BINDS_OTHER_DIFF",
				detail: `the approval for ${input.bead} binds ${record.export} (tree ${record.tree.slice(0, 12)}), not export ${identity.commit} (tree ${identity.tree.slice(0, 12)}); a tree-identical re-parent or a trivial rebase with an unchanged patch-id is admitted, a different change is not`,
				remedy: `the reviewer approves this exact diff again with \`${command}\``,
				fix: [],
			});
		}
		const uncovered = identity.classes.filter(cls => !record.approved_classes.includes(cls));
		if (uncovered.length > 0) {
			out.push({
				code: "GATE_APPROVAL_REQUIRED",
				detail: `export ${identity.commit} changes ${uncovered.join(", ")} files, which need a separate non-author approval; the record covers [${record.approved_classes.join(", ") || "no classes"}]`,
				remedy: `the reviewer re-records approval covering every detected class with \`${command} --approve-classes ${identity.classes.join(",")}\``,
				fix: [],
			});
		}
	}
	return out;
}

/** The close-gate codes `verify` turns into its own result codes; a finding with any of them refuses the close. */
export const APPROVAL_CLOSE_CODES: readonly ApprovalCode[] = ["APPROVAL_MISSING", "APPROVAL_BY_AUTHOR", "ACCEPTANCE_CHANGED_SINCE_APPROVAL", "APPROVAL_BINDS_OTHER_DIFF", "GATE_APPROVAL_REQUIRED"];

/**
 * The one close-gate entry point: the first refusal that stops a close, or null when the record binds the acceptance
 * and the change. Called only where a close would actually happen, so grammar, status and publication refusals keep
 * the order they always had.
 */
export function closeGate(input: { bead: string; assignee: string | null; boxes: readonly ParsedBox[]; repo: string; export: string; env: Readonly<Record<string, string>> }): ApprovalFinding | null {
	let identity: ChangeIdentity | null;
	try {
		identity = changeIdentity(input.repo, input.export, input.env);
	} catch (error) {
		if (!(error instanceof ApprovalIdentityError)) throw error;
		return { code: "APPROVAL_BINDS_OTHER_DIFF", detail: error.message, remedy: error.remediation, fix: [] };
	}
	const record = readApproval(input.env, input.bead, input.export);
	let recordPatchId: string | null | undefined;
	if (record !== null && record.patch_id === undefined) {
		// Old schema-1 record: recompute the reviewed commit's patch-id only when it is still
		// readable. Any failure leaves the fallback unset, so the tree/raw checks decide alone.
		try {
			const reviewed = changeIdentity(input.repo, record.export, input.env);
			recordPatchId = reviewed === null ? null : reviewed.patch_id;
		} catch {
			recordPatchId = null;
		}
	}
	const findings = approvalFindings({
		bead: input.bead, assignee: input.assignee, actor: null, boxes: input.boxes,
		record, identity, recordPatchId,
	});
	return findings[0] ?? null;
}

export interface BoundReplayInput {
	env: Readonly<Record<string, string | undefined>>;
	repo: string;
	tracker: string;
	bead: string;
	assignee: string | null;
	boxes: readonly ParsedBox[];
	record: ApprovalRecord | null;
	done: DoneBinding;
	now?: number;
}

export type BoundReplayResult =
	| { ok: true; record: ApprovalRecord; attempt: VerifyProjectedAttempt }
	| { ok: false; detail: string };

/**
 * BOUNDREPLAY1 (C43 + UNOWNEDCLOSE1): the non-author route that lets a rework bead reach in_review without
 * the assignee's self-replay receipt. Both a non-author approval binding the hand-over export and current
 * acceptance, and a finalized non-author PASS replay in the verify ledger bound to the same change, box set
 * and acceptance, must hold. The approval's export is the hand-over change; a replay export binds it by the
 * same tree/patch_sha256/patch_id rule approvalFindings uses. The DONE line binds to either export.
 */
export function boundReplayCheck(input: BoundReplayInput): BoundReplayResult {
	const { env, bead, assignee, boxes, record } = input;
	const assigneeLower = assignee?.trim().toLowerCase() ?? "";
	const digest = acceptanceDigest(boxes);
	if (record === null) return { ok: false, detail: `${bead} has no non-author approval record binding its acceptance and export` };
	if (assigneeLower !== "" && record.reviewer.trim().toLowerCase() === assigneeLower) {
		return { ok: false, detail: `the approval record for ${bead} names ${record.reviewer}, its assignee; an author never approves their own change` };
	}
	if (record.acceptance_sha256 !== digest) {
		return { ok: false, detail: `the approval record for ${bead} binds acceptance ${record.acceptance_sha256.slice(0, 12)}, not the current boxes (${digest.slice(0, 12)})` };
	}
	let approvalIdentity: ChangeIdentity | null;
	try {
		approvalIdentity = changeIdentity(input.repo, record.export, env as Readonly<Record<string, string>>);
	} catch (error) {
		if (!(error instanceof ApprovalIdentityError)) throw error;
		return { ok: false, detail: error.message };
	}
	if (approvalIdentity === null) return { ok: false, detail: `the approval export ${record.export} for ${bead} cannot be read in ${input.repo}` };
	const findings = approvalFindings({
		bead, assignee, actor: null, boxes, record, identity: approvalIdentity,
		recordPatchId: approvalIdentity.patch_id,
	});
	if (findings.length > 0) return { ok: false, detail: findings[0]!.detail };
	const recordedPatchId = record.patch_id ?? approvalIdentity.patch_id;
	const required = boxes.filter(box => box.letter !== "v" && box.phase !== "live" && box.phase !== "after");
	const stateRoot = resolveVerifyStateRoot(env);
	if (stateRoot === null) return { ok: false, detail: `no usable kit state dir to read ${bead}'s verify ledger from; set HOME or an absolute XDG_STATE_HOME` };
	let attempts: VerifyProjectedAttempt[];
	try {
		attempts = inspectVerifyLedger(stateRoot, input.now ?? Date.now(), input.tracker).attempts;
	} catch (error) {
		return { ok: false, detail: `the verify ledger could not be read: ${error instanceof Error ? error.message : String(error)}` };
	}
	let replay: VerifyProjectedAttempt | null = null;
	for (const attempt of attempts) {
		if (attempt.context.bead !== bead || attempt.context.tracker !== input.tracker) continue;
		if (!attempt.complete || attempt.integrity !== "KNOWN") continue;
		if (attempt.outcome !== "PASS" || attempt.replayed !== true) continue;
		if (assigneeLower !== "" && attempt.context.verifier.actor.trim().toLowerCase() === assigneeLower) continue;
		if (attempt.acceptance_sha256 !== digest) continue;
		if (attempt.export_commit === null) continue;
		let identity: ChangeIdentity | null;
		try {
			identity = changeIdentity(input.repo, attempt.export_commit, env as Readonly<Record<string, string>>);
		} catch (error) {
			if (!(error instanceof ApprovalIdentityError)) throw error;
			continue;
		}
		if (identity === null) continue;
		const binds = identity.tree === record.tree
			|| identity.patch_sha256 === record.patch_sha256
			|| (recordedPatchId !== undefined && identity.patch_id === recordedPatchId);
		if (!binds) continue;
		const boxesPass = required.every(box => (attempt.boxes ?? []).some(evidence => evidence.index === box.index && evidence.pass === true
			&& (evidence.letter === null || box.letter === null || evidence.letter === box.letter)));
		if (!boxesPass) continue;
		replay = attempt;
		break;
	}
	if (replay === null) {
		return { ok: false, detail: `no finalized non-author PASS replay in the verify ledger binds ${bead}'s non-author approval export ${record.export} and current acceptance (${digest.slice(0, 12)}) for tracker ${input.tracker}` };
	}
	const replayExport = replay.export_commit!;
	if (input.done.refs.length > 0) {
		return { ok: false, detail: `the transition comment's DONE line names ${input.done.refs.join(", ")}, which is not a commit sha: name a sha of the approval export ${record.export} or the bound replay export ${replayExport}` };
	}
	const approvalLower = record.export.toLowerCase();
	const replayLower = replayExport.toLowerCase();
	const stray = input.done.shas.filter(sha => !approvalLower.startsWith(sha) && !replayLower.startsWith(sha));
	if (stray.length > 0) {
		return { ok: false, detail: `the transition comment's DONE line names ${stray.join(", ")}, but neither the approval export ${record.export} nor the bound replay export ${replayExport} starts with it` };
	}
	return { ok: true, record, attempt: replay };
}

export interface NonAuthorReplayRouteInput {
	env: Readonly<Record<string, string | undefined>>;
	repo: string;
	tracker: string;
	bead: string;
	assignee: string | null;
	boxes: readonly ParsedBox[];
	done: DoneBinding;
	trackerFlag: string;
	why: string;
}

export type NonAuthorReplayRouteResult =
	| { ok: true; note: string }
	| { ok: false; refusal: string };

/** The guard's refusal names both exits: the assignee --self-replay command, and this non-author route. */
export function nonAuthorReplayRoute(input: NonAuthorReplayRouteInput): NonAuthorReplayRouteResult {
	// APPROVALPERCOMMIT1 (ompkit-x9msas.120): a DONE line naming one full sha routes to that export's
	// exact record (an older approved export stays admissible after a newer approval lands); anything
	// else reads the latest, and both paths fall back to the legacy latest file when no exact record
	// exists. The bound-replay checks below still refuse an export no record binds.
	const full = input.done.shas.filter(sha => sha.length >= 40);
	const record = readApproval(input.env, input.bead, full.length === 1 ? full[0]! : null);
	const bound = boundReplayCheck({
		env: input.env, repo: input.repo, tracker: input.tracker, bead: input.bead, assignee: input.assignee,
		boxes: input.boxes, record, done: input.done,
	});
	if (bound.ok) {
		return { ok: true, note: `kit-flywheel-guard SELFREPLAYGATE1: ${input.bead} admitted on the non-author approval of export ${bound.record.export} (reviewer ${bound.record.reviewer}) and bound replay export ${bound.attempt.export_commit} (${bound.attempt.finalized_at}).` };
	}
	const known = record?.export ?? readReceipt(input.env, input.bead)?.export ?? null;
	const routeCommand = `omp-kit verify ${input.bead} --export ${known ?? "<sha>"}${input.trackerFlag} --actor <verifier>`;
	const nonAuthor = `To use the non-author route instead: the reviewer runs \`${approvalCommand(input.bead, known)}\`, then a non-author records a passing replay with \`${routeCommand}\`, then retry. The non-author route refused: ${bound.detail}.`;
	return { ok: false, refusal: `${input.why} ${nonAuthor}` };
}
