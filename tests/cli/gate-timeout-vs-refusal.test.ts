// GATETIMEOUT1 (ompkit-lxbzf): a member deadline is not a member refusal.
// Affected-test source dependencies: scripts/gate_event_replay.py extensions/gate-events.ts src/explain.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));
const repoRoot = resolve(import.meta.dir, "../..");
const root = realpathSync(ownedTmp("gate-timeout-vs-refusal").path);
const repo = join(root, "repo");
const home = join(root, "home");
const tmp = join(root, "tmp");
mkdirSync(repo);
mkdirSync(home);
mkdirSync(tmp);

const baseEnv: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
  HOME: home,
  TMPDIR: tmp,
  XDG_STATE_HOME: join(root, "state"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CEILING_DIRECTORIES: root,
  GATE_EVENT_REPLAY_SCRIPT: process.env.GATE_EVENT_REPLAY_SCRIPT ?? join(repoRoot, "scripts", "gate_event_replay.py"),
  LANG: process.env.LANG ?? "C.UTF-8",
};
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const initialized = runFixture(["git", "init", "-q", "--template="], { cwd: repo, env: baseEnv });
if (initialized.rc !== 0) throw new Error(`git init failed: ${decode(initialized.stderr)}`);

function caseBase(label: string): string {
  const base = join(root, label);
  mkdirSync(base, { recursive: true });
  return base;
}

function pythonEnv(label: string, extra: Record<string, string> = {}): Record<string, string> {
  return { ...baseEnv, XDG_STATE_HOME: join(root, label, "state"), ...extra };
}

const PRELUDE = String.raw`
import io, json, os, pathlib, runpy, sys
from unittest.mock import patch
repo, base = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
sys.path.insert(0, str(repo / "scripts"))
from kitlib_run import RunResult
module = runpy.run_path(os.environ.get("GATE_EVENT_REPLAY_SCRIPT") or str(repo / "scripts" / "gate_event_replay.py"))
chain = module["run_chain"]
real_run = module["run"]
calls = []
state = {"mode": "timeout"}
def boundary(argv, **kwargs):
    if argv[0] == "git":
        return real_run(argv, **kwargs)
    name = pathlib.Path(argv[0]).name
    calls.append(name)
    if state["mode"] == "timeout" and name.startswith("00-"):
        return RunResult(None, True, True, b"", b"", False, 0.01)
    if state["mode"] == "refuse" and name.startswith("00-"):
        return RunResult(7, False, False, b"", b"policy says no\n", False, 0.01)
    return RunResult(0, False, False, b"", b"", False, 0.01)
class Capture:
    def __init__(self):
        self.buffer = io.BytesIO()
    def write(self, text):
        return self.buffer.write(text.encode("utf-8"))
    def flush(self):
        pass
    def text(self):
        return self.buffer.getvalue().decode("utf-8", "replace")
`;

test("GATETIMEOUT1 timeout: a member deadline is reported and recorded as timeout, not refuse, and still blocks", () => {
  const base = caseBase("timeout");
  const script = PRELUDE + String.raw`
fixture = base / "chains"
directory = fixture / "hooks.d" / "commit-msg"
directory.mkdir(parents=True)
for name in ("00-hung-fixture", "01-after-timeout"):
    member = directory / name
    member.write_text("#!/bin/sh\nexit 0\n")
    member.chmod(0o700)
message = base / "message"
message.write_text("fixture\n")
state["mode"] = "timeout"
out, err = Capture(), Capture()
with patch.dict(chain.__globals__, run=boundary), patch.object(sys, "stdout", out), patch.object(sys, "stderr", err):
    rc = chain(str(fixture), "commit-msg", [str(message)])
ledger = base / "state" / "omp-kit" / "gate-events.jsonl"
rows = [[row["member"], row["kind"], row["rc"], row.get("detail", "")]
        for row in map(json.loads, ledger.read_text().splitlines())] if ledger.is_file() else []
sys.stdout.write(json.dumps({"rc": rc, "stderr": err.text(), "calls": calls, "rows": rows}))
`;
  const result = runFixture(["python3", "-B", "-c", script, repoRoot, base], { cwd: repo, env: pythonEnv("timeout") });
  expect(result.rc, decode(result.stderr)).toBe(0);
  const report = JSON.parse(decode(result.stdout));
  expect(report.rc).toBe(124);
  expect(report.calls).toEqual(["00-hung-fixture", "01-after-timeout"]);
  expect(report.stderr).toContain("commit TIMED OUT: 1 finding(s)");
  expect(report.stderr).toContain("MEMBER_TIMEOUT");
  expect(report.stderr).toContain("raise OMP_KIT_GATE_MEMBER_DEADLINE_S (30..1800)");
  expect(report.stderr).not.toContain("commit REFUSED");
  expect(report.rows.map((row: string[]) => row.slice(0, 3))).toEqual([
    ["00-hung-fixture", "timeout", 124],
    ["01-after-timeout", "pass", 0],
  ]);
  expect(report.rows[0][3]).toContain("MEMBER_TIMEOUT");
});

