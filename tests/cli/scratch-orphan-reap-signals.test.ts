// Runtime coverage: src/scratch.ts, src/kitlib/proc.ts, src/kitlib/lock.ts, src/kitlib/run.ts, src/kitlib/tmp.ts
import { expect, test } from "bun:test";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyScratch, defaultRunner, killOrphan } from "../../src/scratch.ts";
import { isDead, probeIncarnationSync } from "../../src/kitlib/proc.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { eligible, repo, runtimeFixture, scratchModule, supported } from "./scratch-orphan-reap.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// lsof -Fn emits one `n<path>` record per descriptor. For a file with several
// hard links the kernel name cache picks which link name it reports, so the
// precondition is "names one of the inode's links", exactly, never a prefix.
function lsofNameIsOneOf(stdout: string, names: readonly string[]): boolean {
	return stdout.split("\n").some(row => row.startsWith("n") && names.includes(row.slice(1)));
}

test("LSOFNAME1: an lsof name record for either hard link of the same inode satisfies the precondition", () => {
	const inside = "/var/folders/xx/T/hardlink-competitor.47527/same-inode";
	const outside = "/var/folders/xx/T/home/outside-link";
	expect(lsofNameIsOneOf(`p47527\nf9\nn${inside}\n`, [outside, inside])).toBe(true);
	expect(lsofNameIsOneOf(`p47527\nf9\nn${outside}\n`, [outside, inside])).toBe(true);
	expect(lsofNameIsOneOf("p47527\nf9\nn/var/folders/xx/T/unrelated\n", [outside, inside])).toBe(false);
	expect(lsofNameIsOneOf(`p47527\nf9\nn${inside}-extra\n`, [outside, inside])).toBe(false);
});

test.skipIf(!supported)("ownership metadata changed after real TERM vetoes escalation to KILL", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("kill-race", { ignoreTerm: true });
		const proof = eligible(child, fixture);
		const signals: string[] = [];
		const result = killOrphan(proof, { ...fixture.deps, kill: (pid, signal) => {
			signals.push(signal);
			process.kill(pid, signal);
			if (signal === "SIGTERM") writeFileSync(join(child.dir, ".users"), "metadata became unknown", { mode: 0o600 });
			return true;
		} });
		expect(result).toMatchObject({ ok: false, status: "preserved", reason: "registered-user-live-or-unknown" });
		expect(signals).toEqual(["SIGTERM"]);
		expect(probeIncarnationSync(child).state).toBe("live");
	});
}, 60000);

test.skipIf(!supported)("unchanged abandoned interpreter ignoring TERM is revalidated and actually exits after KILL", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("kill-positive", { ignoreTerm: true });
		const result = killOrphan(eligible(child, fixture), fixture.deps);
		expect(result).toMatchObject({ pid: child.pid, start: child.start, path: child.dir, ok: true, status: "terminated" });
		expect(isDead(probeIncarnationSync(child))).toBe(true);
	});
}, 60000);

test.skipIf(!supported)("complete directory-user evidence arriving after three seconds can still authorize the real interpreter proof", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("loaded-directory-probe", { inline: true });
		const realRunner = fixture.deps.run;
		let delayed = false;
		fixture.deps.run = (args, options) => {
			if (args[0] !== "lsof" || options?.readStdoutFile === undefined) return realRunner(args, options);
			// Assert this exact slow-probe mutation was exercised. Python remains
			// the single bounded leaf until it execs native lsof.
			delayed = true;
			return defaultRunner(["python3", "-c", "import os,sys,time; time.sleep(3.1); os.execvp(sys.argv[1], sys.argv[1:])", ...args], options);
		};
		expect(eligible(child, fixture).pid).toBe(child.pid);
		expect(delayed).toBe(true);
	});
}, 60000);

test.skipIf(!supported)("Unicode scratch paths retain their real open-FD veto while ps keeps stable identity dates", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("unicode-owned", { inline: true });
		const descriptor = openSync(join(child.dir, "linkage.data"), "r");
		try {
			const result = applyScratch(fixture.home, fixture.deps);
			expect(existsSync(child.dir)).toBe(true);
			expect(probeIncarnationSync(child).state).toBe("live");
			expect(result.killed.some(row => row.pid === child.pid)).toBe(false);
			expect(result.orphanDecisions.find(row => row.pid === child.pid)).toMatchObject({
				status: "preserved", reason: "other-process-using-scratch",
			});
		} finally { closeSync(descriptor); }
	}, true);
}, 90000);

