import { expect, test } from "bun:test";
import type * as PidLivenessModule from "../../src/pid-liveness.ts";
import type { PsRead } from "../../src/kitlib/proc.ts";

// PIDLIVE1: typed {pid, start} liveness is observation only. Planted negatives prove a reused pid (same pid, other
// start) and a dead creator are never read live, and that neither a live nor a dead reading is authority.
// plant-parent.sh swaps PIDLIVE for the parent copy (absent at the parent commit); a static import cannot.
const { capturePidIdentity, normalizePidIdentity, pidIdentity, pidLivenessIsLive, probePidLiveness } =
	await import(process.env.PIDLIVE ?? "../../src/pid-liveness.ts") as typeof PidLivenessModule;

const PID = 4242;
const START = "Tue Dec 15 17:45:30 2026";
const OTHER_START = "Fri Dec 25 11:07:53 2026";
const listed = (start: string, stat = "S"): PsRead => ({ rc: 0, timed_out: false, stdout: `${stat} ${start}\n` });
const absent: PsRead = { rc: 1, timed_out: false, stdout: "" };

test("PIDLIVE1 captures this process's typed pid plus start identity", () => {
	const identity = capturePidIdentity(process.pid);
	expect(identity).not.toBeNull();
	expect(identity!.pid).toBe(process.pid);
	expect(identity!.start.length).toBeGreaterThan(0);
	expect(identity!).toEqual({ pid: process.pid, start: normalizePidIdentity(identity!).start });

	const observed = probePidLiveness(identity!);
	expect(observed.state).toBe("live");
	expect(observed.live).toBe(true);
	expect(pidLivenessIsLive(observed)).toBe(true);
	// Even a live reading is liveness only; it never grants authority.
	expect(observed.authority).toBe("none");
});

test("PIDLIVE1 planted pid reuse: same pid with a different start is refused", () => {
	// The pid is running (signal 0 would say alive), but the recorded process start is not its own.
	const result = probePidLiveness(pidIdentity(PID, START), { ps: () => listed(OTHER_START) });
	expect(result.state).toBe("reused");
	expect(result.live).toBe(false);
	expect(result.dead).toBe(true);
	expect(pidLivenessIsLive(result)).toBe(false);
	expect(result.authority).toBe("none");

	// Planted-negative switch on the shared classifier: with reuse detection off the same row reads live, so the
	// refusal above rests on comparing starts and not on a pid-only liveness check.
	expect(probePidLiveness(pidIdentity(PID, START), { ps: () => listed(OTHER_START), detectReuse: false }).state).toBe("live");

	// The real process table agrees: this pid runs, but not with an invented start time.
	const wrongStart = probePidLiveness(pidIdentity(process.pid, OTHER_START));
	expect(wrongStart.state).toBe("reused");
	expect(wrongStart.live).toBe(false);
	expect(wrongStart.authority).toBe("none");
});

test("PIDLIVE1 dead and zombie creators are refused as authority", () => {
	// An unallocated max pid is absent from ps and signal 0 returns ESRCH.
	const deadPid = 0x7fffffff;
	const dead = probePidLiveness(pidIdentity(deadPid, START), { ps: () => absent });
	expect(dead.state).toBe("dead");
	expect(dead.live).toBe(false);
	expect(dead.dead).toBe(true);
	expect(pidLivenessIsLive(dead)).toBe(false);
	expect(dead.authority).toBe("none");

	const zombie = probePidLiveness(pidIdentity(PID, START), { ps: () => listed(START, "Z") });
	expect(zombie.state).toBe("zombie");
	expect(zombie.live).toBe(false);
	expect(zombie.dead).toBe(true);
	expect(zombie.authority).toBe("none");

	// A dead creator is not an authorization decision either: the result only reports liveness.
	const deadCreator = probePidLiveness(pidIdentity(PID, START), { ps: () => listed(OTHER_START) });
	expect(deadCreator.live).toBe(false);
	expect(deadCreator.authority).toBe("none");
});

test("PIDLIVE1 unreadable ps stays unknown, never live or dead", () => {
	for (const read of [
		{ rc: null, timed_out: true, stdout: "" },
		{ rc: null, timed_out: false, stdout: "" },
		{ rc: 2, timed_out: false, stdout: "" },
		{ rc: 0, timed_out: false, stdout: "S Tue Dec 15 17:45:30 2026\nS Fri Dec 25 11:07:53 2026\n" },
	] as PsRead[]) {
		const result = probePidLiveness(pidIdentity(PID, START), { ps: () => read });
		expect(result.state).toBe("unknown");
		expect(result.live).toBe(false);
		expect(result.dead).toBe(false);
		expect(result.authority).toBe("none");
	}
});

test("PIDLIVE1 normalizes start whitespace before comparing", () => {
	const spaced = probePidLiveness(pidIdentity(PID, "Tue Dec  15   17:45:30 2026"), { ps: () => listed(START) });
	expect(spaced.identity).toEqual({ pid: PID, start: START });
	expect(spaced.state).toBe("live");
	expect(normalizePidIdentity({ pid: PID, start: "  Tue   Dec 15 17:45:30 2026  " })).toEqual({ pid: PID, start: START });
});

test("PIDLIVE1 refuses malformed identities before probing", () => {
	let probed = 0;
	const seam = { ps: () => { probed += 1; return listed(START); } };
	for (const bad of [
		null, undefined, [], "pid", {},
		{ pid: 0, start: START }, { pid: -1, start: START }, { pid: 1.5, start: START },
		{ pid: NaN, start: START }, { pid: Infinity, start: START }, { pid: "4242", start: START },
		{ pid: 0x80000000, start: START }, { pid: PID, start: "" }, { pid: PID, start: "   " },
		{ pid: PID, start: null }, { pid: PID },
	]) {
		expect(() => probePidLiveness(bad as never, seam), JSON.stringify(bad)).toThrow(TypeError);
		expect(() => normalizePidIdentity(bad), JSON.stringify(bad)).toThrow(TypeError);
	}
	expect(probed).toBe(0);
	for (const badPid of [0, -5, 2.5, NaN, 0x80000000]) {
		expect(() => capturePidIdentity(badPid), String(badPid)).toThrow(TypeError);
	}
});
