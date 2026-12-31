// PREFLIGHTREMOTE1 (ompkit-x9msas.27): oversized commit-preflight affected selections are
// routed before any local export runs, using retained per-file timings against the 300 s
// enclosing budget. Placement uses the frozen staged index tree (never working-tree bytes),
// the remote bound counts queue/upload, and only complete exact-tree remote evidence passes.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const fx = ownedTmp("commit-preflight-remote");
const stubDir = join(fx.path, "bin");
mkdirSync(stubDir, { recursive: true });
const rchStub = join(stubDir, "rch");
writeFileSync(rchStub, `#!/usr/bin/env python3
import json, os, shutil, subprocess, sys, tempfile

argv = sys.argv[1:]
log = os.environ.get("RCH_STUB_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(" ".join(argv) + "\\n")
if argv[:2] == ["workers", "list"]:
    print(json.dumps({"success": True, "data": {"workers": [{"id": "contabo-1", "host": "127.0.0.1", "user": "root", "total_slots": 4}]}}))
    sys.exit(0)
if argv[:3] == ["daemon", "admission", "status"]:
    print(json.dumps({"success": True, "data": {"status": "open", "admission_closed": False, "maintenance_owner": None}}))
    sys.exit(0)
if argv and argv[0] == "status":
    print(json.dumps({"success": True, "data": {"daemon": {"workers": [{"id": "contabo-1", "status": "healthy", "used_slots": 0, "total_slots": 4, "pressure_telemetry_fresh": True, "pressure_confidence": "high", "pressure_state": "healthy", "pressure_build_disk_free_bytes": 64 * 1024 ** 3, "pressure_memory_pressure": 5}], "active_builds": [], "queued_builds": []}}}))
    sys.exit(0)
if argv and argv[0] == "admit":
    worker = argv[argv.index("--worker") + 1]
    print(json.dumps({"success": True, "data": {"selection": {"diagnostics": {"workers": [{"worker_id": worker, "final_decision": "admit", "final_reason": "requires 10 GiB free"}]}}}}))
    sys.exit(0)
if not argv or argv[0] != "exec":
    sys.exit(2)
if "--" not in argv:
    sys.exit(2)
cmd = argv[argv.index("--") + 1:]
base = os.getcwd()
work = tempfile.mkdtemp(prefix="rch-stub-", dir=os.environ.get("TMPDIR") or ".")
for name in os.listdir(base):
    if name in (".git", "var", "node_modules"):
        continue
    source = os.path.join(base, name)
    target = os.path.join(work, name)
    if os.path.isdir(source) and not os.path.islink(source):
        shutil.copytree(source, target, symlinks=True)
    else:
        shutil.copy2(source, target, follow_symlinks=False)
mode = os.environ.get("RCH_STUB_EVIDENCE", "green")
if mode == "green":
    result = subprocess.run(cmd, cwd=work, capture_output=True, text=True, timeout=120)
    sys.stdout.write(result.stdout)
    sys.stderr.write(result.stderr)
    sys.exit(result.returncode)
if mode == "partial":
    print("Ran 1 test across 1 file.")
    print("")
    print(" 1 pass")
    print(" 0 fail")
    sys.exit(0)
if mode == "wrong-tree":
    print("EXPORT-TREE-DIGEST " + "0" * 64)
    for path in ("tests/cli/a.test.ts", "tests/cli/b.test.ts", "tests/cli/c.test.ts"):
        print("GREEN script-suite " + path)
    print("Ran 3 tests across 3 files.")
    print("")
    print(" 3 pass")
    print(" 0 fail")
    sys.exit(0)
sys.exit(2)
`);
runSync(["chmod", "755", rchStub], { deadline_s: fixtureDeadlineS(10) });