test("GATETIMEOUT1 refusal: a genuine member refusal keeps MEMBER_REFUSED and still blocks", () => {
  const base = caseBase("refusal");
  const script = PRELUDE + String.raw`
fixture = base / "chains"
directory = fixture / "hooks.d" / "commit-msg"
directory.mkdir(parents=True)
for name in ("00-refusing-fixture", "01-after-refusal"):
    member = directory / name
    member.write_text("#!/bin/sh\nexit 0\n")
    member.chmod(0o700)
message = base / "message"
message.write_text("fixture\n")
state["mode"] = "refuse"
out, err = Capture(), Capture()
with patch.dict(chain.__globals__, run=boundary), patch.object(sys, "stdout", out), patch.object(sys, "stderr", err):
    rc = chain(str(fixture), "commit-msg", [str(message)])
ledger = base / "state" / "omp-kit" / "gate-events.jsonl"
rows = [[row["member"], row["kind"], row["rc"], row.get("detail", "")]
        for row in map(json.loads, ledger.read_text().splitlines())] if ledger.is_file() else []
sys.stdout.write(json.dumps({"rc": rc, "stderr": err.text(), "calls": calls, "rows": rows}))
`;
  const result = runFixture(["python3", "-B", "-c", script, repoRoot, base], { cwd: repo, env: pythonEnv("refusal") });
  expect(result.rc, decode(result.stderr)).toBe(0);
  const report = JSON.parse(decode(result.stdout));
  expect(report.rc).toBe(7);
  expect(report.calls).toEqual(["00-refusing-fixture", "01-after-refusal"]);
  expect(report.stderr).toContain("commit REFUSED: 1 finding(s); fix every one, then retry once:");
  expect(report.stderr).toContain("MEMBER_REFUSED");
  expect(report.stderr).not.toContain("TIMED OUT");
  expect(report.rows.map((row: string[]) => row.slice(0, 3))).toEqual([
    ["00-refusing-fixture", "refuse", 7],
    ["01-after-refusal", "pass", 0],
  ]);
});

