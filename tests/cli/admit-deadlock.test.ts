// ADMITDEADLOCK1 (ompkit-dtykh): below the disk floor the gate refused even the fixes that free space.
//
// The reclaim route is not a floor bypass: a storage-labelled change whose effective staged diff is
// entirely retention/reclaim code may export on an explicitly named, physically distinct volume that
// passes the same admission rule for the export bytes. A missing alternate, a same-device alternate,
// an out-of-list path, or a non-storage change keeps the canonical refusal. Above the floor the
// decision is never consulted.

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const DEADLINE_MS = fixtureDeadlineS(120) * 1_000;
const DECISION = ownedTmp("admit-deadlock-decisions");
const CANONICAL = join(DECISION.path, "canonical");
const ALTERNATE = join(DECISION.path, "alternate");
const SAME_DEVICE = join(DECISION.path, "canonical-alt");
mkdirSync(CANONICAL, { recursive: true });
mkdirSync(ALTERNATE, { recursive: true });
mkdirSync(SAME_DEVICE, { recursive: true });

/** Call the shipped decision with a fake canonical refusal and fake volume identities. */
function decision(labels: string[], changed: string[], alternate: string | null, exportBytes = 1_400_000_000,
	refusalCode = "DISK_ADMISSION_REFUSED",
	pools: { canonical: string[] | null; alternate: string[] | null } = { canonical: ["disk0s2"], alternate: ["disk6s3"] }) {
	const target = alternate === "alternate" ? ALTERNATE : alternate === "same" ? SAME_DEVICE : null;
	const payload = JSON.stringify({ labels, changed, alternate: target, export_bytes: exportBytes, refusal_code: refusalCode, pools });
	const result = runSync(["python3", "-I", "-B", "-c", `
import json, os, runpy, stat, sys
from pathlib import Path
mod = runpy.run_path("scripts/disk_admission.py")
real_stat = os.stat
class S:
    def __init__(self, dev):
        self.st_dev = dev
        self.st_mode = stat.S_IFDIR | 0o755
def fake_stat(path, *a, **k):
    text = os.fspath(path)
    return S(2 if text.endswith("/alternate") else 1)
os.stat = fake_stat
calls = []
data = json.loads(sys.argv[1])
def fake_admit(target, needed, env=None):
    calls.append([str(target), needed])
    text = str(target)
    if text.endswith("/canonical"):
        raise mod["DiskAdmissionRefused"]("DISK_ADMISSION_REFUSED", "canonical refused")
    if text.endswith("/alternate") and os.environ.get("ALT_MODE", "admit") == "admit":
        return
    if text.endswith("/alternate") and os.environ.get("ALT_MODE") == "under":
        raise mod["DiskAdmissionRefused"]("DISK_ADMISSION_REFUSED", "alternate below its own floor")
    raise mod["DiskAdmissionRefused"]("DISK_OBSERVER_UNAVAILABLE", "unknown")
def fake_pool(path):
    text = str(path)
    chosen = data["pools"]["alternate"] if text.endswith("/alternate") else data["pools"]["canonical"]
    return frozenset(chosen) if isinstance(chosen, list) else None
mod["reclaim_export_decision"].__globals__["admit_expected_bytes"] = fake_admit
mod["reclaim_export_decision"].__globals__["backing_pool"] = fake_pool
alt = Path(data["alternate"]) if data["alternate"] else None
out = mod["reclaim_export_decision"](data["labels"], data["changed"], Path(sys.argv[2]), alt,
                                      data["export_bytes"], None, data["refusal_code"])
out["calls"] = calls
print(json.dumps(out))
					`, payload, CANONICAL], { cwd: ROOT, deadline_s: fixtureDeadlineS(60),
		env: { ...process.env, ALT_MODE: process.env["ALT_MODE"] ?? "admit" } });
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout).trim(),
		err: new TextDecoder().decode(result.stderr).trim() };
}

