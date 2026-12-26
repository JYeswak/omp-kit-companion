#!/usr/bin/env python3
"""Closure check for a build/judge file list (LISTCLOSURE1, ompkit-huwrf).

Given a list of repository-relative files, follow local references transitively
and refuse when a referenced local file is not named in the same list.
Exit 0 green, 1 findings, 2 unreadable input or usage.
"""
from __future__ import annotations

import argparse
import ast
import os
import posixpath
import re
import sys
from pathlib import Path
from typing import Iterable, Optional

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from kitlib_run import run as kit_run  # noqa: E402


class Unreadable(Exception):
    pass


class Tree:
    def exists(self, path: str) -> bool:
        raise NotImplementedError

    def read(self, path: str) -> bytes:
        raise NotImplementedError


class FsTree(Tree):
    def __init__(self, root: str):
        if not os.path.isdir(root):
            raise Unreadable(f"root is not a directory: {root}")
        self.root = root

    def _path(self, path: str) -> str:
        return os.path.join(self.root, path)

    def exists(self, path: str) -> bool:
        return os.path.isfile(self._path(path))

    def read(self, path: str) -> bytes:
        try:
            return Path(self._path(path)).read_bytes()
        except OSError as error:
            raise Unreadable(f"cannot read {path}: {error}") from error


class GitTree(Tree):
    def __init__(self, repo: str, tree: str):
        self.repo = repo
        self.tree = tree
        self.cache: dict[str, bool] = {}
        verify = self._git(["rev-parse", "--verify", f"{tree}^{{tree}}"], cap=65536)
        if verify.rc != 0:
            raise Unreadable(f"tree {tree} is not a git tree")
        # LISTONCE1: one ls-tree names every path, so the transitive walk costs one git process
        # instead of one cat-file per candidate (25 s -> under a second on a cold tree).
        listed = self._git(["ls-tree", "-r", "-z", "--name-only", self.tree], cap=64 * 1024 * 1024)
        if listed.rc != 0:
            raise Unreadable(f"cannot list tree {tree}")
        self.paths = {name.decode("utf-8", "replace") for name in listed.stdout.split(b"\0") if name}
        self.blobs: dict[str, bytes] = {}

    def _git(self, args: list[str], cap: int = 8 * 1024 * 1024):
        result = kit_run(["git", "-C", self.repo, *args], deadline_s=15, max_output_bytes=cap)
        if result.timed_out or result.killed or result.truncated:
            raise Unreadable(f"git {' '.join(args[:2])} did not complete")
        return result

    def exists(self, path: str) -> bool:
        found = path in self.paths
        self.cache[path] = found
        return found

    def read(self, path: str) -> bytes:
        result = self._git(["show", f"{self.tree}:{path}"])
        if result.rc != 0:
            raise Unreadable(f"cannot read {path} in tree {self.tree}")
        return result.stdout


def norm(path: str) -> Optional[str]:
    path = path.replace("\\", "/")
    if not path or path.startswith("/"):
        return None
    joined = posixpath.normpath(path)
    if joined == "." or joined == ".." or joined.startswith("../"):
        return None
    if joined.startswith("./"):
        joined = joined[2:]
    return joined


def load_list(tree: Tree, list_arg: str, var: Optional[str]) -> list[str]:
    try:
        raw = tree.read(list_arg)
    except Unreadable as error:
        raise Unreadable(f"list {list_arg} is unreadable: {error}") from error
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise Unreadable(f"list {list_arg} is not UTF-8: {error}") from error
    use_python = var is not None or list_arg.endswith(".py")
    if use_python:
        name = var or "JUDGING_FILES"
        try:
            module = ast.parse(text, filename=list_arg)
        except SyntaxError as error:
            raise Unreadable(f"list {list_arg} is not parseable: {error}") from error
        values = [
            ast.literal_eval(node.value)
            for node in module.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == name for target in node.targets)
        ]
        if len(values) != 1:
            raise Unreadable(f"list {list_arg} has no unique {name}")
        value = values[0]
        if not isinstance(value, (tuple, list)) or not value:
            raise Unreadable(f"list {list_arg} {name} is not a non-empty sequence")
        if any(not isinstance(item, str) for item in value):
            raise Unreadable(f"list {list_arg} {name} contains a non-string entry")
        entries = list(value)
    else:
        entries = [line.strip() for line in text.splitlines() if line.strip() and not line.strip().startswith("#")]
        if not entries:
            raise Unreadable(f"list {list_arg} is empty")
    cleaned: list[str] = []
    for entry in entries:
        resolved = norm(entry)
        if resolved is None:
            raise Unreadable(f"list {list_arg} contains an invalid path: {entry!r}")
        cleaned.append(resolved)
    return cleaned


