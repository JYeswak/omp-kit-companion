// Coverage: src/launch-record.ts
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
ownedTmp("launch-record-test", { root: scratchRoot });

// Runtime-selected on purpose: the planted-parent box points LAUNCH_REC at the parent commit's copy.
async function launchRecord(): Promise<typeof LaunchRecordModule> {
	if (process.env.LAUNCH_REC !== undefined) return await import(process.env.LAUNCH_REC);
	return await import("../../src/launch-record.ts");
}

const deadline = (): number => Math.round(fixtureDeadlineS(120) * 1000);

test("RECORD joins the matching launch with model, task class and verifier family", async () => {
	const { joinLaunchRecord } = await launchRecord();
	const result = joinLaunchRecord(
		{ launchId: "launch-1", model: "model-a", taskClass: "repair", verifierFamily: "cli" },
		{ launchId: "launch-1", model: "model-a" },
	);
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error("join refused a complete matching launch");
	expect(result.record).toEqual({
		launchId: "launch-1",
		model: "model-a",
		taskClass: "repair",
		verifierFamily: "cli",
	});
	expect(result.refusals).toEqual([]);
}, deadline());

test("RECORD refuses missing fields with typed refusals", async () => {
	const { joinLaunchRecord } = await launchRecord();
	const result = joinLaunchRecord({ launchId: "launch-1", model: "  ", taskClass: "repair" });
	expect(result.ok).toBe(false);
	if (result.ok) throw new Error("join accepted missing fields");
	expect(result.record).toBeNull();
	expect(result.refusals.map((refusal) => [refusal.code, refusal.field])).toEqual([
		["MISSING_FIELD", "model"],
		["MISSING_FIELD", "verifierFamily"],
	]);
}, deadline());

test("RECORD refuses mismatched fields with typed refusals", async () => {
	const { joinLaunchRecord } = await launchRecord();
	const result = joinLaunchRecord(
		{ launchId: "launch-1", model: "model-a", taskClass: "repair", verifierFamily: "cli" },
		{ model: "model-b", taskClass: "repair", verifierFamily: "web" },
	);
	expect(result.ok).toBe(false);
	if (result.ok) throw new Error("join accepted mismatched fields");
	expect(result.refusals.map((refusal) => [refusal.code, refusal.field])).toEqual([
		["MISMATCHED_FIELD", "model"],
		["MISMATCHED_FIELD", "verifierFamily"],
	]);
}, deadline());

test("RECORD credits eligible items only to their own matching launch", async () => {
	const { joinLaunchRecord, creditLaunchItem } = await launchRecord();
	const joined = joinLaunchRecord({
		launchId: "launch-1",
		model: "model-a",
		taskClass: "repair",
		verifierFamily: "cli",
	});
	if (!joined.ok) throw new Error("fixture launch record was refused");
	const credited = creditLaunchItem(joined.record, {
		itemId: "item-1",
		launchId: "launch-1",
		status: "eligible",
		model: "model-a",
		taskClass: "repair",
		verifierFamily: "cli",
	});
	expect(credited.credited).toBe(true);
	if (!credited.credited) throw new Error("matching eligible item was not credited");
	expect(credited.itemId).toBe("item-1");
	expect(credited.launchId).toBe("launch-1");
	expect(credited.record).toEqual(joined.record);
	expect(credited.refusals).toEqual([]);
	const unrelated = creditLaunchItem(joined.record, {
		itemId: "item-2",
		launchId: "launch-2",
		status: "eligible",
		model: "model-a",
		taskClass: "repair",
		verifierFamily: "cli",
	});
	expect(unrelated.credited).toBe(false);
	expect(unrelated.refusals.map((refusal) => [refusal.code, refusal.field])).toEqual([
		["UNRELATED_LAUNCH", "launchId"],
	]);
}, deadline());

test("RECORD does not credit eligible or blocked items for unrelated activity", async () => {
	const { joinLaunchRecord, creditLaunchItem } = await launchRecord();
	const joined = joinLaunchRecord({
		launchId: "launch-1",
		model: "model-a",
		taskClass: "repair",
		verifierFamily: "cli",
	});
	if (!joined.ok) throw new Error("fixture launch record was refused");
	for (const status of ["eligible", "blocked"] as const) {
		const unrelated = creditLaunchItem(joined.record, {
			itemId: `unrelated-${status}`,
			launchId: "launch-other",
			status,
		});
		expect(unrelated.credited).toBe(false);
		expect(unrelated.refusals.some((refusal) => refusal.code === "UNRELATED_LAUNCH")).toBe(true);
	}
	const mismatched = creditLaunchItem(joined.record, {
		itemId: "wrong-model",
		launchId: "launch-1",
		status: "eligible",
		model: "model-b",
	});
	expect(mismatched.credited).toBe(false);
	expect(mismatched.refusals.map((refusal) => [refusal.code, refusal.field])).toEqual([
		["MISMATCHED_FIELD", "model"],
	]);
	const missing = creditLaunchItem(joined.record, {
		itemId: "no-launch",
		status: "eligible",
	});
	expect(missing.credited).toBe(false);
	expect(missing.refusals.some((refusal) => refusal.code === "MISSING_FIELD" && refusal.field === "launchId")).toBe(
		true,
	);
}, deadline());

