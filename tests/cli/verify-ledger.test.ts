import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	appendVerifyCorrection, beginVerifyAttempt, finalizeVerifyAttempt, inspectVerifyLedger, rebindVerifyLedger, VERIFY_LEDGER_MAX_EVENT_BYTES,
	type OriginalClaimEvidence, type VerifyAttemptBegin, type VerifyAttemptContext, type VerifyFinalEvidence,
} from "../../src/verify-ledger.ts";
import type * as VerifyLedger from "../../src/verify-ledger.ts";

const unknownModel = { status: "UNKNOWN", reason: "NO_CAUSAL_MODEL" } as const;
const author: OriginalClaimEvidence = {
	status: "UNKNOWN", reason: "NO_CLAIM_EVIDENCE", operation_id: null, actor: null,
	incarnation: null, captured_at: null, intent_sha256: null, attribution: unknownModel,
};
function context(bead = "ompkit-test", beadCreatedAt: string | null = null, tracker = "/tracker/default.db"): VerifyAttemptContext {
	return { tracker, bead, export_requested: "abc123", export_commit: "a".repeat(40),
		bead_created_at: beadCreatedAt, author, verifier: { actor: "reviewer", attribution: unknownModel } };
}
function evidence(outcome: VerifyFinalEvidence["outcome"], result_code = "0"): VerifyFinalEvidence {
	return { result_code, outcome, reason: `result-${result_code}`, replayed: outcome === "PASS" || outcome === "FAIL", export_commit: "a".repeat(40) };
}
function state(): { root: string; cleanup(): void } {
	const owned = ownedTmp("verify-ledger-test");
	return { root: owned.path, cleanup: owned.cleanup };
}
function recorded(result: VerifyAttemptBegin) {
	expect(result.status).toBe("RECORDED");
	if (result.status !== "RECORDED") throw new Error("attempt unavailable");
	return result.attempt;
}

test("FIRSTVERIFY1 preserves first durable FAIL through later PASS and conflicting finalize", async () => {
	const fixture = state();
	try {
		writeFileSync(join(fixture.root, "control.json"), "foreign control data\n");
		const first = recorded(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_000));
		expect((await finalizeVerifyAttempt(first, evidence("FAIL", "7"), 1_800_000_000_001)).status).toBe("FINALIZED");
		const later = recorded(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_002));
		expect((await finalizeVerifyAttempt(later, evidence("PASS", "0"), 1_800_000_000_003)).status).toBe("FINALIZED");
		expect((await finalizeVerifyAttempt(first, evidence("FAIL", "7"), 1_800_000_000_004)).status).toBe("ALREADY_FINALIZED");
		expect((await finalizeVerifyAttempt(first, evidence("PASS", "0"), 1_800_000_000_005)).status).toBe("CONFLICT");
		const report = inspectVerifyLedger(fixture.root, 1_800_000_000_006);
		expect(report.first_attempts).toHaveLength(1);
		expect(report.first_attempts[0]?.outcome).toBe("FAIL");
		expect(readFileSync(join(fixture.root, "control.json"), "utf8")).toBe("foreign control data\n");
	} finally { fixture.cleanup(); }
});

test("FIRSTVERIFY1 selects an earlier incomplete begin even when a later PASS finishes first", async () => {
	const fixture = state();
	try {
		const earlier = recorded(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_000));
		const later = recorded(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_001));
		expect((await finalizeVerifyAttempt(later, evidence("PASS"), 1_800_000_000_002)).status).toBe("FINALIZED");
		const report = inspectVerifyLedger(fixture.root, 1_800_000_000_003);
		expect(report.first_attempts[0]?.id).toBe(earlier.id);
		expect(report.first_attempts[0]?.outcome).toBe("INCOMPLETE");
		await finalizeVerifyAttempt(earlier, evidence("PASS", "0"), 1_800_000_000_004);
		expect(inspectVerifyLedger(fixture.root, 1_800_000_000_005).first_attempts[0]?.id).toBe(earlier.id);
	} finally { fixture.cleanup(); }
});

