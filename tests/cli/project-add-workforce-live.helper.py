#!/usr/bin/env python3
"""Command entry for the live-readback driver; core fixture/readback helpers load from sibling."""
# ruff: noqa: F821 -- the sibling core module is exec'd into this module's globals below.
import importlib.util
import json
import os
import sys

_CORE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "project-add-workforce-live-core.py")
_spec = importlib.util.spec_from_file_location("livereadback_core", _CORE)
_core = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_core)
for _name in dir(_core):
    if not _name.startswith("__"):
        globals()[_name] = getattr(_core, _name)


def planted_case(name, expected, observed, want_tokens):
    result = validate_data(expected, observed)
    if result.get("ok"):
        return f"FAIL planted mismatch escaped: {name} was admitted"
    detail = result.get("detail", "")
    missing = [token for token in want_tokens if token not in detail]
    if missing:
        return f"FAIL planted mismatch {name} lacked {missing}: {detail}"
    return f"REFUSED {result.get('code')}: {detail}"


def cmd_planted():
    model = "cheaper-inference/gpt-6-luna"
    goal = "LIVEREADBACK planted goal"
    orientation = "LIVEREADBACK planted orientation"
    expected = {
        "seats": [
            {"role": "director", "name": "TurquoisePuma", "pane": "tern:11", "program": "omp", "model": model, "goal": goal},
            {"role": "worker", "name": "FoggyValley", "pane": "tern:12", "program": "omp", "model": model, "goal": orientation},
        ]
    }
    base_observed = {"seats": [dict(seat) for seat in expected["seats"]]}
    cases = []
    wrong_model = {"seats": [dict(seat) for seat in expected["seats"]]}
    wrong_model["seats"][0]["model"] = "cheaper-inference/deepseek-v4.1-flash"
    cases.append(planted_case("wrong-model", expected, wrong_model,
                              ["model expected " + model, "observed cheaper-inference/deepseek-v4.1-flash", "pane tern:11"]))
    hidden = {"seats": [dict(seat) for seat in expected["seats"]] + [
        {"role": "hidden", "name": "GhostSeat", "pane": "tern:99", "program": "omp", "model": model, "goal": goal}
    ]}
    cases.append(planted_case("hidden-seat", expected, hidden, ["hidden seat", "tern:99", "approved set"]))
    missing = {"seats": [dict(expected["seats"][0])]}
    cases.append(planted_case("missing-seat", expected, missing, ["missing seat", "tern:12"]))
    wrong_program = {"seats": [dict(seat) for seat in expected["seats"]]}
    wrong_program["seats"][1]["program"] = "zsh"
    cases.append(planted_case("wrong-program", expected, wrong_program,
                              ["program expected omp", "observed zsh", "pane tern:12"]))
    wrong_goal = {"seats": [dict(seat) for seat in expected["seats"]]}
    wrong_goal["seats"][0]["goal"] = "Some other goal"
    cases.append(planted_case("wrong-goal", expected, wrong_goal,
                              ["goal expected", "some other goal" if False else "Some other goal", "pane tern:11"]))
    # A prior switched seat (assistant row on the expected model before adoption) cannot
    # repair a seat that never answered after adoption.
    adoption_goal = {"type": "mode_change", "id": "g1", "mode": "goal",
                     "data": {"goal": {"id": "goal-1", "objective": goal, "status": "active"}}}
    prior = {"type": "message", "id": "m1", "message": {"role": "assistant", "provider": "cheaper-inference",
                                                       "model": "gpt-6-luna", "content": [{"type": "text", "text": "old"}]}}
    late = journal_next_from_lines([prior, adoption_goal], "goal", goal)
    if late.get("status") != "UNPROVEN" or late.get("reason") != "NEXT_ASSISTANT_ROW_MISSING":
        print(f"FAIL planted prior-seat accepted: {late}")
        return 1
    cases.append(f"REFUSED NEXT_ASSISTANT_ROW_UNPROVEN: prior switched seat before adoption is not evidence ({late.get('reason')})")
    adoption_then = journal_next_from_lines([
        {"type": "message", "id": "u0", "message": {"role": "user", "content": [{"type": "text", "text": orientation + "\n[kit-send-abc]"}]}},
        prior,
        {"type": "message", "id": "u1", "message": {"role": "user", "content": [{"type": "text", "text": orientation + "\n[kit-send-def]"}]}},
        {"type": "message", "id": "m2", "message": {"role": "assistant", "provider": "cheaper-inference",
                                                    "model": "deepseek-v4.1-flash", "content": [{"type": "text", "text": "new"}]}},
    ], "orientation", orientation)
    if adoption_then.get("status") != "KNOWN" or adoption_then.get("combined") != "cheaper-inference/deepseek-v4.1-flash":
        print(f"FAIL planted next-row selection wrong: {adoption_then}")
        return 1
    wrong_next = {"seats": [dict(seat) for seat in expected["seats"]]}
    wrong_next["seats"][1]["model"] = adoption_then.get("combined")
    cases.append(planted_case("prior-seat-wrong-next-model", expected, wrong_next,
                              ["model expected " + model, "observed cheaper-inference/deepseek-v4.1-flash",
                               "pane tern:12"]))
    ok = validate_data(expected, base_observed)
    if not ok.get("ok"):
        print(f"FAIL planted control was refused: {ok}")
        return 1
    for line in cases:
        print(line)
    if any(line.startswith("FAIL") for line in cases):
        return 1
    print("REFUSED planted-mismatch: every forced mismatch was refused by name and no live seat was started")
    return 1


