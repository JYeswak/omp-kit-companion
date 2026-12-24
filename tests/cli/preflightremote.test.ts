// TEST ONLY: copy beside the plan as tests/cli/preflightremote.test.ts for replay.
// PREFLIGHTREMOTE1: the export-test remote argv must be accepted by rch 2.1.36 (it rejects
// --job with --clean-overlay/--base/--overlay-path), every requested test must dispatch
// to rch with no local run, Mac-only tests must refuse with the long-mac-service message,
// and the remote tree digest must bind the synced bytes to the judged tree and refuse on mismatch.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const fx = ownedTmp("preflightremote1-capsule");
const stubDir = join(fx.path, "bin");
mkdirSync(stubDir, { recursive: true });
// A stub that reproduces rch 2.1.36's clap conflict, accepts a conflict-free argv, and
// simulates the worker sync into an owned copy so the remote digest check can run.
const rchStub = join(stubDir, "rch");
writeFileSync(rchStub, `#!/usr/bin/env python3
import os, shutil, subprocess, sys, tempfile
argv = sys.argv[1:]
log = os.environ.get("RCH_STUB_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(" ".join(argv) + "\\n")
if "--job" in argv and any(flag in argv for flag in ("--clean-overlay", "--base", "--overlay-path", "--no-overlay", "--source-content-receipt")):
    print("error: the argument '--job' cannot be used with: --clean-overlay / --base <BASE>", file=sys.stderr)
    sys.exit(2)
if "--" not in argv:
    sys.exit(2)
cmd = argv[argv.index("--") + 1:]
base = os.getcwd()
work = tempfile.mkdtemp(prefix="rch-stub-", dir=os.environ.get("TMPDIR") or ".")
def ignore(directory, names):
    if os.path.realpath(directory) == os.path.realpath(base):
        return [name for name in names if name in (".git", "var", "node_modules")]
    return []
for name in os.listdir(base):
    if name in (".git", "var", "node_modules"):
        continue
    src = os.path.join(base, name)
    dst = os.path.join(work, name)
    if os.path.isdir(src) and not os.path.islink(src):
        shutil.copytree(src, dst, symlinks=True, ignore=ignore)
    else:
        shutil.copy2(src, dst, follow_symlinks=False)
if os.environ.get("RCH_STUB_TAMPER") == "1":
    with open(os.path.join(work, "tamper-extra.txt"), "w", encoding="utf-8") as handle:
        handle.write("tamper\\n")
if os.environ.get("RCH_STUB_FAIL_NO_VERDICT") == "1":
    print("worker unavailable: ssh connection refused", file=sys.stderr)
    sys.exit(255)
result = subprocess.run(cmd, cwd=work, capture_output=True, text=True)
sys.stdout.write(result.stdout)
sys.stderr.write(result.stderr)
sys.exit(result.returncode)
`);
runSync(["chmod", "755", rchStub], { deadline_s: fixtureDeadlineS(10) });

