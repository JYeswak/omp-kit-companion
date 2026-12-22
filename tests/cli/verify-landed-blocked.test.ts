import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { verifyFixture, brun, createBead, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, row, sh, tracker, trackerEnv } from "./verify-fixture.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// The specifier is runtime-selected: the planted box sets VERIFY_MODULE to the parent commit's verify.ts.
const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const BOXES = "- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail";
const withStatus = (status: string, extra: Record<string, unknown> = {}) => ({ ...inReview(BOXES), status, ...extra });

test("VERIFYBLOCKED1: a blocked bead whose export is on origin/main and whose boxes replay green closes through verify", async () => {
	const { dir, sha } = await repo("landed-blocked");
	const br = fakeBr(withStatus("blocked"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("CLOSED");
	expect(br.state().status).toBe("closed");
	const close = br.acts().find(act => act.startsWith("close "));
	expect(close).toBeDefined();
	expect(String(br.state().closed_transition)).toContain("landed admission: kit-1 was blocked, not in_review");
	expect(close).not.toContain("--force");
	// The status transition is the first recorded act: br workflows permit blocked -> open -> closed, never blocked -> closed.
	expect(br.acts()[0]).toMatch(/^update kit-1 --status open --transition-comment verify landed admission by Peer: kit-1 was blocked/);
});

test("VERIFYBLOCKED1: an in_progress bead on origin/main closes the same way", async () => {
	const { dir, sha } = await repo("landed-in-progress");
	const br = fakeBr(withStatus("in_progress"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("CLOSED");
	expect(br.state().status).toBe("closed");
});

test("VERIFYBLOCKED1: an open dependency edge is reported in the close, never a refusal", async () => {
	const { dir, sha } = await repo("landed-blocked-dep");
	const br = fakeBr(withStatus("blocked", { dependencies: [{ id: "kit-9", dependency_type: "blocks", status: "open" }] }));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("CLOSED");
	expect(br.acts().find(act => act.startsWith("close "))).toContain("--force");
	expect(res.log).toContain("open dependency edge reported, not a refusal: kit-9");
	expect(br.state().status).toBe("closed");
});

test("VERIFYBLOCKED1: a blocked bead whose export sha is not on origin/main is still refused NOT_IN_REVIEW and nothing runs", async () => {
	const { dir } = await repo("unlanded-blocked", {}, true);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "unpublished [test]"], dir);
	const unlanded = (await sh(["git", "rev-parse", "HEAD"], dir)).trim();
	const br = fakeBr(withStatus("blocked"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: unlanded, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("NOT_IN_REVIEW");
	expect(res.replays).toEqual([]);
	expect(br.acts()).toEqual([]);
	expect(br.state().status).toBe("blocked");
});

/** The omp-kit tracker's real close policy: blocked and in_progress cannot move straight to closed, and open -> closed needs a reviewer report. */
const POLICY = [
	"workflow:", "  strict: true", "  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]", "  transitions:",
	"    initial: [open]", "    open: [in_progress, blocked, deferred, closed]", "    in_progress: [in_review, open, blocked, deferred]",
	"    in_review: [closed, rework]", "    rework: [in_progress, in_review, open]", "    blocked: [open, in_progress]", "    deferred: [open]", "    closed: [open]",
	"  required_fields:", "    closed: [acceptance_criteria, transition_comment]", "  gates:", "    \"in_review -> closed\":", "      require_all:",
	"        - min_reviewers: 1", "    \"open -> closed\":", "      require_all:", "        - min_reviewers: 1", "",
].join("\n");

async function realBead(t: { dir: string; db: string }, status: "blocked" | "in_progress", withOpenDependency: boolean): Promise<string> {
	const env = trackerEnv(t);
	const description = "WHAT: landed-blocked fixture.\n\nWHY: proves verify closes landed work under the real workflow policy.";
	const id = await createBead(t, `landed ${status}${withOpenDependency ? " with dependency" : ""}`, ["--description", description, "--acceptance-criteria", BOXES, "--assignee", "Author"]);
	if (withOpenDependency) {
		const dependency = await createBead(t, "open dependency", ["--description", description, "--acceptance-criteria", BOXES]);
		const edge = await brun(["dep", "add", id, dependency, "--actor", "Peer"], t.dir, env);
		expect(edge.rc, edge.out).toBe(0);
	}
	const moved = await brun(["update", id, "--status", status, "--actor", "Author"], t.dir, env);
	expect(moved.rc, moved.out).toBe(0);
	return id;
}

for (const [status, withOpenDependency] of [["blocked", false], ["blocked", true], ["in_progress", false]] as const) {
	test(`VERIFYBLOCKED1: under the real workflow policy a landed ${status} bead${withOpenDependency ? " with an open dependency" : ""} closes through verify`, async () => {
		const { dir, sha } = await repo("landed-real");
		const t = await tracker(join(dir, ".."), `landed-real-${status}-${withOpenDependency}`);
		writeFileSync(join(t.dir, ".beads", "policy.yaml"), POLICY);
		const id = await realBead(t, status, withOpenDependency);
		const res = await verifyFixture({ bead: id, exportSha: sha, repo: dir, trackerRepo: t.dir, actor: "Peer", env: trackerEnv(t), lesson: "landed-blocked fixture" });
		expect(res.code, res.log).toBe("CLOSED");
		const closed = await row(t, id);
		expect(closed.status).toBe("closed");
		expect(closed.acceptance_criteria).toBe(BOXES.replace("- [ ]", "- [x]"));
	});
}

test("VERIFYBLOCKED1: a landed rework bead is still refused NOT_IN_REVIEW and nothing runs", async () => {
	const { dir, sha } = await repo("landed-rework");
	const br = fakeBr(withStatus("rework"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("NOT_IN_REVIEW");
	expect(res.replays).toEqual([]);
	expect(br.acts()).toEqual([]);
});

test("VERIFYBLOCKED1: a landed bead in a non-rework disallowed status is still refused", async () => {
	const { dir, sha } = await repo("landed-deferred");
	const br = fakeBr(withStatus("deferred"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("NOT_IN_REVIEW");
	expect(br.acts()).toEqual([]);
});

test("VERIFYBLOCKED1: a landed blocked bead whose box fails replay is sent to rework, never closed", async () => {
	const { dir, sha } = await repo("landed-blocked-red");
	const br = fakeBr(withStatus("blocked", { acceptance_criteria: "- [ ] [a] [landed] `sh scripts/bad.sh` -> 0 fail" }));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo });
	expect(res.code, res.log).toBe("REWORK");
	expect(br.state().status).toBe("rework");
});
