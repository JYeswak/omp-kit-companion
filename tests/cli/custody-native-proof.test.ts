// Affected-test source dependencies: src/custody-native-proof.ts src/ovnfs-checkouts.ts
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	custodyBytesDigest, fenceCustodyMutation, fenceCustodyRemoval, isRetainedCanonicalCommit, resolveRetainedCanonicalRef,
	type CustodyMutationDeps, type CustodyMutationRequest,
} from "../../src/custody-native-proof.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const PROOF_INSTANCE = "native-9f3c2a";
const PROOF_DIGEST = "a".repeat(64);
const PROOF_COMMIT = "b".repeat(40);
const PROOF_REF = "refs/heads/main";

function request(over: Partial<CustodyMutationRequest> = {}): CustodyMutationRequest {
	return {
		name: "co-proof",
		nativeInstance: PROOF_INSTANCE,
		completeBytesSha256: PROOF_DIGEST,
		retainedRef: PROOF_REF,
		retainedCommit: PROOF_COMMIT,
		...over,
	};
}

function deps(over: Partial<CustodyMutationDeps> = {}): { deps: CustodyMutationDeps; mutations: () => number; readbacks: () => number } {
	let mutations = 0;
	let readbacks = 0;
	const value: CustodyMutationDeps = {
		readNativeInstance: over.readNativeInstance ?? (() => PROOF_INSTANCE),
		readCompleteBytes: over.readCompleteBytes ?? (() => ({ complete: true, sha256: PROOF_DIGEST, bytes: 12 })),
		readRetainedRef: over.readRetainedRef ?? (() => true),
		mutate: (proof) => { mutations += 1; return over.mutate ? over.mutate(proof) : true; },
		readback: (proof) => { readbacks += 1; return over.readback ? over.readback(proof) : { nativeInstancePresent: false, retainedOk: true }; },
	};
	return { deps: value, mutations: () => mutations, readbacks: () => readbacks };
}

test("CUSTODYNATIVE1 planted: wrong native instance custody is refused before any mutation", () => {
	const wrong = deps({ readNativeInstance: () => "native-other" });
	const outcome = fenceCustodyMutation(request(), wrong.deps);
	expect(outcome.ok).toBe(false);
	if (!outcome.ok) expect(outcome.code).toBe("CUSTODY_NATIVE_INSTANCE_MISMATCH");
	expect(wrong.mutations()).toBe(0);
	expect(wrong.readbacks()).toBe(0);

	const missing = deps({ readNativeInstance: () => null });
	const absent = fenceCustodyMutation(request(), missing.deps);
	expect(absent.ok).toBe(false);
	if (!absent.ok) expect(absent.code).toBe("CUSTODY_NATIVE_INSTANCE_MISMATCH");
	expect(missing.mutations()).toBe(0);

	const empty = deps();
	const unbound = fenceCustodyMutation(request({ nativeInstance: "" }), empty.deps);
	expect(unbound.ok).toBe(false);
	if (!unbound.ok) expect(unbound.code).toBe("CUSTODY_NATIVE_INSTANCE_MISMATCH");
	expect(empty.mutations()).toBe(0);
});

test("CUSTODYNATIVE1 planted: incomplete or mismatched complete custody bytes are refused", () => {
	const incomplete = deps({ readCompleteBytes: () => ({ complete: false, sha256: null, bytes: 0, reason: "truncated" }) });
	const partial = fenceCustodyMutation(request(), incomplete.deps);
	expect(partial.ok).toBe(false);
	if (!partial.ok) expect(partial.code).toBe("CUSTODY_BYTES_INCOMPLETE");
	expect(incomplete.mutations()).toBe(0);

	const mismatch = deps({ readCompleteBytes: () => ({ complete: true, sha256: "c".repeat(64), bytes: 12 }) });
	const changed = fenceCustodyMutation(request(), mismatch.deps);
	expect(changed.ok).toBe(false);
	if (!changed.ok) expect(changed.code).toBe("CUSTODY_BYTES_MISMATCH");
	expect(mismatch.mutations()).toBe(0);

	const tmp = ownedTmp("custody-bytes");
	try {
		writeFileSync(join(tmp.path, "owned.txt"), "landed bytes\n");
		const first = custodyBytesDigest(tmp.path, [{ path: "owned.txt", status: "M" }]);
		expect(first.complete).toBe(true);
		expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
		writeFileSync(join(tmp.path, "owned.txt"), "mutated bytes\n");
		const second = custodyBytesDigest(tmp.path, [{ path: "owned.txt", status: "M" }]);
		expect(second.complete).toBe(true);
		expect(second.sha256).not.toBe(first.sha256);
		const escaped = custodyBytesDigest(tmp.path, [{ path: "../outside.txt", status: "M" }]);
		expect(escaped.complete).toBe(false);
		expect(escaped.sha256).toBeNull();
		const missing = custodyBytesDigest(tmp.path, [{ path: "deleted.txt", status: "D" }]);
		expect(missing.complete).toBe(true);
		expect(missing.sha256).toMatch(/^[0-9a-f]{64}$/);
	} finally {
		tmp.cleanup();
	}
});

