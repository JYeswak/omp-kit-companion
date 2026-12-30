#!/usr/bin/env python3
"""Contract tests for scripts/pysafe.py (ompkit-xa5s.34): every bound is observed on real processes, pipes and sockets."""
from __future__ import annotations

import importlib.util
import io
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from typing import Tuple

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / "scripts" / "pysafe.py"
sys.path.insert(0, str(ROOT / "scripts"))
from kitlib_tmp import owned_tmp  # noqa: E402  (kitlib owned temp dirs: removed on exit and on HUP/INT/TERM)
import kitlib_proc  # noqa: E402  (safe_pid: the PIDGUARD1 signal-target check)
_spec = importlib.util.spec_from_file_location("pysafe", HELPER)
if _spec is None or _spec.loader is None:
    raise ImportError("cannot load scripts/pysafe.py")
pysafe = importlib.util.module_from_spec(_spec)
sys.modules["pysafe"] = pysafe
_spec.loader.exec_module(pysafe)
_store_spec = importlib.util.spec_from_file_location("full_suite_verdict_store", ROOT / "scripts" / "full-suite-verdict-store.py")
if _store_spec is None or _store_spec.loader is None:
    raise ImportError("cannot load scripts/full-suite-verdict-store.py")
_store = importlib.util.module_from_spec(_store_spec)
_store_spec.loader.exec_module(_store)


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def wait_dead(pid: int, budget: float = 3.0) -> bool:
    # PYSAFEFLAKE1: the reap is a watchdog the scheduler runs, so its quiet-machine budget scales with host load
    # by the one fixture formula (factor 1..4, full-suite-verdict-store.load_factor). The 0.2.106 candidate's
    # full suite saw the ParentDeath child outlive a fixed 3.0 s at load ~38; three runs alone at load ~13 passed.
    # A reaper that never reaps still fails: its child sleeps 300 s, past the 12 s ceiling.
    deadline = time.monotonic() + budget * _store.load_factor()[1]
    while time.monotonic() < deadline:
        if not alive(pid):
            return True
        time.sleep(0.05)
    return not alive(pid)


def read_pid(path: Path, budget: float = 3.0) -> int:
    deadline = time.monotonic() + budget
    while time.monotonic() < deadline:
        text = path.read_text() if path.exists() else ""
        if text.strip():
            return int(text.split()[0])
        time.sleep(0.02)
    raise AssertionError(f"no pid written to {path}")