SHELL_SOURCE = re.compile(r"^[ \t]*(?:\.|source)[ \t]+(\"[^\"]+\"|'[^']+'|[^ \t;]+)", re.MULTILINE)
SHELL_VAR_REST = re.compile(r"^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/(.+)$")
PY_MODULE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$")

TS_PATTERNS = [
    re.compile(r"\b(?:import|export)\s+(?:type\s+)?[^;\"']*?\bfrom\s*[\"']([^\"']+)[\"']"),
    re.compile(r"\bimport\s*[\"']([^\"']+)[\"']"),
    re.compile(r"\bimport\s*\(\s*[\"']([^\"']+)[\"']\s*\)"),
    re.compile(r"\brequire\s*\(\s*[\"']([^\"']+)[\"']\s*\)"),
]


def _join(parent: str, relative: str) -> Optional[str]:
    return norm(posixpath.join(posixpath.dirname(parent), relative))


def shell_refs(source: str, parent: str) -> list[str]:
    refs: list[str] = []
    for match in SHELL_SOURCE.finditer(source):
        token = match.group(1)
        if len(token) >= 2 and token[0] == token[-1] and token[0] in ("'", '"'):
            token = token[1:-1]
        if not token or token.startswith("-") or ":-" in token:
            continue
        if re.search(r"\$(?:\d|[@*#?$!-])", token) or "$(" in token or "`" in token:
            continue
        if "$" in token:
            if not token.startswith("$"):
                continue
            slash_scripts = re.search(r"(?:^|/)(scripts/.+)$", token)
            if slash_scripts:
                resolved = norm(slash_scripts.group(1))
            else:
                var_rest = SHELL_VAR_REST.match(token)
                if not var_rest or "$" in var_rest.group(2):
                    continue
                rest = var_rest.group(2)
                if rest.startswith(("scripts/", "src/", "tests/")):
                    resolved = norm(rest)
                else:
                    resolved = _join(parent, rest)
        elif token.startswith("/"):
            continue
        elif token.startswith(("scripts/", "src/", "tests/")):
            resolved = norm(token)
        else:
            resolved = _join(parent, token)
        if resolved is not None and (resolved.endswith(".sh") or resolved not in refs):
            refs.append(resolved)
    return refs


def _contains_file(node: ast.AST) -> bool:
    return any(isinstance(inner, ast.Name) and inner.id == "__file__" for inner in ast.walk(node))


def _module_candidates(module: Optional[str], level: int, parent: str) -> list[str]:
    pieces = module.split(".") if module else []
    bases: list[str] = []
    if level:
        base = posixpath.dirname(parent)
        for _ in range(level - 1):
            base = posixpath.dirname(base)
        bases.append(base)
    else:
        bases.extend([posixpath.dirname(parent), ""])
    out: list[str] = []
    for base in bases:
        stem = posixpath.join(base, *pieces) if base else posixpath.join(*pieces)
        for candidate in (stem + ".py", posixpath.join(stem, "__init__.py")):
            resolved = norm(candidate)
            if resolved is not None and resolved not in out:
                out.append(resolved)
    return out


