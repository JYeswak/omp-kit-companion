import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	__testing, ownerFromEnv, tapBegin, tapBind,
} from "../../src/checkout-tap.ts";
import {
	buildOwnerStamp, checkoutOwnerRoot, instanceId, readOwnerStamps, writeOwnerStamp,
} from "../../src/checkout-owners.ts";
import { incarnationSync } from "../../src/kitlib/proc.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

afterEach(() => {
	__testing.skipCap = false;
	__testing.countDeadAsLive = false;
	__testing.skipStamp = false;
	__testing.omitTicket = false;
	__testing.skipUnreadableStart = false;
	cleanupAllOwnedTmp();
});

const NOW = Date.parse("2026-12-24T08:00:00Z");
const REPO = resolve(join(import.meta.dir, "..", ".."));
const LIVE_PID = process.pid;
const LIVE_START = incarnationSync(LIVE_PID)?.start ?? "";
const OWNER_ENV: NodeJS.ProcessEnv = {
	AGENT_NAME: "HelperSeat", PI_SESSION_ID: "session-helper", OMP_KIT_TICKET: "ompkit-tap.1",
	PI_TERMINAL_OWNER_PID: String(LIVE_PID), OMP_BASH_SESSION: `session-helper@${LIVE_PID}`, PI_TOOL_CALL_ID: "call-1",
};

function fixture(label: string): { root: string; home: string; xdg: string; ownerRoot: string } {
	const root = ownedTmp(`checkout-tap-${label}`, { root: join(REPO, "var", "agent-tmp"), bead: "v6-tap" }).path;
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const ownerRoot = checkoutOwnerRoot({ home, xdgStateHome: xdg });
	mkdirSync(join(ownerRoot, "stamps"), { recursive: true, mode: 0o700 });
	return { root, home, xdg, ownerRoot };
}

function seedStamp(ownerRoot: string, name: string, mode: "live" | "dead", createdMs: number): void {
	const stamp = buildOwnerStamp({
		instance: instanceId(), name, source: REPO, base: null, seat: "HelperSeat", session: "session-helper",
		pid: mode === "live" ? LIVE_PID : 2147483646, process_start: mode === "live" ? LIVE_START : "dead-process-start",
		bead: "ompkit-tap.1", purpose: "verify", nowMs: createdMs, leaseMs: 8 * 3_600_000,
	});
	writeOwnerStamp(ownerRoot, stamp);
}

function capControl(): boolean {
	const f = fixture("cap");
	for (let i = 1; i <= 7; i++) seedStamp(f.ownerRoot, `helper-live-${i}`, "live", NOW + i);
	seedStamp(f.ownerRoot, "helper-dead-1", "dead", NOW + 8);
	const atSeven = tapBegin({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, now: NOW + 100 });
	if (!atSeven.ok || atSeven.live !== 7 || atSeven.dead !== 1 || atSeven.unknown !== 0 || atSeven.warning !== null) return false;
	seedStamp(f.ownerRoot, "helper-live-8", "live", NOW + 9);
	const before = readOwnerStamps(f.ownerRoot).stamps.length;
	const atEight = tapBegin({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, now: NOW + 200 });
	if (!atEight.ok || atEight.live !== 8 || atEight.dead !== 1 || atEight.warning === null) return false;
	if (!atEight.warning.includes("8 live") || !atEight.warning.includes("1 dead") || !atEight.warning.includes("warning-only")) return false;
	const ninth = tapBind({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, cwd: REPO, output: "/checkouts/helper-nine", now: NOW + 250 });
	if (!ninth.ok || ninth.live !== 8 || ninth.dead !== 1 || ninth.warning === null || !ninth.warning.includes("8 live")) return false;
	if (existsSync(join(f.xdg, "omp-kit", "ovnfs-tap"))) return false;
	return readOwnerStamps(f.ownerRoot).stamps.length === before + 1;
}

