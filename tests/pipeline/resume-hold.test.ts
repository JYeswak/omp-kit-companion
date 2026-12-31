/**
 * RESUMEHOLD1 (ompkit-z0cux): a SIGTERM'd build releases its hold; `pipeline resume` must re-reserve
 * every owned path under the ledger's holder before any role starts, or end BLOCKED:reservation
 * without spawning a role. Resuming twice leaves exactly one hold per owned path, and a resume that
 * reaches a new rework round holds exactly once under the new round label.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same
 * test at the parent commit's src/bead-pipeline.ts, where resume never re-reserves a released hold.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { safePid } from "../../src/kitlib/proc.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const moduleSpec = process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts";
const moduleUrl = new URL(moduleSpec, import.meta.url).href;

interface Snapshot {
	label: string;
	holds: string[];
	state: string;
	released: boolean;
	holder: string;
	paths: string[];
}

/** Stateful, per-holder holds: reserve is idempotent for its holder and refuses a path another holder owns; release drops only its own lines. */
function installFakes(h: Harness, bead: string): void {
	renameSync(join(h.bin, "omp-kit"), join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.bin, "omp-kit"), `#!/bin/sh
D="${h.dir}"
case "$1" in
	reserve)
		shift
		paths=""
		for a in "$@"; do case "$a" in --*) break;; *) paths="$paths $a";; esac; done
		conflict=0
		for p in $paths; do
			if [ -f "$D/holds.txt" ] && awk -v p="$p" -v me="$AGENT_NAME" '$2 == p && $1 != me { bad = 1 } END { exit !bad }' "$D/holds.txt"; then
				echo "RESERVATION_CONFLICT $p held by another holder" >&2
				conflict=1
			fi
		done
		if [ "$conflict" != "0" ]; then exit 1; fi
		for p in $paths; do
			if ! grep -qxF "$AGENT_NAME $p" "$D/holds.txt" 2>/dev/null; then echo "$AGENT_NAME $p" >> "$D/holds.txt"; fi
		done
		echo "reserve $AGENT_NAME$(printf ' %s' $paths)" >> "$D/hold-events.log"
		exit 0;;
	release)
		if [ -f "$D/holds.txt" ]; then awk -v me="$AGENT_NAME" '$1 != me' "$D/holds.txt" > "$D/holds.tmp"; mv "$D/holds.tmp" "$D/holds.txt"; fi
		echo "release $AGENT_NAME" >> "$D/hold-events.log"
		exit 0;;
esac
exec "$D/bin/omp-kit.base" "$@"
`);
	chmodSync(join(h.bin, "omp-kit"), 0o755);

	renameSync(join(h.bin, "omp"), join(h.bin, "omp.base"));
	writeFileSync(join(h.bin, "omp"), `#!/bin/sh
D="${h.dir}"
R="${h.resultDir}"
label=""
prev=""
for a in "$@"; do
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done
case "$label" in
	TestSeat-*) echo "role-start $label" >> "$D/hold-events.log";;
esac
case "$label" in
	*-builder-*)
		python3 - "$D" "$label" "$R" "${bead}" <<'PY'
import json, os, sys
D, label, result_dir, bead = sys.argv[1:5]
holds = open(os.path.join(D, "holds.txt")).read().splitlines() if os.path.exists(os.path.join(D, "holds.txt")) else []
ledger = json.load(open(os.path.join(result_dir, bead + ".json")))
snap = {
    "label": label,
    "holds": holds,
    "state": ledger["state"],
    "released": ledger["reservation"]["released"],
    "holder": ledger["reservation"]["holder"],
    "paths": ledger["reservation"]["paths"],
}
with open(os.path.join(D, "builder-snapshots.jsonl"), "a") as out:
    out.write(json.dumps(snap) + "\\n")
PY
		if [ -f "$D/block-builder" ]; then
			python3 - "$D" <<'PY'
import os, sys, time
D = sys.argv[1]
open(os.path.join(D, "builder-blocked"), "w").close()
open(os.path.join(D, "builder.pid"), "w").write(str(os.getpid()))
while os.path.exists(os.path.join(D, "block-builder")):
    time.sleep(0.02)
PY
			[ $? -eq 0 ] || exit 143
		fi;;
esac
exec "$D/bin/omp.base" "$@"
`);
	chmodSync(join(h.bin, "omp"), 0o755);
}

function holdLines(h: Harness): string[] {
	const path = join(h.dir, "holds.txt");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "") : [];
}

function events(h: Harness): string[] {
	const path = join(h.dir, "hold-events.log");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "") : [];
}

function snapshots(h: Harness): Snapshot[] {
	const path = join(h.dir, "builder-snapshots.jsonl");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "").map((line) => JSON.parse(line) as Snapshot) : [];
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

