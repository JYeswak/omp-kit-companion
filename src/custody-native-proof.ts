/**
 * CUSTODYNATIVE1 (ompkit-22zhm): one fence for checkout custody mutations.
 *
 * A custody retirement is admitted only when the request is bound to the
 * native checkout instance id resolved from the ovnfs listing, the complete
 * bytes of every native diff path (status, mode and content digest, never a
 * clean flag or path list alone), and a retained canonical ref in the source
 * repository. The native remove carries both daemon predicates, then the
 * native state and the retained canonical ref are independently read back.
 * Every unknown, missing or changed field refuses and leaves custody in place.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { runSync } from "./kitlib/run.ts";

const GIT_DEADLINE_S = 10;
const GIT_MAX_OUTPUT = 1 << 20;
const REMOVE_DEADLINE_S = 5;
const CHECKOUT_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REMOVE_MAX_OUTPUT = 256 * 1024;
const MAX_COMPLETE_BYTES = 64 * 1024 * 1024;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const COMMIT_PATTERN = /^[0-9a-f]{40,64}$/;
const REF_PATTERN = /^refs\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SAFE_REV_PATTERN = /^(?:[0-9a-f]{40,64}|refs\/[A-Za-z0-9][A-Za-z0-9._/-]*|[A-Za-z0-9][A-Za-z0-9._-]*)$/;

export type CustodyDiffChange = { path: string; status: string };

export type CustodyBytesImage = {
	complete: boolean;
	sha256: string | null;
	bytes: number;
	reason?: string;
};

export type CustodyNativeIdentity = { instance: string | null; writeGeneration: string | null };

export type CustodyMutationProof = {
	name: string;
	nativeInstance: string;
	writeGeneration: string;
	completeBytesSha256: string;
	retainedRef: string;
	retainedCommit: string;
};

export type CustodyProofRefusalCode =
	| "CUSTODY_NATIVE_INSTANCE_MISMATCH"
	| "CUSTODY_GENERATION_UNPROVEN"
	| "CUSTODY_WRITE_GENERATION_MISMATCH"
	| "CUSTODY_BYTES_INCOMPLETE"
	| "CUSTODY_BYTES_MISMATCH"
	| "CUSTODY_RETAINED_REF_UNRESOLVED"
	| "CUSTODY_MUTATION_REFUSED"
	| "CUSTODY_READBACK_MISMATCH";

export type CustodyMutationOutcome =
	| { ok: true; proof: CustodyMutationProof }
	| { ok: false; code: CustodyProofRefusalCode; message: string; mutationApplied: boolean };

export type CustodyMutationRequest = {
	name: string;
	nativeInstance: string;
	writeGeneration: string;
	completeBytesSha256: string;
	retainedRef: string;
	retainedCommit: string;
};

export type CustodyMutationDeps = {
	readNativeIdentity: (name: string) => CustodyNativeIdentity | null;
	readCompleteBytes: (name: string, nativeInstance: string) => CustodyBytesImage;
	readRetainedRef: (ref: string, commit: string) => boolean;
	mutate: (proof: CustodyMutationProof) => boolean;
	readback: (proof: CustodyMutationProof) => { nativeInstancePresent: boolean; retainedOk: boolean };
};

export type CustodyRemovalInput = {
	repo: string;
	name: string;
	checkoutRoot: string;
	listedInstance: string | null;
	touched: string | null;
	landedRev: string;
	changes: readonly CustodyDiffChange[];
	readNativeIdentity: (name: string) => CustodyNativeIdentity | null;
	readCompleteBytes?: (checkoutRoot: string, changes: readonly CustodyDiffChange[]) => CustodyBytesImage;
	remove: (fence: { instance: string; touched: string | null }) => boolean;
	readbackInstance: (name: string, instance: string) => "present" | "absent" | "unknown";
};

export type CustodyRemovalOutcome =
	| { ok: true; proof: CustodyMutationProof }
	| { ok: false; stage: "proof" | "mutate" | "readback"; code: CustodyProofRefusalCode; message: string; mutationApplied: boolean };

function validRef(ref: string): boolean {
	return REF_PATTERN.test(ref) && !ref.includes("..") && !ref.includes("//") && !ref.includes("@{")
		&& !ref.endsWith("/") && !ref.endsWith(".lock");
}

function validCommit(commit: string): boolean {
	return COMMIT_PATTERN.test(commit);
}

function refusal(code: CustodyProofRefusalCode, message: string, mutationApplied = false): CustodyMutationOutcome {
	return { ok: false, code, message, mutationApplied };
}

function gitRead(repo: string, args: readonly string[]): { ok: boolean; text: string } {
	const run = runSync(["git", "--no-replace-objects", "-C", repo, ...args], {
		deadline_s: GIT_DEADLINE_S,
		max_output_bytes: GIT_MAX_OUTPUT,
	});
	if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return { ok: false, text: "" };
	return { ok: true, text: new TextDecoder().decode(run.stdout).trim() };
}

/**
 * Resolve the retained canonical ref for a landed revision without trusting a
 * label: the revision must name an existing commit in the canonical
 * repository, and a canonical `refs/...` ref must still contain it.
 */
