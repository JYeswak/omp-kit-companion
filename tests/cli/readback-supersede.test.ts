/**
 * READBACKSUPERSEDE1 (ompkit-lvx48z.69): a reworked bead moves its live readback child to the
 * new export instead of blocking; a deferred child with an unchanged withdrawal receipt is
 * resumed open before the move, so the revision-bound reopen never refuses after the move;
 * changed acceptance text and twin children are refused.
 *
 * The module under test arrives via VERIFY_MODULE (plant-parent points it at the parent
 * commit's copy, which has no supersede path, so both planted negatives stay red there).
 */
import { afterAll, beforeAll, expect, jest, test } from "bun:test";

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { approveFixture, brun, createBead, installFixtureIdentity, repo, restoreFixtureIdentity, row, sh, tracker, trackerEnv } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// Exception to ts-no-dynamic-import: plant-parent sets this specifier at runtime to the parent module.
const { LIVE_READBACK_LABEL, verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { LIVE_READBACK_LABEL: string; verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(120) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

function testBase(label: string): string {
	const g = process.env.GRADE_WAVE_SCRATCH || undefined;
	return ownedTmp(label, g === undefined ? {} : { root: g }).path;
}

const base = testBase("readback-supersede-test");

/** br's own close policy, as the omp-kit tracker runs it: a close needs every acceptance box ticked and one reviewer. */
const CLOSE_POLICY = [
	"workflow:", "  strict: true", "  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]", "  transitions:",
	"    initial: [open]", "    open: [in_progress, blocked, deferred, closed]", "    in_progress: [in_review, open, blocked, deferred]",
	"    in_review: [closed, rework]", "    rework: [in_progress, in_review, open]", "    blocked: [open, in_progress]", "    deferred: [open]", "    closed: [open]",
	"  required_fields:", "    \"open -> in_progress\": [acceptance_criteria_present]", "    in_review: [acceptance_criteria_present, transition_comment]",
	"    closed: [acceptance_criteria, transition_comment]", "  gates:", "    \"in_review -> closed\":", "      require_all:", "        - min_reviewers: 1",
	"    \"open -> closed\":", "      require_all:", "        - min_reviewers: 1", "",
].join("\n");

const BUILD = "- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail";
const LIVE = "- [ ] [c] [live] on the installed kit `sh scripts/t.sh` -> 16 pass";
const URN = "urn:omp-kit:live-readback:sha256:";

async function policyTracker(name: string): Promise<{ dir: string; db: string }> {
	const t = await tracker(base, name);
	writeFileSync(join(t.dir, ".beads", "policy.yaml"), CLOSE_POLICY);
	return t;
}

/** A bead Author built and moved to in_review under the policy, its boxes unticked, optionally under `parent`. */
async function reviewBead(t: { dir: string; db: string }, title: string, ac: string, parent?: string): Promise<string> {
	const env = trackerEnv(t);
	const id = await createBead(t, title, ["--description", "WHAT: readback-supersede fixture.\n\nWHY: proves a reworked bead moves its live child instead of blocking.", "--acceptance-criteria", ac, "--assignee", "Author", ...(parent ? ["--parent", parent] : [])]);
	for (const args of [
		["update", id, "--status", "in_progress", "--actor", "Author"],
		["update", id, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "Author"],
	]) {
		const r = await brun(args, t.dir, env);
		if (r.rc !== 0) throw new Error(`${args.slice(0, 3).join(" ")} -> ${r.rc}: ${r.out}`);
	}
	return id;
}

/** An owned code repo with two published commits: the old export and its rework. */
async function twoExportRepo(name: string): Promise<{ dir: string; oldSha: string; newSha: string }> {
	const created = await repo(name, {}, true);
	const note = (await sh(["git", "rev-parse", "HEAD"], created.dir)).trim();
	writeFileSync(join(created.dir, "scripts", "rework.sh"), `#!/bin/sh\n# rework of ${note}\n`);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], created.dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", `rework ${name} [test]`], created.dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], created.dir);
	return { dir: created.dir, oldSha: created.sha, newSha: (await sh(["git", "rev-parse", "HEAD"], created.dir)).trim() };
}

function readbackKey(bead: string, exportSha: string, acceptance: string): string {
	return createHash("sha256").update(JSON.stringify([bead, exportSha, acceptance])).digest("hex");
}

/** A LIVEREADBACK child verify filed when it deferred `acceptance` on `exportSha`. */
async function oldChild(t: { dir: string; db: string }, id: string, epic: string, exportSha: string, acceptance: string, title?: string, externalRef?: string): Promise<{ child: string; key: string }> {
	const key = readbackKey(id, exportSha, acceptance);
	const child = await createBead(t, title ?? `LIVEREADBACK: ${key}`, ["-t", "task", "-l", LIVE_READBACK_LABEL, "--parent", epic,
		"--deps", `related:${id}`, "--external-ref", externalRef ?? `${URN}${key}`,
		"--description", `WHAT: read back the boxes omp-kit verify deferred when it closed ${id} on export ${exportSha}: live proof.`,
		"--acceptance-criteria", acceptance]);
	return { child, key };
}

test("moves child to new export", async () => {
	const code = await twoExportRepo("readback-supersede-move");
	const t = await policyTracker("readback-supersede-move-t");
	const env = trackerEnv(t);
	const epic = await createBead(t, "supersede epic");
	const ac = `${BUILD}\n${LIVE}`;
	const id = await reviewBead(t, "supersede parent", ac, epic);
	const { child, key: oldKey } = await oldChild(t, id, epic, code.oldSha, LIVE);
	approveFixture(id, ac, code.dir, code.newSha);
	const res = await verifyBead({ bead: id, exportSha: code.newSha, repo: code.dir, actor: "Peer", env, trackerRepo: t.dir, family: "same (bun)" });
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.child).toBe(child);
	const newKey = readbackKey(id, code.newSha, LIVE);
	expect(newKey).not.toBe(oldKey);
	const moved = await row(t, child);
	expect(moved.status).toBe("open");
	expect(moved.title).toBe(`LIVEREADBACK: ${newKey}`);
	expect(moved.external_ref).toBe(`${URN}${newKey}`);
	expect(String(moved.description)).toContain(`on export ${code.newSha}`);
	expect(String(moved.description)).not.toContain(code.oldSha);
	expect(moved.acceptance_criteria).toBe(LIVE);
	expect(res.log).toContain("supersede");
	expect((await row(t, id)).status).toBe("closed");
	const children = JSON.parse((await brun(["list", "--status", "all", "--label", LIVE_READBACK_LABEL, "--limit", "0", "--json"], t.dir, env)).out) as { issues?: unknown[] } | unknown[];
	expect((Array.isArray(children) ? children : children.issues ?? []).length).toBe(1);
}, fixtureDeadlineS(120) * 1_000);

