import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readReaperOwnerStamps, reaperOwnerStampDir, validateReaperOwnerStamp } from "../../src/checkout-reap-service.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { ownerStamp, reapFixture, runReap } from "./checkout-reap-service.helpers.ts";

afterEach(cleanupAllOwnedTmp);

test("reaper owner stamp reads seat and own-work list names last_author_seat", () => {
	const fx = reapFixture(["dirty-own"]);
	const stamp = ownerStamp(fx, "dirty-own", 1, { seat: "TealPuma" });
	const dir = reaperOwnerStampDir(fx.home, fx.xdg);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "stamp.json"), JSON.stringify(stamp));
	const read = readReaperOwnerStamps(fx.home, fx.xdg);
	expect(read.invalid).toBe(0);
	expect(read.stamps).toHaveLength(1);
	expect(read.stamps[0]?.seat).toBe("TealPuma");
	expect(validateReaperOwnerStamp(read.stamps[0])).toEqual([]);
	expect(validateReaperOwnerStamp({ ...stamp, seat: "" }).length).toBeGreaterThan(0);

	const row = fx.rows[0]!;
	row.dirty = true;
	row.touched = new Date(Date.parse(row.touched ?? "")).toISOString();
	const run = runReap(fx, fx.names, {
		stamps: read.stamps,
		diff: () => ({ available: true, empty: false, paths: ["README.md"] }),
		lastWriteMs: () => Date.parse(row.touched ?? "") - 8 * 86_400_000,
	});
	expect(run.result.ok).toBe(true);
	const receipt = run.result.receipt;
	expect(receipt).not.toBeNull();
	expect(receipt?.own_work_list[0]).toMatchObject({ name: "dirty-own", last_author_seat: "TealPuma", owner_instance: stamp.instance });
});