const PY = `
import json, os, runpy, shutil, subprocess, sys
from pathlib import Path

module = os.environ.get("PREFLIGHTREMOTE_MODULE") or "scripts/commit-preflight.py"
module_dir = str(Path(module).resolve().parent)
sys.path.insert(0, module_dir)
sys.path.insert(0, "scripts")
mod = runpy.run_path(module)
work = Path(sys.argv[1])
mode = sys.argv[2]
stub = sys.argv[3]
log = Path(sys.argv[4])
root = work / ("repo-" + mode)
root.mkdir(parents=True, exist_ok=True)

def git(*args):
    result = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise AssertionError("git " + " ".join(args) + " failed: " + result.stderr)
    return result.stdout.strip()

git("init", "-q")
git("config", "user.email", "fixture@example.invalid")
git("config", "user.name", "Fixture")
for directory in ("tests/cli", "scripts", ".github"):
    (root / directory).mkdir(parents=True, exist_ok=True)
staged_files = ["tests/cli/a.test.ts", "tests/cli/b.test.ts", "tests/cli/c.test.ts"]
for path in staged_files + ["tests/cli/small.test.ts"]:
    (root / path).write_text("export const bytes = 'head';\\n")
(root / "scripts" / "suite-metrics.py").write_text(
    "import sys\\n" +
    "args = sys.argv[1:]\\n" +
    "runner = args[args.index('--runner') + 1]\\n" +
    "paths = [a for a in args if a.startswith('tests/')]\\n" +
    "if runner == 'scripts':\\n" +
    "    for p in paths:\\n" +
    "        kind = 'python-suite' if p.endswith('.py') else 'script-suite'\\n" +
    "        print('GREEN ' + kind + ' ' + p)\\n" +
    "else:\\n" +
    "    print('Ran ' + str(len(paths)) + ' tests across ' + str(len(paths)) + ' files.')\\n" +
    "    print('')\\n" +
    "    print(' ' + str(len(paths)) + ' pass')\\n" +
    "    print(' 0 fail')\\n"
)
(root / ".github" / "core-test-timings.json").write_text(json.dumps({
    "version": 1,
    "files": {
        "tests/cli/a.test.ts": 60000,
        "tests/cli/b.test.ts": 60000,
        "tests/cli/c.test.ts": 60000,
        "tests/cli/small.test.ts": 500,
    },
}))
git("add", "-A")
git("commit", "-q", "-m", "fixture head")
for path in staged_files:
    (root / path).write_text("export const bytes = 'staged';\\n")
git("add", "--", *staged_files)
staged_tree = git("write-tree")
# Unstaged worktree bytes and a forged small timing table must never reach placement or transfer.
for path in staged_files:
    (root / path).write_text("export const bytes = 'unstaged';\\n")
(root / ".github" / "core-test-timings.json").write_text(json.dumps({
    "version": 1, "files": {path: 1 for path in staged_files},
}))
objects = git("rev-parse", "--path-format=absolute", "--git-path", "objects")
priv = work / "objects"
priv.mkdir(exist_ok=True)
os.chdir(root)
env = dict(os.environ)
for key in list(env):
    if key.startswith("GIT_"):
        del env[key]
env["TMPDIR"] = str(work / "tmp")
Path(env["TMPDIR"]).mkdir(exist_ok=True)
env["PATH"] = str(stub) + os.pathsep + env.get("PATH", "/usr/bin:/bin")
env["RCH_STUB_LOG"] = str(log)
env["GIT_OBJECT_DIRECTORY"] = str(priv)
env["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = json.dumps(objects)
env["GIT_CEILING_DIRECTORIES"] = str(work)

g = mod["export_tests"].__globals__
g["admit_expected_bytes"] = lambda *a, **k: None
g["tracked_tree_bytes"] = lambda *a, **k: 1024

def route(tests, workers=2):
    if "preflight_selection_route" not in mod:
        raise AssertionError("PREFLIGHTREMOTE1_LOCAL_OVERFLOW_UNROUTED: no timing route in parent")
    return mod["preflight_selection_route"](tests, env, root, workers)

def call_export(tests, authors=True, workers=2):
    if "preflight_selection_route" not in mod:
        raise AssertionError("PREFLIGHTREMOTE1_LOCAL_OVERFLOW_UNROUTED: no timing route in parent")
    return mod["export_tests"](tests, env, root, root, workers, author_selection=authors)

result = {"staged_tree": staged_tree}
if mode == "control":
    small = route(["tests/cli/small.test.ts"])
    oversized = route(staged_files)
    result["small_route"] = small
    result["oversized_route"] = oversized
    rc = call_export(staged_files)
    result["export_rc"] = rc
    result["argv_log"] = log.read_text() if log.exists() else ""
    result["staged_bytes"] = git("show", ":" + staged_files[0])
    result["worktree_bytes"] = (root / staged_files[0]).read_text()
    print(json.dumps(result))
elif mode == "small_export":
    result["route"] = route(["tests/cli/small.test.ts"])
    result["export_rc"] = call_export(["tests/cli/small.test.ts"], authors=False)
    result["argv_log"] = log.read_text() if log.exists() else ""
    print(json.dumps(result))
else:
    result["route"] = route(staged_files)
    env["RCH_STUB_EVIDENCE"] = mode
    result["export_rc"] = call_export(staged_files)
    result["argv_log"] = log.read_text() if log.exists() else ""
    print(json.dumps(result))
`;

type ResultDoc = {
	staged_tree?: string;
	route?: { route: string; predicted_local_s: number; remote_bound_s: number; budget_s: number; within_budget: boolean; unseen: number };
	small_route?: { route: string; predicted_local_s: number; remote_bound_s: number; budget_s: number; within_budget: boolean; unseen: number };
	oversized_route?: { route: string; predicted_local_s: number; remote_bound_s: number; budget_s: number; within_budget: boolean; unseen: number };
	export_rc?: number;
	argv_log?: string;
	staged_bytes?: string;
	worktree_bytes?: string;
};

