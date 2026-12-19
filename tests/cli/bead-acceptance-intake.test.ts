// BEADACCEPTINTAKE1 (ompkit-uptb6w): the land gate that refuses a candidate
// whose bead carries zero runnable acceptance boxes, and the tracker refusal
// detail that names the same cause. The tracker is a shell stub on
// PIPELINE_BR, so no real bead or tracker write is touched.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptanceTrackerDetail, landAcceptanceRefusal, runnableBoxCount } from "../../src/bead-acceptance-intake.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const BEAD = "ompkit-uptb6w";
const CONTROL = "- [ ] [a] [build] control: the stub command passes. `true` -> rc 0";
const POLICY = "POLICY_VIOLATION: open -> in_progress requires acceptance_criteria_present";

/** A `br show` stand-in holding one bead; `use` points PIPELINE_BR at it and returns the restore. */
function stubTracker(acceptance: string): { dir: string; use: () => () => void } {
	const dir = ownedTmp("bead-acceptance-intake").path;
	writeFileSync(join(dir, "show.json"), JSON.stringify([{ id: BEAD, status: "open", acceptance_criteria: acceptance }]));
	const br = join(dir, "br");
	writeFileSync(br, `#!/bin/sh\ncase "$1" in\n  show) cat "${join(dir, "show.json")}";;\n  *) echo "stub br: $*" >&2; exit 2;;\nesac\n`);
	chmodSync(br, 0o755);
	const use = (): (() => void) => {
		const prior = process.env.PIPELINE_BR;
		process.env.PIPELINE_BR = br;
		return () => {
			if (prior === undefined) delete process.env.PIPELINE_BR;
			else process.env.PIPELINE_BR = prior;
		};
	};
	return { dir, use };
}

test("BEADACCEPTINTAKE1 refuses at land when the bead carries zero runnable acceptance boxes", () => {
	const tracker = stubTracker("");
	const restore = tracker.use();
	try {
		// The stub is the tracker the gate reads: prove the read path runs before judging it.
		const shown = runSync([process.env.PIPELINE_BR ?? "br", "show", BEAD, "--json"], { deadline_s: fixtureDeadlineS(5), max_output_bytes: 64 * 1024 });
		expect(shown.rc).toBe(0);
		// The bead is named only by the commit's Bead: trailer, the break-glass shape.
		const refusal = landAcceptanceRefusal(tracker.dir, null, `fix(land): refuse a boxless bead\n\nBead: ${BEAD}\n`);
		expect(refusal).not.toBeNull();
		expect(refusal?.code).toBe("LAND_ACCEPTANCE_EMPTY");
		expect(refusal?.message).toContain("zero runnable acceptance boxes");
		expect(refusal?.message).toContain(BEAD);
	} finally {
		restore();
	}
}, fixtureDeadlineS(10) * 1000);

test("BEADACCEPTINTAKE1 control proceeds when the bead carries one runnable control box", () => {
	const tracker = stubTracker(CONTROL);
	const restore = tracker.use();
	try {
		expect(runnableBoxCount(CONTROL)).toBe(1);
		expect(landAcceptanceRefusal(tracker.dir, null, `fix(land): a verifiable change\n\nBead: ${BEAD}\n`)).toBeNull();
		expect(landAcceptanceRefusal(tracker.dir, BEAD, "fix(land): a verifiable change")).toBeNull();
	} finally {
		restore();
	}
}, fixtureDeadlineS(10) * 1000);

test("BEADACCEPTINTAKE1 message names omp-kit verify --record and the tracker move reports the missing acceptance", () => {
	const empty = stubTracker("");
	const restoreEmpty = empty.use();
	try {
		const refusal = landAcceptanceRefusal(empty.dir, BEAD, "fix(land): a boxless change");
		expect(refusal?.remediation).toContain("omp-kit verify --record");
		const detail = acceptanceTrackerDetail(empty.dir, BEAD, POLICY);
		expect(detail).toContain("zero runnable acceptance boxes");
		expect(detail).toContain("omp-kit verify --record");
		expect(detail).not.toBe(POLICY);
	} finally {
		restoreEmpty();
	}
	const control = stubTracker(CONTROL);
	const restoreControl = control.use();
	try {
		// A bead with a box keeps the tracker's own words: the enrichment is only for the proven-empty case.
		expect(acceptanceTrackerDetail(control.dir, BEAD, POLICY)).toBe(POLICY);
	} finally {
		restoreControl();
	}
}, fixtureDeadlineS(10) * 1000);
