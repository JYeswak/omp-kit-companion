// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, fixture, landArgs, repoRoot } from "./private-index-land.helpers.ts";
import { writeFakeOvnfs, checkoutSetup, rmLogNames, firstCheckoutPath, ovnfsEnv } from "./land-checkout.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

test("LANDREAPDEFAULT1 default without --checkout removes the unnamed fully-landed checkout", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-report", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; ovnfs: string; checkoutScan: string; checkoutsRemoved: string[]; checkoutsKept: unknown[]; checkoutsMatching: string[]; checkout_text: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual(["co-report"]);
	expect(data.checkoutsKept).toEqual([]);
	expect(data.checkoutsMatching).toEqual(["co-report"]);
	expect(data.checkout_text).toContain("Removed ovnfs checkout");
	expect(data.checkout_text).toContain("co-report");
	expect(rmLogNames(setup.rmLog)).toEqual(["co-report"]);
});

test("LANDREAPDEFAULT1 default keeps the unnamed checkout with one extra unlanded change", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-extra", files: { "owned.txt": "base owned\nowner change\n", "extra.txt": "extra\n" }, diff: [{ path: "owned.txt", status: "M" }, { path: "extra.txt", status: "A" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[]; checkoutsMatching: string[]; checkout_text: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.name).toBe("co-extra");
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["extra.txt"]);
	expect(data.checkoutsMatching).toEqual(["co-extra"]);
	expect(data.checkout_text).toContain("Kept co-extra");
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("LANDREAPDEFAULT1 --keep-checkout keeps both the fully-landed and the extra-change checkout", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-clean", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
		{ name: "co-extra", files: { "owned.txt": "base owned\nowner change\n", "extra.txt": "extra\n" }, diff: [{ path: "owned.txt", status: "M" }, { path: "extra.txt", status: "A" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--keep-checkout"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: unknown[]; checkoutsMatching: string[]; checkout_text: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept).toEqual([]);
	expect(data.checkoutsMatching).toEqual([]);
	expect(data.checkout_text).toContain("--keep-checkout");
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("LANDREAPDEFAULT1 default removes an old fully-landed checkout regardless of touch age", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-old", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }], touched: "2020-01-01T00:00:00.000Z" },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsMatching: string[]; checkout_text: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual(["co-old"]);
	expect(data.checkoutsMatching).toEqual(["co-old"]);
	expect(data.checkout_text).toContain("co-old");
	expect(rmLogNames(setup.rmLog)).toEqual(["co-old"]);
});

test("LANDREAPDEFAULT1 late final deadline is TIMED_OUT with no rm", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-slow-recheck", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	// Each diff fits its own 2 s deadline; together the reads exceed the 2.5 s
	// total budget, so the final gate keeps the checkout and the scan is TIMED_OUT.
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup, "", "1.5") });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutScan: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[]; checkoutsMatching: string[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutScan).toBe("TIMED_OUT");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.name).toBe("co-slow-recheck");
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["<rm-timeout>"]);
	expect(data.checkoutsMatching).toEqual(["co-slow-recheck"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CUSTODYNATIVE1 readback unknown after native rm reports removal-unverified, not a retained checkout", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-unverified", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin, gitEnv: { ...ovnfsEnv(setup), OVNFS_LS_FAIL_AFTER_RM: "1" } });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { checkoutsRemoved: string[]; checkoutsKept: unknown[]; checkoutsUnverified: { name: string; unappliedPaths: string[] }[]; checkout_text: string };
	expectLandSchema(run.body.data);
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept).toEqual([]);
	expect(data.checkoutsUnverified).toEqual([{ name: "co-unverified", unappliedPaths: ["<removal-unverified>"] }]);
	expect(data.checkout_text).not.toContain("Kept co-unverified");
	expect(data.checkout_text).toContain("readback is unverified");
	expect(rmLogNames(setup.rmLog)).toEqual(["co-unverified"]);
});

test("LANDREAPDEFAULT1 planted: the report-only default is gone from the reaper", () => {
	const source = readFileSync(join(repoRoot, "src", "ovnfs-checkouts.ts"), "utf8");
	expect(source).not.toContain("not removed without --checkout");
	expect(source).toContain("judgeAndRemoveRow");
});

test("CHECKOUTRETAIN1 named --checkout removes the matching checkout", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-match", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-match"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; ovnfs: string; checkoutScan: string; checkoutsRemoved: string[]; checkoutsKept: unknown[]; checkoutsMatching: string[]; checkout_text: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.ovnfs).toBe("present");
	expect(data.checkoutScan).toBe("OK");
	expect(data.checkoutsRemoved).toEqual(["co-match"]);
	expect(data.checkoutsMatching).toEqual(["co-match"]);
	expect(data.checkout_text).toContain("co-match");
	expect(rmLogNames(setup.rmLog)).toEqual(["co-match"]);
});

test("CHECKOUTRETAIN1 named checkout with an extra unapplied change is kept and named", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-extra", files: { "owned.txt": "base owned\nowner change\n", "extra.txt": "extra\n" }, diff: [{ path: "owned.txt", status: "M" }, { path: "extra.txt", status: "A" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-extra"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.name).toBe("co-extra");
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["extra.txt"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 named checkout whose bytes differ is kept", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-bytes", files: { "owned.txt": "different bytes\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-bytes"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["owned.txt"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 named checkout whose mode differs is kept", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-mode", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "M" }] },
	]);
	const coDir = firstCheckoutPath(setup.lsJson);
	chmodSync(join(coDir, "owned.txt"), 0o755);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-mode"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["owned.txt"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});

test("CHECKOUTRETAIN1 deleted file (D) removes the named checkout when both sides deleted", () => {
	const { work, fakeBin } = fixture();
	rmSync(join(work, "owned.txt"));
	const setup = checkoutSetup(work, [
		{ name: "co-del", files: {}, diff: [{ path: "owned.txt", status: "D" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-del"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual(["co-del"]);
	expect(rmLogNames(setup.rmLog)).toEqual(["co-del"]);
});

test("CHECKOUTRETAIN1 rename shape (R) is kept as unhandled", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const setup = checkoutSetup(work, [
		{ name: "co-rename", files: { "owned.txt": "base owned\nowner change\n" }, diff: [{ path: "owned.txt", status: "R" }] },
	]);
	writeFakeOvnfs(fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, [...landArgs("owned.txt"), "--checkout", "co-rename"], hold, { amDir: fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; checkoutsRemoved: string[]; checkoutsKept: { name: string; unappliedPaths: string[] }[] };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.checkoutsRemoved).toEqual([]);
	expect(data.checkoutsKept.length).toBe(1);
	expect(data.checkoutsKept[0]!.unappliedPaths).toEqual(["<unhandled-diff-shape>"]);
	expect(rmLogNames(setup.rmLog)).toEqual([]);
});
