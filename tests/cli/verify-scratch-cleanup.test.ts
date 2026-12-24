import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Exception to ts-no-dynamic-import: plant-parent.sh points this at the parent commit's
// src/verify.ts, which has no stale scratch sweep, while the control loads the working tree.
const modPath = process.env.VERIFY_SCRATCH_MODULE ?? "../../src/verify.ts";

const scratch = ownedTmp("verify-scratch-cleanup-test", process.env.GRADE_WAVE_SCRATCH === undefined
	? {} : { root: process.env.GRADE_WAVE_SCRATCH });
let root = "";
beforeAll(() => {
	root = join(scratch.path, "agent-tmp");
	mkdirSync(root, { recursive: true });
});
afterAll(() => {
	scratch.cleanup();
});

function ownerDir(name: string, pid: number, created: string, withOwner = true, base = root): string {
	const dir = join(base, name);
	mkdirSync(dir, { recursive: true });
	if (withOwner) {
		writeFileSync(join(dir, ".owner"), `pid=${pid}\nlabel=verify\nrepo=${scratch.path}\ncreated=${created}\n`);
	}
	return dir;
}

async function loadSweep(): Promise<(dir: string, opts: { now?: number; minAgeMs?: number; pidAlive?: (pid: number, processStart: string | null) => boolean }) => { swept: string[]; kept: Array<{ name: string; reason: string }> }> {
	const mod = await import(modPath) as { sweepStaleVerifyScratch: (dir: string, opts: { now?: number; minAgeMs?: number; pidAlive?: (pid: number, processStart: string | null) => boolean }) => { swept: string[]; kept: Array<{ name: string; reason: string }> } };
	return mod.sweepStaleVerifyScratch;
}

test("verify-scratch control", async () => {
	const sweep = await loadSweep();
	const deadOld = ownerDir("verify.424242.abcd12", 424242, "2020-01-01T00:00:00.000Z");
	const liveOwner = ownerDir("verify.515151.efgh34", 515151, "2020-01-01T00:00:00.000Z");
	const self = ownerDir(`verify.${process.pid}.self01`, process.pid, "2020-01-01T00:00:00.000Z");
	const unowned = ownerDir("verify.626262.ijk567", 626262, "2020-01-01T00:00:00.000Z", false);
	const foreign = ownerDir("other.424242.abcd12", 424242, "2020-01-01T00:00:00.000Z");
	const result = sweep(root, { pidAlive: (pid) => pid === 515151 || pid === process.pid });
	expect(result.swept).toEqual(["verify.424242.abcd12"]);
	expect(existsSync(deadOld)).toBe(false);
	expect(existsSync(liveOwner)).toBe(true);
	expect(existsSync(self)).toBe(true);
	expect(existsSync(unowned)).toBe(true);
	expect(existsSync(foreign)).toBe(true);
	expect(result.kept.map((entry) => entry.name).sort()).toEqual([`verify.${process.pid}.self01`, "verify.515151.efgh34", "verify.626262.ijk567"].sort());
}, fixtureDeadlineS(30) * 1_000);

test("verify-scratch plants", async () => {
	const sweep = await loadSweep();
	// Plant 1: a live PID's export is never swept.
	const p1 = join(scratch.path, "p1");
	const live = ownerDir("verify.737373.live01", 737373, "2020-01-01T00:00:00.000Z", true, p1);
	const keptLive = sweep(p1, { pidAlive: (pid) => pid === 737373 });
	expect(keptLive.swept).toEqual([]);
	expect(keptLive.kept.find((entry) => entry.name === "verify.737373.live01")?.reason).toBe("live-owner");
	expect(existsSync(live)).toBe(true);

	// Plant 2: a fresh export is too young to sweep even when its PID is dead (default age bar).
	const p2 = join(scratch.path, "p2");
	const young = ownerDir("verify.848484.young1", 848484, new Date().toISOString(), true, p2);
	const keptYoung = sweep(p2, { now: Date.parse("2026-12-23T04:00:00Z"), pidAlive: () => false });
	expect(keptYoung.swept).toEqual([]);
	expect(keptYoung.kept.find((entry) => entry.name === "verify.848484.young1")?.reason).toBe("too-young");
	expect(existsSync(young)).toBe(true);

	// Plant 3: an unowned directory is never swept.
	const p3 = join(scratch.path, "p3");
	const noOwner = ownerDir("verify.959595.owner0", 959595, "2020-01-01T00:00:00.000Z", false, p3);
	const keptUnowned = sweep(p3, { pidAlive: () => false });
	expect(keptUnowned.kept.find((entry) => entry.name === "verify.959595.owner0")?.reason).toBe("unowned");
	expect(existsSync(noOwner)).toBe(true);

	// Plant 4: a dead old SIGKILL export IS swept (the sweep actually fires) and is named exactly.
	const p4 = join(scratch.path, "p4");
	const dead = ownerDir("verify.161616.sigk1l", 161616, "2020-01-01T00:00:00.000Z", true, p4);
	const swept = sweep(p4, { pidAlive: () => false });
	expect(swept.swept).toContain("verify.161616.sigk1l");
	expect(existsSync(dead)).toBe(false);
}, fixtureDeadlineS(30) * 1_000);
