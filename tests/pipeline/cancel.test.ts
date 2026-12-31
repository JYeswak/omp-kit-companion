/**
 * CANCELADMIT1 (ompkit-76zaf): `pipeline cancel` is the one sanctioned stop for a conveyor run. It signals the run's own
 * recorded driver, the run ends itself CANCELLED:operator with its hold released, its role process groups gone and its
 * claim returned, and no later `pipeline run`, `pipeline resume` or serve tick restarts it. A cancel is final: a driver
 * that keeps going after a cancel stops at its next ledger write. A run killed without a cancel stays resumable.
 *
 * Incident 2026-12-08 21:53Z: a hand kill of a conveyor run missed the driver, which kept the slot; a kill that does reach
 * the driver leaves a BUILDING ledger that resumers treat as a crash and restart.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this test at the parent commit.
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

/** Stateful kit holds (reserve/release per AGENT_NAME); ovnfs `new` waits in a child, recording its pid, while block-ovnfs exists. */
function installFakes(h: Harness): void {
	renameSync(join(h.bin, "omp-kit"), join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.bin, "omp-kit"), `#!/bin/sh
D="${h.dir}"
case "$1" in
	reserve)
		shift
		for a in "$@"; do case "$a" in --*) break;; *) echo "$AGENT_NAME $a" >> "$D/holds.txt";; esac; done
		echo reserve >> "$D/reserve-calls.log"
		exit 0;;
	release)
		if [ -f "$D/holds.txt" ]; then grep -v "^$AGENT_NAME " "$D/holds.txt" > "$D/holds.tmp"; mv "$D/holds.tmp" "$D/holds.txt"; fi
		exit 0;;
esac
exec "$D/bin/omp-kit.base" "$@"
`);
	renameSync(join(h.bin, "ovnfs"), join(h.bin, "ovnfs.base"));
	writeFileSync(join(h.bin, "ovnfs"), `#!/bin/sh
D="${h.dir}"
if [ "$1" = "new" ] && [ -f "$D/block-ovnfs" ]; then
	echo $$ > "$D/role.pid"; touch "$D/ovnfs-blocked"
	while [ -f "$D/block-ovnfs" ]; do sleep 0.1; done
fi
exec "$D/bin/ovnfs.base" "$@"
`);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
	chmodSync(join(h.bin, "ovnfs"), 0o755);
	writeFileSync(join(h.dir, "block-ovnfs"), "");
}

function holdLines(h: Harness): string[] {
	const path = join(h.dir, "holds.txt");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "") : [];
}

