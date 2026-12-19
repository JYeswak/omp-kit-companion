"""Helper for tests/cli/project-add-workforce-live.test.sh.

Pure file/JSON/journal helpers: no subprocesses, no temp files, no network.
The driver creates every path through `omp-kit scratch new` and passes them in.
"""
import datetime
import json
import os
import re
import sys

THINKING = ("off", "minimal", "low", "medium", "high", "xhigh", "auto")
PROFILE_DEFAULT_RE = re.compile(r"^\s*default:\s*([^\s#]+)")


def die(message, code=1):
    sys.stdout.write(f"FAIL helper: {message}\n")
    sys.exit(code)


def write_text(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def plan_text(round_number=None):
    lines = ["planning-process@v1", "", "# Disposable live-readback project plan", "", "## Context", ""]
    for index in range(1, 31):
        if index == 1 and round_number is not None:
            lines.append(f"Context line 1 (review round {round_number}) documents the bounded scope for this disposable project.")
        else:
            lines.append(f"Context line {index} documents the bounded scope for this disposable project.")
    lines += [
        "",
        "## End state",
        "",
        "The disposable project has two approved seats and a verified first goal.",
        "The end state is shown below.",
        "",
        "![end state](end-state.svg)",
        "",
    ]
    return "\n".join(lines)


def beads_document(polish_round=None):
    rows = []
    for index in range(1, 21):
        row = {
            "id": f"demo-{index}",
            "title": f"Demo item {index}",
            "description": (
                f"Mission bead {index} for PLAN.md. Bounded work item with one product file and an explicit acceptance check. "
                + "The slice is self-contained, testable, and reviewable without hidden dependencies. " * 4
            ),
            "acceptance_criteria": "Verified in `src/demo.ts`; the outcome matches the plan.",
            "status": "open",
            "issue_type": "task",
            "labels": ["mission:plan"],
            "dependencies": [{"depends_on_id": "demo-root", "type": "blocks"}],
        }
        if polish_round is not None and index == 20:
            row["notes"] = f"polish round {polish_round}"
        rows.append(row)
    return "".join(json.dumps(row, sort_keys=True) + "\n" for row in rows)


def cmd_prepare_repo(repo):
    write_text(os.path.join(repo, ".omp", "plan.toml"), '[plan]\nname = "plan"\npath = "PLAN.md"\n')
    write_text(
        os.path.join(repo, ".omp", "planning-score.toml"),
        '[ci]\nmode = "local"\ncheck = "true"\nbranch = "main"\nreceipts = "receipts"\n',
    )
    write_text(os.path.join(repo, "PLAN.md"), plan_text())
    os.makedirs(os.path.join(repo, "src"), exist_ok=True)
    os.makedirs(os.path.join(repo, "receipts"), exist_ok=True)


def cmd_review_plan(repo, round_text):
    write_text(os.path.join(repo, "PLAN.md"), plan_text(int(round_text)))


def cmd_write_code(repo, marker):
    write_text(os.path.join(repo, "src", "demo.ts"), f'export const demo = "{marker}";\n')


def cmd_write_beads(repo, polish_round=None):
    write_text(
        os.path.join(repo, ".beads", "issues.jsonl"),
        beads_document(int(polish_round) if polish_round is not None else None),
    )


def cmd_write_receipt(repo, sha):
    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    write_text(os.path.join(repo, "receipts", "ci.json"), json.dumps({
        "sha": sha, "exit_code": 0, "time": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }, sort_keys=True) + "\n")


def split_selector(selector):
    selector = selector.strip().strip("'\"")
    if "/" not in selector:
        return None, None
    provider, _, model_id = selector.partition("/")
    if not provider or not model_id:
        return None, None
    head, sep, tail = model_id.rpartition(":")
    if sep and head and tail in THINKING:
        model_id = head
    model_id = model_id.strip()
    if not model_id:
        return None, None
    return provider.strip(), model_id


def profile_config_path(profile):
    home = os.environ.get("HOME", "")
    return os.path.join(home, ".omp", "profiles", profile, "agent", "config.yml")


def profile_default_selector(profile):
    path = profile_config_path(profile)
    try:
        text = open(path, encoding="utf-8").read()
    except OSError as exc:
        return None, f"cannot read profile config {path}: {exc}"
    in_roles = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped == "modelRoles:":
            in_roles = True
            continue
        if in_roles:
            if line and not line[0].isspace():
                break
            match = PROFILE_DEFAULT_RE.match(line)
            if match:
                return match.group(1), None
    return None, f"{path} has no modelRoles.default"


def cmd_profile_model(profile):
    selector, error = profile_default_selector(profile)
    if selector is None:
        print(json.dumps({"ok": False, "error": error}))
        return 1
    provider, model_id = split_selector(selector)
    if provider is None:
        print(json.dumps({"ok": False, "error": f"modelRoles.default {selector!r} is not provider/model"}))
        return 1
    print(json.dumps({"ok": True, "profile": profile, "selector": selector, "provider": provider, "model_id": model_id,
                      "model": f"{provider}/{model_id}"}))
    return 0


def cmd_assert_score(path):
    try:
        documents = [json.loads(line) for line in open(path, encoding="utf-8") if line.strip()]
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL planning score output is unreadable: {exc}")
        return 1
    if not documents:
        print("FAIL planning score output is empty")
        return 1
    document = next((item for item in documents if isinstance(item, dict) and isinstance(item.get("data"), dict) and item["data"].get("kind") == "overall"), documents[-1])
    data = document.get("data") if isinstance(document, dict) else None
    if not isinstance(data, dict):
        print("FAIL planning score output has no data object")
        return 1
    status = data.get("status")
    if status != "PASS":
        bad = []
        metrics = data.get("metrics")
        if isinstance(metrics, dict):
            for name, metric in sorted(metrics.items()):
                if isinstance(metric, dict) and metric.get("status") != "PASS":
                    bad.append(f"{name}={metric.get('status')}")
        print(f"FAIL planning score status={status} nonpass={','.join(bad) or 'none'}")
        return 1
    print(f"PLANNING_SCORE PASS metrics={len(data.get('metrics') or {})}")
    return 0


def load_inspect(path):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        die(f"cannot read tern inspect JSON {path}: {exc}")


def pane_id_of(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, str)):
        text = str(value)
        if text.isdigit():
            return text
    return None


