#!/bin/sh
# Startup authorization must fail before installing a shim or emitting exports.
# The pane root process environment is the only identity proof: a pane-like
# parent process carries AGENT_NAME, a private Unix socket stands in for the
# tmux socket and a fake tmux reports that parent as the pane process. The test
# never contacts Agent Mail or starts a tracker server. Every rejected
# invocation must complete within a hard deadline.
set -u
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
exec python3 - "$ROOT" "$@" <<'PY'
from __future__ import annotations

import datetime
import hashlib
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys

root = Path(sys.argv[1]).resolve()
script = root / "scripts" / "agent-spawn-env.sh"
test_script = root / "tests" / "cli" / "agent-spawn-env.test.sh"
mode = sys.argv[2] if len(sys.argv) > 2 else ""

FAKE_TMUX = """#!/bin/sh
if [ "${1:-}" = "-S" ]; then
    shift 2
fi
if [ "${1:-}" != "display-message" ] || [ -z "${FAKE_FRAME:-}" ]; then
    exit 1
fi
if [ -n "${FAKE_TMUX_COUNTER:-}" ]; then
    count=0
    if [ -f "$FAKE_TMUX_COUNTER" ]; then
        count=$(cat "$FAKE_TMUX_COUNTER")
    fi
    count=$((count + 1))
    printf '%s\\n' "$count" > "$FAKE_TMUX_COUNTER"
    if [ "$count" -ge 2 ]; then
        changed=$(printf '%s' "$FAKE_FRAME" | awk -F '\\t' 'BEGIN{OFS="\\t"} {$1=$1"-changed"; print}')
        printf '%s\\n' "$changed"
        exit 0
    fi
fi
printf '%s\\n' "$FAKE_FRAME"
"""

FAKE_PS = """#!/bin/sh
case "$*" in
    *"uid=,lstart="*)
        if [ -n "${FAKE_PS_COUNTER:-}" ]; then
            count=0
            if [ -f "$FAKE_PS_COUNTER" ]; then
                count=$(cat "$FAKE_PS_COUNTER")
            fi
            count=$((count + 1))
            printf '%s\\n' "$count" > "$FAKE_PS_COUNTER"
            if [ "$count" -ge 2 ]; then
                uid=$(/bin/ps "$@" | awk '{print $1}')
                printf '%s Thu Jan  1 00:00:00 1970\\n' "$uid"
                exit 0
            fi
        fi
        ;;
esac
exec /bin/ps "$@"
"""

FAKE_BR = "#!/bin/sh\nexit 0\n"


def capture(args, env, cwd, **kwargs):
    return subprocess.run(
        [str(arg) for arg in args], cwd=cwd, env=env,
        capture_output=True, text=True, timeout=15, check=False, **kwargs,
    )


def write_executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def prepare_case(work: Path, label: str):
    case = (work / label).resolve()
    project = case / "project"
    home = case / "home"
    bindir = case / "bin"
    realbin = case / "realbin"
    for directory in (project, home, bindir, realbin):
        directory.mkdir(parents=True, exist_ok=True)
    write_executable(bindir / "tmux", FAKE_TMUX)
    write_executable(bindir / "ps", FAKE_PS)
    write_executable(realbin / "br", FAKE_BR)
    sock_path = work / f"pane-{hashlib.sha1(label.encode()).hexdigest()[:12]}.sock"
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.settimeout(5)
    listener.bind(str(sock_path))
    listener.close()
    if not stat.S_ISSOCK(os.stat(sock_path).st_mode):
        raise RuntimeError("FAKE_SOCKET_NOT_CREATED")
    return case, project, home, bindir, realbin, str(sock_path.resolve())


