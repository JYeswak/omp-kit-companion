// Affected-test source dependencies: src/custody-native-proof.ts src/ovnfs-checkouts.ts src/checkout-settle-broker.ts src/checkout-reap.ts src/checkout-settle-wire.ts
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	custodyBytesDigest, fenceCustodyMutation, fenceCustodyRemoval, isRetainedCanonicalCommit, resolveRetainedCanonicalRef,
	type CustodyMutationDeps, type CustodyMutationRequest,
} from "../../src/custody-native-proof.ts";
import { managedNativePresence, managedRemovalMatches } from "../../src/checkout-settle-broker.ts";
import { listOvnfsCheckouts } from "../../src/ovnfs-checkouts.ts";
import { applyCheckoutReap, type CheckoutListRow } from "../../src/checkout-reap.ts";
import { settlePipelineCheckout, stampPipelineCheckout } from "../../src/checkout-settle-wire.ts";
import type { PreserveCheckoutResult } from "../../src/checkout-preservation.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const PROOF_INSTANCE = "native-9f3c2a";
const PROOF_GENERATION = "2027-01-01T00:00:00.000Z";
const PROOF_DIGEST = "a".repeat(64);
const PROOF_COMMIT = "b".repeat(40);
const PROOF_REF = "refs/heads/main";

function request(over: Partial<CustodyMutationRequest> = {}): CustodyMutationRequest {
	return {
		name: "co-proof",
		nativeInstance: PROOF_INSTANCE,
		writeGeneration: PROOF_GENERATION,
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
		readNativeIdentity: over.readNativeIdentity ?? (() => ({ instance: PROOF_INSTANCE, writeGeneration: PROOF_GENERATION })),
		readCompleteBytes: over.readCompleteBytes ?? (() => ({ complete: true, sha256: PROOF_DIGEST, bytes: 12 })),
		readRetainedRef: over.readRetainedRef ?? (() => true),
		mutate: (proof) => { mutations += 1; return over.mutate ? over.mutate(proof) : true; },
		readback: (proof) => { readbacks += 1; return over.readback ? over.readback(proof) : { nativeInstancePresent: false, retainedOk: true }; },
	};
	return { deps: value, mutations: () => mutations, readbacks: () => readbacks };
}