class Scratch(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = owned_tmp("pysafe-test")
        self.tmp = Path(self._dir.path)
        self.pids: list = []

    def tearDown(self) -> None:
        for pid in self.pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        self._dir.cleanup()


class GrandchildHoldsPipe(Scratch):
    """The planted case: a grandchild inherits stdout and outlives the timeout.

    The two plain-stdlib controls fail the contract run_bounded keeps: the
    documented communicate/kill/communicate pattern stays blocked past its
    timeout, and subprocess.run(timeout=) returns but leaves the grandchild
    running. Reverting run_bounded's process-group kill fails the run_bounded
    tests below the same way."""

    def script(self, pidfile: Path) -> list:
        return ["sh", "-c", f'sleep 30 & echo $! > "{pidfile}"; echo started; exec sleep 30']

    def test_plain_communicate_kill_communicate_hangs_past_its_timeout(self) -> None:
        pidfile = self.tmp / "plain.pid"
        done = threading.Event()

        def plain() -> None:
            proc = subprocess.Popen(self.script(pidfile), stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                proc.communicate(timeout=1)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()  # pysafe(subprocess-no-timeout): planted control, the documented pattern that hangs
            done.set()

        worker = threading.Thread(target=plain, daemon=True)
        worker.start()
        grandchild = read_pid(pidfile)
        self.pids.append(grandchild)
        # timeout=1 elapsed long ago, yet the second communicate() is blocked on the pipe.
        self.assertFalse(done.wait(4.0), "communicate pattern returned; the planted hang did not reproduce")
        os.kill(grandchild, signal.SIGKILL)
        self.assertTrue(done.wait(5.0), "communicate pattern stayed blocked after the grandchild died")
        worker.join(timeout=5.0)

    def test_plain_subprocess_run_timeout_leaves_the_grandchild_running(self) -> None:
        pidfile = self.tmp / "run.pid"
        with self.assertRaises(subprocess.TimeoutExpired):
            subprocess.run(self.script(pidfile), capture_output=True, stdin=subprocess.DEVNULL, timeout=1)  # pysafe(subprocess-orphan): planted control proving the orphaned grandchild
        grandchild = read_pid(pidfile)
        self.pids.append(grandchild)
        time.sleep(0.5)
        self.assertTrue(alive(grandchild), "plain run() killed the grandchild; the planted orphan did not reproduce")

    def test_run_bounded_times_out_and_kills_the_group(self) -> None:
        pidfile = self.tmp / "bounded.pid"
        start = time.monotonic()
        result = pysafe.run_bounded(self.script(pidfile), 1.0, grace=0.5)
        elapsed = time.monotonic() - start
        grandchild = read_pid(pidfile)
        self.pids.append(grandchild)
        self.assertEqual(result.outcome, pysafe.TIMEOUT)
        self.assertLess(elapsed, 4.0, f"run_bounded took {elapsed:.2f}s")
        self.assertEqual(result.stdout, b"started\n")
        self.assertTrue(wait_dead(grandchild), "grandchild survived the process-group kill")

    def test_leader_exit_with_orphan_holding_pipe_returns(self) -> None:
        pidfile = self.tmp / "orphan.pid"
        start = time.monotonic()
        result = pysafe.run_bounded(["sh", "-c", f'sleep 30 & echo $! > "{pidfile}"; echo done'], 10.0, grace=0.5)
        grandchild = read_pid(pidfile)
        self.pids.append(grandchild)
        self.assertEqual((result.outcome, result.returncode, result.stdout), (pysafe.OK, 0, b"done\n"))
        self.assertTrue(result.orphans_killed)
        self.assertLess(time.monotonic() - start, 4.0)
        self.assertTrue(wait_dead(grandchild))

    def test_escaped_grandchild_cannot_hold_the_caller(self) -> None:
        # A grandchild that leaves the group (its own session) survives killpg;
        # the bounded drain still returns instead of waiting for its EOF.
        pidfile = self.tmp / "escaped.pid"
        code = ("import os,subprocess,sys;"
                "p=subprocess.Popen(['sleep','30'],start_new_session=True,stdin=subprocess.DEVNULL);"
                f"open({str(pidfile)!r},'w').write(str(p.pid));print('x',flush=True);os._exit(0)")
        start = time.monotonic()
        result = pysafe.run_bounded([sys.executable, "-c", code], 10.0, grace=0.5)
        self.pids.append(read_pid(pidfile))
        self.assertEqual(result.outcome, pysafe.OK)
        self.assertLess(time.monotonic() - start, 4.0)

    def test_run_bounded_timeout_kills_a_setpgid_grandchild(self) -> None:
        # GROUPREAP1 (ompkit-fp72.120.16.193): a grandchild that moves to its own
        # process group (setpgid) is out of reach of killpg but still in the
        # leader's session; the timeout sweep must find it by os.getsid.
        leader_file, grandchild_file = self.tmp / "leader.pid", self.tmp / "grandchild.pid"
        result = pysafe.run_bounded([sys.executable, "-c", setpgid_tree(leader_file, grandchild_file)], 2.0, grace=0.5)
        grandchild = read_pid(grandchild_file)
        self.pids.append(grandchild)
        self.assertEqual(result.outcome, pysafe.TIMEOUT)
        self.assertTrue(wait_dead(grandchild, 3.0), "setpgid grandchild survived the run_bounded timeout")

    def test_normal_exit_keeps_a_same_session_process_that_left_the_group(self) -> None:
        # Control for GROUPREAP1: the whole-session sweep belongs to timeout,
        # cancellation and parent death only. On a normal leader exit, a member
        # that deliberately moved to its own process group (same session) is
        # left running, as before GROUPREAP1.
        leader_file, grandchild_file = self.tmp / "leader.pid", self.tmp / "grandchild.pid"
        result = pysafe.run_bounded([sys.executable, "-c", setpgid_tree(leader_file, grandchild_file, leader_exits=True)],
                                    10.0, grace=0.5)
        grandchild = read_pid(grandchild_file)
        self.pids.append(grandchild)
        self.assertEqual((result.outcome, result.returncode), (pysafe.OK, 0), result.text("stderr"))
        self.assertEqual(os.getsid(grandchild), read_pid(leader_file), "fixture grandchild is not in the leader's session")
        time.sleep(0.5)  # real processes: give a wrongful sweep time to land before checking survival
        self.assertTrue(alive(grandchild), "a normal leader exit killed a same-session process outside its group")


def setpgid_tree(leader_file: Path, grandchild_file: Path, leader_exits: bool = False) -> str:
    """Python source: fork a grandchild that calls setpgid(0, 0), detaches its stdio and sleeps 300 s.
    The leader writes its pid and then sleeps 300 s, or, with ``leader_exits``, waits for the
    grandchild's pid file and exits 0."""
    tail = (f"while not os.path.exists({str(grandchild_file)!r}): time.sleep(0.02)\n"
            "os._exit(0)\n") if leader_exits else "time.sleep(300)\n"
    return ("import os,time\n"
            "pid=os.fork()\n"
            "if pid==0:\n"
            "    os.setpgid(0,0)\n"
            "    null=os.open(os.devnull,os.O_RDWR)\n"
            "    [os.dup2(null,fd) for fd in (0,1,2)]\n"
            f"    open({str(grandchild_file) + '.tmp'!r},'w').write(str(os.getpid()))\n"
            f"    os.replace({str(grandchild_file) + '.tmp'!r},{str(grandchild_file)!r})\n"
            "    time.sleep(300)\n"
            "    os._exit(0)\n"
            f"open({str(leader_file) + '.tmp'!r},'w').write(str(os.getpid()))\n"
            f"os.replace({str(leader_file) + '.tmp'!r},{str(leader_file)!r})\n"
            + tail)


class ParentDeath(Scratch):
    """GROUPREAP1 (ompkit-fp72.120.16.193): the 2026-11-04 CFS publish incident.

    the converge helper called run_bounded without run_main; the OMP bash tool sent
    SIGTERM then SIGKILL about 1 s later, Python died before any cleanup ran,
    and git's own session (pre-push hook, node) lived ~50 min under pid 1. The
    callers below have no run_main and no signal handler. In each test an
    unrelated session (a plain ``sleep``) is the control and must survive.
    Every process here is started through run_bounded on a test thread, and
    signalled only by the pid it recorded itself."""

    def background(self, argv: list, timeout: float = 60.0) -> threading.Thread:
        worker = threading.Thread(target=pysafe.run_bounded, args=(argv, timeout), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 15.0)
        return worker

    def control(self) -> int:
        pidfile = self.tmp / "control.pid"
        self.background(["sh", "-c", 'echo $$ > "$1.tmp" && mv "$1.tmp" "$1" || exit 125; exec sleep 300', "control", str(pidfile)])
        pid = read_pid(pidfile)
        self.pids.append(pid)
        return pid

    def caller(self, child_argv: list) -> Tuple[threading.Thread, int]:
        pidfile = self.tmp / "caller.pid"
        code = ("import os,sys;sys.path.insert(0,%r);import pysafe\n"
                "open(%r,'w').write(str(os.getpid()))\n"
                "os.replace(%r,%r)\n"
                "pysafe.run_bounded(%r, 900)\n") % (str(HELPER.parent), str(pidfile) + ".tmp", str(pidfile) + ".tmp", str(pidfile), child_argv)
        worker = self.background([sys.executable, "-c", code])
        pid = read_pid(pidfile)
        self.pids.append(pid)
        return worker, pid

    @staticmethod
    def kill_caller(worker: threading.Thread, pid: int, signals: tuple) -> None:
        for index, signum in enumerate(signals):
            if index:
                time.sleep(1.0)  # the measured harness gap between SIGTERM and SIGKILL
            try:
                os.killpg(kitlib_proc.safe_pid(pid), signum)
            except (ProcessLookupError, PermissionError):  # macOS: EPERM once only the unreaped zombie is left
                pass
        worker.join(10.0)

    def test_sigterm_then_sigkill_caller_without_run_main_reaps_the_child_session(self) -> None:
        control = self.control()
        pidfile = self.tmp / "child.pid"
        worker, caller = self.caller(["sh", "-c", 'echo $$ > "$1.tmp" && mv "$1.tmp" "$1" || exit 125; exec sleep 300', "child", str(pidfile)])
        child = read_pid(pidfile)
        self.pids.append(child)
        self.kill_caller(worker, caller, (signal.SIGTERM, signal.SIGKILL))
        self.assertTrue(wait_dead(child, 3.0), "run_bounded child session outlived its killed caller")
        self.assertTrue(alive(control), "an unrelated session was killed")

    def test_sigkill_only_caller_reaps_the_child_and_its_setpgid_grandchild(self) -> None:
        control = self.control()
        leader_file, grandchild_file = self.tmp / "leader.pid", self.tmp / "grandchild.pid"
        worker, caller = self.caller([sys.executable, "-c", setpgid_tree(leader_file, grandchild_file)])
        leader, grandchild = read_pid(leader_file), read_pid(grandchild_file)
        self.pids.extend([leader, grandchild])
        self.kill_caller(worker, caller, (signal.SIGKILL,))
        self.assertTrue(wait_dead(leader, 3.0), "run_bounded leader outlived its SIGKILLed caller")
        self.assertTrue(wait_dead(grandchild, 3.0), "setpgid grandchild outlived the SIGKILLed caller")
        self.assertTrue(alive(control), "an unrelated session was killed")

    def test_parentrace1_reaper_is_spawned_before_the_child(self) -> None:
        # PARENTRACE1: a caller killed between its child's spawn and the child's registration leaks the child, so in a
        # fresh process the reaper must exist first. The fresh process records every Popen argv in spawn order.
        code = ("import subprocess,sys;sys.path.insert(0,%r);import pysafe\n"
                "order=[]\n_real=subprocess.Popen\n"
                "class Rec(_real):\n"
                "    def __init__(self,args,*a,**k):\n"
                "        order.append(' '.join(map(str,args)));super().__init__(args,*a,**k)\n"
                "pysafe.subprocess.Popen=Rec\n"
                "pysafe.run_bounded(['true'],30)\n"
                "print(next(i for i,a in enumerate(order) if a.endswith(' reaper')), order.index('true'))\n") % str(HELPER.parent)
        result = pysafe.run_bounded([sys.executable, "-c", code], 60.0)
        self.assertEqual(result.returncode, 0, result.text("stderr"))
        reaper_at, child_at = (int(v) for v in result.text("stdout").split())
        self.assertLess(reaper_at, child_at, "the child was spawned before its reaper existed")


class Stdin(Scratch):
    def test_child_stdin_is_devnull_without_input(self) -> None:
        reader, writer = os.pipe()
        code = ("import sys,time;sys.path.insert(0,%r);import pysafe;"
                "t=time.monotonic();r=pysafe.run_bounded(['cat'],5);"
                "print(r.outcome,r.returncode,len(r.stdout),round(time.monotonic()-t,1))") % str(HELPER.parent)
        proc = subprocess.Popen([sys.executable, "-c", code], stdin=reader, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=15)
        finally:
            os.close(reader)
            os.close(writer)
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=5)
        fields = out.decode().split()
        self.assertEqual(fields[:3], ["OK", "0", "0"], err.decode())
        self.assertLess(float(fields[3]), 2.0)

    def test_plain_run_inherits_a_writerless_stdin_and_times_out(self) -> None:
        reader, writer = os.pipe()
        code = ("import subprocess\n"
                "try:\n"
                "    subprocess.run(['cat'], timeout=1)\n"
                "    print('returned')\n"
                "except subprocess.TimeoutExpired:\n"
                "    print('TIMEOUT')\n")
        proc = subprocess.Popen([sys.executable, "-c", code], stdin=reader, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, start_new_session=True)
        try:
            out, _ = proc.communicate(timeout=15)
        finally:
            os.close(reader)
            os.close(writer)
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=5)
        self.assertEqual(out.decode().strip(), "TIMEOUT")

    def test_input_is_delivered_and_capture_is_capped(self) -> None:
        payload = b"x" * 300_000
        result = pysafe.run_bounded(["cat"], 10.0, input=payload, cap_bytes=1000)
        self.assertEqual((result.outcome, result.returncode), (pysafe.OK, 0))
        self.assertEqual(result.stdout, b"x" * 1000)
        self.assertTrue(result.stdout_truncated)
        full = pysafe.run_bounded(["cat"], 10.0, input=payload, cap_bytes=len(payload))
        self.assertEqual((full.stdout, full.stdout_truncated), (payload, False))

    def test_read_stdin_times_out_on_writerless_pipe(self) -> None:
        reader, writer = os.pipe()
        code = ("import sys;sys.path.insert(0,%r);import pysafe;"
                "o,d,t=pysafe.read_stdin(1.0);print(o,len(d))") % str(HELPER.parent)
        proc = subprocess.Popen([sys.executable, "-c", code], stdin=reader, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, start_new_session=True)
        try:
            os.write(writer, b"abc")
            out, err = proc.communicate(timeout=15)
        finally:
            os.close(reader)
            os.close(writer)
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=5)
        self.assertEqual(out.decode().split(), ["TIMEOUT", "3"], err.decode())

    def test_read_stdin_reads_to_eof(self) -> None:
        code = ("import sys;sys.path.insert(0,%r);import pysafe;"
                "o,d,t=pysafe.read_stdin(5.0, cap_bytes=4);print(o,d.decode(),t)") % str(HELPER.parent)
        result = pysafe.run_bounded([sys.executable, "-c", code], 15.0, input=b"hello")
        self.assertEqual(result.text().split(), ["OK", "hell", "True"], result.text("stderr"))

    def test_read_stdin_reads_file_stdin_without_timeout(self) -> None:
        # The hook chain replays hook stdin from a temp file; a regular file
        # always reaches EOF, so it must report OK, never TIMEOUT (KITGATE1).
        src = self.tmp / "hook-input.replay"
        src.write_bytes(b"refs/heads/main abc123 refs/heads/main def456\n")
        saved = os.dup(0)
        probe = os.open(src, os.O_RDONLY)
        try:
            os.dup2(probe, 0)
            outcome, data, truncated = pysafe.read_stdin(5.0)
        finally:
            os.dup2(saved, 0)
            os.close(saved)
            os.close(probe)
        self.assertEqual((outcome, data, truncated), ("OK", src.read_bytes(), False))


