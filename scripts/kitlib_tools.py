#!/usr/bin/env python3
"""kitlib tool catalog: the Python half of the shared probeable inventory.

Reads the same `scripts/kitlib-tools.tsv` as `src/tool-catalog.ts`; one row per
tool, with profiles, kind, job, skill, a bounded probe and an install hint.
The catalog never installs anything and never runs a command beyond the
declared probe. Missing and unknown stay visible.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import stat
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kitlib_run  # noqa: E402

COLUMNS = ("name", "profiles", "kind", "job", "skill", "probe", "install")
KINDS = {"cli", "builtin", "omp", "mcp", "library"}
NAME = re.compile(r"^[a-z0-9][a-z0-9+._-]*$")
RETIRED = {"cass"}
PROBE_DEADLINE_S = 5
PROBE_MAX_BYTES = 4096


class ToolCatalogError(RuntimeError):
    """A malformed, duplicate or unreadable catalog row; nothing was probed."""

    def __init__(self, code: str, message: str, line: int | None = None):
        super().__init__(message)
        self.code = code
        self.line = line


def default_catalog_path() -> Path:
    override = os.environ.get("OMP_KIT_TOOL_CATALOG", "")
    if override:
        return Path(override).expanduser().resolve()
    return Path(__file__).resolve().parent / "kitlib-tools.tsv"


def parse_catalog(text: str) -> list[dict]:
    """Parse the tab-separated catalog. Malformed rows, duplicates and unknown kinds refuse by line."""
    header: tuple[str, ...] | None = None
    seen: set[str] = set()
    tools: list[dict] = []
    for index, raw in enumerate(text.splitlines(), start=1):
        if raw.strip() == "" or raw.lstrip().startswith("#"):
            continue
        fields = raw.split("\t")
        if header is None:
            header = tuple(fields)
            if header != COLUMNS:
                raise ToolCatalogError("BAD_HEADER", f"catalog header must be {', '.join(COLUMNS)}", index)
            continue
        if len(fields) != len(COLUMNS):
            raise ToolCatalogError("BAD_ROW", f"expected {len(COLUMNS)} tab-separated fields, got {len(fields)}", index)
        name, profiles_text, kind, job, skill, probe, install = (field.strip() for field in fields)
        if not NAME.fullmatch(name):
            raise ToolCatalogError("BAD_NAME", f"invalid tool name {name!r}", index)
        if name in RETIRED:
            raise ToolCatalogError("RETIRED_TOOL", f"retired tool {name}; name its replacement instead", index)
        if name in seen:
            raise ToolCatalogError("DUPLICATE_NAME", f"duplicate tool {name}", index)
        if kind not in KINDS:
            raise ToolCatalogError("BAD_KIND", f"unknown kind {kind!r}", index)
        profiles = [profile.strip() for profile in profiles_text.split(",") if profile.strip()]
        if not profiles:
            raise ToolCatalogError("BAD_PROFILES", f"tool {name} has no profile", index)
        if not job or not install:
            raise ToolCatalogError("BAD_ROW", f"tool {name} needs a job and an install hint", index)
        seen.add(name)
        tools.append({
            "name": name, "profiles": profiles, "kind": kind, "job": job,
            "skill": skill or "-", "probe": probe or "none", "install": install, "line": index,
        })
    if header is None:
        raise ToolCatalogError("EMPTY", "catalog has no header")
    return tools


def load_catalog(path: Path | None = None) -> list[dict]:
    target = Path(path) if path is not None else default_catalog_path()
    try:
        text = target.read_text("utf-8")
    except OSError as error:
        raise ToolCatalogError("UNREADABLE", f"cannot read catalog {target}: {error}") from error
    return parse_catalog(text)


def _probe(spec: dict, env: dict) -> dict:
    base = dict(spec, status="unknown", path=None, version=None, reason="")
    if spec["kind"] == "omp":
        base.update(status="available", reason="OMP builtin; provided by the harness")
        return base
    if spec["kind"] in ("mcp", "library") or spec["probe"] == "manual":
        base["reason"] = f"{spec['kind']} or manual probe; load the skill to confirm availability"
        return base
    path = shutil.which(spec["name"], path=env.get("PATH", ""))
    if path is None:
        base.update(status="missing", reason="not found on PATH")
        return base
    base["path"] = path
    if spec["probe"] == "none":
        base.update(status="available", reason="present; no probe requested")
        return base
    args = spec["probe"].split()
    try:
        result = kitlib_run.run([path, *args], deadline_s=PROBE_DEADLINE_S,
                                max_output_bytes=PROBE_MAX_BYTES, env=env)
    except (OSError, ValueError) as error:
        base["reason"] = f"probe failed: {error}"
        return base
    text = result.stdout.decode("utf-8", "replace").strip().splitlines()
    first = text[0].strip() if text else ""
    if result.rc == 0 and first:
        base.update(status="available", version=first, reason=f"probe {spec['probe']} rc 0")
        return base
    base["reason"] = f"probe {spec['probe']} rc {result.rc}{' (timed out)' if result.timed_out else ''}{': ' + first[:120] if first else ''}"
    return base



def discover_uncatalogued(tools: list[dict], env: dict | None = None, limit: int = 5000,
                          max_entries: int = 100_000) -> dict:
    """PATH executables not named by the catalog. Bounded by directories, entries and results."""
    environment = dict(os.environ if env is None else env)
    known = {tool["name"] for tool in tools}
    seen: set[str] = set()
    uncatalogued: list[dict] = []
    scanned = 0
    truncated = False
    for directory in environment.get("PATH", "").split(":"):
        if directory == "" or scanned >= max_entries or len(uncatalogued) >= limit:
            if scanned >= max_entries or len(uncatalogued) >= limit:
                truncated = True
            continue
        try:
            entries = list(os.scandir(directory))
        except OSError:
            continue
        for entry in entries:
            if scanned >= max_entries or len(uncatalogued) >= limit:
                truncated = True
                break
            if entry.name.startswith("."):
                continue
            try:
                info = entry.stat(follow_symlinks=True)
            except OSError:
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            scanned += 1
            if entry.name in known or entry.name in seen:
                continue
            if info.st_mode & 0o111 == 0:
                continue
            seen.add(entry.name)
            uncatalogued.append({"name": entry.name, "path": entry.path})
    uncatalogued.sort(key=lambda tool: tool["name"])
    return {"scanned": scanned, "truncated": truncated, "uncatalogued": uncatalogued}

def catalog_report(profile: str | None = None, catalog: Path | None = None,
                   env: dict | None = None, discover: bool = False, query: str = "") -> dict:
    target = Path(catalog) if catalog is not None else default_catalog_path()
    terms = [term for term in query.strip().lower().split() if term]
    all_tools = load_catalog(target)
    if profile not in (None, "all"):
        known = {profile_name for tool in all_tools for profile_name in tool["profiles"]}
        if profile not in known:
            raise ToolCatalogError("UNKNOWN_PROFILE", f"unknown profile {profile!r}; known profiles: {', '.join(sorted(known))}")
    tools = [tool for tool in all_tools
             if (profile in (None, "all") or profile in tool["profiles"])
             and all(term in f"{tool['name']} {tool['job']} {tool['skill']} {' '.join(tool['profiles'])}".lower()
                     for term in terms)]
    environment = dict(os.environ if env is None else env)
    reports = [_probe(tool, environment) for tool in tools]
    available = sum(1 for tool in reports if tool["status"] == "available")
    missing = sum(1 for tool in reports if tool["status"] == "missing")
    unknown = sum(1 for tool in reports if tool["status"] == "unknown")
    install_plan = sorted({tool["install"] for tool in reports if tool["status"] == "missing" and tool["install"] != "-"})
    discovery = discover_uncatalogued(tools, environment) if discover else None
    no_match = bool(terms) and not reports
    lines = [f"tool catalog{f' profile={profile}' if profile else ''}: "
             f"{len(reports)} tool(s), {available} available, {missing} missing, {unknown} unknown"]
    if no_match:
        lines.append(f"  no tool matched query {query!r}")
    for tool in reports:
        if tool["status"] == "available":
            state = f"OK {tool['version'] or ''}".strip()
        elif tool["status"] == "missing":
            state = f"MISSING ({'no install hint' if tool['install'] == '-' else tool['install']})"
        else:
            state = f"UNKNOWN ({tool['reason']})"
        skill = f"  skill={tool['skill']}" if tool["skill"] != "-" else ""
        lines.append(f"  {tool['name']:<16} {state}{skill}")
    if install_plan:
        lines.append(f"install plan: {'; '.join(install_plan)}")
    if discovery:
        lines.append(f"uncatalogued PATH tools: {len(discovery['uncatalogued'])}"
                     f"{' (truncated)' if discovery['truncated'] else ''}")
    return {
        "overall": "FINDINGS" if no_match or missing or unknown else "OK",
        "profile": profile, "catalog": str(target), "total": len(reports),
        "available": available, "missing": missing, "unknown": unknown,
        "tools": reports, "install_plan": install_plan,
        **({"discovery": discovery} if discovery else {}),
        "text": "\n".join(lines),
    }
