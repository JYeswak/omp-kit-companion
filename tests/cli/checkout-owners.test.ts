import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	activeStampsForSeat, appendOwnerReceipt, buildOwnerStamp, CHECKOUT_OWNER_CAP, checkoutReceiptId,
	checkoutSettleArgv, ownerStampForName, ownerStampsDir, readOwnerReceipts, readOwnerStamps,
	validateOwnerReceipt, validateOwnerStamp, type CheckoutOwnerStampV1,
} from "../../src/checkout-owners.ts";
import {
	__testing, brokerStateDir, countUnstampedCheckouts, createOwnerCheckout, loadBrokerSeats, ovnfsOwnerBinary,
	type BrokerContext, type EnrolledSeat,
} from "../../src/checkout-broker.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

afterEach(() => {
	__testing.skipLock = false;
	__testing.allowUnstamped = false;
	__testing.skipStampWrite = false;
	__testing.lsFailureAsEmpty = false;
	cleanupAllOwnedTmp();
}, fixtureDeadlineS(30) * 1000);

const REPO = resolve(import.meta.dir, "../..");
const CLI = join(REPO, "src", "cli.ts");
const TOKEN = "fixture-seat-token-0001";
const TOKEN_HASH = createHash("sha256").update(TOKEN, "utf8").digest("hex");
const NOW = Date.parse("2026-12-21T12:00:00Z");