test.skipIf(!supported)("FIFO ownership metadata refuses promptly and a regular absent-users control remains eligible", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("fifo-users", { inline: true });
		const fifo = join(child.dir, ".users");
		const made = await run(["mkfifo", fifo], { deadline_s: 30, max_output_bytes: 4096 });
		expect(made.rc).toBe(0);
		const program = `
import { inspectScratchOrphan, listProcesses, defaultRunner, defaultLiveness } from ${JSON.stringify(scratchModule)};
const proc = listProcesses(defaultRunner).find(row => row.pid === ${child.pid});
if (proc === undefined) throw new Error("owned interpreter vanished");
const decision = inspectScratchOrphan(proc, ${JSON.stringify(fixture.home)}, {
  run: defaultRunner, liveness: defaultLiveness(), systemTempBases: [] });
console.log(JSON.stringify({ status: decision.status, reason: decision.reason }));
`;
		const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const refused = await run([process.execPath, "-e", program], { cwd: repo, env, deadline_s: 30, max_output_bytes: 8192 });
		expect(refused.timed_out).toBe(false);
		expect(refused.rc, new TextDecoder().decode(refused.stderr)).toBe(0);
		expect(JSON.parse(new TextDecoder().decode(refused.stdout))).toEqual({
			status: "refused", reason: "owner-or-users-metadata-unproven",
		});
		expect(probeIncarnationSync(child).state).toBe("live");
		unlinkSync(fifo);
		expect(eligible(child, fixture).pid).toBe(child.pid);
	});
}, 90000);

test.skipIf(!supported)("slow lsof past the base probe timeout still refuses fifo ownership metadata", async () => {
	await runtimeFixture(async fixture => {
		// Pin the host-load factor (not the host): the orphan probes earn 4x their base 3 s
		// budget, so a 5 s lsof delay that would time out an unscaled probe still refuses
		// for the fifo reason. Restore the seam so no other test reads it.
		const savedOverride = process.env.OMP_KIT_LOAD_OVERRIDE;
		process.env.OMP_KIT_LOAD_OVERRIDE = "32/32";
		try {
			const child = await fixture.launch("slow-lsof-fifo", { inline: true });
			const fifo = join(child.dir, ".users");
			const made = await run(["mkfifo", fifo], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 4096 });
			expect(made.rc).toBe(0);
			const program = `
import { inspectScratchOrphan, listProcesses, defaultRunner, defaultLiveness } from ${JSON.stringify(scratchModule)};
import { execFileSync } from "node:child_process";
const slowLsof = (args, opts) => {
	if (args[0] === "lsof") execFileSync("/bin/sleep", ["5"], { stdio: "ignore" });
	return defaultRunner(args, opts);
};
const proc = listProcesses(slowLsof).find(row => row.pid === ${child.pid});
if (proc === undefined) throw new Error("owned interpreter vanished");
const decision = inspectScratchOrphan(proc, ${JSON.stringify(fixture.home)}, {
	run: slowLsof, liveness: defaultLiveness(), systemTempBases: [] });
console.log(JSON.stringify({ status: decision.status, reason: decision.reason }));
`;
			const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
			const refused = await run([process.execPath, "-e", program], { cwd: repo, env, deadline_s: fixtureDeadlineS(60), max_output_bytes: 8192 });
			expect(refused.timed_out).toBe(false);
			expect(refused.rc, new TextDecoder().decode(refused.stderr)).toBe(0);
			expect(JSON.parse(new TextDecoder().decode(refused.stdout))).toEqual({
				status: "refused", reason: "owner-or-users-metadata-unproven",
			});
			expect(probeIncarnationSync(child).state).toBe("live");
		} finally {
			if (savedOverride === undefined) delete process.env.OMP_KIT_LOAD_OVERRIDE;
			else process.env.OMP_KIT_LOAD_OVERRIDE = savedOverride;
		}
	});
}, fixtureDeadlineS(120) * 1000);

test.skipIf(!supported)("LSOFLOAD1: incomplete scoped evidence and a reused discovery PID cannot signal", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("scoped-orphan-refusals", { inline: true });
		const native = fixture.deps.run;
		for (const failure of ["scope incomplete", "incarnation changed", "signal-time scope incomplete"]) {
			let scopedCalls = 0;
			const signals: number[] = [];
			const result = applyScratch(fixture.home, { ...fixture.deps, cursorStore: null,
				kill: pid => { signals.push(pid); return false; },
				run: (argv, opts) => {
					if (argv.join(" ") === "lsof -nP -Fn")
						return { code: null, stdout: "", stderr: "", truncated: true };
					if (failure === "incarnation changed" && argv.includes("pid=,ppid=,lstart="))
						return { code: 0, stdout: `${child.pid} 1 ${child.start.slice(0, -4)}2000\n`, stderr: "" };
					if (argv[0] === "lsof" && opts?.readStdoutFile !== undefined) {
						scopedCalls++;
						if (failure === "scope incomplete" || (failure === "signal-time scope incomplete" && scopedCalls === 3))
							return { code: 1, stdout: `p${child.pid}\0\n`, stderr: "lsof: WARNING: incomplete scan" };
					}
					return native(argv, opts);
				} });
			expect(scopedCalls).toBeGreaterThanOrEqual(failure === "signal-time scope incomplete" ? 3 : 1);
			expect(signals).toEqual([]);
			expect(existsSync(child.dir)).toBe(true);
			expect(probeIncarnationSync(child).state).toBe("live");
			if (failure === "scope incomplete")
				expect(result.applied.find(row => row.dir === child.dir)).toMatchObject({ action: "SKIP", reason: "lsof-evidence-unavailable" });
			if (failure === "signal-time scope incomplete")
				expect(result.killed.find(row => row.pid === child.pid)).toMatchObject({ ok: false, reason: "directory-users-unproven" });
		}
	});
}, fixtureDeadlineS(20) * 1000);

