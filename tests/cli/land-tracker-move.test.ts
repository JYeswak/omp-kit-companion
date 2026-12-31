// Affected-test source dependencies: src/land.ts, src/bead-pipeline.ts
// LANDSTATUS1 (ompkit-ra4v7): a break-glass land moves its bead's tracker status in code and records a break_glass row the
// pipeline digest counts; the tracker is the pipeline harness's br stub, which enforces the kit's strict policy fixture.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead, scratch, templateBare } from "./private-index-land.helpers.ts";
import { makeHarness } from "../pipeline/harness.ts";
import type { Harness } from "../pipeline/harness.ts";

// The module is runtime-selected: a planted box sets LAND_MODULE to the parent commit's src/land.ts, so this one test file
// runs against either implementation. A static import cannot express that.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

/** `ovnfs new/rm` as a plain git clone, as the sibling exact-parent land tests do. */
function writeOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		'case "$1" in',
		"  new)",
		'    shift; name=""; rev=""',
		'    while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2 ;; --rev) rev="$2"; shift 2 ;; *) shift ;; esac; done',
		'    dest="$OVNFS_COPY_ROOT/$name"',
		'    git clone -q --no-hardlinks "$PWD" "$dest" || exit 1',
		'    git -C "$dest" remote set-url origin "$(git remote get-url origin)" || exit 1',
		'    git -C "$dest" checkout -q --detach "$rev" || exit 1',
		'    printf "%s\\n" "$dest" ;;',
		"  rm)",
		'    rm -rf "$OVNFS_COPY_ROOT/$2" ;;',
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

interface LandFixture {
	bead: string;
	work: string;
	reviewed: string;
	fakeBin: string;
	hold: { agent: string; path: string; exclusive: boolean; remaining_seconds: number }[];
	env: { OVNFS_COPY_ROOT: string };
}