class Output(Scratch):
    def test_flood_is_capped_and_drained(self) -> None:
        code = "import sys\nfor _ in range(200):\n    sys.stdout.write('y'*65536)\n"
        result = pysafe.run_bounded([sys.executable, "-c", code], 30.0, cap_bytes=4096)
        self.assertEqual((result.outcome, result.returncode, len(result.stdout)), (pysafe.OK, 0, 4096))
        self.assertTrue(result.stdout_truncated)

    def test_stderr_separate_and_merged(self) -> None:
        argv = ["sh", "-c", "echo out; echo err >&2; exit 3"]
        split = pysafe.run_bounded(argv, 5.0)
        self.assertEqual((split.returncode, split.stdout, split.stderr), (3, b"out\n", b"err\n"))
        self.assertFalse(split.ok)
        merged = pysafe.run_bounded(argv, 5.0, merge_stderr=True)
        self.assertEqual(sorted(merged.stdout.split()), [b"err", b"out"])

    def test_rejects_shell_strings_and_bad_budgets(self) -> None:
        with self.assertRaises(TypeError):
            pysafe.run_bounded("echo hi", 1.0)
        for bad in (0, -1, float("inf"), float("nan"), True):
            with self.assertRaises(ValueError):
                pysafe.run_bounded(["true"], bad)

    def test_read_capped(self) -> None:
        self.assertEqual(pysafe.read_capped(io.BytesIO(b"abcdef"), 4), (b"abcd", True))
        self.assertEqual(pysafe.read_capped(io.BytesIO(b"abc"), 4), (b"abc", False))

    def test_total_cap_bounds_both_streams_and_on_chunk_sees_every_byte(self) -> None:
        argv = ["sh", "-c", "head -c 3000 /dev/zero; head -c 3000 /dev/zero >&2"]
        seen = [0, 0]

        def count(index: int, chunk: bytes) -> None:
            seen[index] += len(chunk)

        capped = pysafe.run_bounded(argv, 10.0, cap_bytes=4096, total_cap=4096, on_chunk=count)
        self.assertEqual(len(capped.stdout) + len(capped.stderr), 4096)
        self.assertTrue(capped.stdout_truncated or capped.stderr_truncated)
        self.assertEqual(seen, [3000, 3000])
        whole = pysafe.run_bounded(argv, 10.0, cap_bytes=4096)  # control: no total_cap
        self.assertEqual((len(whole.stdout), len(whole.stderr), whole.stdout_truncated, whole.stderr_truncated), (3000, 3000, False, False))

    def test_pass_fds_allowlist_and_closed_fd_refused(self) -> None:
        held = os.open(self.tmp / "held", os.O_RDWR | os.O_CREAT, 0o600)
        stray = os.open(self.tmp / "stray", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            probe = ["sh", "-c", f"for fd in {held} {stray}; do if (: <&$fd) 2>/dev/null; then echo open-$fd; fi; done"]
            passed = pysafe.run_bounded(probe, 10.0, pass_fds=(held,))
            self.assertEqual(passed.stdout, f"open-{held}\n".encode())
            default = pysafe.run_bounded(probe, 10.0)  # control: default closes everything
            self.assertEqual(default.stdout, b"")
        finally:
            os.close(stray)
        with self.assertRaises(OSError):
            pysafe.run_bounded(["true"], 5.0, pass_fds=(stray,))  # closed above: refused, never skipped
        for bad in ((1,), (True,), (held, held)):
            with self.assertRaises(ValueError):
                pysafe.run_bounded(["true"], 5.0, pass_fds=bad)
        os.close(held)


class Cancellation(Scratch):
    def test_sigterm_kills_children_runs_cleanups_and_exits_143(self) -> None:
        pidfile = self.tmp / "child.pid"
        marker = self.tmp / "released"
        code = (
            "import sys,pathlib;sys.path.insert(0,%r);import pysafe\n"
            "def main():\n"
            "    with pysafe.cancel_on_signals() as cleanups:\n"
            "        cleanups.append(lambda: pathlib.Path(%r).write_text('lock released'))\n"
            "        pysafe.run_bounded(['sh','-c','echo $$ > %s; exec sleep 30'], 60)\n"
            "pysafe.run_main(main)\n"
        ) % (str(HELPER.parent), str(marker), str(pidfile))
        proc = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
        try:
            child = read_pid(pidfile)
            self.pids.append(child)
            start = time.monotonic()
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=10)
            elapsed = time.monotonic() - start
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=5)
        self.assertEqual(proc.returncode, 128 + signal.SIGTERM, proc.stderr.read(65536).decode() if proc.stderr else "")
        self.assertLess(elapsed, 5.0)
        self.assertEqual(marker.read_text(), "lock released")
        self.assertTrue(wait_dead(child), "child process group survived cancellation")
        if proc.stderr:
            proc.stderr.close()

    def test_handlers_restored_after_block(self) -> None:
        before = signal.getsignal(signal.SIGTERM)
        with pysafe.cancel_on_signals():
            self.assertIsNot(signal.getsignal(signal.SIGTERM), before)
        self.assertIs(signal.getsignal(signal.SIGTERM), before)


