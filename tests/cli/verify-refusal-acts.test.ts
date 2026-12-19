import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { verifyBead } from "../../src/verify.ts";
import { fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, verifyFixture } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// NEEDSINTAKEACT1 (ompkit-v9zhd6): an ACCEPTANCE_NOT_REPLAYABLE refusal prints an intake act and must run it, so the
// bead leaves the review queue as open + needs-intake instead of staying in_review unlabeled.
jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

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
	expect(res.acts).toEqual([["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(res.acts.map(act => act.slice(1).join(" "))).toEqual(br.acts());
});
