/**
 * PIPELINESNAPKEEP1: a blocked run never destroys builder work and never calls
 * it saved without a sealed, sticky snapshot that reopens after the checkout is
 * removed. A builder checkout holding uncommitted or untracked files is
 * frozen with `ovnfs snap --wait`, confirmed through `ovnfs ls CHECKOUT --json`
 * (exact id, checkout and sealed tree), and reopened as temporary recovery
 * before removal. The driver records a recoverable snapshot only after the
 * daemon inventory confirms retention. A failed post-removal read keeps the
 * recovery checkout. A failed precondition keeps the original.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/**
 * `ovnfs snap CHECKOUT` logs the call, packs the checkout's bytes into a fake
 * snapshot store, prints `snap-CHECKOUT` and seals `tree-CHECKOUT` (exit 1
 * under SNAP_FAIL=1). `ovnfs ls --json` reports live snapshots from that store
 * (SNAP_LS_FAIL=1 exits 1, SNAP_LS_EMPTY=1 reports none). `ovnfs rm` drops the
 * snapshot unless --sticky-snapshots is passed, exactly like the installed
 * native CLI; `ovnfs new --from ID --name NAME` restores a stored snapshot or
 * fails `not_found`. A builder run leaves an untracked file in its checkout
 * after committing when FAKE_DIRTY=1.
 */