class Cli(Scratch):
    def test_cli_exit_codes(self) -> None:
        timed = pysafe.run_bounded([sys.executable, str(HELPER), "run", "--timeout", "0.5", "--", "sleep", "30"], 15.0)
        self.assertEqual(timed.returncode, 124, timed.text("stderr"))
        self.assertIn("TIMEOUT", timed.text("stderr"))
        passed = pysafe.run_bounded([sys.executable, str(HELPER), "run", "--timeout", "5", "--", "sh", "-c", "echo a; exit 7"], 15.0)
        self.assertEqual((passed.returncode, passed.stdout), (7, b"a\n"))


class Http(Scratch):
    def serve(self, handler) -> int:
        server = socket.socket()
        server.bind(("127.0.0.1", 0))
        server.listen(4)
        server.settimeout(10)
        port = server.getsockname()[1]

        def loop() -> None:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            try:
                conn.settimeout(10)
                handler(conn)
            except OSError:
                pass
            finally:
                conn.close()
                server.close()

        thread = threading.Thread(target=loop, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 15)
        return port

    def test_silent_server_times_out(self) -> None:
        port = self.serve(lambda conn: time.sleep(3))
        start = time.monotonic()
        result = pysafe.urlopen_bounded(f"http://127.0.0.1:{port}/", 1.0)
        self.assertEqual(result.outcome, pysafe.TIMEOUT)
        self.assertLess(time.monotonic() - start, 2.5)

    def test_drip_feed_stops_at_total_deadline(self) -> None:
        def drip(conn) -> None:
            conn.recv(65536)
            conn.sendall(b"HTTP/1.0 200 OK\r\nContent-Length: 1000\r\n\r\n")
            for _ in range(40):
                conn.sendall(b"z")
                time.sleep(0.1)

        port = self.serve(drip)
        start = time.monotonic()
        result = pysafe.urlopen_bounded(f"http://127.0.0.1:{port}/", 1.0)
        self.assertEqual(result.outcome, pysafe.TIMEOUT)
        self.assertLess(time.monotonic() - start, 2.5)

    def test_body_capped_and_error_status_returned(self) -> None:
        def big(conn) -> None:
            conn.recv(65536)
            conn.sendall(b"HTTP/1.0 404 Not Found\r\nContent-Length: 50000\r\n\r\n" + b"q" * 50000)

        port = self.serve(big)
        result = pysafe.urlopen_bounded(f"http://127.0.0.1:{port}/", 5.0, cap_bytes=100)
        self.assertEqual((result.outcome, result.status, len(result.body), result.truncated), (pysafe.OK, 404, 100, True))

    def test_refused_connection_is_error(self) -> None:
        probe = socket.socket()
        probe.settimeout(1.0)
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()
        result = pysafe.urlopen_bounded(f"http://127.0.0.1:{port}/", 2.0)
        self.assertEqual(result.outcome, pysafe.ERROR)


