// PIDIDENT1 (ompkit-a0vy1) AC1: no authority decision rests on a pid. `scratch new` mints a release capability and
// returns it once; `.owner` keeps only its sha256. A later process presenting the token releases the dir whatever its
// seat or pid. Replays the 2026-10-22 incident: an eval kernel with no AGENT_NAME ran `scratch new` as a subprocess,
// got a pid owner naming that short-lived CLI, and every later `scratch release` was refused caller-not-owner.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, lstatSync, realpathSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve, delimiter, relative } from "node:path";
import { run, runSync } from "../../src/kitlib/run.ts";
import { normalizeStart, probeIncarnationSync, safePid } from "../../src/kitlib/proc.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { parseOwnerFile } from "../../src/scratch.ts";
import { fixtureDeadlineS, fixtureDiskObservation, runFixtureAsync } from "./fixture-process.ts";
import { pollUntil } from "../../src/kitlib/poll.ts";
import { worldBase } from "./scratch-world.ts";

const companion = resolve(import.meta.dir, "../..");
const cliPath = process.env.CLI_MODULE ?? join(companion, "src", "cli.ts");
// ompkit-ysf2y: worlds live on the fleet test base, outside any ovnfs checkout.
const scratchParent = worldBase();
const HAVE_LSOF = Bun.which("lsof") !== null;
// Lease ids no real seat holds, so an omp host up this test's own ancestry cannot be mistaken for them.
const SESSION = "0c0c0c0c-aaaa-7bbb-8ccc-a0a0a0a0a0a1";
const OTHER_SESSION = "0c0c0c0c-aaaa-7bbb-8ccc-a0a0a0a0a0a2";

const owned: OwnedTmp[] = [];
afterEach(() => { for (const tmp of owned.splice(0)) tmp.cleanup(); });

interface World { repo: string; home: string; root: string; io: string; owners: string }

function world(tmpRoot = scratchParent): World {
	const tmp = ownedTmp("scratch-capability", { root: tmpRoot });
	owned.push(tmp);
	const w = { repo: join(tmp.path, "repo"), home: join(tmp.path, "home"), root: "", io: join(tmp.path, "io"), owners: join(tmp.path, "leases", "session-owners") };
	w.root = join(w.repo, "var", "agent-tmp");
	for (const dir of [join(w.repo, ".git"), join(w.home, "state"), w.io, w.owners]) mkdirSync(dir, { recursive: true });
	for (const session of [SESSION, OTHER_SESSION]) writeFileSync(join(w.owners, `${session}.lock`), "");
	return w;
}

/** A tool-shell environment: no host agent unless one is given, no capability in the environment unless given. */
function envFor(w: World, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	for (const key of ["AGENT_NAME", "BR_ACTOR", "BR_AGENT_NAME", "OMP_KIT_SCRATCH_CAPABILITY", "PI_SESSION_FILE"]) delete env[key];
	return { ...env, HOME: w.home, XDG_STATE_HOME: join(w.home, "state"), OMP_KIT_SCRATCH_ROOTS: w.root,
		OMP_KIT_SESSION_OWNERS_DIR: w.owners, ...extra };
}

type Envelope = { ok?: boolean; data?: Record<string, unknown>; errors?: { code: string; message: string; remediation: string }[] };

/** One CLI subprocess of the test runner (the eval-kernel shape): it exits before the next call starts. */
async function cli(w: World, args: string[], extra: Record<string, string> = {}, json = true): Promise<{ code: number | null; stdout: string; stderr: string; envelope: Envelope | null }> {
	const out = await run([process.execPath, cliPath, ...args, ...(json ? ["--json"] : [])], { cwd: w.repo, env: envFor(w, extra), deadline_s: 120 });
	const stdout = new TextDecoder().decode(out.stdout);
	let envelope: Envelope | null = null;
	try { envelope = JSON.parse(stdout) as Envelope; } catch { envelope = null; }
	return { code: out.rc, stdout, stderr: new TextDecoder().decode(out.stderr), envelope };
}