function reserveCalls(h: Harness): number {
	const path = join(h.dir, "reserve-calls.log");
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line: string) => line !== "").length : 0;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function trackerOf(h: Harness, bead: string): { status: string; assignee: string | null } {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string; assignee: string | null }[])[0] as { status: string; assignee: string | null };
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** A real `runBeadPipeline` process, waited on until its builder admit blocks inside `ovnfs new` after reserving. */
async function startBlockedRun(h: Harness, bead: string): Promise<{ pid: number; exited: Promise<RunResult> }> {
	const pidFile = join(h.dir, "run.pid");
	rmSync(join(h.dir, "ovnfs-blocked"), { force: true });
	const code = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const m = await import(${JSON.stringify(moduleUrl)});
const r = await m.runBeadPipeline({ bead: ${JSON.stringify(bead)}, repo: ${JSON.stringify(h.repo)}, parent: ${JSON.stringify(h.parent)}, resultDir: ${JSON.stringify(h.resultDir)}, boardChannel: "testchan" });
console.log(JSON.stringify(r));`;
	const exited = kitRun(["bun", "-e", code], { env: h.env, deadline_s: fixtureDeadlineS(90) });
	const deadline = Date.now() + fixtureDeadlineS(30) * 1000;
	while (!existsSync(join(h.dir, "ovnfs-blocked"))) {
		if (Date.now() > deadline) throw new Error("the run never reached its builder checkout");
		// A real child process signals through the filesystem; there is no event to await, so poll briefly.
		await Bun.sleep(50);
	}
	return { pid: safePid(Number(readFileSync(pidFile, "utf8"))), exited };
}

const rerun = (h: Harness, bead: string): Promise<{ code: number; data: Record<string, unknown> }> =>
	h.run("run", { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });

test("pipeline cancel stops a live run for good: CANCELLED:operator, hold and claim released, role process gone, no run, resume or serve tick restarts it", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel1");
	const run = await startBlockedRun(h, "kit-cancel1");
	const rolePid = safePid(Number(readFileSync(join(h.dir, "role.pid"), "utf8")));
	expect(alive(rolePid)).toBe(true);
	expect(holdLines(h).length).toBeGreaterThan(0);
	expect(ledgerOf(h, "kit-cancel1").driver?.pid).toBe(run.pid);

	const out = await h.run("cancel", { "--bead": "kit-cancel1", "--result-dir": h.resultDir, "--reason": "line beads go first" });
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("CANCELLED:operator");
	expect(String(out.data["detail"])).toContain("it exited");
	expect((await run.exited).rc).toBe(143);

	const ledger = ledgerOf(h, "kit-cancel1");
	expect(ledger.state).toBe("CANCELLED:operator");
	expect(ledger.events.some((line) => line.includes("CANCELLED:operator: by TestSeat: line beads go first"))).toBe(true);
	expect(ledger.reservation.released).toBe(true);
	expect(holdLines(h)).toEqual([]);
	expect(alive(rolePid)).toBe(false);
	expect(existsSync(join(h.resultDir, "kit-cancel1.json.cancel"))).toBe(false);
	expect(trackerOf(h, "kit-cancel1")).toMatchObject({ status: "open", assignee: null });

	// Nothing restarts it: a plain run, a resume and a serve tick with the bead ready all reserve nothing.
	rmSync(join(h.dir, "block-ovnfs"));
	const reservesBefore = reserveCalls(h);
	const again = await rerun(h, "kit-cancel1");
	expect(again.data["state"]).toBe("CANCELLED:operator");
	expect(String(again.data["detail"])).toContain("ledger already terminal");
	expect((await h.run("resume", { "--bead": "kit-cancel1", "--result-dir": h.resultDir })).data["state"]).toBe("CANCELLED:operator");
	h.setReady(["kit-cancel1"]);
	await h.run("serve", { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true });
	expect(ledgerOf(h, "kit-cancel1").state).toBe("CANCELLED:operator");
	expect(reserveCalls(h)).toBe(reservesBefore);
	expect(holdLines(h)).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("planted: a run killed with no cancel record stays resumable and closes; a cancel of a dead driver finishes the ledger in place", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel2");
	const killed = await startBlockedRun(h, "kit-cancel2");
	process.kill(safePid(killed.pid), "SIGKILL");
	expect((await killed.exited).rc).toBe(-9);
	expect(ledgerOf(h, "kit-cancel2").state.startsWith("CANCELLED:")).toBe(false);

	// Crash recovery is kept: with no cancel, resume continues the same ledger to CLOSED.
	rmSync(join(h.dir, "block-ovnfs"));
	expect((await h.run("resume", { "--bead": "kit-cancel2", "--result-dir": h.resultDir })).data["state"]).toBe("CLOSED");

	// A dead driver with a cancel: it never acknowledged, so its roles were the reaper's. The cancel refuses until the
	// operator confirms them gone, then ends the ledger and releases the hold and the claim.
	h.mkBead("kit-cancel3");
	writeFileSync(join(h.dir, "block-ovnfs"), "");
	const dead = await startBlockedRun(h, "kit-cancel3");
	process.kill(safePid(dead.pid), "SIGKILL");
	await dead.exited;
	expect(holdLines(h).length).toBeGreaterThan(0);
	// A relative --result-dir resolves from the caller's directory, not from the bead's repo the cleanup runs in.
	const cwd = process.cwd();
	process.chdir(h.dir);
	let out: { code: number; data: Record<string, unknown> };
	try {
		const m = (await import(moduleUrl)) as { pipelineCommand: (request: unknown) => Promise<{ code: number; errors?: { code: string }[] }> };
		const unconfirmed = await m.pipelineCommand(h.request("cancel", { "--bead": "kit-cancel3", "--result-dir": "results", "--reason": "dead run" }));
		expect(unconfirmed.errors?.[0]?.code).toBe("CANCEL_ROLES_UNCONFIRMED");
		expect(holdLines(h).length).toBeGreaterThan(0);
		out = await h.run("cancel", { "--bead": "kit-cancel3", "--result-dir": "results", "--reason": "dead run", "--roles-gone": true });
	} finally {
		process.chdir(cwd);
	}
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("CANCELLED:operator");
	expect(String(out.data["detail"])).toContain("not driving this run");
	expect(holdLines(h)).toEqual([]);
	expect(trackerOf(h, "kit-cancel3")).toMatchObject({ status: "open", assignee: null });
	rmSync(join(h.dir, "block-ovnfs"));
	expect((await rerun(h, "kit-cancel3")).data["state"]).toBe("CANCELLED:operator");
}, fixtureDeadlineS(240) * 1000);

test("a cancel is final: a driver the cancel could not signal stops at its next ledger write instead of finishing the bead", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel5");
	const run = await startBlockedRun(h, "kit-cancel5");
	// The startup gap: the ledger names no driver yet, so the cancel finishes the ledger itself while the real driver is still alive.
	const path = join(h.resultDir, "kit-cancel5.json");
	const ledger = ledgerOf(h, "kit-cancel5");
	delete ledger.driver;
	writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
	const out = await h.run("cancel", { "--bead": "kit-cancel5", "--result-dir": h.resultDir, "--reason": "startup race" });
	expect(out.data["state"]).toBe("CANCELLED:operator");
	expect(alive(run.pid)).toBe(true);

	rmSync(join(h.dir, "block-ovnfs"));
	const exited = await run.exited;
	expect(exited.rc).toBe(0);
	expect(JSON.parse(new TextDecoder().decode(exited.stdout).trim().split("\n").at(-1) ?? "{}")["state"]).toBe("CANCELLED:operator");
	expect(ledgerOf(h, "kit-cancel5").state).toBe("CANCELLED:operator");
	expect(ledgerOf(h, "kit-cancel5").shas.landed).toBeNull();
	// The checkout the driver made after the cancel swept is removed by the driver itself, so none outlives the run.
	const made = h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new") && line.includes("kit-cancel5")).length;
	const removed = h.calls("ovnfs").filter((line) => line.startsWith("ovnfs rm") && line.includes("kit-cancel5")).length;
	expect(made).toBeGreaterThan(0);
	expect(removed).toBe(made);
}, fixtureDeadlineS(180) * 1000);

test("a claim the cancel cannot release keeps the request and exits 2; a second cancel finishes once the claim is free", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel6");
	const dead = await startBlockedRun(h, "kit-cancel6");
	process.kill(safePid(dead.pid), "SIGKILL");
	await dead.exited;
	// Someone else holds the bead now (a rotated builder label, another seat): the cancel must not report success.
	const bead = JSON.parse(readFileSync(h.beadFile("kit-cancel6"), "utf8")) as { status: string; assignee: string | null }[];
	(bead[0] as { status: string; assignee: string | null }).status = "in_progress";
	(bead[0] as { status: string; assignee: string | null }).assignee = "OtherSeat";
	writeFileSync(h.beadFile("kit-cancel6"), JSON.stringify(bead));
	const first = await h.run("cancel", { "--bead": "kit-cancel6", "--result-dir": h.resultDir, "--reason": "held elsewhere", "--roles-gone": true });
	expect(first.code).toBe(2);
	expect(first.data["overall"]).toBe("INCOMPLETE");
	expect(String(first.data["problems"])).toContain("still in_progress under OtherSeat");
	expect(existsSync(join(h.resultDir, "kit-cancel6.json.cancel"))).toBe(true);
	expect(holdLines(h)).toEqual([]);

	(bead[0] as { status: string; assignee: string | null }).status = "open";
	(bead[0] as { status: string; assignee: string | null }).assignee = null;
	writeFileSync(h.beadFile("kit-cancel6"), JSON.stringify(bead));
	const second = await h.run("cancel", { "--bead": "kit-cancel6", "--result-dir": h.resultDir, "--reason": "held elsewhere", "--roles-gone": true });
	expect(second.code).toBe(0);
	expect(second.data["state"]).toBe("CANCELLED:operator");
	expect(existsSync(join(h.resultDir, "kit-cancel6.json.cancel"))).toBe(false);
}, fixtureDeadlineS(180) * 1000);

test("a run or resume of a cancelled ledger never releases its hold; only pipeline cancel does, after the driver is gone", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel7");
	const dead = await startBlockedRun(h, "kit-cancel7");
	process.kill(safePid(dead.pid), "SIGKILL");
	await dead.exited;
	// What a driver's own handler leaves: CANCELLED marked, hold still held, request still present.
	const path = join(h.resultDir, "kit-cancel7.json");
	const ledger = ledgerOf(h, "kit-cancel7");
	ledger.state = "CANCELLED:operator";
	writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
	writeFileSync(`${path}.cancel`, `${JSON.stringify({ reason: "handler marked", by: "TestSeat", attempt: ledger.attempt })}\n`);
	const held = holdLines(h).length;
	expect(held).toBeGreaterThan(0);
	rmSync(join(h.dir, "block-ovnfs"));
	expect((await h.run("resume", { "--bead": "kit-cancel7", "--result-dir": h.resultDir })).data["state"]).toBe("CANCELLED:operator");
	expect((await rerun(h, "kit-cancel7")).data["state"]).toBe("CANCELLED:operator");
	expect(holdLines(h).length).toBe(held);
	const out = await h.run("cancel", { "--bead": "kit-cancel7", "--result-dir": h.resultDir, "--reason": "finish" });
	expect(out.code).toBe(0);
	expect(holdLines(h)).toEqual([]);
	expect(existsSync(`${path}.cancel`)).toBe(false);
}, fixtureDeadlineS(180) * 1000);

test("after a SIGKILLed driver, run and resume stop at the pending cancel, and the cancel releases only once the roles are confirmed gone", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel8");
	const dead = await startBlockedRun(h, "kit-cancel8");
	process.kill(safePid(dead.pid), "SIGKILL");
	await dead.exited;
	// What a cancel leaves after it had to SIGKILL a driver whose handler never ran: a live-state ledger and a killed request.
	const path = join(h.resultDir, "kit-cancel8.json");
	const attempt = ledgerOf(h, "kit-cancel8").attempt;
	writeFileSync(`${path}.cancel`, `${JSON.stringify({ reason: "stuck", by: "TestSeat", attempt, killed: true })}\n`);
	const held = holdLines(h).length;
	rmSync(join(h.dir, "block-ovnfs"));
	const resumed = await h.run("resume", { "--bead": "kit-cancel8", "--result-dir": h.resultDir });
	expect(resumed.data["state"]).not.toBe("CLOSED");
	expect(String(resumed.data["detail"])).toContain("a cancel is pending");
	expect((await rerun(h, "kit-cancel8")).data["state"]).not.toBe("CLOSED");
	expect(holdLines(h).length).toBe(held);

	const m = (await import(moduleUrl)) as { pipelineCommand: (request: unknown) => Promise<{ code: number; errors?: { code: string }[] }> };
	const unconfirmed = await m.pipelineCommand(h.request("cancel", { "--bead": "kit-cancel8", "--result-dir": h.resultDir, "--reason": "stuck" }));
	expect(unconfirmed.errors?.[0]?.code).toBe("CANCEL_ROLES_UNCONFIRMED");
	expect(holdLines(h).length).toBe(held);
	const confirmed = await h.run("cancel", { "--bead": "kit-cancel8", "--result-dir": h.resultDir, "--reason": "stuck", "--roles-gone": true });
	expect(confirmed.code).toBe(0);
	expect(confirmed.data["state"]).toBe("CANCELLED:operator");
	expect(holdLines(h)).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("serve never spends a slot on a deferred ledger whose cancel is pending; the other ready bead starts", async () => {
	const h = await makeHarness();
	installFakes(h);
	h.mkBead("kit-cancel9");
	h.mkBead("kit-cancel10");
	const diskWait = { PIPELINE_DISK_NEED_BYTES: "1024", PIPELINE_FAKE_FREE_BYTES: "0" };
	const deferred = await h.run("run", { "--bead": "kit-cancel9", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" }, diskWait);
	expect(deferred.data["state"]).toBe("DEFERRED:admit:disk");
	const path = join(h.resultDir, "kit-cancel9.json");
	writeFileSync(`${path}.cancel`, `${JSON.stringify({ reason: "line first", by: "TestSeat", attempt: ledgerOf(h, "kit-cancel9").attempt })}\n`);
	h.setReady(["kit-cancel9", "kit-cancel10"]);
	rmSync(join(h.dir, "block-ovnfs"), { force: true });
	await h.run("serve", { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "1" });
	expect(ledgerOf(h, "kit-cancel10").state).toBe("CLOSED");
	expect(ledgerOf(h, "kit-cancel9").state).toBe("DEFERRED:admit:disk");
}, fixtureDeadlineS(180) * 1000);

test("pipeline cancel refuses without a reason, for a missing ledger, and for a terminal one, naming each and changing nothing", async () => {
	const h = await makeHarness();
	h.mkBead("kit-cancel4");
	expect((await rerun(h, "kit-cancel4")).data["state"]).toBe("CLOSED");
	const before = readFileSync(join(h.resultDir, "kit-cancel4.json"), "utf8");
	// The module's own command entry, so the refusal codes (which h.run drops) are visible.
	const m = (await import(moduleUrl)) as { pipelineCommand: (request: unknown) => Promise<{ code: number; errors?: { code: string }[] }> };
	const codeOf = async (flags: Record<string, string>): Promise<string | undefined> => (await m.pipelineCommand(h.request("cancel", flags))).errors?.[0]?.code;
	expect(await codeOf({ "--bead": "kit-cancel4", "--result-dir": h.resultDir })).toBe("MISSING_FLAG");
	expect(await codeOf({ "--bead": "kit-none", "--result-dir": h.resultDir, "--reason": "x" })).toBe("CANCEL_NOT_FOUND");
	expect(await codeOf({ "--bead": "kit-cancel4", "--result-dir": h.resultDir, "--reason": "x" })).toBe("ALREADY_TERMINAL");
	expect(readFileSync(join(h.resultDir, "kit-cancel4.json"), "utf8")).toBe(before);
	expect(existsSync(join(h.resultDir, "kit-cancel4.json.cancel"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);