const FAKE_OVNFS = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dir;
const rowsFile = join(dir, "rows.json");
const log = join(dir, "calls.log");
appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");
let rows = existsSync(rowsFile) ? JSON.parse(readFileSync(rowsFile, "utf8")) : [];
const args = process.argv.slice(2);
if (args[0] === "new") {
	const name = args[args.indexOf("--name") + 1];
	rows.push({ name, id: "instance-" + name, path: "/checkouts/" + name, source: process.cwd(), dirty: true });
	writeFileSync(rowsFile, JSON.stringify(rows));
	console.log(JSON.stringify({ ok: true, name }));
	process.exit(0);
}
if (args[0] === "ls") {
	if (existsSync(join(dir, "fail-ls"))) { console.error("ovnfs ls failed"); process.exit(1); }
	console.log(JSON.stringify({ checkouts: rows }));
	process.exit(0);
}
if (args[0] === "rm") {
	rows = rows.filter((row: { name: string }) => row.name !== args[1]);
	writeFileSync(rowsFile, JSON.stringify(rows));
	process.exit(0);
}
console.log(JSON.stringify({ ok: false, argv: args }));
process.exit(2);
`;

type Fixture = {
	root: string;
	home: string;
	xdg: string;
	source: string;
	ownerRoot: string;
	stateDir: string;
	brokerDir: string;
	bin: string;
	rowsFile: string;
	callsFile: string;
	seats: EnrolledSeat[];
	context: BrokerContext;
	env: Record<string, string>;
};

function makeFixture(): Fixture {
	const root = ownedTmp("owner-cap", { root: join(REPO, "var", "agent-tmp"), bead: "ompkit-4ssfue.1" }).path;
	const home = join(root, "home");
	const xdg = join(home, ".local", "state");
	const source = join(root, "project");
	const stateDir = join(xdg, "omp-kit");
	const ownerRoot = join(stateDir, "ovnfs-owner");
	const brokerDir = brokerStateDir(ownerRoot);
	const binDir = join(root, "bin");
	for (const dir of [home, home + "/.local", xdg, stateDir, ownerRoot, ownerStampsDir(ownerRoot), brokerDir, source, binDir]) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		chmodSync(dir, 0o700);
	}
	const bin = join(binDir, "ovnfs");
	writeFileSync(bin, FAKE_OVNFS, { mode: 0o700 });
	chmodSync(bin, 0o700);
	const seats: EnrolledSeat[] = [{ principal: "fixture-principal", seat: "seat-a", token_sha256: TOKEN_HASH }];
	writeFileSync(join(brokerDir, "seats.json"), `${JSON.stringify({ schema_version: 1, seats }, null, 2)}\n`, { mode: 0o600 });
	writeFileSync(join(brokerDir, "seat.json"), `${JSON.stringify({ schema_version: 1, principal: "fixture-principal", seat: "seat-a", token: TOKEN }, null, 2)}\n`, { mode: 0o600 });
	const context: BrokerContext = {
		root: ownerRoot, stateDir, seats, ovnfsBin: bin, now: () => NOW,
		session: "session-fixture", pid: process.pid, processStart: "Thu Dec 21 12:00:00 2026",
	};
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = home;
	env.XDG_STATE_HOME = xdg;
	env.OMP_KIT_OVNFS_BIN = bin;
	env.PI_SESSION_ID = "session-fixture";
	env.USER = "fixture-principal";
	return { root, home, xdg, source, ownerRoot, stateDir, brokerDir, bin,
		rowsFile: join(binDir, "rows.json"), callsFile: join(binDir, "calls.log"), seats, context, env };
}

function seedStamp(f: Fixture, index: number, seat = "seat-a"): CheckoutOwnerStampV1 {
	const n = String(index).padStart(2, "0");
	const stamp = buildOwnerStamp({
		instance: `00000000-0000-4000-8000-0000000000${n}`, name: `seed-${n}`, source: f.source,
		base: null, seat, session: "session-fixture", pid: 999999, process_start: "seed-start",
		bead: `ompkit-seed.${index}`, purpose: "build", nowMs: NOW - (100 - index) * 60_000, leaseMs: 8 * 3_600_000,
	});
	writeFileSync(join(ownerStampsDir(f.ownerRoot), `${stamp.instance}.json`), `${JSON.stringify(stamp)}\n`, { mode: 0o600 });
	const rows = fakeRows(f);
	if (!rows.some((row) => row.name === stamp.name)) {
		rows.push({ name: stamp.name, path: join(f.root, "checkouts", stamp.name), source: f.source, dirty: false });
		writeFileSync(f.rowsFile, JSON.stringify(rows));
	}
	return stamp;
}

function create(f: Fixture, bead: string, name?: string) {
	return createOwnerCheckout(f.context, {
		credential: TOKEN, bead, purpose: "build", source: f.source, ...(name === undefined ? {} : { name }),
	});
}

function fakeRows(f: Fixture): { name: string; source: string }[] {
	return existsSync(f.rowsFile) ? JSON.parse(readFileSync(f.rowsFile, "utf8")) as { name: string; source: string }[] : [];
}

function fakeCalls(f: Fixture): string[][] {
	return existsSync(f.callsFile) ? readFileSync(f.callsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]) : [];
}

async function cli(f: Fixture, argv: string[]) {
	const result = await runFixture([process.execPath, CLI, ...argv], { cwd: f.source, env: f.env, floor_s: fixtureDeadlineS(30) });
	return { rc: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
}

function cliEnvelope(stdout: string): { ok: boolean; data: Record<string, unknown>; errors: { code: string; message: string; remediation: string }[]; meta: { verification: string } } {
	return JSON.parse(stdout.trim()) as { ok: boolean; data: Record<string, unknown>; errors: { code: string; message: string; remediation: string }[]; meta: { verification: string } };
}

/** T1 control assertions: each returns true only when the named consumer assertion holds. */
async function capControl(): Promise<boolean> {
	const f = makeFixture();
	for (let i = 1; i <= 7; i++) seedStamp(f, i);
	const eighth = await create(f, "ompkit-fourth.8");
	if (!eighth.ok || eighth.stamp.name !== eighth.name || fakeRows(f).length !== 8) return false;
	if (validateOwnerStamp(eighth.stamp).length !== 0) return false;
	const stampText = JSON.parse(readFileSync(eighth.stamp_path, "utf8")) as unknown;
	if (validateOwnerStamp(stampText).length !== 0) return false;
	const ledger = readOwnerReceipts(f.ownerRoot);
	if (ledger.invalid.length !== 0 || ledger.receipts.length !== 1 || ledger.receipts[0]?.action !== "created") return false;
	const ninth = await create(f, "ompkit-fourth.9");
	if (ninth.ok || ninth.code !== "CHECKOUT_CAP" || ninth.rc !== 10) return false;
	const oldest = ninth.data?.oldest as { name?: string; settle_argv?: string[] } | undefined;
	const oldestStamp = readOwnerStamps(f.ownerRoot).stamps.find((stamp) => stamp.name === "seed-01");
	if (!oldestStamp || oldest?.name !== "seed-01") return false;
	if (JSON.stringify(oldest?.settle_argv) !== JSON.stringify(checkoutSettleArgv("seed-01"))) return false;
	if (ninth.message.includes("seed-01") === false || ninth.remediation.includes("ovnfs rm seed-01") === false) return false;
	if (fakeRows(f).length !== 8 || fakeCalls(f).some((argv) => argv.includes("ompkit-fourth.9"))) return false;
	// Acceptance: remove the oldest checkout with the named remedy; next admission is allowed and the stale stamp is pruned.
	const remedy = runSync([f.bin, ...checkoutSettleArgv("seed-01").slice(1)], { cwd: f.source, deadline_s: fixtureDeadlineS(10), max_output_bytes: 1 << 20 });
	if (remedy.rc !== 0) return false;
	const tenth = await create(f, "ompkit-fourth.10");
	if (!tenth.ok || tenth.stamp.name !== tenth.name) return false;
	if (existsSync(join(ownerStampsDir(f.ownerRoot), `${oldestStamp.instance}.json`))) return false;
	if (fakeRows(f).length !== 8) return false;
	return true;
}

async function concurrentControl(): Promise<boolean> {
	const f = makeFixture();
	for (let i = 1; i <= 7; i++) seedStamp(f, i);
	const [a, b] = await Promise.all([create(f, "ompkit-race.a", "race-a"), create(f, "ompkit-race.b", "race-b")]);
	const admitted = [a, b].filter((result) => result.ok);
	const refused = [a, b].filter((result) => !result.ok);
	if (admitted.length !== 1 || refused.length !== 1) return false;
	if (refused[0]?.ok !== false || refused[0].code !== "CHECKOUT_CAP") return false;
	const stamps = readOwnerStamps(f.ownerRoot).stamps;
	if (activeStampsForSeat(stamps, "seat-a").length !== CHECKOUT_OWNER_CAP) return false;
	return fakeRows(f).length === 8;
}

async function unstampedControl(): Promise<boolean> {
	const f = makeFixture();
	const raw = runSync([f.bin, "new", "--name", "raw"], { cwd: f.source, deadline_s: fixtureDeadlineS(10), max_output_bytes: 1 << 20 });
	if (raw.rc !== 0 || fakeRows(f).length !== 1) return false;
	const before = countUnstampedCheckouts(f.context, f.source);
	const result = await create(f, "ompkit-raw.1", "broker-next");
	return before === 1 && result.ok && countUnstampedCheckouts(f.context, f.source) === 1
		&& ownerStampForName(readOwnerStamps(f.ownerRoot).stamps, "raw") === null
		&& fakeRows(f).length === 2;
}

async function lsFailureControl(): Promise<boolean> {
	const f = makeFixture();
	writeFileSync(join(f.root, "bin", "fail-ls"), "1", { mode: 0o600 });
	const result = await create(f, "ompkit-lsfail.1");
	return !result.ok && result.code === "CHECKOUT_STATE_UNREADABLE" && fakeRows(f).length === 0;
}

async function installerControl(): Promise<boolean> {
	const f = makeFixture();
	const workspace = join(f.root, "workspace");
	const rollback = join(f.root, "rollback");
	const fakeBin = join(f.root, "fake-launchctl-bin");
	for (const dir of [workspace, rollback]) { mkdirSync(dir, { mode: 0o700 }); chmodSync(dir, 0o700); }
	const launchLog = join(f.root, "launchctl.log");
	mkdirSync(fakeBin, { recursive: true, mode: 0o700 });
	chmodSync(fakeBin, 0o700);
	const launchctl = join(fakeBin, "launchctl");
	writeFileSync(launchctl, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$LAUNCHCTL_LOG\"\nexit 0\n", { mode: 0o700 });
	chmodSync(launchctl, 0o700);
	const seatMap = join(f.root, "seat-map.json");
	writeFileSync(seatMap, `${JSON.stringify({ schema_version: 1, seats: [{ principal: "fixture-principal", seat: "seat-a", token: TOKEN }] })}\n`, { mode: 0o600 });
	const preflight = join(f.root, "preflight.json");
	writeFileSync(preflight, '{"ok":true}\n', { mode: 0o600 });
	const installer = join(REPO, "scripts", "install-ovnfs-broker.sh");
	const env = {
		...f.env, HOME: f.home, XDG_STATE_HOME: f.xdg, BROKER_PRINCIPAL: "fixture-principal",
		OMP_KIT_BIN: "/usr/bin/true", LAUNCHCTL_LOG: launchLog, PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
	};
	const run = (argv: string[]) => runFixture(["sh", installer, ...argv], { cwd: f.root, env, floor_s: fixtureDeadlineS(20) });
	const provision = await run(["provision", "--workspace", workspace, "--rollback", rollback]);
	if (provision.rc !== 0) return false;
	const marker = () => { try { return readFileSync(join(rollback, "provisioned"), "utf8").trim(); } catch { return ""; } };
	if (marker() !== "1") return false;
	const enroll = await run(["enroll", "--workspace", workspace, "--seat-map", seatMap, "--rollback", rollback]);
	if (enroll.rc !== 0 || marker() !== "1") return false;
	const cutover = await run(["cutover", "--workspace", workspace, "--preflight", preflight, "--rollback", rollback]);
	if (cutover.rc !== 0 || marker() !== "1") return false;
	const rollbackRun = await run(["rollback", "--workspace", workspace, "--rollback", rollback]);
	if (rollbackRun.rc !== 0) return false;
	const calls = existsSync(launchLog) ? readFileSync(launchLog, "utf8").trim().split("\n") : [];
	const bootouts = calls.filter((line) => line.includes("bootout")).length;
	const bootstraps = calls.filter((line) => line.includes("bootstrap")).length;
	return bootouts >= 1 && bootstraps >= 3 && existsSync(join(f.home, "Library", "LaunchAgents", "ai.zeststream.ovnfs-broker.plist"));
}

async function stampControl(): Promise<boolean> {
	const f = makeFixture();
	for (let i = 1; i <= 7; i++) seedStamp(f, i);
	const created = await create(f, "ompkit-stamp.8", "stamp-08");
	if (!created.ok || !existsSync(created.stamp_path)) return false;
	if (readOwnerStamps(f.ownerRoot).stamps.length !== 8) return false;
	const receipt: Parameters<typeof appendOwnerReceipt>[1] = {
		schema_version: 1, receipt: checkoutReceiptId(created.instance, created.stamp.created_at), instance: created.instance,
		name: created.name, seat: "seat-a", bead: created.stamp.bead, purpose: "build", action: "created",
		at: created.stamp.created_at, code: null,
	};
	const duplicate = appendOwnerReceipt(f.ownerRoot, receipt);
	return !duplicate.ok && duplicate.code === "DUPLICATE_RECEIPT";
}

test("owner-cap control", async () => {
	expect(await capControl()).toBe(true);
	expect(await concurrentControl()).toBe(true);
	expect(await unstampedControl()).toBe(true);
	expect(await stampControl()).toBe(true);
	expect(await lsFailureControl()).toBe(true);
	expect(await installerControl()).toBe(true);

	const f = makeFixture();
	for (let i = 1; i <= 7; i++) seedStamp(f, i);
	const shim = join(REPO, "scripts", "ovnfs-shim.sh");
	const shimBin = join(f.root, "shimbin");
	mkdirSync(shimBin, { mode: 0o700 });
	chmodSync(shimBin, 0o700);
	symlinkSync(shim, join(shimBin, "ovnfs"));
	const shellEnv = { ...f.env, PATH: `${shimBin}:${join(f.root, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin` };
	const shimEntry = join(shimBin, "ovnfs");
	const rawShell = runFixture([shimEntry, "new", "--name", "raw-shell"], { cwd: f.source, env: shellEnv, floor_s: fixtureDeadlineS(10) });
	expect(rawShell.rc).toBe(2);
	expect(new TextDecoder().decode(rawShell.stderr)).toContain("omp-kit checkout new");
	expect(fakeRows(f).some((row) => row.name === "raw-shell")).toBe(false);
	const isolated = runFixture([shimEntry, "new", "--mount", join(f.root, "private-mount"), "--name", "isolated"], { cwd: f.source, env: shellEnv, floor_s: fixtureDeadlineS(10) });
	expect(isolated.rc).toBe(0);
	expect(fakeRows(f).some((row) => row.name === "isolated")).toBe(true);

	// T11: the typed CLI emits the stamp, receipt and schema-valid JSON, and refuses malformed, budget and duplicate inputs.
	const c = makeFixture();
	const help = await cli(c, ["checkout", "--help"]);
	expect(help.rc).toBe(0);
	expect(help.stdout).toContain("checkout new");
	const created = await cli(c, ["checkout", "new", "--bead", "ompkit-cli.1", "--purpose", "build", "--name", "cli-01", "--lease", "8h", "--json"]);
	expect(created.rc, created.stderr).toBe(0);
	const envelope = cliEnvelope(created.stdout);
	expect(envelope.ok).toBe(true);
	expect(envelope.meta.verification).toBe("PERFORMED");
	expect(envelope.data.overall).toBe("CREATED");
	expect(validateOwnerStamp(envelope.data.stamp).length).toBe(0);
	expect(typeof envelope.data.stamp_path).toBe("string");
	expect(validateOwnerReceipt(readOwnerReceipts(c.ownerRoot).receipts[0]).length).toBe(0);
	const malformed = await cli(c, ["checkout", "new", "--bead", "ompkit-cli.2", "--purpose", "build", "--lease", "0h", "--json"]);
	expect(malformed.rc).toBe(2);
	expect(cliEnvelope(malformed.stdout).errors[0]?.code).toBe("CHECKOUT_OWNER_INVALID");
	expect(cliEnvelope(malformed.stdout).errors[0]?.message).toContain("--lease");
	const budget = await cli(c, ["checkout", "new", "--bead", "ompkit-cli.3", "--purpose", "build", "--lease", "73h", "--json"]);
	expect(budget.rc).toBe(2);
	expect(cliEnvelope(budget.stdout).errors[0]?.message).toContain("between 1 minute and 72 hours");
	const unknown = await cli(c, ["checkout", "new", "--bead", "ompkit-cli.4", "--bogus", "--json"]);
	expect(unknown.rc).toBe(2);
	expect(cliEnvelope(unknown.stdout).errors[0]?.code).toBe("UNKNOWN_FLAG");
	const missingCredential = { ...c.env, XDG_STATE_HOME: join(c.root, "empty-state") };
	const noSeat = await runFixture([process.execPath, CLI, "checkout", "new", "--bead", "ompkit-cli.5", "--purpose", "build", "--json"], {
		cwd: c.source, env: missingCredential, floor_s: fixtureDeadlineS(30),
	});
	expect(noSeat.rc).toBe(2);
	expect(cliEnvelope(new TextDecoder().decode(noSeat.stdout)).errors[0]?.code).toBe("CHECKOUT_NOT_ENROLLED");

	// The ledger is typed and rejects malformed/duplicate IDs; a duplicate never records a second outcome.
	const ledger = readOwnerReceipts(c.ownerRoot).receipts;
	expect(ledger.length).toBe(1);
	const badReceipt = { ...ledger[0]!, receipt: "not-a-receipt" };
	expect(validateOwnerReceipt(badReceipt).length).toBeGreaterThan(0);
	expect(appendOwnerReceipt(c.ownerRoot, badReceipt).ok).toBe(false);
	const duplicate = appendOwnerReceipt(c.ownerRoot, { ...ledger[0]!, action: "refused", code: "X" });
	expect(duplicate.ok).toBe(false);
	expect(duplicate.ok === false ? duplicate.code : "").toBe("DUPLICATE_RECEIPT");
	expect(loadBrokerSeats({ schema_version: 1, seats: [] })).toEqual([]);
	expect(ovnfsOwnerBinary({ home: c.home, env: c.env })).toBe(c.bin);
}, fixtureDeadlineS(90) * 1000);

test("owner-cap plants", async () => {
	expect(await capControl()).toBe(true);
	expect(await concurrentControl()).toBe(true);
	expect(await unstampedControl()).toBe(true);
	expect(await stampControl()).toBe(true);
	expect(await lsFailureControl()).toBe(true);
	expect(await installerControl()).toBe(true);

	// Plant 0: ls failure read as an empty list admits creation instead of refusing CHECKOUT_STATE_UNREADABLE.
	try {
		__testing.lsFailureAsEmpty = true;
		expect(await lsFailureControl()).toBe(false);
	} finally { __testing.lsFailureAsEmpty = false; }

	// Plant 1: omit the cap lock one at a time; both concurrent 7→8 requests are admitted and the cap assertion fails.
	try {
		__testing.skipLock = true;
		expect(await concurrentControl()).toBe(false);
	} finally { __testing.skipLock = false; }

	// Plant 2: grant raw managed-state access; the missing stamp check is skipped and the CHECKOUT_UNSTAMPED assertion fails.
	try {
		__testing.allowUnstamped = true;
		expect(await unstampedControl()).toBe(false);
	} finally { __testing.allowUnstamped = false; }

	// Plant 3: omit the stamp write; creation succeeds without the schema-1 stamp and the stamp assertion fails.
	try {
		__testing.skipStampWrite = true;
		expect(await stampControl()).toBe(false);
	} finally { __testing.skipStampWrite = false; }

	// Restored seams: each named assertion holds again.
	expect(await concurrentControl()).toBe(true);
	expect(await unstampedControl()).toBe(true);
	expect(await stampControl()).toBe(true);
	expect(await lsFailureControl()).toBe(true);
}, fixtureDeadlineS(90) * 1000);