test("FIRSTVERIFY1 correction appends lineage without replacing original outcome or author", async () => {
	const fixture = state();
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_000));
		await finalizeVerifyAttempt(attempt, evidence("FAIL", "9"), 1_800_000_000_001);
		const corrected = await appendVerifyCorrection(attempt, { reason: "claim attribution corrected", author: {
			...author, reason: "newer claim capture", actor: "new-author",
		} }, 1_800_000_000_002);
		expect(corrected.status).toBe("FINALIZED");
		const report = inspectVerifyLedger(fixture.root, 1_800_000_000_003);
		expect(report.first_attempts[0]?.outcome).toBe("FAIL");
		expect(report.first_attempts[0]?.context.author.actor).toBeNull();
		expect(report.attempts[0]?.context.author.actor).toBeNull();
		expect(report.attempts[0]?.corrections).toEqual([{
			at: new Date(1_800_000_000_002).toISOString(), reason: "claim attribution corrected",
			author: { ...author, reason: "newer claim capture", actor: "new-author" },
		}]);
	} finally { fixture.cleanup(); }
});

test("FIRSTVERIFY1 non-replayed PASS and FAIL both project as UNJUDGED", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const passAttempt = recorded(await beginVerifyAttempt(fixture.root, context("no-replay-pass"), now));
		expect((await finalizeVerifyAttempt(passAttempt, { ...evidence("PASS"), replayed: false }, now + 1)).status).toBe("FINALIZED");
		const failAttempt = recorded(await beginVerifyAttempt(fixture.root, context("no-replay-fail"), now + 2));
		expect((await finalizeVerifyAttempt(failAttempt, { ...evidence("FAIL"), replayed: false }, now + 3)).status).toBe("FINALIZED");
		const report = inspectVerifyLedger(fixture.root, now + 4);
		expect(report.attempts.map(attempt => attempt.outcome)).toEqual(["UNJUDGED", "UNJUDGED"]);
		expect(report.counts.pass).toBe(0);
		expect(report.counts.fail).toBe(0);
	} finally { fixture.cleanup(); }
});
test("FIRSTVERIFY1 missing retained page stays UNKNOWN and cannot admit a replacement attempt", async () => {
	const fixture = state();
	try {
		recorded(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_000));
		rmSync(join(fixture.root, "verify-evidence"), { recursive: true });
		const inspection = inspectVerifyLedger(fixture.root, 1_800_000_000_001);
		expect(inspection.status).toBe("UNKNOWN");
		expect(inspection.problems).toContain("LEDGER_MISSING_OR_UNSAFE");
		expect(await beginVerifyAttempt(fixture.root, context(), 1_800_000_000_002)).toMatchObject({ status: "UNAVAILABLE" });
		expect(inspectVerifyLedger(fixture.root, 1_800_000_000_003).status).toBe("UNKNOWN");
	} finally { fixture.cleanup(); }
});
test("FIRSTVERIFY1 never treats pre-recorder bead history as a proven first PASS", async () => {
	const old = state(), recent = state(), now = 1_800_000_000_000;
	try {
		const oldAttempt = recorded(await beginVerifyAttempt(old.root, context(), now));
		await finalizeVerifyAttempt(oldAttempt, evidence("PASS"), now + 1);
		const oldReport = inspectVerifyLedger(old.root, now + 2);
		expect(oldReport.first_attempts[0]?.outcome).toBe("PASS");
		expect(oldReport.first_attempts[0]?.coverage).toBe("UNKNOWN");
		expect(oldReport.problems).toContain("PRE_RECORDER_HISTORY_UNRESOLVED");

		const recentAttempt = recorded(await beginVerifyAttempt(recent.root,
			context("new-bead", new Date(now).toISOString()), now));
		await finalizeVerifyAttempt(recentAttempt, evidence("PASS"), now + 1);
		const recentReport = inspectVerifyLedger(recent.root, now + 2);
		expect(recentReport.first_attempts[0]?.coverage).toBe("KNOWN");
	} finally { old.cleanup(); recent.cleanup(); }
});
test("FIRSTVERIFY1 malformed and torn journal lines keep readable outcomes UNKNOWN and block begin", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context("corrupt", new Date(now).toISOString()), now));
		await finalizeVerifyAttempt(attempt, evidence("FAIL", "7"), now + 1);
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		appendFileSync(page, "{\"malformed\":\n{\"torn\":");
		const report = inspectVerifyLedger(fixture.root, now + 2);
		expect(report.status).toBe("UNKNOWN");
		expect(report.problems).toContain("PAGE_PARSE_ERROR");
		expect(report.problems).toContain("PAGE_TORN_TAIL");
		expect(report.attempts[0]?.outcome).toBe("FAIL");
		expect(await beginVerifyAttempt(fixture.root, context("retry", new Date(now + 3).toISOString()), now + 3))
			.toMatchObject({ status: "UNAVAILABLE" });
	} finally { fixture.cleanup(); }
});

