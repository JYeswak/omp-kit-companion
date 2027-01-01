import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as Verify from "../../src/verify.ts";
import { approveFixture, createBead, installFixtureIdentity, repo, restoreFixtureIdentity, row, sh, tracker, trackerEnv } from "./verify-fixture.ts";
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

test("GAP1 cross-repo verify closes with the exact exported lesson target in the project repo", async () => {
	const { dir, sha } = await repo("lessonclass-gap1-code", {}, true);
	const t = await tracker(base, "lessonclass-gap1-code-t");
	const env = trackerEnv(t);
	const id = await createBead(t, "lessonclass gap1 code", beadArgs);
	approveFixture(id, acceptance, dir, sha);
	const res = await verifyModule.verifyBead({ bead: id, exportSha: sha, repo: dir, trackerRepo: t.dir, actor: "Peer", env, lesson: "cross-repo close fixture", lessonClass: "UNPROVEN_GUARD", lessonTarget: "scripts/t.sh:2" });
	expect(res.code, res.log).toBe("CLOSED");
	const rows = localLessons(t.dir);
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ class: "UNPROVEN_GUARD", target: "scripts/t.sh:2", bead: id });
	expect((await row(t, id)).status).toBe("closed");
}, fixtureDeadlineS(60) * 1_000);

test("GAP1 rejects a target absent from the export even when the tracker repo has it", async () => {
	const { dir, sha } = await repo("lessonclass-gap1-absent", {}, true);
	const t = await tracker(base, "lessonclass-gap1-absent-t");
	// The tracker repo carries the export commit's objects and adds a file of its own at HEAD.
	const gitEnv = { GIT_CEILING_DIRECTORIES: base, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	await sh(["git", "init", "-q", "-b", "main"], t.dir, gitEnv);
	await sh(["git", "fetch", "-q", dir, "HEAD"], t.dir, gitEnv);
	await sh(["git", "checkout", "-q", "FETCH_HEAD", "--", "scripts"], t.dir, gitEnv);
	writeFileSync(join(t.dir, "scripts", "tracker-only.sh"), "#!/bin/sh\necho tracker-only\n");
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "scripts/tracker-only.sh"], t.dir, gitEnv);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "tracker-only file [test]"], t.dir, gitEnv);
	const env = trackerEnv(t);
	const id = await createBead(t, "lessonclass gap1 absent", beadArgs);
	approveFixture(id, acceptance, dir, sha);
	const res = await verifyModule.verifyBead({ bead: id, exportSha: sha, repo: dir, trackerRepo: t.dir, actor: "Peer", env, lesson: "absent target fixture", lessonClass: "UNPROVEN_GUARD", lessonTarget: "scripts/tracker-only.sh:1" });
	expect(res.code, res.log).toBe("LESSON_INVALID");
	expect(res.log).toContain("LESSON_TARGET_NOT_IN_EXPORT");
	expect(res.acts).toEqual([]);
	expect(localLessons(t.dir)).toHaveLength(0);
	expect((await row(t, id)).status).not.toBe("closed");
}, fixtureDeadlineS(60) * 1_000);
