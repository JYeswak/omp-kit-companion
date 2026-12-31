#!/usr/bin/env python3
"""LOADSCALED1 (ompkit-13jw7): commit-preflight scales its fixed bound by host load.

The per-command bound grows with the same clamped host-load factor the
fixture lane uses (load1 / ncpu * 4 in [1, 4]): idle hosts keep the exact
old bound, loaded hosts grant headroom instead of flaking, and a wedged
daemon still fails in seconds. Also exercises the stale-worktree member's
separate launcher deadline against a real alternate Git index.
"""
from __future__ import annotations

from contextlib import redirect_stdout
import importlib.util
import io
import os
from pathlib import Path
import sys
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
TARGET = (os.environ.get("COMMIT_PREFLIGHT_MODULE")
          or os.environ.get("PREFLIGHT_STALE_MODULE")
          or str(SCRIPTS / "commit-preflight.py"))

passed = 0


def check(name, actual, want):
    global passed
    if actual != want:
        print("FAIL " + name + ": got " + repr(actual) + " want " + repr(want))
        sys.exit(1)
    passed += 1


def check_close(name, actual, low, high):
    global passed
    if not (low <= actual <= high):
        print("FAIL " + name + ": got " + repr(actual) + " want in [" + repr(low) + ", " + repr(high) + "]")
        sys.exit(1)
    passed += 1


spec = importlib.util.spec_from_file_location("commit_preflight_under_test", TARGET)
assert spec is not None and spec.loader is not None, "cannot load " + TARGET
module = importlib.util.module_from_spec(spec)
sys.path.insert(0, str(SCRIPTS))
try:
    from kitlib_run import RunResult, run
    from kitlib_tmp import owned_tmp

    spec.loader.exec_module(module)
finally:
    sys.path.remove(str(SCRIPTS))


def staged_replay(case: str, *, elapsed: int, member_rc: int = 0) -> tuple[int, str, dict[str, float]]:
    tmp_root = Path(os.environ.get("TMPDIR") or ROOT / "var" / "agent-tmp")
    tmp_root.mkdir(parents=True, exist_ok=True)
    # main() sweeps its process-wide registry; the enclosing context owns this fixture.
    with owned_tmp("preflight-stalewt-deadline", root=str(tmp_root), auto_cleanup=False) as scratch:
        root = Path(scratch)
        repo = root / "repo"
        repo.mkdir()
        env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        env.update(GIT_CEILING_DIRECTORIES=str(root), GIT_CONFIG_NOSYSTEM="1",
                   GIT_CONFIG_GLOBAL=os.devnull, TMPDIR=str(root))

        def git(*args: str, index: Path | None = None) -> str:
            git_env = dict(env, GIT_INDEX_FILE=str(index)) if index is not None else env
            result = run(["git", *args], env=git_env, cwd=repo, deadline_s=module.scaled_deadline(15))
            assert result.rc == 0 and not result.timed_out and not result.truncated, result
            return result.stdout.decode().strip()

        git("init", "-q", "--template=")
        source = repo / "source.txt"
        lines = [f"line-{i}\n" for i in range(227)]
        source.write_text("keep\n" + "".join(lines))
        git("add", "--", "source.txt")
        git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", "commit", "-qm", "seed")

        alternate = root / "commit-only.index"
        git("read-tree", "HEAD", index=alternate)
        source.write_text("keep\n" if case == "large" else "keep\n" + "".join(lines[:-1]))
        git("add", "--", "source.txt", index=alternate)
        expected = "0\t227\tsource.txt" if case == "large" else "0\t1\tsource.txt"
        check("default index is clean", git("diff", "--cached", "--numstat"), "")
        check("alternate index holds the removal", git("diff", "--cached", "--numstat", index=alternate), expected)
        message = root / "message"
        message.write_text("fixture commit\n")
        deadlines = {}

        def judge(argv, **kwargs) -> RunResult:
            # Git reads and the isolated classifier execute normally. Simulate
            # elapsed work only at the member process boundary, without sleeping.
            if argv[0] == "git" or (argv[0] == sys.executable and "-c" in argv):
                return run(argv, **kwargs)
            name = Path(argv[2] if argv[1] == "-B" else argv[1]).name
            deadline = kwargs["deadline_s"]
            deadlines[name] = deadline
            if name == "check-stale-worktree.sh":
                assert kwargs["env"]["GIT_INDEX_FILE"] != str(alternate)
                if deadline < elapsed:
                    return RunResult(-15, True, True, b"", b"", False, deadline)
                return RunResult(member_rc, False, False, b"", b"", False, elapsed)
            return RunResult(0, False, False, b"", b"", False, 0)

        cwd = Path.cwd()
        capture = io.StringIO()
        try:
            os.chdir(repo)
            with (
                patch.dict(os.environ, dict(env, GIT_INDEX_FILE=str(alternate)), clear=True),
                patch.object(sys, "argv", [TARGET, "--message", str(message)]),
                patch.object(module, "run", judge),
                patch.object(module, "scaled_deadline", lambda seconds: seconds),
                redirect_stdout(capture),
            ):
                rc = module.main()
        finally:
            os.chdir(cwd)
        check("alternate index still holds the removal", git("diff", "--cached", "--numstat", index=alternate), expected)
        return rc, capture.getvalue(), deadlines