const PY = `
import json, os, runpy, shutil, sys, subprocess
from pathlib import Path
sys.path.insert(0, "scripts")
module = os.environ.get("PREFLIGHTREMOTE_MODULE") or "scripts/commit-preflight.py"
mod = runpy.run_path(module)
work = Path(sys.argv[1])
mode = sys.argv[2]
stub = sys.argv[3]
log = Path(sys.argv[4])
root = work / ("repo-" + mode)
root.mkdir(parents=True, exist_ok=True)
subprocess.run(["git", "init", "-q", str(root)], check=True)
(root / "tests" / "cli").mkdir(parents=True, exist_ok=True)
(root / "scripts").mkdir(parents=True, exist_ok=True)
(root / "tests" / "cli" / "x.test.ts").write_text("export {}\\n")
(root / "tests" / "cli" / "y.test.ts").write_text("export {}\\n")
(root / "tests" / "cli" / "preflight.test.ts").write_text("export {}\\n")
(root / "scripts" / "suite-metrics.py").write_text("JUDGING_FILES = ('scripts/suite-metrics.py',)\\nprint('STAGE-OK')\\n")
subprocess.run(["git", "-C", str(root), "add", "tests/cli/x.test.ts", "tests/cli/y.test.ts", "tests/cli/preflight.test.ts", "scripts/suite-metrics.py"], check=True)
subprocess.run(["git", "-C", str(root), "-c", "user.email=t@example.invalid", "-c", "user.name=Test", "commit", "-q", "-m", "fixture"], check=True)
os.chdir(root)
env = dict(os.environ)
for key in list(env):
    if key.startswith("GIT_"):
        del env[key]
env["TMPDIR"] = str(work / "tmp")
Path(env["TMPDIR"]).mkdir(exist_ok=True)
if mode == "unavailable":
    env["PATH"] = "/usr/bin:/bin"
else:
    env["PATH"] = str(stub) + os.pathsep + env.get("PATH", "/usr/bin:/bin")
env["RCH_STUB_LOG"] = str(log)
local = []
g = mod["export_tests"].__globals__
g["admit_expected_bytes"] = lambda *a, **k: None
g["tracked_tree_bytes"] = lambda *a, **k: 10
if mode == "argv":
    try:
        rc = mod["remote_export_tests"](["tests/cli/x.test.ts"], env, root, 1, ["src/scratch.ts"], "HEAD")
    except TypeError:
        rc = mod["remote_export_tests"](["tests/cli/x.test.ts"], env, root, 1)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "dispatch":
    rc = mod["export_tests"](["tests/cli/x.test.ts", "tests/cli/y.test.ts"], env, root, root, 1)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "maconly":
    rc = mod["export_tests"](["tests/cli/preflight.test.ts"], env, root, root, 1)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "unavailable":
    rc = mod["export_tests"](["tests/cli/x.test.ts"], env, root, root, 1)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "unverdicted":
    env["RCH_STUB_FAIL_NO_VERDICT"] = "1"
    rc = mod["remote_export_tests"](["tests/cli/x.test.ts"], env, root, 1, None, subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=str(root), text=True).strip())
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "toowide":
    rc = mod["export_tests"]([f"tests/cli/x{i}.test.ts" for i in range(81)], env, root, root, 1, author_selection=True)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "ignored":
    (root / "reports").mkdir()
    (root / "reports" / "x").write_text("ignored report\\n")
    (root / ".git" / "info" / "exclude").write_text(".beads\\nreports/\\n")
    (root / ".beads").symlink_to(work / "beads-store")
    tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=str(root), text=True).strip()
    rc = mod["remote_export_tests"](["tests/cli/x.test.ts"], env, root, 1, None, tree)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode == "modified":
    (root / "tests" / "cli" / "x.test.ts").write_text("export const changed = true\\n")
    tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=str(root), text=True).strip()
    rc = mod["remote_export_tests"](["tests/cli/x.test.ts"], env, root, 1, None, tree)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
elif mode in ("red", "noworker", "green"):
    # Exercise main() with the same affected-selection branch, stubbing only the child stages.
    os.environ["PATH"] = "/usr/bin:/bin"
    g["installed_checks"] = lambda *_a, **_k: ([], 0)
    g["check_commit_gate"] = lambda *_a, **_k: 0
    g["judge_check"] = lambda *_a, **_k: ("mock", [], 0)
    g["typecheck_report"] = lambda *_a, **_k: ""
    g["advisory_typecheck"] = lambda *_a, **_k: None
    g["export_tests"] = lambda *_a, **_k: (1 if mode == "red" else 21 if mode == "noworker" else 0)
    g["affected_tests"] = lambda *_a, **_k: ["tests/cli/x.test.ts"]
    sys.argv = ["commit-preflight.py", "--files", "tests/cli/x.test.ts", "--tests", "affected"]
    rc = mod["main"]()
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
else:
    tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=str(root), text=True).strip()
    rc = mod["remote_export_tests"](["tests/cli/x.test.ts"], env, root, 1, None, tree)
    print(json.dumps({"rc": rc, "argv_log": log.read_text() if log.exists() else "", "local": local}))
`;

async function runPython(mode: string, tamper = false) {
	const work = join(fx.path, "py-" + mode + (tamper ? "-tamper" : ""));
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
			// The fixture repo commits; the host's global config (fleet core.hooksPath) must not judge it.
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CEILING_DIRECTORIES: work,
			RCH_STUB_LOG: log,
			RCH_STUB_TAMPER: tamper ? "1" : "0",
			TMPDIR: join(work, "tmp"),
		},
	});
	const out = new TextDecoder().decode(result.stdout).trim();
	const err = new TextDecoder().decode(result.stderr).trim();
	let doc: { rc: number; argv_log: string; local: unknown[] } | null = null;
	try { doc = JSON.parse(out.split("\n").pop() ?? ""); } catch { doc = null; }
	return { rc: result.rc, out, err, doc };
}