function unreadableStartControl(): boolean {
	const f = fixture("unreadable-start");
	const bound = tapBind({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, cwd: REPO, output: "/checkouts/helper-unknown", now: NOW, processStart: "" });
	if (!bound.ok || bound.owner_state !== "unknown" || bound.stamp.process_start !== "unknown") return false;
	if (!bound.warnings.some(line => line.includes("Owner unknown"))) return false;
	const read = readOwnerStamps(f.ownerRoot);
	if (read.invalid.length !== 0 || read.stamps.length !== 1) return false;
	const stamp = read.stamps[0]!;
	if (stamp.name !== "helper-unknown" || stamp.process_start !== "unknown") return false;
	if ((stamp as typeof stamp & { owner_state?: string }).owner_state !== "unknown") return false;
	const cap = tapBegin({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, now: NOW + 1 });
	return cap.ok && cap.live === 0 && cap.dead === 0 && cap.unknown === 1;
}

function bindControl(): boolean {
	const f = fixture("bind");
	const initial = tapBegin({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, now: NOW });
	if (!initial.ok || initial.live !== 0) return false;
	const bound = tapBind({ home: f.home, xdgStateHome: f.xdg, env: OWNER_ENV, cwd: REPO, output: "/checkouts/helper-one", now: NOW });
	if (!bound.ok) return false;
	const read = readOwnerStamps(f.ownerRoot);
	if (read.invalid.length !== 0 || read.stamps.length !== 1) return false;
	const stamp = read.stamps[0]!;
	if (stamp.schema_version !== 1 || stamp.name !== "helper-one" || stamp.source !== REPO) return false;
	if (stamp.seat !== "HelperSeat" || stamp.session !== "session-helper" || stamp.bead !== "ompkit-tap.1") return false;
	if (stamp.pid !== LIVE_PID || stamp.process_start !== LIVE_START || stamp.purpose !== "verify") return false;
	return !existsSync(join(f.xdg, "omp-kit", "ovnfs-tap"));
}

async function disabledTapDirectExecControl(): Promise<boolean> {
	const f = fixture("disabled-tap");
	const realbin = join(f.root, "realbin");
	const shimbin = join(f.root, "shimbin");
	for (const dir of [realbin, shimbin]) mkdirSync(dir, { recursive: true });
	symlinkSync(join(REPO, "scripts", "ovnfs-shim.sh"), join(shimbin, "ovnfs"));
	const order = join(f.root, "tap.log");
	const real = join(realbin, "ovnfs");
	writeFileSync(real, `#!/bin/sh\nprintf 'real_ppid=%s real_argv=%s\\n' "$PPID" "$*"\nprintf '/checkouts/disabled\\n'\nexit 0\n`, { mode: 0o700 });
	chmodSync(real, 0o700);
	const kit = join(f.root, "omp-kit");
	writeFileSync(kit, `#!/bin/sh\nprintf 'tap %s\\n' "$*" >>"${order}"\nexit 0\n`, { mode: 0o700 });
	chmodSync(kit, 0o700);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = f.home;
	env.PATH = `${shimbin}:${realbin}:/usr/bin:/bin`;
	env.OMP_KIT_BIN = kit;
	env.OMP_KIT_TAP = "0";
	const result = runFixture([join(shimbin, "ovnfs"), "new", "--name", "disabled"], { cwd: f.root, env, floor_s: fixtureDeadlineS(15) });
	if (result.rc !== 0) return false;
	const out = new TextDecoder().decode(result.stdout);
	if (!out.includes(`real_ppid=${process.pid}`) || !out.includes("real_argv=new --name disabled")) return false;
	if (!out.includes("/checkouts/disabled")) return false;
	return !existsSync(order);
}