/**
 * One CLI subprocess run as a seat: a fresh shell holding the omp session lease `session` (fd 9) and naming `agent`,
 * detached from this test's process tree before the CLI starts (its own process group, parent gone, so launchd
 * adopts it). The only lease in its ancestry is the planted one, whatever seat runs this test.
 */
let tag = 0;
async function seatCli(w: World, agent: string, session: string, args: string[], extra: Record<string, string> = {}): Promise<{ code: number; envelope: Envelope }> {
	const id = `seat-${++tag}`;
	const out = join(w.io, `${id}.out`), done = join(w.io, `${id}.code`);
	const script = [
		"set -m",
		'launcher=$$',
		'( while kill -0 "$launcher" 2>/dev/null; do sleep 0.05; done',
		'  exec 9<>"$LOCK"',
		'  "$BUN" "$CLI" "$@" --json >"$OUT" 2>/dev/null </dev/null',
		'  echo $? >"$DONE.tmp"; mv "$DONE.tmp" "$DONE" ) </dev/null >/dev/null 2>&1 &',
	].join("\n");
	// Bash honors monitor mode without a TTY; Linux /bin/sh (dash) does not create the detached job group.
	const scriptPath = join(w.io, `${id}.bash`);
	writeFileSync(scriptPath, script, { mode: 0o600 });
	const launched = await runFixtureAsync(["/bin/bash", scriptPath, ...args], { cwd: w.repo, floor_s: 30,
		env: envFor(w, { ...extra, PI_SESSION_ID: session, AGENT_NAME: agent, LOCK: join(w.owners, `${session}.lock`), BUN: process.execPath, CLI: cliPath, OUT: out, DONE: done }) });
	expect(launched.rc).toBe(0);
	const finished = await pollUntil(() => existsSync(done), { deadline_s: 120, interval_s: 0.05, classify: ready => ready ? "success" : "retry" });
	expect(finished.outcome).toBe("success");
	return { code: Number(readFileSync(done, "utf8").trim()), envelope: JSON.parse(readFileSync(out, "utf8")) as Envelope };
}

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function ownerOf(dir: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(dir, ".owner"), "utf8")) as Record<string, unknown>;
}

interface FixtureGroup { pid: number; start: string; pgid: number }

function fixtureGroup(pidText: string, startText: string, pgidText: string): FixtureGroup | null {
	const pid = safePid(pidText), pgid = safePid(pgidText);
	const observed = runSync(["ps", "-o", "pgid=", "-p", String(pid)], { deadline_s: fixtureDeadlineS(2), max_output_bytes: 1024 });
	if (observed.rc !== 0 || new TextDecoder().decode(observed.stdout).trim() !== String(pgid)) return null;
	const owner = { pid, start: normalizeStart(startText) };
	return probeIncarnationSync(owner).state === "live" ? { ...owner, pgid } : null;
}

async function stopFixtureGroup(group: FixtureGroup): Promise<void> {
	const owner = { pid: group.pid, start: group.start };
	if (probeIncarnationSync(owner).state !== "live") return;
	process.kill(-safePid(group.pgid), "SIGKILL");
	const stopped = await pollUntil(() => {
		const current = probeIncarnationSync(owner).state;
		return current === "dead" || current === "zombie" || current === "reused";
	}, { deadline_s: fixtureDeadlineS(5), interval_s: 0.05, classify: (done: boolean) => done ? "success" : "retry" });
	expect(stopped.outcome).toBe("success");
}

/** Every regular file below `root` (symlinks not followed). */
function filesBelow(root: string): string[] {
	const found: string[] = [];
	for (const name of readdirSync(root)) {
		const path = join(root, name);
		const stat = lstatSync(path);
		if (stat.isDirectory()) found.push(...filesBelow(path));
		else if (stat.isFile()) found.push(path);
	}
	return found;
}

