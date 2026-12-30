import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, sh } from "./verify-fixture.ts";
import { changeIdentity, writeApproval } from "../../src/approval-binding.ts";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import type { verifyBead as VerifyBead, parseBoxes as ParseBoxes } from "../../src/verify.ts";

// The specifier is runtime-selected: the planted box sets VERIFY_MODULE to the parent commit's verify.ts.
const { verifyBead, parseBoxes } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead; parseBoxes: typeof ParseBoxes };

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

// OBSOLETECLOSE1 (ompkit-rqij2): an export whose commits name another bead is admitted only when a
// non-author's recorded review approval names exactly this bead and this export commit and closeGate passes.
const BOX = "- [ ] [a] [build] `sh scripts/t.sh` -> 0 fail";
const FAIL_BOX = "- [ ] [a] [build] `sh scripts/bad.sh` -> prints PASS";

const beadFor = (id: string, acceptance: string) => ({ ...inReview(acceptance), id });

async function land(dir: string, label: string): Promise<string> {
	writeFileSync(join(dir, "delivered.txt"), `${label}\n`);
	const git = (more: string[]) => sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", ...more], dir);
	await git(["add", "delivered.txt"]);
	await git(["commit", "-q", "-m", `land delivered work ${label} [test]`, "-m", "Bead: kit-2"]);
	await git(["push", "-q", "origin", "HEAD:main"]);
	return (await git(["rev-parse", "HEAD"])).trim();
}

function approve(env: Record<string, string>, bead: string, acceptance: string, dir: string, sha: string, reviewer = "Reviewer"): void {
	const merged = { ...process.env, ...env } as Record<string, string>;
	const identity = changeIdentity(dir, sha, merged);
	if (identity === null) throw new Error(`approve: cannot read ${sha} in ${dir}`);
	const written = writeApproval(merged, {
		schema: 1, bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256, patch_id: identity.patch_id,
		acceptance_sha256: acceptanceDigest(parseBoxes(acceptance)), approved_classes: [...identity.classes],
		reviewer, time: new Date().toISOString(),
	});
	if (written === null) throw new Error("approve: fixture state dir unusable");
}

async function verify(dir: string, br: ReturnType<typeof fakeBr>, bead: string, sha: string) {
	return await verifyBead({ bead, exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
}

test("OBSOLETECLOSE1 planted: approved exact commit closes a bead no commit names", async () => {
	const { dir } = await repo("obsolete-approved", {}, true);
	const sha = await land(dir, "first");
	const br = fakeBr(beadFor("obs-approved", BOX));
	approve(br.env, "obs-approved", BOX, dir, sha);
	const res = await verify(dir, br, "obs-approved", sha);
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true]]);
	expect(br.state("obs-approved").status).toBe("closed");
	const close = br.acts().find(act => act.startsWith("close "));
	expect(close, res.log).toContain(`delivered by approved export ${sha}`);
	expect(close, res.log).toContain("obsolete approved by Reviewer");
});

test("OBSOLETECLOSE1 control: stays refused without a recorded approval", async () => {
	const { dir } = await repo("obsolete-none", {}, true);
	const sha = await land(dir, "none");
	const br = fakeBr(beadFor("obs-none", BOX));
	const res = await verify(dir, br, "obs-none", sha);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
});

test("OBSOLETECLOSE1 control: stays refused with an approval of another commit", async () => {
	const { dir } = await repo("obsolete-other", {}, true);
	const first = await land(dir, "first");
	const second = await land(dir, "second");
	const br = fakeBr(beadFor("obs-other", BOX));
	approve(br.env, "obs-other", BOX, dir, first);
	const res = await verify(dir, br, "obs-other", second);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
});

test("OBSOLETECLOSE1 control: stays refused with an approval by the assignee", async () => {
	const { dir } = await repo("obsolete-author", {}, true);
	const sha = await land(dir, "author");
	const br = fakeBr(beadFor("obs-author", BOX));
	approve(br.env, "obs-author", BOX, dir, sha, "Author");
	const res = await verify(dir, br, "obs-author", sha);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
});

test("OBSOLETECLOSE1 control: stays refused with boxes changed after the approval", async () => {
	const { dir } = await repo("obsolete-changed", {}, true);
	const sha = await land(dir, "changed");
	const br = fakeBr(beadFor("obs-changed", BOX));
	approve(br.env, "obs-changed", "- [ ] [a] [build] `sh scripts/t.sh` -> 99 pass", dir, sha);
	const res = await verify(dir, br, "obs-changed", sha);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
});

test("OBSOLETECLOSE1 control: stays refused to a REWORK when a replayed box fails, closing nothing", async () => {
	const { dir } = await repo("obsolete-fail", {}, true);
	const sha = await land(dir, "fail");
	const br = fakeBr(beadFor("obs-fail", FAIL_BOX));
	approve(br.env, "obs-fail", FAIL_BOX, dir, sha);
	const res = await verify(dir, br, "obs-fail", sha);
	expect(res.code, res.log).toBe("REWORK");
	expect(br.state("obs-fail").status).toBe("rework");
	expect(br.acts().some(act => act.startsWith("close "))).toBe(false);
});
