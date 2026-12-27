/**
 * The acceptance checklist as br numbers it, against a native tracker: verify hands br item numbers, so a line that br
 * counts and verify does not see shifts every later tick onto a box nobody ran. The numbering itself is proved in
 * proofs/acceptance-checklist; these cases hold verify and preflight against the real br.
 */
import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { join } from "node:path";
import { verifyFixture, brun, createBead, installFixtureIdentity, repo, restoreFixtureIdentity, tracker, trackerEnv } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { preflightBead } from "../../src/preflight.ts";

jest.setTimeout(fixtureDeadlineS(60) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

async function close(name: string, acceptance: string) {
	const { dir, sha } = await repo("checklist");
	const t = await tracker(join(dir, ".."), name);
	const env = trackerEnv(t);
	const id = await createBead(t, name, ["--description", "WHAT: checklist fixture", "--acceptance-criteria", acceptance, "--assignee", "Author"]);
	for (const status of ["in_progress", "in_review"]) {
		const moved = await brun(["update", id, "--status", status, "--transition-comment", "fixture", "--actor", "Author"], t.dir, env);
		if (moved.rc !== 0) throw new Error(moved.out);
	}
	const res = await verifyFixture({ bead: id, exportSha: sha, repo: dir, actor: "Peer", env, family: "same (bun)", lesson: "checklist fixture", lessonClass: "UNPROVEN_GUARD", lessonTarget: "NONE: fixture lesson records no code target" });
	const row = JSON.parse((await brun(["show", id, "--json"], t.dir, env)).out)[0] as { status: string; acceptance_criteria: string };
	return { res, row };
}

test("a failing box written with another bullet is run and stops the close", async () => {
	const { res, row } = await close("star", "* [ ] [a] [build] `sh scripts/bad.sh` -> rc 0\n- [x] [b] [build] `sh scripts/t.sh` -> 16 pass 0 fail");
	expect({ code: res.code, status: row.status, ran: res.replays.map(r => r.command) }).toEqual({
		code: "REWORK", status: "rework", ran: ["sh scripts/bad.sh", "sh scripts/t.sh"],
	});
	expect(row.acceptance_criteria).toContain("* [ ] [a]");
});

test("a box after a fenced example gets its own tick and the bead closes", async () => {
	const { res, row } = await close("fence", "```\n- [ ] [a] [build] `sh scripts/bad.sh` -> rc 0\n```\n- [ ] [b] [build] `sh scripts/t.sh` -> 16 pass 0 fail");
	expect({ code: res.code, status: row.status, ran: res.replays.map(r => r.command) }).toEqual({ code: "CLOSED", status: "closed", ran: ["sh scripts/t.sh"] });
	expect(row.acceptance_criteria).toContain("- [x] [b]");
	expect(row.acceptance_criteria).toContain("- [ ] [a]");
});

/** The AC_UNTICKED finding of `preflight close` on a native bead, and the acceptance after running the fix it prints. */
async function preflightFix(name: string, acceptance: string) {
	const { dir } = await repo("checklist");
	const t = await tracker(join(dir, ".."), name);
	const env = trackerEnv(t);
	const id = await createBead(t, name, ["--description", "WHAT: checklist fixture", "--acceptance-criteria", acceptance, "--assignee", "Author"]);
	const found = (await preflightBead("close", t.dir, id, { actor: "Peer", env })).findings.filter(f => f.code === "AC_UNTICKED");
	for (const { fix } of found) {
		if (fix === null) throw new Error("AC_UNTICKED prints no fix");
		const ran = await brun(fix.slice(1), t.dir, env);
		if (ran.rc !== 0) throw new Error(ran.out);
	}
	const row = JSON.parse((await brun(["show", id, "--json"], t.dir, env)).out)[0] as { acceptance_criteria: string };
	return { blocks: found.length > 0, after: row.acceptance_criteria };
}

test.each([
	["wrong-tick", "```\n- [x] [a] example\n```\n- [ ] [b] [build] `true` -> rc 0\n* [ ] untagged star note",
		{ blocks: true, after: "```\n- [x] [a] example\n```\n- [x] [b] [build] `true` -> rc 0\n* [x] untagged star note" }],
	["false-block", "```\n- [ ] [a] [build] `true` -> rc 0\n```\n- [x] [b] [build] `true` -> rc 0",
		{ blocks: false, after: "```\n- [ ] [a] [build] `true` -> rc 0\n```\n- [x] [b] [build] `true` -> rc 0" }],
	["let-through", "* [ ] [a] [build] `true` -> rc 0", { blocks: true, after: "* [x] [a] [build] `true` -> rc 0" }],
])("preflight close names br's own numbers: %s", async (name, acceptance, want) => {
	expect(await preflightFix(name, acceptance)).toEqual(want);
});

test("a descoped box is seen with any bullet, and a fenced example is no box", async () => {
	const codes = async (original: string) => {
		const bead = { id: "kit-1", status: "in_progress", assignee: "Author", labels: [], comments: [], created_at: "2026-12-05T00:00:00Z",
			updated_at: "2026-12-05T00:00:00Z", description: `WHAT: x\n\n## Original acceptance (before a move)\n${original}`, acceptance_criteria: "- [x] [b] [build] `true` -> rc 0" };
		return (await preflightBead("in-review", process.cwd(), "kit-1", { read: async () => [bead] })).findings.filter(f => f.code === "ACCEPTANCE_DESCOPED").length;
	};
	expect(await codes("* [ ] [a] [build] `true` -> rc 0\n- [ ] [b] [build] `true` -> rc 0")).toBe(1);
	expect(await codes("```\n- [ ] [a] example\n```\n- [ ] [b] [build] `true` -> rc 0")).toBe(0);
});
