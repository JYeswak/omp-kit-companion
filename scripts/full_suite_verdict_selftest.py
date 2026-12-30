#!/usr/bin/env python3
"""SUITEDECLARE1 (ompkit-h8m9y): prove a suite directory is declared and nothing is silently exempt.

`--print-suite PREFIX` prints the declared files under PREFIX (one per line), then checks:

1. every test file the tree holds under PREFIX is in the declared suite, so the focused gate and the
   release verdict can select it;
2. the bead's designated conveyor roots (tests/pipeline, tests/rules, tests/live, tests/extensions) are
   all decided the same way - declared, or exempted in scripts/gate-ci-only.tsv with a bead id and an
   unexpired date - so a new root cannot stay invisible; and
3. no file under PREFIX is exempted without a bead id and an unexpired date.

Exit 0 when all hold; 1 with the offending paths on stderr otherwise. Read-only.

`--pipeline-gate-fixture` is the replayable box [c] control: on the exact candidate export it builds
a temporary commit whose only change is tests/pipeline/ambient-env.test.ts, runs the real focused
gate against HEAD as its parent, and asserts that the named pipeline test is selected and executed
with a nonzero ran= and a GREEN verdict.

FULL_SUITE_VERDICT_STORE names the store module under test (scripts/plant-parent.sh's parent copy).
"""
from __future__ import annotations

import argparse
from datetime import date
import importlib.util
import os
from pathlib import Path
import re
import sys

REPO = Path(__file__).resolve().parent.parent
MANIFEST = REPO / "scripts" / "gate-ci-only.tsv"
BEAD_ID = re.compile(r"[a-z][a-z0-9]*-[a-z0-9]+(?:\.[a-z0-9]+)*")
BUN_ROOTS = ("tests/cli", "tests/fleet-guard", "tests/pipeline", "tests/rules", "tests/live",
             "tests/extensions", "extensions", "src")
# The roots SUITEDECLARE1 (ompkit-h8m9y) decides explicitly; the parent omits the last three.
DESIGNATED_ROOTS = ("tests/pipeline", "tests/rules", "tests/live", "tests/extensions")
PY_SUITE_ROOTS = ("tests/cli", "tests/scripts", "tests/kit-gate")
PIPELINE_FIXTURE_FILE = "tests/pipeline/ambient-env.test.ts"