test("VERIFYDEV1 reads and appends after a reboot changes only the registered device", async () => {
	const fixture = state(), now = Date.UTC(2026, 10, 18);
	try {
		const first = recorded(await beginVerifyAttempt(fixture.root, context("before-reboot", new Date(now).toISOString()), now));
		expect((await finalizeVerifyAttempt(first, evidence("FAIL", "7"), now + 1)).status).toBe("FINALIZED");
		const control = join(fixture.root, "verify-ledger-control", "control.json");
		const { integrity_sha256: _, ...payload } = JSON.parse(readFileSync(control, "utf8"));
		payload.pages[0].dev += 1;
		const integrity_sha256 = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
		writeFileSync(control, `${JSON.stringify({ ...payload, integrity_sha256 })}\n`);

		const after = now + 2;
		const reopened = inspectVerifyLedger(fixture.root, after);
		expect(reopened.problems).toEqual([]);
		expect(reopened.first_attempts[0]).toMatchObject({ id: first.id, outcome: "FAIL", coverage: "KNOWN" });
		const second = recorded(await beginVerifyAttempt(fixture.root, context("after-reboot", new Date(after).toISOString()), after));
		expect((await finalizeVerifyAttempt(second, evidence("PASS"), after + 1)).status).toBe("FINALIZED");
		expect(inspectVerifyLedger(fixture.root, after + 2).counts).toMatchObject({ fail: 1, pass: 1, unknown: 0 });
	} finally { fixture.cleanup(); }
});

test("VERIFYDEV1 refuses a different inode even when its page bytes are identical", async () => {
	const fixture = state(), now = Date.UTC(2026, 10, 18);
	try {
		const bead = context("replaced", new Date(now).toISOString());
		recorded(await beginVerifyAttempt(fixture.root, bead, now));
		const page = join(fixture.root, "verify-evidence", "2026-11-18.jsonl");
		const old = join(fixture.root, "original-page");
		renameSync(page, old);
		writeFileSync(page, readFileSync(old), { mode: 0o600 });
		expect(lstatSync(page).ino).not.toBe(lstatSync(old).ino);
		expect(inspectVerifyLedger(fixture.root, now + 1).problems).toContain("PAGE_UNREGISTERED_REPLACED_OR_TRUNCATED");
		expect(await beginVerifyAttempt(fixture.root, bead, now + 2)).toEqual({
			status: "UNAVAILABLE", reason: "HISTORY_UNAVAILABLE:PAGE_UNREGISTERED_REPLACED_OR_TRUNCATED",
		});
	} finally { fixture.cleanup(); }
});