export function resolveRetainedCanonicalRef(repo: string, landedRev: string): { ref: string; commit: string } | null {
	const rev = typeof landedRev === "string" ? landedRev.trim() : "";
	if (rev === "" || !SAFE_REV_PATTERN.test(rev) || rev.startsWith("-") || rev.includes("..") || rev.includes("@{")) return null;
	const resolved = gitRead(repo, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
	if (!resolved.ok || !validCommit(resolved.text)) return null;
	const commit = resolved.text;
	const type = gitRead(repo, ["cat-file", "-t", commit]);
	if (!type.ok || type.text !== "commit") return null;
	if (validRef(rev)) return { ref: rev, commit };
	const contained = gitRead(repo, ["for-each-ref", "--format=%(refname)", "--contains", commit, "--sort=refname"]);
	if (!contained.ok) return null;
	const ref = contained.text.split("\n").map((line) => line.trim())
		.find((line) => validRef(line) && !line.endsWith("/HEAD"));
	return ref === undefined ? null : { ref, commit };
}

/** True only when `ref` resolves in the canonical repository and still reaches `commit`. */
export function isRetainedCanonicalCommit(repo: string, ref: string, commit: string): boolean {
	if (!validRef(ref) || !validCommit(commit)) return false;
	const tip = gitRead(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
	if (!tip.ok || !validCommit(tip.text)) return false;
	if (tip.text === commit) return true;
	const ancestor = runSync(["git", "--no-replace-objects", "-C", repo, "merge-base", "--is-ancestor", commit, tip.text], {
		deadline_s: GIT_DEADLINE_S,
		max_output_bytes: 64 * 1024,
	});
	return ancestor.rc === 0 && !ancestor.timed_out && !ancestor.killed && !ancestor.truncated;
}

function checkoutPathInsideRoot(root: string, rel: string): string | null {
	if (rel === "" || rel.length > 4096 || rel.includes("\u0000") || isAbsolute(rel)) return null;
	const base = resolve(root);
	const full = resolve(base, rel);
	return full === base || full.startsWith(`${base}${sep}`) ? full : null;
}

function parentResolvesInsideRoot(root: string, full: string): boolean {
	let realRoot: string;
	try {
		realRoot = realpathSync(root);
	} catch {
		return false;
	}
	let current = dirname(full);
	for (let depth = 0; depth < 64; depth += 1) {
		try {
			const real = realpathSync(current);
			return real === realRoot || real.startsWith(`${realRoot}${sep}`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
			const parent = dirname(current);
			if (parent === current) return false;
			current = parent;
		}
	}
	return false;
}

/**
 * Digest the complete custody bytes for every native diff path: status, path,
 * mode, byte length and content sha256 (absent/links included), bounded. Any
 * invalid, escaping, non-regular or unreadable path makes the image incomplete.
 */
export function custodyBytesDigest(checkoutRoot: string, changes: readonly CustodyDiffChange[]): CustodyBytesImage {
	const incomplete = (reason: string, bytes = 0): CustodyBytesImage => ({ complete: false, sha256: null, bytes, reason });
	if (!Array.isArray(changes)) return incomplete("invalid-changes");
	const sorted = [...changes].sort((a, b) => a.path.localeCompare(b.path) || a.status.localeCompare(b.status));
	const entries: string[] = [];
	let total = 0;
	for (const change of sorted) {
		if (typeof change?.path !== "string" || typeof change?.status !== "string") return incomplete("invalid-change", total);
		const full = checkoutPathInsideRoot(checkoutRoot, change.path);
		if (full === null) return incomplete("unsafe-path", total);
		if (!parentResolvesInsideRoot(checkoutRoot, full)) return incomplete("path-escapes-checkout", total);
		let stat;
		try {
			stat = lstatSync(full);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				if (change.status !== "D") return incomplete(`missing-bytes-${change.status}`, total);
				entries.push(`${change.status}\0${change.path}\0absent`);
				continue;
			}
			return incomplete("stat-failed", total);
		}
		if (stat.isFile()) {
			if (stat.size > MAX_COMPLETE_BYTES - total) return incomplete("byte-budget-exceeded", total);
			let data: Buffer;
			try {
				data = readFileSync(full);
			} catch {
				return incomplete("read-failed", total);
			}
			if (data.length > MAX_COMPLETE_BYTES - total) return incomplete("byte-budget-exceeded", total);
			total += data.length;
			const hash = createHash("sha256").update(data).digest("hex");
			const mode = (stat.mode & 0o111) !== 0 ? "100755" : "100644";
			entries.push(`${change.status}\0${change.path}\0${mode}\0${data.length}\0${hash}`);
			continue;
		}
		if (stat.isSymbolicLink()) {
			let target: string;
			try {
				target = readlinkSync(full);
			} catch {
				return incomplete("readlink-failed", total);
			}
			const bytes = Buffer.byteLength(target, "utf8");
			if (bytes > MAX_COMPLETE_BYTES - total) return incomplete("byte-budget-exceeded", total);
			total += bytes;
			const hash = createHash("sha256").update(target, "utf8").digest("hex");
			entries.push(`${change.status}\0${change.path}\0link\0${bytes}\0${hash}`);
			continue;
		}
		return incomplete("non-regular-path", total);
	}
	const digest = createHash("sha256").update(entries.join("\0\u0001"), "utf8").digest("hex");
	return { complete: true, sha256: digest, bytes: total };
}

/** The one fence: bind the expected proof to fresh native reads, mutate, then read back. */
export function fenceCustodyMutation(request: CustodyMutationRequest, deps: CustodyMutationDeps): CustodyMutationOutcome {
	const name = typeof request.name === "string" ? request.name : "";
	const expectedInstance = typeof request.nativeInstance === "string" ? request.nativeInstance : "";
	const expectedGeneration = typeof request.writeGeneration === "string" ? request.writeGeneration : "";
	if (expectedInstance === "") return refusal("CUSTODY_NATIVE_INSTANCE_MISMATCH", `custody mutation ${name}: native instance id is missing`);
	if (expectedGeneration === "") return refusal("CUSTODY_GENERATION_UNPROVEN", `custody mutation ${name}: write generation is missing`);
	const identity = deps.readNativeIdentity(name);
	if (identity === null || typeof identity.instance !== "string" || identity.instance === "" || identity.instance !== expectedInstance) {
		return refusal("CUSTODY_NATIVE_INSTANCE_MISMATCH", `custody mutation ${name}: native instance ${JSON.stringify(identity?.instance ?? null)} does not match bound instance ${JSON.stringify(expectedInstance)}`);
	}
	if (typeof identity.writeGeneration !== "string" || identity.writeGeneration === "") {
		return refusal("CUSTODY_GENERATION_UNPROVEN", `custody mutation ${name}: native write generation is missing`);
	}
	if (identity.writeGeneration !== expectedGeneration) {
		return refusal("CUSTODY_WRITE_GENERATION_MISMATCH", `custody mutation ${name}: native write generation ${JSON.stringify(identity.writeGeneration)} does not match bound generation ${JSON.stringify(expectedGeneration)}`);
	}
	const nativeInstance = identity.instance;
	const bytes = deps.readCompleteBytes(name, nativeInstance);
	if (!bytes.complete || typeof bytes.sha256 !== "string" || !SHA256_PATTERN.test(bytes.sha256)) {
		return refusal("CUSTODY_BYTES_INCOMPLETE", `custody mutation ${name}: complete custody bytes could not be proven (${bytes.reason ?? "incomplete"})`);
	}
	if (!SHA256_PATTERN.test(request.completeBytesSha256) || bytes.sha256 !== request.completeBytesSha256) {
		return refusal("CUSTODY_BYTES_MISMATCH", `custody mutation ${name}: complete custody bytes digest does not match the bound digest`);
	}
	if (!validRef(request.retainedRef) || !validCommit(request.retainedCommit)) {
		return refusal("CUSTODY_RETAINED_REF_UNRESOLVED", `custody mutation ${name}: retained canonical ref is not a valid canonical ref and commit`);
	}
	if (deps.readRetainedRef(request.retainedRef, request.retainedCommit) !== true) {
		return refusal("CUSTODY_RETAINED_REF_UNRESOLVED", `custody mutation ${name}: canonical ref ${request.retainedRef} does not retain ${request.retainedCommit}`);
	}
	const proof: CustodyMutationProof = {
		name, nativeInstance, writeGeneration: expectedGeneration, completeBytesSha256: bytes.sha256,
		retainedRef: request.retainedRef, retainedCommit: request.retainedCommit,
	};
	if (deps.mutate(proof) !== true) return refusal("CUSTODY_MUTATION_REFUSED", `custody mutation ${name}: native mutation refused for instance ${nativeInstance}`);
	const readback = deps.readback(proof);
	if (readback.nativeInstancePresent !== false || readback.retainedOk !== true) {
		return refusal("CUSTODY_READBACK_MISMATCH", `custody mutation ${name}: independent readback did not confirm removed instance and retained canonical ref (instancePresent=${String(readback.nativeInstancePresent)}, retained=${String(readback.retainedOk)})`, true);
	}
	return { ok: true, proof };
}

/** Checkout removal adapter: native listing + complete diff bytes + retained canonical ref + readback. */
export function fenceCustodyRemoval(input: CustodyRemovalInput): CustodyRemovalOutcome {
	const listedInstance = typeof input.listedInstance === "string" && input.listedInstance !== "" ? input.listedInstance : "";
	if (listedInstance === "") {
		return { ok: false, stage: "proof", code: "CUSTODY_NATIVE_INSTANCE_MISMATCH", message: `native checkout instance id is missing for ${input.name}; custody retained`, mutationApplied: false };
	}
	const writeGeneration = typeof input.touched === "string" && input.touched !== "" ? input.touched : "";
	if (writeGeneration === "") {
		return { ok: false, stage: "proof", code: "CUSTODY_GENERATION_UNPROVEN", message: `write generation (touched) is missing for ${input.name}; custody retained`, mutationApplied: false };
	}
	const changes = Array.isArray(input.changes) ? input.changes : [];
	if (changes.length === 0) {
		return { ok: false, stage: "proof", code: "CUSTODY_BYTES_INCOMPLETE", message: `empty diff has no complete custody bytes for ${input.name}; custody retained`, mutationApplied: false };
	}
	const retained = resolveRetainedCanonicalRef(input.repo, input.landedRev);
	if (retained === null) {
		return { ok: false, stage: "proof", code: "CUSTODY_RETAINED_REF_UNRESOLVED", message: `landed revision ${input.landedRev.slice(0, 12)} is not retained by a canonical ref; custody retained`, mutationApplied: false };
	}
	const readBytes = input.readCompleteBytes ?? custodyBytesDigest;
	const expected = readBytes(input.checkoutRoot, changes);
	if (!expected.complete || expected.sha256 === null) {
		return { ok: false, stage: "proof", code: "CUSTODY_BYTES_INCOMPLETE", message: `complete custody bytes could not be proven (${expected.reason ?? "incomplete"}); custody retained`, mutationApplied: false };
	}
	const outcome = fenceCustodyMutation({
		name: input.name, nativeInstance: listedInstance, writeGeneration, completeBytesSha256: expected.sha256,
		retainedRef: retained.ref, retainedCommit: retained.commit,
	}, {
		readNativeIdentity: input.readNativeIdentity,
		readCompleteBytes: () => readBytes(input.checkoutRoot, changes),
		readRetainedRef: (ref, commit) => isRetainedCanonicalCommit(input.repo, ref, commit),
		mutate: (proof) => input.remove({ instance: proof.nativeInstance, touched: proof.writeGeneration }),
		readback: (proof) => ({
			nativeInstancePresent: input.readbackInstance(proof.name, proof.nativeInstance) !== "absent",
			retainedOk: isRetainedCanonicalCommit(input.repo, proof.retainedRef, proof.retainedCommit),
		}),
	});
	if (outcome.ok) return outcome;
	const stage = outcome.code === "CUSTODY_MUTATION_REFUSED" ? "mutate" : outcome.code === "CUSTODY_READBACK_MISMATCH" ? "readback" : "proof";
	return { ...outcome, stage };
}

/** The one native deleter for land reaping: both daemon predicates ride along. */
export function removeNativeCheckout(cwd: string, name: string, fence: { instance: string; touched: string | null }): boolean {
	if (!CHECKOUT_NAME_PATTERN.test(name) || fence.instance === "" || typeof fence.touched !== "string" || fence.touched === "") return false;
	try {
		const args = ["ovnfs", "rm", name, "--if-id", fence.instance, "--if-touched", fence.touched];
		const run = runSync(args, { cwd, deadline_s: REMOVE_DEADLINE_S, max_output_bytes: REMOVE_MAX_OUTPUT });
		return !run.timed_out && !run.killed && !run.truncated && run.rc === 0;
	} catch {
		return false;
	}
}
