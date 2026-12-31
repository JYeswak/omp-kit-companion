import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import type { proveTernCliSend as Send } from "../../src/send.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { runFleetControlVerb, type ControlState, type DoctorEvidence, type FleetControlEffects, type HoldRow, type SeatEvidence } from "../../src/fleet-control.ts";

const CLI = process.env.CLI_SOURCE ?? join(import.meta.dir, "../../src/cli.ts");
// The planted-negative command swaps the defining module for its parent copy.
const SEND = process.env.SEND_SOURCE ?? "../../src/send.ts";
const WAKE_MODULE = process.env.FLEETCTL_WAKE_MODULE ?? "../../src/fleet-liveset.ts";
const project = "/fixture/project";
const row = (address: { agent: string } | { seat: string }, live = true, repo = project) =>
	({ ...address, project: repo, live, reason: "fixture decision", decision_id: "fixture-1" });
const exemptPath = (home: string) => join(home, ".local", "state", "omp-kit", "chief", "podboss-exempt.json");
const setExemptions = (home: string, content: unknown) => {
	const path = exemptPath(home);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
};
const wakeModule = async () => await import(WAKE_MODULE) as typeof import("../../src/fleet-liveset.ts");
const activeRow = (seat: string, until = "2999-01-01T00:00:00Z") =>
	({ seat, classes: "*", decision: "fixture operator fleet pause", until });

function fixture() {
	const dir = ownedTmp("fleet-liveset");
	const bin = join(dir.path, "bin"), config = join(dir.path, ".config", "omp-kit");
	mkdirSync(bin);
	mkdirSync(config, { recursive: true });
	// LIVESETGATE1: `fleet liveset` is gated on tern, so the fixture must own a tern on
	// PATH even for the pre-I/O refusals; observe() overwrites this with the shim.
	writeFileSync(join(bin, "tern"), "#!/bin/sh\nexit 99\n", { mode: 0o700 });
	const env = {
		PATH: `${bin}:/usr/bin:/bin`, HOME: dir.path, LC_ALL: "C", NO_COLOR: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
		TMUX_TMPDIR: dir.path,
	};
	const stop = new AbortController();
	const children: Promise<unknown>[] = [];
	// The fixture owns its tmux response: an optional no-server shim, so no host
	// executable, socket length, version, or UID decides a Tern-only control.
	// (Idiom: tests/cli/drain-liveness.test.ts writes its own tern/tmux shims.)
	const tmuxNoServer = () => writeFileSync(join(bin, "tmux"),
		"#!/bin/sh\necho 'no server running on /fixture/default' >&2\nexit 1\n", { mode: 0o700 });
	// Replays the Contabo long-socket refusal: an exit the no-server branch does
	// not recognize, so the report must fail closed.
	const tmuxUnexpected = () => writeFileSync(join(bin, "tmux"),
		"#!/bin/sh\necho 'tmux: socket path too long' >&2\nexit 1\n", { mode: 0o700 });
	const tmuxMissing = () => rmSync(join(bin, "tmux"), { force: true });
	tmuxNoServer();
 	const set = (rows: unknown[], enforcement = "report-only") => writeFileSync(join(config, "fleet-liveset.v1.json"),
 		JSON.stringify({ schema_version: 1, enforcement, rows }));
	const observe = async (agents: (string | null)[], cwd = project) => {
		const panes = await Promise.all(agents.map(async (agent, i) => {
			// macOS hides system-signed processes' environment from ps.
			const argv = [process.execPath, "-e", "Bun.listen({unix:process.argv[1], socket:{data(){}}}); console.log(process.pid);", join(dir.path, `seat-${i}.sock`)];
			const ready = Promise.withResolvers<number>();
			let stdout = "";
			children.push(run(argv, { env: { ...env, ...(agent ? { AGENT_NAME: agent } : {}) },
				deadline_s: fixtureDeadlineS(15), signal: stop.signal,
				on_output: (stream, bytes) => {
					if (stream !== "stdout") return;
					stdout += new TextDecoder().decode(bytes);
					if (/^\d+\n$/.test(stdout)) ready.resolve(Number(stdout));
				},
			}).then(() => ready.reject(new Error("Fixture process exited before reporting its PID")), ready.reject));
			const pane = `${i + 1}`;
			writeFileSync(join(bin, `process-${pane}`), JSON.stringify({ pane, foreground: { name: "omp", pid: await ready.promise, cwd, argv } }));
			return { pane, exited: null, cwd };
		}));
		const clients = [
			{ kind: "window", window: "", identity: { hops: [{ method: "local" }, { method: "ssh" }] } },
			{ kind: "window", window: "2", identity: { hops: [{ method: "local" }] } },
		];
		writeFileSync(join(bin, "remote"), JSON.stringify({ panes: [], sessions: [], detached: [], clients }));
		writeFileSync(join(bin, "inspect"), JSON.stringify({ panes, detached: [], clients, sessions: [{ id: "70", name: "Default", tabs: [{ id: "71", name: "test", blocks: panes.map(p => ({ id: p.pane, live: true })) }] }] }));
		writeFileSync(join(bin, "tern"), `#!/bin/sh
case "$*" in
  'inspect --json') exec /bin/cat "${bin}/remote";;
  'inspect --window 2 --json') exec /bin/cat "${bin}/inspect";;
  'process --window 2 '*)
    [ "$#" = 5 ] && [ "$5" = --json ] || exit 97
    exec /bin/cat "${bin}/process-$4";;
  *) exit 99;;
esac
`, { mode: 0o700 });
	};
	return { env, bin, set, observe, tmuxNoServer, tmuxUnexpected, tmuxMissing, dropDir: join(dir.path, "drop"), close: async () => {
		stop.abort();
		await Promise.all(children);
		dir.cleanup();
	} };
}