test("FIRSTVERIFY1 same-inode truncation cannot promote a retained later PASS", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const bead = context("truncated", new Date(now).toISOString());
		const first = recorded(await beginVerifyAttempt(fixture.root, bead, now));
		await finalizeVerifyAttempt(first, evidence("FAIL", "7"), now + 1);
		const later = recorded(await beginVerifyAttempt(fixture.root, bead, now + 2));
		await finalizeVerifyAttempt(later, evidence("PASS"), now + 3);
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const lines = readFileSync(page, "utf8").split("\n");
		writeFileSync(page, lines.slice(2).join("\n"));
		const report = inspectVerifyLedger(fixture.root, now + 4);
		expect(report.status).toBe("UNKNOWN");
		expect(report.problems).toContain("PAGE_UNREGISTERED_REPLACED_OR_TRUNCATED");
		expect(report.first_attempts[0]?.outcome).toBe("PASS");
		expect(report.first_attempts[0]?.coverage).toBe("UNKNOWN");
		expect(report.counts.pass).toBe(0);
	} finally { fixture.cleanup(); }
});

test("FIRSTVERIFY1 retention advances coverage for new beads but not a retried old bead", async () => {
	const fixture = state(), start = Date.UTC(2026, 0, 1), later = start + 35 * 86_400_000;
	try {
		const oldContext = context("old-bead", new Date(start).toISOString());
		const first = recorded(await beginVerifyAttempt(fixture.root, oldContext, start));
		await finalizeVerifyAttempt(first, evidence("FAIL", "7"), start + 1);
		const retry = recorded(await beginVerifyAttempt(fixture.root, oldContext, later));
		await finalizeVerifyAttempt(retry, evidence("PASS"), later + 1);
		const newAt = later + 2, newContext = context("new-bead", new Date(newAt).toISOString());
		const fresh = recorded(await beginVerifyAttempt(fixture.root, newContext, newAt));
		await finalizeVerifyAttempt(fresh, evidence("PASS"), newAt + 1);
		const report = inspectVerifyLedger(fixture.root, newAt + 2);
		const oldFirst = report.first_attempts.find(attempt => attempt.context.bead === "old-bead");
		const newFirst = report.first_attempts.find(attempt => attempt.context.bead === "new-bead");
		expect(report.coverage_start).toBe(new Date(Date.UTC(2026, 0, 8)).toISOString());
		expect(oldFirst?.outcome).toBe("PASS");
		expect(oldFirst?.coverage).toBe("UNKNOWN");
		expect(newFirst?.coverage).toBe("KNOWN");
		expect(report.counts.pass).toBe(1);
		expect(report.counts.unknown).toBe(1);
	} finally { fixture.cleanup(); }
});

test("FIRSTVERIFY1 tracker filter scopes attempts, bead coverage, and all-attempt counts", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const created = new Date(now).toISOString();
		const a = recorded(await beginVerifyAttempt(fixture.root, context("shared-bead", created, "/tracker/a.db"), now));
		await finalizeVerifyAttempt(a, evidence("PASS"), now + 1);
		const b = recorded(await beginVerifyAttempt(fixture.root, context("shared-bead", created, "/tracker/b.db"), now + 2));
		await finalizeVerifyAttempt(b, evidence("FAIL", "7"), now + 3);
		const report = inspectVerifyLedger(fixture.root, now + 4, "/tracker/a.db");
		expect(report.attempts).toHaveLength(1);
		expect(report.first_attempts).toHaveLength(1);
		expect(report.attempts[0]?.context.tracker).toBe("/tracker/a.db");
		expect(report.counts.pass).toBe(1);
		expect(report.counts.fail).toBe(0);
		expect(report.counts_definition).toContain("all recorded attempts");
	} finally { fixture.cleanup(); }
});
test("FIRSTVERIFY1 rejects non-object-ID export commits without consuming the attempt", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root,
			context("exact-export", new Date(now).toISOString()), now));
		expect(await finalizeVerifyAttempt(attempt, { ...evidence("PASS"), export_commit: "abc123" }, now + 1))
			.toMatchObject({ status: "UNAVAILABLE" });
		expect((await finalizeVerifyAttempt(attempt, evidence("PASS"), now + 2)).status).toBe("FINALIZED");
	} finally { fixture.cleanup(); }
});