test("RECORD distinguishes eligible from blocked items on the matching launch", async () => {
	const { joinLaunchRecord, creditLaunchItem, creditLaunchItems } = await launchRecord();
	const joined = joinLaunchRecord({
		launchId: "launch-1",
		model: "model-a",
		taskClass: "repair",
		verifierFamily: "cli",
	});
	if (!joined.ok) throw new Error("fixture launch record was refused");
	const eligible = creditLaunchItem(joined.record, {
		itemId: "eligible-item",
		launchId: "launch-1",
		status: "eligible",
	});
	const blocked = creditLaunchItem(joined.record, {
		itemId: "blocked-item",
		launchId: "launch-1",
		status: "blocked",
	});
	expect(eligible.credited).toBe(true);
	expect(blocked.credited).toBe(false);
	expect(blocked.refusals.map((refusal) => [refusal.code, refusal.field])).toEqual([["BLOCKED_ITEM", "status"]]);
	const batch = creditLaunchItems(
		[joined.record],
		[
			{ itemId: "batch-eligible", launchId: "launch-1", status: "eligible" },
			{ itemId: "batch-blocked", launchId: "launch-1", status: "blocked" },
			{ itemId: "batch-unrelated", launchId: "launch-2", status: "eligible" },
			{ itemId: "batch-unknown", launchId: "launch-3", status: "blocked" },
		],
	);
	expect(batch.map((result) => result.credited)).toEqual([true, false, false, false]);
	expect(batch[1].refusals[0]?.code).toBe("BLOCKED_ITEM");
	expect(batch[2].refusals[0]?.code).toBe("UNRELATED_LAUNCH");
	expect(batch[3].refusals[0]?.code).toBe("UNRELATED_LAUNCH");
}, deadline());

test("COST joins cost_usd and wall_ms from a present cc-events row", async () => {
	const { joinLaunchCost } = await launchRecord();
	const result = joinLaunchCost("launch-1", [
		{ launchId: "launch-1", cost_usd: 1.25, started_ms: 1000, finished_ms: 2500 },
		{ launchId: "launch-2", cost_usd: 9, started_ms: 0, finished_ms: 1 },
	]);
	expect(result.ok).toBe(true);
	expect(result.known).toBe(true);
	expect(result.launchId).toBe("launch-1");
	expect(result.cost_usd).toBe(1.25);
	expect(result.wall_ms).toBe(1500);
	expect(result.refusals).toEqual([]);
}, deadline());

test("COST missing cc-events row is unknown, not zero", async () => {
	const { joinLaunchCost } = await launchRecord();
	const result = joinLaunchCost("launch-missing", [
		{ launchId: "launch-other", cost_usd: 0, started_ms: 0, finished_ms: 10 },
	]);
	expect(result.ok).toBe(true);
	expect(result.known).toBe(false);
	expect(result.cost_usd).toBeNull();
	expect(result.wall_ms).toBeNull();
	expect(result.cost_usd).not.toBe(0);
	expect(result.wall_ms).not.toBe(0);
}, deadline());

test("COST refuses malformed and duplicate cc-events rows", async () => {
	const { joinLaunchCost } = await launchRecord();
	const malformed = joinLaunchCost("launch-1", [
		{ launchId: "launch-1", cost_usd: Number.NaN, started_ms: 0, finished_ms: 10 },
	]);
	expect(malformed.ok).toBe(false);
	if (malformed.ok) throw new Error("malformed cost row was accepted");
	expect(malformed.cost_usd).toBeNull();
	expect(malformed.wall_ms).toBeNull();
	expect(malformed.refusals.map((refusal) => refusal.code)).toEqual(["MALFORMED_ROW"]);
	const badTime = joinLaunchCost("launch-1", [
		{ launchId: "launch-1", cost_usd: 1, started_ms: 20, finished_ms: 10 },
	]);
	expect(badTime.ok).toBe(false);
	expect(badTime.refusals.map((refusal) => refusal.code)).toEqual(["MALFORMED_ROW"]);
	const duplicate = joinLaunchCost("launch-1", [
		{ launchId: "launch-1", cost_usd: 1, started_ms: 0, finished_ms: 10 },
		{ launchId: "launch-1", cost_usd: 2, started_ms: 0, finished_ms: 20 },
	]);
	expect(duplicate.ok).toBe(false);
	if (duplicate.ok) throw new Error("duplicate cost rows were accepted");
	expect(duplicate.cost_usd).toBeNull();
	expect(duplicate.wall_ms).toBeNull();
	expect(duplicate.refusals.map((refusal) => refusal.code)).toEqual(["DUPLICATE_ROW"]);
}, deadline());
