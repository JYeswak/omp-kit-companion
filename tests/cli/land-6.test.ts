// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, fixture, git, hunkSetup, landArgs, patchHold, scratch } from "./private-index-land.helpers.ts";
import { writeFakeOvnfs, checkoutSetup, rmLogNames, firstCheckoutPath, ovnfsEnv } from "./land-checkout.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

test("CHECKOUTRETAIN1 typechange/symlink is kept", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-link", files: { "owned.txt": "placeholder\n" }, diff: [{ path: "owned.txt", status: "T" }] },
	]);
	const coDir = firstCheckoutPath(setup.lsJson);
	rmSync(join(coDir, "owned.txt"));
	symlinkSync("nowhere-target.txt", join(coDir, "owned.txt"));
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-link"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.name).toBe("co-link");
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 symlink dir escaping the checkout is kept", () => {
	const { work, fakeBin } = fixture();
	mkdirSync(join(work, "link"), { recursive: true });
	writeFileSync(join(work, "link", "inner.txt"), "escape probe\n");
	const setup = checkoutSetup(work, [
		{ name: "co-escape", files: {}, diff: [{ path: "link/inner.txt", status: "M" }] },
	]);
	const coDir = firstCheckoutPath(setup.lsJson);
	const outsideDir = join(scratch, `co-outside-${globalThis.fixtureNumber++}`);
	mkdirSync(outsideDir, { recursive: true });
	writeFileSync(join(outsideDir, "inner.txt"), "escape probe\n");
	symlinkSync(outsideDir, join(coDir, "link"));
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "link/inner.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("link/inner.txt"), "--checkout", "co-escape"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.name).toBe("co-escape");
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["<path-escapes-checkout>"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 diff failure keeps and land stays PUSHED", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-difffail", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-difffail"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup, "diff") });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 rm failure keeps and land stays PUSHED", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-rmfail", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-rmfail"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup, "rm") });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["<rm-failed>"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 garbage ls JSON leaves land PUSHED", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-garbage", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-garbage"], hold, {
		amDir: fakeBin,
		gitEnv: { OVNFS_LS_JSON: "not json{{{", OVNFS_DIFF_DIR: setup.diffDir, OVNFS_RM_LOG: setup.rmLog, OVNFS_FAIL: "", OVNFS_SLEEP_S: "" },
	});
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutScan: string; checkoutsRemoved: string[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutScan).toBe("UNAVAILABLE");
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 scan timeout is fail-open (TIMED_OUT, PUSHED)", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-slow-a", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
		{ name: "co-slow-b", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
		{ name: "co-slow-c", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
		{ name: "co-slow-d", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	// Each diff sleeps past the 2 s diff deadline, so every assessed row is kept
	// with <diff-unavailable> and the sweep stops at its budget: TIMED_OUT,
	// PUSHED, nothing removed. The kept count (1 or 2) depends on kill timing,
	// so only its shape is pinned.
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup, "", "3") });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutScan: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[]; checkoutsMatching: string[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutScan).toBe("TIMED_OUT");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBeGreaterThanOrEqual(1);
	for (const kept of data.checkoutsKept) expect(kept.unappliedPaths).toEqual(["<diff-unavailable>"]);
	expect(data.checkoutsMatching).toEqual([]);
});

test("CHECKOUTRETAIN1 dry run removes nothing", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-dry", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, ["--paths", "owned.txt", "--message", "feat(land): dry run [test]"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
	const data = run.body.data as { checkoutsRemoved?: string[] };
	expect(data.checkoutsRemoved ?? []).toEqual([]);
});

test("CHECKOUTRETAIN1 --keep-checkout leaves the named checkout in place", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-keep", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-keep", "--keep-checkout"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutScan: string; checkoutsRemoved: string[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutScan).toBe("SKIPPED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 land --patch inside a checkout names it", () => {
	const setup = hunkSetup("none");
	const { work, fakeBin, patch } = setup;
	const repo = git(work, ["rev-parse", "--show-toplevel"]).trim();
	const coDir = join(scratch, `co-patch-${globalThis.fixtureNumber++}`);
	mkdirSync(coDir, { recursive: true });
	mkdirSync(join(coDir, "feature"), { recursive: true });
	writeFileSync(join(coDir, "service.txt"), readFileSync(join(setup.caller, "service.txt"), "utf8"));
	writeFileSync(join(coDir, "feature", "added.txt"), readFileSync(join(setup.caller, "feature", "added.txt"), "utf8"));
	const innerPatch = join(coDir, "change.patch");
	writeFileSync(innerPatch, readFileSync(patch));
	const diffDir = join(scratch, `co-diff-${globalThis.fixtureNumber++}`);
	mkdirSync(diffDir, { recursive: true });
	const rmLog = join(scratch, `co-rm-${globalThis.fixtureNumber++}.log`);
	writeFileSync(rmLog, "");
	const lsJson = JSON.stringify({ checkouts: [{ name: "co-patch", id: "instance-co-patch", path: coDir, source: repo, dirty: true, created: new Date().toISOString(), touched: new Date().toISOString() }] });
	writeFileSync(join(diffDir, "co-patch.json"), JSON.stringify({ changes: [{ path: "service.txt", status: "M" }, { path: "feature/added.txt", status: "A" }] }));
	writeFakeOvnfs(fakeBin);
	const run = command(work, ["--patch", innerPatch, "-m", "feat(land): patch names checkout [test]", "--apply", "--yes"], patchHold(), {
		amDir: fakeBin,
		gitEnv: { OVNFS_LS_JSON: lsJson, OVNFS_DIFF_DIR: diffDir, OVNFS_RM_LOG: rmLog, OVNFS_FAIL: "", OVNFS_SLEEP_S: "", OMP_LAND_CHECK_CONTENT_FILE: setup.checkContent, OMP_LAND_CHECK_ADDED_FILE: setup.checkAdded },
	});
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual(["co-patch"]);
	expect(rmLogNames(rmLog)).toEqual(["co-patch"]);
});