test("CUSTODYNATIVE1 planted: wrong or missing native instance is refused before any mutation", () => {
	const wrong = deps({ readNativeIdentity: () => ({ instance: "native-other", writeGeneration: PROOF_GENERATION }) });
	const outcome = fenceCustodyMutation(request(), wrong.deps);
	expect(outcome.ok).toBe(false);
	if (!outcome.ok) expect(outcome.code).toBe("CUSTODY_NATIVE_INSTANCE_MISMATCH");
	expect(wrong.mutations()).toBe(0);
	expect(wrong.readbacks()).toBe(0);

	const missing = deps({ readNativeIdentity: () => null });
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

test("CUSTODYNATIVE1 planted: missing or changed write generation is refused before any mutation", () => {
	const unproven = deps({ readNativeIdentity: () => ({ instance: PROOF_INSTANCE, writeGeneration: null }) });
	const outcome = fenceCustodyMutation(request(), unproven.deps);
	expect(outcome.ok).toBe(false);
	if (!outcome.ok) expect(outcome.code).toBe("CUSTODY_GENERATION_UNPROVEN");
	expect(unproven.mutations()).toBe(0);

	const missingRequest = deps();
	const noGeneration = fenceCustodyMutation(request({ writeGeneration: "" }), missingRequest.deps);
	expect(noGeneration.ok).toBe(false);
	if (!noGeneration.ok) expect(noGeneration.code).toBe("CUSTODY_GENERATION_UNPROVEN");
	expect(missingRequest.mutations()).toBe(0);

	const changed = deps({ readNativeIdentity: () => ({ instance: PROOF_INSTANCE, writeGeneration: "2027-01-01T00:00:01.000Z" }) });
	const mismatch = fenceCustodyMutation(request(), changed.deps);
	expect(mismatch.ok).toBe(false);
	if (!mismatch.ok) expect(mismatch.code).toBe("CUSTODY_WRITE_GENERATION_MISMATCH");
	expect(changed.mutations()).toBe(0);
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
		for (const status of ["A", "M", "T"]) {
			const absent = custodyBytesDigest(tmp.path, [{ path: `missing-${status}.txt`, status }]);
			expect(absent.complete).toBe(false);
			expect(absent.sha256).toBeNull();
			expect(absent.bytes).toBe(0);
		}
	} finally {
		tmp.cleanup();
	}
});

test("CUSTODYNATIVE1 planted: unresolved retained canonical ref, refused mutation and failed readback are refused", () => {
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
	if (!noMutation.ok) { expect(noMutation.code).toBe("CUSTODY_MUTATION_REFUSED"); expect(noMutation.mutationApplied).toBe(false); }

	const stale = deps({ readback: () => ({ nativeInstancePresent: true, retainedOk: true }) });
	const unverified = fenceCustodyMutation(request(), stale.deps);
	expect(unverified.ok).toBe(false);
	if (!unverified.ok) { expect(unverified.code).toBe("CUSTODY_READBACK_MISMATCH"); expect(unverified.mutationApplied).toBe(true); }
	expect(stale.mutations()).toBe(1);
	expect(stale.readbacks()).toBe(1);
});

test("CUSTODYNATIVE1 control: correct instance, generation, complete bytes and retained canonical ref mutate and read back", () => {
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
		const touched = PROOF_GENERATION;
		const bytes = custodyBytesDigest(checkout, [{ path: "owned.txt", status: "M" }]);
		expect(bytes.complete).toBe(true);
		expect(resolveRetainedCanonicalRef(repo, commit)).toEqual({ ref: "refs/heads/main", commit });
		expect(resolveRetainedCanonicalRef(repo, "refs/heads/main")).toEqual({ ref: "refs/heads/main", commit });
		expect(resolveRetainedCanonicalRef(repo, "refs/heads/missing")).toBeNull();
		expect(isRetainedCanonicalCommit(repo, "refs/heads/main", commit)).toBe(true);
		expect(isRetainedCanonicalCommit(repo, "refs/heads/missing", commit)).toBe(false);

		const base = {
			repo, name: "co-control", checkoutRoot: checkout, listedInstance: "native-control", touched,
			landedRev: commit, changes: [{ path: "owned.txt", status: "M" as const }],
			readNativeIdentity: () => ({ instance: "native-control", writeGeneration: touched }),
			readbackInstance: () => "absent" as const,
		};
		let mutations = 0;
		const removed: Array<{ instance: string; touched: string | null }> = [];
		const outcome = fenceCustodyRemoval({ ...base, remove: (fence) => { mutations += 1; removed.push(fence); return true; } });
		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			expect(outcome.proof).toEqual({
				name: "co-control", nativeInstance: "native-control", writeGeneration: touched,
				completeBytesSha256: bytes.sha256, retainedRef: "refs/heads/main", retainedCommit: commit,
			});
		}
		expect(mutations).toBe(1);
		expect(removed).toEqual([{ instance: "native-control", touched }]);

		// Probe: empty diff and missing touched must refuse before any mutation callback.
		let emptyMutations = 0;
		const missingGeneration = fenceCustodyRemoval({
			...base, touched: null, changes: [], remove: () => { emptyMutations += 1; return true; },
		});
		expect(missingGeneration.ok).toBe(false);
		if (!missingGeneration.ok) { expect(missingGeneration.stage).toBe("proof"); expect(missingGeneration.mutationApplied).toBe(false); }
		const emptyDiff = fenceCustodyRemoval({
			...base, changes: [], remove: () => { emptyMutations += 1; return true; },
		});
		expect(emptyDiff.ok).toBe(false);
		if (!emptyDiff.ok) { expect(emptyDiff.stage).toBe("proof"); expect(emptyDiff.mutationApplied).toBe(false); }
		expect(emptyMutations).toBe(0);

		// Probe: absent bytes are complete only for D; A/M/T missing bytes stay incomplete and never reach removal.
		for (const status of ["A", "M", "T"] as const) {
			let missingMutations = 0;
			const missingBytes = fenceCustodyRemoval({
				...base,
				changes: [{ path: `missing-${status}.txt`, status }],
				remove: () => { missingMutations += 1; return true; },
			});
			expect(missingBytes.ok).toBe(false);
			if (!missingBytes.ok) {
				expect(missingBytes.stage).toBe("proof");
				expect(missingBytes.code).toBe("CUSTODY_BYTES_INCOMPLETE");
				expect(missingBytes.mutationApplied).toBe(false);
			}
			expect(missingMutations).toBe(0);
		}

		// Probe: readback unknown after a successful native rm is readback-unverified, not retained proof.
		let readbackMutations = 0;
		const unknownReadback = fenceCustodyRemoval({
			...base,
			readbackInstance: () => "unknown",
			remove: () => { readbackMutations += 1; return true; },
		});
		expect(unknownReadback.ok).toBe(false);
		if (!unknownReadback.ok) {
			expect(unknownReadback.stage).toBe("readback");
			expect(unknownReadback.code).toBe("CUSTODY_READBACK_MISMATCH");
			expect(unknownReadback.mutationApplied).toBe(true);
		}
		expect(readbackMutations).toBe(1);

		// Probe: fresh complete-bytes observation must differ when bytes change after the reviewed snapshot.
		let freshMutations = 0;
		let reads = 0;
		const freshMismatch = fenceCustodyRemoval({
			...base,
			readCompleteBytes: (root, changes) => {
				const image = custodyBytesDigest(root, changes);
				reads += 1;
				if (reads === 1) writeFileSync(join(checkout, "owned.txt"), "changed after review\n");
				return image;
			},
			remove: () => { freshMutations += 1; return true; },
		});
		expect(freshMismatch.ok).toBe(false);
		if (!freshMismatch.ok) expect(freshMismatch.code).toBe("CUSTODY_BYTES_MISMATCH");
		expect(reads).toBe(2);
		expect(freshMutations).toBe(0);

		// Probe: successor instance / changed generation is refused even with the same name.
		let wrongMutations = 0;
		const wrong = fenceCustodyRemoval({
			...base,
			readNativeIdentity: () => ({ instance: "native-replacement", writeGeneration: touched }),
			remove: () => { wrongMutations += 1; return true; },
		});
		expect(wrong.ok).toBe(false);
		if (!wrong.ok) expect(wrong.code).toBe("CUSTODY_NATIVE_INSTANCE_MISMATCH");
		const wrongGeneration = fenceCustodyRemoval({
			...base,
			readNativeIdentity: () => ({ instance: "native-control", writeGeneration: "2027-01-01T00:00:01.000Z" }),
			remove: () => { wrongMutations += 1; return true; },
		});
		expect(wrongGeneration.ok).toBe(false);
		if (!wrongGeneration.ok) expect(wrongGeneration.code).toBe("CUSTODY_WRITE_GENERATION_MISMATCH");
		expect(wrongMutations).toBe(0);
	} finally {
		tmp.cleanup();
	}
}, Math.round(fixtureDeadlineS(30) * 1000));