test("F04 preserves every successful and failed replay box in durable finals and projections", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	const hash = (output: string) => createHash("sha256").update(output).digest("hex");
	const passing: NonNullable<VerifyFinalEvidence["boxes"]> = [
		{ index: 0, letter: "A", rc: 0, pass: true, output_sha256: hash("ready\n") },
		{ index: 1, letter: "B", rc: 1, pass: true, output_sha256: hash("") },
		{ index: 2, letter: null, rc: 0, pass: true, output_sha256: hash("phase-only\n") },
	];
	const failing: NonNullable<VerifyFinalEvidence["boxes"]> = [
		passing[0]!,
		{ index: 1, letter: "B", rc: 7, pass: false, output_sha256: hash("failure\n") },
		{ index: 2, letter: "C", rc: null, pass: null, output_sha256: hash("partial\n") },
		{ index: 3, letter: null, rc: 7, pass: false, output_sha256: hash("phase-only failure\n") },
	];
	try {
		const passAttempt = recorded(await beginVerifyAttempt(fixture.root, context("pass", new Date(now).toISOString()), now));
		const passEvidence = { ...evidence("PASS"), boxes: passing };
		expect((await finalizeVerifyAttempt(passAttempt, passEvidence, now + 1)).status).toBe("FINALIZED");
		const failAttempt = recorded(await beginVerifyAttempt(fixture.root, context("fail", new Date(now).toISOString()), now + 2));
		expect((await finalizeVerifyAttempt(failAttempt, { ...evidence("FAIL", "7"), boxes: failing }, now + 3)).status).toBe("FINALIZED");
		expect((await finalizeVerifyAttempt(passAttempt, passEvidence, now + 4)).status).toBe("ALREADY_FINALIZED");
		expect(await finalizeVerifyAttempt(passAttempt, { ...passEvidence, boxes: [
			{ ...passing[0]!, output_sha256: hash("changed output\n") }, ...passing.slice(1),
		] }, now + 5)).toEqual({ status: "CONFLICT", reason: "FINALIZE_CONFLICT" });
		const report = inspectVerifyLedger(fixture.root, now + 6);
		expect(report.status).toBe("KNOWN");
		expect(report.counts).toEqual({ pass: 1, fail: 1, unjudged: 0, incomplete: 0, unknown: 0 });
		expect(report.attempts.map(attempt => attempt.boxes)).toEqual([passing, failing]);
		expect(report.first_attempts.find(attempt => attempt.id === passAttempt.id)?.boxes).toEqual(passing);
		expect(report.first_attempts.find(attempt => attempt.id === failAttempt.id)?.boxes).toEqual(failing);
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const finals = readFileSync(page, "utf8").trim().split("\n").map(line => JSON.parse(line))
			.filter(event => event.phase === "finalize");
		expect(finals.map(event => event.evidence.boxes)).toEqual([passing, failing]);
	} finally { fixture.cleanup(); }
});

test("F04 historical finals without boxes remain readable and distinct from an empty replay list", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const historical = recorded(await beginVerifyAttempt(fixture.root, context("historical", new Date(now).toISOString()), now));
		expect((await finalizeVerifyAttempt(historical, evidence("PASS"), now + 1)).status).toBe("FINALIZED");
		const current = recorded(await beginVerifyAttempt(fixture.root, context("current", new Date(now).toISOString()), now + 2));
		expect((await finalizeVerifyAttempt(current, { ...evidence("UNJUDGED"), boxes: [] }, now + 3)).status).toBe("FINALIZED");
		const pending = recorded(await beginVerifyAttempt(fixture.root, context("pending", new Date(now).toISOString()), now + 4));
		const report = inspectVerifyLedger(fixture.root, now + 5);
		expect(report.status).toBe("KNOWN");
		const old = report.attempts.find(attempt => attempt.id === historical.id);
		expect(old).toMatchObject({ complete: true, outcome: "PASS", integrity: "KNOWN" });
		expect(Object.hasOwn(old!, "boxes")).toBe(false);
		expect(Object.hasOwn(old!, "acceptance_sha256")).toBe(false);
		expect(report.attempts.find(attempt => attempt.id === current.id)?.boxes).toEqual([]);
		const incomplete = report.attempts.find(attempt => attempt.id === pending.id);
		expect(incomplete?.outcome).toBe("INCOMPLETE");
		expect(Object.hasOwn(incomplete!, "boxes")).toBe(false);
		expect(Object.hasOwn(incomplete!, "acceptance_sha256")).toBe(false);
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const historicalFinal = readFileSync(page, "utf8").trim().split("\n").map(line => JSON.parse(line))
			.find(event => event.phase === "finalize" && event.id === historical.id);
		expect(Object.hasOwn(historicalFinal.evidence, "boxes")).toBe(false);
	} finally { fixture.cleanup(); }
});