function installShims(h: Harness): void {
	const snaps = join(h.dir, "ovnfs-snaps");
	mkdirSync(snaps, { recursive: true });
	const py = join(h.bin, "ovnfs-fake.py");
	writeFileSync(py, `import json, os, shutil, signal, sys, tarfile
root = os.environ["FAKE_OVNFS_ROOT"]
snaps = os.environ["FAKE_OVNFS_SNAPS"]
base = os.environ["FAKE_OVNFS_BASE"]
args = sys.argv[1:]
cmd = args[0] if args else ""
def snap_path(name):
    return os.path.join(snaps, name + ".json")
def read_snaps():
    rows = []
    if os.path.isdir(snaps):
        for fn in sorted(os.listdir(snaps)):
            if fn.endswith(".json"):
                try:
                    rows.append(json.load(open(os.path.join(snaps, fn))))
                except Exception:
                    pass
    return rows
def remove_snap(name):
    for path in (snap_path(name), os.path.join(snaps, name + ".tar")):
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
if cmd == "snap":
    name = args[1]
    if os.environ.get("SNAP_FAIL") == "1":
        sys.stderr.write("snapshot refused\\n")
        sys.exit(1)
    src = os.path.join(root, name)
    with tarfile.open(os.path.join(snaps, name + ".tar"), "w") as tf:
        if os.path.isdir(src):
            for entry in sorted(os.listdir(src)):
                tf.add(os.path.join(src, entry), arcname=entry)
    json.dump({"id": "snap-" + name, "checkout": name, "tree": "tree-" + name}, open(snap_path(name), "w"))
    print("snap-" + name)
    sys.exit(0)
if cmd == "ls":
    rows = read_snaps()
    if rows and os.environ.get("SNAP_LS_FAIL") == "1":
        sys.stderr.write("ovnfs ls failed\\n")
        sys.exit(1)
    target = next((a for a in args[1:] if not a.startswith("--")), None)
    checkouts = []
    if target is not None and not target.startswith("/"):
        rows = [r for r in rows if r.get("checkout") == target]
        path = os.path.join(root, target)
        if os.path.isdir(path):
            checkouts.append({"id": "instance-" + target, "name": target, "path": path,
                              "source": os.getcwd(), "dirty": True, "touched": "2020-01-01T00:00:00Z"})
    if os.environ.get("SNAP_LS_EMPTY") == "1":
        rows = []
    print(json.dumps({"checkouts": checkouts, "snapshots": rows}))
    sys.exit(0)
if cmd == "rm":
    name = args[1]
    sticky = "--sticky-snapshots" in args[2:]
    if "--if-id" in args and args[args.index("--if-id") + 1] != "instance-" + name:
        sys.exit(4)
    if "--if-touched" in args and args[args.index("--if-touched") + 1] != "2020-01-01T00:00:00Z":
        sys.exit(4)
    shutil.rmtree(os.path.join(root, name), ignore_errors=True)
    if not sticky or os.environ.get("SNAP_DROP_STICKY") == "1":
        remove_snap(name)
    if sticky and name == os.environ.get("SNAP_CRASH_CHECKOUT"):
        os.kill(int(os.environ["SNAP_DRIVER_PID"]), signal.SIGKILL)
    sys.exit(0)
if cmd == "drop":
    sid = args[1]
    for row in read_snaps():
        if row.get("id") == sid:
            remove_snap(row["checkout"])
    sys.exit(0)
if cmd == "new":
    name = None
    frm = None
    i = 1
    while i < len(args):
        if args[i] == "--name" and i + 1 < len(args):
            name = args[i + 1]
            i += 2
        elif args[i] == "--from" and i + 1 < len(args):
            frm = args[i + 1]
            i += 2
        else:
            i += 1
    if frm is not None and name is not None:
        if os.environ.get("SNAP_REOPEN_FAIL") == "1":
            sys.stderr.write("snapshot reopen refused\\n")
            sys.exit(1)
        found = next((row for row in read_snaps() if row.get("id") == frm), None)
        if found is None:
            sys.stderr.write("not_found: no snapshot " + frm + "\\n")
            sys.exit(1)
        dest = os.path.join(root, name)
        shutil.rmtree(dest, ignore_errors=True)
        os.makedirs(dest, exist_ok=True)
        archive = os.path.join(snaps, found["checkout"] + ".tar")
        if os.path.exists(archive):
            with tarfile.open(archive, "r") as tf:
                tf.extractall(dest)
        found.setdefault("dependent_checkouts", []).append(name)
        json.dump(found, open(snap_path(found["checkout"]), "w"))
        print(dest)
        sys.exit(0)
    os.execv(base, [base] + args)
os.execv(base, [base] + args)
`);
	const ovnfs = join(h.bin, "ovnfs");
	renameSync(ovnfs, join(h.bin, "ovnfs.base"));
	writeFileSync(ovnfs, `#!/bin/sh
{ echo "ovnfs $*"; echo; } | tr '\\n' '~' | sed 's/~~$/~/' >> "${h.dir}/ovnfs.log"; echo >> "${h.dir}/ovnfs.log"
FAKE_OVNFS_ROOT="${h.dir}/ovnfs" FAKE_OVNFS_SNAPS="${snaps}" FAKE_OVNFS_BASE="${h.bin}/ovnfs.base" export FAKE_OVNFS_ROOT FAKE_OVNFS_SNAPS FAKE_OVNFS_BASE
case "$1" in
	snap|ls|rm|drop) exec python3 "${py}" "$@";;
	new)
		case "$*" in *"--from "*) exec python3 "${py}" "$@";; esac
		exec "${h.bin}/ovnfs.base" "$@";;
	*) exec "${h.bin}/ovnfs.base" "$@";;
esac
`);
	chmodSync(ovnfs, 0o755);
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
dirty() {
	echo "tracked edit" > "$PWD/work.txt"
	echo "half-finished fix" > "$PWD/partial-work.txt"
}
case "$*" in
*"--agent-name "*-builder*)
	# No result file: the role really times out rather than delivering BLOCKED.
	if [ "\${FAKE_STALL:-0}" = "1" ]; then dirty; exec tail -f /dev/null; fi
	"${h.bin}/omp.base" "$@"; rc=$?
	if [ "\${FAKE_DIRTY:-0}" = "1" ]; then dirty; fi
	exit $rc;;
esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

async function runBlocked(h: Harness, bead: string, extraEnv: Record<string, string>, timeoutS?: number): Promise<string> {
	const merged: Record<string, string> = { ...h.env, OMP_BUILDER_VERDICT: "BLOCKED", ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
			...(timeoutS === undefined ? {} : { "--timeout-s": String(timeoutS) }),
		}));
		return String((out.data as Record<string, unknown>)["state"]);
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

async function runOvnfs(h: Harness, args: string[]): Promise<{ rc: number; stdout: string; stderr: string }> {
	const done = await kitRun([join(h.bin, "ovnfs"), ...args], { cwd: h.repo, env: h.env, deadline_s: fixtureDeadlineS(30) });
	const decode = new TextDecoder();
	return { rc: done.rc ?? 1, stdout: decode.decode(done.stdout), stderr: decode.decode(done.stderr) };
}