/** `scratch new` from a non-seat subprocess (no AGENT_NAME): the incident's creation. */
async function unseatedNew(w: World, label: string): Promise<{ dir: string; capability: string }> {
	const made = await cli(w, ["scratch", "new", "--label", label]);
	expect(made.code).toBe(0);
	const dir = made.envelope?.data?.dir as string;
	const capability = made.envelope?.data?.capability as string;
	expect(typeof capability === "string" && /^[0-9a-f]{64}$/.test(capability)).toBe(true);
	const owner = ownerOf(dir);
	// The incident's record: no seat, only the pid of the `scratch new` CLI that has already exited.
	expect(owner.agent).toBeUndefined();
	expect(owner.session).toBeUndefined();
	expect(owner.capability_sha256).toBe(sha256(capability));
	return { dir, capability };
}

test("SCRATCHCAPFMT1 JSON returns the release bearer exclusively in data.capability", async () => {
	const w = world();
	for (const format of ["--json", "--robot"]) {
		const result = await cli(w, ["scratch", "new", "--label", "single-channel", format], {}, false);
		expect(result.code).toBe(0);
		const data = result.envelope?.data;
		const cap = typeof data?.capability === "string" ? data.capability : "";
		expect(cap.length).toBe(64);
		expect(result.stdout.split(cap).length - 1).toBe(1);
		expect(result.stderr.length).toBe(0);
		expect(ownerOf(String(data?.dir)).capability_sha256 === sha256(cap)).toBe(true);
	}
	const printed = await cli(w, ["scratch", "new", "--label", "only-dir", "--print-dir"], {}, false);
	expect(printed.code).toBe(0);
	expect(printed.stderr.length).toBe(0);
	expect(printed.stdout.trim() === join(w.root, readdirSync(w.root).find(name => name.startsWith("only-dir.")) ?? "")).toBe(true);
	expect(printed.stdout.trim().split("\n").length).toBe(1);
}, fixtureDeadlineS(10) * 1000);

test("AC1 replay: a non-seat parent's `scratch new` subprocess, then `scratch release --capability` from a second subprocess, releases and deletes the dir", async () => {
	const w = world();
	const { dir, capability } = await unseatedNew(w, "replay");
	writeFileSync(join(dir, "work.bin"), "x".repeat(4096));
	// Without the token this is exactly the incident: the recorded pid is gone and the caller holds no seat.
	const before = await cli(w, ["scratch", "release", dir, "--bin", "throwaway", "--now"]);
	expect(before.code).not.toBe(0);
	expect(before.envelope?.errors?.[0]?.code).toBe("SCRATCH_RELEASE_REFUSED");
	expect(before.envelope?.errors?.[0]?.message).toContain("caller-not-owner");
	expect(before.envelope?.errors?.[0]?.remediation).toContain("--capability");
	expect(existsSync(dir)).toBe(true);
	const released = await cli(w, ["scratch", "release", dir, "--capability", capability, "--bin", "throwaway", "--now"]);
	expect(released.code, released.stdout).toBe(0);
	expect(released.envelope?.data).toMatchObject({ action: "RELEASED", deleted: true });
	expect(existsSync(dir)).toBe(false);
}, 180_000);

test("AC1 replay through the environment: OMP_KIT_SCRATCH_CAPABILITY releases like the flag", async () => {
	const w = world();
	const { dir, capability } = await unseatedNew(w, "replay-env");
	const released = await cli(w, ["scratch", "release", dir, "--bin", "throwaway", "--now"], { OMP_KIT_SCRATCH_CAPABILITY: capability });
	expect(released.code, released.stdout).toBe(0);
	expect(existsSync(dir)).toBe(false);
}, 180_000);

