/**
 * A role that hits a transient provider 5xx (HTTP 500-504, type=server_error)
 * retries once on the same routed model; a second transient failure defers the
 * bead as DEFERRED:provider-transient with the request id, and no other model
 * is ever started. A non-transient role failure still blocks as
 * BLOCKED:ROLE_FAILED.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/**
 * FAKE_TRANSIENT_5XX lists models whose role exits 1 with a 500 server_error terminal error for the
 * first FAKE_TRANSIENT_ATTEMPTS launches; FAKE_TRANSIENT_MIXED=1 makes the second launch fail with a
 * generic unmarked provider outage instead; FAKE_TRANSIENT_SECOND_REFUSED=1 makes the second launch a
 * usage-limit refusal. FAKE_WORK_FAIL and FAKE_WORK_500 list models that exit 1 with a real work
 * error (the latter mentioning "500 tests failed"). Every other launch runs the harness's fake role.
 */
function installTransientShim(h: Harness): void {
	const omp = join(h.bin, "omp");
	const countFile = join(h.dir, "transient.count");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
model=""; prev=""
for a in "$@"; do
if [ "$prev" = "--model" ]; then model="$a"; fi
prev="$a"
done
for m in \${FAKE_TRANSIENT_5XX:-}; do
	if [ "$m" = "$model" ]; then
		count=0
		if [ -f "${countFile}" ]; then count=$(cat "${countFile}"); fi
		count=$((count + 1))
		printf '%s' "$count" > "${countFile}"
		if [ "$count" -le "\${FAKE_TRANSIENT_ATTEMPTS:-0}" ]; then
			echo "omp $*" >> "${h.logPath("omp")}"
			if [ "$count" -eq 2 ] && [ "\${FAKE_TRANSIENT_SECOND_REFUSED:-0}" = "1" ]; then
				echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"429 usage_limit_reached"}}'
			elif [ "$count" -eq 2 ] && [ "\${FAKE_TRANSIENT_MIXED:-0}" = "1" ]; then
				echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"provider temporarily unavailable"}}'
			else
				echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"500 internal server error (type=server_error param=internal_error) x-request-id: req-5xx-'"$count"'"}}'
			fi
			exit 1
		fi
		exec "${h.bin}/omp.base" "$@"
	fi
done
for m in \${FAKE_WORK_FAIL:-}; do
	if [ "$m" = "$model" ]; then
		echo "omp $*" >> "${h.logPath("omp")}"
		echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"error: acceptance test failed in builder work"}}'
		exit 1
	fi
done
for m in \${FAKE_WORK_500:-}; do
	if [ "$m" = "$model" ]; then
		echo "omp $*" >> "${h.logPath("omp")}"
		echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"500 tests failed"}}'
		exit 1
	fi
done
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

