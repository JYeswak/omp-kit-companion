import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

import { parseBoxes, verifyBead } from "../../src/verify.ts";
import { doneBinding, readReceipt, receiptPath, selfReplayCheck } from "../../src/self-replay-receipt.ts";
import { fakeBr, inReview, installFixtureIdentity, repoCandidate, restoreFixtureIdentity } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { run } from "../../src/kitlib/run.ts";

// SELFREPLAYDEADLOCK1 (ompkit-5a986): the in_review guard needs a self-replay receipt, and the receipt used to demand an
// export already on origin/main - which forced land-before-review. A self-replay may now bind a reviewed-but-unlanded
// commit while a pushed origin branch carries those exact bytes, and the receipt names that branch.
jest.setTimeout(fixtureDeadlineS(30) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const PASSING = "- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail";
const inProgress = (acceptance: string) => ({ ...inReview(acceptance), status: "in_progress" });
const commandFor = (sha: string | null) => `omp-kit verify kit-1 --export ${sha ?? "<sha>"} --self-replay`;
/** fakeBr owns a tracker, not a kit state dir: give each case an absolute XDG_STATE_HOME so receipts have a home. */
const stateEnv = (name: string, env: Record<string, string>) => ({ ...env, XDG_STATE_HOME: realpathSync(ownedTmp(`receipt-${name}`, {}).path) });

test("SELFREPLAYDEADLOCK1: an assignee records a receipt for a pushed-but-unlanded candidate and the guard admits in_review", async () => {
	const { dir, sha, mainSha, branch } = await repoCandidate("candidate-receipt");
	expect(sha).not.toBe(mainSha);
	const br = fakeBr(inProgress(PASSING));
	const env = stateEnv("candidate", br.env);
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env, selfReplay: true });
	expect(res.ok, res.log).toBe(true);
	expect(res.code).toBe("SELF_REPLAY");
	// The receipt names the exact digest it judged and the pushed branch that carries those bytes.
	const receipt = readReceipt(env, "kit-1");
	expect(receipt?.export).toBe(sha);
	expect(receipt?.publication).toEqual({ kind: "candidate", ref: `refs/remotes/origin/${branch}` });
	// And the guard admits the transition the deadlock used to refuse.
	const check = selfReplayCheck(env, "kit-1", "Author", PASSING, parseBoxes, commandFor, doneBinding(null));
	expect("receipt" in check, JSON.stringify(check)).toBe(true);
});

test("SELFREPLAYDEADLOCK1 planted: a candidate no pushed branch carries is refused by name and writes no receipt", async () => {
	const { dir, sha, branch } = await repoCandidate("candidate-plant");
	// Nothing on origin carries these bytes any more: the branch is gone.
	await run(["git", "-C", dir, "push", "-q", "origin", "--delete", branch], { deadline_s: fixtureDeadlineS(30) });
	const br = fakeBr(inProgress(PASSING));
	const env = stateEnv("plant", br.env);
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env, selfReplay: true });
	expect(res.ok).toBe(false);
	expect(res.code).toBe("NOT_PUBLISHED");
	expect(res.log).toContain(sha);
	expect(res.log).toContain("no pushed origin branch carries it");
	expect(readReceipt(env, "kit-1")).toBeNull();
});

test("SELFREPLAYDEADLOCK1: a malformed publication record makes the receipt unreadable rather than trusted", async () => {
	const { dir, sha } = await repoCandidate("candidate-malformed");
	const br = fakeBr(inProgress(PASSING));
	const env = stateEnv("malformed", br.env);
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env, selfReplay: true });
	expect(res.ok, res.log).toBe(true);
	const path = receiptPath(env, "kit-1");
	expect(path).not.toBeNull();
	const good = JSON.parse(readFileSync(path!, "utf8")) as Record<string, unknown>;
	expect(readReceipt(env, "kit-1")).not.toBeNull();
	writeFileSync(path!, JSON.stringify({ ...good, publication: { kind: "elsewhere", ref: "" } }));
	expect(readReceipt(env, "kit-1")).toBeNull();
	// The guard refuses in_review when the receipt cannot be read.
	const check = selfReplayCheck(env, "kit-1", "Author", PASSING, parseBoxes, commandFor, doneBinding(null));
	expect("refusal" in check).toBe(true);
});

test("SELFREPLAYDEADLOCK1: a branch deleted on origin from elsewhere is not a carrier (the fetch prunes stale tracking refs)", async () => {
	const { dir, sha, branch } = await repoCandidate("candidate-prune");
	// Delete the branch in the BARE origin only, so this clone still holds refs/remotes/origin/<branch>: only a
	// pruning fetch can tell "still pushed" from "deleted elsewhere".
	const bare = join(dir, "..", "candidate-prune.origin.git");
	await run(["git", "-C", bare, "update-ref", "-d", `refs/heads/${branch}`], { deadline_s: fixtureDeadlineS(30) });
	const stale = (await run(["git", "-C", dir, "rev-parse", "--verify", `refs/remotes/origin/${branch}`], { deadline_s: fixtureDeadlineS(30) })).rc;
	expect(stale, "the local tracking ref is still there, so the carrier check has to prune").toBe(0);
	const br = fakeBr(inProgress(PASSING));
	const env = stateEnv("prune", br.env);
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env, selfReplay: true });
	expect(res.ok).toBe(false);
	expect(res.code).toBe("NOT_PUBLISHED");
	expect(res.log).toContain("no pushed origin branch carries it");
});

test("SELFREPLAYDEADLOCK1: a branch deleted after the receipt was written leaves it readable but cannot close anything", async () => {
	const { dir, sha, branch } = await repoCandidate("candidate-after");
	// The receipt is the author's; the bead then sits in_review, which is when a non-author would close it.
	const br = fakeBr(inReview(PASSING));
	const env = stateEnv("after", br.env);
	const written = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env, selfReplay: true });
	expect(written.ok, written.log).toBe(true);
	// The branch goes away afterwards. The receipt records where the bytes WERE, so it still reads; the close gate is
	// what refuses an export that is no longer reachable from origin/main.
	const bare = join(dir, "..", "candidate-after.origin.git");
	await run(["git", "-C", bare, "update-ref", "-d", `refs/heads/${branch}`], { deadline_s: fixtureDeadlineS(30) });
	expect(readReceipt(env, "kit-1")?.export).toBe(sha);
	const admitted = selfReplayCheck(env, "kit-1", "Author", PASSING, parseBoxes, commandFor, doneBinding(null));
	expect("receipt" in admitted, JSON.stringify(admitted)).toBe(true);
	const close = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Reviewer", env });
	expect(close.ok).toBe(false);
	expect(close.code).toBe("NOT_PUBLISHED");
	expect(br.acts().filter(a => /\bclose\b/.test(a))).toEqual([]);
});