async function cli(env: Record<string, string>) {
	const child = await runFixtureAsync([process.execPath, CLI, "fleet", "liveset", "--json"], { env, cwd: import.meta.dir });
	const decode = new TextDecoder();
	return { rc: child.rc, body: JSON.parse(decode.decode(child.stdout)), error: decode.decode(child.stderr) };
}

async function send(f: { env: Record<string, string>; dropDir: string }) {
	const { proveTernCliSend } = await import(SEND) as { proveTernCliSend: typeof Send };
	const calls: string[][] = [];
	const result = await proveTernCliSend({
		session: "test", pane: "tern:1", cwd: project, message: "status update", dropDir: f.dropDir,
		env: f.env, knownPrefixes: new Set(), deadlineMs: 1, untilDeliveredMs: 0,
		io: { run: argv => { calls.push(argv); return { code: 1, out: "" }; }, readSessionFile: () => null, wait: async () => {} },
	});
	return { result, calls };
}

async function advisorySend(f: { env: Record<string, string>; dropDir: string }) {
	const child = await runFixtureAsync([process.execPath, "-e", `
		import { proveTernCliSend } from './src/send.ts';
		const result = await proveTernCliSend({ session: 'test', pane: 'tern:1', cwd: '${project}', message: 'status update',
			dropDir: process.argv[1], knownPrefixes: new Set(), deadlineMs: 1, untilDeliveredMs: 0,
			io: { run: (argv) => argv[1] === 'inspect' && argv[2] === '--json'
				? {code: 0, out: '{"clients":[{"kind":"window","window":"2","identity":{"hops":[{"method":"local"}]}}]}'}
				: {code: 1, out: ''}, readSessionFile: () => null, wait: async () => {} } });
		console.log(JSON.stringify(result));`, f.dropDir], { cwd: join(import.meta.dir, "../.."), env: f.env });
	const decode = new TextDecoder();
	return { rc: child.rc, result: JSON.parse(decode.decode(child.stdout)), stderr: decode.decode(child.stderr) };
}

