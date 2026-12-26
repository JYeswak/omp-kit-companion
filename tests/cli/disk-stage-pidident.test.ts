import { expect, test } from "bun:test";
import type * as DiskStage from "../../src/disk-stage.ts";
import { probeIncarnationSync, type Incarnation, type Probe, type ProbeState, type PsRead } from "../../src/kitlib/proc.ts";

// DISKPID1: the disk stage signals the top writer only when the pid in its `.owner` file still runs with
// the start time written beside it. No test here starts or signals a process: the process table is a fake
// `ps` read handed to the kit's own classifier.
// The module under test comes from DISK_STAGE_MODULE when scripts/plant-parent.sh sets it; a static import
// would always test this tree.
const stage: typeof DiskStage = await import(process.env.DISK_STAGE_MODULE ?? "../../src/disk-stage.ts");

const RECORDED = "Tue Dec 15 17:45:30 2026";
const OTHER = "Fri Dec 25 11:07:53 2026";
const PID = 4242;
const listed = (start: string, stat = "S"): PsRead => ({ rc: 0, timed_out: false, stdout: `${stat}    ${start}\n` });
const probeWith = (read: PsRead, seam: { detectReuse?: boolean } = {}) => (recorded: Incarnation): Probe => probeIncarnationSync(recorded, { ps: () => read, ...seam });
const state = (value: ProbeState) => (recorded: Incarnation): Probe => ({ state: value, evidence: { pid: recorded.pid, recorded_start: recorded.start, observed_start: null, stat: null, signal0: null, reason: "test" } });

test("DISKPID1.decision the writer is signalled only while its pid runs with the recorded start time", () => {
	// Control: the same process the owner file names. Extra spaces in the day field compare equal.
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith(listed(RECORDED)))).toEqual({ signal: true, reason: "live-same-start" });
	expect(stage.interruptDecision({ pid: PID, start: "Tue Dec 15  17:45:30 2026" }, probeWith(listed(RECORDED)))).toEqual({ signal: true, reason: "live-same-start" });
	// The number was given to another process since: the case measured on this machine (3 of 963 owner files).
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith(listed(OTHER)))).toEqual({ signal: false, reason: "not-the-writer:reused" });
	// Exited and not collected: a signal reaches nothing that writes.
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith(listed(RECORDED, "Z")))).toEqual({ signal: false, reason: "not-the-writer:zombie" });
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, state("dead"))).toEqual({ signal: false, reason: "not-the-writer:dead" });
	// ps could not be read: unknown is never taken for the writer.
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith({ rc: null, timed_out: false, stdout: "" }))).toEqual({ signal: false, reason: "not-the-writer:unknown" });
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith({ rc: 0, timed_out: true, stdout: "" }))).toEqual({ signal: false, reason: "not-the-writer:unknown" });
});

test("DISKPID1.decision an owner file without a start time, or with no usable pid, never leads to a signal", () => {
	const live = probeWith(listed(RECORDED));
	// The form `pid=N` plus `created=` (no process_start) cannot tell the writer from a later holder of N.
	expect(stage.interruptDecision({ pid: PID, start: null }, live)).toEqual({ signal: false, reason: "no-recorded-start" });
	expect(stage.interruptDecision({ pid: PID, start: "   " }, live)).toEqual({ signal: false, reason: "no-recorded-start" });
	// kill(-1) signals every process the user may signal; kill(0) the caller's own group. Neither is ever a writer.
	for (const pid of [null, 1, 0, -1, -PID, 1.5, Number.NaN, process.pid]) {
		expect(stage.interruptDecision({ pid, start: RECORDED }, live)).toEqual({ signal: false, reason: "no-usable-pid" });
	}
	// A probe that throws is a failed observation, not a yes.
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, () => { throw new Error("ps unavailable"); })).toEqual({ signal: false, reason: "identity-probe-failed" });
});

test("DISKPID1.planted with reuse detection switched off the same decision signals the stranger", () => {
	// The kit's classifier has a planted-negative switch. With it off, a pid that runs with ANOTHER start time
	// is taken for the writer, which is the old behaviour (any running pid was signalled). The decision above
	// therefore rests on the start-time comparison and on nothing else.
	const stranger = listed(OTHER);
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith(stranger, { detectReuse: false }))).toEqual({ signal: true, reason: "live-same-start" });
	expect(stage.interruptDecision({ pid: PID, start: RECORDED }, probeWith(stranger))).toEqual({ signal: false, reason: "not-the-writer:reused" });
});