test("F04 rejects malformed replay evidence without writing or consuming the attempt", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	const box = { index: 0, letter: "A", rc: 0, pass: true, output_sha256: "a".repeat(64) };
	const malformed: unknown[] = [
		null, {}, [null], Array(1),
		[{ ...box, index: -1 }], [{ ...box, index: 0.5 }], [{ ...box, letter: "" }],
		[{ ...box, letter: undefined }], [{ ...box, letter: 7 }],
		[{ ...box, rc: undefined }], [{ ...box, rc: Infinity }], [{ ...box, rc: 0.5 }],
		[{ ...box, pass: undefined }], [{ ...box, pass: 0 }],
		[{ ...box, output_sha256: "a".repeat(63) }], [{ ...box, output_sha256: "g".repeat(64) }],
	];
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context("invalid", new Date(now).toISOString()), now));
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const before = readFileSync(page, "utf8");
		for (const boxes of malformed) {
			const invalid = { ...evidence("PASS"), boxes } as unknown as VerifyFinalEvidence;
			expect(await finalizeVerifyAttempt(attempt, invalid, now + 1)).toEqual({
				status: "UNAVAILABLE", reason: "INVALID_FINAL_EVIDENCE",
			});
		}
		expect(readFileSync(page, "utf8")).toBe(before);
		expect(inspectVerifyLedger(fixture.root, now + 2).attempts[0]?.outcome).toBe("INCOMPLETE");
		expect((await finalizeVerifyAttempt(attempt, { ...evidence("PASS"), boxes: [box] }, now + 3)).status).toBe("FINALIZED");
		expect(inspectVerifyLedger(fixture.root, now + 4).attempts[0]?.boxes).toEqual([box]);
	} finally { fixture.cleanup(); }
});

test("F04 retains the event size gate rather than dropping oversized replay evidence", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	const box = { index: 0, letter: "A", rc: 0, pass: true, output_sha256: "a".repeat(64) };
	const oversized = Array.from({ length: 256 }, (_, index) => ({ ...box, index }));
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context("oversized", new Date(now).toISOString()), now));
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const before = readFileSync(page, "utf8");
		expect(await finalizeVerifyAttempt(attempt, { ...evidence("PASS"), boxes: oversized }, now + 1)).toEqual({
			status: "UNAVAILABLE", reason: "EVENT_LIMIT",
		});
		expect(readFileSync(page, "utf8")).toBe(before);
		const report = inspectVerifyLedger(fixture.root, now + 2);
		expect(report.status).toBe("KNOWN");
		expect(report.attempts[0]?.outcome).toBe("INCOMPLETE");
		expect(report.counts.pass).toBe(0);
		expect((await finalizeVerifyAttempt(attempt, { ...evidence("PASS"), boxes: [box] }, now + 3)).status).toBe("FINALIZED");
		expect(inspectVerifyLedger(fixture.root, now + 4).attempts[0]?.boxes).toEqual([box]);
	} finally { fixture.cleanup(); }
});

