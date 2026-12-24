#!/usr/bin/env python3
"""PREFLIGHTDEADLINE1 (ompkit-rhy9.39): commit-preflight honors the member deadline override.

Defaults stay 30 s (small staged diff) and 60 s (large staged removal). A valid
OMP_KIT_GATE_MEMBER_DEADLINE_S becomes the stale-worktree member budget: a
slow-but-green member passes inside it, while a member that runs past the limit
still ends UNJUDGED. Invalid values fall back to the defaults.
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
TARGET = os.environ.get("PREFLIGHT_DEADLINE_MODULE") or str(SCRIPTS / "commit-preflight.py")
DEADLINE_ENV = "OMP_KIT_GATE_MEMBER_DEADLINE_S"

passed = 0


def check(name, actual, want):
    global passed
    if actual != want:
        print("FAIL " + name + ": got " + repr(actual) + " want " + repr(want))
        sys.exit(1)
    passed += 1


spec = importlib.util.spec_from_file_location("commit_preflight_deadline_under_test", TARGET)
assert spec is not None and spec.loader is not None, "cannot load " + TARGET
module = importlib.util.module_from_spec(spec)
sys.path.insert(0, str(SCRIPTS))
try:
    from gate_event_replay import preflight_stale_worktree_deadline
    from kitlib_run import RunResult, run
    from kitlib_tmp import owned_tmp

    spec.loader.exec_module(module)
finally:
    sys.path.remove(str(SCRIPTS))


def staged_replay(override, *, large: bool = False, sleep_s=None):
    tmp_root = Path(os.environ.get("TMPDIR") or ROOT / "var" / "agent-tmp")
    tmp_root.mkdir(parents=True, exist_ok=True)
    with owned_tmp("preflight-deadline", root=str(tmp_root), auto_cleanup=False) as scratch:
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
        source.write_text("keep\n" if large else "keep\n" + "".join(lines[:-1]))
        git("add", "--", "source.txt", index=alternate)
        expected = "0\t227\tsource.txt" if large else "0\t1\tsource.txt"
        check("alternate index holds the staged change", git("diff", "--cached", "--numstat", index=alternate), expected)
        message = root / "message"
        message.write_text("fixture commit\n")
        deadlines = {}

        def judge(argv, **kwargs) -> RunResult:
            # Git reads and the isolated classifier execute normally. The stale-worktree
            # member is replaced by a short sleep so green and hanging bounds are real.
            if argv[0] == "git" or (argv[0] == sys.executable and "-c" in argv):
                return run(argv, **kwargs)
            if len(argv) > 2 and argv[1] == "-B":
                name = Path(argv[2]).name
            elif len(argv) > 1:
                name = Path(argv[1]).name
            else:
                name = Path(argv[0]).name
            if name == "check-stale-worktree.sh":
                deadline = kwargs["deadline_s"]
                deadlines[name] = deadline
                if sleep_s is None:
                    return RunResult(0, False, False, b"", b"", False, 0)
                child = [sys.executable, "-c", "import time; time.sleep(" + repr(sleep_s) + ")"]
                return run(child, deadline_s=deadline, grace_s=0.2,
                           env=kwargs.get("env"), cwd=kwargs.get("cwd"))
            return RunResult(0, False, False, b"", b"", False, 0)

        run_env = dict(env, GIT_INDEX_FILE=str(alternate))
        if override is not None:
            run_env[DEADLINE_ENV] = override
        cwd = Path.cwd()
        capture = io.StringIO()
        try:
            os.chdir(repo)
            with (
                patch.dict(os.environ, run_env, clear=True),
                patch.object(sys, "argv", [TARGET, "--message", str(message)]),
                patch.object(module, "run", judge),
                patch.object(module, "scaled_deadline", lambda seconds: seconds),
                redirect_stdout(capture),
            ):
                rc = module.main()
        finally:
            os.chdir(cwd)
        check("alternate index change is intact", git("diff", "--cached", "--numstat", index=alternate), expected)
        return rc, capture.getvalue(), deadlines


def check_defaults_without_env():
    with patch.dict(os.environ, {}, clear=False):
        os.environ.pop(DEADLINE_ENV, None)
        check("default small deadline", preflight_stale_worktree_deadline(False), 30)
        check("default large-removal deadline", preflight_stale_worktree_deadline(True), 60)


def check_override_values():
    for raw, small, large in (("45", 45, 45), ("120", 120, 120), ("30", 30, 60)):
        with patch.dict(os.environ, {DEADLINE_ENV: raw}, clear=False):
            check("override " + raw + " small", preflight_stale_worktree_deadline(False), small)
            check("override " + raw + " large", preflight_stale_worktree_deadline(True), large)


def check_invalid_falls_back():
    bad_values = ("", "0", "-3", "abc", "1.5", " 45", "45 ", "9" * 5000)
    for raw in bad_values:
        with patch.dict(os.environ, {DEADLINE_ENV: raw}, clear=False):
            check("invalid fallback small " + repr(raw[:12]), preflight_stale_worktree_deadline(False), 30)
            check("invalid fallback large " + repr(raw[:12]), preflight_stale_worktree_deadline(True), 60)


check_defaults_without_env()
check_override_values()
check_invalid_falls_back()

rc, output, deadlines = staged_replay(None, large=False)
check("harness default small deadline", deadlines.get("check-stale-worktree.sh"), 30)
check("harness default small verdict", (rc, "UNJUDGED" in output), (0, False))

rc, output, deadlines = staged_replay(None, large=True)
check("harness default large deadline", deadlines.get("check-stale-worktree.sh"), 60)
check("harness default large verdict", (rc, "UNJUDGED" in output), (0, False))

rc, output, deadlines = staged_replay("2", large=False, sleep_s=0.8)
check("override deadline reaches member", deadlines.get("check-stale-worktree.sh"), 2)
check("slow-but-green overridden member passes", (rc, "UNJUDGED stale-worktree" in output), (0, False))

rc, output, deadlines = staged_replay("1", large=False, sleep_s=3.0)
check("hanging member deadline", deadlines.get("check-stale-worktree.sh"), 1)
check("hanging member is UNJUDGED at the limit", (rc, "UNJUDGED stale-worktree" in output), (1, True))

rc, output, deadlines = staged_replay("not-a-number", large=False)
check("invalid env keeps default small deadline", deadlines.get("check-stale-worktree.sh"), 30)
check("invalid env fallback verdict", (rc, "UNJUDGED" in output), (0, False))

print("commit-preflight-deadline: %d pass 0 fail" % passed)
