/**
 * LIVESTATION1: a bead with a `[live]` box is admitted. Its `[build]` boxes run the pipeline as usual and nothing
 * closes at land: the run parks `PARKED:awaiting-install` with the landed sha. `pipeline resume` replays each live
 * box on the installed CLI only once the installed release's tag contains that sha, and closes through the verifier
 * only when every live box passes. A `[live]` box with no runnable command stays not admissible.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box can point this same test
 * at the parent commit's src/bead-pipeline.ts, where the live bead is refused and the first assertion fails.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

// The house boxes the fake builder satisfies (control red at the parent, green with the builder's src file), plus one live box.
const BUILD_BOXES = [
	"- [ ] [a] [build] first: the acceptance runs: `true` -> rc 0",
	"- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0",
	"- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1",
];
const LIVE_BOX = "- [ ] [d] [live] the installed CLI answers: `omp-kit live-probe` -> rc 0";

/**
 * The fake installed CLI: `--info` reports the release source tag in $INSTALLED_TAG and `live-probe` records that it ran
 * and exits $LIVE_RC; everything else is the harness's existing omp-kit shim.
 */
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

async function tag(h: Harness, name: string, sha: string): Promise<void> {
	const done = await kitRun(["git", "-C", h.repo, "tag", name, sha], { env: h.env, deadline_s: fixtureDeadlineS(30) });
	if (done.rc !== 0) throw new Error(`fixture git tag ${name} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function beadRow(h: Harness, bead: string): { status: string; assignee: string | null } {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string; assignee: string | null }[])[0]!;
}

const RUN_FLAGS = (h: Harness, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});
const RESUME_FLAGS = (h: Harness, bead: string): Record<string, string> => ({ "--bead": bead, "--result-dir": h.resultDir });
const verifyCalls = (h: Harness): string[] => h.calls("kit").filter((line) => /(^| )verify /.test(line));

test("a live bead parks after build, stays parked on an older release, and closes once an installed release contains the landed sha", async () => {
	const h = await makeHarness();
	installFakeRelease(h);
	h.mkBead("kit-live", { boxes: [...BUILD_BOXES, LIVE_BOX] });

	// The build half runs as today and stops short of the close: parked with the landed sha, claim kept, nothing posted.
	const parked = await h.run("run", RUN_FLAGS(h, "kit-live"));
	expect(parked.code).toBe(0);
	expect(parked.data["state"]).toBe("PARKED:awaiting-install");
	expect(parked.data["landed"]).toBe(h.landed);
	expect(verifyCalls(h)).toEqual([]);
	expect(h.calls("live")).toEqual([]);
	expect(h.calls("vb")).toEqual([]);
	expect(h.calls("br").filter((line) => line.includes("comments add")).some((line) => line.includes("PARKED:awaiting-install"))).toBe(true);
	const row = beadRow(h, "kit-live");
	expect(row.status).toBe("in_review");
	expect(row.assignee).toStartWith("TestSeat-builder");
	const afterPark = ledgerOf(h, "kit-live");
	expect(afterPark.state).toBe("PARKED:awaiting-install");
	expect(afterPark.shas.landed).toBe(h.landed);
	expect(Object.fromEntries(afterPark.boxes.map((box) => [box.box, box.disposition]))).toEqual({ a: "satisfied", b: "satisfied", c: "satisfied", d: "unsatisfied" });

	// An installed release that predates the landed sha changes nothing: no live replay, no close.
	await tag(h, "v1.0.0", h.parent);
	const older = await h.run("resume", RESUME_FLAGS(h, "kit-live"), { INSTALLED_TAG: "v1.0.0" });
	expect(older.data["state"]).toBe("PARKED:awaiting-install");
	expect(String(older.data["detail"])).toMatch(/does not contain/);
	expect(h.calls("live")).toEqual([]);
	expect(verifyCalls(h)).toEqual([]);
	expect(ledgerOf(h, "kit-live").state).toBe("PARKED:awaiting-install");

	// An installed release containing it replays the live box on the installed CLI, ticks it, and closes through verify.
	await tag(h, "v1.0.1", h.landed);
	const closed = await h.run("resume", RESUME_FLAGS(h, "kit-live"), { INSTALLED_TAG: "v1.0.1" });
	expect(closed.code).toBe(0);
	expect(closed.data["state"]).toBe("CLOSED");
	expect(h.calls("live")).toEqual(["live-probe"]);
	expect(verifyCalls(h).length).toBe(1);
	expect(h.calls("br").some((line) => line.includes("update kit-live --check-acceptance 4"))).toBe(true);
	const final = ledgerOf(h, "kit-live");
	expect(final.state).toBe("CLOSED");
	for (const box of final.boxes) expect(box.disposition).toBe("satisfied");
	const live = final.evidence.find((record) => record.box === "d");
	expect(live?.command).toBe("omp-kit live-probe");
	expect(live?.replayClass).toBe("driver-replayed");
	expect(live?.outcome).toBe("pass");
}, fixtureDeadlineS(180) * 1000);

test("a live box that fails on the installed CLI blocks the bead and closes nothing", async () => {
	const h = await makeHarness();
	installFakeRelease(h);
	h.mkBead("kit-livefail", { boxes: [...BUILD_BOXES, LIVE_BOX] });
	const parked = await h.run("run", RUN_FLAGS(h, "kit-livefail"));
	expect(parked.data["state"]).toBe("PARKED:awaiting-install");
	await tag(h, "v2.0.0", h.landed);

	const out = await h.run("resume", RESUME_FLAGS(h, "kit-livefail"), { INSTALLED_TAG: "v2.0.0", LIVE_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:live-replay-fail");
	expect(h.calls("live")).toEqual(["live-probe"]);
	expect(verifyCalls(h)).toEqual([]);
	const ledger = ledgerOf(h, "kit-livefail");
	expect(ledger.state).toBe("BLOCKED:live-replay-fail");
	expect(ledger.boxes.find((box) => box.box === "d")?.disposition).toBe("blocked");
	expect(ledger.evidence.find((record) => record.box === "d")?.outcome).toBe("fail");
}, fixtureDeadlineS(180) * 1000);

test("a live box with no runnable command stays not admissible: nothing is claimed or spawned", async () => {
	const h = await makeHarness();
	h.mkBead("kit-livebare", { boxes: [...BUILD_BOXES, "- [ ] [d] [live] after install the next real land gets a stored verdict"] });
	const out = await h.run("run", RUN_FLAGS(h, "kit-livebare"));
	expect(out.data["state"]).toBe("BLOCKED:needs-spec");
	expect(String(out.data["detail"])).toMatch(/no runnable command/);
	expect(h.calls("omp")).toEqual([]);
	expect(beadRow(h, "kit-livebare").assignee).toBeNull();
}, fixtureDeadlineS(60) * 1000);
