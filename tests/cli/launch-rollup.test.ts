// Coverage: src/launch-record.ts verified-outcome join and weekly rollup
import { afterAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as LaunchRecordModule from "../../src/launch-record.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
ownedTmp("launch-rollup-test", { root: scratchRoot });

// Runtime-selected on purpose: the planted-parent box points LAUNCH_REC at the parent commit's copy.
async function launchRecord(): Promise<typeof LaunchRecordModule> {
	if (process.env.LAUNCH_REC !== undefined) return await import(process.env.LAUNCH_REC);
	return await import("../../src/launch-record.ts");
}

const deadline = (): number => Math.round(fixtureDeadlineS(120) * 1000);

const MONDAY_W1 = Date.UTC(2026, 0, 5); // 2026-01-05, Monday
const WEDNESDAY_W1 = MONDAY_W1 + 2 * 86_400_000;
const MONDAY_W2 = MONDAY_W1 + 7 * 86_400_000;
const WEDNESDAY_W2 = MONDAY_W2 + 2 * 86_400_000;

test("OUTCOME counts a close verified by a distinct non-author verifier", async () => {
	const { joinVerifiedOutcome } = await launchRecord();
	const result = joinVerifiedOutcome({
		itemId: "item-1",
		launchId: "launch-1",
		author: "builder-a",
		verifier: "reviewer-b",
		verified: true,
		closedAtMs: WEDNESDAY_W1,
		costUsd: 1.25,
		wallMs: 500,
	});
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error("non-author verified outcome was refused");
	expect(result.refusals).toEqual([]);
	expect(result.outcome).toEqual({
		itemId: "item-1",
		launchId: "launch-1",
		author: "builder-a",
		verifier: "reviewer-b",
		closedAtMs: WEDNESDAY_W1,
		costUsd: 1.25,
		wallMs: 500,
	});
}, deadline());

test("OUTCOME refuses author self-verification and missing verifier evidence", async () => {
	const { joinVerifiedOutcome } = await launchRecord();
	const selfVerified = joinVerifiedOutcome({
		itemId: "item-self",
		launchId: "launch-1",
		author: "builder-a",
		verifier: " Builder-A ",
		verified: true,
		closedAtMs: WEDNESDAY_W1,
	});
	expect(selfVerified.ok).toBe(false);
	expect(selfVerified.outcome).toBeNull();
	expect(selfVerified.refusals.map((refusal) => refusal.code)).toEqual(["AUTHOR_SELF_VERIFIED"]);

	const missingVerifier = joinVerifiedOutcome({
		itemId: "item-missing",
		launchId: "launch-1",
		author: "builder-a",
		verified: true,
		closedAtMs: WEDNESDAY_W1,
	});
	expect(missingVerifier.ok).toBe(false);
	expect(missingVerifier.outcome).toBeNull();
	expect(missingVerifier.refusals.map((refusal) => refusal.code)).toEqual(["MISSING_FIELD"]);

	const unverified = joinVerifiedOutcome({
		itemId: "item-unverified",
		launchId: "launch-1",
		author: "builder-a",
		verifier: "reviewer-b",
		verified: false,
		closedAtMs: WEDNESDAY_W1,
	});
	expect(unverified.ok).toBe(false);
	expect(unverified.refusals.map((refusal) => refusal.code)).toEqual(["UNVERIFIED"]);
}, deadline());

test("ROLLUP buckets only verified non-author closes by UTC week", async () => {
	const { rollupVerifiedClosesByWeek } = await launchRecord();
	const rollup = rollupVerifiedClosesByWeek([
		{
			itemId: "verified-w1-a",
			launchId: "launch-1",
			author: "builder-a",
			verifier: "reviewer-b",
			verified: true,
			closedAtMs: MONDAY_W1,
		},
		{
			itemId: "verified-w1-b",
			launchId: "launch-1",
			author: "builder-a",
			verifier: "reviewer-b",
			verified: true,
			closedAtMs: WEDNESDAY_W1,
		},
		{
			itemId: "verified-w2-a",
			launchId: "launch-2",
			author: "builder-c",
			verifier: "reviewer-d",
			verified: true,
			closedAtMs: WEDNESDAY_W2,
		},
		// Planted non-counting closes: self-verified, missing verifier, unverified.
		{
			itemId: "planted-self",
			launchId: "launch-1",
			author: "builder-a",
			verifier: "builder-a",
			verified: true,
			closedAtMs: WEDNESDAY_W1,
		},
		{
			itemId: "planted-missing",
			launchId: "launch-1",
			author: "builder-a",
			verified: true,
			closedAtMs: WEDNESDAY_W1,
		},
		{
			itemId: "planted-unverified",
			launchId: "launch-1",
			author: "builder-a",
			verifier: "reviewer-b",
			verified: false,
			closedAtMs: WEDNESDAY_W1,
		},
	]);

	expect(rollup.totalVerified).toBe(3);
	expect(rollup.weeks).toEqual([
		{
			weekStart: "2026-01-05",
			weekStartMs: MONDAY_W1,
			verifiedCount: 2,
			itemIds: ["verified-w1-a", "verified-w1-b"],
		},
		{
			weekStart: "2026-01-12",
			weekStartMs: MONDAY_W2,
			verifiedCount: 1,
			itemIds: ["verified-w2-a"],
		},
	]);
	expect(rollup.refused.map((entry) => entry.itemId)).toEqual([
		"planted-self",
		"planted-missing",
		"planted-unverified",
	]);
	expect(rollup.refused.map((entry) => entry.refusals.map((refusal) => refusal.code))).toEqual([
		["AUTHOR_SELF_VERIFIED"],
		["MISSING_FIELD"],
		["UNVERIFIED"],
	]);
}, deadline());