/** The `Bead:` trailer read, against a fake tracker on PATH. */
function trailer(messageText: string, trackerBody: string) {
	const allocation = ownedTmp("admit-deadlock-trailer");
	const dir = allocation.path;
	const message = join(dir, "message");
	writeFileSync(message, messageText);
	const br = join(dir, "br");
	writeFileSync(br, trackerBody, { mode: 0o755 });
	const result = runSync(["python3", "-I", "-B", "-c", `
import importlib.util, json, os, sys
from pathlib import Path
sys.path.insert(0, "scripts")
spec = importlib.util.spec_from_file_location("commit_preflight", "scripts/commit-preflight.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print(json.dumps(mod.bead_labels(Path(sys.argv[1]), dict(os.environ), Path(sys.argv[2]))))
`, message, dir], { cwd: ROOT, deadline_s: fixtureDeadlineS(60),
		env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` } });
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout).trim(),
		err: new TextDecoder().decode(result.stderr).trim() };
}

describe("ADMITDEADLOCK1", () => {
	test("reclaim-admit: a storage reclaim change is admitted on a distinct admitted volume", () => {
		const { rc, out, err } = decision(["storage"], ["scripts/writewatch.py", "src/scratch.ts"], "alternate");
		expect(err).toBe("");
		expect(rc).toBe(0);
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(true);
		expect(doc.route).toBe("alternate");
		expect(doc.root).toBe(ALTERNATE);
		expect(doc.bytes).toBe(1_400_000_000);
		expect(doc.calls).toEqual([[ALTERNATE, 1_400_000_000]]);
		expect(doc.line).toContain("physically distinct alternate volume");
	}, DEADLINE_MS);

	test("reclaim-admit: no alternate, a same-device alternate, and out-of-list paths all refuse", () => {
		const none = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], null).out);
		expect(none.admitted).toBe(false);
		expect(none.line).toContain("OMP_KIT_EXPORT_ROOT");
		const same = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], "same").out);
		expect(same.admitted).toBe(false);
		expect(same.line).toContain("canonical device");
		const outside = JSON.parse(decision(["storage"], ["scripts/writewatch.py", "src/land.ts"], "alternate").out);
		expect(outside.admitted).toBe(false);
		expect(outside.outside).toEqual(["src/land.ts"]);
		const gate = JSON.parse(decision(["storage"], ["scripts/disk_admission.py"], "alternate").out);
		expect(gate.admitted).toBe(false);
		expect(gate.outside).toEqual(["scripts/disk_admission.py"]);
		const empty = JSON.parse(decision(["storage"], [], "alternate").out);
		expect(empty.admitted).toBe(false);
		expect(empty.line).toContain("no changed path");
	}, DEADLINE_MS);

	test("reclaim-admit: a zero-byte export never reaches the alternate volume", () => {
		const doc = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], "alternate", 0).out);
		expect(doc.admitted).toBe(false);
		expect(doc.line).toContain("no positive export size");
		expect(doc.calls).toEqual([]);
	}, DEADLINE_MS);

	test("reclaim-admit: distinct volume devices in one APFS container are refused before export", () => {
		const doc = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], "alternate", 1_400_000_000,
			"DISK_ADMISSION_REFUSED", { canonical: ["disk0s2"], alternate: ["disk0s2"] }).out);
		expect(doc.admitted).toBe(false);
		expect(doc.pool).toEqual(["disk0s2"]);
		expect(doc.line).toContain("shares the canonical backing pool");
		expect(doc.calls).toEqual([]);
	}, DEADLINE_MS);

	test("reclaim-admit: an unresolvable backing pool keeps the refusal", () => {
		const doc = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], "alternate", 1_400_000_000,
			"DISK_ADMISSION_REFUSED", { canonical: null, alternate: ["disk6s3"] }).out);
		expect(doc.admitted).toBe(false);
		expect(doc.line).toContain("backing pool is unresolvable");
		expect(doc.calls).toEqual([]);
	}, DEADLINE_MS);

	test("backing-pool: Data/VM/Preboot in disk3 share disk0s2; ZestData disk8 is disk6s3", () => {
		const listing = {
			Containers: [
				{ ContainerReference: "disk3", PhysicalStores: [{ DeviceIdentifier: "disk0s2" }] },
				{ ContainerReference: "disk8", PhysicalStores: [{ DeviceIdentifier: "disk6s3" }] },
			],
		};
		const result = runSync(["python3", "-I", "-B", "-c", `
import json, runpy, sys
mod = runpy.run_path("scripts/disk_admission.py")
info, listing = json.loads(sys.argv[1]), json.loads(sys.argv[2])
pools = mod["backing_pool_from_plists"]
print(json.dumps({
  "data": sorted(pools({"APFSContainerReference": "disk3"}, listing) or []),
  "vm": sorted(pools({"APFSContainerReference": "disk3"}, listing) or []),
  "preboot": sorted(pools({"APFSContainerReference": "disk3"}, listing) or []),
  "zestdata": sorted(pools({"APFSContainerReference": "disk8"}, listing) or []),
  "missing": pools({"APFSContainerReference": "disk3"}, None),
}))
`, JSON.stringify({}), JSON.stringify(listing)], { cwd: ROOT, deadline_s: fixtureDeadlineS(60) });
		expect(result.rc).toBe(0);
		const doc = JSON.parse(new TextDecoder().decode(result.stdout));
		expect(doc.data).toEqual(["disk0s2"]);
		expect(doc.vm).toEqual(["disk0s2"]);
		expect(doc.preboot).toEqual(["disk0s2"]);
		expect(doc.zestdata).toEqual(["disk6s3"]);
		expect(doc.missing).toBe(null);
	}, DEADLINE_MS);

	test("reclaim-admit: an unavailable observer never reaches the alternate volume", () => {
		const doc = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], "alternate",
			1_400_000_000, "DISK_OBSERVER_UNAVAILABLE").out);
		expect(doc.admitted).toBe(false);
		expect(doc.line).toContain("DISK_OBSERVER_UNAVAILABLE");
		expect(doc.calls).toEqual([]);
	}, DEADLINE_MS);

	test("reclaim-admit: a locally refused preflight runs the export list through rch with the accepted argv", () => {
		const work = ownedTmp("admit-deadlock-remote");
		const bin = join(work.path, "bin");
		const log = join(work.path, "remote-rch.log");
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(bin, "rch"), `#!/usr/bin/env python3
import json, sys
argv = sys.argv[1:]
with open(${JSON.stringify(log)}, "a", encoding="utf-8") as handle:
    handle.write(" ".join(argv) + "\\n")
def reply(data):
    print(json.dumps({"success": True, "data": data}))
    sys.exit(0)
if argv[:2] == ["workers", "list"]:
    reply({"workers": [{"id": "contabo-1", "host": "127.0.0.1", "user": "root", "total_slots": 4}]})
if argv[:3] == ["daemon", "admission", "status"]:
    reply({"status": "open", "admission_closed": False, "maintenance_owner": None})
if argv and argv[0] == "status":
    reply({"daemon": {"workers": [{"id": "contabo-1", "status": "healthy", "used_slots": 0, "total_slots": 4, "pressure_telemetry_fresh": True, "pressure_confidence": "high", "pressure_state": "healthy", "pressure_build_disk_free_bytes": 64 * 1024 ** 3, "pressure_memory_pressure": 5}], "active_builds": [], "queued_builds": []}})
if argv and argv[0] == "admit":
    worker = argv[argv.index("--worker") + 1]
    reply({"selection": {"diagnostics": {"workers": [{"worker_id": worker, "final_decision": "admit", "final_reason": "requires 10 GiB free"}]}}})
if argv and argv[0] == "exec":
    sys.exit(0)
sys.exit(2)
`);
		chmodSync(join(bin, "rch"), 0o755);
		const result = runSync(["python3", "-I", "-B", "-c", `
import os, runpy, sys
from pathlib import Path
sys.path.insert(0, "scripts")
from kitlib_run import run as bounded_run
mod = runpy.run_path("scripts/commit-preflight.py")
work = Path(sys.argv[1])
repo = work / "repo"
(repo / "tests" / "cli").mkdir(parents=True)
(repo / "tests" / "cli" / "admit-deadlock.test.ts").write_text("export {}\\n")
for git_argv in (["git", "init", "-q", str(repo)],
                 ["git", "-C", str(repo), "add", "tests/cli/admit-deadlock.test.ts"],
                 ["git", "-C", str(repo), "-c", "user.email=t@example.invalid", "-c", "user.name=Test",
                  "commit", "-q", "-m", "fixture"]):
    outcome = bounded_run(git_argv, deadline_s=60, stdin=b"")
    if outcome.rc != 0:
        raise RuntimeError("fixture git failed: " + outcome.stderr.decode(errors="replace"))
os.chdir(repo)
env = dict(os.environ)
for key in list(env):
    if key.startswith("GIT_"):
        del env[key]
env["TMPDIR"] = str(work / "tmp")
Path(env["TMPDIR"]).mkdir(exist_ok=True)
env["PATH"] = sys.argv[2] + os.pathsep + env.get("PATH", "/usr/bin:/bin")
def refuse(*a, **k):
    raise mod["DiskAdmissionRefused"]("DISK_ADMISSION_REFUSED", "canonical refused")
g = mod["export_tests"].__globals__
g["admit_expected_bytes"] = refuse
g["tracked_tree_bytes"] = lambda *a, **k: 10
g["reclaim_export_decision"] = lambda *a, **k: {"admitted": False, "line": "no alternate", "scope": {"storage": True, "paths": ["src/scratch.ts"], "outside": []}}
rc = mod["export_tests"](["tests/cli/admit-deadlock.test.ts"], env,
                         Path("."), Path("."), 1,
                         admission_labels=["storage"], admission_changed=["src/scratch.ts"])
print("remote_rc", rc)
sys.exit(rc)
`, work.path, bin], { cwd: ROOT, deadline_s: fixtureDeadlineS(60),
			env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, PYTHONPATH: join(ROOT, "scripts"),
				GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
		expect(result.rc, new TextDecoder().decode(result.stdout) + "\n" + new TextDecoder().decode(result.stderr)).toBe(0);
		const lines = readFileSync(log, "utf8");
		expect(lines).toContain("exec --job --require-remote");
		expect(lines).toContain("scripts/suite-metrics.py stage");
		expect(lines).not.toContain("--clean-overlay");
		expect(lines).not.toContain("--base ");
		expect(lines).not.toContain("--overlay-path");
		expect(lines).not.toContain("env PATH=");
	}, DEADLINE_MS);
	test("reclaim-admit: an alternate that refuses the export keeps the refusal and creates nothing", () => {
		process.env["ALT_MODE"] = "under";
		try {
			const doc = JSON.parse(decision(["storage"], ["scripts/writewatch.py"], "alternate").out);
			expect(doc.admitted).toBe(false);
			expect(doc.line).toContain("alternate export volume refused the export");
			expect(doc.calls).toEqual([[ALTERNATE, 1_400_000_000]]);
		} finally {
			delete process.env["ALT_MODE"];
		}
	}, DEADLINE_MS);
	test("reclaim-admit: the Bead trailer reads labels and fails closed without one", () => {
		const ok = trailer("subject\n\nBead: fake-storage\n", "#!/bin/sh\nprintf '[{\"labels\":[\"storage\"]}]\\n'\n");
		expect(ok.err).toBe("");
		expect(ok.rc).toBe(0);
		expect(JSON.parse(ok.out)).toEqual(["storage"]);
		const none = trailer("subject without a trailer\n", "#!/bin/sh\nexit 1\n");
		expect(none.rc).toBe(0);
		expect(JSON.parse(none.out)).toEqual([]);
	}, DEADLINE_MS);

	test("remote-route: a non-storage change below the floor is refused with the accepted route named", () => {
		const { out } = decision([], ["src/land.ts"], "alternate");
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(false);
		expect(doc.line).toContain("DISK_ADMISSION_REFUSED");
		expect(doc.line).toContain("OMP_KIT_EXPORT_ROOT");
		expect(doc.line).toContain("NOT an escape");
		expect(doc.line).toContain("full-suite-remote.py");
		expect(doc.calls).toEqual([]);
	}, DEADLINE_MS);

	test("above-floor: the decision never admits a change without a storage label", () => {
		const { out } = decision([], ["scripts/writewatch.py"], "alternate", 0);
		const doc = JSON.parse(out);
		expect(doc.admitted).toBe(false);
	}, DEADLINE_MS);
});