test("text mode returns the capability too", async () => {
	const w = world();
	const made = await cli(w, ["scratch", "new", "--label", "text-mode"], {}, false);
	expect(made.code).toBe(0);
	// BRIEFSCRATCHIO1: human output states the literal dir and a ready-to-paste release carrying the real token.
	const lines = made.stdout.split("\n");
	const dir = lines[lines.indexOf("scratch dir:") + 1]?.trim() ?? "";
	const releaseLine = lines.find((line) => line.startsWith("omp-kit scratch release")) ?? "";
	const capability = releaseLine.split('"')[3] ?? "";
	expect(dir).toContain("text-mode");
	expect(releaseLine === `omp-kit scratch release "${dir}" --capability "${capability}" --bin throwaway --now`).toBe(true);
	expect(ownerOf(dir).capability_sha256).toBe(sha256(capability));
	expect((await cli(w, ["scratch", "release", dir, "--capability", capability, "--bin", "throwaway", "--now"])).code).toBe(0);
}, 180_000);

test("negative: a wrong token, or another agent with no token, is refused caller-not-owner and the dir stays", async () => {
	const w = world();
	const { dir, capability } = await unseatedNew(w, "wrong-token");
	const wrong = capability.slice(0, -1) + (capability.endsWith("0") ? "1" : "0");
	for (const [args, extra, detail] of [
		[["--capability", wrong], {}, "does not match"],
		[["--capability", "not-a-token"], {}, "does not match"],
		[[], { OMP_KIT_SCRATCH_CAPABILITY: wrong }, "does not match"],
		[[], { AGENT_NAME: "SomeOtherAgent" }, "no capability was presented"],
	] as [string[], Record<string, string>, string][]) {
		const refused = await cli(w, ["scratch", "release", dir, ...args, "--bin", "throwaway", "--now"], extra);
		expect(refused.code).not.toBe(0);
		expect(refused.envelope?.errors?.[0]?.message).toContain("caller-not-owner");
		expect(refused.envelope?.errors?.[0]?.message).toContain(detail);
		expect(existsSync(join(dir, ".omp-kit-release"))).toBe(false);
		expect(existsSync(dir)).toBe(true);
	}
	// The real token still works afterwards: refusals changed nothing.
	expect((await cli(w, ["scratch", "release", dir, "--capability", capability, "--bin", "throwaway", "--now"])).code).toBe(0);
}, 180_000);

test("negative: the token is written nowhere: not in the dir, the repo, or the state root after `scratch new`", async () => {
	const w = world();
	const { dir, capability } = await unseatedNew(w, "no-leak");
	const searched = [...filesBelow(w.repo), ...filesBelow(w.home)];
	expect(searched).toContain(join(dir, ".owner"));
	expect(searched.some(path => path.endsWith("scratch-budgets.json"))).toBe(true);
	for (const path of searched) expect({ path, leaked: readFileSync(path, "latin1").includes(capability) }).toEqual({ path, leaked: false });
	// Only the digest is recorded, and it is not the token.
	expect(readFileSync(join(dir, ".owner"), "utf8")).toContain(sha256(capability));
}, 180_000);

test("old records without capability_sha256 behave as before: a presented token authorizes nothing", async () => {
	const w = world();
	mkdirSync(w.root, { recursive: true });
	const dir = join(w.root, "legacy.59031");
	mkdirSync(dir);
	const record = `pid=59031\nlabel=legacy\nrepo=${w.repo}\ncreated=2026-10-18T17:32:44.000Z\n`;
	writeFileSync(join(dir, ".owner"), record);
	expect(parseOwnerFile(record)?.capabilitySha256).toBeNull();
	const refused = await cli(w, ["scratch", "release", dir, "--capability", "a".repeat(64), "--bin", "throwaway", "--now"]);
	expect(refused.code).not.toBe(0);
	expect(refused.envelope?.errors?.[0]?.message).toContain("caller-not-owner");
	expect(refused.envelope?.errors?.[0]?.message).not.toContain("capability");
	expect(existsSync(dir)).toBe(true);
}, 180_000);

