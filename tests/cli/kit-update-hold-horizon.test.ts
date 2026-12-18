import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertKitUpdateTarget, kitRollbackHolds } from "../../src/kit-update.ts";
import { kitUpdateStatus } from "../../src/kit-update-job.ts";
import { createJobFixture, installSymlink } from "./kit-update-job-fixture.ts";

const fixture = createJobFixture();
afterEach(() => fixture.cleanup());

/** An installed release with bytes on disk, so the hold scan can read its version. */
function writeInstalled(prefix: string, version: string): void {
	installSymlink(prefix, version);
	writeFileSync(join(prefix, "releases", version, "bin", "omp-kit"), `installed ${version} bytes`, { mode: 0o755 });
}

function writeRestoredReceipt(stateRoot: string, prefix: string, id: string,
	beforeVersion: string, afterVersion: string, beforeSha: string, afterSha: string, afterBinaryPrefix?: string): void {
	const image = (version: string, sha256: string, binaryPrefix?: string) => ({
		version, sha256,
		target: `../releases/${version}/bin/omp-kit`,
		binary: join(binaryPrefix ?? prefix, "releases", version, "bin", "omp-kit"),
	});
	const path = join(stateRoot, `kit-activation-${id}.json`);
	writeFileSync(path, JSON.stringify({
		schema_version: 1, id,
		before: image(beforeVersion, beforeSha), after: image(afterVersion, afterSha, afterBinaryPrefix), state: "RESTORED",
	}), { mode: 0o600 });
	chmodSync(path, 0o600);
}

test("HOLDDEGEN1: a RESTORED degenerate receipt older than the installed release no longer holds or refuses", () => {
	const value = fixture.config();
	writeInstalled(value.prefix, "1.2.5");
	mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
	// The 2026-10-15 shape: 0.2.38 -> 0.2.39 with identical before/after bytes, predating distinct-digest evidence.
	writeRestoredReceipt(value.stateRoot, value.prefix, "2e28fb95-3ddf-4dc3-b156-ffea9b4fed3f",
		"0.2.38", "0.2.39", "c4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313a",
		"c4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313ac4313a");
	expect([...kitRollbackHolds(value.prefix, value.stateRoot)]).toEqual([]);
	expect(kitUpdateStatus(value.prefix, value.stateRoot)).toMatchObject({
		status: "READY", active_version: "1.2.5", held: [], current_holds: [],
	});
	expect(() => assertKitUpdateTarget(value.prefix, value.stateRoot, "1.2.6")).not.toThrow();
});

test("HOLDDEGEN1: a degenerate or mixed-prefix receipt at or above the installed version still fails closed", () => {
	const shaA = "a".repeat(64), shaB = "b".repeat(64);
	// Degenerate at the installed version.
	{
		const value = fixture.config();
		writeInstalled(value.prefix, "1.2.3");
		mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
		writeRestoredReceipt(value.stateRoot, value.prefix, "aaaaaaaa-1111-4111-8111-111111111111",
			"1.2.2", "1.2.3", shaA, shaA);
		expect(() => kitUpdateStatus(value.prefix, value.stateRoot)).toThrow("KIT_UPDATE_HOLD_INVALID");
		expect(() => assertKitUpdateTarget(value.prefix, value.stateRoot, "1.2.4")).toThrow("KIT_UPDATE_HOLD_INVALID");
	}
	// Degenerate above the installed version.
	{
		const value = fixture.config();
		writeInstalled(value.prefix, "1.2.3");
		mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
		writeRestoredReceipt(value.stateRoot, value.prefix, "bbbbbbbb-2222-4222-8222-222222222222",
			"1.2.3", "1.2.4", shaA, shaA);
		expect(() => kitUpdateStatus(value.prefix, value.stateRoot)).toThrow("KIT_UPDATE_HOLD_INVALID");
		expect(() => assertKitUpdateTarget(value.prefix, value.stateRoot, "1.2.4")).toThrow("KIT_UPDATE_HOLD_INVALID");
	}
	// Mixed-prefix evidence for a newer target.
	{
		const value = fixture.config();
		writeInstalled(value.prefix, "1.2.3");
		mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
		writeRestoredReceipt(value.stateRoot, value.prefix, "cccccccc-3333-4333-8333-333333333333",
			"1.2.3", "1.2.4", shaA, shaB, join(value.prefix, "foreign"));
		expect(() => kitUpdateStatus(value.prefix, value.stateRoot)).toThrow("KIT_UPDATE_HOLD_INVALID");
		expect(() => assertKitUpdateTarget(value.prefix, value.stateRoot, "1.2.4")).toThrow("KIT_UPDATE_HOLD_INVALID");
	}
});

test("HOLDDEGEN1: a valid RESTORED hold newer than the installed release still holds", () => {
	const value = fixture.config();
	writeInstalled(value.prefix, "1.2.3");
	mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
	writeRestoredReceipt(value.stateRoot, value.prefix, "dddddddd-4444-4444-8444-444444444444",
		"1.2.3", "1.2.4", "a".repeat(64), "b".repeat(64));
	expect([...kitRollbackHolds(value.prefix, value.stateRoot)]).toEqual([
		{ receiptId: "dddddddd-4444-4444-8444-444444444444", version: "1.2.4" },
	]);
	expect(kitUpdateStatus(value.prefix, value.stateRoot)).toMatchObject({
		status: "HELD",
		held: [{ version: "1.2.4", receipt_id: "dddddddd-4444-4444-8444-444444444444" }],
	});
	expect(() => assertKitUpdateTarget(value.prefix, value.stateRoot, "1.2.4")).toThrow("KIT_UPDATE_ROLLBACK_HELD");
	expect(() => assertKitUpdateTarget(value.prefix, value.stateRoot, "1.2.5")).not.toThrow();
});
