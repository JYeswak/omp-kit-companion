#!/usr/bin/env python3
"""BRHIST1 (ompkit-6o015): tests for scripts/br_history_prune.py.

Fixture: a fake `br` on PATH that performs what `br history prune --keep N
[--max-bytes B]` does (newest N pairs kept; when a byte budget is given, oldest
pairs drop until the directory is inside it, always keeping the newest pair),
and real `.beads/.br_history` directories with `issues.<ts>.jsonl` + `.meta.json`
pairs, one of them a sparse 30 MiB issue log.
"""
import importlib.util
import json
import os
import pathlib
import shutil
import stat
import tempfile
import unittest

REPO = pathlib.Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("br_history_prune", REPO / "scripts/br_history_prune.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

MIB = 1024 * 1024
KEEP = 5
BUDGET = 128 * MIB

FAKE_BR = r'''#!/usr/bin/env python3
import json, os, pathlib, sys

def pairs(d):
    out = []
    for name in sorted(os.listdir(d)):
        if name.startswith("issues.") and name.endswith(".jsonl"):
            out.append(name)
    return out

def size_of(d, names):
    total = 0
    for n in names:
        for suffix in ("", ".meta.json"):
            p = os.path.join(d, n + suffix)
            try: total += os.path.getsize(p)
            except OSError: pass
    return total

args = sys.argv[1:]
if args[:2] != ["history", "prune"]:
    sys.stderr.write("unexpected argv\n"); sys.exit(2)
keep = None; max_bytes = None
i = 2
while i < len(args):
    if args[i] == "--keep": keep = int(args[i+1]); i += 2
    elif args[i] == "--max-bytes": max_bytes = int(args[i+1]); i += 2
    elif args[i] == "--json": i += 1
    else: i += 1
d = os.path.join(os.getcwd(), ".beads", ".br_history")
names = pairs(d)
keep_count = keep if keep is not None else len(names)
kept = names[-keep_count:] if keep_count > 0 else names
drop = names[:-keep_count] if keep_count > 0 else []
if max_bytes is not None:
    while len(kept) > 1 and size_of(d, kept) > max_bytes:
        drop.append(kept.pop(0))
deleted = 0
for n in drop:
    for suffix in ("", ".meta.json"):
        try:
            os.remove(os.path.join(d, n + suffix)); deleted += 1
        except OSError: pass
print(json.dumps({"deleted": deleted, "keep": keep, "max_bytes": max_bytes}))
'''


def write_pair(history, stamp, size, sparse=False):
    jsonl = history / f"issues.{stamp}.jsonl"
    meta = history / f"issues.{stamp}.jsonl.meta.json"
    with jsonl.open("wb") as handle:
        if sparse:
            handle.truncate(size)
        else:
            handle.write(b"x" * size)
    meta.write_text(json.dumps({"protected": False, "target": "issues_jsonl"}))


class HistoryFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="br-hist-test-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.root = pathlib.Path(self.tmp) / "roots"
        (self.root / "repoA").mkdir(parents=True)
        self.br = pathlib.Path(self.tmp) / "bin" / "br"
        self.br.parent.mkdir(parents=True)
        self.br.write_text(FAKE_BR)
        self.br.chmod(self.br.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        self.hist = self.root / "repoA" / ".beads" / ".br_history"
        self.hist.mkdir(parents=True)

    def fill(self, count, last_size, sparse=False):
        for i in range(count):
            stamp = f"20260101_{i:06d}_000000000"
            write_pair(self.hist, stamp, last_size if i == count - 1 else 2048, sparse=sparse)

    def run_job(self, **kw):
        return MODULE.run([str(self.root)], KEEP, BUDGET, br_bin=str(self.br), **kw)

    def test_fifty_snapshots_prune_to_newest_five_and_report_bytes(self):
        self.fill(50, 30 * MIB, sparse=True)
        report = self.run_job()
        remaining = sorted(p.name for p in self.hist.iterdir() if p.name.endswith(".jsonl"))
        self.assertEqual(len(remaining), 5, remaining)
        self.assertEqual(remaining[0], "issues.20260101_000045_000000000.jsonl")
        self.assertEqual(report["removed_pairs"], 45)
        self.assertGreater(report["removed_bytes"], 45 * 2048)
        self.assertEqual(report["over_budget"], 0)
        self.assertEqual(report["scanned_directories"], 1)
        self.assertEqual(report["entries"][0]["rc"], 0)
        self.assertTrue(report["entries"][0]["within_budget"])

    def _six_large(self, prefix):
        for i in range(6):
            write_pair(self.hist, f"{prefix}_{i:06d}_000000000", 30 * MIB, sparse=True)

    def test_planted_budget_ignored(self):
        # 6 pairs of 30 MiB: --keep 5 alone leaves 150 MiB > 128 MiB budget.
        # If the job dropped --max-bytes the directory would stay over budget
        # and this assertion fails; the bound is what does the work.
        self._six_large("20260101")
        report = self.run_job()
        self.assertEqual(report["over_budget"], 0, report)
        size, pairs = MODULE.history_dir_bytes(self.hist)
        self.assertLessEqual(size, BUDGET)
        self.assertEqual(pairs, 4)  # 5*30 MiB > 128 MiB, oldest of the five drops
        # And prove the planted case: a shim that ignores --max-bytes leaves the
        # same fixture over budget.
        no_budget_br = pathlib.Path(self.tmp) / "bin" / "br-no-budget"
        no_budget_br.write_text(FAKE_BR.replace("max_bytes = int(args[i+1])", "max_bytes = None"))
        no_budget_br.chmod(no_budget_br.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        self._six_large("20260201")
        planted = MODULE.run([str(self.root)], KEEP, BUDGET, br_bin=str(no_budget_br))
        self.assertEqual(planted["over_budget"], 1, "planted unbounded run must be over budget")

    def test_protected_directory_is_skipped(self):
        # A protected salvage pair (or an unreadable record) must never be
        # passed to explicit `br history prune`, which ignores `protected`.
        self.fill(7, 30 * MIB, sparse=True)
        meta = self.hist / "issues.20260101_000000_000000000.jsonl.meta.json"
        rec = json.loads(meta.read_text()); rec["protected"] = True; meta.write_text(json.dumps(rec))
        report = self.run_job()
        self.assertEqual(report["removed_pairs"], 0)
        size, pairs = MODULE.history_dir_bytes(self.hist)
        self.assertEqual(pairs, 7)
        self.assertEqual(report["entries"][0]["detail"], "SKIPPED_PROTECTED_OR_UNVERIFIABLE")

    def test_checkout_is_not_double_counted(self):
        self.fill(50, 30 * MIB, sparse=True)
        # A checkout .beads that resolves to the canonical repo's .beads.
        checkout = self.root / "checkoutA"
        checkout.mkdir()
        (checkout / ".beads").symlink_to(self.root / "repoA" / ".beads")
        report = self.run_job()
        self.assertEqual(report["scanned_directories"], 1, report)
        self.assertEqual(len(report["entries"]), 1)


if __name__ == "__main__":
    unittest.main()