test("CUSTODYNATIVE1 managed removal preserves the bound instance and rejects a renamed successor with matching or missing touched", () => {
	const fence = { instance: "native-bound", touched: "2027-01-01T00:00:00.000Z" };
	expect(managedRemovalMatches({ name: "co-row", id: "native-bound", touched: fence.touched }, "co-row", fence)).toBe(true);
	expect(managedRemovalMatches({ name: "co-row", id: "native-successor", touched: fence.touched }, "co-row", fence)).toBe(false);
	expect(managedRemovalMatches({ name: "co-row", id: "native-bound", touched: null }, "co-row", fence)).toBe(false);
	expect(managedRemovalMatches({ name: "co-row", id: "native-bound", touched: fence.touched }, "co-row", { instance: "native-bound", touched: null })).toBe(false);
	expect(managedRemovalMatches({ name: "co-row", id: null, touched: fence.touched }, "co-row", fence)).toBe(false);
});

test("CUSTODYSETTLE2 broker readback keeps present, absent and unknown distinct and bound to the native instance", () => {
	expect(managedNativePresence({ unavailable: "ls failed" }, "co-row", "native-bound")).toBe("unknown");
	expect(managedNativePresence({ rows: [{ name: "co-row", id: "native-bound" }] }, "co-row", "native-bound")).toBe("present");
	expect(managedNativePresence({ rows: [] }, "co-row", "native-bound")).toBe("absent");
	expect(managedNativePresence({ rows: [{ name: "other-row", id: "native-bound" }] }, "co-row", "native-bound")).toBe("absent");
	expect(managedNativePresence({ rows: [{ name: "co-row", id: "native-successor" }] }, "co-row", "native-bound")).toBe("absent");
	expect(managedNativePresence({ rows: [{ name: "co-row", id: null }] }, "co-row", "native-bound")).toBe("unknown");
	expect(managedNativePresence({ rows: [{ name: "co-row" }] }, "co-row", "native-bound")).toBe("unknown");
	expect(managedNativePresence({ rows: [{ name: "co-row", id: "" }] }, "co-row", "native-bound")).toBe("unknown");
	expect(managedNativePresence({ rows: [{ name: "co-row", id: null }, { name: "co-row", id: "native-bound" }] }, "co-row", "native-bound")).toBe("present");
	expect(managedNativePresence({ rows: [{ name: "co-row", id: null }, { name: "co-row", id: "native-successor" }] }, "co-row", "native-bound")).toBe("unknown");
	expect(managedNativePresence({ rows: [], malformed: ["co-row"] }, "co-row", "native-bound")).toBe("unknown");
});