test("owner records: capability_sha256 must be 64 lowercase hex digits", () => {
	const base = "pid=42\nlabel=a\nrepo=/r\ncreated=2026-10-18T17:32:44.000Z\n";
	expect(parseOwnerFile(`${base}capability_sha256=${"a".repeat(64)}\n`)?.capabilitySha256).toBe("a".repeat(64));
	for (const bad of ["a".repeat(63), "a".repeat(65), "A".repeat(64), `${"a".repeat(63)}g`]) expect(parseOwnerFile(`${base}capability_sha256=${bad}\n`)).toBeNull();
});

test.skipIf(!HAVE_LSOF)("control and negatives on the seat path: the owning seat releases with no token; another agent or another session without the token is refused", async () => {
	const w = world();
	const made = await seatCli(w, "AgentX", SESSION, ["scratch", "new", "--label", "seat"]);
	expect(made.code).toBe(0);
	const dir = made.envelope.data?.dir as string;
	const capability = made.envelope.data?.capability as string;
	// The seat is recorded (agent and planted session together), and the dir still carries a capability.
	expect(ownerOf(dir)).toMatchObject({ agent: "AgentX", session: SESSION, capability_sha256: sha256(capability) });
	for (const [agent, session] of [["AgentY", SESSION], ["AgentX", OTHER_SESSION]] as const) {
		const refused = await seatCli(w, agent, session, ["scratch", "release", dir, "--bin", "throwaway", "--now"]);
		expect({ agent, session, released: refused.code === 0 }).toEqual({ agent, session, released: false });
		expect(refused.envelope.errors?.[0]?.message).toContain("caller-not-owner");
		expect(existsSync(dir)).toBe(true);
	}
	const released = await seatCli(w, "AgentX", SESSION, ["scratch", "release", dir, "--bin", "throwaway", "--now"]);
	expect(released.code).toBe(0);
	expect(released.envelope.data).toMatchObject({ action: "RELEASED", deleted: true });
	expect(existsSync(dir)).toBe(false);
}, 240_000);