test("TERNDESKWIN1 native fleet tern-window returns only the local key, then refuses an ambiguous desktop", async () => {
	const f = fixture();
	try {
		await f.observe([]);
		const args = [process.execPath, CLI, "fleet", "tern-window", "--tern", join(f.bin, "tern"), "--json"];
		const selected = await runFixtureAsync(args, { env: f.env, cwd: import.meta.dir });
		const text = new TextDecoder();
		expect(selected.rc).toBe(0);
		expect(JSON.parse(text.decode(selected.stdout))).toMatchObject({ ok: true, data: { window_key: "2" } });
		writeFileSync(join(f.bin, "remote"), JSON.stringify({ clients: ["2", "3"].map(window => ({
			kind: "window", window, identity: { hops: [{ method: "local" }] },
		})) }));
		const refused = await runFixtureAsync(args, { env: f.env, cwd: import.meta.dir });
		expect(refused.rc).toBe(3);
		expect(JSON.parse(text.decode(refused.stdout))).toMatchObject({ ok: false, errors: [{ code: "TERN_WINDOW_UNBOUND" }] });
	} finally { await f.close(); }
});

test("liveset-report-only: a matching native inventory has exactly one matched seat and no drift", async () => {
	const f = fixture();
	try {
		f.set([row({ agent: "Active" }), row({ agent: "Off" }, false)]);
		await f.observe(["Active"]);
		const result = await cli(f.env);
		expect(result.rc, JSON.stringify(result)).toBe(0);
		expect(result.body.data).toMatchObject({
			enforcement: "report-only", should_live_and_is: [row({ agent: "Active" })],
			should_live_but_isnt: [], live_but_shouldnt_be: [], unknown_unmapped: [],
		});
	} finally { await f.close(); }
});

test("liveset-report-only-parent: drift includes absent, asleep but running, and unbound identities", async () => {
	const f = fixture();
	try {
		f.set([row({ agent: "Missing" }), row({ seat: "tern:1" }, false)]);
		await f.observe(["Sleeping", null]);
		const result = await cli(f.env);
		expect(result.rc, JSON.stringify(result)).toBe(1);
		expect(result.body.data).toMatchObject({ should_live_and_is: [], should_live_but_isnt: [row({ agent: "Missing" })],
			live_but_shouldnt_be: [row({ seat: "tern:1" }, false)], unknown_unmapped: [{ seat: "tern:2", project }] });
		const wake = await advisorySend(f);
		expect(wake.rc).toBe(0);
		expect(wake.result.code).toBe("PLANE_SEAT_UNBOUND");
		expect(wake.stderr).toContain("WOULD_REFUSE LIVESET_ASLEEP");
	} finally { await f.close(); }
});

test("liveset-asleep-target liveset-enforce: a running but asleep seat cannot get a wake", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" }, false)], "enforce");
		await f.observe(["Sleeping"]);
		const result = await cli(f.env);
		expect(result.rc, JSON.stringify(result)).toBe(1);
		expect(result.body.data.live_but_shouldnt_be).toEqual([row({ seat: "tern:1" }, false)]);
		const wake = await send(f);
		expect(wake.result).toMatchObject({ status: "REFUSED", code: "LIVESET_ASLEEP", sends: 0, drop_path: null });
		expect(wake.calls).toEqual([]);
		expect(existsSync(f.dropDir)).toBe(false);
	} finally { await f.close(); }
});

test("liveset-missing-file-report-only: the report fails, the wake remains advisory", async () => {
	const f = fixture();
	try {
		const result = await cli(f.env);
		expect(result.rc).toBe(1);
		expect(result.body.errors[0].code).toBe("LIVESET_MISSING");
		const wake = await advisorySend(f);
		expect(wake.rc).toBe(0);
		expect(wake.result.code).toBe("PLANE_SEAT_UNBOUND");
		expect(wake.stderr).toContain("WOULD_REFUSE LIVESET_MISSING");
	} finally { await f.close(); }
});