test("PIPELINESNAPKEEP1: a blocked run seals and retains a sticky snapshot of dirty builder work, records its pointer, reopens it after removal, and removes the checkout", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep1");
	const name = mod.checkoutName("kit-keep1", "build", 1);
	const state = await runBlocked(h, "kit-keep1", { FAKE_DIRTY: "1" });
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	const ovnfsCalls = h.calls("ovnfs");
	const snapAt = ovnfsCalls.findIndex((line) => line.startsWith(`ovnfs snap ${name}`));
	const confirmAt = ovnfsCalls.findIndex((line, at) => at > snapAt && line.startsWith(`ovnfs ls ${name} --json`));
	const rmAt = ovnfsCalls.findIndex((line) => line.startsWith(`ovnfs rm ${name}`));
	const retainedAt = ovnfsCalls.findIndex((line, at) => at > rmAt && line.startsWith("ovnfs ls --json"));
	expect(snapAt).toBeGreaterThanOrEqual(0);
	expect(ovnfsCalls[snapAt]).toContain("--wait");
	expect(confirmAt).toBeGreaterThan(snapAt);
	expect(rmAt).toBeGreaterThan(confirmAt);
	expect(ovnfsCalls[rmAt]).toContain("--sticky-snapshots");
	expect(retainedAt).toBeGreaterThan(rmAt);
	const snapshot = { checkout: name, id: `snap-${name}`, tree: `tree-${name}` };
	expect(ledgerOf(h, "kit-keep1").snapshots).toEqual([snapshot]);
	const comments = h.calls("br").filter((line) => line.includes("comments add kit-keep1") && line.includes(snapshot.id));
	expect(comments).toHaveLength(1);
	const comment = comments[0];
	expect(comment).toContain(snapshot.tree);
	expect(comment).toContain(`ovnfs new --from ${snapshot.id}`);
	// The recorded pointer actually reopens the fail-path bytes after the checkout was removed.
	const reopened = await runOvnfs(h, ["new", "--from", snapshot.id, "--name", "recovered-keep1"]);
	expect(reopened.rc).toBe(0);
	const recovered = reopened.stdout.trim().split("\n").pop() ?? "";
	expect(readFileSync(join(recovered, "partial-work.txt"), "utf8").trim()).toBe("half-finished fix");
	expect(readFileSync(join(recovered, "work.txt"), "utf8").trim()).toBe("tracked edit");
}, fixtureDeadlineS(60) * 1000);

