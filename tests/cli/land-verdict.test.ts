import { describe, expect, test } from "bun:test";
import { readGateVerdict } from "../../src/land.ts";

/**
 * LANDVERDICT1 (ompkit-eqtl3). Four land attempts on 2026-12-09 spent 145-421 s each and none could be diagnosed from
 * its own refusal. The failures were in the reader, not the gate: a retried gate log carries more than one verdict, a
 * capture over 8 MiB is truncated, and a GREEN for another candidate is not this candidate's GREEN.
 */
const CAND = "cb8d072b1679582cd7afe84eaac08e7c4c973a62";
const OTHER = "295c95e9af37e05d9b2a87176a914cbb538014d6";
const green = (sha: string) => `FRESH-GATE: GREEN commit=${sha} elapsed=35s tests=11s queued=0s judged=24s`;
const red = (step: string) => `FRESH-GATE: RED: ${step} did not pass (exit 1); the push is refused`;

describe("readGateVerdict", () => {
	test("control: a single GREEN for this candidate with exit 0 is green", () => {
		const read = readGateVerdict({ lines: ["== focused", green(CAND)], candidate: CAND, rc: 0, deadlineS: 2400 });
		expect(read.green).toBe(true);
		expect(read.attempt).toBe(1);
	});

	// AC1: the shape that refused three real candidates - a loaded first attempt, a quiet-window second attempt.
	test("control: a first-attempt RED followed by a GREEN on the re-exec is GREEN, not RED", () => {
		const lines = ["== focused", red("affected tests"), "FRESH-GATE: UNQUALIFIED: load", "== focused", green(CAND)];
		const read = readGateVerdict({ lines, candidate: CAND, rc: 0, deadlineS: 2400 });
		expect(read.green).toBe(true);
		expect(read.verdict).toBe(green(CAND));
		expect(read.attempt).toBe(3);
	});

	// AC2: a GREEN past the capture cap used to be discarded because `truncated` was one of the green conditions.
	test("control: a GREEN with a truncated capture and exit 0 is still GREEN", () => {
		const read = readGateVerdict({ lines: [green(CAND), "… cut …"], candidate: CAND, rc: 0, truncated: true, deadlineS: 2400 });
		expect(read.green).toBe(true);
	});

	test("planted: the same log with the GREEN removed is refused, and the verdict names the attempt", () => {
		const lines = ["== focused", red("affected tests"), "== focused", red("affected tests")];
		const read = readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict).toContain("did not pass");
		expect(read.verdict).toContain("attempt 2");
	});

	test("planted: a GREEN naming another candidate is not this candidate's GREEN", () => {
		const read = readGateVerdict({ lines: [green(OTHER)], candidate: CAND, rc: 0, deadlineS: 2400 });
		expect(read.green).toBe(false);
	});

	test("planted: a truncated capture with no verdict is UNJUDGED, never RED", () => {
		const read = readGateVerdict({ lines: ["== focused", "… cut …"], candidate: CAND, rc: 1, truncated: true, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict.startsWith("FRESH-GATE: UNJUDGED")).toBe(true);
	});

	test("a GREEN line with a non-zero exit is a refusal, and says so", () => {
		const read = readGateVerdict({ lines: [green(CAND)], candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict).toContain("exited 1");
		expect(read.verdict.startsWith("FRESH-GATE: RED")).toBe(true);
	});

	test("a short sha in the GREEN line is this candidate's GREEN", () => {
		const read = readGateVerdict({ lines: [green(CAND.slice(0, 10))], candidate: CAND, rc: 0, deadlineS: 2400 });
		expect(read.green).toBe(true);
	});

	test("a timed-out gate says so instead of quoting a stale verdict", () => {
		const read = readGateVerdict({ lines: [red("affected tests")], candidate: CAND, rc: 124, timedOut: true, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict).toContain("timed out after 2400 s");
	});

	test("no verdict line at all falls back to the exit code, naming it", () => {
		const read = readGateVerdict({ lines: ["== focused", "nothing"], candidate: CAND, rc: 3, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict).toContain("exit 3");
	});

	// MOUNTNOTLOCAL1: measured both directions 2026-12-09 - same argv, same depth, `br sync --import-only` on a
	// fresh tracker: NFS rc 7 "does not support the atomic no-replace operation ... os error 45", local disk rc 0.
	// The rows exist but carry no assertion, so nothing about the commit was judged.
	test("planted: a mount errno accounting for every failing row is UNJUDGED MOUNT_NOT_LOCAL, not RED", () => {
		const lines = [
			"== focused",
			"(fail) HANDOFFREPO1 handoff repo imports a jsonl [3.4ms]",
			"Error: Configuration error: Filesystem does not support the atomic no-replace operation required to install a fresh database: Operation not supported (os error 45)",
			"(fail) HANDOFFREPO1 handoff repo refuses a bad jsonl [1.2ms]",
			"Error: Filesystem does not support the atomic no-replace operation (os error 45)",
			red("affected tests"),
		];
		const read = readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict.startsWith("FRESH-GATE: UNJUDGED MOUNT_NOT_LOCAL")).toBe(true);
	});

	// NAMEFAIL1: a RED refusal that names no test cannot be acted on. Only the last attempt's rows are this
	// attempt's; a name from a re-exec's earlier attempt must not be reported.
	test("control: a RED reports the failing names of its last attempt only", () => {
		const lines = [
			"== focused (attempt 1)",
			"(fail) EARLIER1 a name from the loaded first attempt [1.0ms]",
			red("affected tests"),
			"== focused (attempt 2)",
			"(fail) LANDX1 the real break [3.4ms]",
			"(fail) LANDX1 a second case of the same file [1.2ms]",
			"(fail) LANDY2 another file [0.4ms]",
			red("affected tests"),
		];
		const read = readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.failing).toEqual(["LANDX1", "LANDY2"]);
	});

	test("planted: a RED with no (fail) row reports no names rather than a guess", () => {
		const read = readGateVerdict({ lines: ["== focused", red("affected tests")], candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.failing).toEqual([]);
	});

	test("control: an ANSI-coloured (fail) row is still read as a name", () => {
		const lines = ["== focused", "\u001b[31m(fail) COLOUR1 a coloured row\u001b[0m", red("affected tests")];
		expect(readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 }).failing).toEqual(["COLOUR1"]);
	});

	// WAVENAME1 (ompkit-motsg): the load wave refuses a file without an assertion and prints no `(fail)` row;
	// the refusal must still name it, with the load it saw.
	test("control: a wave refusal with no (fail) row names its file and load", () => {
		const lines = [
			"== focused",
			"LOADGATE1-FAIL file=tests/cli/nfs-scratch.test.ts load1=41.00 ceiling=16.0 concurrency=4",
			"FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused; step=load-tests file=tests/cli/nfs-scratch.test.ts",
		];
		const read = readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.failing).toEqual(["LOADGATE1(tests/cli/nfs-scratch.test.ts, load1=41.00, ceiling=16.0)"]);
	});

	test("planted: a (fail) row still wins over the wave row", () => {
		const lines = [
			"== focused",
			"(fail) REAL1 a real assertion failure [1.2ms]",
			"LOADGATE1-FAIL file=tests/cli/x.test.ts load1=9.00 ceiling=16.0 concurrency=2",
			"FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused",
		];
		expect(readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 }).failing).toEqual(["REAL1"]);
	});

	test("control: a real assertion comparison stays RED even when a mount errno is present", () => {
		const lines = [
			"== focused",
			"(fail) SOMETHING expected 1 received 2 [12ms]",
			"Expected: 1",
			"Received: 2",
			"Error: Filesystem does not support the atomic no-replace operation (os error 45)",
			red("affected tests"),
		];
		const read = readGateVerdict({ lines, candidate: CAND, rc: 1, deadlineS: 2400 });
		expect(read.green).toBe(false);
		expect(read.verdict.startsWith("FRESH-GATE: UNJUDGED MOUNT_NOT_LOCAL")).toBe(false);
		expect(read.verdict.startsWith("FRESH-GATE: RED")).toBe(true);
	});
});
