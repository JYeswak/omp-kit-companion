// WATCHTOPLIVE1 (ompkit-o721n): the regression harness the top fix never had.
//
// A `top` that read only the legacy TSVs printed `0.000 GB / 0 distinct paths` and exited 0 while the live
// bounded journal held 18.5 GB, and a collector two seconds old was allowed to call a 24 h window "known
// empty". Both defects are fixed in `bounded_top`; these cases are what stops the next change undoing it.
//
// The harness is a checked-in script rather than a temp file: the staged-pysafe checker refuses a dynamic
// python script argument (the path has to be a literal), and a fixture that has to be written per test cannot
// satisfy that. The mode arrives as an environment variable for the same reason.

import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const DEADLINE_MS = fixtureDeadlineS(120) * 1_000;

function harness(mode: string) {
	const result = runSync(["python3", "-B", "tests/cli/watchtop-harness.py"],
		{ cwd: ROOT, env: { ...process.env, WATCHTOP_MODE: mode }, deadline_s: fixtureDeadlineS(60) });
	const out = new TextDecoder().decode(result.stdout);
	const rcLine = /^RC=(\d+)$/m.exec(out);
	return { rc: rcLine ? Number(rcLine[1]) : NaN, out, err: new TextDecoder().decode(result.stderr) };
}

test("top-bounded: a bounded-slot observation is named, and its source is printed", () => {
	const { rc, out, err } = harness("row");
	expect(err).toBe("");
	expect(rc).toBe(0);
	expect(out).toContain("/Users/josh/observed.bin");
	expect(out).toContain("source: bounded journal slots + legacy daily TSVs (1 rows read)");
	expect(out).not.toContain("0 distinct paths");
}, DEADLINE_MS);

test("plant-top-legacy-only: nothing dispatches to the legacy reader, and it cannot name a bounded row", () => {
	const source = readFileSync(join(ROOT, "scripts", "writewatch.py"), "utf8");
	expect(source).toContain("def legacy_top(");
	expect(source).toContain("WATCHTOPLIVE1 keeps this reachable");
	// The plant: the only `return bounded_top|legacy_top(` call site must be the bounded reader.
	const dispatches = [...source.matchAll(/return\s+(bounded_top|legacy_top)\(/g)].map((match) => match[1]);
	expect(dispatches).toEqual(["bounded_top"]);
	const seen = harness("row");
	const legacy = harness("legacy-only");
	expect(seen.out).toContain("observed.bin");
	expect(legacy.out).not.toContain("observed.bin");
}, DEADLINE_MS);

test("top-coverage: a quiet claim needs a covered interval, and an empty degraded window is not green", () => {
	const fresh = harness("fresh-heartbeat");
	expect(fresh.rc).toBe(2);
	expect(fresh.out).toContain("TOP_INTERVAL_UNPROVEN");
	const degraded = harness("degraded-empty");
	expect(degraded.rc).toBe(2);
	expect(degraded.out).toContain("TOP_COVERAGE_UNKNOWN");
	const quiet = harness("legacy-only");
	expect(quiet.rc).toBe(0);
	expect(quiet.out).toContain("known empty: collector coverage is ADVISORY over the whole 24 h window");
}, DEADLINE_MS);

test("top-skew-and-degraded: future-only rows and non-empty degraded coverage cannot read green", () => {
	const future = harness("future-only");
	expect(future.rc).toBe(2);
	expect(future.out).toContain("TOP_CLOCK_SKEW");
	expect(future.out).toContain("excluded 1 future-dated row");
	const degraded = harness("degraded-nonempty");
	expect(degraded.rc).toBe(2);
	expect(degraded.out).toContain("TOP_COVERAGE_UNKNOWN");
	expect(degraded.out).toContain("/Users/josh/observed.bin");
}, DEADLINE_MS);

test("the installed command still parses and dispatches top", () => {
	const result = runSync(["python3", "-B", "scripts/writewatch.py", "--help"],
		{ cwd: ROOT, deadline_s: fixtureDeadlineS(60) });
	expect(result.rc).toBe(0);
	expect(new TextDecoder().decode(result.stdout)).toContain("top");
}, DEADLINE_MS);