test.skipIf(!supported)("LSOFLOAD1: a competing opened and unlinked file vetoes an orphan signal", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("unlinked-competitor", { inline: true });
		const payload = join(child.dir, "linkage.data");
		const descriptor = openSync(payload, "r");
		try {
			unlinkSync(payload);
			const result = applyScratch(fixture.home, { ...fixture.deps,
				run: (argv, opts) => argv.join(" ") === "lsof -nP -Fn"
					? { code: null, stdout: "", stderr: "", truncated: true } : fixture.deps.run(argv, opts),
				kill: () => { throw new Error("an unlinked competing descriptor must veto any signal"); } });
			expect(result.orphanDecisions.find(row => row.pid === child.pid))
				.toMatchObject({ status: "preserved", reason: "other-process-using-scratch" });
			expect(result.killed).toEqual([]);
			expect(probeIncarnationSync(child).state).toBe("live");
		} finally { closeSync(descriptor); }
	});
}, fixtureDeadlineS(20) * 1000);

test.skipIf(!supported)("LSOFLOAD1: an outside hard link vetoes both discovery and signal-time exclusivity", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("hardlink-competitor", { inline: true });
		const proof = eligible(child, fixture);
		const inside = join(child.dir, "same-inode"), outside = join(fixture.home, "outside-link");
		writeFileSync(outside, "competing FD");
		linkSync(outside, inside);
		const descriptor = openSync(outside, "r");
		try {
			const name = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(descriptor), "-Fn"],
				{ timeoutMs: fixtureDeadlineS(5) * 1000 });
			expect(name.code).toBe(0);
			expect(lsofNameIsOneOf(name.stdout, [outside, inside])).toBe(true);
			const interpreter = defaultRunner(["lsof", "-nP", "-a", "-p", String(child.pid), "-d", "cwd", "-Fn"],
				{ timeoutMs: fixtureDeadlineS(5) * 1000 });
			expect(interpreter.code).toBe(0);
			expect(interpreter.stdout).toContain(`n${child.dir}\n`);
			const signals: string[] = [];
			let inodeProbes = 0;
			const discovery: { argv: readonly string[]; rc: number | null; bytes: number; stderrBytes: number; timedOut?: true;
				truncated?: true; pidRow: string | undefined }[] = [];
			let captures = 0;
			const guarded = { ...fixture.deps, kill: (_pid: number, signal: string) => { signals.push(signal); return false; },
				run: ((argv, opts) => {
					if (argv.join(" ") === "lsof -nP -Fn") return { code: null, stdout: "", stderr: "", truncated: true };
					if (argv.includes("+D")) inodeProbes++;
					// Project both genuine descriptors. APFS can report either hard-link
					// name; this case is "only the inode probe can see the competitor", so
					// the competing descriptor is projected by its outside name, never the
					// inside one a path match would catch without probing the inode.
					if (opts?.readStdoutFile !== undefined) {
						captures++;
						const competitor = name.stdout.split("\n").map(row => row === `n${inside}` ? `n${outside}` : row).join("\n");
						return defaultRunner(["/bin/sh", "-c", 'printf "%s" "$1"', "lsof-fixture", interpreter.stdout + competitor], opts);
					}
					const observed = defaultRunner(argv, opts);
					if (argv[0] === "ps" || argv[0] === "lsof") {
						const raw = observed.stdout.split("\n").find(row => row.trim().split(/\s+/, 1)[0] === String(child.pid));
						const pidRow = raw === undefined ? undefined : raw.trim().split(/\s+/).slice(0, argv.includes("pid=,ppid=,etime=,command=") ? 3 : 8).join(" ");
						discovery.push({ argv, rc: observed.code, bytes: Buffer.byteLength(observed.stdout),
							stderrBytes: Buffer.byteLength(observed.stderr), timedOut: observed.timedOut, truncated: observed.truncated, pidRow });
					}
					return observed;
				}) satisfies typeof fixture.deps.run };
			const result = applyScratch(fixture.home, guarded);
			if (!result.orphanDecisions.some(row => row.pid === child.pid))
				console.error(JSON.stringify({ discovery, captures, inodeProbes, actions: result.sessions.filter(row => row.dir === child.dir),
					incarnation: probeIncarnationSync(child).state }));
			expect(result.orphanDecisions.find(row => row.pid === child.pid))
				.toMatchObject({ status: "preserved", reason: "other-process-using-scratch" });
			expect(result.killed).toEqual([]);
			expect(inodeProbes).toBeGreaterThan(0);
			const beforeSignalRecheck = inodeProbes;
			expect(killOrphan(proof, guarded)).toMatchObject({ ok: false, status: "preserved", reason: "other-process-using-scratch" });
			expect(inodeProbes).toBeGreaterThan(beforeSignalRecheck);
			expect(signals).toEqual([]);
			expect(probeIncarnationSync(child).state).toBe("live");
		} finally { closeSync(descriptor); }
	});
}, fixtureDeadlineS(30) * 1000);