/** Snapshot-capable ovnfs shim for the dirty verifier resume test: snap packs bytes, ls lists sealed snapshots, rm keeps sticky snapshots, new --from restores. */
function installSnapshotOvnfsShim(h: Harness): void {
	const snaps = join(h.dir, "ovnfs-snaps");
	mkdirSync(snaps, { recursive: true });
	const py = join(h.bin, "ovnfs-fake.py");
	writeFileSync(py, `import json, os, shutil, sys, tarfile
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
                try: rows.append(json.load(open(os.path.join(snaps, fn))))
                except Exception: pass
    return rows
def remove_snap(name):
    for path in (snap_path(name), os.path.join(snaps, name + ".tar")):
        try: os.remove(path)
        except FileNotFoundError: pass
if cmd == "snap":
    name = args[1]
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
    target = next((a for a in args[1:] if not a.startswith("--")), None)
    checkouts = []
    if target is not None and not target.startswith("/"):
        rows = [r for r in rows if r.get("checkout") == target]
        path = os.path.join(root, target)
        if os.path.isdir(path):
            checkouts.append({"id": "instance-" + target, "name": target, "path": path, "source": os.getcwd(), "dirty": True, "touched": "2020-01-01T00:00:00Z"})
    print(json.dumps({"checkouts": checkouts, "snapshots": rows}))
    sys.exit(0)
if cmd == "rm":
    name = args[1]
    sticky = "--sticky-snapshots" in args[2:]
    if "--if-id" in args and args[args.index("--if-id") + 1] != "instance-" + name:
        sys.exit(4)
    shutil.rmtree(os.path.join(root, name), ignore_errors=True)
    if not sticky:
        remove_snap(name)
    sys.exit(0)
if cmd == "new":
    name = None
    frm = None
    i = 1
    while i < len(args):
        if args[i] == "--name" and i + 1 < len(args): name = args[i + 1]; i += 2
        elif args[i] == "--from" and i + 1 < len(args): frm = args[i + 1]; i += 2
        else: i += 1
    if frm is not None and name is not None:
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
FAKE_OVNFS_ROOT="${h.dir}/ovnfs" FAKE_OVNFS_SNAPS="${snaps}" FAKE_OVNFS_BASE="${h.bin}/ovnfs.base" export FAKE_OVNFS_ROOT FAKE_OVNFS_SNAPS FAKE_OVNFS_BASE
case "$1" in
	snap|ls|rm) { echo "ovnfs $*"; echo; } >> "${h.logPath("ovnfs")}"; exec python3 "${py}" "$@";;
	new)
		case "$*" in *"--from "*) { echo "ovnfs $*"; echo; } >> "${h.logPath("ovnfs")}"; exec python3 "${py}" "$@";; esac
		exec "${h.bin}/ovnfs.base" "$@";;
	*) exec "${h.bin}/ovnfs.base" "$@";;
esac
`);
	chmodSync(ovnfs, 0o755);
}

/** A duplicate checkout name fails like the real daemon instead of being silently replaced by the fake ovnfs. */
function installDuplicateOvnfsGuard(h: Harness): void {
	const ovnfs = join(h.bin, "ovnfs");
	renameSync(ovnfs, join(h.bin, "ovnfs.base"));
	writeFileSync(ovnfs, `#!/bin/sh
if [ "$1" = "new" ]; then
	name=""; prev=""
	for a in "$@"; do
		if [ "$prev" = "--name" ]; then name="$a"; fi
		prev="$a"
	done
	if [ -n "$name" ] && [ -e "${h.dir}/ovnfs/$name" ]; then
		{ echo "ovnfs $*"; echo; } >> "${h.logPath("ovnfs")}"
		echo "ovnfs: checkout $name already exists" >&2
		exit 1
	fi
fi
exec "${h.bin}/ovnfs.base" "$@"
`);
	chmodSync(ovnfs, 0o755);
}

async function runPipeline(h: Harness, bead: string, flags: Record<string, string | true>, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
	return runPipelineCommand(h, "run", runFlags(h, bead, flags), extraEnv);
}

async function resumePipeline(h: Harness, bead: string, flags: Record<string, string | true>, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
	return runPipelineCommand(h, "resume", { "--bead": bead, "--result-dir": h.resultDir, ...flags }, extraEnv);
}

function runFlags(h: Harness, bead: string, flags: Record<string, string | true>): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan", ...flags };
}

async function runPipelineCommand(h: Harness, sub: "run" | "resume", flags: Record<string, string | true>, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request(sub, flags));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

/** The models a role's label ran on, in call order, read from the omp call log. */
function modelsRunBy(h: Harness, bead: string, role: string): string[] {
	const label = `TestSeat-${role}-${bead}`;
	return h.calls("omp")
		.filter((line) => line.includes(`--agent-name ${label}`))
		.map((line) => /--model (\S+)/.exec(line)?.[1] ?? "");
}

function events(h: Harness, bead: string): string[] {
	const ledger = JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineExports.PipelineLedger;
	return ledger.events;
}