def cmd_inspect_panes(inspect_path, repo, *expected_panes):
    document = load_inspect(inspect_path)
    panes = document.get("panes") if isinstance(document, dict) else None
    sessions = document.get("sessions") if isinstance(document, dict) else None
    if not isinstance(panes, list) or not isinstance(sessions, list):
        print("FAIL tern inspect JSON has no panes/sessions arrays")
        return 1
    repo_path = os.path.realpath(repo)
    expected_set = set(expected_panes)
    by_id = {}
    repo_live = []
    for row in panes:
        if not isinstance(row, dict):
            continue
        pane_id = pane_id_of(row.get("pane", row.get("id")))
        if pane_id is None:
            continue
        live = row.get("exited") is None and row.get("live") is not False
        cwd = row.get("cwd") if isinstance(row.get("cwd"), str) else None
        resolved = os.path.realpath(cwd) if cwd else None
        session_file = row.get("omp_session_file") if isinstance(row.get("omp_session_file"), str) else None
        entry = {"found": True, "live": live, "cwd": resolved, "session_file": session_file,
                 "pane_program": row.get("program") if isinstance(row.get("program"), str) else None}
        by_id[pane_id] = entry
        if live and resolved is not None and (resolved == repo_path or resolved.startswith(repo_path + os.sep)):
            repo_live.append(pane_id)
    expected = {}
    for pane in expected_panes:
        expected[pane] = by_id.get(pane, {"found": False, "live": False, "cwd": None, "session_file": None, "pane_program": None})
    tab_blocks = []
    for session in sessions:
        if not isinstance(session, dict):
            continue
        for tab in session.get("tabs") or []:
            if not isinstance(tab, dict):
                continue
            ids = []
            for block in tab.get("blocks") or []:
                if isinstance(block, dict):
                    block_id = pane_id_of(block.get("id"))
                    if block_id is not None and block.get("live", True) is not False:
                        ids.append(block_id)
            if expected_set.intersection(ids):
                for block_id in ids:
                    if block_id not in tab_blocks:
                        tab_blocks.append(block_id)
    extras = sorted((set(repo_live) | set(tab_blocks)) - expected_set)
    missing = sorted(expected_set - set(by_id.keys()))
    print(json.dumps({"ok": True, "expected": expected, "repo_live_panes": sorted(repo_live),
                      "tab_blocks": sorted(tab_blocks), "extra_panes": extras, "missing_panes": missing}))
    return 0