test("liveset-enforce: a bad row fails closed before I/O and an incomplete native read fails the report", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" }), { ...row({ agent: "Broken" }), live: "yes" }], "enforce");
		const wake = await send(f);
		expect(wake.result.code).toBe("LIVESET_INVALID");
		expect(wake.calls).toEqual([]);
		f.set([row({ seat: "tern:1" })], "enforce");
		const report = await cli(f.env);
		expect(report.rc).toBe(1);
		expect(report.body.errors[0].code).toBe("LIVESET_SNAPSHOT_INCOMPLETE");
	} finally { await f.close(); }
});

test("liveset-tmux-unexpected-failure: an unrecognized tmux error fails the report with matched Tern", async () => {
	const f = fixture();
	try {
		f.set([row({ agent: "Active" }), row({ agent: "Off" }, false)]);
		await f.observe(["Active"]);
		f.tmuxUnexpected();
		const result = await cli(f.env);
		expect(result.rc).toBe(1);
		expect(result.body.errors[0].code).toBe("LIVESET_SNAPSHOT_INCOMPLETE");
	} finally { await f.close(); }
});

test("liveset-tmux-required-no-server: a required tmux seat with no server fails the report", async () => {
	const f = fixture();
	try {
		f.set([row({ agent: "Active" }), row({ seat: "tmux:main:0.0" }, false)]);
		await f.observe(["Active"]);
		const result = await cli(f.env);
		expect(result.rc).toBe(1);
		expect(result.body.errors[0].code).toBe("LIVESET_SNAPSHOT_INCOMPLETE");
	} finally { await f.close(); }
});

test("liveset-tmux-required-missing: a required tmux seat with no tmux binary fails the report", async () => {
	const f = fixture();
	try {
		f.set([row({ agent: "Active" }), row({ seat: "tmux:main:0.0" }, false)]);
		await f.observe(["Active"]);
		f.tmuxMissing();
		const result = await cli({ ...f.env, PATH: f.bin });
		expect(result.rc).toBe(1);
		expect(result.body.errors[0].code).toBe("LIVESET_SNAPSHOT_INCOMPLETE");
	} finally { await f.close(); }
});

test("FLEETCTL1 a separate individual exemption does not create a global hold", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" }, false)]);
		setExemptions(f.env.HOME, [{ seat: "NeighborSeat", classes: ["NO_LANES"], decision: "individual only", until: "2999-01-01T00:00:00Z" }]);
		const mod = await wakeModule();
		const log: string[] = [];
		const advisory = mod.gateFleetWake(mod.loadFleetLiveset(f.env), { project, seat: "tern:1" }, { action: "send", log: line => log.push(line) });
		expect(advisory).toBeNull();
		expect(log.length).toBe(1);
		expect(log[0]).toContain("WOULD_REFUSE LIVESET_ASLEEP");
		f.set([row({ seat: "tern:1" }, false)], "enforce");
		expect(mod.gateFleetWake(mod.loadFleetLiveset(f.env), { project, seat: "tern:1" }, { action: "send" }))
			.toMatchObject({ code: "LIVESET_ASLEEP" });
	} finally { await f.close(); }
});

test("FLEETCTL1 fleet hold blocks automatic wakes even during liveset advisory mode", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" })]);
		setExemptions(f.env.HOME, [activeRow("*")]);
		const mod = await wakeModule();
		const policy = mod.loadFleetLiveset(f.env);
		expect(policy.enforcement).toBe("report-only");
		expect(mod.gateFleetWake(policy, { project, seat: "tern:1" }, { action: "send" }))
			.toMatchObject({ code: "FLEET_HOLD_ACTIVE" });
		const wake = await advisorySend(f);
		expect(wake.rc).toBe(0);
		expect(wake.result).toMatchObject({ status: "REFUSED", code: "FLEET_HOLD_ACTIVE", sends: 0, drop_path: null });
		expect(existsSync(f.dropDir)).toBe(false);
	} finally { await f.close(); }
});

