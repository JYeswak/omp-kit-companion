import json, os, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import run  # noqa: E402  (one spawn primitive: group cancel, deadline, caps)

root, source, out = sys.argv[1:4]

def git(*args):
    result = run(["git", "-C", root, *args], deadline_s=120)
    if result.rc != 0: raise SystemExit(f"git {args} failed rc={result.rc}: {result.stderr.decode(errors='replace')}")
    return result.stdout.decode()

merges = []
for line in git("log", "--merges", "--format=%H", source).splitlines():
    merge = line.strip()
    parents = git("rev-list", "--parents", "-n", "1", merge).split()
    if len(parents) < 3: continue
    paths = [p for p in git("diff-tree", "--no-commit-id", "--name-only", "-r", f"{merge}^1", merge, "--", "changelog.d").splitlines() if p]
    merges.append({"merge": merge, "parents": parents[1:], "changelog_paths": paths})
with open(out, "w", encoding="utf-8") as fh:
    json.dump({"merges": merges}, fh, indent=1, sort_keys=True)
    fh.write("\n")