async function oldKitRc2Control(): Promise<boolean> {
	const f = fixture("old-kit");
	const realbin = join(f.root, "realbin");
	const shimbin = join(f.root, "shimbin");
	for (const dir of [realbin, shimbin]) mkdirSync(dir, { recursive: true });
	symlinkSync(join(REPO, "scripts", "ovnfs-shim.sh"), join(shimbin, "ovnfs"));
	const order = join(f.root, "tap.log");
	const real = join(realbin, "ovnfs");
	writeFileSync(real, `#!/bin/sh\nprintf '/checkouts/old-kit\\n'\nexit 0\n`, { mode: 0o700 });
	chmodSync(real, 0o700);
	const kit = join(f.root, "omp-kit");
	writeFileSync(kit, `#!/bin/sh\nprintf 'tap %s\\n' "$*" >>"${order}"\nprintf 'UNKNOWN_COMMAND: Unknown command: checkout\\n' >&2\nexit 2\n`, { mode: 0o700 });
	chmodSync(kit, 0o700);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = f.home;
	env.PATH = `${shimbin}:${realbin}:/usr/bin:/bin`;
	env.OMP_KIT_BIN = kit;
	delete env.OMP_KIT_TAP;
	const result = runFixture([join(shimbin, "ovnfs"), "new", "--name", "old-kit"], { cwd: f.root, env, floor_s: fixtureDeadlineS(15) });
	if (result.rc !== 0) return false;
	if (new TextDecoder().decode(result.stdout).trim() !== "/checkouts/old-kit") return false;
	if (new TextDecoder().decode(result.stderr) !== "") return false;
	const log = (await Bun.file(order).text()).trim().split("\n");
	return log.length === 1 && log[0]!.startsWith("tap checkout tap --action bind");
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

async function capWarningStderrControl(): Promise<boolean> {
	const f = fixture("cap-stderr");
	for (let i = 1; i <= 8; i++) seedStamp(f.ownerRoot, `helper-live-${i}`, "live", NOW + i);
	seedStamp(f.ownerRoot, "helper-dead-1", "dead", NOW + 9);
	const realbin = join(f.root, "realbin");
	const shimbin = join(f.root, "shimbin");
	for (const dir of [realbin, shimbin]) mkdirSync(dir, { recursive: true });
	symlinkSync(join(REPO, "scripts", "ovnfs-shim.sh"), join(shimbin, "ovnfs"));
	const real = join(realbin, "ovnfs");
	writeFileSync(real, `#!/bin/sh\nprintf '/checkouts/helper-new\\n'\nexit 0\n`, { mode: 0o700 });
	chmodSync(real, 0o700);
	const kit = join(f.root, "omp-kit");
	writeFileSync(kit, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(join(REPO, "src", "cli.ts"))} "$@"\n`, { mode: 0o700 });
	chmodSync(kit, 0o700);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = f.home;
	env.XDG_STATE_HOME = f.xdg;
	env.PATH = `${shimbin}:${realbin}:/usr/bin:/bin`;
	env.OMP_KIT_BIN = kit;
	env.OMP_KIT_TAP = "1";
	env.AGENT_NAME = "HelperSeat";
	env.PI_SESSION_ID = "session-helper";
	env.OMP_KIT_TICKET = "ompkit-tap.1";
	env.PI_TERMINAL_OWNER_PID = String(LIVE_PID);
	env.OMP_BASH_SESSION = `session-helper@${LIVE_PID}`;
	const result = runFixture([join(shimbin, "ovnfs"), "new", "--name", "helper-new"], { cwd: f.root, env, floor_s: fixtureDeadlineS(30) });
	if (result.rc !== 0) return false;
	if (new TextDecoder().decode(result.stdout).trim() !== "/checkouts/helper-new") return false;
	const expected = "Seat HelperSeat has 8 live stamped checkouts (cap 8); 1 dead and 0 unknown are counted separately; cap is warning-only for one day before gating; oldest live is helper-live-1.";
	if (new TextDecoder().decode(result.stderr) !== `${expected}\n`) return false;
	return readOwnerStamps(f.ownerRoot).stamps.length === 10;
}

async function shimControl(): Promise<boolean> {
	const f = fixture("shim");
	const realbin = join(f.root, "realbin");
	const shimbin = join(f.root, "shimbin");
	for (const dir of [realbin, shimbin]) mkdirSync(dir, { recursive: true });
	symlinkSync(join(REPO, "scripts", "ovnfs-shim.sh"), join(shimbin, "ovnfs"));
	const order = join(f.root, "order.log");
	const real = join(realbin, "ovnfs");
	writeFileSync(real, `#!/bin/sh\nprintf 'real %s\\n' "$*" >>"${order}"\nprintf '/checkouts/tapped\\n'\nexit 0\n`, { mode: 0o700 });
	chmodSync(real, 0o700);
	const tap = join(f.root, "omp-kit");
	writeFileSync(tap, `#!/bin/sh\nprintf 'tap %s\\n' "$*" >>"${order}"\ncase "$*" in *"--action bind"*) printf 'cap warning test\\n' >&2;; esac\nexit 0\n`, { mode: 0o700 });
	chmodSync(tap, 0o700);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = f.home;
	env.PATH = `${shimbin}:${realbin}:/usr/bin:/bin`;
	env.OMP_KIT_BIN = tap;
	env.OMP_KIT_TAP = "1";
	const result = runFixture([join(shimbin, "ovnfs"), "new", "--name", "tapped"], { cwd: f.root, env, floor_s: fixtureDeadlineS(15) });
	if (result.rc !== 0) return false;
	const text = new TextDecoder().decode(result.stdout).trim();
	if (text !== "/checkouts/tapped") return false;
	if (!new TextDecoder().decode(result.stderr).includes("cap warning test")) return false;
	const log = (await Bun.file(order).text()).trim().split("\n");
	const realLine = log.findIndex(line => line.startsWith("real new --name tapped"));
	const bind = log.findIndex(line => line.startsWith("tap checkout tap --action bind"));
	if (realLine < 0 || bind < realLine) return false;
	if (log.filter(line => line.startsWith("tap ")).length !== 1) return false;
	if (log.some(line => line.includes("sweep") || line.includes(" rm ") || line.includes("--action begin") || line.includes("help checkout"))) return false;
	const bindLine = log[bind] ?? "";
	if (!bindLine.includes("--output /checkouts/tapped") || !bindLine.includes("--name tapped")) return false;
	writeFileSync(order, "");
	env.OMP_KIT_TAP = "0";
	const off = runFixture([join(shimbin, "ovnfs"), "new", "--name", "tapped"], { cwd: f.root, env, floor_s: fixtureDeadlineS(15) });
	if (off.rc !== 0) return false;
	const offLog = (await Bun.file(order).text()).trim().split("\n");
	return offLog.some(line => line.startsWith("real new --name tapped")) && !offLog.some(line => line.startsWith("tap "));
}

test("checkout-tap control", async () => {
	expect(ownerFromEnv(OWNER_ENV).seat).toBe("HelperSeat");
	expect(capControl()).toBe(true);
	expect(bindControl()).toBe(true);
	expect(unreadableStartControl()).toBe(true);
	expect(await shimControl()).toBe(true);
	expect(await disabledTapDirectExecControl()).toBe(true);
	expect(await oldKitRc2Control()).toBe(true);
	expect(await capWarningStderrControl()).toBe(true);
}, fixtureDeadlineS(90) * 1000);

test("checkout-tap plants", () => {
	expect(capControl()).toBe(true);
	expect(bindControl()).toBe(true);
	expect(unreadableStartControl()).toBe(true);
	// Plant 1: dead stamps count toward the cap; the live-only control fails.
	try {
		__testing.countDeadAsLive = true;
		expect(capControl()).toBe(false);
	} finally { __testing.countDeadAsLive = false; }
	// Plant 2: no cap warning at the live cap; the warning control fails.
	try {
		__testing.skipCap = true;
		expect(capControl()).toBe(false);
	} finally { __testing.skipCap = false; }
	// Plant 3: no owner stamp is written; the schema-1 bind control fails.
	try {
		__testing.skipStamp = true;
		expect(bindControl()).toBe(false);
	} finally { __testing.skipStamp = false; }
	// Plant 4: the owner ticket is dropped from the stamp; the owner-field control fails.
	try {
		__testing.omitTicket = true;
		expect(bindControl()).toBe(false);
	} finally { __testing.omitTicket = false; }
	// Plant 5: an unreadable start is left empty; creation stamps nothing and the owner-unknown control fails.
	try {
		__testing.skipUnreadableStart = true;
		expect(unreadableStartControl()).toBe(false);
	} finally { __testing.skipUnreadableStart = false; }
}, fixtureDeadlineS(60) * 1000);
