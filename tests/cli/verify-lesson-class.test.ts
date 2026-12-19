import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Verify from "../../src/verify.ts";
import { approveFixture, createBead, installFixtureIdentity, repo, restoreFixtureIdentity, row, tracker, trackerEnv } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
// Runtime-selected on purpose: scripts/plant-parent.sh swaps the module under test through
// LESSONCLASS_VERIFY_MOD to show the parent closes a classless lesson instead of refusing it.
const verifyModule: typeof Verify = await import(process.env.LESSONCLASS_VERIFY_MOD ?? "../../src/verify.ts");

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const markerRoot = process.env.GRADE_WAVE_SCRATCH || undefined;
const base = ownedTmp("verify-lesson-class", markerRoot === undefined ? {} : { root: markerRoot }).path;
const acceptance = "- [ ] [a] [build] `sh scripts/t.sh` -> 0 fail";
const beadArgs = ["--description", "WHAT: fixture bead.\nWHY: fixture reason.", "--acceptance-criteria", acceptance, "--labels", "kind:fix", "--assignee", "Author"];
const localLessons = (dir: string): Record<string, unknown>[] => {
	const path = join(dir, ".omp", "lessons.local.jsonl");
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line: string) => JSON.parse(line) as Record<string, unknown>);
};

test("LESSONCLASS1 records no catch-all row for a classless close, and still closes the bead", async () => {
	const { dir, sha } = await repo("lessonclass-classless", {}, true);
	const t = await tracker(base, "lessonclass-classless-t");
	const env = trackerEnv(t);
	const id = await createBead(t, "lessonclass classless", beadArgs);
	approveFixture(id, acceptance, dir, sha);
	const res = await verifyModule.verifyBead({ bead: id, exportSha: sha, repo: dir, actor: "Peer", env, lesson: "classless close fixture" });
	expect(res.code).toBe("CLOSED");
	expect(res.log).toContain("lesson: not recorded");
	expect(localLessons(dir)).toHaveLength(0);
	const after = await row(t, id);
	expect(after.status).toBe("closed");
}, fixtureDeadlineS(60) * 1_000);

test("LESSONCLASS1 records the typed class and the checked target on a close", async () => {
	const { dir, sha } = await repo("lessonclass-typed", {}, true);
	const t = await tracker(base, "lessonclass-typed-t");
	const env = trackerEnv(t);
	const id = await createBead(t, "lessonclass typed", beadArgs);
	approveFixture(id, acceptance, dir, sha);
	const res = await verifyModule.verifyBead({ bead: id, exportSha: sha, repo: dir, actor: "Peer", env, lesson: "typed close fixture", lessonClass: "UNPROVEN_GUARD", lessonTarget: "NONE: fixture lesson records no code target" });
	expect(res.code).toBe("CLOSED");
	const rows = localLessons(dir);
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ class: "UNPROVEN_GUARD", target: "NONE: fixture lesson records no code target", bead: id });
}, fixtureDeadlineS(60) * 1_000);

test("LESSONCLASS1 refuses a cited target the exact export does not contain", async () => {
	const { dir, sha } = await repo("lessonclass-badtarget", {}, true);
	const t = await tracker(base, "lessonclass-badtarget-t");
	const env = trackerEnv(t);
	const id = await createBead(t, "lessonclass badtarget", beadArgs);
	approveFixture(id, acceptance, dir, sha);
	const res = await verifyModule.verifyBead({ bead: id, exportSha: sha, repo: dir, actor: "Peer", env, lesson: "bad target fixture", lessonClass: "UNPROVEN_GUARD", lessonTarget: "src/not-in-this-export.ts:12" });
	expect(res.code).toBe("LESSON_INVALID");
	expect(res.log).toContain("LESSON_TARGET_NOT_IN_EXPORT");
	expect(res.acts).toEqual([]);
	expect(localLessons(dir)).toHaveLength(0);
	expect((await row(t, id)).status).not.toBe("closed");
}, fixtureDeadlineS(60) * 1_000);