test("PIPELINESNAPKEEP1: a blocked run removes a clean builder checkout with no snapshot", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep2");
	const name = mod.checkoutName("kit-keep2", "build", 1);
	const state = await runBlocked(h, "kit-keep2", {});
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	const ovnfsCalls = h.calls("ovnfs");
	expect(ovnfsCalls.filter((line) => line.startsWith("ovnfs snap")).length).toBe(0);
	const removals = ovnfsCalls.filter((line) => line.startsWith(`ovnfs rm ${name}`));
	expect(removals).toHaveLength(1);
	expect(removals[0]).not.toContain("--sticky-snapshots");
	expect(ledgerOf(h, "kit-keep2").snapshots).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("PIPELINESNAPKEEP1: a refused snapshot keeps the dirty checkout instead of removing it", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep3");
	const name = mod.checkoutName("kit-keep3", "build", 1);
	const state = await runBlocked(h, "kit-keep3", { FAKE_DIRTY: "1", SNAP_FAIL: "1" });
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	expect(h.calls("ovnfs").filter((line) => line.startsWith(`ovnfs rm ${name}`)).length).toBe(0);
	const kept = ledgerOf(h, "kit-keep3").checkouts.find((entry) => entry.name === name);
	expect(kept === undefined ? false : existsSync(join(kept.path, "partial-work.txt"))).toBe(true);
	expect(ledgerOf(h, "kit-keep3").snapshots).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("PIPELINESNAPKEEP1: a snapshot the native listing does not confirm usable keeps the dirty checkout instead of removing it", async () => {
	const cases: Record<string, string>[] = [{ SNAP_LS_EMPTY: "1" }, { SNAP_LS_FAIL: "1" }];
	for (const env of cases) {
		const h = await makeHarness();
		installShims(h);
		const bead = `kit-keep${env["SNAP_LS_EMPTY"] === "1" ? "4" : "5"}`;
		h.mkBead(bead);
		const name = mod.checkoutName(bead, "build", 1);
		const state = await runBlocked(h, bead, { FAKE_DIRTY: "1", ...env });
		expect(state).toMatch(/^(BLOCKED|PARKED):/);
		expect(h.calls("ovnfs").filter((line) => line.startsWith(`ovnfs rm ${name}`)).length).toBe(0);
		const ledger = ledgerOf(h, bead);
		expect(ledger.snapshots).toEqual([]);
		const kept = ledger.checkouts.find((entry) => entry.name === name);
		expect(kept === undefined ? false : existsSync(join(kept.path, "partial-work.txt"))).toBe(true);
		expect(ledger.events.some((line) => line.includes("not confirmed usable"))).toBe(true);
	}
}, fixtureDeadlineS(120) * 1000);

// sun_path caps a bound unix socket path at 103 bytes on macOS. The fixture daemon binds `<root>/s/admin.sock`, and under
// the pre-push gate's tree (~/.local/state/omp-kit/gate-work/pre-push-gate.N.X/tree/var/agent-tmp/suite-hermetic.N.X/...)
// the default TMPDIR root put it at 131 bytes, so `ovnfs serve` died with "bind: invalid argument" on every push that
// selected this file. Use ownedTmp's default root (TMPDIR, moved off a copy-hostile ovnfs mount) when the socket fits,
// else /tmp, as tests/cli/send.test.ts does; refuse loudly if neither fits.
const SUN_PATH_MAX = 103;
const ADMIN_SOCK = "/s/admin.sock";
function ovnfsFixtureRoot(roots: (string | undefined)[] = [undefined, realpathSync("/tmp")]) {
	for (const root of roots) {
		const owned = root === undefined ? ownedTmp("o") : ownedTmp("o", { root });
		if (Buffer.byteLength(realpathSync(owned.path) + ADMIN_SOCK) <= SUN_PATH_MAX) return owned;
		owned.cleanup();
	}
	throw new Error(`no owned temp root keeps the ovnfs admin socket within sun_path (${SUN_PATH_MAX} bytes)`);
}

test("SOCKKEEP1: the fixture daemon root keeps its admin socket within sun_path under a deep TMPDIR", () => {
	const deep = ownedTmp("sockkeep-deep");
	try {
		// As deep as the gate's suite-hermetic TMPDIR (116 bytes measured on 2026-12-17).
		const padded = join(deep.path, "p".repeat(Math.max(1, 116 - Buffer.byteLength(realpathSync(deep.path)))));
		mkdirSync(padded);
		const owned = ovnfsFixtureRoot([padded, realpathSync("/tmp")]);
		try {
			expect(Buffer.byteLength(realpathSync(padded) + ADMIN_SOCK)).toBeGreaterThan(SUN_PATH_MAX);
			expect(Buffer.byteLength(realpathSync(owned.path) + ADMIN_SOCK)).toBeLessThanOrEqual(SUN_PATH_MAX);
		} finally {
			owned.cleanup();
		}
		expect(() => ovnfsFixtureRoot([padded])).toThrow("within sun_path");
	} finally {
		deep.cleanup();
	}
});

test("PIPELINESNAPKEEP1: installed ovnfs reopens the sealed snapshot's dirty bytes after the pipeline removes the real checkout", async () => {
	const ovnfsBin = Bun.which("ovnfs");
	if (ovnfsBin === null) return; // local adapter is optional; the shim tests above carry the contract everywhere
	const h = await makeHarness();
	installShims(h);
	const ovnfsTmp = ovnfsFixtureRoot();
	const home = join(ovnfsTmp.path, "h");
	const state = join(ovnfsTmp.path, "s");
	const mount = join(ovnfsTmp.path, "m");
	for (const path of [home, state, mount]) mkdirSync(path, { recursive: true });
	const realEnv: Record<string, string> = {
		PIPELINE_OVNFS: ovnfsBin,
		OVNFS_STATE: state,
		OVNFS_MOUNT: mount,
		HOME: home,
		XDG_STATE_HOME: join(home, ".local", "state"),
		// The real daemon's backing volume is this machine's disk. Pin the admission floor so a Studio near its 14% floor
		// (143,850,041,344 free vs a 144,621,470,925 floor on 2026-12-17) cannot turn the snapshot case into
		// DEFERRED:admit:backing-disk; the disk gate has its own tests.
		OMP_KIT_DISK_FLOOR_PCT: "0",
		OMP_KIT_DISK_BURST_BYTES: "0",
	};
	const envFor = (): Record<string, string> => ({ ...h.env, ...realEnv });
	const name = mod.checkoutName("kit-keep7", "build", 1);
	const snapshotIds: string[] = [];
	try {
		// Bring up this isolated fixture daemon and its mount before the pipeline's passive status probe.
		const warmup = await kitRun([ovnfsBin, "new", "--name", "warmup-keep7"], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(60) });
		expect(warmup.rc, new TextDecoder().decode(warmup.stderr)).toBe(0);
		const warmRm = await kitRun([ovnfsBin, "rm", "warmup-keep7"], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30) });
		expect(warmRm.rc, new TextDecoder().decode(warmRm.stderr)).toBe(0);
		h.mkBead("kit-keep7");
		const stateName = await runBlocked(h, "kit-keep7", { FAKE_STALL: "1", ...realEnv }, fixtureDeadlineS(3));
		expect(stateName, JSON.stringify(ledgerOf(h, "kit-keep7").events)).toBe("BLOCKED:ROLE_TIMEOUT");
		const ledger = ledgerOf(h, "kit-keep7");
		expect(ledger.snapshots, JSON.stringify(ledger.events)).toHaveLength(1);
		const snapshot = ledger.snapshots[0];
		if (snapshot === undefined) throw new Error("snapshot missing");
		snapshotIds.push(snapshot.id);
		expect(snapshot.checkout).toBe(name);
		expect(snapshot.id).toMatch(/^s\d+$/);
		expect(snapshot.tree).toMatch(/^[0-9a-f]{40}$/);
		expect(existsSync(join(mount, name))).toBe(false);
		const reopened = await kitRun([ovnfsBin, "new", "--from", snapshot.id, "--name", "recover-keep7"], {
			cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(60),
		});
		expect(reopened.rc).toBe(0);
		const recovered = new TextDecoder().decode(reopened.stdout).trim().split("\n").pop() ?? "";
		expect(readFileSync(join(recovered, "partial-work.txt"), "utf8").trim()).toBe("half-finished fix");
		expect(readFileSync(join(recovered, "work.txt"), "utf8").trim()).toBe("tracked edit");
		const locator = ledger.snapshotRecoveries?.[0];
		expect(locator?.snapshot).toEqual(snapshot);
		if (!locator) throw new Error("missing native provisional locator");
		expect(readFileSync(join(locator.recovery.path, "work.txt"), "utf8").trim()).toBe("tracked edit");
		expect(readFileSync(join(locator.recovery.path, "partial-work.txt"), "utf8").trim()).toBe("half-finished fix");
		await kitRun([ovnfsBin, "rm", "recover-keep7"], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30) });
		await kitRun([ovnfsBin, "rm", locator.recovery.name, "--if-id", locator.recovery.id, "--sticky-snapshots"], {
			cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30),
		});
	} finally {
		await kitRun([ovnfsBin, "rm", "recover-keep7"], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30) });
		await kitRun([ovnfsBin, "rm", name], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30) });
		for (const id of snapshotIds) await kitRun([ovnfsBin, "drop", id], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30) });
		await kitRun([ovnfsBin, "stop"], { cwd: h.repo, env: envFor(), deadline_s: fixtureDeadlineS(30) });
		ovnfsTmp.cleanup();
	}
}, fixtureDeadlineS(180) * 1000);

