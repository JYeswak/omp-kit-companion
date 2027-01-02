#!/usr/bin/env python3
"""RELEASEK1: enrolled K-copy evidence validation and required-selection helpers.

Kept beside the verdict store so the historical v3 key shape and validate_record stay unchanged.
The store binds itself as S before calling; helpers forward to the store's canonical Git/runtime code.
"""
from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import sys
from urllib.parse import quote

from pinned_python import default_producer

S = None


def bind(module) -> None:
    global S
    S = module


def checked_run(*args, **kwargs):
    return S.checked_run(*args, **kwargs)


def text_output(*args, **kwargs):
    return S.text_output(*args, **kwargs)


def valid_hex(*args, **kwargs):
    return S.valid_hex(*args, **kwargs)


def declared_suite_files_from_git(*args, **kwargs):
    return S.declared_suite_files_from_git(*args, **kwargs)


def local_required(*args, **kwargs):
    return S.local_required(*args, **kwargs)


def load_metrics(*args, **kwargs):
    return S.load_metrics(*args, **kwargs)


def normalized_identity(*args, **kwargs):
    return S.normalized_identity(*args, **kwargs)


def validate_runtime_environment(*args, **kwargs):
    return S.validate_runtime_environment(*args, **kwargs)


def run(*args, **kwargs):
    return S.run(*args, **kwargs)


K_MIN = 2
K_MAX = 6
K_KEYS = frozenset(("version", "commit", "tree", "parent", "judge", "k", "selection",
                    "explicit_empty", "obligations", "rows"))
K_ROW_KEYS = frozenset(("path", "platform", "copy", "k", "commit", "tree", "origin", "worker",
                        "runtime", "environment", "judge", "rc", "complete", "output_sha256"))

def _git_parent(repo: Path, commit: str) -> str | None:
    result = run(["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", commit + "^1"], deadline_s=10)
    if result.rc != 0:
        return None
    parent = text_output(result.stdout, "commit parent")
    if not valid_hex(parent, (40, 64)):
        raise ValueError("K_EVIDENCE_INCONSISTENT: commit parent is not a full hash")
    return parent


def _main_declared_suite_files(repo: Path, commit: str) -> set[str]:
    """Main-role declared suite files at COMMIT, reduced by the candidate's release tier manifest
    when that tree is tier-aware, matching the producer and record validator."""
    declared = declared_suite_files_from_git(repo, commit, "main")
    if S.tier_aware_git(repo, commit):
        raw_manifest = checked_run(["git", "-C", str(repo), "show", f"{commit}:{S.TIER_MANIFEST}"])
        declared, _digest = S.release_tiers(raw_manifest, declared)
    return declared


def _changed_declared_files(repo: Path, commit: str, parent: str | None) -> list[str]:
    declared = _main_declared_suite_files(repo, commit)
    if parent is None:
        raw = checked_run(["git", "-C", str(repo), "diff-tree", "--root", "--no-commit-id",
                           "--name-only", "-r", "-z", commit])
    else:
        raw = checked_run(["git", "-C", str(repo), "diff", "--name-only", "--no-renames", "-z",
                           parent, commit])
    try:
        changed = {item.decode("utf-8", errors="strict") for item in raw.split(b"\0") if item}
    except UnicodeDecodeError as error:
        raise ValueError("K_EVIDENCE_INCONSISTENT: changed paths are not UTF-8") from error
    return sorted(changed & declared)


def _release_qualification_pending(repo: Path) -> list[dict]:
    common = Path(text_output(checked_run(["git", "-C", str(repo), "rev-parse",
                                           "--path-format=absolute", "--git-common-dir"]),
                              "git common directory")).resolve()
    database = common / "omp-kit" / "release-qualification" / "requests-v1.sqlite3"
    if not database.exists():
        return []
    try:
        connection = sqlite3.connect("file:" + quote(str(database)) + "?mode=ro", uri=True, timeout=5)
        try:
            shas = [row[0] for row in connection.execute(
                "SELECT sha FROM requests WHERE done=0 ORDER BY id")]
        finally:
            connection.close()
    except sqlite3.Error as error:
        raise ValueError("K_EVIDENCE_INCONSISTENT: release qualification queue is unreadable") from error
    obligations = []
    for sha in shas:
        if not isinstance(sha, str) or not valid_hex(sha, (40, 64)):
            raise ValueError("K_EVIDENCE_INCONSISTENT: release qualification request has no full commit")
        parent = _git_parent(repo, sha)
        obligations.append({"commit": sha, "parent": parent,
                            "files": _changed_declared_files(repo, sha, parent)})
    return obligations