test("F04 roundtrips 64 compact replay boxes within the unchanged event size cap", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	const acceptance_sha256 = createHash("sha256").update("frozen acceptance for 64 boxes").digest("hex");
	const boxes = Array.from({ length: 64 }, (_, index) => ({
		index, letter: String.fromCharCode(65 + index % 26), rc: index % 3 === 0 ? 7 : 0, pass: index % 3 !== 0,
		output_sha256: createHash("sha256").update(`box-output-${index}\n`).digest("hex"),
	}));
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context("many-boxes", new Date(now).toISOString()), now));
		expect((await finalizeVerifyAttempt(attempt, { ...evidence("FAIL", "7"), boxes, acceptance_sha256 }, now + 1)).status).toBe("FINALIZED");
		const report = inspectVerifyLedger(fixture.root, now + 2);
		expect(report.status).toBe("KNOWN");
		expect(report.limits.max_event_bytes).toBe(16 * 1024);
		expect(report.attempts[0]?.boxes).toEqual(boxes);
		expect(report.first_attempts[0]?.boxes).toEqual(boxes);
		expect(report.attempts[0]?.acceptance_sha256).toBe(acceptance_sha256);
		expect(report.first_attempts[0]?.acceptance_sha256).toBe(acceptance_sha256);
		expect(report.counts.fail).toBe(1);
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const finalLine = readFileSync(page, "utf8").trim().split("\n").find(line => JSON.parse(line).phase === "finalize")!;
		expect(Buffer.byteLength(finalLine, "utf8") + 1).toBeLessThanOrEqual(VERIFY_LEDGER_MAX_EVENT_BYTES);
		expect(JSON.parse(finalLine).evidence.boxes).toEqual(boxes);
		expect(JSON.parse(finalLine).evidence.acceptance_sha256).toBe(acceptance_sha256);
	} finally { fixture.cleanup(); }
});

test("F04 validates acceptance digests without consuming attempts and preserves their final binding", async () => {
	const fixture = state(), now = 1_800_000_000_000;
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context("bound", new Date(now).toISOString()), now));
		const page = join(fixture.root, "verify-evidence", `${new Date(now).toISOString().slice(0, 10)}.jsonl`);
		const before = readFileSync(page, "utf8");
		for (const acceptance_sha256 of [null, 42, {}, "a".repeat(63), "g".repeat(64)]) {
			const invalid = { ...evidence("PASS"), acceptance_sha256 } as unknown as VerifyFinalEvidence;
			expect(await finalizeVerifyAttempt(attempt, invalid, now + 1)).toEqual({
				status: "UNAVAILABLE", reason: "INVALID_FINAL_EVIDENCE",
			});
		}
		expect(readFileSync(page, "utf8")).toBe(before);
		expect(inspectVerifyLedger(fixture.root, now + 2).attempts[0]?.outcome).toBe("INCOMPLETE");
		const bound = { ...evidence("PASS"), acceptance_sha256: "a".repeat(64) };
		expect((await finalizeVerifyAttempt(attempt, bound, now + 3)).status).toBe("FINALIZED");
		expect((await finalizeVerifyAttempt(attempt, bound, now + 4)).status).toBe("ALREADY_FINALIZED");
		expect(await finalizeVerifyAttempt(attempt, { ...bound, acceptance_sha256: "b".repeat(64) }, now + 5))
			.toEqual({ status: "CONFLICT", reason: "FINALIZE_CONFLICT" });
		expect(inspectVerifyLedger(fixture.root, now + 6).attempts[0]?.acceptance_sha256).toBe(bound.acceptance_sha256);
	} finally { fixture.cleanup(); }
});

const rebindDay = Date.UTC(2026, 10, 22), rebindOptions = { reason: "volume-migration", originalSource: "time-machine:2026-12-20-152450" } as const;
function copyRegisteredDay(root: string) {
	const page = join(root, "verify-evidence", "2026-11-22.jsonl"), originalDir = join(root, "restored");
	const original = join(originalDir, "2026-11-22.jsonl"), moved = join(root, "pre-move");
	mkdirSync(originalDir, { mode: 0o700 });
	const { dev, ino, size } = lstatSync(page);
	renameSync(page, moved);
	copyFileSync(moved, original);
	copyFileSync(moved, page);
	unlinkSync(moved);
	expect(lstatSync(page).ino).not.toBe(ino);
	expect(lstatSync(original).ino).not.toBe(ino);
	return { page, original, originalDir, old: { dev, ino, size }, control: join(root, "verify-ledger-control", "control.json") };
}

