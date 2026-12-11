/**
 * PIPEIDENTFILL1: the driver owns a role result's identity (bead, agent, model, attempt, parentSha) and the role owns its
 * judgment. A result that omits an identity field gets the driver's value with one ledger event per field; a field that is
 * present and wrong still refuses; a field only the role can supply (verdict, diffSha256, candidateSha) is never invented.
 * The fake omp (tests/pipeline/harness.ts) drops or overrides result keys through OMP_RESULT_OMIT / OMP_RESULT_SET.
 * The module under test is loaded through PIPELINE_MODULE by the harness, so a planted run can use the parent commit's copy.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { observeNativeLandPublication } from "../../src/pipeline-land-observation.ts";
import { makeHarness, type Harness } from "./harness.ts";

const flags = (h: Harness, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

const ledgerOf = (h: Harness, bead: string): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
const landCalls = (h: Harness): number => h.calls("kit").filter((line) => /(^| )land /.test(line)).length;

test("a reviewer APPROVE without the agent key proceeds to land and CLOSE, with an event naming the filled field", async () => {
	const h = await makeHarness();
	h.mkBead("kit-idf1");
	const out = await h.run("run", flags(h, "kit-idf1"), { OMP_RESULT_OMIT: "reviewer:agent" });
	expect(out.data["state"]).toBe("CLOSED");
	expect(landCalls(h)).toBe(1);
	const ledger = ledgerOf(h, "kit-idf1");
	const filled = ledger.events.filter((line) => line.includes("result omitted"));
	expect(filled).toEqual([`reviewer result omitted agent; the driver filled ${JSON.stringify(ledger.labels.reviewer)}`]);
	expect(ledger.roles.reviewer.outcome).toBe("APPROVE");
}, fixtureDeadlineS(120) * 1000);

test("every identity field the driver controls is filled for builder, reviewer and verifier, one event each", async () => {
	const h = await makeHarness();
	h.mkBead("kit-idf2");
	const identity = ["bead", "agent", "model", "attempt", "parentSha"];
	const omit = ["builder", "reviewer", "verifier"].flatMap((role) => identity.map((field) => `${role}:${field}`)).join(",");
	const out = await h.run("run", flags(h, "kit-idf2"), { OMP_RESULT_OMIT: omit });
	expect(out.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, "kit-idf2");
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		for (const field of identity) {
			expect(ledger.events.filter((line) => line.startsWith(`${role} result omitted ${field}; the driver filled `)).length).toBe(1);
		}
	}
	expect(ledger.events.some((line) => line === `builder result omitted parentSha; the driver filled ${JSON.stringify(ledger.parent)}`)).toBe(true);
	expect(ledger.events.some((line) => line === `verifier result omitted attempt; the driver filled ${String(ledger.attempt)}`)).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("a present agent that differs from the driver's label is still refused, for every role, with nothing landed", async () => {
	const cases: [string, string, string][] = [
		["builder", "BUILDER_LABEL_MISMATCH", "kit-idf3b"],
		["reviewer", "REVIEWER_LABEL_MISMATCH", "kit-idf3r"],
		["verifier", "VERIFIER_LABEL_MISMATCH", "kit-idf3v"],
	];
	for (const [role, code, bead] of cases) {
		const h = await makeHarness();
		h.mkBead(bead);
		const out = await h.run("run", flags(h, bead), { OMP_RESULT_SET: `${role}:agent=SomeoneElse` });
		expect(out.data["state"]).toBe(`BLOCKED:${code}`);
		expect(String(out.data["detail"])).toContain("SomeoneElse");
		expect(ledgerOf(h, bead).events.some((line) => line.includes(`${role} result omitted agent`))).toBe(false);
		if (role !== "verifier") expect(landCalls(h)).toBe(0);
	}
}, fixtureDeadlineS(240) * 1000);

test("a reviewer APPROVE without diffSha256 or candidateSha is refused, never filled", async () => {
	for (const [field, bead] of [["diffSha256", "kit-idf4d"], ["candidateSha", "kit-idf4c"]] as const) {
		const h = await makeHarness();
		h.mkBead(bead);
		const out = await h.run("run", flags(h, bead), { OMP_RESULT_OMIT: `reviewer:${field}` });
		expect(out.data["state"]).toBe("BLOCKED:REVIEWER_RESULT_INCOMPLETE");
		expect(String(out.data["detail"])).toContain(field);
		expect(landCalls(h)).toBe(0);
		expect(ledgerOf(h, bead).events.some((line) => line.includes(`omitted ${field}`))).toBe(false);
	}
}, fixtureDeadlineS(240) * 1000);

test("a reviewer APPROVE whose diffSha256 is for other bytes is still refused", async () => {
	const h = await makeHarness();
	h.mkBead("kit-idf5");
	const out = await h.run("run", flags(h, "kit-idf5"), { OMP_RESULT_SET: `reviewer:diffSha256=${"0".repeat(64)}` });
	expect(out.data["state"]).toBe("BLOCKED:REVIEW_DIFF_MISMATCH");
	expect(landCalls(h)).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("a result with no verdict is refused for every role, never filled", async () => {
	const cases: [string, string, string][] = [
		["builder", "ROLE_NO_RESULT", "kit-idf6b"],
		["reviewer", "ROLE_NO_RESULT", "kit-idf6r"],
		["verifier", "ROLE_NO_RESULT", "kit-idf6v"],
	];
	for (const [role, code, bead] of cases) {
		const h = await makeHarness();
		h.mkBead(bead);
		const out = await h.run("run", flags(h, bead), { OMP_RESULT_OMIT: `${role}:verdict` });
		expect(out.data["state"]).toBe(`BLOCKED:${code}`);
		expect(ledgerOf(h, bead).events.some((line) => line.includes("omitted verdict"))).toBe(false);
	}
	// A present but role-incompatible string verdict still reaches the role-specific refusal.
	const h = await makeHarness();
	h.mkBead("kit-idf6b-present");
	const out = await h.run("run", flags(h, "kit-idf6b-present"), { OMP_RESULT_SET: "builder:verdict=APPROVE" });
	expect(out.data["state"]).toBe("BLOCKED:BUILDER_NOT_DONE");
	expect(ledgerOf(h, "kit-idf6b-present").events.some((line) => line.includes("omitted verdict"))).toBe(false);
	expect(landCalls(h)).toBe(0);
}, fixtureDeadlineS(240) * 1000);

const approvedLand = {
	at: "2026-12-11T10:39:00.000Z", attempt: 1, candidate: "a".repeat(40),
	base: "b".repeat(40), diffSha256: "c".repeat(64),
};
const publishContext = {
	...approvedLand, observedAt: "2026-12-11T10:39:25.316Z", rc: 0, highRisk: false, priorRefusal: false,
};
const nativeLand = {
	ok: true, tool_version: "0.2.177", meta: { verification: "PERFORMED" },
	data: { overall: "PUSHED", candidate_sha: approvedLand.candidate, pushed_sha: approvedLand.candidate, base: approvedLand.base },
};

test("exact-review-hosted: verified native readback joins only the approved bytes", () => {
	expect(observeNativeLandPublication(nativeLand, approvedLand, publishContext)).toEqual({
		v: 1, class: "ordinary-exact", candidate: approvedLand.candidate, base: approvedLand.base,
		client: "0.2.177", observedAt: publishContext.observedAt, reviewedAt: approvedLand.at,
		diffSha256: approvedLand.diffSha256, reviewToHostedMs: 25_316,
	});
});

test("exact-review-hosted: legacy successes and ambiguous pushed identities are not native host evidence", () => {
	for (const native of [
		{ data: { candidate_sha: approvedLand.candidate } },
		{ ...nativeLand, meta: { verification: "UNVERIFIED" } },
		{ ...nativeLand, data: { ...nativeLand.data, pushed_sha: "a".repeat(12) } },
		{ ...nativeLand, data: { ...nativeLand.data, candidate_sha: "d".repeat(40) } },
	]) expect(observeNativeLandPublication(native, approvedLand, publishContext)).toBeNull();
	expect(observeNativeLandPublication(nativeLand, approvedLand, { ...publishContext, rc: 77 })).toBeNull();
});

test("exact-review-hosted: a real host update with a different base cannot shorten the queue benchmark", () => {
	const moved = { ...nativeLand, data: { ...nativeLand.data, base: "e".repeat(40) } };
	expect(observeNativeLandPublication(moved, approvedLand, publishContext)).toMatchObject({
		class: "different-tip", base: moved.data.base, reviewToHostedMs: null,
	});
	expect(observeNativeLandPublication(nativeLand, { ...approvedLand, diffSha256: "f".repeat(64) }, publishContext))
		.toMatchObject({ class: "unmatched-review", reviewToHostedMs: null });
});

test("exact-review-hosted: repair, extra approval and clock skew never enter the ordinary cohort", () => {
	expect(observeNativeLandPublication(nativeLand, approvedLand, { ...publishContext, priorRefusal: true }))
		.toMatchObject({ class: "repaired-exact", reviewToHostedMs: 25_316 });
	expect(observeNativeLandPublication(nativeLand, approvedLand, { ...publishContext, highRisk: true }))
		.toMatchObject({ class: "high-risk-exact", reviewToHostedMs: 25_316 });
	expect(observeNativeLandPublication(nativeLand, approvedLand, { ...publishContext, observedAt: "2026-12-11T10:38:59.000Z" }))
		.toMatchObject({ class: "clock-unverified", reviewToHostedMs: null });
});