def k_requirements(repo: Path, commit: str) -> dict:
    """The exact K-copy selection owed by COMMIT: its changed declared suite files plus every
    pending release-qualification batch obligation. The parent is Git's actual first parent."""
    if not valid_hex(commit, (40, 64)):
        raise ValueError("K_EVIDENCE_INCONSISTENT: candidate commit must be a full hash")
    tree = text_output(checked_run(["git", "-C", str(repo), "rev-parse", commit + "^{tree}"]), "tree")
    if not valid_hex(tree, (40, 64)):
        raise ValueError("K_EVIDENCE_INCONSISTENT: candidate tree is not a full hash")
    parent = _git_parent(repo, commit)
    candidate_files = _changed_declared_files(repo, commit, parent)
    pending = _release_qualification_pending(repo)
    obligations = []
    seen = set()
    for row in pending + ([{"commit": commit, "parent": parent, "files": candidate_files}]
                          if candidate_files else []):
        key = row["commit"]
        if key in seen:
            continue
        seen.add(key)
        obligations.append(row)
    selection = sorted({path for row in obligations for path in row["files"]})
    declared = _main_declared_suite_files(repo, commit)
    local = set(local_required(declared))
    platforms = {path: ("darwin" if path in local else "linux") for path in selection}
    return {"commit": commit, "tree": tree, "parent": parent, "selection": selection,
            "platforms": platforms, "obligations": obligations}


def _k_error(name: str, detail: str) -> ValueError:
    return ValueError(f"K_EVIDENCE_{name}: {detail}")


def add_cli(store, actions, lookup_cmd, pass_cmd) -> None:
    lookup_cmd.add_argument("--parent")
    lookup_cmd.add_argument("--require-k", action="store_true")
    pass_cmd.add_argument("--commit")
    pass_cmd.add_argument("--parent")
    pass_cmd.add_argument("--require-k", action="store_true")
    requirements_cmd = actions.add_parser("k-required")
    store.add_store_options(requirements_cmd)
    requirements_cmd.add_argument("--commit", required=True)


def arg_error(store, args) -> str | None:
    bind(store)
    commit = getattr(args, "commit", None)
    parent = getattr(args, "parent", None)
    if commit is not None and not valid_hex(commit, (40, 64)):
        return "VERDICT_STORE_ERROR: commit must be a full Git commit hash"
    if parent is not None and not valid_hex(parent, (40, 64)):
        return "VERDICT_STORE_ERROR: parent must be a full Git commit hash"
    return None


def checked_lookup(store, entry, repo, commit, parent, tree, role, judge_root, require_k):
    if entry is None:
        return None, ""
    if not require_k:
        return entry, ""
    if commit is None:
        return None, "K_EVIDENCE_INCONSISTENT: enrolled lookup requires the exact candidate commit"
    if parent is not None and not valid_hex(parent, (40, 64)):
        return None, "K_EVIDENCE_INCONSISTENT: parent must be a full Git commit hash"
    bind(store)
    try:
        validate_k_evidence(entry, repo=repo, commit=commit, parent=parent,
                            tree=tree, role=role, judge_root=judge_root)
    except ValueError as error:
        return None, str(error)
    return entry, ""


def lookup_action(store, args, repo, judge_root) -> int:
    bind(store)
    if args.action == "k-required":
        print(json.dumps(k_requirements(repo, args.commit), sort_keys=True))
        return 0
    entry, reason = store.lookup(repo, args.tree, args.role, args.checks, args.runtime,
                                 judge_root=judge_root, cache_dir=args.cache_dir,
                                 suite_root=Path(args.suite_root).resolve() if args.suite_root else None,
                                 commit=args.commit, parent=args.parent,
                                 require_k=bool(args.require_k or args.parent is not None))
    if entry is None:
        print(reason if reason.startswith("K_EVIDENCE_") else "MISS")
        return 1 if reason.startswith("K_EVIDENCE_") else 0
    if entry["verdict"] == "PASS":
        print("PASS")
    else:
        print(f"FAIL {entry['exit_code']}")
    store.report_quarantine(entry)
    return 0


def require_pass_lookup(store, args, repo, judge_root, checks, runtime):
    bind(store)
    commit = getattr(args, "commit", None)
    parent = getattr(args, "parent", None)
    enrolled_k = bool(commit or getattr(args, "require_k", False))
    if enrolled_k and not commit:
        return None, "K_EVIDENCE_INCONSISTENT: enrolled require-pass requires the exact candidate commit"
    return store.lookup(repo, args.tree, args.role, checks, runtime,
                        judge_root=judge_root, cache_dir=args.cache_dir,
                        suite_root=Path(args.suite_root).expanduser().resolve(),
                        commit=commit, parent=parent, require_k=enrolled_k)