def cmd_process_summary(process_path, profile):
    try:
        document = json.load(open(process_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "program": "unknown", "error": f"process JSON unreadable: {exc}"}))
        return 0
    foreground = document.get("foreground") if isinstance(document, dict) else None
    if not isinstance(foreground, dict):
        print(json.dumps({"ok": False, "program": "unknown", "error": "no foreground process"}))
        return 0
    name = foreground.get("name") if isinstance(foreground.get("name"), str) else ""
    argv = [item for item in (foreground.get("argv") or []) if isinstance(item, str)]
    argv0 = argv[0] if argv else ""
    is_omp = (
        name == "omp"
        or os.path.basename(argv0) == "omp"
        or "/omp/versions/" in argv0
        or "/omp/bin/" in argv0
    )
    found_profile = None
    for index, token in enumerate(argv):
        if token == "--profile" and index + 1 < len(argv):
            found_profile = argv[index + 1]
            break
        if token.startswith("--profile="):
            found_profile = token.split("=", 1)[1]
            break
    print(json.dumps({"ok": True, "program": "omp" if is_omp else (name or os.path.basename(argv0) or "unknown"),
                      "name": name, "argv0": argv0, "argv": argv, "profile": found_profile,
                      "cwd": foreground.get("cwd") if isinstance(foreground.get("cwd"), str) else None,
                      "profile_expected": profile}))
    return 0