class ReaperResetTest(Scratch):
    """REAPERRESET1 (ompkit-ryzi3): the reaper has its own bound, and a bare fork child drops the inherited pipe.

    Both controls spawn through pysafe.run_bounded (the primitive under test); an
    open FIFO end plays the caller's live registry pipe."""

    def test_reaper_exits_and_sweeps_at_reaper_max_s_with_stdin_held_open(self) -> None:
        factor = _store.load_factor()[1]
        fifo = self.tmp / "registry.fifo"
        os.mkfifo(fifo)
        fd = os.open(fifo, os.O_RDWR)
        self.addCleanup(os.close, fd)
        pidfile = self.tmp / "sleeper.pid"
        worker = threading.Thread(target=pysafe.run_bounded, args=(
            ["sh", "-c", 'echo $$ > "$1.tmp" && mv "$1.tmp" "$1" || exit 125; exec sleep 300', "sh", str(pidfile)], 300), daemon=True)
        worker.start()
        self.addCleanup(worker.join, 15.0)
        sleeper_pid = read_pid(pidfile, 10.0)
        self.pids.append(sleeper_pid)
        os.write(fd, ("add %d\n" % sleeper_pid).encode("ascii"))
        reaper_budget = 2.0 + 8.0 * factor
        env = {**os.environ, "REAPER_MAX_S": "2"}
        result = pysafe.run_bounded(
            ["sh", "-c", 'exec 0<&%d; exec "$@"' % fd, "sh", sys.executable, str(HELPER), "reaper"],
            reaper_budget, env=env, pass_fds=(fd,))
        self.assertEqual(result.returncode, 0, "reaper did not exit cleanly at REAPER_MAX_S=2 with stdin held open: %s" % result.text("stderr"))
        join_budget = 3.0 * factor
        worker.join(timeout=join_budget)
        self.assertFalse(worker.is_alive(), "reaper exit at its bound did not sweep the registered session")

    def test_fork_child_reset_lets_the_callers_reaper_exit_promptly(self) -> None:
        reaper_pid_file, child_pid_file = self.tmp / "reaper.pid", self.tmp / "child.pid"
        code = (
            "import importlib.util, os, sys, time\n"
            "devnull = os.open(os.devnull, os.O_RDWR); os.dup2(devnull, 1); os.dup2(devnull, 2)\n"
            "sys.path.insert(0, %r)\n"
            "import pysafe\n"
            "pysafe._reaper_ensure()\n"
            "open(%r, 'w').write(str(pysafe._reaper_state['proc'].pid))\n"
            "spec = importlib.util.spec_from_file_location('rvs', %r)\n"
            "rvs = importlib.util.module_from_spec(spec); sys.modules['rvs'] = rvs; spec.loader.exec_module(rvs)\n"
            "def hold(_root):\n"
            "    open(%r, 'w').write(str(os.getpid()))\n"
            "    time.sleep(60)\n"
            "    raise SystemExit(0)\n"
            "rvs.state_dir = hold\n"
            "rvs.main(['release-verdict-start.py', '.', 'a' * 40])\n"
        ) % (str(HELPER.parent), str(reaper_pid_file), str(ROOT / "scripts" / "release-verdict-start.py"), str(child_pid_file))
        env = {**os.environ, "REAPER_MAX_S": "600", "OMP_KIT_RELEASE_VERDICT_PREVIOUS_MAIN": ""}
        factor = _store.load_factor()[1]
        helper_budget = 10.0 + 10.0 * factor
        result = pysafe.run_bounded([sys.executable, "-c", code], helper_budget, env=env)
        self.assertEqual(result.returncode, 0, "the starter helper failed: %s" % result.text("stderr"))
        reaper_pid = read_pid(reaper_pid_file, 10.0)
        self.pids.append(reaper_pid)
        child_pid = read_pid(child_pid_file, 10.0)
        self.pids.append(child_pid)
        self.assertTrue(wait_dead(reaper_pid, 3.0),
                        "the caller's reaper stayed alive past its caller: the fork child kept the registry pipe open")
        self.assertTrue(alive(child_pid), "the detached child should still be running")


if __name__ == "__main__":
    unittest.main()