test("GATETIMEOUT1 override: OMP_KIT_GATE_MEMBER_DEADLINE_S raises deadlines and kitlib budgets; invalid values fail closed", () => {
  const base = caseBase("override");
  const script = PRELUDE + String.raw`
message = base / "message"
message.write_text("fixture\n")
def fixture(name, members):
    here = base / name
    directory = here / "hooks.d" / "commit-msg"
    directory.mkdir(parents=True)
    for name in members:
        member = directory / name
        member.write_text("#!/bin/sh\nexit 0\n")
        member.chmod(0o700)
    return here
recorded = []
def scenario(here, *, large=False, overrides=None):
    calls.clear()
    saved = {key: os.environ.get(key) for key in ("OMP_KIT_GATE_MEMBER_DEADLINE_S", "KITLIB_GATE_TIMEOUT")}
    for key in saved:
        os.environ.pop(key, None)
    for key, value in (overrides or {}).items():
        os.environ[key] = value
    out, err = Capture(), Capture()
    def call(argv, **kwargs):
        if argv[0] == "git":
            return real_run(argv, **kwargs)
        calls.append({"member": pathlib.Path(argv[0]).name, "deadline": kwargs.get("deadline_s"),
                      "kitlib": kwargs.get("env", {}).get("KITLIB_GATE_TIMEOUT")})
        return RunResult(0, False, False, b"", b"", False, 0.01)
    try:
        with patch.dict(chain.__globals__, run=call, large_staged_removal=lambda: large), \
                patch.object(sys, "stdout", out), patch.object(sys, "stderr", err):
            rc = chain(str(here), "commit-msg", [str(message)])
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
    return {"rc": rc, "stderr": err.text(), "calls": list(calls)}
probe = fixture("probe-chain", ("10-probe",))
stale = fixture("stale-chain", ("49-omp-kit-stale-worktree", "50-omp-kit-staged-kitlib-reversal"))
results = {
    "default": scenario(probe),
    "raised": scenario(probe, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": "150"}),
    "caller": scenario(probe, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": "150", "KITLIB_GATE_TIMEOUT": "90"}),
    "low": scenario(probe, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": "45"}),
    "empty": scenario(probe, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": ""}),
    "bounds": [scenario(probe, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": value}) for value in ("30", "1800")],
    "stale_default": scenario(stale, large=True),
    "stale_low": scenario(stale, large=True, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": "45"}),
    "stale_high": scenario(stale, large=True, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": "120"}),
    "invalid": {value: scenario(probe, overrides={"OMP_KIT_GATE_MEMBER_DEADLINE_S": value})
                for value in ("29", "1801", "abc", "30.5", " 30", "+30", "1e2")},
}
sys.stdout.write(json.dumps(results))
`;
  const result = runFixture(["python3", "-B", "-c", script, repoRoot, base], {
    cwd: repo,
    env: pythonEnv("override", { OMP_KIT_GATE_EVENTS_SKIP: "1" }),
  });
  expect(result.rc, decode(result.stderr)).toBe(0);
  const report = JSON.parse(decode(result.stdout));
  expect(report.default.calls).toEqual([{ member: "10-probe", deadline: 30, kitlib: null }]);
  expect(report.raised.calls).toEqual([{ member: "10-probe", deadline: 150, kitlib: "150" }]);
  expect(report.caller.calls).toEqual([{ member: "10-probe", deadline: 150, kitlib: "90" }]);
  expect(report.low.calls).toEqual([{ member: "10-probe", deadline: 45, kitlib: "60" }]);
  expect(report.empty.calls).toEqual([{ member: "10-probe", deadline: 30, kitlib: null }]);
  expect(report.bounds.map((bound: { calls: unknown[] }) => bound.calls)).toEqual([
    [{ member: "10-probe", deadline: 30, kitlib: "60" }],
    [{ member: "10-probe", deadline: 1800, kitlib: "1800" }],
  ]);
  expect(report.stale_default.calls).toEqual([
    { member: "49-omp-kit-stale-worktree", deadline: 60, kitlib: null },
    { member: "50-omp-kit-staged-kitlib-reversal", deadline: 30, kitlib: null },
  ]);
  expect(report.stale_low.calls).toEqual([
    { member: "49-omp-kit-stale-worktree", deadline: 60, kitlib: "60" },
    { member: "50-omp-kit-staged-kitlib-reversal", deadline: 45, kitlib: "60" },
  ]);
  expect(report.stale_high.calls).toEqual([
    { member: "49-omp-kit-stale-worktree", deadline: 120, kitlib: "120" },
    { member: "50-omp-kit-staged-kitlib-reversal", deadline: 120, kitlib: "120" },
  ]);
  for (const [value, invalid] of Object.entries(report.invalid) as Array<[string, { rc: number; stderr: string; calls: unknown[] }]>) {
    expect(invalid.rc, value).toBe(1);
    expect(invalid.calls, value).toEqual([]);
    expect(invalid.stderr, value).toContain("OMP_KIT_GATE_MEMBER_DEADLINE_S");
    expect(invalid.stderr, value).toContain("30..1800");
  }
});
