import { expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyQuarantineExpiry, applyReap, applyScratch, defaultRunner, inspectOne, LSOF_TIMEOUT_MS, planScratch, quarantineDir, quarantineEntryFor, snapshotClear, takeLsofSnapshot,
	type ApplyDeps, type ScratchRunner } from "../../src/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// The scratch deleters take a process-env lock under XDG_STATE_HOME/HOME (src/kitlib/lock.ts stateRoot),
// not the fixture `home` dep, so point it at a private 0700 dir inside the owned tmp and restore on exit.
function isolateXdgState(repo: string): () => void {
	const prior = process.env.XDG_STATE_HOME;
	const state = join(repo, "state");
	// quarantineDir(home) lives under <XDG_STATE_HOME>/omp-kit; create the managed root 0700
	// before any fixture paths do, or the users lock refuses PERMISSIVE_MODE before lsof runs.
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	process.env.XDG_STATE_HOME = state;
	return () => { if (prior === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = prior; };
}

test("LSOFLOAD1: a loaded host can complete a snapshot past the quiet-host deadline", () => {
	const saved = process.env.OMP_KIT_LOAD_OVERRIDE;
	try {
		const deadlines: number[] = [];
		const run: ScratchRunner = (argv, opts) => {
			expect(argv).toEqual(["lsof", "-nP", "-Fn"]);
			const deadline = opts?.timeoutMs ?? 0;
			deadlines.push(deadline);
			return deadline < 32_000
				? { code: null, stdout: "n/partial-name\n", stderr: "", timedOut: true }
				: { code: 0, stdout: "p22\nf3\nn/scratch/in-use/file\n", stderr: "" };
		};
		let why = "";
		const note = (value: string) => { why = value; };
		process.env.OMP_KIT_LOAD_OVERRIDE = "0/32";
		expect(snapshotClear(takeLsofSnapshot(run, undefined, note), "/scratch/free")).toBeNull();
		expect(why).toBe(`lsof-timeout deadline_ms=${LSOF_TIMEOUT_MS}`);
		process.env.OMP_KIT_LOAD_OVERRIDE = "40/32";
		const snapshot = takeLsofSnapshot(run);
		expect(snapshotClear(snapshot, "/scratch/free")).toBe(true);
		expect(snapshotClear(snapshot, "/scratch/in-use")).toBe(false);
		// An explicit deadline remains exact, even on a loaded host.
		expect(snapshotClear(takeLsofSnapshot(run, 20_000, note), "/scratch/free")).toBeNull();
		expect(why).toBe("lsof-timeout deadline_ms=20000");
		expect(deadlines).toEqual([LSOF_TIMEOUT_MS, 60_000, 20_000]);
	} finally {
		if (saved === undefined) delete process.env.OMP_KIT_LOAD_OVERRIDE;
		else process.env.OMP_KIT_LOAD_OVERRIDE = saved;
	}
});

test("LSOFLOAD1: a nameless descriptor does not invalidate a complete pipe snapshot", () => {
	const run: ScratchRunner = () => ({ code: 0, stdout: "p42\nf3\nn\nf4\nn/scratch/held (deleted)\n", stderr: "" });
	const snapshot = takeLsofSnapshot(run, LSOF_TIMEOUT_MS);
	expect(snapshotClear(snapshot, "/scratch/held")).toBe(false);
	expect(snapshotClear(snapshot, "/scratch/clear")).toBe(true);
});

test("LSOFLOAD1: bulk snapshot overflow reaps only the clear directory, not a neighboring real open FD", () => {
	const tmp = ownedTmp("scratch-lsof-bulk");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	mkdirSync(root, { recursive: true });
	const prior = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	let restoreXdg: (() => void) | undefined, clear: string | undefined, held: string | undefined, fd: number | undefined;
	try {
		restoreXdg = isolateXdgState(repo);
		const plant = (label: string) => {
			const dir = join(root, `${label}.42001`);
			mkdirSync(dir);
			writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=${label}\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
			writeFileSync(join(dir, "payload"), label);
			return dir;
		};
		clear = plant("clear");
		held = plant("held");
		fd = openSync(join(held, "payload"), "r");
		const run: ScratchRunner = (argv, opts) => argv.join(" ") === "lsof -nP -Fn"
			? { code: null, stdout: "p123\n", stderr: "", truncated: true } : defaultRunner(argv, opts);
		const home = join(repo, "home");
		mkdirSync(home);
		const deps: ApplyDeps = { home, run, systemTempBases: [], cursorStore: null,
			liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } };
		const plan = planScratch(home, deps);
		expect(plan.sessions.find(row => row.dir === clear)).toMatchObject({ action: "REAP" });
		expect(plan.sessions.find(row => row.dir === held)).toMatchObject({ action: "LIVE", reason: "owner-dead-but-open-fds-present" });
		const applied = applyScratch(home, deps);
		expect(applied.applied.find(row => row.dir === clear)).toMatchObject({ action: "REAP" });
		expect(applied.receipt.lsof_snapshot_failure).toContain("lsof-output-truncated");
		expect(existsSync(clear)).toBe(false);
		expect(existsSync(join(held, "payload"))).toBe(true);
	} finally {
		if (fd !== undefined) closeSync(fd);
		if (prior === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = prior;
		restoreXdg?.();
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

test("LSOFLOAD1: bulk snapshot overflow distinguishes clear and held nested work dirs", () => {
	const tmp = ownedTmp("scratch-lsof-nested");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const session = join(root, "session.42001");
	const home = join(repo, "home");
	const prior = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	const restoreXdg = isolateXdgState(repo);
	try {
		mkdirSync(home);
		const plant = (label: string) => {
			const dir = join(session, `omp-kit-work.${label}`);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=${label}\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
			writeFileSync(join(dir, "payload"), label);
			return dir;
		};
		const clear = plant("clear");
		const held = plant("held");
		const fd = openSync(join(held, "payload"), "r");
		try {
			const run: ScratchRunner = (argv, opts) => argv.join(" ") === "lsof -nP -Fn"
				? { code: null, stdout: "p123\n", stderr: "", truncated: true } : defaultRunner(argv, opts);
			const plan = planScratch(home, { run, systemTempBases: [],
				liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } },
				{ treeMs: fixtureDeadlineS(1) * 1000 });
			expect(plan.sessions.find(row => row.dir === clear)).toMatchObject({ action: "REAP" });
			expect(plan.sessions.find(row => row.dir === held)).toMatchObject({ action: "LIVE", reason: "owner-dead-but-open-fds-present" });
		} finally {
			closeSync(fd);
		}
	} finally {
		if (prior === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = prior;
		restoreXdg();
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

test("LSOFLOAD1: one remaining recheck cannot strand a directory under a delete name", () => {
	const tmp = ownedTmp("scratch-lsof-rollback");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "clear.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=clear\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	writeFileSync(join(dir, "payload"), "keep");
	const restoreXdg = isolateXdgState(repo);
	try {
		const deps: ApplyDeps = { home, run: () => ({ code: 1, stdout: "", stderr: "" }),
			systemTempBases: [], liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } };
		const verdict = inspectOne(dir, root, { ...deps, lsofSnapshot: new Set() });
		expect(verdict?.action).toBe("REAP");
		if (verdict === null) throw new Error("missing fixture verdict");
		// Deterministic scripted probe sequence: two clear probes then a failed final proof; no live scan, no fuel race.
		const probes: string[] = [];
		const calls: Array<{ path: string; prior: string[] }> = [];
		const script: Array<string[] | null> = [[], [], null];
		const held = applyReap(dir, root, verdict, { ...deps, lsofSnapshot: null, scopedLsof: (path, _timeout, ...priorPaths) => {
			calls.push({ path, prior: [...priorPaths] });
			const next = script[calls.length - 1] ?? null;
			if (probes.length < 2) probes.push(path);
			return next;
		} });
		expect(calls).toHaveLength(3);
		expect(calls.map((call) => call.path)).toEqual([dir, calls[1]!.path, `${calls[1]!.path}.delete-${process.pid}`]);
		expect(calls[2]!.path.endsWith(`.delete-${process.pid}`)).toBe(true);
		expect(calls[2]!.prior).toEqual([dir, calls[1]!.path]);
		expect(probes).toHaveLength(2);
		expect(probes[0]).toBe(dir);
		expect(held).toMatchObject({ dir, action: "SKIP", reason: "final-delete-recheck-failed" });
		expect(existsSync(join(dir, "payload"))).toBe(true);
		expect(readdirSync(quarantineDir(home))).toEqual([]);
	} finally {
		restoreXdg();
		tmp.cleanup();
	}
});

test("LSOFLOAD1: the final delete proof holds an unlinked FD reported at the intermediate quarantine name", () => {
	const tmp = ownedTmp("scratch-lsof-intermediate");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "clear.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=clear\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	writeFileSync(join(dir, "payload"), "keep");
	writeFileSync(join(dir, "open-me"), "live at intermediate");
	const prior = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	const restoreXdg = isolateXdgState(repo);
	let captures = 0, opened: number | undefined, intermediate: string | undefined, recordReplaced = false;
	try {
		const run: ScratchRunner = (argv, opts) => {
			if (argv[0] !== "lsof") return { code: 1, stdout: "", stderr: "" };
			if (argv.join(" ") === "lsof -nP -Fn") return { code: null, stdout: "", stderr: "", truncated: true };
			const reader = opts?.readStdoutFile;
			if (reader === undefined) return defaultRunner(argv, opts);
			const stage = ++captures;
			if (stage === 4 && opened !== undefined && intermediate !== undefined) {
				const observed = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(opened), "-Fn"],
					{ timeoutMs: fixtureDeadlineS(5) * 1000 });
				const rows = observed.stdout.split("\n");
				const name = rows.findIndex(line => line.startsWith("n/") && line.includes("/open-me"));
				if (observed.code !== 0 || name < 0) throw new Error("native unlinked FD not observed");
				rows[name] = `n${intermediate}`;
				recordReplaced = true;
				return defaultRunner([process.execPath, "-e", `process.stdout.write(${JSON.stringify(rows.join("\n"))})`], opts);
			}
			return defaultRunner(argv, { ...opts, readStdoutFile: (fd, size) => {
				reader(fd, size);
				if (stage === 3) {
					const quarantine = quarantineDir(home);
					const [entry] = readdirSync(quarantine);
					if (entry === undefined) throw new Error("directory did not reach intermediate quarantine");
					intermediate = join(quarantine, entry, "open-me");
					opened = openSync(intermediate, "r");
					unlinkSync(intermediate);
				}
			} });
		};
		const result = applyScratch(home, { home, run, systemTempBases: [], cursorStore: null,
			liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } });
		expect(captures).toBe(4);
		expect(recordReplaced).toBe(true);
		expect(result.applied.find(row => row.dir === dir)).toMatchObject({ action: "SKIP", reason: "final-delete-recheck-failed" });
		expect(existsSync(join(dir, "payload"))).toBe(true);
		expect(readdirSync(quarantineDir(home))).toEqual([]);
		if (opened === undefined) throw new Error("no live intermediate fixture descriptor");
		expect(readFileSync(opened, "utf8")).toBe("live at intermediate");
	} finally {
		if (opened !== undefined) closeSync(opened);
		if (prior === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = prior;
		restoreXdg();
		tmp.cleanup();
	}
}, fixtureDeadlineS(25) * 1000);

test.each(["intermediate", "final"] as const)("LSOFLOAD1: a successful planning snapshot cannot hide a later unlinked FD at the %s rename", seam => {
	const tmp = ownedTmp("scratch-lsof-fresh");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "clear.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=clear\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	writeFileSync(join(dir, "payload"), "preserve");
	const prior = process.env.OMP_KIT_SCRATCH_ROOTS;
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	const restoreXdg = isolateXdgState(repo);
	let names = 0, opened: number | undefined, observedOpen = false;
	try {
		const run: ScratchRunner = (argv, opts) => {
			if (argv.join(" ") !== "lsof -nP -Fn") return { code: 1, stdout: "", stderr: "" };
			const target = seam === "intermediate" ? 3 : 4;
			if (++names < target) return { code: 0, stdout: "p1\nn/outside\n", stderr: "" };
			const quarantine = quarantineDir(home);
			const [entry] = readdirSync(quarantine);
			if (entry === undefined || entry.includes(".delete-") !== (seam === "final"))
				throw new Error(`name capture did not reach ${seam} quarantine`);
			const payload = join(quarantine, entry, "open-me");
			writeFileSync(payload, "late");
			opened = openSync(payload, "r");
			unlinkSync(payload);
			const result = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(opened), "-Fn"], opts);
			observedOpen = result.code === 0 && result.stdout.includes("/open-me");
			return result;
		};
		const result = applyScratch(home, { home, run, systemTempBases: [], cursorStore: null,
			liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } });
		expect(result.receipt.lsof_snapshot_failure).toBeNull();
		expect(names).toBe(seam === "intermediate" ? 3 : 4);
		expect(observedOpen).toBe(true);
		expect(result.applied.find(row => row.dir === dir)).toMatchObject({ action: "SKIP",
			reason: seam === "intermediate" ? "final-recheck-refused" : "final-delete-recheck-failed" });
		expect(readFileSync(join(dir, "payload"), "utf8")).toBe("preserve");
		expect(readdirSync(quarantineDir(home))).toEqual([]);
	} finally {
		if (opened !== undefined) closeSync(opened);
		if (prior === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = prior;
		restoreXdg();
		tmp.cleanup();
	}
}, fixtureDeadlineS(12) * 1000);

test("LSOFLOAD1: the final bead lookup cannot hide an FD it opened and unlinked", () => {
	const tmp = ownedTmp("scratch-lsof-bead-race");
	const repo = realpathSync(tmp.path), root = join(repo, "var", "agent-tmp"), home = join(repo, "home");
	const dir = join(root, "bead.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `label: bead\nrepo: ${repo}\nbead: ompkit-enec3\n`);
	writeFileSync(join(dir, "payload"), "preserve");
	const restoreXdg = isolateXdgState(repo);
	let opened: number | undefined, nativeObserved = false, deletingPath: string | undefined;
	try {
		const run: ScratchRunner = (argv, _opts) => {
			if (argv[0] === "br") {
				const qt = quarantineDir(home);
				const deleting = existsSync(qt) ? readdirSync(qt).find(entry => entry.includes(".delete-")) : undefined;
				if (deleting !== undefined && opened === undefined) {
					const file = join(qt, deleting, "open-during-br");
					deletingPath = join(qt, deleting, "open-during-br");
					writeFileSync(file, "held");
					opened = openSync(file, "r");
					unlinkSync(file);
				}
				return { code: 0, stdout: '[{"status":"closed"}]', stderr: "" };
			}
			if (argv.join(" ") === "lsof -nP -Fn" && opened !== undefined && deletingPath !== undefined) {
				// Scripted scanner: the unlinked FD is named deterministically; no real lsof/load race.
				const result = { code: 0, stdout: `p${process.pid}\nf${opened}\nn${deletingPath}\n`, stderr: "" };
				nativeObserved = result.stdout.includes("/open-during-br");
				return result;
			}
			return { code: 1, stdout: "", stderr: "" };
		};
		const deps: ApplyDeps = { home, run, lsofSnapshot: new Set(), systemTempBases: [],
			liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } };
		const verdict = inspectOne(dir, root, deps);
		expect(verdict).toMatchObject({ action: "REAP", reason: "text-owner-bead-closed-no-fds" });
		if (verdict === null) throw new Error("expected closed text-owner fixture");
		const result = applyReap(dir, root, verdict, deps);
		expect(nativeObserved).toBe(true);
		expect(result).toMatchObject({ dir, action: "SKIP", reason: "final-delete-recheck-failed" });
		expect(readFileSync(join(dir, "payload"), "utf8")).toBe("preserve");
		expect(readdirSync(quarantineDir(home))).toEqual([]);
	} finally {
		if (opened !== undefined) closeSync(opened);
		restoreXdg();
		tmp.cleanup();
	}
}, fixtureDeadlineS(12) * 1000);

test("LSOFLOAD1: expiry makes a fresh staged observation after an FD is opened during the early inode walk", () => {
	const tmp = ownedTmp("scratch-expiry-fd");
	const home = realpathSync(tmp.path);
	let restoreXdg: (() => void) | undefined, fd: number | undefined, nativeMiss = false, staged: string | undefined;
	try {
		restoreXdg = isolateXdgState(home);
		const dir = join(quarantineDir(home), quarantineEntryFor("expired.42001", new Date("2026-10-20T06:00:00Z")));
		const file = join(dir, "open-me");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=expired\nrepo=${home}\ncreated=2026-10-20T06:00:00Z\n`);
		writeFileSync(file, "held");
		writeFileSync(join(dir, "payload"), "preserve");
		const run: ScratchRunner = (argv, opts) => {
			if (argv.includes("+D") && argv.includes(dir)) {
				fd = openSync(file, "r");
				unlinkSync(file);
				const probe = defaultRunner(argv, opts);
				nativeMiss = probe.code === 1 && probe.stdout === "" && probe.stderr === "";
				return probe;
			}
			if (argv.join(" ") === "lsof -nP -Fn" && fd !== undefined) {
				const name = readdirSync(quarantineDir(home)).find(value => value.startsWith(".omp-kit-retiring-"));
				if (name === undefined || existsSync(dir)) throw new Error("the final name proof ran before staging");
				staged = join(quarantineDir(home), name);
				return defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(fd), "-Fn"], opts);
			}
			return { code: 1, stdout: "", stderr: "" };
		};
		const result = applyQuarantineExpiry(home, { home, run, now: Date.parse("2026-10-25T06:00:00Z"),
			lsofSnapshot: new Set(), liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } });
		expect(nativeMiss).toBe(true);
		expect(result).toContainEqual(expect.objectContaining({ dir, action: "SKIP", reason: "owner-released-but-open-fds-present", cause: "open-fd" }));
		if (staged === undefined || fd === undefined) throw new Error("post-rename native evidence seam did not run");
		expect(existsSync(staged)).toBe(false);
		expect(readFileSync(join(dir, "payload"), "utf8")).toBe("preserve");
		expect(readFileSync(fd, "utf8")).toBe("held");
	} finally {
		if (fd !== undefined) closeSync(fd);
		restoreXdg?.();
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

test("LSOFTRUNC1: a census larger than the 8 MiB runner default is captured complete through the raised census cap", () => {
	const name = `/${"x".repeat(9 * 1024 * 1024)}`;
	const census = `p22\nn${name}\n`;
	const caps: Array<number | undefined> = [];
	const run: ScratchRunner = (argv, opts) => {
		expect(argv).toEqual(["lsof", "-nP", "-Fn"]);
		caps.push(opts?.maxOutputBytes);
		const cap = opts?.maxOutputBytes ?? 8 * 1024 * 1024;
		return census.length > cap
			? { code: null, stdout: "", stderr: "", truncated: true }
			: { code: 0, stdout: census, stderr: "" };
	};
	let why = "";
	const snapshot = takeLsofSnapshot(run, undefined, (value) => { why = value; });
	expect(why).toBe("");
	expect(snapshot?.has(name)).toBe(true);
	expect(caps).toEqual([64 * 1024 * 1024]);
});

test("LSOFTRUNC1_PLANTED: without the raised census cap the same census truncates at the 8 MiB default and the snapshot is null", () => {
	// Pre-fix, takeLsofPipeSnapshot passed no maxOutputBytes, so this is the census call as it behaved then:
	// the 8 MiB default truncated the 8.93 MiB stream and the snapshot silently returned null.
	const legacyRunner: ScratchRunner = () => ({ code: null, stdout: "", stderr: "", truncated: true });
	let why = "";
	expect(takeLsofSnapshot(legacyRunner, undefined, (value) => { why = value; })).toBeNull();
	expect(why).toBe(`lsof-output-truncated rc=null stderr=${JSON.stringify("")}`);
});
