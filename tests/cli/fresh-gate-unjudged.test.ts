// GATEUNJUDGED1 (ompkit-loosx): a fresh-gate run whose test step exits non-zero and names no failing test is
// UNJUDGED, never RED on the change, and the line names the step, the file that did not complete and its signal. A
// run that does name a failing test stays RED.
//
// The gate under test is the file FRESH_GATE_SCRIPT names (scripts/plant-parent.sh writes the parent's copy there and
// removes it afterwards), so the planted box can show this file failing against the parent gate, which maps the same
// unnamed exit to RED.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type { SaveFixture } from "./fresh-gate.helpers.ts";
import { AMPLE, affectedArchive, gate, runFocused, saveFixture } from "./fresh-gate.helpers.ts";
import { command, fixture, git, LAND_DEFAULT_TIMEOUT_MS, remoteHead, responseCode } from "./private-index-land.helpers.ts";

const source = readFileSync(process.env.FRESH_GATE_SCRIPT ?? gate, "utf8");
// A suite killed by a signal is the crash the gate must never charge to the change: no (fail) line, no failing test,
// only an incomplete record whose own rc names the signal (measured rc=-9 for SIGKILL on macOS and Linux).
const KILLED = "tests/pipeline/killed.test.sh";

function archiveWithKilledSuite(fx: SaveFixture): string {
	const archive = affectedArchive(fx, 42, 42);
	mkdirSync(join(archive, "tests/pipeline"), { recursive: true });
	writeFileSync(join(archive, KILLED), "#!/bin/sh\n# killed by a signal: no failing test, no complete record\nkill -9 $$\n");
	return archive;
}

test.skipIf(!AMPLE)("GATEUNJUDGED1 control: an exit that names no failing test is UNJUDGED with step, file and signal", () => {
	const fx = saveFixture(0, { slots: 8, max_wait_s: 30 });
	try {
		const result = runFocused(fx, source, archiveWithKilledSuite(fx), KILLED);
		// The forced run names no failing test at all: that is the shape three false reds took on 2026-12-09.
		expect(result.out).not.toContain("(fail)");
		expect(result.code, result.out).toBe(77);
		expect(result.out).toContain(`FRESH-GATE: UNJUDGED: step=script-tests file=${KILLED} signal=signal:9 rc=1;`);
		expect(result.out).toContain("no failing test was named");
		expect(result.out).not.toContain("FRESH-GATE: RED: affected tests did not pass");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(120) * 1000);

test.skipIf(!AMPLE)("GATEUNJUDGED1 control: a run that names a failing test is still RED, never UNJUDGED", () => {
	const fx = saveFixture(0, { slots: 8, max_wait_s: 30 });
	try {
		const result = runFocused(fx, source, affectedArchive(fx, 41, 42), "lib/mod.ts");
		expect(result.code, result.out).toBe(1);
		expect(result.out).toContain("(fail)");
		expect(result.out).toContain("FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused");
		expect(result.out).not.toContain("FRESH-GATE: UNJUDGED");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(120) * 1000);

test.skipIf(!AMPLE)("GATEUNJUDGED1 control: land types an UNJUDGED gate apart from a RED on the change", () => {
	// The refusal code is what keeps an unjudged run out of a bead's rework: only LAND_PUBLICATION_REFUSED with a RED
	// fresh gate sends the candidate back to a builder, so the UNJUDGED verdict must not borrow that code.
	for (const [verdict, code] of [
		["FRESH-GATE: UNJUDGED: step=script-tests file=tests/pipeline/killed.test.sh signal=signal:9 rc=1; no failing test was named, so nothing lands on this run and no rework is charged; rerun the gate", "LAND_FRESH_GATE_UNJUDGED"],
		["FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused", "LAND_PUBLICATION_REFUSED"],
	] as const) {
		const { work, fakeBin } = fixture();
		mkdirSync(join(work, "scripts"), { recursive: true });
		writeFileSync(join(work, "scripts", "fresh-gate.sh"), ["#!/bin/sh", `printf '%s\\n' '${verdict}' >&2`, "exit 1", ""].join("\n"));
		git(work, ["add", "--", "scripts/fresh-gate.sh"]);
		git(work, ["commit", "-m", "fixture: retain the exact parent's gate [test]"]);
		git(work, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
		const base = remoteHead(work);
		writeFileSync(join(work, "reviewed.txt"), "reviewed candidate bytes\n");
		git(work, ["add", "--", "reviewed.txt"]);
		git(work, ["commit", "-m", "fixture: reviewed exact-parent candidate [test]"]);
		const candidate = git(work, ["rev-parse", "HEAD"]).trim();
		const holds = [{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
		const refused = command(work, ["--exact-parent", candidate, "--apply", "--yes"], holds, { amDir: fakeBin });
		expect(refused.status, JSON.stringify(refused.body)).not.toBe(0);
		expect(responseCode(refused.body), JSON.stringify(refused.body)).toBe(code);
		expect(JSON.stringify(refused.body)).toContain(verdict);
		// Nothing was published for either verdict.
		expect(remoteHead(work)).toBe(base);
	}
}, LAND_DEFAULT_TIMEOUT_MS);

afterAll(() => cleanupAllOwnedTmp());