test("CUSTODYSETTLE4 real listing parser keeps malformed target evidence incomplete", () => {
	const tmp = ownedTmp("presence-parser");
	try {
		const bin = join(tmp.path, "ovnfs");
		writeFileSync(bin, "#!/bin/sh\nprintf '%s\\n' \"$FIXTURE_LIST\"\n", { mode: 0o700 });
		chmodSync(bin, 0o700);
		const read = (body: unknown) => listOvnfsCheckouts(tmp.path, [], {
			executable: bin, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", FIXTURE_LIST: JSON.stringify(body) },
		});
		const row = { name: "fixture-slot", id: "instance-a", path: "/fixture/checkout", source: "/fixture/source" };
		const missingDirty = read({ checkouts: [row] });
		expect("unavailable" in missingDirty).toBe(false);
		if (!("unavailable" in missingDirty)) {
			expect(missingDirty.rows).toEqual([]);
			expect(missingDirty.malformed).toEqual(["fixture-slot"]);
			expect(managedNativePresence(missingDirty, "fixture-slot", "instance-a")).toBe("unknown");
		}
		const malformedPath = read({ checkouts: [{ ...row, dirty: false, path: 7 }] });
		expect("unavailable" in malformedPath).toBe(false);
		if (!("unavailable" in malformedPath)) expect(managedNativePresence(malformedPath, "fixture-slot", "instance-a")).toBe("unknown");
		const control = read({ checkouts: [{ ...row, dirty: false }] });
		expect("unavailable" in control).toBe(false);
		if (!("unavailable" in control)) expect(managedNativePresence(control, "fixture-slot", "instance-a")).toBe("present");
		const empty = read({ checkouts: [] });
		expect("unavailable" in empty).toBe(false);
		if (!("unavailable" in empty)) expect(managedNativePresence(empty, "fixture-slot", "instance-a")).toBe("absent");
	} finally {
		tmp.cleanup();
	}
});

test("CUSTODYSETTLE5 pipeline readback requires authenticated target absence", async () => {
	const tmp = ownedTmp("pipeline-readback");
	try {
		const baseEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const touched = "2026-01-01T00:00:00Z";
		const name = "specimen";
		const runCase = async (mode: "absent" | "daemon-error" | "other" | "pre-other") => {
			const dir = join(tmp.path, mode);
			mkdirSync(dir, { recursive: true });
			const repo = join(dir, "repo");
			const checkout = join(dir, "checkout");
			const binary = join(dir, "ovnfs");
			const rmLog = join(dir, "rm.receipt");
			const env = {
				...baseEnv, XDG_STATE_HOME: join(dir, "state"),
				GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fix@example.invalid",
				GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fix@example.invalid",
				GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
				PIPELINE_OVNFS: binary, FIXTURE_MODE: mode,
			};
			mkdirSync(repo);
			const git = (cwd: string, ...args: string[]): string => {
				const result = runSync(["git", "-C", cwd, ...args], { env, deadline_s: fixtureDeadlineS(15), max_output_bytes: 64 * 1024 });
				if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
				return new TextDecoder().decode(result.stdout).trim();
			};
			git(repo, "init", "-qb", "main");
			writeFileSync(join(repo, "file.txt"), "original\n");
			git(repo, "add", ".");
			git(repo, "commit", "-q", "--no-verify", "-m", "base");
			const base = git(repo, "rev-parse", "HEAD");
			git(repo, "update-ref", "refs/remotes/origin/main", base);
			git(repo, "clone", "-qs", repo, checkout);
			const listing = JSON.stringify({ checkouts: [{ name, id: "created", path: checkout, source: repo, dirty: false, touched }] });
			writeFileSync(binary, `#!/bin/sh
case "$1" in
ls)
  if [ -d '${checkout}' ]; then
    if [ "$FIXTURE_MODE" = "pre-other" ]; then echo 'no checkout specimen-other' >&2; exit 1; fi
    printf '%s\\n' '${listing}'
  else
    case "$FIXTURE_MODE" in
      absent) echo '{"checkouts":[]}' ;;
      daemon-error) echo 'ovnfs: daemon socket not found' >&2; exit 1 ;;
      other) echo 'no checkout specimen-other' >&2; exit 1 ;;
    esac
  fi;;
diff) echo '{"changes":[]}';;
rm) printf '%s\\n' "$*" > '${rmLog}'
    [ "$*" = 'rm ${name} --if-id created --if-touched ${touched}' ] || exit 4
    mv '${checkout}' '${join(dir, "removed")}';;
*) exit 2;;
esac
`, { mode: 0o700 });
			const context = { name, repo, env, run: "bead-stamp#1", ticket: "bead-stamp", role: "builder" };
			expect(stampPipelineCheckout({ ...context, path: checkout, base, seat: "TestSeat", ovnfsId: "created" })).toEqual({ ok: true });
			const outcome = await settlePipelineCheckout(context);
			const receiptDir = join(env.XDG_STATE_HOME, "omp-kit", "ovnfs-owner", "receipts");
			const receiptCodes = !existsSync(receiptDir) ? [] : readdirSync(receiptDir).filter((file: string) => file.endsWith(".json"))
				.map((file: string) => (JSON.parse(readFileSync(join(receiptDir, file), "utf8")) as { code?: unknown }).code);
			return { outcome, rmLogged: existsSync(rmLog), checkoutExists: existsSync(checkout), receiptCodes };
		};

		const preOther = await runCase("pre-other");
		expect(preOther.outcome).toMatchObject({ ok: false, code: "CHECKOUT_STATE_UNREADABLE" });
		expect(preOther.rmLogged).toBe(false);
		expect(preOther.checkoutExists).toBe(true);

		for (const mode of ["daemon-error", "other"] as const) {
			const readback = await runCase(mode);
			expect(readback.outcome).toMatchObject({ ok: false, code: "REMOVAL_UNVERIFIED", attempted: true, readback: "unknown", removed: false });
			expect(readback.rmLogged).toBe(true);
			expect(readback.receiptCodes).not.toContain("SETTLED");
		}

		const absent = await runCase("absent");
		expect(absent.outcome).toMatchObject({ ok: true, code: "SETTLED", removed: true });
		expect(absent.rmLogged).toBe(true);
		expect(absent.receiptCodes).toContain("SETTLED");
	} finally {
		tmp.cleanup();
	}
}, Math.round(fixtureDeadlineS(45) * 1000));

