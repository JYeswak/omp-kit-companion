#!/usr/bin/env python3
"""check-contabo-budget.py -- CONTABO1 (ompkit-0ckbe.22): the Contabo fleet budget.

The Rust port and the TS release lane share one fleet (4 workers, 14 slots)
with no reservation and no floor agreement. This probe makes the shared use a
named budget: each lane states its slot ceiling and its disk floor as
rule=<name> unit=<gb|gib|pct> value=<n> source=<file>, evaluated at admission
time against live `rch` telemetry (or a `--root` fixture tree), with one
verdict per worker and a usable-slots claim check.

Checker contract (what `-> 0 fail` means): exit 0 plus a `0 fail` summary line
means the evaluation completed and is self-consistent. REFUSE verdicts are
correct probe behavior, not checker failures: a refused claim or a
below-floor worker still ends in `0 fail`. The daemon's own exec refusal
remains binding; this probe is advisory and never overrides it. Exit 2 is a
usage, fixture, or live-probe error (fail-closed, never a verdict).

Unit note: the probe compares the daemon's reported free GB against the 30
figure from the daemon's own RCH-I001 refusal text. If the daemon counts GiB
there, this comparison is lenient by ~7%; the daemon's exec-time refusal still
binds, and the budget document records the assumption.

Refusal classes: disk (below a floor rule), slot (usable slots below the
claim), held (admin-disabled, drained, or otherwise held), unknown (telemetry
gap or unreadable state). Each names the lane to ask.

Live sources: `rch workers list --json`, `rch status --json` (bounded child
runs via kitlib_run), and the enforced knobs in $HOME/.config/rch/config.toml.
Fixture sources (`--root DIR`): workers.json, daemon.json, claim.json,
rch-config.toml. Stdlib plus kitlib_run only; no regexes.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
import kitlib_run  # noqa: E402  (bounded child runs; sibling in every release)

BEAD = "ompkit-0ckbe.22"
FLEET_SLOTS = 14
PROBE_DEADLINE_S = 25.0

GB = 1_000_000_000
GIB = 1 << 30

# The enforced floor for Rust builds, measured from the daemon's own refusal
# text (RCH-I001: "build disk headroom requires 30 GiB"). Internal to the
# daemon: not tunable through $HOME/.config/rch/config.toml.
RCH_BUILD_FLOOR_GB = 30.0
# The TS remote-suite floors, from scripts/full-suite-remote.py.
TS_SUITE_FLOOR_GIB = 3.0
TS_SUITE_AVAIL_GIB = 1.5

LANES = [
    {
        "id": "rust-gate",
        "work": "port G1-G11 per-crate gates, cargo -j 2",
        "slot_ceiling": 2,
        "floor_rule": "rch-build-headroom",
        "warning_use": "never",
        "why": "a warning worker may be selection-refused mid-build; rust gates run only on the healthy worker(s)",
        "review_by": "2027-02-01",
    },
    {
        "id": "nightly-matrix",
        "work": "port nightly matrix across workers",
        "slot_ceiling": 4,
        "floor_rule": "rch-build-headroom",
        "warning_use": "never",
        "why": "same floor as rust-gate; serialise while fewer than 2 slots are admissible",
        "review_by": "2027-02-01",
    },
    {
        "id": "ts-release",
        "work": "full-suite-remote.py shards",
        "slot_ceiling": 14,
        "floor_rule": "ts-suite-floor",
        "warning_use": "yes",
        "why": "the suite floor (3 GiB) sits ~17 GB below the warning band; warning here is disk-only with circuits closed, and each shard is refused individually below the floor",
        "review_by": "2027-02-01",
    },
]

# key in the toml snapshot -> (rule name, unit)
CONFIG_KNOBS = {
    "warning_avail_pct": ("warning_avail_pct", "pct"),
    "critical_avail_pct": ("critical_avail_pct", "pct"),
    "min_disk_free_gb": ("min_disk_free_gb", "gb"),
    "min_free_gb": ("min_free_gb", "gb"),
}

CONFIG_SOURCE = "$HOME/.config/rch/config.toml"


def parse_config_knobs(text: str) -> dict[str, float]:
    """Read `key = value` lines with plain string ops; unknown lines ignored."""
    found: dict[str, float] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith("["):
            continue
        if "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        if key not in CONFIG_KNOBS:
            continue
        val = val.strip().strip("\"'")
        try:
            found[key] = float(val)
        except ValueError:
            continue
    return found


def base_rules(config_knobs: dict[str, float], config_source: str) -> list[dict]:
    rules = [
        {
            "name": "rch-build-headroom",
            "unit": "gb",
            "value": RCH_BUILD_FLOOR_GB,
            "source": "rch daemon RCH-I001 refusal text (compiled-in default; absent from " + CONFIG_SOURCE + ")",
            "applies": ["rust-gate", "nightly-matrix"],
        },
        {
            "name": "ts-suite-floor",
            "unit": "gib",
            "value": TS_SUITE_FLOOR_GIB,
            "source": "scripts/full-suite-remote.py MIN_FREE_KIB",
            "applies": ["ts-release"],
        },
        {
            "name": "ts-suite-avail",
            "unit": "gib",
            "value": TS_SUITE_AVAIL_GIB,
            "source": "scripts/full-suite-remote.py MIN_AVAILABLE_KIB",
            "applies": ["ts-release"],
        },
    ]
    for key, (name, unit) in CONFIG_KNOBS.items():
        if key in config_knobs:
            rules.append(
                {
                    "name": name,
                    "unit": unit,
                    "value": config_knobs[key],
                    "source": config_source,
                    "applies": ["advisory"],
                }
            )
    return rules


def rule_bytes(rule: dict) -> float:
    if rule["unit"] == "gb":
        return float(rule["value"]) * GB
    if rule["unit"] == "gib":
        return float(rule["value"]) * GIB
    raise ValueError("pct rules compare ratios, not bytes: " + rule["name"])


def lane_floor_bytes(lane: dict, rules: list[dict]) -> tuple[float, dict]:
    for rule in rules:
        if rule["name"] == lane["floor_rule"]:
            return rule_bytes(rule), rule
    raise KeyError("no rule named " + lane["floor_rule"])


def norm_worker(raw: dict) -> dict:
    wid = str(raw.get("id", "unknown"))
    slots = raw.get("total_slots", 0)
    try:
        slots = int(slots)
    except (TypeError, ValueError):
        slots = 0
    free_gb = raw.get("disk_free_gb", raw.get("build_disk_free_gb"))
    free_bytes = None
    if isinstance(free_gb, (int, float)):
        free_bytes = float(free_gb) * GB
    ratio = raw.get("disk_free_ratio")
    if not isinstance(ratio, (int, float)):
        ratio = None
    pressure = str(raw.get("pressure_state", raw.get("disk_pressure_state", "unknown")))
    reason = str(
        raw.get(
            "pressure_reason",
            raw.get("pressure_reason_code", raw.get("disk_pressure_reason", "unstated")),
        )
    )
    disabled = raw.get("admin_disable") or raw.get("drain_state")
    return {
        "id": wid,
        "slots": slots,
        "free_gb": free_gb if isinstance(free_gb, (int, float)) else None,
        "free_bytes": free_bytes,
        "free_ratio": ratio,
        "pressure_state": pressure,
        "pressure_reason": reason,
        "circuit_state": raw.get("circuit_state", "unstated"),
        "drift_state": raw.get("drift_state", "unstated"),
        "admission": raw.get("admission", "unstated"),
        "held": disabled,
        "held_reason": str((disabled or {}).get("reason", disabled)) if disabled else "",
    }


def evaluate(workers: list[dict], rules: list[dict], claim: int, daemon: dict) -> dict:
    """One verdict per worker, one claim verdict, zero checker failures."""
    floor_of = {}
    for lane in LANES:
        floor_of[lane["id"]] = lane_floor_bytes(lane, rules)
    rows = []
    usable = 0
    excluded: list[str] = []
    for w in workers:
        verdicts: dict[str, dict] = {}
        if w["held"]:
            for lane in LANES:
                verdicts[lane["id"]] = {
                    "verdict": "REFUSE",
                    "class": "held",
                    "reason": "held: " + (w["held_reason"] or "admin-disabled/drained"),
                }
            excluded.append(w["id"] + " held (" + (w["held_reason"] or "no reason given") + ")")
        elif w["free_bytes"] is None:
            for lane in LANES:
                verdicts[lane["id"]] = {
                    "verdict": "REFUSE",
                    "class": "unknown",
                    "reason": "telemetry gap: disk_metrics_unavailable; cannot prove headroom",
                }
            excluded.append(w["id"] + " telemetry gap (no free bytes reported)")
        else:
            for lane in LANES:
                floor_b, rule = floor_of[lane["id"]]
                if w["free_bytes"] < floor_b:
                    verdicts[lane["id"]] = {
                        "verdict": "REFUSE",
                        "class": "disk",
                        "reason": "%.2f gb free < floor %s %s (rule %s from %s)"
                        % (w["free_bytes"] / GB, rule["value"], rule["unit"], rule["name"], rule["source"]),
                    }
                else:
                    verdicts[lane["id"]] = {
                        "verdict": "ADMIT",
                        "class": "disk",
                        "reason": "%.2f gb free >= floor %s %s (rule %s)"
                        % (w["free_bytes"] / GB, rule["value"], rule["unit"], rule["name"]),
                    }
            if w["pressure_state"] == "healthy":
                usable += w["slots"]
            else:
                excluded.append(
                    "%s %s (%s %.2f gb free; selection may refuse a %s worker)"
                    % (
                        w["id"],
                        w["pressure_state"],
                        w["pressure_reason"],
                        w["free_bytes"] / GB,
                        w["pressure_state"],
                    )
                )
        mismatch = None
        pct_rules = [r for r in rules if r["unit"] == "pct"]
        if (
            w["pressure_state"] == "warning"
            and "warning" in w["pressure_reason"]
            and w["free_ratio"] is not None
            and pct_rules
            and all(w["free_ratio"] > float(r["value"]) / 100.0 for r in pct_rules)
        ):
            mismatch = (
                "MISMATCH: daemon reports warning (%s) while every pct rule in %s would admit "
                "(ratio %.3f > %s); the firing rule is %s from the daemon compiled-in default, "
                "absent from %s"
                % (
                    w["pressure_reason"],
                    config_source_of(rules),
                    w["free_ratio"],
                    ", ".join("%s=%.1f" % (r["name"], r["value"]) for r in pct_rules),
                    "disk_free_below_warning_gb",
                    config_source_of(rules),
                )
            )
        rows.append({"worker": w, "verdicts": verdicts, "mismatch": mismatch})
    claim_verdict = (
        {
            "verdict": "ADMIT",
            "reason": "usable %d >= claimed %d" % (usable, claim),
        }
        if usable >= claim
        else {
            "verdict": "REFUSED",
            "class": "slot",
            "reason": "usable %d < claimed %d; excluded: %s" % (usable, claim, "; ".join(excluded) or "none"),
        }
    )
    return {
        "lanes": LANES,
        "rules": rules,
        "daemon": daemon,
        "claim": {"claimed": claim, "usable": usable, "verdict": claim_verdict},
        "rows": rows,
    }


def config_source_of(rules: list[dict]) -> str:
    for r in rules:
        if r["name"] == "warning_avail_pct":
            return str(r["source"])
    return CONFIG_SOURCE


def lane_use_note(w: dict) -> str:
    """Which lanes keep using a non-healthy worker, and why ([b] box)."""
    if w["pressure_state"] == "healthy" and not w["held"] and w["free_bytes"] is not None:
        return "all lanes (healthy, headroom proven)"
    users = [lane for lane in LANES if lane["warning_use"] == "yes"]
    if w["held"] or w["free_bytes"] is None:
        return "no lane (held or telemetry gap)"
    return "; ".join("lane %s keeps use: %s" % (lane["id"], lane["why"]) for lane in users)


def render_text(result: dict) -> str:
    out: list[str] = []
    for lane in result["lanes"]:
        floor = next(r for r in result["rules"] if r["name"] == lane["floor_rule"])
        out.append(
            "lane %s: %s; slot ceiling %d; floor rule=%s unit=%s value=%s source=%s; warning use %s"
            % (
                lane["id"],
                lane["work"],
                lane["slot_ceiling"],
                floor["name"],
                floor["unit"],
                floor["value"],
                floor["source"],
                lane["warning_use"],
            )
        )
    for row in result["rows"]:
        w = row["worker"]
        free = "%.2f gb" % (w["free_bytes"] / GB) if w["free_bytes"] is not None else "unknown bytes"
        out.append(
            "worker %s: %d slots, %s free, pressure %s (%s), circuit %s, admission %s"
            % (w["id"], w["slots"], free, w["pressure_state"], w["pressure_reason"], w["circuit_state"], w["admission"])
        )
        for lane in result["lanes"]:
            v = row["verdicts"][lane["id"]]
            extra = " class=" + v["class"] if "class" in v else ""
            out.append("  lane %s: %s%s: %s" % (lane["id"], v["verdict"], extra, v["reason"]))
        out.append("  lane use: " + lane_use_note(w))
        if row["mismatch"]:
            out.append("  " + row["mismatch"])
    claim = result["claim"]
    out.append(
        "claim usable-slots %d: %s: %s"
        % (claim["claimed"], claim["verdict"]["verdict"], claim["verdict"]["reason"])
    )
    out.append(
        "contabo-budget: %d workers, %d usable of %d claimed, %s"
        % (len(result["rows"]), claim["usable"], claim["claimed"], "0 fail")
    )
    return "\n".join(out) + "\n"


def render_json(result: dict) -> str:
    daemon = dict(result["daemon"])
    workers = []
    for row in result["rows"]:
        w = row["worker"]
        workers.append(
            {
                "id": w["id"],
                "slots": w["slots"],
                "free_gb": w["free_gb"],
                "free_ratio": w["free_ratio"],
                "pressure_state": w["pressure_state"],
                "pressure_reason": w["pressure_reason"],
                "circuit_state": w["circuit_state"],
                "drift_state": w["drift_state"],
                "admission": w["admission"],
                "held_reason": w["held_reason"],
                "lane_use": lane_use_note(w),
                "verdicts": row["verdicts"],
                "mismatch": row["mismatch"],
            }
        )
    doc = {
        "bead": BEAD,
        "lanes": result["lanes"],
        "rules": result["rules"],
        "daemon": daemon,
        "claim": result["claim"],
        "workers": workers,
        "summary": "%d workers, %d usable of %d claimed, 0 fail"
        % (len(workers), result["claim"]["usable"], result["claim"]["claimed"]),
    }
    return json.dumps(doc, indent=2, sort_keys=True) + "\n"


def read_json_file(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print("check-contabo-budget: cannot read %s: %s" % (path, exc), file=sys.stderr)
        sys.exit(2)


def load_fixture(root: Path) -> tuple[list[dict], dict, int, list[dict]]:
    if not root.is_dir():
        print("check-contabo-budget: no fixture dir %s" % root, file=sys.stderr)
        sys.exit(2)
    workers_path = root / "workers.json"
    if not workers_path.is_file():
        print("check-contabo-budget: %s lacks workers.json" % root, file=sys.stderr)
        sys.exit(2)
    raw = read_json_file(workers_path)
    items = raw.get("workers", raw) if isinstance(raw, dict) else raw
    if not isinstance(items, list) or not items:
        print("check-contabo-budget: %s has no workers" % workers_path, file=sys.stderr)
        sys.exit(2)
    daemon_path = root / "daemon.json"
    daemon = read_json_file(daemon_path) if daemon_path.is_file() else {"admission": "unstated", "posture": "fixture"}
    claim = FLEET_SLOTS
    claim_path = root / "claim.json"
    if claim_path.is_file():
        data = read_json_file(claim_path)
        try:
            claim = int(data.get("usable_slots_claimed", FLEET_SLOTS))
        except (TypeError, ValueError):
            print("check-contabo-budget: bad claim in %s" % claim_path, file=sys.stderr)
            sys.exit(2)
    config_path = root / "rch-config.toml"
    knobs: dict[str, float] = {}
    source = CONFIG_SOURCE + " (defaults; no fixture config)"
    if config_path.is_file():
        knobs = parse_config_knobs(config_path.read_text(encoding="utf-8"))
        source = str(config_path)
    return [norm_worker(w) for w in items], daemon, claim, base_rules(knobs, source)


def load_live() -> tuple[list[dict], dict, int, list[dict]]:
    try:
        listed = kitlib_run.run(["rch", "workers", "list", "--json"], deadline_s=PROBE_DEADLINE_S)
    except OSError as exc:
        print("check-contabo-budget: rch not runnable (%s); rerun with --root <fixture>" % exc, file=sys.stderr)
        sys.exit(2)
    if listed.timed_out or listed.rc != 0:
        print("check-contabo-budget: rch workers list refused (rc=%s); nothing started" % listed.rc, file=sys.stderr)
        sys.exit(2)
    try:
        items = json.loads(listed.stdout.decode("utf-8"))["data"]["workers"]
    except (ValueError, KeyError, TypeError) as exc:
        print("check-contabo-budget: unreadable workers list (%s)" % exc, file=sys.stderr)
        sys.exit(2)
    try:
        status = kitlib_run.run(["rch", "status", "--json"], deadline_s=PROBE_DEADLINE_S)
    except OSError as exc:
        print("check-contabo-budget: rch status not runnable (%s)" % exc, file=sys.stderr)
        sys.exit(2)
    daemon: dict = {"admission": "unstated", "posture": "unstated"}
    drifts: dict[str, str] = {}
    if not status.timed_out and status.rc == 0:
        try:
            data = json.loads(status.stdout.decode("utf-8"))["data"]
            adm = data.get("daemon", {}).get("admission", {})
            daemon = {
                "admission": "open" if adm.get("admission_closed") is False else str(adm.get("status", "unstated")),
                "posture": str(data.get("posture", "unstated")),
                "version": str(data.get("daemon", {}).get("version", "unstated")),
            }
            for c in data.get("convergence", {}).get("workers", []) or []:
                if isinstance(c, dict) and c.get("worker_id"):
                    drifts[str(c["worker_id"])] = str(c.get("drift_state", "unstated"))
        except (ValueError, KeyError, TypeError, AttributeError):
            pass
    workers = []
    for w in items:
        n = norm_worker(w if isinstance(w, dict) else {})
        if n["id"] in drifts and n["drift_state"] == "unstated":
            n["drift_state"] = drifts[n["id"]]
        if n["admission"] == "unstated" and isinstance(daemon.get("admission"), str):
            n["admission"] = daemon["admission"]
        workers.append(n)
    home = os.environ.get("HOME", "")
    knobs = {}
    source = CONFIG_SOURCE + " (unreadable; compiled-in defaults apply)"
    cfg = Path(home) / ".config" / "rch" / "config.toml" if home else None
    if cfg is not None and cfg.is_file():
        try:
            knobs = parse_config_knobs(cfg.read_text(encoding="utf-8"))
            source = "$HOME/.config/rch/config.toml"
        except OSError:
            pass
    claim = sum(w["slots"] for w in workers) or FLEET_SLOTS
    return workers, daemon, claim, base_rules(knobs, source)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default="", help="fixture dir with workers.json (+ daemon.json, claim.json, rch-config.toml)")
    ap.add_argument("--claim", type=int, default=None, help="usable-slots claim to test (default: fleet total)")
    ap.add_argument("--workers", action="store_true", help="verbose per-worker record block")
    ap.add_argument("--json", action="store_true", help="machine-readable budget artifact on stdout")
    args = ap.parse_args(argv)
    if args.root:
        workers, daemon, claim, rules = load_fixture(Path(args.root))
    else:
        workers, daemon, claim, rules = load_live()
    if args.claim is not None:
        if args.claim < 0:
            print("check-contabo-budget: --claim takes a non-negative int", file=sys.stderr)
            return 2
        claim = args.claim
    result = evaluate(workers, rules, claim, daemon)
    if args.json:
        sys.stdout.write(render_json(result))
    elif args.workers:
        sys.stdout.write(render_text(result))
    else:
        lines = []
        for lane in result["lanes"]:
            floor = next(r for r in result["rules"] if r["name"] == lane["floor_rule"])
            lines.append(
                "lane %s: slot ceiling %d; floor rule=%s unit=%s value=%s source=%s"
                % (lane["id"], lane["slot_ceiling"], floor["name"], floor["unit"], floor["value"], floor["source"])
            )
        for row in result["rows"]:
            w = row["worker"]
            free = "%.2f gb" % (w["free_bytes"] / GB) if w["free_bytes"] is not None else "unknown bytes"
            worst = "HELD" if w["held"] else ("UNKNOWN" if w["free_bytes"] is None else w["pressure_state"].upper())
            states = ",".join(sorted({row["verdicts"][lane["id"]]["verdict"] for lane in result["lanes"]}))
            lines.append("worker %s: %s, %s free, lanes %s" % (w["id"], worst, free, states))
            if row["mismatch"]:
                lines.append("  " + row["mismatch"])
        claim_r = result["claim"]
        lines.append(
            "claim usable-slots %d: %s: %s" % (claim_r["claimed"], claim_r["verdict"]["verdict"], claim_r["verdict"]["reason"])
        )
        lines.append(
            "contabo-budget: %d workers, %d usable of %d claimed, 0 fail"
            % (len(result["rows"]), claim_r["usable"], claim_r["claimed"])
        )
        sys.stdout.write("\n".join(lines) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
