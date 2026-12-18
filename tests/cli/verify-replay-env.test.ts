import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity } from "./verify-fixture.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// The specifier is runtime-selected: the planted box sets VERIFY_MODULE to the parent commit's verify.ts.
const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

// VERIFYHOSTENV1 (ompkit-yczjr): the omp host's touch hook (a PYTHONPATH sitecustomize, a BUN_OPTIONS --preload, PI_TOUCH_*)
// rode into every replayed box, so one box passed or failed by which host launched verify. The box prints what it sees.
const PROBE = "#!/bin/sh\necho \"HOOK:${PYTHONPATH:-unset}:${PYTHONSTARTUP:-unset}:${BUN_OPTIONS:-unset}:${PI_TOUCH_SOCK:-unset}:${PI_TOUCH_ID:-unset}\"\n";
const BOX = "- [ ] [a] [build] `sh scripts/hook-env.sh` -> HOOK:unset:unset:unset:unset:unset";

test("host hook env: PYTHONPATH, PYTHONSTARTUP, BUN_OPTIONS and PI_TOUCH_* set on verify never reach a replayed box", async () => {
	const { dir, sha } = await repo("hook-env", { "hook-env.sh": PROBE });
	const br = fakeBr(inReview(BOX));
	const env = {
		...br.env,
		PYTHONPATH: "/nonexistent/touch-hook/sitecustomize",
		PYTHONSTARTUP: "/nonexistent/startup.py",
		// A value bun itself accepts: the fixture tracker is a bun script that inherits verify's own env.
		BUN_OPTIONS: "--smol",
		PI_TOUCH_SOCK: "/nonexistent/touch.sock",
		PI_TOUCH_ID: "touch-1",
	};
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", true]]);
	// The launching host may carry more PI_TOUCH_* variables of its own, so the log is checked per name.
	const removed = res.log.split("\n").find(line => line.startsWith("replay env: removed host hook variables")) ?? "";
	for (const key of ["BUN_OPTIONS", "PI_TOUCH_ID", "PI_TOUCH_SOCK", "PYTHONPATH", "PYTHONSTARTUP"]) expect(removed).toContain(key);
});

// VERIFYPLANTENV1 (ompkit-fp72.146): the verifier seat's own PLANT_PARENT (the shared-mode driver's parent sha) rode into
// every replayed box, and plant-parent.sh prefers it over the export's HEAD~1, so a planted box replayed the caller's tree
// and the box judged the wrong commit (a real planted negative returned rc 1 and forced REWORK). The box prints what it sees.
const PLANT_PROBE = "#!/bin/sh\necho \"PLANT:${PLANT_PARENT:-unset}\"\n";
const PLANT_BOX = "- [ ] [a] [build] `sh scripts/plant-probe.sh` -> PLANT:unset";

test("VERIFYPLANTENV1: PLANT_PARENT set on verify never reaches a replayed box", async () => {
	const { dir, sha } = await repo("plant-parent-env", { "plant-probe.sh": PLANT_PROBE });
	const br = fakeBr(inReview(PLANT_BOX));
	const env = { ...br.env, PLANT_PARENT: "2ce2970acb9712d5b2c0261c89dbb8df6d10df42" };
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", true]]);
	const removed = res.log.split("\n").find(line => line.startsWith("replay env: removed host hook variables")) ?? "";
	expect(removed).toContain("PLANT_PARENT");
});

// VERIFYINDEXENV1 (ompkit-3w95h): a caller's leaked GIT_INDEX_FILE (measured on ompkit-54pd2) turned the export
// integrity check's git diff-files red and refused a green bead as "the source lacks objects". The box reports what
// git selectors it sees; none of the caller's leaked selectors may reach the replayed box or the export build.
const INDEX_PROBE = "#!/bin/sh\necho \"GIT:${GIT_INDEX_FILE:-unset}:${GIT_COMMON_DIR:-unset}:${GIT_OBJECT_DIRECTORY:-unset}:${GIT_ALTERNATE_OBJECT_DIRECTORIES:-unset}\"\n";
const INDEX_BOX = "- [ ] [a] [build] `sh scripts/git-index-env.sh` -> GIT:unset:unset:unset:unset";

test("VERIFYINDEXENV1: a leaked GIT_INDEX_FILE and other git selectors never reach a replayed box", async () => {
	const { dir, sha } = await repo("git-index-env", { "git-index-env.sh": INDEX_PROBE });
	const br = fakeBr(inReview(INDEX_BOX));
	const env = {
		...br.env,
		GIT_INDEX_FILE: "/nonexistent/foreign.index",
		GIT_COMMON_DIR: "/nonexistent/foreign-common.git",
		GIT_OBJECT_DIRECTORY: "/nonexistent/foreign-objects",
		GIT_ALTERNATE_OBJECT_DIRECTORIES: "/nonexistent/foreign-alternates",
	};
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", true]]);
	const removed = res.log.split("\n").find(line => line.startsWith("replay env: removed host hook variables")) ?? "";
	for (const key of ["GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) expect(removed).toContain(key);
});