test("CUSTODYSETTLE3 reaper requires native generation and verified post-rm absence", () => {
	const tmp = ownedTmp("reaper-fence");
	try {
		const now = Date.parse("2026-12-06T00:00:00Z");
		const source = join(tmp.path, "source");
		const checkout = join(tmp.path, "checkout");
		mkdirSync(source, { recursive: true });
		mkdirSync(checkout, { recursive: true });
		const row = (over: Partial<CheckoutListRow> = {}): CheckoutListRow => ({
			name: "co-reaper", id: "native-reaper", path: checkout, source, dirty: false,
			created: new Date(now - 20 * 86_400_000).toISOString(), touched: "2026-12-05T00:00:00.000Z", session: null, ...over,
		});
		const preserve = () => ({ verified: true, archiveDir: join(tmp.path, "archive"), patchBytes: 0, reason: "archive-verified" }) as unknown as PreserveCheckoutResult;
		const run = (rows: CheckoutListRow[], readback: () => "present" | "absent" | "unknown", calls: string[]) => applyCheckoutReap({
			now, idleDays: 7, archiveRoot: join(tmp.path, "archive"), tmpRoot: tmp.path, freeBytes: () => null,
			list: () => ({ rows }), diff: () => ({ available: true, empty: true }), lastWriteMs: () => now - 8 * 86_400_000,
			ownerState: () => "none", preserve, rm: (name) => { calls.push(name); return true; }, readback,
		});

		const missingCalls: string[] = [];
		const missing = run([row({ touched: null })], () => "absent", missingCalls);
		expect(missingCalls).toEqual([]);
		expect(missing.reaped).toEqual([]);
		expect(missing.kept).toEqual([{ name: "co-reaper", reason: "native-generation-missing" }]);

		const sameCalls: string[] = [];
		const same = run([row()], () => "present", sameCalls);
		expect(sameCalls).toEqual(["co-reaper"]);
		expect(same.reaped).toEqual([]);
		expect(same.kept).toEqual([{ name: "co-reaper", reason: "removal-unverified", path: checkout }]);
		expect(same.freedBytes).toBe(0);

		const unknownCalls: string[] = [];
		const unknown = run([row()], () => "unknown", unknownCalls);
		expect(unknownCalls).toEqual(["co-reaper"]);
		expect(unknown.reaped).toEqual([]);
		expect(unknown.kept).toEqual([{ name: "co-reaper", reason: "removal-readback-unknown", path: checkout }]);

		const controlCalls: string[] = [];
		const control = run([row()], () => "absent", controlCalls);
		expect(controlCalls).toEqual(["co-reaper"]);
		expect(control.reaped).toEqual(["co-reaper"]);
		expect(control.kept).toEqual([]);
	} finally {
		tmp.cleanup();
	}
}, Math.round(fixtureDeadlineS(30) * 1000));
