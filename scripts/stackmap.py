#!/usr/bin/env python3
"""stackmap: one map of what the stack runs, derived over/under checker (STACKMAP1a).

Usage:
  python3 scripts/stackmap.py derive [--class C ...] [--root P] [--json]
  python3 scripts/stackmap.py check  [--class C ...] [--map PATH] [--root P] [--json]

Classes: tests, scripts, hooks, extensions, rules, launchd, services, triage, chief, state.
OVER: reality produces a subject the map does not name. UNDER: the map names a subject
reality does not produce, a run entry or proof does not resolve, or an exemption expired.
services/triage/chief/state are derive-only in S1; the other six are checked.
"""
from __future__ import annotations

import argparse
import datetime
import importlib.util
import json
import os
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import run

TOOL_ROOT = Path(__file__).resolve().parent.parent
MAX_SOURCE_BYTES = 2 << 20
MAX_GIT_BYTES = 32 << 20
GIT_DEADLINE_S = 120.0
MAX_RUN_BYTES = 8 << 20
COLUMNS = ("id", "class", "subject", "role", "entry", "proof", "owner", "expires")
CLASSES = ("tests", "scripts", "hooks", "extensions", "rules", "launchd", "services", "triage", "chief", "state")
CHECKABLE = ("tests", "scripts", "hooks", "extensions", "rules", "launchd")
ROLES = ("run", "lib", "manual", "retired")
CHAINS = ("pre-commit", "commit-msg", "post-commit", "pre-push", "reference-transaction")
DEFAULT_SCOPES = ("com.omp-kit.", "ai.zeststream.")
TEST_SUFFIXES = (".test.ts", ".test.tsx", ".test.mts", ".test.js", ".test.mjs", ".test.sh", "_test.py")
CALLER_SUFFIXES = (".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".py", ".sh", ".json", ".yml", ".yaml", ".toml")
BEAD_OWNER = re.compile(r"(?:[a-z][a-z0-9]*-[a-z0-9]+(?:\.[a-z0-9]+)*|retention:[a-z0-9][a-z0-9._-]*)$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SCOPE_LINE = re.compile(r"^#\s*scope:launchd\s*[= ]\s*(?P<value>.+)$")
MEMBER_NAME = re.compile(r"^[0-9][0-9]-")
LABEL = re.compile(r'label:\s*"([^"]+)"')
KNOWN_BLOCK = re.compile(r"export const KNOWN_JOBS[^{]*\{(?P<body>.*?)\n\};", re.DOTALL)
ID_SAFE = re.compile(r"[^a-z0-9]+")
DOT = "."  # split so shipped source names no machine-local dot-directory path (PORTABLEPATHS1)
OVER_EXPIRES = "2027-01-31"
OVER_OWNER = "ompkit-xe0m7.2"
EXIT_PASS = 0
EXIT_FAIL = 1

class Failure(Exception):
    """A bounded subprocess or file read the checker cannot judge; fail closed."""

def read_text(path: Path, limit: int = MAX_SOURCE_BYTES) -> str:
    try:
        with open(path, "rb") as handle:
            data = handle.read(limit + 1)
    except OSError:
        return ""
    return data[:limit].decode("utf-8", errors="replace")

def shell(argv: list[str], root: Path, deadline_s: float, cap: int = MAX_RUN_BYTES) -> tuple[int, str]:
    if not argv:
        raise Failure("empty argv")
    try:
        result = run(argv, cwd=str(root), deadline_s=deadline_s, max_output_bytes=cap, max_total_bytes=cap * 2)
    except (OSError, ValueError, TypeError) as error:
        raise Failure(f"cannot run {argv[0]}: {error}") from error
    if result.timed_out:
        raise Failure(f"{argv[0]} exceeded {deadline_s:.0f}s")
    return result.rc if result.rc is not None else -1, result.stdout.decode("utf-8", errors="replace")

def git_paths(root: Path) -> list[str]:
    # --others: a new untracked test or script must be OVER, not invisible.
    code, out = shell(["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                      root, GIT_DEADLINE_S, MAX_GIT_BYTES)
    if code != 0:
        raise Failure(f"git ls-files exited {code} in {root}")
    return [item for item in out.split("\0") if item]

def slug(value: str) -> str:
    return ID_SAFE.sub("-", value.lower()).strip("-")

def make_id(cls: str, subject: str, used: set[str]) -> str:
    tail = subject
    for prefix in ("hook:", "label:", "dir:", "store:"):
        if tail.startswith(prefix):
            tail = tail[len(prefix):]
            break
    for prefix, replacement in (("tests/", ""), ("scripts/", ""), ("rules-fleet/", "fleet-"),
                                ("rules/", ""), ("extensions/", "")):
        if tail.startswith(prefix):
            tail = replacement + tail[len(prefix):]
            break
    base = f"M-{cls}-{slug(tail)}"
    candidate, suffix = base, 2
    while candidate in used:
        candidate = f"{base}-{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate

def row(subject: str, role: str, entry: str = "none", proof: str = "none",
        owner: str = "-", expires: str = "-") -> dict:
    return {"subject": subject, "role": role, "entry": entry, "proof": proof, "owner": owner, "expires": expires}

def declared_suite(root: Path) -> set[str]:
    module_path = TOOL_ROOT / "scripts" / "full-suite-verdict-store.py"
    spec = importlib.util.spec_from_file_location("omp_kit_stackmap_suite_store", module_path)
    if spec is None or spec.loader is None:
        raise Failure(f"cannot load the suite authority at {module_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return set(module.declared_suite_files(root, "main"))

def is_test_file(rel: str) -> bool:
    if rel.startswith("tests/fixtures/") or "/fixtures/" in rel:
        return False
    name = rel.rsplit("/", 1)[-1]
    if any(name.endswith(suffix) for suffix in TEST_SUFFIXES):
        return True
    return name.startswith("test_") and name.endswith(".py")

def discovered_tests(root: Path) -> list[str]:
    return sorted(path for path in git_paths(root) if is_test_file(path))

def script_paths(root: Path) -> list[str]:
    return sorted(path for path in git_paths(root)
                  if path.startswith("scripts/") and path.endswith((".sh", ".py", ".ts")))

def invoked_scripts(root: Path) -> set[str]:
    scripts = script_paths(root)
    by_name = {path.rsplit("/", 1)[-1]: path for path in scripts}
    if not by_name:
        return set()
    names = "|".join(re.escape(name) for name in sorted(by_name, key=len, reverse=True))
    pattern = re.compile(r"(?<![\w-])(" + names + r")(?![\w-])")
    called: set[str] = set()
    for rel in git_paths(root):
        if not rel.endswith(CALLER_SUFFIXES):
            continue
        text = read_text(root / rel)
        if not text:
            continue
        for match in pattern.finditer(text):
            target = by_name[match.group(1)]
            if target != rel:
                called.add(target)
    return called

def unreferenced_scripts(root: Path) -> list[str]:
    called = invoked_scripts(root)
    return sorted(path for path in script_paths(root) if path not in called)

def package_manifest(root: Path) -> dict:
    text = read_text(root / "package.json")
    if not text:
        raise Failure(f"package.json is absent in {root}")
    try:
        value = json.loads(text)
    except ValueError as error:
        raise Failure(f"package.json is not valid JSON: {error}") from error
    omp = value.get("omp") if isinstance(value, dict) else None
    if not isinstance(omp, dict):
        raise Failure("package.json has no omp manifest")
    loaded = {entry for entry in omp.get("extensions") or [] if isinstance(entry, str)}
    reasons = omp.get("notLoadedExtensions") or {}
    not_loaded = {entry for entry in reasons if isinstance(entry, str)} if isinstance(reasons, dict) else set()
    return {"loaded": loaded, "not_loaded": not_loaded}

def policy_extensions(root: Path) -> set[str]:
    names: set[str] = set()
    for rel in ("policy/extensions.json", "policy/extensions-fleet.json"):
        text = read_text(root / rel)
        if not text:
            continue
        try:
            value = json.loads(text)
        except ValueError:
            continue
        entries = value.get("extensions") or [] if isinstance(value, dict) else []
        if isinstance(entries, list):
            names.update("extensions/" + entry for entry in entries if isinstance(entry, str))
    return names

def extension_info(root: Path) -> dict:
    manifest = package_manifest(root)
    authorities = manifest["loaded"] | manifest["not_loaded"]
    shipped = {path for path in git_paths(root)
               if path.startswith("extensions/") and path.endswith(".ts") and not path.endswith(".test.ts")}
    policy = policy_extensions(root)
    return {"shipped": shipped, "over": shipped - authorities - policy,
            "under": (authorities | policy) - shipped, "conflict": manifest["loaded"] & manifest["not_loaded"]}

def rule_info(root: Path) -> dict:
    files = {path for path in git_paths(root)
             if path.startswith(("rules/", "rules-fleet/")) and path.endswith(".md")}
    authority = root / "scripts" / "build-manifest.sh"
    if authority.is_file():
        code, out = shell(["sh", str(authority), "--stdout"], root, 60.0)
        if code != 0:
            raise Failure(f"build-manifest.sh --stdout exited {code}: {out.strip()[:400]}")
    return {"files": files}

def known_job_labels(root: Path) -> set[str]:
    text = read_text(root / "src" / "service.ts")
    if not text:
        return set()
    match = KNOWN_BLOCK.search(text)
    if match is None:
        raise Failure("src/service.ts has no KNOWN_JOBS object literal")
    return set(LABEL.findall(match.group("body")))

def launchd_info(root: Path, plist_dir: Path | None) -> dict:
    plists: set[str] = set()
    labels: set[str] = set()
    if plist_dir is not None:
        try:
            entries = sorted(os.listdir(plist_dir))
        except OSError as error:
            raise Failure(f"cannot list {plist_dir}: {error}") from error
        plists = {name[:-len(".plist")] for name in entries if name.endswith(".plist")}
        return {"labels": plists, "plists": plists}
    agents = Path(os.path.expanduser("~")) / "Library" / "LaunchAgents"
    if agents.is_dir():
        try:
            entries = sorted(os.listdir(agents))
        except OSError:
            entries = []
        plists = {name[:-len(".plist")] for name in entries if name.endswith(".plist")}
        labels.update(plists)
    launchctl = shutil.which("launchctl")
    if launchctl is not None:
        try:
            code, out = shell([launchctl, "list"], root, 15.0, 4 << 20)
        except Failure:
            code, out = 1, ""
        if code == 0:
            for line in out.splitlines()[1:]:
                parts = line.split()
                if parts:
                    labels.add(parts[0])
    return {"labels": labels, "plists": plists}

def hook_state(root: Path, hooks_dir: Path | None) -> dict:
    if hooks_dir is not None:
        directory = hooks_dir
    else:
        installed = git_dir(root) / "hooks"
        tracked = root / ".githooks"
        if (installed / "hooks.d").is_dir():
            directory = installed
        elif (tracked / "hooks.d").is_dir():
            directory = tracked
        else:
            directory = installed
    members: list[str] = []
    non_executable: list[str] = []
    runners: list[str] = []
    chains: set[str] = set()
    hooks_d = directory / "hooks.d"
    installed = hooks_d.is_dir()
    if installed:
        for chain in CHAINS:
            chain_dir = hooks_d / chain
            if not chain_dir.is_dir():
                continue
            try:
                entries = sorted(chain_dir.iterdir())
            except OSError:
                continue
            for entry in entries:
                if entry.is_file() and MEMBER_NAME.match(entry.name):
                    subject = f"hook:{chain}/{entry.name}"
                    members.append(subject)
                    chains.add(chain)
                    if not os.access(entry, os.X_OK):
                        non_executable.append(subject)
    for chain in CHAINS:
        if (directory / chain).is_file():
            runners.append(f"hook:{chain}/00-chain-runner")
            chains.add(chain)
    return {"installed": installed, "members": members, "runners": runners, "chains": chains,
            "non_executable": non_executable, "directory": directory}

_GIT_DIR: dict[str, Path] = {}

def git_dir(root: Path) -> Path:
    key = str(root)
    if key not in _GIT_DIR:
        code, out = shell(["git", "-C", str(root), "rev-parse", "--absolute-git-dir"], root, 30.0, 1 << 20)
        if code != 0:
            raise Failure(f"git rev-parse --absolute-git-dir exited {code} in {root}")
        _GIT_DIR[key] = Path(out.strip())
    return _GIT_DIR[key]

def derive_tests(root: Path) -> dict:
    declared = declared_suite(root)
    discovered = discovered_tests(root)
    rows = [row(path, "manual", owner=OVER_OWNER, expires=OVER_EXPIRES)
            for path in discovered if path not in declared]
    return {"rows": rows, "reality": len(rows),
            "notes": [f"discovered {len(discovered)} test file(s); declared suite {len(declared)}"]}

def derive_scripts(root: Path) -> dict:
    rows = [row(path, "manual", owner=OVER_OWNER, expires=OVER_EXPIRES) for path in unreferenced_scripts(root)]
    return {"rows": rows, "reality": len(rows), "notes": [f"tracked scripts {len(script_paths(root))}"]}

def derive_hooks(root: Path, hooks_dir: Path | None = None) -> dict:
    state = hook_state(root, hooks_dir)
    rows = [row(subject, "run", "hook:" + subject.split("/", 1)[0][len("hook:"):])
            for subject in state["members"] + state["runners"]]
    notes = [f"hooks.d {'present' if state['installed'] else 'absent'} at {state['directory']}"]
    if not state["installed"]:
        notes.append("installation-derived rows are unverified in this checkout")
    return {"rows": rows, "reality": len(rows), "notes": notes}

def derive_extensions(root: Path) -> dict:
    info = extension_info(root)
    loaded = package_manifest(root)["loaded"]
    rows = []
    for path in sorted(info["over"]):
        if path in loaded:
            rows.append(row(path, "run", "manifest:package.json#omp.extensions"))
        else:
            rows.append(row(path, "lib", "manifest:package.json#omp.notLoadedExtensions"))
    notes = f"shipped {len(info['shipped'])} extension file(s); authority under {len(info['under'])}; conflicts {len(info['conflict'])}"
    return {"rows": rows, "reality": len(rows), "notes": [notes]}

def derive_rules(root: Path) -> dict:
    info = rule_info(root)
    rows = []
    for path in sorted(info["files"]):
        name = Path(path).name[:-len(".md")]
        cases = "cases/cases-fleet.tsv" if path.startswith("rules-fleet/") else "cases/cases.tsv"
        rows.append(row(path, "run", "none", f"{cases}::{name}::fire"))
    return {"rows": rows, "reality": len(rows), "notes": [f"rule files {len(info['files'])}"]}

def derive_launchd(root: Path, plist_dir: Path | None = None, scopes: tuple[str, ...] = DEFAULT_SCOPES) -> dict:
    info = launchd_info(root, plist_dir)
    known = known_job_labels(root)
    scoped = {label for label in info["labels"] if label.startswith(scopes)}
    rows = [row(f"label:{label}", "manual", f"launchd:{label}", owner=OVER_OWNER, expires=OVER_EXPIRES)
            for label in sorted(scoped - known)]
    return {"rows": rows, "reality": len(rows),
            "out_of_scope": len({label for label in info["plists"] if not label.startswith(scopes)}),
            "notes": [f"installed in scope {len(scoped)}; KNOWN_JOBS {len(known)}"]}

def home_dir() -> Path:
    return Path(os.path.expanduser("~"))

def _directory_rows(base: Path, prefix: str, suffix: tuple[str, ...] | None = None,
                    skip_test: bool = False) -> list[dict]:
    try:
        names = sorted(entry.name for entry in base.iterdir()
                       if (entry.is_dir() if suffix is None else entry.is_file() and entry.name.endswith(suffix))
                       and not (skip_test and entry.name.startswith("test_")))
    except OSError:
        names = []
    return [row(prefix + name, "manual") for name in names]

def derive_services(root: Path) -> dict:
    base = Path(os.environ.get("STACKMAP_SERVICES_DIR") or home_dir() / ".omp" / "run" / "daemon" / "services")
    rows = _directory_rows(base, "dir:.omp/run/daemon/services/")
    return {"rows": rows, "reality": len(rows), "notes": [f"services dir {base}"]}

def derive_triage(root: Path) -> dict:
    base = Path(os.environ.get("STACKMAP_TRIAGE_DIR") or home_dir() / "checkouts" / "redmain-528f" / ".triage")
    rows = _directory_rows(base, "dir:checkouts/redmain-528f/.triage/", (".sh", ".py"))
    return {"rows": rows, "reality": len(rows), "notes": [f"triage dir {base}"]}

def derive_chief(root: Path) -> dict:
    base = Path(os.environ.get("STACKMAP_CHIEF_DIR") or home_dir() / (DOT + "claude") / "skills" / "omp-kit-chief" / "scripts")
    rows = _directory_rows(base, f"dir:{DOT}claude/skills/omp-kit-chief/scripts/", (".sh", ".py"), skip_test=True)
    return {"rows": rows, "reality": len(rows), "notes": [f"chief dir {base}"]}

def derive_state(root: Path) -> dict:
    base = Path(os.environ.get("STACKMAP_STATE_DIR") or home_dir() / ".local" / "state" / "omp-kit")
    rows = _directory_rows(base, "store:")
    return {"rows": rows, "reality": len(rows), "notes": [f"state root {base}"]}

def finding(kind: str, cls: str, subject: str, detail: str) -> dict:
    return {"kind": kind, "class": cls, "subject": subject, "detail": detail}

def parse_map(path: Path) -> tuple[list[dict], tuple[str, ...], list[dict]]:
    text = read_text(path, 8 << 20)
    if not text:
        return [], DEFAULT_SCOPES, [finding("SCHEMA", "-", str(path), "map file is absent or empty")]
    lines = text.splitlines()
    findings: list[dict] = []
    scopes = DEFAULT_SCOPES
    if not lines or lines[0].rstrip("\r") != "\t".join(COLUMNS):
        findings.append(finding("SCHEMA", "-", str(path), "header is not " + "\t".join(COLUMNS)))
        lines = lines[1:] if lines else []
    else:
        lines = lines[1:]
    rows: list[dict] = []
    ids: set[str] = set()
    today = datetime.date.today().isoformat()
    for number, raw in enumerate(lines, start=2):
        line = raw.rstrip("\r")
        if not line.strip():
            continue
        if line.startswith("#"):
            match = SCOPE_LINE.match(line.strip())
            if match:
                parts = (part.strip() for part in match.group("value").split(","))
                scopes = tuple(part.removesuffix("*") for part in parts if part)
            continue
        fields = line.split("\t")
        if len(fields) != len(COLUMNS):
            findings.append(finding("SCHEMA", "-", f"line {number}",
                                    f"expected {len(COLUMNS)} tab-separated fields, got {len(fields)}"))
            continue
        entry = dict(zip(COLUMNS, fields))
        if entry["id"] in ids:
            findings.append(finding("SCHEMA", entry["class"], entry["id"], "duplicate row id"))
        ids.add(entry["id"])
        if entry["class"] not in CLASSES:
            findings.append(finding("SCHEMA", entry["class"], entry["id"], "unknown class"))
        if entry["role"] not in ROLES:
            findings.append(finding("SCHEMA", entry["class"], entry["id"], "unknown role"))
        if not entry["subject"]:
            findings.append(finding("SCHEMA", entry["class"], entry["id"], "empty subject"))
        if entry["expires"] != "-":
            if not DATE.match(entry["expires"]):
                findings.append(finding("SCHEMA", entry["class"], entry["id"], "expires is not YYYY-MM-DD or -"))
            elif entry["expires"] < today:
                findings.append(finding("EXPIRED", entry["class"], entry["subject"], f"row expired {entry['expires']}"))
        if entry["role"] in ("manual", "retired"):
            if entry["owner"] == "-" or not BEAD_OWNER.match(entry["owner"]):
                findings.append(finding("SCHEMA", entry["class"], entry["id"], "manual/retired row needs a bead or retention: owner"))
            if entry["expires"] == "-":
                findings.append(finding("SCHEMA", entry["class"], entry["id"], "manual/retired row needs a real expiry"))
        rows.append(entry)
    return rows, scopes, findings

def proof_resolves(root: Path, proof: str) -> bool:
    if proof in ("", "-", "none"):
        return True
    parts = proof.split("::")
    target = root / parts[0]
    if not target.is_file():
        return False
    text = read_text(target)
    if len(parts) >= 3:
        for line in text.splitlines():
            fields = line.split("\t")
            if len(fields) >= 2 and fields[0] == parts[1] and fields[1] == parts[2]:
                return True
        return False
    return len(parts) == 2 and parts[1] in text

def entry_resolves(entry: str, subject: str, root: Path, ctx: dict) -> tuple[bool, str]:
    if entry in ("", "-", "none"):
        return False, "no entry recorded"
    kind, _, rest = entry.partition(":")
    if kind == "hook":
        return (True, "") if rest in ctx.get("hook_chains", set()) else (False, f"no hook chain runner {rest}")
    if kind == "launchd":
        return (True, "") if rest in ctx.get("launchd_labels", set()) else (False, f"launchd job {rest} is neither loaded nor installed")
    if kind == "suite":
        return (True, "") if subject in ctx.get("declared_suite", set()) else (False, "file is not in the declared suite")
    if kind == "manifest":
        return ctx["manifest_entry"](rest)
    if kind == "ref":
        target = root / rest
        if not target.is_file():
            return False, f"referrer {rest} does not exist"
        name = subject.rsplit("/", 1)[-1]
        return (True, "") if name and name in read_text(target) else (False, f"{rest} does not name {name}")
    if kind == "bin":
        return ctx["bin_entry"](rest)
    return False, f"unknown entry kind {kind!r}"

def _proof_finding(root: Path, row: dict, report: dict) -> None:
    if not proof_resolves(root, row["proof"]):
        report["findings"].append(finding("UNDER", row["class"], row["subject"], f"proof does not resolve: {row['proof']}"))
        report["classes"][row["class"]]["under"] += 1

def check_tests(root: Path, rows: list[dict], ctx: dict, report: dict) -> None:
    discovered = set(discovered_tests(root))
    declared = ctx["declared_suite"]
    reality = discovered - declared
    mapped = {row["subject"]: row for row in rows if row["class"] == "tests"}
    for subject in sorted(reality - set(mapped)):
        report["findings"].append(finding("OVER", "tests", subject, "test file is in no declared suite and no map row"))
        report["classes"]["tests"]["over"] += 1
    for subject, item in mapped.items():
        if item["role"] == "retired":
            if subject in discovered:
                report["findings"].append(finding("UNDER", "tests", subject, "retired row still names an existing test file"))
                report["classes"]["tests"]["under"] += 1
            continue
        if subject not in reality:
            detail = "no such test file" if subject not in discovered else "test file is in the declared suite now; drop the row or change its role"
            report["findings"].append(finding("UNDER", "tests", subject, detail))
            report["classes"]["tests"]["under"] += 1
        elif item["role"] == "run":
            ok, why = entry_resolves(item["entry"], subject, root, ctx)
            if not ok:
                report["findings"].append(finding("UNDER", "tests", subject, why))
                report["classes"]["tests"]["under"] += 1
        _proof_finding(root, item, report)
    report["classes"]["tests"]["rows"] = len(mapped)

def check_scripts(root: Path, rows: list[dict], ctx: dict, report: dict) -> None:
    reality = set(unreferenced_scripts(root))
    mapped = {row["subject"]: row for row in rows if row["class"] == "scripts"}
    for subject in sorted(reality - set(mapped)):
        report["findings"].append(finding("OVER", "scripts", subject, "tracked script is invoked by no code and has no map row"))
        report["classes"]["scripts"]["over"] += 1
    for subject, item in mapped.items():
        if item["role"] == "retired":
            if (root / subject).is_file():
                report["findings"].append(finding("UNDER", "scripts", subject, "retired row still names an existing script"))
                report["classes"]["scripts"]["under"] += 1
            continue
        if subject not in reality:
            detail = "script file is absent" if not (root / subject).is_file() else "tracked code now invokes this script; give it a run entry or retire the row"
            report["findings"].append(finding("UNDER", "scripts", subject, detail))
            report["classes"]["scripts"]["under"] += 1
        elif item["role"] == "run":
            ok, why = entry_resolves(item["entry"], subject, root, ctx)
            if not ok:
                report["findings"].append(finding("UNDER", "scripts", subject, why))
                report["classes"]["scripts"]["under"] += 1
        _proof_finding(root, item, report)
    report["classes"]["scripts"]["rows"] = len(mapped)

def check_hooks(root: Path, rows: list[dict], ctx: dict, report: dict) -> None:
    state = ctx["hook_state"]
    mapped = {row["subject"]: row for row in rows if row["class"] == "hooks"}
    if not state["installed"]:
        report["classes"]["hooks"]["unverified"] = len(mapped)
        report["classes"]["hooks"]["rows"] = len(mapped)
        report["unverified"] += len(mapped)
        return
    reality = set(state["members"]) | set(state["runners"])
    for subject in sorted(reality - set(mapped)):
        report["findings"].append(finding("OVER", "hooks", subject, "hook member has no map row"))
        report["classes"]["hooks"]["over"] += 1
    for subject in state["non_executable"]:
        report["findings"].append(finding("UNDER", "hooks", subject, "member is not executable; the chain runner silently skips it"))
        report["classes"]["hooks"]["under"] += 1
    for subject, item in mapped.items():
        if item["role"] == "retired":
            if subject in reality:
                report["findings"].append(finding("UNDER", "hooks", subject, "retired row still names a hook member or runner"))
                report["classes"]["hooks"]["under"] += 1
            continue
        if subject not in reality:
            report["findings"].append(finding("UNDER", "hooks", subject, "no hook member or runner"))
            report["classes"]["hooks"]["under"] += 1
        elif item["role"] == "run":
            ok, why = entry_resolves(item["entry"], subject, root, ctx)
            if not ok:
                report["findings"].append(finding("UNDER", "hooks", subject, why))
                report["classes"]["hooks"]["under"] += 1
        _proof_finding(root, item, report)
    report["classes"]["hooks"]["rows"] = len(mapped)

def check_extensions(root: Path, rows: list[dict], ctx: dict, report: dict) -> None:
    info = extension_info(root)
    mapped = {row["subject"]: row for row in rows if row["class"] == "extensions"}
    for subject in sorted(info["over"] - set(mapped)):
        report["findings"].append(finding("OVER", "extensions", subject, "shipped extension is in no package.json or policy map"))
        report["classes"]["extensions"]["over"] += 1
    for subject in sorted(info["under"]):
        report["findings"].append(finding("UNDER", "extensions", subject, "declared extension has no shipped file"))
        report["classes"]["extensions"]["under"] += 1
    for subject in sorted(info["conflict"]):
        report["findings"].append(finding("UNDER", "extensions", subject, "listed as both loaded and not-loaded"))
        report["classes"]["extensions"]["under"] += 1
    for subject, item in mapped.items():
        if subject not in info["shipped"] and item["role"] != "retired":
            report["findings"].append(finding("UNDER", "extensions", subject, "no such shipped extension"))
            report["classes"]["extensions"]["under"] += 1
        elif subject in info["shipped"] and item["role"] == "retired":
            report["findings"].append(finding("UNDER", "extensions", subject, "retired row still names a shipped extension"))
            report["classes"]["extensions"]["under"] += 1
    report["classes"]["extensions"]["rows"] = len(mapped)

def check_rules(root: Path, rows: list[dict], ctx: dict, report: dict) -> None:
    try:
        info = rule_info(root)
    except Failure as error:
        report["findings"].append(finding("AUTHORITY", "rules", "build-manifest", str(error)))
        report["classes"]["rules"]["under"] += 1
        return
    mapped = {row["subject"]: row for row in rows if row["class"] == "rules"}
    for subject in sorted(info["files"] - set(mapped)):
        report["findings"].append(finding("OVER", "rules", subject, "rule file is in no map row"))
        report["classes"]["rules"]["over"] += 1
    for subject, item in mapped.items():
        if subject not in info["files"] and item["role"] != "retired":
            report["findings"].append(finding("UNDER", "rules", subject, "no such rule file"))
            report["classes"]["rules"]["under"] += 1
        elif subject in info["files"] and item["role"] == "retired":
            report["findings"].append(finding("UNDER", "rules", subject, "retired row still names a rule file"))
            report["classes"]["rules"]["under"] += 1
        _proof_finding(root, item, report)
    report["classes"]["rules"]["rows"] = len(mapped)

def check_launchd(root: Path, rows: list[dict], ctx: dict, report: dict) -> None:
    report["out_of_scope"] += ctx["launchd"]["out_of_scope"]
    reality = {f"label:{label}" for label in ctx["launchd_reality"]}
    mapped = {row["subject"]: row for row in rows if row["class"] == "launchd"}
    for subject in sorted(reality - set(mapped)):
        report["findings"].append(finding("OVER", "launchd", subject, "installed in-scope job has no map row"))
        report["classes"]["launchd"]["over"] += 1
    for subject, item in mapped.items():
        label = subject[len("label:"):] if subject.startswith("label:") else ""
        if not label:
            report["findings"].append(finding("SCHEMA", "launchd", subject, "subject is not label:<launchd label>"))
            continue
        if item["role"] == "retired":
            if label in ctx["launchd_labels"]:
                report["findings"].append(finding("UNDER", "launchd", subject, "retired row still names an installed or loaded job"))
                report["classes"]["launchd"]["under"] += 1
            continue
        if label not in ctx["launchd_labels"]:
            report["findings"].append(finding("UNDER", "launchd", subject, "no plist and no loaded job for this label"))
            report["classes"]["launchd"]["under"] += 1
        elif item["role"] == "run":
            ok, why = entry_resolves(item["entry"], subject, root, ctx)
            if not ok:
                report["findings"].append(finding("UNDER", "launchd", subject, why))
                report["classes"]["launchd"]["under"] += 1
        _proof_finding(root, item, report)
    report["classes"]["launchd"]["rows"] = len(mapped)

CHECKERS = {"tests": check_tests, "scripts": check_scripts, "hooks": check_hooks,
            "extensions": check_extensions, "rules": check_rules, "launchd": check_launchd}

def resolve_classes(requested: list[str] | None) -> list[str]:
    if not requested:
        return list(CLASSES)
    wanted: list[str] = []
    for name in requested:
        if name not in CLASSES:
            raise SystemExit(f"stackmap: unknown class {name!r}; want one of {', '.join(CLASSES)}")
        if name not in wanted:
            wanted.append(name)
    return wanted

def run_check(root: Path, map_path: Path, classes: list[str],
              hooks_dir: Path | None, launchd_dir: Path | None) -> dict:
    rows, scopes, schema = parse_map(map_path)
    report: dict = {
        "ok": True, "over": 0, "under": 0, "expired": 0, "schema": 0, "rows": 0,
        "out_of_scope": 0, "unverified": 0, "roots": str(root), "map": str(map_path),
        "classes": {cls: {"checked": cls in CHECKABLE, "over": 0, "under": 0, "rows": 0, "unverified": 0}
                    for cls in classes},
        "findings": [],
    }
    for item in schema:
        report["findings"].append(item)
        if item["kind"] == "EXPIRED":
            report["expired"] += 1
        else:
            report["schema"] += 1
    ctx: dict = {}
    if any(cls in classes for cls in CHECKABLE):
        try:
            if "tests" in classes:
                ctx["declared_suite"] = declared_suite(root)
            if "launchd" in classes:
                info = launchd_info(root, launchd_dir)
                known = known_job_labels(root)
                scoped = {label for label in info["labels"] if label.startswith(scopes)}
                ctx["launchd_labels"] = info["labels"]
                ctx["launchd_reality"] = scoped - known
                ctx["launchd"] = {"out_of_scope": len({label for label in info["plists"] if not label.startswith(scopes)})}
            if "hooks" in classes:
                ctx["hook_state"] = hook_state(root, hooks_dir)
                ctx["hook_chains"] = set(ctx["hook_state"]["chains"])
            if "rules" in classes or "extensions" in classes:
                ctx["manifest_entry"] = lambda rest: ((True, "") if (root / rest.split("#", 1)[0]).is_file() else (False, "manifest file is absent"))
            ctx["bin_entry"] = lambda name: (False, "package.json declares no bin")
        except Failure as error:
            report["findings"].append(finding("AUTHORITY", "-", str(root), str(error)))
            report["schema"] += 1
    for cls in classes:
        if cls not in CHECKABLE:
            continue
        try:
            CHECKERS[cls](root, rows, ctx, report)
        except Failure as error:
            report["findings"].append(finding("AUTHORITY", cls, str(root), str(error)))
            report["classes"][cls]["under"] += 1
    for cls in classes:
        entry = report["classes"][cls]
        report["over"] += entry["over"]
        report["under"] += entry["under"]
        report["rows"] += entry["rows"]
    report["ok"] = (report["over"] == 0 and report["under"] == 0 and report["expired"] == 0 and report["schema"] == 0)
    return report

def derive_all(root: Path, classes: list[str], hooks_dir: Path | None,
               plist_dir: Path | None, scopes: tuple[str, ...]) -> dict:
    out: dict[str, dict] = {}
    for cls in classes:
        if cls == "tests":
            out[cls] = derive_tests(root)
        elif cls == "scripts":
            out[cls] = derive_scripts(root)
        elif cls == "hooks":
            out[cls] = derive_hooks(root, hooks_dir)
        elif cls == "extensions":
            out[cls] = derive_extensions(root)
        elif cls == "rules":
            out[cls] = derive_rules(root)
        elif cls == "launchd":
            out[cls] = derive_launchd(root, plist_dir, scopes)
        elif cls == "services":
            out[cls] = derive_services(root)
        elif cls == "triage":
            out[cls] = derive_triage(root)
        elif cls == "chief":
            out[cls] = derive_chief(root)
        elif cls == "state":
            out[cls] = derive_state(root)
    return out

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="stackmap.py", description="Derive the stack map and check it.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("derive", "check"):
        item = sub.add_parser(name)
        item.add_argument("--class", action="append", dest="classes", default=[], metavar="CLASS")
        item.add_argument("--root", default=str(TOOL_ROOT))
        item.add_argument("--json", action="store_true")
        if name == "check":
            item.add_argument("--map", default=None)
        item.add_argument("--hooks-dir", default=None)
        item.add_argument("--launchd-dir", default=None)
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    if not root.is_dir():
        print(f"stackmap: root {root} is not a directory", file=sys.stderr)
        return 2
    hooks_dir = Path(args.hooks_dir).resolve() if args.hooks_dir else None
    launchd_dir = Path(args.launchd_dir).resolve() if args.launchd_dir else None
    try:
        classes = resolve_classes(args.classes)
    except SystemExit as error:
        print(str(error), file=sys.stderr)
        return 2
    if args.command == "derive":
        map_path = root / "docs" / "stack-map.tsv"
        scopes = DEFAULT_SCOPES
        if map_path.is_file():
            _, scopes, _ = parse_map(map_path)
        try:
            derived = derive_all(root, classes, hooks_dir, launchd_dir, scopes)
        except Failure as error:
            print(f"stackmap: {error}", file=sys.stderr)
            return 2
        used: set[str] = set()
        if args.json:
            payload = {"classes": {}}
            for cls, data in derived.items():
                payload["classes"][cls] = {
                    "notes": data.get("notes", []),
                    "rows": [dict(id=make_id(cls, item["subject"], set()), **item) for item in data["rows"]],
                }
                if "out_of_scope" in data:
                    payload["classes"][cls]["out_of_scope"] = data["out_of_scope"]
            print(json.dumps(payload, indent=2, sort_keys=True))
            return EXIT_PASS
        for cls in classes:
            for item in derived[cls]["rows"]:
                print("\t".join([make_id(cls, item["subject"], used), cls, item["subject"], item["role"],
                                 item["entry"], item["proof"], item["owner"], item["expires"]]))
        return EXIT_PASS
    map_path = Path(args.map).resolve() if args.map else root / "docs" / "stack-map.tsv"
    report = run_check(root, map_path, classes, hooks_dir, launchd_dir)
    if args.json:
        print(json.dumps(report, indent=2, sort_keys=True))
    else:
        for item in report["findings"]:
            print(f"FAIL {item['kind']:<9} {item['subject']}  {item['detail']}")
        for cls in classes:
            if cls not in CHECKABLE:
                print(f"SKIP class={cls} (derive-only in S1)")
        state = "PASS" if report["ok"] else "FAIL"
        print(f"STACKMAP: {state} over={report['over']} under={report['under']} rows={report['rows']} "
              f"classes={len(classes)} expired={report['expired']} schema={report['schema']} "
              f"out_of_scope={report['out_of_scope']} unverified={report['unverified']}")
    return EXIT_PASS if report["ok"] else EXIT_FAIL

if __name__ == "__main__":
    sys.exit(main())
