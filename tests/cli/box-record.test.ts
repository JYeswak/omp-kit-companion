/**
 * BOXRECORD1 (ompkit-89qba) BOXRECORD-FINDING1 (ompkit-284oo): acceptance boxes are
 * recorded from a real run on the exact candidate, and planted negatives come from
 * automatic mutation, not hand edits.
 *
 * FINDING1 reconciliation: the code side is right (`verify --record` stands alone and
 * refuses verifier flags); the changelog claim now says so, and the third test below
 * runs the actual CLI combination the attempt-4 reviewer found untested.
 *
 * The module under test arrives via VERIFY_MODULE (plant-parent points it at the
 * parent commit, which has no record mode); the CLI flag `omp-kit verify --record`
 * is a thin wrapper over recordBox and is covered by the same export, plus by a
 * real `bun src/cli.ts verify --record` spawn in the FINDING1 test.
 */
import { expect, jest, test } from "bun:test";

import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { run } from "../../src/kitlib/run.ts";

// Exception to ts-no-dynamic-import: the specifier is genuinely runtime-selected —
// plant-parent runs this test with VERIFY_MODULE pointed at the parent commit's copy.
const modPath = process.env.VERIFY_MODULE ?? "../../src/verify.ts";
const mod = (await import(modPath)) as {
	recordBox: (command: string, opts?: { cwd?: string; expectedText?: string; deadlineS?: number; env?: Record<string, string> }) => Promise<{ command: string; rc: number; observed: string; out: string; expected: string; box: string }>;
	applyBoxRecordMutant: (out: string, rc: number, cls: string) => { class: string; out: string; rc: number };
	checkMutantPlant: (expected: string, base: { out: string; rc: number }, mutants: { class: string; out: string; rc: number }[], handPlant: { out: string; rc: number }) => { killed: string[]; survived: string[]; handKilled: boolean; accepted: boolean; detail: string };
	commandOf: (body: string) => string | null;
	expectedOf: (body: string) => string | null;
	unreplayableReason: (box: { index: number; item: number; letter: string | null; checked: boolean; phase: string | null; body: string; line: string }) => string | null;
	judge: (expected: string, rc: number | null, out: string) => { pass: boolean; detail: string };
};

jest.setTimeout(fixtureDeadlineS(30) * 1_000);

const FIXTURE = "printf 'BOXRECORD1 observed %s\\n' alpha-7";
const cliPath = join(import.meta.dir, "..", "..", "src", "cli.ts");
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

test("BOXRECORD1 recorder writes the box from its real rc and deciding line", async () => {
	const rec = await mod.recordBox(FIXTURE);
	expect(rec.rc).toBe(0);
	expect(rec.observed).toContain("BOXRECORD1 observed alpha-7");
	expect(rec.box).toContain(FIXTURE);
	expect(rec.box).toContain('prints "BOXRECORD1 observed alpha-7"');
	// The recorded box replays through the strict judge: same command, same rc, same output.
	expect(mod.commandOf(rec.box)).toBe(FIXTURE);
	const expected = mod.expectedOf(rec.box);
	expect(expected).not.toBeNull();
	const box = { index: 0, item: 1, letter: "a", checked: false, phase: "build", body: rec.box, line: `- [ ] [a] [build] ${rec.box}` };
	expect(mod.unreplayableReason(box)).toBeNull();
	expect(mod.judge(expected!, rec.rc, rec.out).pass).toBe(true);
	// A box whose expected text the command never printed is refused, never written.
	let refused: unknown = null;
	try {
		await mod.recordBox(FIXTURE, { expectedText: "BOXRECORD1 text that never appears 9z9z" });
	} catch (error) {
		refused = error;
	}
	expect(refused).not.toBeNull();
	expect(String((refused as Error)?.message ?? refused)).toMatch(/never printed|REFUSED/);
});

test("BOXRECORD1 recorder uses explicitly supplied evidence, not the preceding telemetry, to decide the box", async () => {
	const claim = "stable claim alpha-7";
	const rec = await mod.recordBox("printf '%s\\n' 'telemetry 1ms' 'stable claim alpha-7'", { expectedText: claim });
	expect(rec.observed).toBe(claim);
	expect(mod.judge(rec.expected, 0, `telemetry 9ms\n${claim}\n`).pass).toBe(true);
	expect(mod.judge(rec.expected, 0, "telemetry 1ms\n").pass).toBe(false);
});

test("BOXRECORD1 recorder CLI --expect-text binds supplied evidence and refuses an absent claim", async () => {
	const command = "printf '%s\\n' 'telemetry 1ms' 'stable claim alpha-7'";
	const record = async (claim: string) => {
		const result = await run(
			["bun", "run", "--silent", cliPath, "verify", "--record", command, "--expect-text", claim, "--json"],
			{ cwd: process.cwd(), deadline_s: fixtureDeadlineS(30) },
		);
		return { rc: result.rc, body: JSON.parse(decode(result.stdout)) };
	};
	const present = await record("stable claim alpha-7");
	expect(present.rc).toBe(0);
	expect(present.body.data?.observed ?? present.body.observed).toBe("stable claim alpha-7");
	const absent = await record("unobserved claim");
	expect(absent.rc).toBe(1);
	expect(absent.body.errors?.[0]?.code).toBe("RECORD_REFUSED");
});

