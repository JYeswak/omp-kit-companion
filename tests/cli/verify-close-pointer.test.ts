import { afterAll, beforeAll, expect, jest, test } from "bun:test";

import type * as VerifyModule from "../../src/verify.ts";
// CLOSEPOINTER1 (ompkit-pozta): the module path is runtime-selected so the planted acceptance box can point this file
// at the PARENT's verify.ts through scripts/plant-parent.sh and show the close-pointer case fails without the change.
// These cases live in their own file because tests/cli/verify.test.ts runs about 127 s alone, over the push gate's
// 90 s per-file cap (BUDGETTRAP1 ompkit-aw0fh), so any change to it is refused at push however green it is.
const { parseBoxes } = (await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts")) as typeof VerifyModule;
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import { inspectVerifyLedger, resolveVerifyStateRoot } from "../../src/verify-ledger.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { verifyFixture, fakeBr, installFixtureIdentity, repo, restoreFixtureIdentity } from "./verify-fixture.ts";
jest.setTimeout(fixtureDeadlineS(60) * 1_000);

// The fixtures own their identity and attempt ledger instead of inheriting the caller's.
beforeAll(() => { installFixtureIdentity(); });
afterAll(() => { restoreFixtureIdentity(); });

const inReview = (acceptance: string) => ({ id: "kit-1", status: "in_review", assignee: "Author", updated_at: "2026-10-26T00:00:00Z", labels: [], acceptance_criteria: acceptance });

function recordedAttempt(attemptId: string) {
	return inspectVerifyLedger(resolveVerifyStateRoot(process.env)).attempts.find(attempt => attempt.id === attemptId);
}

test("close-pointer LIFECYCLEJOIN1 [a]: a pipeline close reason joins one verify attempt, one verifier family and one accepted byte-set", async () => {
	// `closeStation` closes by invoking `omp-kit verify ... --family <verifier model family>` (tests/pipeline/run.test.ts
	// pins that argv); this is that verify, so the reason it builds is the reason the pipeline closes with. The family is
	// the pipeline's verifier model family; the attempt id and digest are the pair the attempt ledger records.
	const { dir, sha } = await repo("close-join");
	const acceptance = "- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [build] `sh scripts/t.sh` expect: prints 0 fail";
	const br = fakeBr(inReview(acceptance));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, family: "test-prov/test-model" });
	expect(res.code).toBe("CLOSED");
	expect(res.verificationEvidence?.status).toBe("FINALIZED");
	const attemptId = res.verificationEvidence?.attemptId ?? "";
	expect(attemptId).not.toBe("");
	const digest = acceptanceDigest(parseBoxes(acceptance));
	const close = br.acts().find(act => act.startsWith("close kit-1 ")) ?? "";
	expect(close).toStartWith(`close kit-1 --reason verified by Peer (family: test-prov/test-model) on export ${sha} (attempt ${attemptId}, acceptance ${digest}): `);
	// Checkable from the reason alone: the attempt it names carries the same acceptance digest, so the close binds one byte-set.
	expect(recordedAttempt(attemptId)?.acceptance_sha256).toBe(digest);
});

// CLOSEPOINTER1 [c] (ompkit-pozta): who the attempt names as its verifier. The pipeline's close station verifies under
// "--verifier-label <seat>-verifier-<bead>", so its attempt must name that label; a plain seat verify names the seat.
test("close-identity: a verify under a background verifier label records that label as the attempt's verifier, never the seat", async () => {
	const { dir, sha } = await repo("close-identity-label");
	const br = fakeBr(inReview("- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const label = "Peer-verifier-kit-1";
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, family: "test-prov/test-model", verifier: { label, parent: "Peer", session: "pipeline-kit-1-0" } });
	expect(res.code).toBe("CLOSED");
	const attemptId = res.verificationEvidence?.attemptId ?? "";
	expect(attemptId).not.toBe("");
	expect(recordedAttempt(attemptId)?.context.verifier.actor).toBe(label);
});

test("close-identity: a verify with no background verifier flag records the calling seat as the attempt's verifier", async () => {
	const { dir, sha } = await repo("close-identity-seat");
	const br = fakeBr(inReview("- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, family: "test-prov/test-model" });
	expect(res.code).toBe("CLOSED");
	const attemptId = res.verificationEvidence?.attemptId ?? "";
	expect(attemptId).not.toBe("");
	expect(recordedAttempt(attemptId)?.context.verifier.actor).toBe("Peer");
});