test.skipIf(!HAVE_LSOF)("EXPORTCANCEL1: canceled export leaves a recoverable partial archive; ordinary archive failure cleans it", async () => {
	const suppliedRoot = process.env.OMP_KIT_EXPORTCANCEL_SCRATCH_ROOT;
	let tmpRoot = scratchParent;
	if (suppliedRoot !== undefined) {
		const resolvedRoot = resolve(suppliedRoot);
		expect(realpathSync(resolvedRoot)).toBe(resolvedRoot);
		expect(relative(companion, resolvedRoot).startsWith("..")).toBe(true);
		expect(lstatSync(resolvedRoot).isDirectory()).toBe(true);
		const ownerPath = join(resolvedRoot, ".owner");
		expect(lstatSync(ownerPath).isFile()).toBe(true);
		const nativeOwner = parseOwnerFile(readFileSync(ownerPath, "utf8"));
		expect(nativeOwner?.capabilitySha256).toMatch(/^[0-9a-f]{64}$/);
		tmpRoot = resolvedRoot;
	}
	const w = world(tmpRoot);
	const git = Bun.which("git");
	expect(git).not.toBeNull();
	const shimDir = join(w.io, "bin");
	mkdirSync(shimDir, { recursive: true });
	const ready = join(w.io, "archive.ready");
	const archivePid = join(w.io, "archive.pid");
	const shim = join(shimDir, "git");
	writeFileSync(shim, `#!/bin/sh
if [ "$1" = "-C" ] && [ "$3" = "archive" ]; then
  out=
  for arg do case "$arg" in --output=*) out=\${arg#--output=};; esac; done
  case "$out" in "$OMP_KIT_SCRATCH_ROOTS"/*/.export.tar) ;; *) exit 91;; esac
  [ -f "\${out%/*}/.owner" ] || exit 92
  { echo $$; ps -o lstart= -p $$ && ps -o pgid= -p $$; } > "$EXPORTCANCEL_GIT_PID.tmp" &&
    mv "$EXPORTCANCEL_GIT_PID.tmp" "$EXPORTCANCEL_GIT_PID" || exit 94
  printf 'partial-fixture-tar' > "$out" || exit 93
  if [ "$EXPORTCANCEL_MODE" = "fail" ]; then exit 7; fi
  : > "$EXPORTCANCEL_READY"
  while :; do /bin/sleep 1; done
fi
exec "$EXPORTCANCEL_REAL_GIT" "$@"
`, { mode: 0o700 });
	chmodSync(shim, 0o700);
	const extra = { PATH: `${shimDir}${delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`,
		EXPORTCANCEL_REAL_GIT: git!, EXPORTCANCEL_READY: ready, EXPORTCANCEL_GIT_PID: archivePid, EXPORTCANCEL_MODE: "cancel",
		OMP_KIT_SESSION_OWNERS_DIR: w.owners, LOCK: join(w.owners, `${SESSION}.lock`), BUN: process.execPath, CLI: cliPath,
		...fixtureDiskObservation(w.repo) };
	// A valid commit is required for scratch new --export to reach git archive.
	const init = await run([git!, "init", "--quiet"], { cwd: w.repo, env: envFor(w, extra), deadline_s: fixtureDeadlineS(10) });
	expect(init.rc).toBe(0);
	await run([git!, "-C", w.repo, "config", "user.email", "fixture@example.invalid"], { cwd: w.repo, env: envFor(w, extra), deadline_s: fixtureDeadlineS(10) });
	await run([git!, "-C", w.repo, "config", "user.name", "Fixture"], { cwd: w.repo, env: envFor(w, extra), deadline_s: fixtureDeadlineS(10) });
	writeFileSync(join(w.repo, "fixture.txt"), "fixture\n");
	await run([git!, "-C", w.repo, "add", "fixture.txt"], { cwd: w.repo, env: envFor(w, extra), deadline_s: fixtureDeadlineS(10) });
	const committed = await run([git!, "-C", w.repo, "commit", "-qm", "fixture"], { cwd: w.repo, env: envFor(w, extra), deadline_s: fixtureDeadlineS(10) });
	expect(committed.rc).toBe(0);
	const head = await run([git!, "-C", w.repo, "rev-parse", "HEAD"], { cwd: w.repo, env: envFor(w, extra), deadline_s: fixtureDeadlineS(10) });
	const id = `cancel-seat-${++tag}`;
	const out = join(w.io, `${id}.out`), pidFile = join(w.io, `${id}.pid`);
	const scriptPath = join(w.io, `${id}.bash`);
	writeFileSync(scriptPath, [
		"set -m",
		'launcher=$$',
		'( while kill -0 "$launcher" 2>/dev/null; do /bin/sleep 0.05; done',
		'  exec 9<>"$LOCK"',
		'  exec "$BUN" "$CLI" "$@" --json >"$OUT" 2>/dev/null </dev/null ) </dev/null >/dev/null 2>&1 &',
		'job=$!',
		'{ echo "$job"; ps -o lstart= -p "$job"; ps -o pgid= -p "$job"; } >"$PIDFILE.tmp"',
		'mv "$PIDFILE.tmp" "$PIDFILE"',
	].join("\n"), { mode: 0o600 });
	const processGroups: FixtureGroup[] = [];
	try {
		const launched = await runFixtureAsync(["/bin/bash", scriptPath, "scratch", "new", "--label", "cancel-export", "--export",
			new TextDecoder().decode(head.stdout).trim()], { cwd: w.repo, floor_s: 30,
			env: envFor(w, { ...extra, AGENT_NAME: "AgentX", PI_SESSION_ID: SESSION, LOCK: join(w.owners, `${SESSION}.lock`),
				BUN: process.execPath, CLI: cliPath, OUT: out, PIDFILE: pidFile }) });
	expect(launched.rc).toBe(0);
	const pidReady = await pollUntil(() => existsSync(pidFile), { deadline_s: fixtureDeadlineS(10), interval_s: 0.05,
		classify: readyNow => readyNow ? "success" : "retry" });
	expect(pidReady.outcome).toBe("success");
	const cancelRecord = readFileSync(pidFile, "utf8").trim().split("\n");
	const cancelOwner = fixtureGroup(cancelRecord[0]!, cancelRecord[1]!, cancelRecord[2]!);
	expect(cancelOwner).not.toBeNull();
	processGroups.push(cancelOwner!);
	const observed = await pollUntil(() => existsSync(ready), { deadline_s: fixtureDeadlineS(20), interval_s: 0.05,
		classify: readyNow => readyNow ? "success" : "retry" });
	expect(observed.outcome).toBe("success");
	const archiveRecord = readFileSync(archivePid, "utf8").trim().split("\n");
	const archiveOwner = fixtureGroup(archiveRecord[0]!, archiveRecord[1]!, archiveRecord[2]!);
	expect(archiveOwner).not.toBeNull();
	processGroups.push(archiveOwner!);
	const dir = readdirSync(w.root).map(name => join(w.root, name)).find(path => existsSync(join(path, ".export.tar")));
	expect(dir).toBeDefined();
	const recordedOwner = ownerOf(dir!);
	expect({ agent: recordedOwner.agent, session: recordedOwner.session, creator_session: recordedOwner.creator_session })
		.toEqual({ agent: "AgentX", session: SESSION, creator_session: SESSION });
	const partial = join(dir!, ".export.tar");
	expect(readFileSync(partial, "utf8")).toBe("partial-fixture-tar");
	await stopFixtureGroup(cancelOwner!);
	await stopFixtureGroup(archiveOwner!);
	expect(readFileSync(out).byteLength).toBe(0);
	expect(existsSync(partial)).toBe(true);
	const foreign = await seatCli(w, "AgentY", OTHER_SESSION, ["scratch", "release", dir!, "--bin", "throwaway", "--now"]);
	expect(foreign.envelope.errors?.[0]?.code).toBe("SCRATCH_RELEASE_REFUSED");
	expect(existsSync(partial)).toBe(true);
	expect(existsSync(dir!)).toBe(true);
	const sibling = await seatCli(w, "AgentX", OTHER_SESSION, ["scratch", "release", dir!, "--bin", "throwaway", "--now"]);
	// This caller holds only the other lease; it never reaches the same-seat live-creator check.
	expect(sibling.envelope.errors?.[0]?.code).toBe("SCRATCH_RELEASE_REFUSED");
	expect(sibling.envelope.errors?.[0]?.message).toContain("caller-not-owner");
	expect(sibling.code).not.toBe(0);
	expect(existsSync(dir!)).toBe(true);
	const fd = openSync(partial, "r");
	try {
		const held = await seatCli(w, "AgentX", SESSION, ["scratch", "release", dir!, "--bin", "throwaway", "--now"]);
		expect(held.code).not.toBe(0);
		expect(held.envelope.errors?.[0]?.code).toBe("SCRATCH_RELEASE_HELD");
		expect(held.envelope.errors?.[0]?.message).toContain("now-held-open-fds");
		expect(readFileSync(partial, "utf8")).toBe("partial-fixture-tar");
	} finally {
		closeSync(fd);
	}
	const released = await seatCli(w, "AgentX", SESSION, ["scratch", "release", dir!, "--bin", "throwaway", "--now"]);
	expect(released.code, JSON.stringify(released.envelope)).toBe(0);
	expect(existsSync(dir!)).toBe(false);

	const failed = await cli(w, ["scratch", "new", "--label", "archive-failure", "--export", new TextDecoder().decode(head.stdout).trim()],
		{ ...extra, EXPORTCANCEL_MODE: "fail" });
	expect(failed.code).toBe(1);
	expect(failed.envelope?.errors?.[0]?.code).toBe("SCRATCH_NEW_EXPORT_FAILED");
	expect(failed.envelope?.data?.overall).toBe("FINDINGS");
	expect(failed.envelope?.data?.reason).toBe("export-archive-failed");
	const failedDir = String(failed.envelope?.data?.dir);
	const failedCap = String(failed.envelope?.data?.capability ?? "");
	expect(failedCap.length).toBe(64);
	expect(failed.stdout.split(failedCap).length - 1).toBe(1);
	expect(failed.stderr.length).toBe(0);
	expect(existsSync(join(failedDir, ".export.tar"))).toBe(false);
	expect((await cli(w, ["scratch", "release", failedDir, "--capability", failedCap, "--bin", "throwaway", "--now"])).code).toBe(0);

	const printedFailure = await cli(w, ["scratch", "new", "--label", "archive-print-dir", "--print-dir", "--export",
		new TextDecoder().decode(head.stdout).trim()], { ...extra, EXPORTCANCEL_MODE: "fail" }, false);
	expect(printedFailure.code).toBe(1);
	expect(printedFailure.stdout.length).toBe(0);
	expect(printedFailure.stderr.includes("SCRATCH_NEW_EXPORT_FAILED")).toBe(true);
	const printedDir = join(w.root, readdirSync(w.root).find(name => name.startsWith("archive-print-dir.")) ?? "");
	const digest = ownerOf(printedDir).capability_sha256;
	expect((printedFailure.stderr.match(/[0-9a-f]{64}/g) ?? []).some(token => sha256(token) === digest)).toBe(false);

	const completed = await seatCli(w, "AgentX", SESSION, ["scratch", "new", "--label", "archive-success", "--export",
		new TextDecoder().decode(head.stdout).trim()], fixtureDiskObservation(w.repo));
	expect(completed.code, JSON.stringify(completed.envelope)).toBe(0);
	const completedDir = completed.envelope.data?.dir as string;
	const completedExport = completed.envelope.data?.exportDir as string;
	expect(readFileSync(join(completedExport, "fixture.txt"), "utf8")).toBe("fixture\n");
	expect(existsSync(join(completedDir, ".export.tar"))).toBe(false);
	const retired = await seatCli(w, "AgentX", SESSION, ["scratch", "release", completedDir, "--bin", "throwaway", "--now"]);
	expect(retired.code).toBe(0);
	expect(existsSync(completedDir)).toBe(false);
	} finally {
		for (const pidFilePath of [pidFile, archivePid]) {
			if (!existsSync(pidFilePath)) continue;
			const record = readFileSync(pidFilePath, "utf8").trim().split("\n");
			const owner = fixtureGroup(record[0]!, record[1]!, record[2]!);
			if (owner && !processGroups.some(group => group.pid === owner.pid && group.start === owner.start && group.pgid === owner.pgid))
				processGroups.push(owner);
		}
		for (const group of processGroups) await stopFixtureGroup(group);
	}
}, fixtureDeadlineS(120) * 1000);

test.skipIf(!HAVE_LSOF)("a seat-owned dir is also released by its capability from a different seat", async () => {
	const w = world();
	const made = await seatCli(w, "AgentX", SESSION, ["scratch", "new", "--label", "seat-cap"]);
	expect(made.code).toBe(0);
	const dir = made.envelope.data?.dir as string;
	const released = await seatCli(w, "AgentY", OTHER_SESSION, ["scratch", "release", dir, "--capability", made.envelope.data?.capability as string, "--bin", "throwaway", "--now"]);
	expect(released.code).toBe(0);
	expect(existsSync(dir)).toBe(false);
}, 240_000);