test("verify ledger rebind refuses an absent registered page", async () => {
	const fixture = state();
	try {
		recorded(await beginVerifyAttempt(fixture.root, context(), rebindDay));
		recorded(await beginVerifyAttempt(fixture.root, context(), rebindDay + 86_400_000));
		const { originalDir, control } = copyRegisteredDay(fixture.root);
		unlinkSync(join(fixture.root, "verify-evidence", "2026-11-23.jsonl"));
		const before = readFileSync(control);
		expect(await rebindVerifyLedger(fixture.root, { ...rebindOptions, originalDir }))
			.toMatchObject({ status: "REFUSED", code: "PAGE_MISSING", day: "2026-11-23" });
		expect(readFileSync(control)).toEqual(before);
	} finally { fixture.cleanup(); }
});

test("verify ledger rebind refuses a valid same-length mutation by default", async () => {
	const fixture = state();
	try {
		const attempt = recorded(await beginVerifyAttempt(fixture.root, context(), rebindDay));
		expect((await finalizeVerifyAttempt(attempt, evidence("FAIL", "7"), rebindDay + 1)).status).toBe("FINALIZED");
		const { page, original, originalDir, control } = copyRegisteredDay(fixture.root);
		const before = readFileSync(control), bytes = readFileSync(original, "utf8");
		const changed = bytes.replace("result-7", "changed!");
		expect(changed).not.toBe(bytes);
		expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(bytes));
		writeFileSync(page, changed);
		expect(await rebindVerifyLedger(fixture.root, { ...rebindOptions, originalDir }))
			.toMatchObject({ status: "REFUSED", code: "CONTENT_MISMATCH", day: "2026-11-22" });
		expect(readFileSync(control)).toEqual(before);
	} finally { fixture.cleanup(); }
});

test("VERIFYLEDGERREBIND1 lets the recorder resume after a proven volume copy", async () => {
	// The planted box substitutes the real parent ledger module, which lacks rebind.
	const modulePath = process.env.VERIFY_LEDGER_MODULE ?? "../../src/verify-ledger.ts";
	const ledger: typeof VerifyLedger = await import(modulePath);
	const fixture = state(), expired = rebindDay + 29 * 86_400_000;
	try {
		recorded(await ledger.beginVerifyAttempt(fixture.root, context(), rebindDay));
		const { page, originalDir, old, control } = copyRegisteredDay(fixture.root);
		const { dev, ino, size } = lstatSync(page), args = { ...rebindOptions, originalDir };
		const before = readFileSync(control);
		const preview = await ledger.rebindVerifyLedger?.(fixture.root, { ...args, dryRun: true });
		expect(readFileSync(control)).toEqual(before);
		expect(await ledger.beginVerifyAttempt(fixture.root, context(), expired)).toEqual({ status: "UNAVAILABLE", reason: "PAGE_REPLACED" });
		const issued = await ledger.rebindVerifyLedger?.(fixture.root, args);
		const after = await ledger.beginVerifyAttempt(fixture.root, context(), expired);
		expect(after, "not ok VERIFYLEDGERREBIND1: the recorder must resume after proven rebind").toMatchObject({ status: "RECORDED" });
		expect(preview).toMatchObject({ status: "DRY_RUN", receipt_path: null });
		expect(issued).toMatchObject({ status: "REBOUND", receipt: { reason: "volume-migration", original_source: rebindOptions.originalSource,
			pages: [{ day: "2026-11-22", evidence: "sha-equal", old, new: { dev, ino, size } }] } });
		if (issued?.status !== "REBOUND") throw new Error("rebind unavailable");
		expect(JSON.parse(readFileSync(issued.receipt_path, "utf8"))).toEqual(issued.receipt);
		expect(await ledger.rebindVerifyLedger(fixture.root, { reason: "volume-migration" })).toMatchObject({ status: "UNCHANGED" });
		expect(() => lstatSync(page)).toThrow();
	} finally { fixture.cleanup(); }
});