/** A work clone of a bare origin with one reviewed commit carrying `trailers` (default `Bead: <bead>`) built on the origin tip. */
function setup(bead: string, trailers: string[] = [`Bead: ${bead}`]): LandFixture {
	const id = globalThis.fixtureNumber++;
	const bare = join(scratch, `tracker-move-origin-${id}.git`);
	const work = join(scratch, `tracker-move-work-${id}`);
	git(scratch, ["clone", "-q", "--bare", "--no-hardlinks", templateBare, bare]);
	git(scratch, ["clone", "-q", "--no-hardlinks", bare, work]);
	mkdirSync(join(work, ".git", "info"), { recursive: true });
	writeFileSync(join(work, ".git", "info", "exclude"), "/var/agent-tmp/\n", { flag: "a" });
	git(work, ["rm", "-qf", "--ignore-unmatch", "--", "scripts/fresh-gate.sh"]);
	git(work, ["commit", "--allow-empty", "-m", "feat(gate): the parent ships no gate [test]"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	// The working tree's stand-in gate answers GREEN for the candidate ($2).
	mkdirSync(join(work, "scripts"), { recursive: true });
	mkdirSync(join(work, "var", "agent-tmp"), { recursive: true });
	writeFileSync(join(work, "scripts", "fresh-gate.sh"), `#!/bin/sh\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\n`);
	git(work, ["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "reviewed.txt"), "reviewed bytes\n");
	git(work, ["add", "--", "reviewed.txt"]);
	git(work, ["commit", "-m", `feat(land): reviewed exact-parent commit [test]${trailers.length === 0 ? "" : `\n\n${trailers.join("\n")}`}`]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	const fakeBin = join(scratch, `tracker-move-bin-${id}`);
	mkdirSync(fakeBin);
	writeOvnfs(fakeBin);
	const copyRoot = join(scratch, `tracker-move-co-${id}`);
	mkdirSync(copyRoot);
	const hold = [{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	return { bead, work, reviewed, fakeBin, hold, env: { OVNFS_COPY_ROOT: copyRoot } };
}

/** Run landCommand in this process from `cwd` under exactly `env`, restoring cwd and every variable afterwards. */
async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

type Tracker = { beads: string[]; moved: { bead: string; from: string; to: string; via: string[] }[]; unchanged: { bead: string; status: string }[]; refused: { bead: string; detail: string }[]; break_glass: { recorded: number } };

/** Land the fixture's reviewed commit as a break-glass land against the harness tracker and return the whole result. */
async function breakGlassResult(h: Harness, fixture: LandFixture, extra: Record<string, string> = {}) {
	h.registerTracker(fixture.work, [fixture.bead]);
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	env.PIPELINE_BR = join(h.bin, "br");
	Object.assign(env, extra);
	const result = await landIn(fixture.work, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.data.overall).toBe("PUSHED");
	expect(remoteHead(fixture.work)).toBe(fixture.reviewed);
	return result;
}

/** Land the fixture's reviewed commit as a break-glass land against the harness tracker, returning its data. */
async function breakGlassLand(h: Harness, fixture: LandFixture, extra: Record<string, string> = {}) {
	const result = await breakGlassResult(h, fixture, extra);
	return result.data as Record<string, unknown> & { tracker?: Tracker };
}

const statusOf = (h: Harness, bead: string): string => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string }[])[0]?.status ?? "";
const ledgerFile = (work: string): string => join(work, ".git", "omp-kit", "break-glass.jsonl");

test("LANDSTATUS1 a land of a Bead-trailer commit moves an open bead to in_review with a comment naming the sha, and records one break_glass row", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ls1", { status: "open" });
	const fixture = setup("kit-ls1");
	const data = await breakGlassLand(h, fixture);
	expect(data.tracker?.moved).toEqual([{ bead: "kit-ls1", outcome: "moved", from: "open", to: "in_review", via: ["in_progress"] }]);
	expect(data.tracker?.refused).toEqual([]);
	expect(statusOf(h, "kit-ls1")).toBe("in_review");
	const updates = h.calls("br").filter((line) => line.includes("update kit-ls1 --status in_review"));
	expect(updates).toHaveLength(2);
	expect(updates[1]).toContain(`LANDED ${fixture.reviewed.slice(0, 12)}`);
	expect(updates[1]).toContain("--actor DarkFern");
	const rows = readFileSync(ledgerFile(fixture.work), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { bead: string; sha: string; actor: string });
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ bead: "kit-ls1", sha: fixture.reviewed, actor: "DarkFern" });
});

test("LANDBEADTRAILER1 a Bead trailer wins over a tracker Refs trailer, recording only the Bead value", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rt1", { status: "open" });
	const fixture = setup("kit-rt1", ["Bead: kit-rt1", "Refs: kit-rt-other"]);
	h.registerTracker(fixture.work, ["kit-rt-other"]);
	const data = await breakGlassLand(h, fixture);
	expect(data.tracker?.beads).toEqual(["kit-rt1"]);
	expect(data.tracker?.moved).toEqual([{ bead: "kit-rt1", outcome: "moved", from: "open", to: "in_review", via: ["in_progress"] }]);
	const rows = readFileSync(ledgerFile(fixture.work), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { bead: string; sha: string });
	expect(rows).toEqual([expect.objectContaining({ bead: "kit-rt1", sha: fixture.reviewed })]);
});

test("LANDBEADTRAILER1 a Refs trailer naming a tracker id moves that bead and records one break-glass row", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rt2", { status: "open" });
	const fixture = setup("kit-rt2", ["Refs: kit-rt2"]);
	const data = await breakGlassLand(h, fixture);
	expect(data.tracker?.beads).toEqual(["kit-rt2"]);
	expect(data.tracker?.moved).toEqual([{ bead: "kit-rt2", outcome: "moved", from: "open", to: "in_review", via: ["in_progress"] }]);
	expect(statusOf(h, "kit-rt2")).toBe("in_review");
	const rows = readFileSync(ledgerFile(fixture.work), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { bead: string; sha: string });
	expect(rows).toEqual([expect.objectContaining({ bead: "kit-rt2", sha: fixture.reviewed })]);
});

test("LANDBEADTRAILER1 a Refs trailer value that is not a tracker id records no bead and no break-glass row", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rt3", { status: "open" });
	const fixture = setup("kit-rt3", ["Refs: cfs-not-a-tracker-id", "Refs: not a bead id"]);
	const result = await breakGlassResult(h, fixture);
	const data = result.data as Record<string, unknown> & { tracker?: Tracker };
	expect(data.tracker).toBeUndefined();
	expect(statusOf(h, "kit-rt3")).toBe("open");
	expect(existsSync(ledgerFile(fixture.work))).toBe(false);
	const missing = (result.warnings ?? []).filter((line) => line.startsWith("LAND_NO_BEAD_TRAILER"));
	expect(missing).toHaveLength(1);
	expect(missing[0]).toContain(fixture.reviewed);
});