test("FLEETCTL1 expired wildcard hold does not block and absent registry keeps legacy behavior", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" })], "enforce");
		const mod = await wakeModule();
		expect(existsSync(exemptPath(f.env.HOME))).toBe(false);
		expect(mod.gateFleetWake(mod.loadFleetLiveset(f.env), { project, seat: "tern:1" }, { action: "send" })).toBeNull();
		setExemptions(f.env.HOME, [activeRow("*", "2000-01-01T00:00:00Z")]);
		expect(mod.gateFleetWake(mod.loadFleetLiveset(f.env), { project, seat: "tern:1" }, { action: "send" })).toBeNull();
	} finally { await f.close(); }
});

test("FLEETCTL1 invalid or oversized hold registry fails closed", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" })], "report-only");
		const mod = await wakeModule();
		const cases = [
			"{not json",
			JSON.stringify({ seat: "*" }),
			JSON.stringify([{ seat: "*", classes: ["NOT_A_CLASS"], decision: "bad class", until: "2999-01-01T00:00:00Z" }]),
			JSON.stringify([{ seat: "*", classes: "*", decision: "bad date", until: "not-a-date" }]),
			"x".repeat(2 * 1024 * 1024),
		];
		for (const content of cases) {
			setExemptions(f.env.HOME, content);
			expect(mod.gateFleetWake(mod.loadFleetLiveset(f.env), { project, seat: "tern:1" }, { action: "send" }),
				content.slice(0, 40)).toMatchObject({ code: "FLEET_HOLD_ACTIVE" });
		}
		const path = exemptPath(f.env.HOME);
		rmSync(path, { force: true });
		mkdirSync(path, { recursive: true });
		expect(mod.gateFleetWake(mod.loadFleetLiveset(f.env), { project, seat: "tern:1" }, { action: "send" }))
			.toMatchObject({ code: "FLEET_HOLD_ACTIVE" });
	} finally { await f.close(); }
});