test("reopens a deferred withdrawn child before moving it", async () => {
	const code = await twoExportRepo("readback-supersede-resume");
	const t = await policyTracker("readback-supersede-resume-t");
	const env = trackerEnv(t);
	const epic = await createBead(t, "supersede resume epic");
	const ac = `${BUILD}\n${LIVE}`;
	const id = await reviewBead(t, "supersede resume parent", ac, epic);
	const { child } = await oldChild(t, id, epic, code.oldSha, LIVE);
	// Withdraw the old child exactly the way verify does after a failed act: defer it, then
	// record the machine receipt with its exact revision on the parent.
	const defer = await brun(["update", child, "--status", "deferred", "--transition-comment", "fixture withdraws the old readback", "--actor", "Peer"], t.dir, env);
	expect(defer.rc).toBe(0);
	const frozen = await row(t, child);
	expect(frozen.status).toBe("deferred");
	const receipt = JSON.stringify({ version: 1, parent: id, child, actor: "Peer", updated_at: String(frozen.updated_at) });
	const noted = await brun(["comments", "add", id, "-m", `verify-rollback:${receipt}`, "--actor", "Peer"], t.dir, env);
	expect(noted.rc).toBe(0);
	approveFixture(id, ac, code.dir, code.newSha);
	const res = await verifyBead({ bead: id, exportSha: code.newSha, repo: code.dir, actor: "Peer", env, trackerRepo: t.dir, family: "same (bun)" });
	expect(res.code, res.log).toBe("CLOSED");
	// The revision-bound reopen ran before the move: no --if-unchanged refusal, child open on the new export.
	const order = res.acts.map(act => act.join(" "));
	const reopened = order.findIndex(act => act.includes(`update ${child} --status open`));
	const movedAt = order.findIndex(act => act.includes(`update ${child} --title`));
	expect(reopened).toBeGreaterThanOrEqual(0);
	expect(movedAt).toBeGreaterThan(reopened);
	const moved = await row(t, child);
	const newKey = readbackKey(id, code.newSha, LIVE);
	expect(moved.status).toBe("open");
	expect(moved.title).toBe(`LIVEREADBACK: ${newKey}`);
	expect(moved.external_ref).toBe(`${URN}${newKey}`);
	expect(res.log).toContain("supersede");
	expect((await row(t, id)).status).toBe("closed");
}, fixtureDeadlineS(120) * 1_000);