def validate_k_evidence(entry: dict, *, repo: Path, commit: str, parent: str | None,
                        tree: str, role: str, judge_root: Path) -> None:
    """Enrolled reader check for the K-copy evidence in an exact main-role v3 PASS record.
    Refuses missing, mismatched, inconsistent, RED, duplicated, incomplete and batched-away proof."""
    if role != "main":
        raise _k_error("INCONSISTENT", "K evidence is defined for the main role only")
    evidence = entry.get("evidence")
    if not isinstance(evidence, dict):
        raise _k_error("MISSING", "record has no evidence")
    k = evidence.get("k")
    if k is None:
        raise _k_error("MISSING", "record carries no authenticated K evidence")
    if not isinstance(k, dict) or set(k) != K_KEYS or k.get("version") != 1:
        raise _k_error("INCONSISTENT", "K evidence has invalid keys or version")
    if not valid_hex(commit, (40, 64)):
        raise _k_error("INCONSISTENT", "candidate commit must be a full hash")
    actual_parent = _git_parent(repo, commit)
    if parent is not None and parent != actual_parent:
        raise _k_error("MISMATCHED", f"caller parent {parent} differs from Git parent {actual_parent}")
    if k.get("commit") != commit or k.get("tree") != tree or k.get("parent") != actual_parent:
        raise _k_error("MISMATCHED", "K evidence does not bind this candidate commit/tree/actual parent")
    if k.get("judge") != entry.get("judge"):
        raise _k_error("MISMATCHED", "K evidence does not bind this record's trusted judge")
    declared_k = k.get("k")
    if (not isinstance(declared_k, int) or isinstance(declared_k, bool)
            or not K_MIN <= declared_k <= K_MAX):
        raise _k_error("INCONSISTENT", f"declared K must be an integer in {K_MIN}..{K_MAX}")
    selection = k.get("selection")
    if (not isinstance(selection, list) or not all(isinstance(item, str) and item for item in selection)):
        raise _k_error("INCONSISTENT", "selection is not a path list")
    if len(set(selection)) != len(selection):
        raise _k_error("DUPLICATED", "selection repeats a path")
    pending = _release_qualification_pending(repo)
    obligations = k.get("obligations")
    if not isinstance(obligations, list):
        raise _k_error("INCONSISTENT", "obligations must be a list")
    obligation_commits = set()
    obligation_files: set[str] = set()
    for row in obligations:
        if (not isinstance(row, dict) or set(row) != {"commit", "parent", "files"}
                or not valid_hex(row.get("commit"), (40, 64))
                or (row.get("parent") is not None and not valid_hex(row.get("parent"), (40, 64)))
                or not isinstance(row.get("files"), list)
                or not all(isinstance(item, str) and item for item in row["files"])
                or len(set(row["files"])) != len(row["files"])):
            raise _k_error("INCONSISTENT", "malformed K obligation row")
        actual = _git_parent(repo, row["commit"])
        if actual != row["parent"]:
            raise _k_error("MISMATCHED", f"obligation {row['commit']} names another parent")
        if row["files"] != _changed_declared_files(repo, row["commit"], actual):
            raise _k_error("INCONSISTENT", f"obligation {row['commit']} files differ from Git")
        ancestor = run(["git", "-C", str(repo), "merge-base", "--is-ancestor", row["commit"], commit],
                       deadline_s=10)
        if ancestor.rc != 0 and row["commit"] != commit:
            raise _k_error("MISMATCHED", f"obligation {row['commit']} is not on this candidate's history")
        if row["commit"] in obligation_commits:
            raise _k_error("DUPLICATED", f"obligation {row['commit']} is repeated")
        obligation_commits.add(row["commit"])
        obligation_files.update(row["files"])
    pending_by_commit = {row["commit"]: row for row in pending}
    for sha, row in pending_by_commit.items():
        if sha not in obligation_commits:
            raise _k_error("BATCHED_AWAY", f"pending batch obligation {sha} was dropped")
        recorded = next(item for item in obligations if item["commit"] == sha)
        missing = sorted(set(row["files"]) - set(recorded["files"]))
        if missing:
            raise _k_error("BATCHED_AWAY", f"pending batch obligation {sha} dropped {', '.join(missing)}")
    expected_files = set(_changed_declared_files(repo, commit, actual_parent)) | obligation_files
    selected = set(selection)
    for row in pending_by_commit.values():
        missing = sorted(set(row["files"]) - selected)
        if missing:
            raise _k_error("BATCHED_AWAY", f"pending batch obligation {row['commit']} omitted {', '.join(missing)}")
    missing = sorted(expected_files - selected)
    if missing:
        raise _k_error("INCOMPLETE", "required selection is missing " + ", ".join(missing))
    extra = sorted(selected - expected_files)
    if extra:
        raise _k_error("MISMATCHED", "selection names unrequired files " + ", ".join(extra))
    rows = k.get("rows")
    if not isinstance(rows, list):
        raise _k_error("INCONSISTENT", "platform rows must be a list")
    explicit_empty = k.get("explicit_empty")
    if not expected_files:
        if explicit_empty is not True:
            raise _k_error("INCONSISTENT", "no copies are owed, so an explicit trusted empty selection is required")
        if selection or rows:
            raise _k_error("INCONSISTENT", "explicit empty K evidence carries selection or rows")
        return
    if explicit_empty is not False:
        raise _k_error("INCONSISTENT", "non-empty K evidence must not claim explicit empty")
    if not rows:
        raise _k_error("INCOMPLETE", "K evidence has no authenticated platform rows")
    metrics = load_metrics(judge_root)
    producer = default_producer(metrics.JUDGE_SHA256, metrics.suite_environment())
    local = set(local_required(_main_declared_suite_files(repo, commit)))
    expected_platform = {path: ("darwin" if path in local else "linux") for path in selection}
    seen = set()
    by_path: dict[str, list[dict]] = {path: [] for path in selection}
    for row in rows:
        if not isinstance(row, dict) or set(row) != K_ROW_KEYS:
            raise _k_error("INCONSISTENT", "platform row has invalid keys")
        path = row.get("path")
        if not isinstance(path, str) or path not in expected_platform:
            raise _k_error("MISMATCHED", f"platform row names an unselected path {path!r}")
        platform = row.get("platform")
        if platform not in ("linux", "darwin"):
            raise _k_error("MISMATCHED", f"platform row has an invalid platform {platform!r}")
        if platform != expected_platform[path]:
            raise _k_error("MISMATCHED", f"{path} requires platform {expected_platform[path]}, not {platform}")
        if row.get("commit") != commit or row.get("tree") != tree or row.get("k") != declared_k:
            raise _k_error("MISMATCHED", f"platform row for {path} does not bind this candidate and declared K")
        if row.get("judge") != producer:
            raise _k_error("MISMATCHED", f"platform row for {path} came from another producer")
        runtime = row.get("runtime")
        if not isinstance(runtime, str):
            raise _k_error("INCONSISTENT", f"platform row for {path} has no runtime")
        try:
            normalized_identity("0" * 40, "main", "0" * 64, runtime)
            validate_runtime_environment(row.get("environment"), runtime)
        except ValueError as error:
            raise _k_error("INCONSISTENT", f"platform row for {path} has an invalid runtime: {error}") from error
        want_prefix = "Linux/" if platform == "linux" else "Darwin/"
        if not runtime.startswith(want_prefix):
            raise _k_error("MISMATCHED", f"{path} platform row runtime is not {platform}")
        if platform == "linux":
            if row.get("origin") != "remote" or not isinstance(row.get("worker"), str) or not row.get("worker"):
                raise _k_error("MISMATCHED", f"Linux K copy for {path} is not an authenticated Contabo worker row")
        elif row.get("origin") != "local" or row.get("worker") is not None:
            raise _k_error("MISMATCHED", f"Darwin K copy for {path} is not a local row")
        copy = row.get("copy")
        if not isinstance(copy, int) or isinstance(copy, bool) or not 1 <= copy <= declared_k:
            raise _k_error("INCONSISTENT", f"platform row for {path} has an invalid copy index")
        identity = (path, platform, copy)
        if identity in seen:
            raise _k_error("DUPLICATED", f"duplicate K row for {path} platform={platform} copy={copy}")
        seen.add(identity)
        complete = row.get("complete")
        if complete is not True:
            raise _k_error("INCOMPLETE", f"K copy {copy} for {path} is incomplete")
        if not valid_hex(row.get("output_sha256"), (64,)):
            raise _k_error("INCONSISTENT", f"K copy {copy} for {path} has no authenticated output digest")
        rc = row.get("rc")
        if not isinstance(rc, int) or isinstance(rc, bool):
            raise _k_error("INCONSISTENT", f"K copy {copy} for {path} has no exit code")
        if rc != 0:
            raise _k_error("RED", f"K copy {copy} for {path} failed with rc={rc}")
        by_path[path].append(row)
    for path, expected in expected_platform.items():
        copies = sorted(row["copy"] for row in by_path[path] if row["platform"] == expected)
        if copies != list(range(1, declared_k + 1)):
            raise _k_error("INCOMPLETE",
                           f"{path} has {len(copies)} of {declared_k} authenticated {expected} K copies")
        if len(by_path[path]) != declared_k:
            raise _k_error("DUPLICATED", f"{path} carries rows for another platform")