test("PIPELINESNAPKEEP1: a refused recovery reopen cannot delete or advertise the original dirty checkout", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep8");
	const name = mod.checkoutName("kit-keep8", "build", 1);
	const state = await runBlocked(h, "kit-keep8", { FAKE_DIRTY: "1", SNAP_REOPEN_FAIL: "1" });
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	const ledger = ledgerOf(h, "kit-keep8");
	expect(ledger.snapshots).toEqual([]);
	expect(h.calls("br").filter((line) => line.includes("ovnfs new --from"))).toEqual([]);
	const original = ledger.checkouts.find((entry) => entry.name === name);
	if (!original) throw new Error("missing original checkout");
	expect(readFileSync(join(original.path, "work.txt"), "utf8").trim()).toBe("tracked edit");
	expect(readFileSync(join(original.path, "partial-work.txt"), "utf8").trim()).toBe("half-finished fix");
}, fixtureDeadlineS(60) * 1000);

test("PIPELINESNAPKEEP1: a fresh reader finds the exact provisional copy after the driver dies during removal", async () => {
	const h = await makeHarness();
	installShims(h);
	const bead = "kit-keep9";
	h.mkBead(bead);
	const name = mod.checkoutName(bead, "build", 1);
	// The crash child can load the parent producer when running the planted control.
	const moduleUrl = new URL(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts", import.meta.url).href;
	const code = `process.env.SNAP_DRIVER_PID = String(process.pid);
const mod = await import(${JSON.stringify(moduleUrl)});
await mod.runBeadPipeline(${JSON.stringify({ bead, repo: h.repo, parent: h.parent, resultDir: h.resultDir, boardChannel: "testchan" })});`;
	const stopped = await kitRun(["bun", "-e", code], {
		cwd: h.repo,
		env: { ...h.env, OMP_BUILDER_VERDICT: "BLOCKED", FAKE_DIRTY: "1", SNAP_CRASH_CHECKOUT: name },
		deadline_s: fixtureDeadlineS(45),
	});
	expect(stopped.timed_out).toBe(false);
	expect(stopped.rc).not.toBe(0);
	const ledger = ledgerOf(h, bead);
	expect(ledger.state).toMatch(/^(BLOCKED|PARKED):/);
	expect(ledger.snapshots).toEqual([]);
	expect(h.calls("br").filter(line => line.includes("ovnfs new --from"))).toEqual([]);
	const locator = ledger.snapshotRecoveries?.[0];
	expect(locator).toMatchObject({ attempt: ledger.attempt, original: { name, id: `instance-${name}` },
		snapshot: { checkout: name, id: `snap-${name}`, tree: `tree-${name}` } });
	if (!locator) throw new Error("crash lost the provisional recovery pointer");
	expect(existsSync(locator.original.path)).toBe(false);
	expect(readFileSync(join(locator.recovery.path, "work.txt"), "utf8").trim()).toBe("tracked edit");
	expect(readFileSync(join(locator.recovery.path, "partial-work.txt"), "utf8").trim()).toBe("half-finished fix");
}, fixtureDeadlineS(60) * 1000);

test("PIPELINESNAPKEEP1: failed post-removal readback keeps exact dirty bytes without advertising a lost snapshot", async () => {
	const h = await makeHarness();
	installShims(h);
	h.mkBead("kit-keep6");
	const name = mod.checkoutName("kit-keep6", "build", 1);
	const state = await runBlocked(h, "kit-keep6", { FAKE_DIRTY: "1", SNAP_DROP_STICKY: "1" });
	expect(state).toMatch(/^(BLOCKED|PARKED):/);
	const ledger = ledgerOf(h, "kit-keep6");
	expect(ledger.snapshots).toEqual([]);
	expect(h.calls("br").filter((line) => line.includes("ovnfs new --from"))).toEqual([]);
	const failure = ledger.events.find((line) => line.includes("not confirmed retained"));
	const recovery = failure?.split("keep recovery checkout ")[1];
	expect(recovery).toStartWith(`${name}-recover-`);
	if (!recovery) throw new Error("missing recovery checkout");
	const path = join(h.dir, "ovnfs", recovery);
	expect(readFileSync(join(path, "work.txt"), "utf8").trim()).toBe("tracked edit");
	expect(readFileSync(join(path, "partial-work.txt"), "utf8").trim()).toBe("half-finished fix");
}, fixtureDeadlineS(60) * 1000);