test.skipIf(!supported)("LSOFLOAD1: a seat that becomes live during the last inode probe vetoes the signal", async () => {
	await runtimeFixture(async fixture => {
		const child = await fixture.launch("waking-seat", { inline: true, seat: true });
		let seatLive = false;
		let sawLiveRecheck = false;
		const liveness = { ...fixture.deps.liveness, seatLive: (agent: string, session: string) => {
			expect(agent).toBe("OrphanFixture");
			expect(session).toBe("orphan-fixture-session");
			if (seatLive) sawLiveRecheck = true;
			return seatLive;
		} };
		fixture.deps.liveness = liveness;
		const proof = eligible(child, fixture);
		const signals: string[] = [];
		const native = fixture.deps.run;
		const result = killOrphan(proof, { ...fixture.deps,
			run: (argv, opts) => {
				const observed = native(argv, opts);
				if (argv.at(-1) === child.dir && argv.includes("+D") && !observed.timedOut && !observed.truncated &&
					(observed.code === 0 || observed.code === 1) && observed.stderr === "") seatLive = true;
				return observed;
			},
			kill: (_pid, signal) => { signals.push(signal); return false; } });
		expect(seatLive).toBe(true);
		expect(result).toMatchObject({ ok: false, status: "preserved", reason: "owner-seat-live-or-unknown" });
		expect(sawLiveRecheck).toBe(true);
		expect(signals).toEqual([]);
		expect(probeIncarnationSync(child).state).toBe("live");
	});
}, fixtureDeadlineS(25) * 1000);

// VERIFYENV1 (ompkit-tkelq): under a host that sets PI_TOUCH_SOCK the PYTHONPATH sitecustomize opens a unix socket in every
// interpreter, so the fixture child held a descriptor the orphan proof (rightly) refuses as unattributed ownership, and
// every LSOFLOAD1-style precondition failed with process-file-linkage-unproven. The fixture must not hand it the channel.
test.skipIf(!supported)("replay env: a host-injected interpreter socket never reaches the fixture child", async () => {
	mkdirSync(join(repo, "var", "agent-tmp"), { recursive: true, mode: 0o700 });
	const hook = ownedTmp("replay-env-hook", { root: join(repo, "var", "agent-tmp") });
	writeFileSync(join(hook.path, "sitecustomize.py"), 'import os, socket\nif os.environ.get("PI_TOUCH_SOCK"):\n    _held = socket.socketpair()\n', { mode: 0o600 });
	const keys = ["PI_TOUCH_SOCK", "PI_TOUCH_ID", "PYTHONPATH"] as const;
	const saved = new Map(keys.map(key => [key, process.env[key]]));
	process.env.PI_TOUCH_SOCK = "replay-env";
	process.env.PI_TOUCH_ID = "replay-env";
	process.env.PYTHONPATH = hook.path;
	try {
		await runtimeFixture(async fixture => {
			const child = await fixture.launch("replay-env", { inline: true });
			const lsof = defaultRunner(["lsof", "-nP", "-a", "-p", String(child.pid), "-d", "0-12", "-Fft"], { timeoutMs: fixtureDeadlineS(5) * 1000 });
			expect(lsof.code).toBe(0);
			expect(lsof.stdout).not.toContain("tunix");
			eligible(child, fixture);
		});
	} finally {
		for (const key of keys) {
			const old = saved.get(key);
			if (old === undefined) delete process.env[key]; else process.env[key] = old;
		}
		hook.cleanup();
	}
}, fixtureDeadlineS(25) * 1000);