test("FLEETCTL1 a hold installed after load blocks at the recheck gate", async () => {
	const f = fixture();
	try {
		f.set([row({ seat: "tern:1" })]);
		const mod = await wakeModule();
		const policy = mod.loadFleetLiveset(f.env);
		expect(mod.gateFleetWake(policy, { project, seat: "tern:1" }, { action: "send" })).toBeNull();
		setExemptions(f.env.HOME, [activeRow("*")]);
		expect(mod.gateFleetWake(policy, { project, seat: "tern:1" }, { action: "send" }))
			.toMatchObject({ code: "FLEET_HOLD_ACTIVE" });
	} finally { await f.close(); }
});
type FixtureSeat = SeatEvidence & { refusePause?: boolean };
function controlFixture(seats: FixtureSeat[], doctorEvidence?: Partial<DoctorEvidence>) {
	const registry: HoldRow[] = [{ seat: "NeighborSeat", classes: ["NO_LANES"], decision: "individual neighbor", until: "2999-01-01T00:00:00Z" }];
	let state: ControlState | null = null;
	const counts = { registryWrites: 0, stateWrites: 0, locks: 0, sends: 0, pauses: 0, resumes: 0 };
	const calls = { pause: [] as string[], resume: [] as string[], sent: [] as string[] };
	const cloneRow = (row: HoldRow): HoldRow => ({ ...row, ...(Array.isArray(row.classes) ? { classes: [...row.classes] } : {}) });
	const cloneGoal = (goal: SeatEvidence["goal"]) => goal ? { ...goal } : null;
	const snapshot = (): SeatEvidence[] => seats.map(seat => ({ ...seat, goal: cloneGoal(seat.goal), lanes: [...seat.lanes], reservations: seat.reservations ? [...seat.reservations] : null }));
	const evidence: DoctorEvidence = {
		alarms: [{ status: "OK", detail: "fixture alarm healthy" }],
		launchd: [{ label: "com.example.omp-kit.chief", status: "OK", detail: "loaded" }],
		stale_wip: [],
		agent_root: { path: "/fixture/.omp", volume: "1", expected_volume: "/fixture", status: "OK", detail: "on expected volume" },
		...doctorEvidence,
	};
	const effects: FleetControlEffects = {
		now: () => Date.parse("2026-12-30T12:00:00Z"),
		registryPath: () => "/fixture/chief/podboss-exempt.json",
		readRegistry: () => ({ status: "ok", rows: registry.map(cloneRow), path: "/fixture/chief/podboss-exempt.json" }),
		writeRegistry: rows => { counts.registryWrites++; registry.length = 0; registry.push(...rows.map(cloneRow)); },
		readState: () => ({ status: "ok", state: state ? JSON.parse(JSON.stringify(state)) as ControlState : null }),
		writeState: next => { counts.stateWrites++; state = next ? JSON.parse(JSON.stringify(next)) as ControlState : null; },
		lock: async () => { counts.locks++; return { release() {} }; },
		seats: async () => ({ rows: snapshot(), errors: [] }),
		postWip: async seat => { counts.sends++; calls.sent.push(seat.seat); return { delivered: true }; },
		pauseGoal: async seat => {
			counts.pauses++; calls.pause.push(seat.seat);
			const target = seats.find(item => item.seat === seat.seat)!;
			if (target.refusePause) return { status: "REFUSED", goal_id: target.goal?.id ?? null, detail: "fixture refusal" };
			if (!target.goal || target.goal.status === "none") return { status: "NO_GOAL", goal_id: null };
			if (target.goal.status === "paused") return { status: "ALREADY_PAUSED", goal_id: target.goal.id };
			target.goal = { ...target.goal, status: "paused" };
			return { status: "PAUSED", goal_id: target.goal.id };
		},
		resumeGoal: async (seat, goalId) => {
			counts.resumes++; calls.resume.push(seat.seat);
			const target = seats.find(item => item.seat === seat.seat)!;
			if (!target.goal || target.goal.id !== goalId) return { status: "INDEPENDENT", goal_id: target.goal?.id ?? null };
			if (target.goal.status === "active") return { status: "ACTIVE", goal_id: goalId };
			if (target.goal.status !== "paused") return { status: "NO_GOAL", goal_id: null };
			target.goal = { ...target.goal, status: "active" };
			return { status: "ACTIVE", goal_id: goalId };
		},
		doctor: async () => ({ ...evidence, alarms: [...evidence.alarms], launchd: [...evidence.launchd], stale_wip: evidence.stale_wip ? [...evidence.stale_wip] : null }),
	};
	return { effects, registry, counts, calls, getState: () => state };
}
const controlSeat = (overrides: Partial<FixtureSeat> & Pick<FixtureSeat, "seat" | "agent" | "goal">): FixtureSeat => ({
	project: `/fixture/${overrides.agent}`, session: overrides.agent, observed: true, reason: null, lanes: [], reservations: [],
	last_close: "closed 5m ago", composer: "empty", busy: false, publication: false, stale_wip: null, ...overrides,
});
const applyFlags = (...extra: [string, string | true][]) => new Map<string, string | true>([["--apply", true], ["--yes", true], ...extra]);

test("FLEETCTL1 fleet pause has native help and dry-run grammar", async () => {
	const f = fixture();
	try {
		const help = await runFixtureAsync([process.execPath, CLI, "fleet", "pause", "--help"], { env: f.env, cwd: import.meta.dir, floor_s: fixtureDeadlineS(30) });
		const helpOut = new TextDecoder().decode(help.stdout), helpErr = new TextDecoder().decode(help.stderr);
		expect(help.rc, helpOut + helpErr).toBe(0);
		expect(helpOut).toContain("Usage: omp-kit fleet pause --until ISO");
		for (const flag of ["--until", "--reason", "--seat", "--dry-run", "--apply", "--yes"]) expect(helpOut).toContain(flag);
		const dry = await runFixtureAsync([process.execPath, CLI, "fleet", "pause", "--dry-run", "--json"], { env: f.env, cwd: import.meta.dir, floor_s: fixtureDeadlineS(30) });
		expect(dry.rc).toBe(2);
		const body = JSON.parse(new TextDecoder().decode(dry.stdout));
		expect(body.errors?.[0]?.code).toBe("UNTIL_REQUIRED");
		expect(JSON.stringify(body)).not.toContain("UNKNOWN_SUBCOMMAND");
	} finally { await f.close(); }
});

