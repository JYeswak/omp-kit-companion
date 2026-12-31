import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import type { proveTernCliSend as Send } from "../../src/send.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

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
