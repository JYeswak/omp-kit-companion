/**
 * PIPEBRCWD1 (ompkit-7j857): the pipeline driver's tracker calls run with the run's `--repo` as
 * working directory, not the caller's, and the harness br stub enforces per-fixture tracker
 * identity (`.beads/ids` found walking up from its working directory) as the real `br` does.
 *
 * The module under test is runtime-selected so a planted box can point it at the parent module.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const BUILD_BOXES = [
	"- [ ] [a] [build] first: the acceptance runs: `true` -> rc 0",
	"- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0",
	"- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1",
];
const LIVE_BOX = "- [ ] [d] [live] the installed CLI answers: `omp-kit live-probe` -> rc 0";

const RUN_FLAGS = (h: Harness, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

/** The fake installed CLI: `--info` reports the release tag in $INSTALLED_TAG and `live-probe` exits $LIVE_RC. */
function installFakeRelease(h: Harness): void {
	const base = join(h.bin, "omp-kit-base");
	renameSync(join(h.bin, "omp-kit"), base);
	writeFileSync(
		join(h.bin, "omp-kit"),
		[
			"#!/bin/sh",
			'case "$1" in',
			`	--info) printf '{"ok":true,"data":{"release":{"source_tag":"%s"}}}' "$INSTALLED_TAG"; exit 0;;`,
			`	live-probe) echo "live-probe" >> "${h.logPath("live")}"; echo installed-ok; exit "\${LIVE_RC:-0}";;`,
			"esac",
			`exec "${base}" "$@"`,
			"",
		].join("\n"),
	);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
}

const argsOf = (line: string): string => line.replace(/\tcwd=.*~$/, "");
const cwdOf = (line: string): string | null => /\tcwd=(.*)~$/.exec(line)?.[1] ?? null;

test("br-calls-run-in-repo", async () => {
	const h = await makeHarness();
	installFakeRelease(h);
	// A second registered tracker the caller's process stands in: its ids are not the fixture's.
	const other = join(h.dir, "other-repo");
	mkdirSync(other, { recursive: true });
	h.registerTracker(other, ["other-bead"]);
	const before = process.cwd();
	process.chdir(other);
	try {
		h.mkBead("kit-cwd1", { assignee: "TestSeat" });
		const closed = await h.run("run", RUN_FLAGS(h, "kit-cwd1"));
		expect(closed.data["state"]).toBe("CLOSED");

		h.mkBead("kit-cwd2");
		const blocked = await h.run("run", RUN_FLAGS(h, "kit-cwd2"), { GATE_REPORT_RC: "1" });
		expect(blocked.data["state"]).toBe("BLOCKED:reviewer-gate");
		expect(JSON.parse(await Bun.file(h.beadFile("kit-cwd2")).text())[0].status).toBe("blocked");

		h.mkBead("kit-cwd3", { boxes: [...BUILD_BOXES, LIVE_BOX] });
		const parked = await h.run("run", RUN_FLAGS(h, "kit-cwd3"));
		expect(parked.data["state"]).toBe("PARKED:awaiting-install");
		const tagged = await runFixtureAsync(["git", "-C", h.repo, "tag", "v3.0.0", h.landed], { cwd: h.repo, env: h.env });
		expect(tagged.rc).toBe(0);
		const resumed = await h.run("resume", { "--bead": "kit-cwd3", "--result-dir": h.resultDir }, { INSTALLED_TAG: "v3.0.0" });
		expect(resumed.data["state"]).toBe("CLOSED");
	} finally {
		process.chdir(before);
	}

	const lines = h.calls("br");
	expect(lines.length).toBeGreaterThan(0);
	// Every tracker call of every run ran in the fixture repository, not the caller's tracker.
	expect(lines.filter((line) => cwdOf(line) !== h.repo)).toEqual([]);
	const args = lines.map(argsOf);
	expect(args.some((line) => line.startsWith("br show kit-cwd1 "))).toBe(true);
	expect(args.some((line) => line.startsWith("br comments add kit-cwd1 "))).toBe(true);
	expect(args.some((line) => line.startsWith("br update kit-cwd1 --assignee "))).toBe(true);
	expect(args.some((line) => line.startsWith("br update kit-cwd1 --claim "))).toBe(true);
	expect(args.some((line) => line.startsWith("br gate report "))).toBe(true);
	expect(args.some((line) => line.startsWith("br gate list "))).toBe(true);
	expect(args.some((line) => line.includes("update kit-cwd1 --status in_review"))).toBe(true);
	expect(args.some((line) => line.startsWith("br update kit-cwd2 --status blocked"))).toBe(true);
	expect(args.some((line) => line.startsWith("br update kit-cwd3 --check-acceptance "))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("unreadable-names-cwd", async () => {
	const h = await makeHarness();
	const other = join(h.dir, "other-repo");
	mkdirSync(other, { recursive: true });
	h.registerTracker(other, ["other-bead"]);
	const before = process.cwd();
	process.chdir(other);
	try {
		let caught: unknown;
		try {
			await mod.readBeadFields(h.env, "kit-missing", 10, h.repo);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeDefined();
		expect((caught as { code?: string }).code).toBe("BEAD_UNREADABLE");
		const message = (caught as Error).message;
		expect(message).toContain(h.repo);
		expect(message).toContain("Issue not found: kit-missing");
	} finally {
		process.chdir(before);
	}
});

test("stub-refuses-outside-tracker", async () => {
	const h = await makeHarness();
	h.mkBead("kit-in-repo");
	const br = join(h.bin, "br");
	// No registered tracker at or above this working directory: the real br cannot find a tracker.
	const none = runFixture([br, "show", "kit-in-repo"], { cwd: h.dir, env: h.env });
	expect(none.rc).toBe(3);
	expect(new TextDecoder().decode(none.stderr)).toContain("no beads tracker");
	// A second registered tracker does not own the fixture's id.
	const other = join(h.dir, "other-repo");
	mkdirSync(other, { recursive: true });
	h.registerTracker(other, ["other-bead"]);
	const foreign = runFixture([br, "show", "kit-in-repo"], { cwd: other, env: h.env });
	expect(foreign.rc).toBe(3);
	expect(new TextDecoder().decode(foreign.stderr)).toContain("Issue not found: kit-in-repo");
	// From inside the owning tracker (or a subdirectory) the store at h.beadFile is readable.
	const nested = join(h.repo, "nested");
	mkdirSync(nested, { recursive: true });
	const inside = runFixture([br, "show", "kit-in-repo"], { cwd: nested, env: h.env });
	expect(inside.rc).toBe(0);
	expect(JSON.parse(new TextDecoder().decode(inside.stdout))[0].id).toBe("kit-in-repo");
	// Listed in the tracker but with no row in the store: real br reports not found (rc 1), not rc 3.
	const missing = runFixture([br, "show", "other-bead"], { cwd: other, env: h.env });
	expect(missing.rc).toBe(1);
}, fixtureDeadlineS(60) * 1000);