test("FLEETCTL1 resume reads back every goal active and never changes identities", async () => {
	const seats = [
		controlSeat({ seat: "tern:1", agent: "Alpha", goal: { id: "goal-a", status: "active", objective: "A" }, lanes: ["tern:2"] }),
		controlSeat({ seat: "tern:2", agent: "Beta", goal: { id: "goal-b", status: "active", objective: "B" } }),
		controlSeat({ seat: "tern:3", agent: "Gamma", goal: { id: "goal-c", status: "paused", objective: "C" } }),
	];
	const fx = controlFixture(seats);
	const paused = await runFleetControlVerb("pause", applyFlags(["--until", "2999-01-01T00:00:00Z"], ["--reason", "fixture pause"]), { effects: fx.effects });
	expect(paused.code, JSON.stringify(paused)).toBe(0);
	expect(paused.data.overall).toBe("COMPLETE");
	expect(fx.registry).toHaveLength(2);
	expect(fx.getState()?.goals.map(goal => [goal.seat, goal.goal_id])).toEqual([["tern:1", "goal-a"], ["tern:2", "goal-b"]]);
	expect(seats[2]!.goal?.status).toBe("paused");
	const beforeWrites = { ...fx.counts };
	const beforeRegistry = JSON.stringify(fx.registry);
	const dry = await runFleetControlVerb("resume", new Map([["--dry-run", true]]), { effects: fx.effects });
	expect(dry.code).toBe(0);
	expect(dry.data).toMatchObject({ overall: "PLAN", dry_run: true, writes: 0, sends: 0 });
	expect(fx.counts).toEqual(beforeWrites);
	expect(JSON.stringify(fx.registry)).toBe(beforeRegistry);
	expect(seats.slice(0, 2).every(seat => seat.goal?.status === "paused")).toBe(true);
	const resumed = await runFleetControlVerb("resume", applyFlags(), { effects: fx.effects });
	expect(resumed.code, JSON.stringify(resumed)).toBe(0);
	expect(resumed.data.overall).toBe("COMPLETE");
	expect(seats[0]!.goal).toMatchObject({ id: "goal-a", status: "active" });
	expect(seats[1]!.goal).toMatchObject({ id: "goal-b", status: "active" });
	expect(seats[2]!.goal).toMatchObject({ id: "goal-c", status: "paused" });
	expect(fx.calls.resume).toEqual(["tern:1", "tern:2"]);
	expect(fx.calls.pause).toEqual(["tern:1", "tern:2", "tern:3"]);
	expect(fx.registry).toEqual([{ seat: "NeighborSeat", classes: ["NO_LANES"], decision: "individual neighbor", until: "2999-01-01T00:00:00Z" }]);
	expect(fx.getState()).toBeNull();
});

test("FLEETCTL1 pause reports busy and refused seats as partial without interrupting publication", async () => {
	const seats = [
		controlSeat({ seat: "tern:1", agent: "Alpha", goal: { id: "goal-a", status: "active" } }),
		controlSeat({ seat: "tern:2", agent: "Beta", goal: { id: "goal-b", status: "active" }, busy: true }),
		controlSeat({ seat: "tern:3", agent: "Gamma", goal: { id: "goal-c", status: "active" }, publication: true }),
		controlSeat({ seat: "tern:4", agent: "Delta", goal: { id: "goal-d", status: "active" }, refusePause: true }),
	];
	const fx = controlFixture(seats);
	const result = await runFleetControlVerb("pause", applyFlags(["--until", "2999-01-01T00:00:00Z"]), { effects: fx.effects });
	expect(result.code).toBe(1);
	expect(result.data.overall).toBe("PARTIAL");
	expect(result.data.partial).toBe(true);
	const rows = result.data.seats as { seat: string; status: string; goal_id_after: string | null }[];
	expect(rows.map(row => row.status)).toEqual(["PAUSED", "BUSY", "BUSY", "REFUSED"]);
	expect(fx.calls.pause).toEqual(["tern:1", "tern:4"]);
	expect(fx.getState()?.goals.map(goal => goal.goal_id)).toEqual(["goal-a"]);
	expect(seats[1]!.goal?.status).toBe("active");
	expect(seats[2]!.goal?.status).toBe("active");
});