test("a role that fails once with a 500 server_error is retried once on the same model and completes", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr1");
	const out = await runPipeline(h, "kit-tr1", { "--builder-model": "test-prov/b" }, {
		FAKE_TRANSIENT_5XX: "test-prov/b",
		FAKE_TRANSIENT_ATTEMPTS: "1",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
	expect(modelsRunBy(h, "kit-tr1", "builder")).toEqual(["test-prov/b", "test-prov/b"]);
}, fixtureDeadlineS(120) * 1000);

test("a role that fails twice with a 500 server_error ends DEFERRED:provider-transient with the request id", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr2");
	const out = await runPipeline(h, "kit-tr2", { "--builder-model": "test-prov/b" }, {
		FAKE_TRANSIENT_5XX: "test-prov/b",
		FAKE_TRANSIENT_ATTEMPTS: "2",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("DEFERRED:provider-transient");
	expect(String(out.data["detail"])).toContain("req-5xx-2");
	expect(events(h, "kit-tr2").some((line) => line.includes("provider-transient") && line.includes("req-5xx-2"))).toBe(true);
	expect(modelsRunBy(h, "kit-tr2", "builder")).toEqual(["test-prov/b", "test-prov/b"]);
}, fixtureDeadlineS(120) * 1000);

test("a non-transient role failure still ends BLOCKED:ROLE_FAILED", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr3");
	const out = await runPipeline(h, "kit-tr3", { "--builder-model": "test-prov/b" }, {
		FAKE_WORK_FAIL: "test-prov/b",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("BLOCKED:ROLE_FAILED");
	expect(modelsRunBy(h, "kit-tr3", "builder")).toEqual(["test-prov/b"]);
}, fixtureDeadlineS(120) * 1000);

test("same model only: a transient 5xx never starts another model even when fallbacks are configured", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr4");
	const out = await runPipeline(h, "kit-tr4", { "--builder-model": "test-prov/b1,test-prov/b2" }, {
		FAKE_TRANSIENT_5XX: "test-prov/b1",
		FAKE_TRANSIENT_ATTEMPTS: "2",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("DEFERRED:provider-transient");
	const models = modelsRunBy(h, "kit-tr4", "builder");
	expect(models.length).toBeGreaterThan(0);
	expect(models.every((model) => model === "test-prov/b1")).toBe(true);
	expect(models).not.toContain("test-prov/b2");
}, fixtureDeadlineS(120) * 1000);

test("a transient 5xx followed by an unmarked provider outage stays on the routed model and defers", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr5");
	const out = await runPipeline(h, "kit-tr5", { "--builder-model": "test-prov/b1,test-prov/b2" }, {
		FAKE_TRANSIENT_5XX: "test-prov/b1",
		FAKE_TRANSIENT_ATTEMPTS: "2",
		FAKE_TRANSIENT_MIXED: "1",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("DEFERRED:provider-transient");
	expect(modelsRunBy(h, "kit-tr5", "builder")).toEqual(["test-prov/b1", "test-prov/b1"]);
}, fixtureDeadlineS(120) * 1000);

test("a provider refusal after a transient retry parks as provider-refusal, not provider-transient", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr6");
	const out = await runPipeline(h, "kit-tr6", { "--builder-model": "test-prov/b" }, {
		FAKE_TRANSIENT_5XX: "test-prov/b",
		FAKE_TRANSIENT_ATTEMPTS: "2",
		FAKE_TRANSIENT_SECOND_REFUSED: "1",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("PARKED:provider-refusal");
	expect(modelsRunBy(h, "kit-tr6", "builder")).toEqual(["test-prov/b", "test-prov/b"]);
}, fixtureDeadlineS(120) * 1000);

test("a work error mentioning 500 tests failed is not a transient provider failure", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	h.mkBead("kit-tr7");
	const out = await runPipeline(h, "kit-tr7", { "--builder-model": "test-prov/b" }, {
		FAKE_WORK_500: "test-prov/b",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("BLOCKED:ROLE_FAILED");
	expect(modelsRunBy(h, "kit-tr7", "builder")).toEqual(["test-prov/b"]);
}, fixtureDeadlineS(120) * 1000);

test("a verifier transient deferral snapshots and removes dirty retained work before a fresh serial checkout runs", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	installSnapshotOvnfsShim(h);
	h.mkBead("kit-tr9");
	const flags = { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r", "--verifier-model": "test-prov/v" };
	const env = {
		FAKE_TRANSIENT_5XX: "test-prov/v",
		FAKE_TRANSIENT_ATTEMPTS: "2",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	};
	const first = await runPipeline(h, "kit-tr9", flags, env);
	expect(first.data["state"], JSON.stringify(first.data)).toBe("DEFERRED:provider-transient");
	const before = JSON.parse(readFileSync(join(h.resultDir, "kit-tr9.json"), "utf8")) as { checkouts: { name: string; path: string; role: string }[] };
	const old = before.checkouts.find((entry) => entry.role === "verifier");
	expect(old).toBeDefined();
	if (old === undefined) throw new Error("no verifier checkout was created");
	writeFileSync(join(old.path, "work.txt"), "dirty verifier tracked edit\n");
	writeFileSync(join(old.path, "verifier-untracked.txt"), "dirty verifier bytes\n");
	const resumed = await resumePipeline(h, "kit-tr9", {}, { ...env, FAKE_TRANSIENT_ATTEMPTS: "0" });
	expect(resumed.data["state"], JSON.stringify(resumed.data)).toBe("CLOSED");
	const ledger = JSON.parse(readFileSync(join(h.resultDir, "kit-tr9.json"), "utf8")) as {
		snapshots?: { checkout: string; id: string }[];
		snapshotRecoveries?: { original: { name: string }; snapshot: { id: string }; recovery: { path: string } }[];
	};
	const recovery = (ledger.snapshotRecoveries ?? []).find((row) => row.original.name === old.name);
	expect(recovery).toBeDefined();
	if (recovery === undefined) throw new Error("dirty verifier snapshot recovery was not recorded");
	expect(readFileSync(join(recovery.recovery.path, "verifier-untracked.txt"), "utf8")).toBe("dirty verifier bytes\n");
	expect(readFileSync(join(recovery.recovery.path, "work.txt"), "utf8")).toContain("dirty verifier tracked edit");
	expect((ledger.snapshots ?? []).some((row) => row.checkout === old.name && row.id === recovery.snapshot.id)).toBe(true);
	expect(existsSync(old.path)).toBe(false);
	expect(h.calls("ovnfs").some((line) => line.startsWith(`ovnfs snap ${old.name}`) && line.includes("--wait"))).toBe(true);
	expect(h.calls("ovnfs").some((line) => line.startsWith(`ovnfs rm ${old.name}`) && line.includes("--sticky-snapshots"))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("a verifier transient deferral resumes on its clean retained checkout without a duplicate verify name", async () => {
	const h = await makeHarness();
	installTransientShim(h);
	installDuplicateOvnfsGuard(h);
	h.mkBead("kit-tr8");
	const flags = { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r", "--verifier-model": "test-prov/v" };
	const env = {
		FAKE_TRANSIENT_5XX: "test-prov/v",
		FAKE_TRANSIENT_ATTEMPTS: "2",
		PIPELINE_PROVIDER_RETRY_MS: "0",
	};
	const first = await runPipeline(h, "kit-tr8", flags, env);
	expect(first.data["state"], JSON.stringify(first.data)).toBe("DEFERRED:provider-transient");
	expect(h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new") && line.includes("-verify-")).length).toBe(1);
	const resumed = await resumePipeline(h, "kit-tr8", {}, { ...env, FAKE_TRANSIENT_ATTEMPTS: "0" });
	expect(resumed.data["state"], JSON.stringify(resumed.data)).toBe("CLOSED");
	expect(h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new") && line.includes("-verify-")).length).toBe(1);
	expect(h.calls("ovnfs").some((line) => line.includes("already exists"))).toBe(false);
}, fixtureDeadlineS(180) * 1000);