test("LANDBEADTRAILER1 a land whose commit names no bead trailer warns LAND_NO_BEAD_TRAILER naming the sha and still publishes", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rt4", { status: "open" });
	const fixture = setup("kit-rt4", []);
	const result = await breakGlassResult(h, fixture);
	const data = result.data as Record<string, unknown> & { tracker?: Tracker };
	expect(result.data.overall).toBe("PUSHED");
	expect(remoteHead(fixture.work)).toBe(fixture.reviewed);
	expect(data.tracker).toBeUndefined();
	expect(statusOf(h, "kit-rt4")).toBe("open");
	expect(existsSync(ledgerFile(fixture.work))).toBe(false);
	const missing = (result.warnings ?? []).filter((line) => line.startsWith("LAND_NO_BEAD_TRAILER"));
	expect(missing).toHaveLength(1);
	expect(missing[0]).toContain(fixture.reviewed);
});

test("LANDSTATUS1 a rework bead goes straight to in_review, an in_review bead is left alone", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ls2", { status: "rework" });
	const rework = await breakGlassLand(h, setup("kit-ls2"));
	expect(rework.tracker?.moved).toEqual([{ bead: "kit-ls2", outcome: "moved", from: "rework", to: "in_review", via: [] }]);
	expect(statusOf(h, "kit-ls2")).toBe("in_review");
	h.mkBead("kit-ls3", { status: "in_review" });
	const before = h.calls("br").length;
	const settled = await breakGlassLand(h, setup("kit-ls3"));
	expect(settled.tracker?.unchanged).toEqual([{ bead: "kit-ls3", outcome: "unchanged", status: "in_review" }]);
	expect(h.calls("br").slice(before).some((line) => line.startsWith("br update"))).toBe(false);
});

test("LANDSTATUS1 a tracker refusal is reported in data.tracker and never fails the published land", async () => {
	const h = await makeHarness();
	// kit-ls4 is not in the tracker, so `br show` refuses; the land has already published.
	const data = await breakGlassLand(h, setup("kit-ls4"));
	expect(data.tracker?.moved).toEqual([]);
	expect(data.tracker?.refused).toHaveLength(1);
	expect(data.tracker?.refused[0]).toMatchObject({ bead: "kit-ls4", outcome: "refused" });
	expect(data.tracker?.refused[0]?.detail).toContain("br show kit-ls4 failed");
});

test("LANDSTATUS1 the pipeline's own land (OMP_KIT_PIPELINE_LAND=1) neither moves the tracker nor counts as break-glass", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ls5", { status: "open" });
	const fixture = setup("kit-ls5");
	const data = await breakGlassLand(h, fixture, { OMP_KIT_PIPELINE_LAND: "1" });
	expect(data.tracker).toBeUndefined();
	expect(statusOf(h, "kit-ls5")).toBe("open");
	expect(existsSync(ledgerFile(fixture.work))).toBe(false);
});

test("LANDSTATUS1 the pipeline digest counts this week's break-glass lands and per-bead hand tracker writes by other actors", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ls6", { status: "open" });
	// A pipeline run gives the digest a ledger; its status history is read through `br audit log`.
	const ran = await h.run("run", { "--bead": "kit-ls6", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(ran.data["state"]).toBe("CLOSED");
	const ledgerPath = join(h.resultDir, "kit-ls6.json");
	const ledger = JSON.parse(readFileSync(ledgerPath, "utf8")) as { seat: string; labels: { builder: string }; repo: string };
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	const event = (actor: string, to: string) => ({ event_type: "status_changed", actor, old_value: "open", new_value: to });
	writeFileSync(join(h.dir, "audit-log.json"), JSON.stringify({ issue_id: "kit-ls6", events: [event(ledger.seat, "in_review"), event(ledger.labels.builder, "in_progress"), event("josh", "rework"), { event_type: "commented", actor: "josh" }] }));
	writeFileSync(br, `#!/bin/sh\nif [ "$1" = audit ] && [ "$2" = log ]; then cat "${join(h.dir, "audit-log.json")}"; exit 0; fi\nexec "${join(h.bin, "br.base")}" "$@"\n`);
	chmodSync(br, 0o755);
	// One break-glass land in a repository the ledger names.
	h.mkBead("kit-ls7", { status: "open" });
	const fixture = setup("kit-ls7");
	await breakGlassLand(h, fixture);
	writeFileSync(ledgerPath, JSON.stringify({ ...ledger, repo: fixture.work }));
	const digest = await h.run("digest", { "--result-dir": h.resultDir });
	expect(digest.data["break_glass"]).toMatchObject({ window_days: 7, count: 1, rows: [{ bead: "kit-ls7", sha: fixture.reviewed }] });
	expect(digest.data["hand_tracker_writes"]).toEqual({ "kit-ls6": 1 });
	expect(String(digest.data["digest"])).toContain("break-glass lands in the last 7 days: 1 (kit-ls7)");
	expect(String(digest.data["digest"])).toContain("hand_tracker_writes=1");
});