test("FLEETCTL1 dry-run pause writes nothing and sends nothing", async () => {
	const seats = [controlSeat({ seat: "tern:1", agent: "Alpha", goal: { id: "goal-a", status: "active" }, lanes: ["tern:2"] })];
	const fx = controlFixture(seats);
	const result = await runFleetControlVerb("pause", new Map([["--until", "2999-01-01T00:00:00Z"], ["--dry-run", true]]), { effects: fx.effects });
	expect(result.code).toBe(0);
	expect(result.data).toMatchObject({ overall: "PLAN", dry_run: true, writes: 0, sends: 0 });
	expect(fx.counts).toMatchObject({ registryWrites: 0, stateWrites: 0, locks: 0, sends: 0, pauses: 0, resumes: 0 });
	expect(fx.registry).toHaveLength(1);
	expect(seats[0]!.goal?.status).toBe("active");
});

test("FLEETCTL1 observe and doctor distinguish unseen from healthy and never mutate", async () => {
	const seats = [
		controlSeat({ seat: "tern:1", agent: "Alpha", goal: { id: "goal-a", status: "active" }, reservations: ["src/a.ts"] }),
		controlSeat({ seat: "tern:2", agent: "Beta", goal: null, observed: false, reason: "Tern observation unavailable", lanes: [] }),
	];
	const unseen = controlFixture(seats);
	const observed = await runFleetControlVerb("observe", new Map(), { effects: unseen.effects });
	expect(observed.code).toBe(1);
	expect(observed.data.overall).toBe("INCOMPLETE");
	expect((observed.data.seats as { seat: string; observed: string }[]).map(row => [row.seat, row.observed])).toEqual([["tern:1", "SEEN"], ["tern:2", "UNSEEN"]]);
	expect(unseen.counts).toMatchObject({ registryWrites: 0, stateWrites: 0, locks: 0, sends: 0, pauses: 0, resumes: 0 });
	const doctorUnseenFx = controlFixture([seats[0]!], { alarms: [{ status: "UNSEEN", detail: "No local alarm state" }], stale_wip: null });
	const doctorUnseen = await runFleetControlVerb("doctor", new Map(), { effects: doctorUnseenFx.effects });
	expect(doctorUnseen.code).toBe(3);
	expect(doctorUnseen.data.overall).toBe("INCOMPLETE");
	expect((doctorUnseen.data.checks as { component: string; status: string }[]).some(check => check.component === "alarm" && check.status === "UNSEEN")).toBe(true);
	expect(doctorUnseenFx.counts).toMatchObject({ registryWrites: 0, stateWrites: 0, locks: 0, sends: 0, pauses: 0, resumes: 0 });
	const healthySeats = [seats[0]!];
	const healthy = controlFixture(healthySeats);
	const doctorOk = await runFleetControlVerb("doctor", new Map([["--expected-volume", "/fixture"]]), { effects: healthy.effects });
	expect(doctorOk.code, JSON.stringify(doctorOk)).toBe(0);
	expect(doctorOk.data.overall).toBe("OK");
	expect(healthy.counts).toMatchObject({ registryWrites: 0, stateWrites: 0, locks: 0, sends: 0, pauses: 0, resumes: 0 });
	const readOnly = await runFleetControlVerb("observe", applyFlags(), { effects: healthy.effects });
	expect(readOnly.code).toBe(2);
	expect(readOnly.errors?.[0]?.code).toBe("FLEET_READ_ONLY");
});