def test_stale_deadline(case: str) -> None:
    rc, output, deadlines = staged_replay(case, elapsed=45 if case == "large" else 1)
    bound = deadlines.get("check-stale-worktree.sh")
    if case == "large":
        assert rc == 0 and "UNJUDGED stale-worktree" not in output and bound == 60, (
            f"PREFLIGHTSTALEWT_LARGE: preflight rc {rc}, stale-worktree deadline {bound}\n{output}")
    else:
        assert rc == 0 and "UNJUDGED" not in output and bound in (15, 30), output
    check("sibling message deadline unchanged", deadlines["check-commit-notes.sh"], 15)
    print(f"preflight stale-worktree fixture judged: {case} (deadline {bound}s)")


if sys.argv[1:2] == ["--stale-worktree-deadline"]:
    assert len(sys.argv) == 3 and sys.argv[2] in ("large", "small")
    test_stale_deadline(sys.argv[2])
    sys.exit(0)

check("load_factor idle stays 1", module.load_factor(0.0, 4), 1.0)
check("load_factor one slot stays 1", module.load_factor(1.0, 4), 1.0)
check("load_factor half load doubles", module.load_factor(2.0, 4), 2.0)
check("load_factor full load quadruples", module.load_factor(8.0, 4), 4.0)
check("load_factor clamps extremes", module.load_factor(40.0, 4), 4.0)
check("load_factor clamps tiny core count", module.load_factor(8.0, 1), 4.0)
check("scaled bound idle keeps base", module.scaled_deadline(15, 0.0, 4), 15.0)
check("scaled bound half load doubles", module.scaled_deadline(15, 2.0, 4), 30.0)
check("scaled bound full load quadruples", module.scaled_deadline(15, 8.0, 4), 60.0)
check_close("live factor in range", module.load_factor(), 1.0, 4.0)
check_close("live bound never below base", module.scaled_deadline(15), 15.0, 60.0)

result = module.command(["true"])
check("command judges true", result.rc, 0)

test_stale_deadline("small")
test_stale_deadline("large")
rc, output, deadlines = staged_replay("small", elapsed=31)
check("small deadline uses launcher bound", deadlines["check-stale-worktree.sh"], 30)
check("timeout remains unjudged", (rc, "UNJUDGED stale-worktree" in output), (1, True))
rc, output, _ = staged_replay("large", elapsed=45, member_rc=1)
check("checker refusal remains a refusal", (rc, "REFUSED stale-worktree (exit 1)" in output), (1, True))

without_override = {key: value for key, value in os.environ.items() if key != "OMP_KIT_LOAD_OVERRIDE"}
with patch.dict(os.environ, {"OMP_KIT_LOAD_OVERRIDE": "4/1"}):
    check("override 4/1 gives factor 4", module.load_factor(), 4.0)
    check("override 4/1 default deadline is 60s", module.scaled_deadline(15), 60.0)
    result = module.command([sys.executable, "-c", "import time; time.sleep(16)"])
    check("16s member completes under 4/1 override", result.rc, 0)

with patch.dict(os.environ, {"OMP_KIT_LOAD_OVERRIDE": "1/32"}):
    check("override 1/32 gives factor 1", module.load_factor(), 1.0)
    failed = None
    try:
        module.command([sys.executable, "-c", "import time; time.sleep(30)"])
    except RuntimeError as error:
        failed = str(error)
    check("override 1/32 times out at 15s", failed is not None, True)
    check("timeout text names 15s deadline", "deadline 15s" in (failed or ""), True)
    check("timeout text names load reading",
          "load1 1" in (failed or "") and "ncpu 32" in (failed or "") and "factor 1" in (failed or ""), True)

with patch.dict(os.environ, {"OMP_KIT_LOAD_OVERRIDE": "bad/values"}):
    check("unreadable override gives factor 4", module.load_factor(), 4.0)
with patch.dict(os.environ, {"OMP_KIT_LOAD_OVERRIDE": "4"}):
    check("missing ncpu override gives factor 4", module.load_factor(), 4.0)
with patch.dict(os.environ, without_override, clear=True), patch.object(module.os, "cpu_count", return_value=None):
    check("None cpu_count gives factor 4", module.load_factor(), 4.0)
with patch.dict(os.environ, without_override, clear=True), patch.object(module.os, "getloadavg", side_effect=OSError("no loadavg")):
    check("unreadable loadavg gives factor 4", module.load_factor(), 4.0)

print("commit-preflight-load: %d pass 0 fail" % passed)