test("BOXRECORD1 recorder explicit claim refuses blank, multiline, unsupported or conflicting assertions", async () => {
	for (const claim of ["", "   ", "first\nsecond", "lit`eral", "prefix\u0000suffix"]) {
		await expect(mod.recordBox("printf '%s\\n' 'ordinary output'", { expectedText: claim })).rejects.toThrow("BOXRECORD_REFUSED");
	}
	await expect(mod.recordBox("printf '%s\\n' '0 fail' 'failures=1'", { expectedText: "0 fail" })).rejects.toThrow("BOXRECORD_REFUSED");
	const notRecording = await run(
		["bun", "run", "--silent", cliPath, "verify", "fixture-bead", "--expect-text", "claim", "--json"],
		{ cwd: process.cwd(), deadline_s: fixtureDeadlineS(30) },
	);
	expect(notRecording.rc).toBe(2);
	expect(JSON.parse(decode(notRecording.stdout)).errors?.[0]?.code).toBe("INVALID_FLAG");
});

test("BOXRECORD1 recorder refuses a claim that does not round-trip through the replay grammar", async () => {
	// A claim containing `. ` truncates to `12 passed`, which a later 4-failure run would satisfy;
	// a claim containing `;` is dropped or truncated by the expected-clause parser. Both are refused.
	for (const claim of ["12 passed. 0 failed", "first; second", "first; 1 fail"]) {
		await expect(mod.recordBox("printf '%s\\n' '12 passed. 0 failed' 'first; second'", { expectedText: claim })).rejects.toThrow("BOXRECORD_REFUSED");
	}
	const ok = await mod.recordBox("printf '%s\\n' 'stable claim alpha-7'", { expectedText: "stable claim alpha-7" });
	expect(mod.expectedOf(ok.box)).toBe(ok.expected);
});

test("BOXRECORD1 mutant plant kills on a surviving mutant class and keeps hand plants", async () => {
	const rec = await mod.recordBox(FIXTURE);
	const expected = mod.expectedOf(rec.box);
	expect(expected).not.toBeNull();
	const base = { out: rec.out, rc: rec.rc };
	// One identical mutant survives (the box still passes on unchanged output);
	// the swapped-output and flipped-rc mutants must be killed (the box fails on them).
	const mutants = [
		{ class: "identical-output", out: rec.out, rc: rec.rc },
		mod.applyBoxRecordMutant(rec.out, rec.rc, "output-word-swap"),
		mod.applyBoxRecordMutant(rec.out, rec.rc, "rc-flip"),
	];
	expect(mod.judge(expected!, mutants[1]!.rc, mutants[1]!.out).pass).toBe(false);
	expect(mod.judge(expected!, mutants[2]!.rc, mutants[2]!.out).pass).toBe(false);
	// A hand-planted negative (wrong rc and invented output) is still accepted in addition.
	const handPlant = { out: "BOXRECORD1 hand-planted negative 9z9z", rc: 3 };
	expect(mod.judge(expected!, handPlant.rc, handPlant.out).pass).toBe(false);
	const verdict = mod.checkMutantPlant(expected!, base, mutants, handPlant);
	expect(verdict.killed.length).toBeGreaterThanOrEqual(1);
	expect(verdict.survived).toContain("identical-output");
	expect(verdict.handKilled).toBe(true);
	expect(verdict.accepted).toBe(true);
	// Accepted only when a mutant is killed: an all-surviving set with a passing
	// hand plant is refused.
	const vacuous = mod.checkMutantPlant(expected!, base, [{ class: "identical-output", out: rec.out, rc: rec.rc }], { out: rec.out, rc: rec.rc });
	expect(vacuous.accepted).toBe(false);
});

test("BOXRECORD-FINDING1 CLI verify --record stands alone and refuses verifier flags", async () => {
	// The real CLI combination the attempt-4 reviewer found untested: --record with
	// no bead prints the proposed box, and --record beside verifier identity refuses.
	const ok = await run(
		["bun", "run", "--silent", cliPath, "verify", "--record", FIXTURE, "--json"],
		{ cwd: process.cwd(), deadline_s: fixtureDeadlineS(30) },
	);
	expect(ok.rc).toBe(0);
	const parsed = JSON.parse(decode(ok.stdout));
	expect(parsed.box ?? parsed.data?.box ?? decode(ok.stdout)).toContain(FIXTURE);
	const boxText: string = typeof parsed.box === "string" ? parsed.box : String(parsed.data?.box ?? decode(ok.stdout));
	expect(boxText).toContain('prints "BOXRECORD1 observed alpha-7"');

	const refused = await run(
		["bun", "run", "--silent", cliPath, "verify", "--record", FIXTURE, "--verifier-label", "L", "--verifier-parent", "P", "--verifier-session", "S", "--json"],
		{ cwd: process.cwd(), deadline_s: fixtureDeadlineS(30) },
	);
	expect(refused.rc).not.toBe(0);
	expect(decode(refused.stdout) + decode(refused.stderr)).toMatch(/cannot combine|background verifier/);
});

test("BOXRECORD-FINDING1 CLI verify BEAD --record refuses the mixed mode", async () => {
	// --record proposes a box without touching any bead: a positional BEAD is refused, never ignored.
	const mixed = await run(
		["bun", "run", "--silent", cliPath, "verify", "some-bead", "--record", FIXTURE, "--json"],
		{ cwd: process.cwd(), deadline_s: fixtureDeadlineS(30) },
	);
	expect(mixed.rc).not.toBe(0);
	expect(decode(mixed.stdout) + decode(mixed.stderr)).toMatch(/takes no bead|UNEXPECTED_ARGUMENT|no BEAD/);
});