def message_text(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
            parts.append(block["text"])
    return "".join(parts)


def journal_next_from_lines(lines, mode, expected_text):
    adoption_index = None
    adoption = None
    for index, record in enumerate(lines):
        if not isinstance(record, dict):
            continue
        if mode == "goal":
            if record.get("type") != "mode_change" or record.get("mode") != "goal":
                continue
            data = record.get("data") if isinstance(record.get("data"), dict) else {}
            goal = data.get("goal") if isinstance(data.get("goal"), dict) else {}
            objective = goal.get("objective")
            status = goal.get("status")
            if objective == expected_text and status in (None, "active"):
                adoption_index = index
                adoption = {"kind": "goal", "goal_id": goal.get("id"), "objective": objective, "status": status,
                            "entry_id": record.get("id")}
        elif mode == "orientation":
            if record.get("type") != "message":
                continue
            message = record.get("message") if isinstance(record.get("message"), dict) else {}
            if message.get("role") != "user":
                continue
            text = message_text(message)
            if expected_text in text and "[kit-send-" in text:
                adoption_index = index
                adoption = {"kind": "orientation", "entry_id": record.get("id"), "marker": True}
        else:
            raise ValueError(f"unknown journal mode {mode}")
    if adoption_index is None:
        return {"status": "UNPROVEN", "reason": "ADOPTION_NOT_FOUND"}
    for index in range(adoption_index + 1, len(lines)):
        record = lines[index]
        if not isinstance(record, dict):
            continue
        if record.get("type") != "message":
            continue
        message = record.get("message") if isinstance(record.get("message"), dict) else {}
        if message.get("role") != "assistant":
            continue
        stop_reason = message.get("stopReason")
        provider = message.get("provider")
        model = message.get("model")
        if stop_reason in ("error", "aborted"):
            return {"status": "UNPROVEN", "reason": "NEXT_ASSISTANT_ROW_ERROR", "stop_reason": stop_reason,
                    "line": index + 1, "adoption_line": adoption_index + 1}
        if not isinstance(provider, str) or not provider or not isinstance(model, str) or not model:
            return {"status": "UNPROVEN", "reason": "NEXT_ASSISTANT_ROW_NO_MODEL", "line": index + 1,
                    "adoption_line": adoption_index + 1}
        return {"status": "KNOWN", "provider": provider, "model": model, "combined": f"{provider}/{model}",
                "entry_id": record.get("id"), "stop_reason": stop_reason, "line": index + 1,
                "adoption_line": adoption_index + 1, "adoption": adoption,
                "text_excerpt": message_text(message)[:160]}
    return {"status": "UNPROVEN", "reason": "NEXT_ASSISTANT_ROW_MISSING", "adoption_line": adoption_index + 1}


def read_journal_lines(path):
    records = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                records.append(None)
    return records


def cmd_journal_next(journal_path, mode, expected_text):
    try:
        lines = read_journal_lines(journal_path)
    except OSError as exc:
        print(json.dumps({"status": "UNPROVEN", "reason": f"JOURNAL_UNREADABLE: {exc}"}))
        return 0
    print(json.dumps(journal_next_from_lines(lines, mode, expected_text)))
    return 0


def fail(detail):
    return {"ok": False, "code": "PLAN_STARTUP_MISMATCH", "detail": detail}


def validate_data(expected, observed):
    if not isinstance(expected, dict) or not isinstance(observed, dict):
        return fail("expected and observed evidence must be JSON objects")
    exp_seats = expected.get("seats") if isinstance(expected.get("seats"), list) else []
    obs_seats = observed.get("seats") if isinstance(observed.get("seats"), list) else []
    expected_panes = [seat.get("pane") for seat in exp_seats if isinstance(seat, dict)]
    if len(exp_seats) == 0:
        return fail("approved expected seat set is empty")
    if len(set(expected_panes)) != len(expected_panes):
        return fail("approved expected seat set contains duplicate panes")
    by_pane = {}
    for seat in obs_seats:
        if not isinstance(seat, dict):
            continue
        pane = seat.get("pane")
        if pane in by_pane:
            return fail(f"duplicate observed seat pane {pane}")
        by_pane[pane] = seat
    for seat in obs_seats:
        if not isinstance(seat, dict):
            continue
        pane = seat.get("pane")
        if pane not in expected_panes:
            return fail(
                f"hidden seat {seat.get('role', 'unknown')} pane {pane} name {seat.get('name') or 'unknown'} "
                f"is not in the approved set [{', '.join(str(p) for p in expected_panes)}]"
            )
    for seat in exp_seats:
        pane = seat.get("pane")
        if pane not in by_pane:
            return fail(
                f"missing seat role {seat.get('role')} name {seat.get('name')} pane {pane} "
                f"expected {seat.get('program')}/{seat.get('model')}"
            )
    for expected_seat in exp_seats:
        pane = expected_seat.get("pane")
        observed_seat = by_pane[pane]
        label = f"{expected_seat.get('role')} {expected_seat.get('name') or '?'} pane {pane}"
        if observed_seat.get("role") != expected_seat.get("role"):
            return fail(f"{label} role expected {expected_seat.get('role')} observed {observed_seat.get('role')}")
        if observed_seat.get("program") != expected_seat.get("program"):
            return fail(
                f"{label} program expected {expected_seat.get('program')} observed {observed_seat.get('program')}"
            )
        expected_model = expected_seat.get("model")
        if observed_seat.get("model") != expected_model:
            return fail(
                f"{label} model expected {expected_model} observed {observed_seat.get('model') or 'UNPROVEN'}"
            )
        expected_goal = expected_seat.get("goal")
        if observed_seat.get("goal") != expected_goal:
            return fail(
                f"{label} goal expected {expected_goal!r} observed {observed_seat.get('goal')!r}"
            )
    return {"ok": True, "seats": len(exp_seats), "expected_model": exp_seats[0].get("model")}


def cmd_validate(expected_path, observed_path):
    try:
        expected = json.load(open(expected_path, encoding="utf-8"))
        observed = json.load(open(observed_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL cannot read evidence: {exc}")
        return 1
    result = validate_data(expected, observed)
    if result.get("ok"):
        print(f"VALIDATED seats={result['seats']}/{result['seats']} expected_model={result['expected_model']}")
        return 0
    print(f"REFUSED {result['code']}: {result['detail']}")
    return 1