test("refuses changed text and twin children", async () => {
	const code = await twoExportRepo("readback-supersede-refuse");
	// Changed acceptance text: the child names an obligation the parent no longer defers.
	{
		const t = await policyTracker("readback-supersede-changed-t");
		const env = trackerEnv(t);
		const epic = await createBead(t, "supersede changed epic");
		const ac = `${BUILD}\n${LIVE}`;
		const id = await reviewBead(t, "supersede changed parent", ac, epic);
		const staleAcceptance = "- [ ] [c] [live] on the installed kit `sh scripts/t.sh` -> 15 pass";
		const stale = await oldChild(t, id, epic, code.oldSha, staleAcceptance);
		approveFixture(id, ac, code.dir, code.newSha);
		const before = await row(t, stale.child);
		const res = await verifyBead({ bead: id, exportSha: code.newSha, repo: code.dir, actor: "Peer", env, trackerRepo: t.dir, family: "same (bun)" });
		expect(res.code, res.log).toBe("PENDING");
		expect(res.log).toContain(stale.child);
		expect(res.log).toMatch(/different obligation|acceptance changed/);
		const kept = await row(t, stale.child);
		expect(kept.external_ref).toBe(before.external_ref);
		expect(kept.title).toBe(before.title);
		expect(kept.status).toBe("open");
		expect((await row(t, id)).status).toBe("in_review");
	}
	// Twin children: two live-readback obligations refuse with both ids named.
	{
		const t = await policyTracker("readback-supersede-twins-t");
		const env = trackerEnv(t);
		const epic = await createBead(t, "supersede twins epic");
		const ac = `${BUILD}\n${LIVE}`;
		const id = await reviewBead(t, "supersede twins parent", ac, epic);
		const first = await oldChild(t, id, epic, code.oldSha, LIVE);
		const second = await oldChild(t, id, epic, code.oldSha, LIVE, "LIVEREADBACK: twin probe", `${URN}${"0".repeat(64)}`);
		approveFixture(id, ac, code.dir, code.newSha);
		const res = await verifyBead({ bead: id, exportSha: code.newSha, repo: code.dir, actor: "Peer", env, trackerRepo: t.dir, family: "same (bun)" });
		expect(res.code, res.log).toBe("PENDING");
		expect(res.log).toContain(first.child);
		expect(res.log).toContain(second.child);
		expect((await row(t, id)).status).toBe("in_review");
	}
}, fixtureDeadlineS(120) * 1_000);