def python_refs(source: bytes, parent: str, tree: Tree) -> list[str]:
    try:
        module = ast.parse(source.decode("utf-8"), filename=parent)
    except (SyntaxError, UnicodeDecodeError) as error:
        raise Unreadable(f"cannot parse python {parent}: {error}") from error
    refs: list[str] = []
    seen: set[str] = set()

    def add_module(name: Optional[str], level: int) -> None:
        if name == "__future__":
            return
        for candidate in _module_candidates(name, level, parent):
            if candidate in seen:
                continue
            if tree.exists(candidate):
                seen.add(candidate)
                refs.append(candidate)

    for node in ast.walk(module):
        if isinstance(node, ast.Import):
            for alias in node.names:
                add_module(alias.name, 0)
                if "." in alias.name:
                    add_module(alias.name.split(".", 1)[0], 0)
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                add_module(node.module, node.level or 0)
            elif node.level:
                for alias in node.names:
                    add_module(alias.name, node.level)
        elif isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Name) and func.id == "__import__" and node.args:
                arg = node.args[0]
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    add_module(arg.value.split(".", 1)[0], 0)
            elif isinstance(func, ast.Attribute) and func.attr == "with_name" and node.args and _contains_file(func.value):
                arg = node.args[0]
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and "$" not in arg.value:
                    resolved = _join(parent, arg.value)
                    if resolved is not None and resolved not in refs:
                        refs.append(resolved)
                    if resolved is not None:
                        seen.add(resolved)
    return refs


def ts_refs(source: str, parent: str, tree: Tree) -> list[str]:
    refs: list[str] = []
    specifiers: list[str] = []
    for pattern in TS_PATTERNS:
        for match in pattern.finditer(source):
            specifiers.append(match.group(1))
    for spec in specifiers:
        if not (spec.startswith(".") or spec.startswith("/")):
            continue
        if spec.startswith("/"):
            base = spec.lstrip("/")
        else:
            base = posixpath.join(posixpath.dirname(parent), spec)
        resolved_base = norm(base)
        if resolved_base is None:
            continue
        candidates = [resolved_base]
        if not posixpath.splitext(resolved_base)[1]:
            candidates.extend(
                resolved_base + ext for ext in (".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs")
            )
            candidates.extend(
                posixpath.join(resolved_base, "index" + ext) for ext in (".ts", ".tsx", ".js", ".jsx")
            )
        chosen: Optional[str] = None
        for candidate in candidates:
            if tree.exists(candidate):
                chosen = candidate
                break
        if chosen is None:
            chosen = candidates[0]
        if chosen not in refs:
            refs.append(chosen)
    return refs


def collect_refs(path: str, data: bytes, tree: Tree) -> list[str]:
    if path.endswith((".sh", ".bash")):
        return shell_refs(data.decode("utf-8", errors="strict"), path)
    if path.endswith(".py"):
        return python_refs(data, path, tree)
    if path.endswith((".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs")):
        return ts_refs(data.decode("utf-8", errors="strict"), path, tree)
    return []


def check(tree: Tree, entries: list[str], label: str) -> list[str]:
    listed = set(entries)
    queue = list(entries)
    visited: set[str] = set()
    findings: list[str] = []
    reported: set[tuple[str, str]] = set()
    while queue:
        path = queue.pop(0)
        if path in visited:
            continue
        visited.add(path)
        try:
            data = tree.read(path)
        except Unreadable as error:
            raise Unreadable(f"listed file {path} is unreadable: {error}") from error
        try:
            refs = collect_refs(path, data, tree)
        except UnicodeDecodeError as error:
            raise Unreadable(f"listed file {path} is not UTF-8: {error}") from error
        for ref in refs:
            if ref in listed:
                if ref not in visited:
                    queue.append(ref)
            elif (ref, path) not in reported:
                reported.add((ref, path))
                findings.append(f"file {ref} is used by {path} but missing in list {label}")
    return findings


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=".", help="repository root for filesystem mode")
    parser.add_argument("--repo", help="git repository for --tree mode")
    parser.add_argument("--tree", help="git tree or commit to read files from")
    parser.add_argument("--list", required=True, help="list file (Python tuple or newline paths), repo-relative in --tree mode")
    parser.add_argument("--var", help="Python variable holding the list (default JUDGING_FILES for .py)")
    parser.add_argument("--list-name", help="label for the list in findings")
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        if args.tree:
            repo = args.repo or args.root
            tree: Tree = GitTree(repo, args.tree)
        else:
            tree = FsTree(args.root)
        entries = load_list(tree, args.list, args.var)
        label = args.list_name or (f"{args.list}:{args.var}" if args.var else args.list)
        findings = check(tree, entries, label)
    except Unreadable as error:
        print(f"check-list-closure: REFUSED: {error}", file=sys.stderr)
        return 2
    if findings:
        for finding in findings:
            print(finding, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
