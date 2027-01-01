// BEADACCEPTINTAKE1 (ompkit-uptb6w): the land gate that refuses a candidate
// whose bead carries zero runnable acceptance boxes, and the tracker refusal
// detail that names the same cause. The tracker is a shell stub on
// PIPELINE_BR, so no real bead or tracker write is touched.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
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

test("BEADACCEPTINTAKE1 static box existence refuses a missing test file at land admission", () => {
	const root = ownedTmp("bead-acceptance-land-box").path;
	const repo = join(root, "repo");
	mkdirSync(join(repo, "tests", "cli"), { recursive: true });
	writeFileSync(join(repo, "tests", "cli", "existing.test.ts"), 'import { test } from "bun:test";\ntest("land control", () => {});\n');
	const env = {
		...process.env,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CEILING_DIRECTORIES: root,
	};
	const git = (args: string[]): string => {
		const result = runSync(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20, env });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${String(result.rc)}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout);
	};
	git(["init", "-q", "-b", "main"]);
	git(["config", "user.email", "fixture@example.test"]);
	git(["config", "user.name", "Fixture"]);
	git(["add", "-A"]);
	git(["commit", "-q", "-m", `Bead: ${BEAD} candidate [test]`]);
	const candidate = git(["rev-parse", "HEAD"]).trim();
	const acceptance = `- [ ] [a] [build] planted: missing test file and empty filter are refused: \`bun test ./tests/cli/ghost.test.ts -t ''\` -> rc 0\n`;
	const tracker = stubTracker(acceptance);
	const restore = tracker.use();
	try {
		const refusal = landAcceptanceRefusal(repo, BEAD, `fix(land): missing test box\n\nBead: ${BEAD}\n`, candidate);
		expect(refusal).not.toBeNull();
		expect(refusal?.code).toBe("BOX_EXISTENCE_REFUSED");
		expect(refusal?.message).toContain(BEAD);
		expect(refusal?.message).toContain("box [a]");
		expect(refusal?.message).toContain("tests/cli/ghost.test.ts");
		expect(refusal?.message).toContain("tests/cli/existing.test.ts");
		expect(refusal?.message).toContain("empty -t filter");
	} finally {
		restore();
	}
}, fixtureDeadlineS(20) * 1000);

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