// Exception: these polls wait on a real out-of-process driver (signal delivery, child exit, file markers) that fake timers cannot advance.
async function waitUntil(what: string, check: () => boolean, seconds = fixtureDeadlineS(30)): Promise<void> {
	const deadline = Date.now() + seconds * 1000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(25);
	}
}

function stopBlockedBuilder(h: Harness): void {
	const pidFile = join(h.dir, "builder.pid");
	if (!existsSync(pidFile)) return;
	try {
		process.kill(safePid(Number(readFileSync(pidFile, "utf8"))), "SIGKILL");
	} catch {
		/* the blocked builder already exited */
	}
	rmSync(pidFile, { force: true });
}

/** A real driver process calling the module's run or resume entrypoint, with the pid it records before any station starts. */
async function startDriver(h: Harness, bead: string, mode: "run" | "resume"): Promise<{ pid: number; exited: Promise<RunResult> }> {
	const pidFile = join(h.dir, "run.pid");
	rmSync(pidFile, { force: true });
	const resume = `
const req = {
	command: { name: "pipeline", description: "", usage: "", example: "", flags: [], subcommands: [], runnable: true },
	flags: new Map([["--bead", ${JSON.stringify(bead)}], ["--result-dir", ${JSON.stringify(h.resultDir)}], ["--board-channel", "testchan"]]),
	argument: "resume", json: true, robot: false,
};
const out = await m.pipelineCommand(req);
console.log(JSON.stringify(out.data));`;
	const run = `
const r = await m.runBeadPipeline({ bead: ${JSON.stringify(bead)}, repo: ${JSON.stringify(h.repo)}, parent: ${JSON.stringify(h.parent)}, resultDir: ${JSON.stringify(h.resultDir)}, boardChannel: "testchan" });
console.log(JSON.stringify(r));`;
	const code = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const m = await import(${JSON.stringify(moduleUrl)});${mode === "run" ? run : resume}`;
	const exited = kitRun(["bun", "-e", code], { env: { ...h.env, PIPELINE_DIAGNOSTIC: "1" }, deadline_s: fixtureDeadlineS(90) });
	await waitUntil("driver pid", () => existsSync(pidFile));
	return { pid: safePid(Number(readFileSync(pidFile, "utf8"))), exited };
}

/** Run a real build, block its builder spawn, SIGTERM the driver so it releases its hold, and leave the resumable ledger. */
async function interruptMidBuild(h: Harness, bead: string): Promise<PipelineLedger> {
	h.mkBead(bead);
	installFakes(h, bead);
	writeFileSync(join(h.dir, "block-builder"), "");
	const run = await startDriver(h, bead, "run");
	await waitUntil("builder spawn", () => existsSync(join(h.dir, "builder-blocked")));
	const before = ledgerOf(h, bead);
	expect(before.state).toBe("BUILDING");
	expect(before.reservation.released).toBe(false);
	process.kill(safePid(run.pid), "SIGTERM");
	expect((await run.exited).rc).toBe(143);
	await waitUntil("interrupted ledger", () => {
		try {
			const now = ledgerOf(h, bead);
			return now.state.startsWith("DEFERRED:") && now.reservation.released;
		} catch {
			return false;
		}
	});
	const held = ledgerOf(h, bead);
	expect(held.state).toBe("DEFERRED:build-interrupted");
	expect(held.reservation.released).toBe(true);
	expect(holdLines(h)).toEqual([]);
	stopBlockedBuilder(h);
	rmSync(join(h.dir, "block-builder"), { force: true });
	rmSync(join(h.dir, "builder-blocked"), { force: true });
	// The measured ledger is BUILDING with its hold released; the planted builder intent is dropped so the replayed
	// builder round starts cleanly (the interrupted role wrote no result to recover).
	rmSync(join(h.resultDir, `${bead}.json.intents.jsonl`), { force: true });
	held.state = "BUILDING";
	delete held.deferredFrom;
	delete held.deferredSince;
	delete held.deferredTicks;
	delete held.deferredCodeTicks;
	writeFileSync(join(h.resultDir, `${bead}.json`), JSON.stringify(held));
	return held;
}

test("ResumeReserves: resuming a BUILDING ledger whose hold was released re-reserves every owned path before the builder starts", async () => {
	const h = await makeHarness();
	const bead = "kit-rh1";
	const held = await interruptMidBuild(h, bead);
	const owned = held.reservation.paths;
	const holder = held.reservation.holder;
	expect(owned.length).toBeGreaterThan(0);

	const resumed = await h.run("resume", { "--bead": bead, "--result-dir": h.resultDir });
	expect(resumed.code).toBe(0);
	expect(resumed.data["state"]).toBe("CLOSED");

	const snaps = snapshots(h);
	expect(snaps.length).toBe(2);
	const snap = snaps[1]!;
	expect(snap.released).toBe(false);
	expect(snap.holder).toBe(holder);
	expect(snap.holds).toEqual(owned.map((path) => `${holder} ${path}`));

	const log = events(h);
	const releaseAt = log.findIndex((line) => line === `release ${holder}`);
	expect(releaseAt).toBeGreaterThanOrEqual(0);
	const reserveAt = log.findIndex((line, index) => index > releaseAt && line.startsWith(`reserve ${holder} `));
	const roleAt = log.findIndex((line, index) => index > releaseAt && line === `role-start ${holder}`);
	expect(reserveAt).toBeGreaterThan(releaseAt);
	expect(roleAt).toBeGreaterThan(reserveAt);
	expect(holdLines(h)).toEqual([]);
}, fixtureDeadlineS(240) * 1000);

test("ResumeRefusesHeldPath: resuming when another holder owns one owned path ends BLOCKED:reservation and starts no role", async () => {
	const h = await makeHarness();
	const bead = "kit-rh2";
	const held = await interruptMidBuild(h, bead);
	const owned = held.reservation.paths;
	expect(owned.length).toBeGreaterThan(0);
	const taken = owned[0]!;
	writeFileSync(join(h.dir, "holds.txt"), `OtherSeat ${taken}\n`);
	const beforeSnaps = snapshots(h).length;
	const beforeEvents = events(h).length;

	const resumed = await h.run("resume", { "--bead": bead, "--result-dir": h.resultDir });
	expect(resumed.code).toBe(0);
	expect(resumed.data["state"]).toBe("BLOCKED:reservation");
	const after = ledgerOf(h, bead);
	expect(after.state).toBe("BLOCKED:reservation");
	expect(after.reservation.released).toBe(true);
	expect(holdLines(h)).toEqual([`OtherSeat ${taken}`]);
	expect(snapshots(h).length).toBe(beforeSnaps);
	expect(events(h).slice(beforeEvents).some((line) => line.startsWith("role-start "))).toBe(false);
}, fixtureDeadlineS(240) * 1000);

test("ResumeIdempotent: resuming twice leaves exactly one hold per owned path", async () => {
	const h = await makeHarness();
	const bead = "kit-rh3";
	const held = await interruptMidBuild(h, bead);
	const owned = held.reservation.paths;
	const holder = held.reservation.holder;
	expect(owned.length).toBeGreaterThan(0);

	// First resume re-reserves, then is SIGKILLed mid-build before any release.
	writeFileSync(join(h.dir, "block-builder"), "");
	rmSync(join(h.dir, "builder-blocked"), { force: true });
	rmSync(join(h.dir, "builder.pid"), { force: true });
	const first = await startDriver(h, bead, "resume");
	await waitUntil("first resume builder", () => existsSync(join(h.dir, "builder-blocked")));
	expect(holdLines(h)).toEqual(owned.map((path) => `${holder} ${path}`));
	expect(ledgerOf(h, bead).reservation.released).toBe(false);
	process.kill(safePid(first.pid), "SIGKILL");
	expect((await first.exited).rc).toBe(-9);
	stopBlockedBuilder(h);
	rmSync(join(h.dir, "block-builder"), { force: true });
	rmSync(join(h.dir, "builder-blocked"), { force: true });
	rmSync(join(h.resultDir, `${bead}.json.intents.jsonl`), { force: true });

	// Second resume: the first resume's hold is still the only hold; build to CLOSED.
	const resumed = await h.run("resume", { "--bead": bead, "--result-dir": h.resultDir });
	expect(resumed.code).toBe(0);
	expect(resumed.data["state"]).toBe("CLOSED");
	const snaps = snapshots(h);
	const snap = snaps[snaps.length - 1]!;
	expect(snap.released).toBe(false);
	expect(snap.holds).toEqual(owned.map((path) => `${holder} ${path}`));
	expect(snap.holds.length).toBe(owned.length);
	expect(holdLines(h)).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

test("ResumeReworkRound: resuming into a new rework round holds exactly once under the new round label", async () => {
	const h = await makeHarness();
	const bead = "kit-rh4";
	const held = await interruptMidBuild(h, bead);
	const owned = held.reservation.paths;
	const holder = held.reservation.holder;
	expect(owned.length).toBeGreaterThan(0);

	const resumed = await h.run("resume", { "--bead": bead, "--result-dir": h.resultDir }, { OMP_REVIEWER_VERDICTS: "REWORK,APPROVE" });
	expect(resumed.code).toBe(0);
	expect(resumed.data["state"]).toBe("CLOSED");
	const snaps = snapshots(h);
	expect(snaps.length).toBe(3);
	const nextLabel = `${holder}-r1`;
	const snap = snaps[2]!;
	expect(snap.label).toBe(nextLabel);
	expect(snap.holder).toBe(nextLabel);
	expect(snap.released).toBe(false);
	expect(snap.holds).toEqual(owned.map((path) => `${nextLabel} ${path}`));
	expect(snap.holds.length).toBe(owned.length);
	expect(holdLines(h)).toEqual([]);
}, fixtureDeadlineS(300) * 1000);
