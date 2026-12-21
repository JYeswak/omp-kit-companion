import { test } from "bun:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
import { LEARNING_ROWS_RELATIVE_PATH, readLearningRows } from "../../src/lessons-learning.ts";
import type * as Hindsight from "../../src/lessons-hindsight.ts";
import type { VerifyResult } from "../../src/verify.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const modulePath = process.env.LEARNLOOP_HINT_MODULE ?? join(import.meta.dir, "../../src/lessons-hindsight.ts");
const absentParent = process.env.LEARNLOOP_HINT_MODULE !== undefined && modulePath.endsWith(".plant-absent.ts");
const close = { bead: "kit-1", export: "a".repeat(40), code: "CLOSED", verifyAttemptId: "verify-1" } as const;
const hint = { what: "Rehearse acceptance against the exact parent before writing the bead", multiplier: 4.25 } as const;
const result: VerifyResult = {
	ok: true, code: close.code, bead: close.bead, export: close.export, replays: [], log: "", acts: [],
	verificationEvidence: { status: "FINALIZED", attemptId: close.verifyAttemptId, outcome: "PASS" },
};

async function withRoot(fn: (root: string, env: Record<string, string | undefined>) => Promise<void>) {
	const tmp = ownedTmp("learnloop-hindsight", { root: realpathSync(ownedTmpRoot()) });
	const root = join(tmp.path, "repo");
	try {
		mkdirSync(root);
		await fn(root, { ...process.env, HOME: tmp.path, XDG_STATE_HOME: join(tmp.path, "state"), GIT_CEILING_DIRECTORIES: tmp.path });
	} finally { tmp.cleanup(); }
}

const captureFixture = `
const [modulePath, root, input] = process.argv.slice(1);
const { captureVerifyHindsight, verifyHindsightAttempt } = await import(modulePath);
const results = [];
for (const { attempt, note, verify, expectedExport } of JSON.parse(input)) {
  results.push(await captureVerifyHindsight(root, verify ? verifyHindsightAttempt(verify, expectedExport) : attempt, note));
}
console.log(JSON.stringify(results));`;

type Specimen = { note: unknown } & (
	| { attempt: Hindsight.VerifyHindsightAttempt }
	| { verify: VerifyResult; expectedExport: string }
);

async function capture(root: string, env: Record<string, string | undefined>, ...specimens: Specimen[]): Promise<Hindsight.VerifyHindsightCapture[]> {
	const execution = await runFixtureAsync([process.execPath, "-e", captureFixture, modulePath, root, JSON.stringify(specimens)], { cwd: root, env });
	assert.equal(execution.rc, 0, new TextDecoder().decode(execution.stderr));
	try { return JSON.parse(new TextDecoder().decode(execution.stdout)); }
	catch (cause) { throw new Error("hindsight fixture did not write its JSON result", { cause }); }
}

// The plant overrides the module with the exact parent's path at runtime.
const load = (): Promise<typeof Hindsight> => import(modulePath);

test("LEARNLOOP_HINT: closed verify captures attributable hindsight", async () => {
	await withRoot(async (root, env) => {
		const [saved] = absentParent ? [] : await capture(root, env, { attempt: close, note: hint });
		assert.deepEqual([saved?.row?.kind, saved?.row?.multiplier, saved?.row?.evidence],
			["hindsight", 4.25, "verify:verify-1"], "a verified close must persist HINDSIGHT against its exact attempt");
		assert.equal(saved?.status, "RECORDED");
		const first = readFileSync(join(root, LEARNING_ROWS_RELATIVE_PATH));
		const [retry] = await capture(root, env, { verify: result, expectedExport: close.export, note: hint });
		assert.equal(retry?.status, "ALREADY_RECORDED");
		assert.deepEqual(readFileSync(join(root, LEARNING_ROWS_RELATIVE_PATH)), first);
		assert.deepEqual(readLearningRows(root).rows, [saved?.row]);
		assert.equal(saved?.row?.applies_to, "repo");
		assert.equal(saved?.row?.occurrence, "verify:verify-1");
	});
}, fixtureDeadlineS() * 1000);

test("pre-close validation rejects unusable text and multipliers without coercion", async () => {
	const { validateHindsight } = await load();
	assert.deepEqual(validateHindsight({ what: hint.what }), { what: hint.what, multiplier: 1 });
	assert.deepEqual(validateHindsight({ what: hint.what, multiplier: 100 }), { what: hint.what, multiplier: 100 });
	for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 0.75, 100.25, 1.1]) {
		assert.throws(() => validateHindsight({ what: hint.what, multiplier: value }), { code: "LESSONS_LEARNING_ROW_INVALID" });
	}
	for (const what of ["", " \t", "Get a receipt\nThen replay", "x".repeat(4097)]) {
		assert.throws(() => validateHindsight({ ...hint, what }), { code: "LESSONS_LEARNING_ROW_INVALID" });
	}
});

test("refusals, dry runs, invalid notes and unbound evidence never create a store", async () => {
	await withRoot(async (root, env) => {
		const captured = await capture(root, env,
			{ attempt: { ...close, code: "NON_AUTHOR_REQUIRED" }, note: hint },
			{ attempt: { ...close, code: "DRY_RUN" }, note: hint },
			{ attempt: { ...close, code: "SELF_REPLAY" }, note: hint },
			{ attempt: close, note: { ...hint, what: "blur\nline" } },
			{ attempt: { ...close, export: close.export.slice(0, 8) }, note: hint },
			{ attempt: { ...close, verifyAttemptId: " " }, note: hint },
			{ verify: result, expectedExport: "b".repeat(40), note: hint },
			{ verify: { ...result, verificationEvidence: { status: "UNAVAILABLE", attemptId: close.verifyAttemptId } }, expectedExport: close.export, note: hint },
		);
		assert.deepEqual(captured.map(row => [row.code, row.status]), [
			["NON_AUTHOR_REQUIRED", "SKIPPED"], ["DRY_RUN", "SKIPPED"], ["SELF_REPLAY", "SKIPPED"],
			["CLOSED", "INVALID_NOTE"], ["CLOSED", "EVIDENCE_UNAVAILABLE"], ["CLOSED", "EVIDENCE_UNAVAILABLE"],
			["CLOSED", "EVIDENCE_UNAVAILABLE"], ["CLOSED", "EVIDENCE_UNAVAILABLE"],
		]);
		assert.equal(lstatSync(join(root, ".omp"), { throwIfNoEntry: false }), undefined);
	});
}, fixtureDeadlineS() * 1000);

test("a real store refusal retains CLOSED and only offers a note retry", async () => {
	await withRoot(async (root, env) => {
		const outside = join(root, "other");
		mkdirSync(outside);
		const bytes = join(root, LEARNING_ROWS_RELATIVE_PATH.replace(".omp/", "other/"));
		writeFileSync(bytes, "unrelated bytes\n");
		symlinkSync(outside, join(root, ".omp"));
		const [failed] = await capture(root, env, { verify: result, expectedExport: close.export, note: hint });
		assert.equal(failed?.code, "CLOSED");
		assert.equal(failed?.status, "NOTE_FAILED");
		assert.equal(failed?.row, null);
		assert.equal(failed?.warning?.code, "VERIFY_HINDSIGHT_NOT_RECORDED");
		assert.match(failed?.warning?.retry ?? "", /Retry only the hindsight note/);
		assert.equal(readFileSync(bytes, "utf8"), "unrelated bytes\n");
	});
}, fixtureDeadlineS() * 1000);
