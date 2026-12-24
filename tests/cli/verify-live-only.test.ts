import { afterAll, beforeAll, expect, test } from "bun:test";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, verifyFixture } from "./verify-fixture.ts";

beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const lane = { id: "ompkit-kup44", status: "open", assignee: null, labels: [], acceptance_criteria: "" };

test("LIVEONLYCHILD1 control: one [build] box and one [live] box close on PASS and move the [live] box word for word into a LIVEREADBACK child", async () => {
	const { dir, sha } = await repo("liveonly-control");
	const live = "- [ ] [b] [live] `sh scripts/t.sh` -> 16 pass 0 fail";
	const br = fakeBr(inReview(`- [ ] [a] [build] \`sh scripts/t.sh\` -> 16 pass 0 fail\n${live}`), { extraBeads: [lane] });
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.child).toBeDefined();
	expect(br.state(res.child!).acceptance_criteria).toBe(live);
	expect(br.state(res.child!).labels).toEqual(["live-readback"]);
	expect(br.state().status).toBe("closed");
}, fixtureDeadlineS(60) * 1000);

test("LIVEONLYCHILD1 planted: an all-[live] bead ends with a recorded needs-spec refusal and the needs-intake label, never PENDING with empty acts", async () => {
	const { dir, sha } = await repo("liveonly-planted");
	const live = "- [ ] [a] [live] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [live] `sh scripts/t.sh` -> 16 pass 0 fail";
	const br = fakeBr(inReview(live), { extraBeads: [lane] });
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, family: "same (bun)" });
	expect(res.code, res.log).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.acts).toEqual([["br", "update", "kit-1", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(br.state().status).toBe("in_review");
	expect(br.state().labels).toEqual(["needs-intake"]);
	expect(res.log).toContain("needs-spec");
}, fixtureDeadlineS(60) * 1000);