test("CUSTODYNATIVE1 planted: unresolved retained canonical ref and failed readback are refused", () => {
	const unresolved = deps({ readRetainedRef: () => false });
	const noRef = fenceCustodyMutation(request(), unresolved.deps);
	expect(noRef.ok).toBe(false);
	if (!noRef.ok) expect(noRef.code).toBe("CUSTODY_RETAINED_REF_UNRESOLVED");
	expect(unresolved.mutations()).toBe(0);

	const malformed = deps();
	const badPair = fenceCustodyMutation(request({ retainedRef: "heads/main" }), malformed.deps);
	expect(badPair.ok).toBe(false);
	if (!badPair.ok) expect(badPair.code).toBe("CUSTODY_RETAINED_REF_UNRESOLVED");
	expect(malformed.mutations()).toBe(0);

	const refused = deps({ mutate: () => false });
	const noMutation = fenceCustodyMutation(request(), refused.deps);
	expect(noMutation.ok).toBe(false);
	if (!noMutation.ok) expect(noMutation.code).toBe("CUSTODY_MUTATION_REFUSED");

	const stale = deps({ readback: () => ({ nativeInstancePresent: true, retainedOk: true }) });
	const unverified = fenceCustodyMutation(request(), stale.deps);
	expect(unverified.ok).toBe(false);
	if (!unverified.ok) expect(unverified.code).toBe("CUSTODY_READBACK_MISMATCH");
	expect(stale.mutations()).toBe(1);
	expect(stale.readbacks()).toBe(1);
});

test("CUSTODYNATIVE1 control: correct instance, complete bytes and retained canonical ref mutate and read back", () => {
	const tmp = ownedTmp("custody-control");
	try {
		const repo = join(tmp.path, "repo");
		const checkout = join(tmp.path, "checkout");
		mkdirSync(repo, { recursive: true });
		mkdirSync(checkout, { recursive: true });
		const gitEnv = {
			...process.env, GIT_CEILING_DIRECTORIES: dirname(tmp.path), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
			GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
		} as Record<string, string>;
		const git = (...args: string[]): string => {
			const result = runSync(["git", "-C", repo, ...args], { env: gitEnv, deadline_s: fixtureDeadlineS(20), max_output_bytes: 64 * 1024 });
			if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
			return new TextDecoder().decode(result.stdout).trim();
		};
		git("init", "-q", "-b", "main");
		writeFileSync(join(repo, "owned.txt"), "landed bytes\n");
		git("add", "owned.txt");
		git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "--no-verify", "-m", "landed");
		const commit = git("rev-parse", "HEAD");
		writeFileSync(join(checkout, "owned.txt"), "landed bytes\n");
		const bytes = custodyBytesDigest(checkout, [{ path: "owned.txt", status: "M" }]);
		expect(bytes.complete).toBe(true);
		expect(resolveRetainedCanonicalRef(repo, commit)).toEqual({ ref: "refs/heads/main", commit });
		expect(resolveRetainedCanonicalRef(repo, "refs/heads/main")).toEqual({ ref: "refs/heads/main", commit });
		expect(resolveRetainedCanonicalRef(repo, "refs/heads/missing")).toBeNull();
		expect(isRetainedCanonicalCommit(repo, "refs/heads/main", commit)).toBe(true);
		expect(isRetainedCanonicalCommit(repo, "refs/heads/missing", commit)).toBe(false);

		let mutations = 0;
		const removed: Array<{ instance: string; touched: string | null }> = [];
		const outcome = fenceCustodyRemoval({
			repo, name: "co-control", checkoutRoot: checkout, listedInstance: "native-control", touched: "2027-01-01T00:00:00Z",
			landedRev: commit, changes: [{ path: "owned.txt", status: "M" }],
			readNativeInstance: () => "native-control",
			remove: (fence) => { mutations += 1; removed.push(fence); return true; },
			readbackInstance: () => "absent",
		});
		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			expect(outcome.proof).toEqual({
				name: "co-control", nativeInstance: "native-control", completeBytesSha256: bytes.sha256,
				retainedRef: "refs/heads/main", retainedCommit: commit,
			});
		}
		expect(mutations).toBe(1);
		expect(removed).toEqual([{ instance: "native-control", touched: "2027-01-01T00:00:00Z" }]);

		let wrongMutations = 0;
		const wrong = fenceCustodyRemoval({
			repo, name: "co-control", checkoutRoot: checkout, listedInstance: "native-control", touched: "2027-01-01T00:00:00Z",
			landedRev: commit, changes: [{ path: "owned.txt", status: "M" }],
			readNativeInstance: () => "native-replacement",
			remove: () => { wrongMutations += 1; return true; },
			readbackInstance: () => "absent",
		});
		expect(wrong.ok).toBe(false);
		if (!wrong.ok) expect(wrong.code).toBe("CUSTODY_NATIVE_INSTANCE_MISMATCH");
		expect(wrongMutations).toBe(0);
	} finally {
		tmp.cleanup();
	}
}, Math.round(fixtureDeadlineS(30) * 1000));