def load_store():
    planted = os.environ.get("FULL_SUITE_VERDICT_STORE")
    path = Path(planted) if planted else REPO / "scripts" / "full-suite-verdict-store.py"
    spec = importlib.util.spec_from_file_location("full_suite_verdict_store_selftest", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"selftest: cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def suite_files(prefix: str) -> set[str]:
    """Every test file the declared-suite rules count under PREFIX."""
    root = REPO / prefix
    if not root.is_dir():
        return set()
    paths: set[str] = set()
    normalized = prefix.rstrip("/")
    if normalized in BUN_ROOTS:
        for path in root.rglob("*.test.ts"):
            rel = path.relative_to(REPO).as_posix()
            if path.is_file() and "var/agent-tmp/" not in rel:
                paths.add(rel)
    if normalized == "tests/cli":
        paths.update(path.relative_to(REPO).as_posix() for path in root.glob("*.test.sh") if path.is_file())
    if normalized in PY_SUITE_ROOTS:
        paths.update(path.relative_to(REPO).as_posix() for path in root.iterdir()
                     if path.is_file() and (path.name.endswith("_test.py") or path.name.endswith(".test.py")))
    return paths


def manifest_rows() -> list[list[str]]:
    if not MANIFEST.is_file():
        return []
    info = MANIFEST.lstat()
    if info.st_size > 1 << 20:
        raise SystemExit("selftest: scripts/gate-ci-only.tsv exceeds its 1 MiB bound")
    rows: list[list[str]] = []
    for line in MANIFEST.read_text(encoding="utf-8").splitlines()[1:]:
        if line:
            rows.append(line.split("\t"))
    return rows


def row_problem(cells: list[str], today: date, require_date: bool) -> str | None:
    path = cells[0] if cells else "<empty>"
    if len(cells) != 5 or not cells[0] or not cells[4]:
        return f"malformed exemption row: {path}"
    kind, bead, expires = cells[1], cells[2], cells[3]
    if not bead or not BEAD_ID.fullmatch(bead):
        return f"exempt without a bead id: {path}"
    if require_date:
        if expires in ("", "-"):
            return f"exempt without an unexpired date: {path}"
        try:
            if date.fromisoformat(expires) < today:
                return f"exempt with an expired date ({expires}): {path}"
        except ValueError:
            return f"exempt with an unreadable date ({expires!r}): {path}"
        return None
    if kind == "ci-only":
        if expires != "-":
            return f"ci-only exemption must expire '-': {path}"
        return None
    if kind != "hermeticity":
        return f"exemption kind is not ci-only or hermeticity: {path}"
    if expires in ("", "-"):
        return f"exempt without an expiry: {path}"
    try:
        if date.fromisoformat(expires) < today:
            return f"exempt with an expired date ({expires}): {path}"
    except ValueError:
        return f"exempt with an unreadable date ({expires!r}): {path}"
    return None


def git_output(argv: list[str], *, cwd: Path, env: dict[str, str] | None = None,
               stdin: bytes | None = None, deadline_s: float = 120) -> bytes:
    from kitlib_run import run
    result = run(["git", "-C", str(cwd), *argv], cwd=cwd, env=env, stdin=stdin,
                 deadline_s=deadline_s, max_output_bytes=16 << 20)
    if result.rc != 0 or result.timed_out or result.killed or result.truncated:
        detail = result.stderr.decode(errors="replace")[:300]
        raise RuntimeError(f"git {argv[0]} failed (rc={result.rc}): {detail}")
    return result.stdout


ANSI_ESCAPE = re.compile(r"\x1b\[[0-9;]*m")
BUN_FILE_HEADER = re.compile(r"^\S+\.(?:test\.ts|test\.tsx|test\.js|test\.mjs|test\.cjs|test\.sh):$")
BUN_RAN_SUMMARY = re.compile(r"^Ran \d+ tests? across \d+ files?\.")


def named_pass_block(output: str, named: str) -> tuple[int, int] | None:
    """Count the named file's own (pass)/(fail) rows in its bun output block, or None if absent."""
    lines = ANSI_ESCAPE.sub("", output).splitlines()
    start = None
    for index, line in enumerate(lines):
        if line.strip() == f"{named}:":
            start = index + 1
            break
    if start is None:
        return None
    passes = fails = 0
    for line in lines[start:]:
        stripped = line.strip()
        if BUN_RAN_SUMMARY.match(stripped) or BUN_FILE_HEADER.match(stripped):
            break
        if re.match(r"^\(pass\)\s", stripped):
            passes += 1
        elif re.match(r"^\(fail\)\s", stripped):
            fails += 1
    return passes, fails


def pipeline_gate_fixture() -> int:
    from kitlib_run import run
    from kitlib_tmp import owned_tmp
    named = PIPELINE_FIXTURE_FILE
    marker = b"\n// SUITEDECLARE1 exact-export pipeline fixture\n"
    root = REPO
    try:
        cand = git_output(["rev-parse", "--verify", "HEAD^{commit}"], cwd=root).decode().strip()
        original = git_output(["show", f"{cand}:{named}"], cwd=root)
        blob = git_output(["hash-object", "-w", "--stdin"], cwd=root, stdin=original + marker).decode().strip()
        with owned_tmp("suitedeclare-pipeline-fixture") as work:
            env = dict(os.environ)
            env["GIT_INDEX_FILE"] = str(Path(work) / "index")
            git_output(["read-tree", cand], cwd=root, env=env)
            git_output(["update-index", "--cacheinfo", "100644", blob, named], cwd=root, env=env)
            tree = git_output(["write-tree"], cwd=root, env=env).decode().strip()
            commit_env = dict(env)
            commit_env.update({
                "GIT_AUTHOR_NAME": "SUITEDECLARE1 Fixture",
                "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
                "GIT_COMMITTER_NAME": "SUITEDECLARE1 Fixture",
                "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
            })
            temp = git_output(["commit-tree", tree, "-p", cand, "-m", "[test] SUITEDECLARE1 pipeline fixture [test]"],
                              cwd=root, env=commit_env).decode().strip()
        changed = git_output(["diff", "--name-only", cand, temp], cwd=root).decode().splitlines()
    except (OSError, RuntimeError, ValueError) as error:
        print(f"fixture: cannot prepare exact-export pipeline commit: {error}", file=sys.stderr)
        return 1
    if changed != [named]:
        print(f"fixture: temporary commit did not change only {named}: {changed}", file=sys.stderr)
        return 1
    gate = run(["sh", str(root / "scripts" / "fresh-gate.sh"), "--commit", temp, "--base", cand],
               cwd=root, deadline_s=900, max_output_bytes=32 << 20, stdin=b"")
    output = (gate.stdout + gate.stderr).decode(errors="replace")
    selected = re.search(rf"^affected: {re.escape(named)} <- ", output, re.M) is not None
    block = named_pass_block(output, named)
    named_passes, named_fails = block if block is not None else (0, 0)
    executed = block is not None and named_passes > 0 and named_fails == 0
    ran_match = re.search(r"FRESH-GATE: VERDICT TESTED files=(\d+) ran=(\d+)", output)
    ran = int(ran_match.group(2)) if ran_match else 0
    green = "FRESH-GATE: GREEN" in output
    passed = (gate.rc == 0 and not gate.timed_out and not gate.killed and not gate.truncated
              and selected and executed and ran > 0 and green)
    if not passed:
        sys.stderr.write(output)
        print(f"fixture: FAIL rc={gate.rc} selected={selected} executed={executed} "
              f"named_passes={named_passes} named_fails={named_fails} ran={ran} green={green}",
              file=sys.stderr)
        return 1
    print(f"fixture: PASS named={named} selected={selected} executed={executed} "
          f"ran={ran} named_passes={named_passes} named_fails={named_fails} rc={gate.rc}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Prove a suite prefix is declared and its exemptions are bounded")
    ap.add_argument("--print-suite", metavar="PREFIX")
    ap.add_argument("--pipeline-gate-fixture", action="store_true",
                    help="replay the exact-export pipeline focused-gate control")
    args = ap.parse_args()
    if args.pipeline_gate_fixture:
        if args.print_suite:
            ap.error("--pipeline-gate-fixture cannot be combined with --print-suite")
        return pipeline_gate_fixture()
    if not args.print_suite:
        ap.error("the following arguments are required: --print-suite")
    prefix = args.print_suite.rstrip("/")

    store = load_store()
    declared = store.declared_suite_files(REPO, role="main")
    today = date.today()
    problems: list[str] = []

    declared_under = sorted(path for path in declared if path.startswith(prefix + "/"))
    for path in declared_under:
        print(path)

    if not declared_under:
        problems.append(f"no declared files under {prefix}")

    exempt_paths: set[str] = set()
    designated_prefixes = tuple(root + "/" for root in DESIGNATED_ROOTS)
    for cells in manifest_rows():
        path = cells[0] if cells else ""
        under_prefix = path.startswith(prefix + "/")
        under_designated = path.startswith(designated_prefixes)
        if not (under_prefix or under_designated):
            continue
        # Box [a]: every exemption at a SUITEDECLARE1 root carries a bead id and an unexpired date;
        # permanent ci-only '-' rows remain valid only outside those roots.
        problem = row_problem(cells, today, require_date=under_designated)
        if problem:
            problems.append(problem)
        else:
            exempt_paths.add(path)

    for root in dict.fromkeys((prefix,) + DESIGNATED_ROOTS):
        on_disk = suite_files(root)
        missing = sorted(path for path in on_disk - declared if path not in exempt_paths)
        if missing:
            problems.append(f"not declared under {root}: {', '.join(missing)}")

    if problems:
        for problem in problems:
            print(f"selftest: {problem}", file=sys.stderr)
        return 1
    count = len(suite_files(prefix))
    print(f"selftest: {count} file(s) under {prefix} are declared; exemptions are bounded", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