async function runPython(mode: string) {
	const work = join(fx.path, "py-" + mode);
	mkdirSync(work, { recursive: true });
	mkdirSync(join(work, "tmp"), { recursive: true });
	const log = join(work, "rch.log");
	const result = await run(["python3", "-I", "-B", "-", work, mode, stubDir, log], {
		cwd: join(process.env.PREFLIGHTREMOTE_REPO ?? process.cwd()),
		deadline_s: fixtureDeadlineS(90),
		stdin: PY,
		env: {
			...process.env,
			PREFLIGHTREMOTE_MODULE: process.env.PREFLIGHTREMOTE_MODULE ?? "",
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CEILING_DIRECTORIES: work,
			RCH_STUB_LOG: log,
			RCH_STUB_EVIDENCE: "green",
			TMPDIR: join(work, "tmp"),
		},
	});
	const out = new TextDecoder().decode(result.stdout).trim();
	const err = new TextDecoder().decode(result.stderr).trim();
	let doc: ResultDoc | null = null;
	try { doc = JSON.parse(out.split("\n").pop() ?? ""); } catch { doc = null; }
	return { rc: result.rc, out, err, doc };
}

test("PREFLIGHTREMOTE1 exact staged selection routes within the budget", async () => {
	const got = await runPython("control");
	expect(got.doc, `PREFLIGHTREMOTE1_ROUTE_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	const doc = got.doc!;
	expect(doc.small_route?.route, "PREFLIGHTREMOTE1_SMALL_NOT_LOCAL").toBe("local");
	expect(doc.small_route?.predicted_local_s ?? 999, "PREFLIGHTREMOTE1_SMALL_OVER_BUDGET").toBeLessThan(300);
	expect(doc.oversized_route?.route, "PREFLIGHTREMOTE1_OVERSIZED_NOT_REMOTE").toBe("remote");
	expect(doc.oversized_route?.predicted_local_s ?? 0, "PREFLIGHTREMOTE1_OVERSIZED_NOT_OVER_BUDGET").toBeGreaterThan(300);
	expect(doc.oversized_route?.remote_bound_s ?? 999, "PREFLIGHTREMOTE1_REMOTE_BOUND_MISSING_OVERHEAD").toBeLessThanOrEqual(300);
	expect(doc.oversized_route?.within_budget, "PREFLIGHTREMOTE1_REMOTE_NOT_WITHIN_BUDGET").toBe(true);
	expect(doc.oversized_route?.unseen, "PREFLIGHTREMOTE1_STAGED_TIMINGS_NOT_USED").toBe(0);
	expect(doc.export_rc, `PREFLIGHTREMOTE1_EXPORT_REFUSED ${got.out}\\n${got.err}`).toBe(0);
	expect(doc.argv_log ?? "", "PREFLIGHTREMOTE1_REMOTE_NOT_DISPATCHED").toContain("exec --job --require-remote");
	expect(got.out, "PREFLIGHTREMOTE1_STAGED_TREE_NOT_BOUND").toContain("EXPORT-TREE-DIGEST");
	expect(got.out, "PREFLIGHTREMOTE1_ROUTE_LINE_MISSING").toContain("preflight-route: remote");
	expect(doc.staged_bytes, "PREFLIGHTREMOTE1_STAGED_BYTES_CHANGED").toBe("export const bytes = 'staged';");
	expect(doc.worktree_bytes, "PREFLIGHTREMOTE1_WORKTREE_BYTES_LEAKED").toBe("export const bytes = 'unstaged';\n");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 planted local overflow or wrong-tree verdict refuses", async () => {
	const partial = await runPython("partial");
	expect(partial.doc, `PREFLIGHTREMOTE1_PARTIAL_JSON ${partial.out}\\n${partial.err}`).not.toBeNull();
	expect(partial.doc?.route?.route, "PREFLIGHTREMOTE1_OVERSIZED_NOT_ROUTED_REMOTE").toBe("remote");
	expect(partial.doc?.route?.within_budget, "PREFLIGHTREMOTE1_OVERSIZED_REMOTE_EXCEEDS_BUDGET").toBe(true);
	expect(partial.doc?.export_rc, "PREFLIGHTREMOTE1_PARTIAL_EVIDENCE_CREDITED").not.toBe(0);
	expect(partial.out + partial.err, "PREFLIGHTREMOTE1_PARTIAL_CODE_MISSING").toContain("EXPORT_REMOTE_EVIDENCE_INVALID");

	const wrong = await runPython("wrong-tree");
	expect(wrong.doc, `PREFLIGHTREMOTE1_WRONG_JSON ${wrong.out}\\n${wrong.err}`).not.toBeNull();
	expect(wrong.doc?.export_rc, "PREFLIGHTREMOTE1_WRONG_TREE_CREDITED").not.toBe(0);
	expect(wrong.out + wrong.err, "PREFLIGHTREMOTE1_WRONG_TREE_CODE_MISSING").toContain("EXPORT_REMOTE_EVIDENCE_INVALID");
}, fixtureDeadlineS(120) * 1000);
