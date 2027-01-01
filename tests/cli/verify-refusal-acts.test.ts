import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyBead } from "../../src/verify.ts";
import { brun, createBead, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, row, tracker, trackerEnv, verifyFixture } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// NEEDSINTAKEACT1 (ompkit-v9zhd6): an ACCEPTANCE_NOT_REPLAYABLE refusal prints an intake act and must run it, so the
// bead leaves the review queue as open + needs-intake instead of staying in_review unlabeled.
// NEEDSINTAKEACT2 (ompkit-l7pz7v): the real .beads/policy.yaml refuses in_review -> open, so an in_review refusal
// must move through rework with its transition comment and only then open + needs-intake; an open bead stays
// idempotent on the direct open + label act.
jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const POLICY_FIXTURE = `workflow:
  strict: true
  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]
  transitions:
    initial: [open]
    open: [in_progress, blocked, deferred, closed]
    in_progress: [in_review, open, blocked, deferred]
    in_review: [closed, rework, blocked]
    rework: [in_progress, in_review, open]
    blocked: [open, in_progress]
    deferred: [open]
    closed: [open]
  status_groups:
    ready: [open, rework]
  required_fields:
    "open -> in_progress": [acceptance_criteria_present]
    in_review: [acceptance_criteria_present, transition_comment]
    closed: [acceptance_criteria, transition_comment]
    blocked: [transition_comment]
    "in_review -> blocked": [transition_comment]
    deferred: [transition_comment]
  gates:
    "in_review -> closed":
      require_all:
        - min_reviewers: 1
    "open -> closed":
      require_all:
        - min_reviewers: 1
`;
const REWORK_COMMENT = "verify: acceptance not replayable; returning to intake";
const intake = (await import(process.env.VERIFY_INTAKE_MODULE ?? "../../src/verify-intake.ts")) as typeof import("../../src/verify-intake.ts");

async function policyTracker(root: string, name: string): Promise<{ dir: string; db: string }> {
	const t = await tracker(root, name);
	writeFileSync(join(t.dir, ".beads", "policy.yaml"), POLICY_FIXTURE);
	return t;
}

async function inReviewBead(t: { dir: string; db: string }, ac: string): Promise<string> {
	const env = trackerEnv(t);
	const id = await createBead(t, "refusal policy fixture", ["--acceptance-criteria", ac, "--assignee", "Author"]);
	for (const args of [
		["update", id, "--status", "in_progress", "--actor", "Author"],
		["update", id, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "Author"],
	]) {
		const r = await brun(args, t.dir, env);
		if (r.rc !== 0) throw new Error(`${args.slice(0, 3).join(" ")} -> ${r.rc}: ${r.out}`);
	}
	return id;
}

async function runRealActs(t: { dir: string; db: string }, env: Record<string, string>, acts: string[][]): Promise<{ acts: string[][]; failure: string | null }> {
	const ran: string[][] = [];
	for (const act of acts) {
		ran.push(act);
		const r = await brun(act.slice(1), t.dir, env);
		if (r.rc !== 0) return { acts: ran, failure: `act failed rc ${r.rc}: ${r.out}` };
	}
	return { acts: ran, failure: null };
}

test("NEEDSINTAKEACT1 control: a replayable bead still closes on PASS with its usual acts", async () => {
	const { dir, sha } = await repo("refusal-acts-control");
	const br = fakeBr(inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("CLOSED");
	expect(br.state().status).toBe("closed");
	expect(br.acts().some(act => act.startsWith("close "))).toBe(true);
});

test("NEEDSINTAKEACT1 planted: an unreplayable box moves the bead to open needs-intake and the acts are the acts performed", async () => {
	const { dir, sha } = await repo("refusal-acts-planted");
	const br = fakeBr(inReview("- [ ] [a] [build] the page works"));
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(br.state().status).toBe("open");
	expect(br.state().labels).toEqual(["needs-intake"]);
	expect(res.acts).toEqual([
		["br", "update", "kit-1", "--status", "rework", "--transition-comment", REWORK_COMMENT, "--actor", "Peer"],
		["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"],
	]);
	expect(res.acts.map(act => act.slice(1).join(" "))).toEqual(br.acts());
});

test("NEEDSINTAKEACT2: verify under the real policy moves an in_review unreplayable bead through rework to open needs-intake and stays idempotent", async () => {
	const { dir, sha } = await repo("refusal-acts-policy-integration");
	const t = await policyTracker(dirname(dir), "refusal-acts-policy-integration-t");
	const env = trackerEnv(t);
	const id = await inReviewBead(t, "- [ ] [a] [build] the page works");
	const res = await verifyBead({ bead: id, exportSha: sha, repo: dir, actor: "Peer", env, trackerRepo: t.dir });
	expect(res.code, res.log).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.acts).toEqual([
		["br", "update", id, "--status", "rework", "--transition-comment", REWORK_COMMENT, "--actor", "Peer"],
		["br", "update", id, "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"],
	]);
	expect(await row(t, id), res.log).toMatchObject({ status: "open", labels: ["needs-intake"] });
	const again = await verifyBead({ bead: id, exportSha: sha, repo: dir, actor: "Peer", env, trackerRepo: t.dir });
	expect(again.code, again.log).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(again.acts).toEqual([["br", "update", id, "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(await row(t, id), again.log).toMatchObject({ status: "open", labels: ["needs-intake"] });
}, fixtureDeadlineS(120) * 1_000);

test("NEEDSINTAKEACT2-planted: imported intake acts respect the real policy from in_review and leave the bead open needs-intake", async () => {
	const { dir, sha } = await repo("refusal-acts-policy-planted");
	const t = await policyTracker(dirname(dir), "refusal-acts-policy-planted-t");
	const env = trackerEnv(t);
	const id = await inReviewBead(t, "- [ ] [a] [build] the page works");
	const log: string[] = [];
	const first = await intake.refuseUnreplayable({ bead: id, exportSha: sha, actor: "Peer", status: "in_review" }, false, log, "not replayable", acts => runRealActs(t, env, acts));
	expect(first.code, first.log).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(first.acts).toEqual([
		["br", "update", id, "--status", "rework", "--transition-comment", REWORK_COMMENT, "--actor", "Peer"],
		["br", "update", id, "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"],
	]);
	expect(await row(t, id), first.log).toMatchObject({ status: "open", labels: ["needs-intake"] });
	const second = await intake.refuseUnreplayable({ bead: id, exportSha: sha, actor: "Peer", status: "open" }, false, log, "not replayable", acts => runRealActs(t, env, acts));
	expect(second.code, second.log).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(second.acts).toEqual([["br", "update", id, "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(await row(t, id), second.log).toMatchObject({ status: "open", labels: ["needs-intake"] });
}, fixtureDeadlineS(120) * 1_000);