def run_case(work: Path, label: str, agent_env: dict[str, str], argv: list[str],
             frame_overrides: dict[str, str] | None = None,
             frame_cwd: str | None = None, extra_env: dict[str, str] | None = None,
             unset: list[str] | None = None):
    case, project, home, bindir, realbin, sock = prepare_case(work, label)
    path = f"{realbin}:{bindir}:{os.environ.get('PATH', '')}"
    job = {
        "socket": sock, "pane_id": "%1", "cwd": str(project),
        "argv": argv, "frame_overrides": frame_overrides or {},
        "frame_cwd": frame_cwd or str(project),
        "env": {"HOME": str(home), "PATH": path,
                "PYTHONDONTWRITEBYTECODE": "1",
                **(extra_env or {})},
        "unset": unset or [],
    }
    job_path, result_path = case / "job.json", case / "result.json"
    job_path.write_text(json.dumps(job), encoding="utf-8")
    driver_env = {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL") if key in os.environ}
    driver_env["PYTHONDONTWRITEBYTECODE"] = "1"
    driver_env.update(agent_env)
    driver = capture(["sh", test_script, "--caller", job_path, result_path], driver_env, case)
    if driver.returncode != 0 or not result_path.exists():
        return {"harness_error": f"DRIVER_FAILED:{driver.returncode}:{driver.stderr[-300:]}"}
    answer = json.loads(result_path.read_text(encoding="utf-8"))
    answer["home"] = str(home)
    answer["project"] = str(project)
    return answer


def caller_driver(job_path: str, result_path: str) -> None:
    answer: dict[str, object] = {}
    try:
        job = json.loads(Path(job_path).read_text(encoding="utf-8"))
        env = {key: value for key, value in os.environ.items()
               if key not in ("TMUX", "TMUX_PANE", "TERN_PANE", "HERDR_PANE_ID")}
        env.update(job["env"])
        for key in job.get("unset", []):
            env.pop(key, None)
        frame = ["actor", "0", "0", job["pane_id"], str(os.getpid()), job["socket"],
                 job["frame_cwd"]]
        for index, value in job.get("frame_overrides", {}).items():
            frame[int(index)] = value
        env["TMUX"] = f"{job['socket']},123,0"
        env["TMUX_PANE"] = job["pane_id"]
        env["FAKE_FRAME"] = "\t".join(frame)
        result = capture(["sh", script, *job["argv"]], env, job["cwd"])
        answer = {"rc": result.returncode, "stdout": result.stdout,
                  "stderr": result.stderr, "driver_pid": os.getpid()}
    except Exception as error:  # noqa: BLE001 - report fixture failure, never raw data
        answer = {"harness_error": type(error).__name__}
    Path(result_path).write_text(json.dumps(answer), encoding="utf-8")


def provenance_from(stdout: str):
    lines = [line for line in stdout.splitlines() if line.startswith("# native actor source: ")]
    if len(lines) != 1:
        return None
    try:
        return json.loads(lines[0].split(": ", 1)[1])
    except ValueError:
        return None


def base_cases(work: Path):
    available = work / "available"
    available.mkdir(parents=True)
    (available / "br").symlink_to("/bin/sh")
    cases = [
        ("name-only", ["--agent", "UnregisteredSpawn"]),
        ("anonymous", []),
        ("multiline", ["--agent", "First\nSecond"]),
        ("missing-value", ["--agent"]),
    ]
    failures = 0
    for label, args in cases:
        case_dir = work / label
        home = case_dir / "home"
        home.mkdir(parents=True)
        env = os.environ.copy()
        env.update(HOME=str(home), TMPDIR=str(work),
                   PATH=f"{available}:{env.get('PATH', '')}")
        for carrier in ("TMUX", "TMUX_PANE", "TERN_PANE", "HERDR_PANE_ID"):
            env.pop(carrier, None)
        stdout, stderr = case_dir / "stdout", case_dir / "stderr"
        with stdout.open("wb") as out, stderr.open("wb") as err:
            try:
                result = subprocess.run(  # pysafe: the script under test spawns only bounded tmux/ps probes that exit with it.
                    ["sh", str(script), *args],
                    cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=err, timeout=15, check=False,
                )
            except subprocess.TimeoutExpired:
                failures += 1
                print(f"FAIL {label}: timeout is not an authorization refusal")
                continue
        refused = result.returncode == 4
        untouched = stdout.stat().st_size == 0 and not (home / ".local").exists()
        if refused and untouched:
            print(f"PASS {label}: no authority or filesystem effect")
        else:
            failures += 1
            print(f"FAIL {label}: exit={result.returncode}; authority or filesystem effect")
    return failures


def process_env_cases(work: Path):
    failures = 0
    total = 0

    def expect_refusal(label: str, answer: dict, code: str):
        nonlocal failures, total
        total += 1
        home = Path(answer.get("home", work / label / "home"))
        ok = ("harness_error" not in answer and answer.get("rc") == 4
              and answer.get("stdout") == "" and code in answer.get("stderr", "")
              and not (home / ".local").exists())
        if ok:
            print(f"PASS {label}: refused with {code}, no exports or filesystem effect")
        else:
            failures += 1
            print(f"FAIL {label}: expected rc 4 {code}; got {answer}")

    label = "process-env-own-agent"
    total += 1
    case = (work / label).resolve()
    project = case / "project"
    answer = run_case(
        work, label, {"AGENT_NAME": "Seat", "SECRET_CANARY": "secret-canary-value"},
        ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
        extra_env={"SECRET_CANARY": "secret-canary-value"},
    )
    provenance = provenance_from(answer.get("stdout", ""))
    home = Path(answer.get("home", case / "home"))
    shim = home / ".local" / "share" / "omp-kit" / "agent-bin" / "br"
    output = answer.get("stdout", "") + answer.get("stderr", "")
    ok = ("harness_error" not in answer and answer.get("rc") == 0
          and answer.get("stderr") == ""
          and "export AGENT_NAME=Seat" in answer.get("stdout", "")
          and "export PATH=" in answer.get("stdout", "")
          and "secret-canary-value" not in output
          and provenance is not None
          and provenance.get("schema_version") == "omp-kit.agent-spawn-env.v2"
          and provenance.get("source") == "process-env"
          and provenance.get("binding") == "caller-process-env"
          and provenance.get("pane_pid") == answer.get("driver_pid")
          and isinstance(provenance.get("process_start"), str)
          and bool(provenance.get("process_start"))
          and "resolution_boundary" not in provenance
          and "agent_name" not in provenance
          and shim.is_symlink()
          and shim.resolve() == (root / "scripts" / "br-shim.sh").resolve())
    if ok:
        print("PASS process-env-own-agent: exported Seat from its pane root environment")
    else:
        failures += 1
        print(f"FAIL process-env-own-agent: {answer}")

    label = "process-env-mismatch"
    case = (work / label).resolve()
    project = case / "project"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Other", "--project", str(project), "--kit-root", str(root)])
    expect_refusal(label, answer, "ACTOR_MISMATCH")

    label = "process-env-missing-name"
    case = (work / label).resolve()
    project = case / "project"
    answer = run_case(work, label, {},
                      ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)])
    expect_refusal(label, answer, "ACTOR_SOURCE_UNAVAILABLE")

    dummy = subprocess.Popen(["sleep", "30"], stdin=subprocess.DEVNULL)
    try:
        label = "process-env-not-ancestor"
        case = (work / label).resolve()
        project = case / "project"
        answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                          ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
                          frame_overrides={"4": str(dummy.pid)})
        expect_refusal(label, answer, "ACTOR_CALLER_MISMATCH")
    finally:
        dummy.terminate()
        try:
            dummy.wait(timeout=15)
        except subprocess.TimeoutExpired:
            dummy.kill()
            dummy.wait(timeout=15)

    label = "process-env-wrong-project"
    case = (work / label).resolve()
    other = case / "other-project"
    project = case / "project"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Seat", "--project", str(other), "--kit-root", str(root)])
    expect_refusal(label, answer, "ACTOR_PROJECT_MISMATCH")

    label = "process-env-pane-cwd-outside-project"
    case = (work / label).resolve()
    project = case / "project"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
                      frame_cwd=str(case))
    expect_refusal(label, answer, "ACTOR_PROJECT_MISMATCH")

    label = "process-env-frame-pane-mismatch"
    case = (work / label).resolve()
    project = case / "project"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
                      frame_overrides={"3": "%9"})
    expect_refusal(label, answer, "ACTOR_CALLER_MISMATCH")

    label = "process-env-unsupported-carrier"
    case = (work / label).resolve()
    project = case / "project"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
                      extra_env={"TERN_PANE": "1"})
    expect_refusal(label, answer, "ACTOR_SOURCE_UNSUPPORTED")

    label = "process-env-lstart-rebound"
    case = (work / label).resolve()
    project = case / "project"
    counter = case / "ps.count"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
                      extra_env={"FAKE_PS_COUNTER": str(counter)})
    expect_refusal(label, answer, "ACTOR_CALLER_REBOUND")

    label = "process-env-frame-rebound"
    case = (work / label).resolve()
    project = case / "project"
    counter = case / "tmux.count"
    answer = run_case(work, label, {"AGENT_NAME": "Seat"},
                      ["--agent", "Seat", "--project", str(project), "--kit-root", str(root)],
                      extra_env={"FAKE_TMUX_COUNTER": str(counter)})
    expect_refusal(label, answer, "ACTOR_CALLER_REBOUND")

    return total, failures


if mode == "--caller":
    caller_driver(sys.argv[3], sys.argv[4])
    sys.exit(0)

# A short work name: the private Unix socket below must fit sun_path (104 bytes on macOS), and the
# gate exports the tree under a long archive path (var/agent-tmp/<suites>/<archive>/tree).
work = root / "var" / "agent-tmp" / f"a{os.getpid()}"
work.mkdir(parents=True)
(work / ".owner").write_text(
    f"pid={os.getpid()}\nlabel=agent-spawn-test\nrepo={root}\n"
    f"created={datetime.datetime.now(datetime.timezone.utc).isoformat()}\n",
    encoding="utf-8",
)
failures = base_cases(work)
total, native_failures = process_env_cases(work)
failures += native_failures
print(f"agent-spawn-env authorization: {total + 4 - failures} pass {failures} fail")
sys.exit(1 if failures else 0)
PY