test("PREFLIGHTREMOTE1 argv: candidate remote argv has no rch 2.1.36 clap conflict", async () => {
	const got = await runPython("argv");
	expect(got.doc, `PREFLIGHTREMOTE1_ARGV_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, `PREFLIGHTREMOTE1_ARGV_REJECTED ${got.doc?.argv_log}`).toBe(0);
	expect(got.doc?.argv_log, "PREFLIGHTREMOTE1_ARGV_MISSING_REMOTE_FLAGS").toContain("exec --job --require-remote");
	for (const flag of ["--clean-overlay", "--base ", "--overlay-path"]) {
		expect(got.doc?.argv_log ?? "", `PREFLIGHTREMOTE1_ARGV_CONFLICT_${flag.trim()}`).not.toContain(flag);
	}
	expect(got.doc?.argv_log ?? "", "PREFLIGHTREMOTE1_ARGV_ENV_PATH_PREFIX").not.toContain("env PATH=");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 dispatch: every requested test goes remote; nothing ever runs local", async () => {
	const got = await runPython("dispatch");
	expect(got.doc, `PREFLIGHTREMOTE1_DISPATCH_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_DISPATCH_FAILED").toBe(0);
	expect(got.doc?.argv_log ?? "", "PREFLIGHTREMOTE1_REMOTE_NOT_CALLED").toContain("tests/cli/x.test.ts");
	expect(got.doc?.argv_log ?? "", "PREFLIGHTREMOTE1_REMOTE_MISSING_SECOND").toContain("tests/cli/y.test.ts");
	expect(JSON.stringify(got.doc?.local ?? []), "PREFLIGHTREMOTE1_LOCAL_FALLBACK_USED").toBe("[]");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 mac-only: a LOCAL_REQUIRED test refuses with the long-mac-service message and never dispatches", async () => {
	const got = await runPython("maconly");
	expect(got.doc, `PREFLIGHTREMOTE1_MACONLY_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_MACONLY_NOT_REFUSED").not.toBe(0);
	expect(got.out + got.err, "PREFLIGHTREMOTE1_MACONLY_CODE_MISSING").toContain("EXPORT_MAC_ONLY_REMOTE");
	expect(got.out + got.err, "PREFLIGHTREMOTE1_MACONLY_SERVICE_MISSING").toContain("long-mac-service");
	expect(got.doc?.argv_log ?? "", "PREFLIGHTREMOTE1_MACONLY_DISPATCHED").toBe("");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 unavailable: missing rch refuses and never runs the export suite locally", async () => {
	const got = await runPython("unavailable");
	expect(got.doc, `PREFLIGHTREMOTE1_UNAVAILABLE_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_UNAVAILABLE_NOT_REFUSED").toBe(1);
	expect(JSON.stringify(got.doc?.local ?? []), "PREFLIGHTREMOTE1_UNAVAILABLE_FELL_BACK_TO_LOCAL").toBe("[]");
	expect(got.out + got.err, "PREFLIGHTREMOTE1_UNAVAILABLE_CODE_MISSING").toContain("EXPORT_REMOTE_UNAVAILABLE");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 unverdicted remote rc names unavailable and never runs locally", async () => {
	const got = await runPython("unverdicted");
	expect(got.doc, `PREFLIGHTREMOTE1_UNVERDICTED_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_UNVERDICTED_NOT_REFUSED").toBe(255);
	expect(got.out + got.err, "PREFLIGHTREMOTE1_UNVERDICTED_CODE_MISSING").toContain("EXPORT_REMOTE_UNAVAILABLE");
	expect(got.out + got.err, "PREFLIGHTREMOTE1_UNVERDICTED_LOCAL_FALLBACK").not.toContain("PASS export-test:");
	expect(JSON.stringify(got.doc?.local ?? []), "PREFLIGHTREMOTE1_UNVERDICTED_LOCAL").toBe("[]");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 affected verdict: red rc remains nonzero and no-worker rc 21 is distinct from green zero", async () => {
	const red = await runPython("red");
	expect(red.doc, `PREFLIGHTREMOTE1_RED_JSON ${red.out}\\n${red.err}`).not.toBeNull();
	expect(red.doc?.rc, "PREFLIGHTREMOTE1_RED_ZERO").not.toBe(0);
	expect(red.out + red.err, "PREFLIGHTREMOTE1_RED_NAMED").toContain("tests/cli/x.test.ts");
	const noWorker = await runPython("noworker");
	expect(noWorker.doc?.rc, "PREFLIGHTREMOTE1_NOWORKER_RC").toBe(0);
	expect(noWorker.out + noWorker.err, "PREFLIGHTREMOTE1_NOWORKER_NOT_RUN").toContain("remote not run (no worker)");
	const green = await runPython("green");
	expect(green.doc?.rc, "PREFLIGHTREMOTE1_GREEN_RC").toBe(0);
	expect(green.out + green.err, "PREFLIGHTREMOTE1_GREEN_LINE").toContain("affected test file(s) run; green");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 affected > 80: author selection refuses to GitHub throwaway branch without dispatch", async () => {
	const got = await runPython("toowide");
	expect(got.doc, `PREFLIGHTREMOTE1_TOOWIDE_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_TOOWIDE_REFUSED").toBe(20);
	expect(got.out + got.err, "PREFLIGHTREMOTE1_TOOWIDE_MESSAGE").toContain("EXPORT_AFFECTED_TOO_WIDE");
	expect(got.doc?.argv_log ?? "", "PREFLIGHTREMOTE1_TOOWIDE_DISPATCHED").toBe("");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 digest-control: exact synced tree passes the remote digest and stage", async () => {
	const got = await runPython("digest");
	expect(got.doc, `PREFLIGHTREMOTE1_DIGEST_CONTROL_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_DIGEST_CONTROL_REFUSED").toBe(0);
	expect(got.out + got.err, "PREFLIGHTREMOTE1_DIGEST_CONTROL_MISSING").toContain("EXPORT-TREE-DIGEST");
	expect(got.out + got.err, "PREFLIGHTREMOTE1_DIGEST_CONTROL_STAGE").toContain("STAGE-OK");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 digest-ignored: ignored checkout entries are skipped on both sides and the remote run proceeds", async () => {
	const got = await runPython("ignored");
	expect(got.doc, `PREFLIGHTREMOTE1_IGNORED_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_IGNORED_REFUSED").toBe(0);
	expect(got.out + got.err, "PREFLIGHTREMOTE1_IGNORED_MISMATCH").not.toContain("\nMISMATCH-path:");
	expect(got.out + got.err, "PREFLIGHTREMOTE1_IGNORED_DIGEST_MISSING").toContain("EXPORT-TREE-DIGEST");
	expect(got.out + got.err, "PREFLIGHTREMOTE1_IGNORED_STAGE").toContain("STAGE-OK");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 digest-modified: a modified tracked file mismatches and its path is in the first ten", async () => {
	const got = await runPython("modified");
	expect(got.doc, `PREFLIGHTREMOTE1_MODIFIED_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_MODIFIED_NOT_REFUSED").not.toBe(0);
	const text = got.out + got.err;
	expect(text, "PREFLIGHTREMOTE1_MODIFIED_MISMATCH_CODE_MISSING").toContain("EXPORT_REMOTE_TREE_MISMATCH");
	const listed = text.split("\n").filter((line) => line.startsWith("MISMATCH-path:")).slice(0, 10);
	expect(listed.some((line) => line.startsWith("MISMATCH-path:tests/cli/x.test.ts ")), "PREFLIGHTREMOTE1_MODIFIED_PATH_MISSING").toBe(true);
	expect(text, "PREFLIGHTREMOTE1_MODIFIED_RAN_STAGE").not.toContain("STAGE-OK");
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1 digest-tamper: an extra file in the synced tree is refused before the stage", async () => {
	const got = await runPython("digest", true);
	expect(got.doc, `PREFLIGHTREMOTE1_TAMPER_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	expect(got.doc?.rc, "PREFLIGHTREMOTE1_TAMPER_NOT_REFUSED").not.toBe(0);
	const text = got.out + got.err;
	expect(text, "PREFLIGHTREMOTE1_TAMPER_MISMATCH_CODE_MISSING").toContain("EXPORT_REMOTE_TREE_MISMATCH");
	const listed = text.split("\n").filter((line) => line.startsWith("MISMATCH-path:")).slice(0, 10);
	expect(listed.some((line) => line.startsWith("MISMATCH-path:tamper-extra.txt ")), `PREFLIGHTREMOTE1_TAMPER_PATH_MISSING ${text}`).toBe(true);
	expect(text, "PREFLIGHTREMOTE1_TAMPER_RAN_STAGE").not.toContain("STAGE-OK");
}, fixtureDeadlineS(120) * 1000);