def cmd_receipt_panes(receipt_path):
    try:
        receipt = json.load(open(receipt_path, encoding="utf-8"))
    except Exception:  # noqa: BLE001
        print(json.dumps({"ok": False, "panes": []}))
        return 1
    panes = []
    if isinstance(receipt.get("coordinatorPane"), str) and receipt["coordinatorPane"]:
        panes.append(receipt["coordinatorPane"])
    if isinstance(receipt.get("workerPanes"), list):
        for pane in receipt["workerPanes"]:
            if isinstance(pane, str) and pane and pane not in panes:
                panes.append(pane)
    print(json.dumps({"ok": True, "state": receipt.get("state"), "panes": panes}))
    return 0


def normalize_pane(value):
    text = str(value or "")
    if text.startswith("tern:"):
        text = text[len("tern:"):]
    return text if text.isdigit() else None


def receipt_seats(path):
    """Return ``[(role, name, block)]`` from a project-add receipt, or ``(None, error)``.

    A PARTIAL apply reports no agent list, so the receipt's minted seats and
    created panes are the source of truth for what project add started.
    """
    try:
        receipt = json.load(open(path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return None, f"FAIL receipt unreadable ({path}): {exc}"
    coordinator = receipt.get("coordinatorPane")
    workers = receipt.get("workerPanes")
    agents = receipt.get("agents")
    if not isinstance(coordinator, str) or not coordinator:
        return None, f"FAIL receipt {path} has no coordinatorPane"
    if not isinstance(workers, list) or len(workers) != 1:
        return None, f"FAIL receipt {path} workerPanes={workers!r}, expected exactly 1"
    if not isinstance(agents, list) or len(agents) != 2:
        return None, f"FAIL receipt {path} agents={agents!r}, expected exactly 2"
    seats = []
    for role, name, pane in (("director", agents[0], coordinator), ("worker", agents[1], workers[0])):
        block = normalize_pane(pane)
        if block is None or not isinstance(name, str) or not name:
            return None, f"FAIL receipt {path} has a malformed {role} seat"
        seats.append((role, name, block))
    return seats, None


def cmd_partial_summary(add_path, session, receipt_path):
    """Emit the same summary shape ``cmd_project_add_summary`` does for an APPLIED
    run, but for a liveness-observed PARTIAL: the agents and panes come from the
    receipt, which is what project add actually started."""
    try:
        document = json.load(open(add_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL project add output unreadable: {exc}")
        return 1
    data = document.get("data") if isinstance(document, dict) else None
    if not isinstance(data, dict) or data.get("state") != "PARTIAL":
        print("FAIL project add output is not a PARTIAL apply")
        return 1
    receipt = data.get("receipt_id")
    if not isinstance(receipt, str) or not receipt:
        print("FAIL PARTIAL apply reported no receipt_id")
        return 1
    seats, error = receipt_seats(receipt_path)
    if seats is None:
        print(error)
        return 1
    agents = [{"role": role, "name": name, "pane": f"tern:{block}", "block": block} for role, name, block in seats]
    print(json.dumps({"ok": True, "action": "PARTIAL", "session": session, "receipt_id": receipt,
                      "agents": agents}, sort_keys=True))
    return 0


def cmd_project_add_summary(path):
    try:
        document = json.load(open(path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL project add output unreadable: {exc}")
        return 1
    data = document.get("data") if isinstance(document, dict) else None
    if not isinstance(data, dict):
        errors = document.get("errors") if isinstance(document, dict) else None
        print(f"FAIL project add did not apply: errors={errors}")
        return 1
    partial = data.get("state") == "PARTIAL"
    if data.get("action") != "APPLIED" and not partial:
        errors = document.get("errors") if isinstance(document, dict) else None
        print(f"FAIL project add did not apply: errors={errors}")
        return 1
    agents = data.get("agents")
    if partial and not isinstance(agents, list):
        # A liveness-observed PARTIAL reports no agents; the caller reads the
        # receipt for the minted seat set and proves panes from Tern.
        receipt = data.get("receipt_id")
        if not isinstance(receipt, str) or not receipt:
            print("FAIL project add reported PARTIAL without a receipt_id")
            return 1
        print(json.dumps({"ok": True, "action": "PARTIAL", "session": data.get("session"),
                          "receipt_id": receipt, "agents": []}, sort_keys=True))
        return 0
    if not isinstance(agents, list) or len(agents) != 2:
        print(f"FAIL project add returned agents={agents!r}, expected exactly 2")
        return 1
    roles = [agent.get("role") if isinstance(agent, dict) else None for agent in agents]
    if sorted(roles) != ["director", "worker"]:
        print(f"FAIL project add roles={roles!r}, expected director+worker")
        return 1
    receipt = data.get("receipt_id")
    if not isinstance(receipt, str) or not receipt:
        print("FAIL project add returned no receipt_id")
        return 1
    normalized = []
    seen = set()
    for agent in agents:
        pane = normalize_pane(agent.get("pane"))
        name = agent.get("name")
        if pane is None or not isinstance(name, str) or not name or pane in seen:
            print(f"FAIL project add agent is malformed or duplicated: {agent!r}")
            return 1
        seen.add(pane)
        normalized.append({"role": agent["role"], "name": name, "pane": f"tern:{pane}", "block": pane})
    print(json.dumps({"ok": True, "action": "APPLIED", "session": data.get("session"), "receipt_id": receipt,
                      "census": data.get("census"), "agents": normalized}, sort_keys=True))
    return 0


def cmd_expected_from_summary(summary_path, session, profile, model, goal, orientation, out_expected):
    try:
        summary = json.load(open(summary_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL summary unreadable: {exc}")
        return 1
    if summary.get("session") != session:
        print(f"FAIL project add session {summary.get('session')!r} != {session!r}")
        return 1
    seats = []
    for agent in summary.get("agents") or []:
        role = agent.get("role")
        seats.append({
            "role": role,
            "name": agent.get("name"),
            "pane": agent.get("pane"),
            "program": "omp",
            "model": model,
            "goal": goal if role == "director" else orientation,
        })
    if [seat["role"] for seat in seats].count("director") != 1 or [seat["role"] for seat in seats].count("worker") != 1:
        print("FAIL summary does not hold one director and one worker")
        return 1
    write_text(out_expected, json.dumps({
        "session": session, "profile": profile, "model": model, "goal": goal, "orientation": orientation,
        "seats": seats,
    }, indent=1, sort_keys=True) + "\n")
    print(" ".join(agent["block"] for agent in summary["agents"]))
    return 0


def cmd_any_live(inspect_path, *panes):
    document = load_inspect(inspect_path)
    rows = document.get("panes") if isinstance(document, dict) else None
    if not isinstance(rows, list):
        print("FAIL inspect has no panes")
        return 2
    live = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        pane_id = pane_id_of(row.get("pane", row.get("id")))
        if pane_id is None:
            continue
        if row.get("exited") is None and row.get("live") is not False:
            live.add(pane_id)
    present = [pane for pane in panes if pane in live]
    print(json.dumps({"live_among": present}))
    return 0 if present else 1


def cmd_pane_session_file(inspect_panes_path, pane):
    try:
        summary = json.load(open(inspect_panes_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL inspect summary unreadable: {exc}")
        return 1
    block = normalize_pane(pane)
    entry = (summary.get("expected") or {}).get(block) if block else None
    if not isinstance(entry, dict) or not entry.get("found") or not entry.get("live"):
        print("")
        return 0
    value = entry.get("session_file")
    print(value if isinstance(value, str) else "")
    return 0


def cmd_seat_observed(role, name, pane, profile, inspect_panes_path, process_path, journal_path, goal_text):
    try:
        inspect_summary = json.load(open(inspect_panes_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL inspect summary unreadable: {exc}")
        return 1
    block = normalize_pane(pane)
    if block is None:
        print(f"FAIL pane {pane!r} is not a tern block id")
        return 1
    entry = (inspect_summary.get("expected") or {}).get(block) or {}
    live = bool(entry.get("found")) and bool(entry.get("live"))
    program = "missing-pane"
    if live and os.path.exists(process_path):
        # Process summary is computed by the caller; read its JSON directly when present.
        try:
            process_doc = json.load(open(process_path, encoding="utf-8"))
            if process_doc.get("ok"):
                program = process_doc.get("program", "unknown")
                found_profile = process_doc.get("profile")
                if found_profile is not None and found_profile != profile:
                    program = f"{program}(profile:{found_profile})"
        except Exception:  # noqa: BLE001
            program = "unreadable-process"
    model = "MISSING"
    goal = "MISSING"
    evidence = {}
    if os.path.exists(journal_path):
        try:
            journal = json.load(open(journal_path, encoding="utf-8"))
        except Exception:  # noqa: BLE001
            journal = {"status": "UNPROVEN", "reason": "JOURNAL_EVIDENCE_UNREADABLE"}
        evidence = journal
        if journal.get("status") == "KNOWN":
            model = journal.get("combined", "MISSING")
            goal = goal_text
        else:
            reason = journal.get("reason", "UNPROVEN")
            model = f"UNPROVEN:{reason}"
            goal = f"UNPROVEN:{reason}"
    else:
        model = "UNPROVEN:JOURNAL_MISSING"
        goal = "UNPROVEN:JOURNAL_MISSING"
    print(json.dumps({"role": role, "name": name, "pane": f"tern:{block}", "program": program,
                      "model": model, "goal": goal, "live": live, "evidence": evidence}, sort_keys=True))
    return 0


def cmd_add_observed(out_path, seat_path):
    try:
        document = json.load(open(out_path, encoding="utf-8")) if os.path.exists(out_path) else {"seats": []}
        seat = json.load(open(seat_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL observed assembly input unreadable: {exc}")
        return 1
    if not isinstance(document.get("seats"), list):
        document["seats"] = []
    document["seats"].append(seat)
    write_text(out_path, json.dumps(document, indent=1, sort_keys=True) + "\n")
    return 0


def cmd_add_extra_observed(out_path, expected_path, inspect_panes_path):
    try:
        document = json.load(open(out_path, encoding="utf-8")) if os.path.exists(out_path) else {"seats": []}
        expected = json.load(open(expected_path, encoding="utf-8"))
        inspect_summary = json.load(open(inspect_panes_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL extra-seat assembly input unreadable: {exc}")
        return 1
    expected_panes = {normalize_pane(seat.get("pane")) for seat in expected.get("seats", []) if isinstance(seat, dict)}
    extras = []
    for pane in (inspect_summary.get("extra_panes") or []) + (inspect_summary.get("missing_panes") or []):
        if pane not in expected_panes and pane not in extras:
            extras.append(pane)
    for pane in extras:
        document["seats"].append({"role": "hidden", "name": "unknown", "pane": f"tern:{pane}", "program": "unknown",
                                  "model": "MISSING", "goal": "MISSING", "live": True, "evidence": {}})
    write_text(out_path, json.dumps(document, indent=1, sort_keys=True) + "\n")
    return 0


def cmd_status_check(status_path, expected_path):
    try:
        status_doc = json.load(open(status_path, encoding="utf-8"))
        expected = json.load(open(expected_path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL status/expected unreadable: {exc}")
        return 1
    data = status_doc.get("data") if isinstance(status_doc, dict) else None
    if not isinstance(data, dict):
        print(f"FAIL project status has no data: errors={status_doc.get('errors') if isinstance(status_doc, dict) else None}")
        return 1
    if data.get("session") != expected.get("session"):
        print(f"FAIL project status session {data.get('session')!r} != {expected.get('session')!r}")
        return 1
    seats = data.get("seats")
    if not isinstance(seats, list) or len(seats) != 2:
        print(f"FAIL project status returned {len(seats) if isinstance(seats, list) else 'no'} seats, expected 2")
        return 1
    by_pane = {}
    for seat in seats:
        if not isinstance(seat, dict):
            continue
        pane = seat.get("pane")
        if pane in by_pane:
            print(f"FAIL project status duplicates pane {pane}")
            return 1
        by_pane[pane] = seat
        if pane not in [row.get("pane") for row in expected.get("seats", [])]:
            print(f"FAIL project status reports hidden pane {pane} not in the approved set")
            return 1
        if seat.get("alive") is not True:
            print(f"FAIL project status seat {pane} is not alive: alive={seat.get('alive')!r}")
            return 1
    goal = expected.get("goal")
    for row in expected.get("seats", []):
        pane = row.get("pane")
        seat = by_pane.get(pane)
        if seat is None:
            print(f"FAIL project status omits approved {row.get('role')} pane {pane}")
            return 1
        if seat.get("role") != row.get("role"):
            print(f"FAIL project status role for {pane} expected {row.get('role')} observed {seat.get('role')}")
            return 1
        if row.get("role") == "director" and seat.get("activeGoal") != goal:
            print(f"FAIL project status director goal expected {goal!r} observed {seat.get('activeGoal')!r}")
            return 1
    print("PROJECT_STATUS OBSERVED seats=2/2 director_goal=ok")
    return 0


def cmd_teardown_check(args):
    fleet_path, roster_path, session, repo, scratch = args[:5]
    panes = args[5:]
    problems = []
    if os.path.exists(scratch):
        problems.append(f"scratch still exists: {scratch}")
    opt_in = os.path.join(repo, ".omp", "fleet.json")
    if os.path.exists(opt_in):
        problems.append(f"repo opt-in still exists: {opt_in}")
    try:
        fleet = json.load(open(fleet_path, encoding="utf-8"))
        for row in fleet.get("sessions") or []:
            if isinstance(row, dict) and row.get("session") == session:
                problems.append(f"fleet-watch still names session {session}")
                break
        blob = json.dumps(fleet)
        for pane in panes:
            if pane and pane in blob:
                problems.append(f"fleet-watch still names pane {pane}")
    except FileNotFoundError:
        pass
    except Exception as exc:  # noqa: BLE001
        problems.append(f"fleet-watch unreadable: {exc}")
    try:
        roster = json.load(open(roster_path, encoding="utf-8"))
        sessions = roster.get("sessions") if isinstance(roster, dict) else None
        if isinstance(sessions, dict) and session in sessions:
            problems.append(f"roster still names session {session}")
        blob = json.dumps(roster)
        for pane in panes:
            if pane and pane in blob:
                problems.append(f"roster still names pane {pane}")
    except FileNotFoundError:
        pass
    except Exception as exc:  # noqa: BLE001
        problems.append(f"roster unreadable: {exc}")
    if problems:
        print("TEARDOWN DIRTY: " + "; ".join(problems))
        return 1
    print("TEARDOWN clean")
    return 0


def cmd_check_status_unknown(path):
    try:
        document = json.load(open(path, encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL project status output unreadable: {exc}")
        return 1
    errors = document.get("errors") if isinstance(document, dict) else None
    codes = [row.get("code") for row in errors or [] if isinstance(row, dict)]
    if "PROJECT_SESSION_UNKNOWN" in codes:
        print("PROJECT_STATUS_ABSENT")
        return 0
    print(f"FAIL project status after undo did not report PROJECT_SESSION_UNKNOWN: codes={codes}")
    return 1


def main(argv):
    if not argv:
        die("missing subcommand")
    command = argv[0]
    rest = argv[1:]
    if command == "prepare-repo":
        cmd_prepare_repo(rest[0])
    elif command == "review-plan":
        cmd_review_plan(rest[0], rest[1])
    elif command == "write-code":
        cmd_write_code(rest[0], rest[1])
    elif command == "write-beads":
        cmd_write_beads(rest[0], rest[1] if len(rest) > 1 else None)
    elif command == "write-receipt":
        cmd_write_receipt(rest[0], rest[1])
    elif command == "profile-model":
        return cmd_profile_model(rest[0])
    elif command == "assert-score":
        return cmd_assert_score(rest[0])
    elif command == "inspect-panes":
        return cmd_inspect_panes(rest[0], rest[1], *rest[2:])
    elif command == "process-summary":
        return cmd_process_summary(rest[0], rest[1])
    elif command == "journal-next":
        return cmd_journal_next(rest[0], rest[1], rest[2])
    elif command == "validate":
        return cmd_validate(rest[0], rest[1])
    elif command == "planted":
        return cmd_planted()
    elif command == "receipt-panes":
        return cmd_receipt_panes(rest[0])
    elif command == "partial-summary":
        return cmd_partial_summary(rest[0], rest[1], rest[2])
    elif command == "project-add-summary":
        return cmd_project_add_summary(rest[0])
    elif command == "expected-from-summary":
        return cmd_expected_from_summary(rest[0], rest[1], rest[2], rest[3], rest[4], rest[5], rest[6])
    elif command == "any-live":
        return cmd_any_live(rest[0], *rest[1:])
    elif command == "pane-session-file":
        return cmd_pane_session_file(rest[0], rest[1])
    elif command == "seat-observed":
        return cmd_seat_observed(*rest)
    elif command == "add-observed":
        return cmd_add_observed(rest[0], rest[1])
    elif command == "add-extra-observed":
        return cmd_add_extra_observed(rest[0], rest[1], rest[2])
    elif command == "status-check":
        return cmd_status_check(rest[0], rest[1])
    elif command == "teardown-check":
        return cmd_teardown_check(rest)
    elif command == "check-status-unknown":
        return cmd_check_status_unknown(rest[0])
    else:
        die(f"unknown subcommand {command}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
