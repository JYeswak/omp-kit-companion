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
