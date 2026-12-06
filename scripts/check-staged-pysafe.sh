#!/bin/sh
# omp-kit: jsm-staged-runner-v1
# check-staged-pysafe.sh — pre-commit member (ompkit-xa5s.34, PYSAFE1).
# Staged .py and executable inline Python in .sh/.ts add no new hang-prone
# finding: missing timeouts, inherited stdin, blocking waits, unguarded stdin,
# unbounded reads or loops. Suppressions need an inline reason. Judges the
# index git is about to commit (GIT_INDEX_FILE is respected, so `git commit
# --only` temporary indexes are judged) against HEAD: a finding is new when
# its (rule, scope, source text) occurs more often than in HEAD, so untouched
# pre-existing findings never block and new ones always do. The checker runs
# under `pysafe.py run` with a process-group deadline, so this member cannot
# hang a commit. pysafe_check.py and pysafe.py sit beside this file (the
# installer copies them; in the companion and in a kit release they are its
# siblings in scripts/); if either is missing, or python3 is older than 3.9,
# the commit is refused rather than passed unjudged. Exit 1 refuses.
# PYSAFE_GATE_TIMEOUT (whole seconds, default 60) sets the checker deadline.
# The private runner below is shared by the three sibling staged gates.
run_staged() {
	py=$1 here=$2 checker=$3 budget=$4 root=$5
	if [ ! -d "$root/skills" ] || ! command -v jsm >/dev/null; then
		exec "$py" -B "$here/pysafe.py" run --timeout "$budget" -- "$py" -B "$here/$checker.py" --staged --repo "$root" < /dev/null
	fi
	# pysafe supplies its child with /dev/null; pass the adapter as an argument.
	code=$(cat <<'PY'
import hashlib
import importlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import time

here, checker_name, budget, repo = sys.argv[1:]
sys.path.insert(0, here)
import pysafe

root = Path(repo).resolve()
probe_until = time.monotonic() + min(30, int(budget) / 2)
package_name = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*")
digest = re.compile(r"[0-9a-f]{64}")
max_source_bytes = 4 * 1024 * 1024


def probe(argv):
    left = probe_until - time.monotonic()
    if left <= 0:
        return None
    try:
        result = pysafe.run_bounded(argv, min(left, 3), cwd=root, cap_bytes=4 * 1024 * 1024, grace=0.15)
    except OSError:
        return None
    return result.stdout if result.ok and not result.stdout_truncated else None


def jsm(*args):
    raw = probe(["jsm", args[0], "--offline", "--json", *args[1:]])
    if raw is not None:
        try:
            value = json.loads(raw)
        except (ValueError, RecursionError):
            return {}
        if isinstance(value, dict):
            return value
    return {}


def blob_oid(source, oid):
    hashed = hashlib.sha256() if len(oid) == 64 else hashlib.sha1()
    hashed.update(f"blob {len(source)}\0".encode("ascii"))
    hashed.update(source)
    return hashed.hexdigest()


def stamp(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def matching_file(path, mode, oid):
    """Pin the exact index bytes and reject links, special files and filters."""
    try:
        if path.resolve() != path:
            return None
        with open(path, "rb", opener=lambda name, flags: os.open(
            name, flags | os.O_NOFOLLOW | os.O_NONBLOCK
        )) as handle:
            before = os.fstat(handle.fileno())
            if not stat.S_ISREG(before.st_mode) or before.st_size > max_source_bytes:
                return None
            if mode != ("100755" if before.st_mode & stat.S_IXUSR else "100644"):
                return None
            source = handle.read(max_source_bytes + 1)
            if stamp(os.fstat(handle.fileno())) == stamp(before) and blob_oid(source, oid) == oid:
                return stamp(before)
    except (OSError, RuntimeError):
        pass
    return None


def verified_index_entries():
    # Determine candidate destinations from the effective index, never from
    # Git's working-tree comparison (clean filters and index flags can mask drift).
    raw = probe(["git", "diff", "--cached", "--raw", "--no-renames", "--no-abbrev",
                 "-z", "--diff-filter=AMT", "--", "skills/"])
    if not raw or not raw.endswith(b"\0"):
        return {}
    fields = raw[:-1].split(b"\0")
    if len(fields) % 2:
        return {}
    candidates = {}
    for header, raw_path in zip(fields[::2], fields[1::2]):
        try:
            _, mode, _, oid, _ = header.decode("ascii").split()
            path = raw_path.decode()
        except ValueError:
            return {}
        parts = path.split("/")
        if (mode not in ("100644", "100755") or len(parts) < 3 or parts[0] != "skills"
                or not package_name.fullmatch(parts[1])):
            continue
        candidates.setdefault(parts[1], []).append((path, mode, oid))
    if not candidates:
        return {}

    skills = jsm("list").get("skills")
    if not isinstance(skills, list):
        return {}
    installed = {}
    for entry in skills:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            return {}
        name = entry["name"]
        if name in candidates:
            version = entry.get("version")
            installed[name] = (name not in installed and entry.get("is_jeffreys") is True
                               and type(version) is int and version > 0)

    verified = {}
    for name, entries in candidates.items():
        if not installed.get(name) or time.monotonic() >= probe_until:
            continue
        snapshots = {}
        for path, mode, oid in entries:
            snapshot = matching_file(root / path, mode, oid)
            if snapshot is not None:
                snapshots[path] = (oid, snapshot)
        if not snapshots:
            continue
        response = jsm("verify", name)
        results = response.get("results")
        if response.get("verified") != 1 or not isinstance(results, list) or len(results) != 1:
            continue
        result = results[0]
        if not isinstance(result, dict):
            continue
        expected = result.get("expected_hash")
        reported_path = result.get("path")
        if (result.get("skill") != name or result.get("status") != "ok"
                or not isinstance(expected, str) or not digest.fullmatch(expected)
                or result.get("computed_hash") != expected or not isinstance(reported_path, str)):
            continue
        try:
            if not Path(reported_path).is_absolute() or Path(reported_path).resolve() != root / "skills" / name:
                continue
        except (OSError, RuntimeError, ValueError):
            continue
        for path, (oid, snapshot) in snapshots.items():
            try:
                target = root / path
                if target.resolve() == target and stamp(target.lstat()) == snapshot:
                    verified[path] = oid
            except (OSError, RuntimeError):
                continue
    return verified


def main():
    verified = verified_index_entries()
    sys.argv = [os.path.join(here, checker_name + ".py"), "--staged", "--repo", repo]
    if not verified:
        runpy.run_path(sys.argv[0], run_name="__main__")
        return 2  # A runnable checker must explicitly return a verdict.

    def is_verified(path, source):
        oid = verified.get(path)
        return oid is not None and blob_oid(source, oid) == oid

    # Leave Git's rename pairing, the allowlist ratchet and the origin
    # admission code intact. Only suppress scanning of the verified blob.
    checker = importlib.import_module(checker_name)
    if checker_name == "pysafe_check":
        scan = checker.check_host_source
        checker.check_host_source = lambda source, path: (
            checker.FileReport(path) if is_verified(path, source) else scan(source, path)
        )
    else:
        core = checker.core
        scan = core.RuleSet.check_source
        core.RuleSet.check_source = lambda rules, source, path, lang: (
            core.FileReport(path) if is_verified(path, source) else scan(rules, source, path, lang)
        )
    return checker.main()


pysafe.run_main(main)
PY
	) || exit 2
	exec "$py" -B "$here/pysafe.py" run --timeout "$budget" -- \
		"$py" -IB -c "$code" "$here" "$checker" "$budget" "$root" < /dev/null
}

if [ "${1:-}" = --run-jsm-staged-v1 ]; then
	shift
	[ "$#" -eq 5 ] || exit 2
	run_staged "$@"
fi

set -u
budget=${PYSAFE_GATE_TIMEOUT:-60}
case "$budget" in
	'' | *[!0-9]* | 0) printf 'staged-pysafe: REFUSED: PYSAFE_GATE_TIMEOUT must be a positive whole number of seconds\n' >&2; exit 1 ;;
esac
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel) || { printf 'staged-pysafe: not inside a work tree\n' >&2; exit 1; }
staged=$(git diff --cached --name-only --diff-filter=AMRT -- '*.py' '*.sh' '*.ts') || { printf 'staged-pysafe: cannot list staged paths\n' >&2; exit 1; }
[ -n "$staged" ] || exit 0
py=$(command -v python3) || { printf 'staged-pysafe: REFUSED: Python sources are staged and python3 is absent\n' >&2; exit 1; }
"$py" -c 'import sys; sys.exit(sys.version_info < (3, 9))' < /dev/null ||
	{ printf 'staged-pysafe: REFUSED: python3 >= 3.9 is required to judge staged Python sources\n' >&2; exit 1; }
for helper in pysafe.py pysafe_check.py pysafe_inline.py pysafe_inline_literals.py kitlib_ratchet_core.py; do
	[ -f "$here/$helper" ] || { printf 'staged-pysafe: REFUSED: %s is missing beside %s; rerun the kit hook installer\n' "$helper" "$0" >&2; exit 1; }
done
out=$(run_staged "$py" "$here" pysafe_check "$budget" "$root" 2>&1)
rc=$?
case "$rc" in
	0) exit 0 ;;
	1) printf 'staged-pysafe: REFUSED: staged Python sources add hang-prone code (fix it, or justify it inline with "# pysafe: <reason>")\n%s\n' "$out" >&2 ;;
	124) printf 'staged-pysafe: REFUSED: the checker exceeded %s s and was killed\n%s\n' "$budget" "$out" >&2 ;;
	*) printf 'staged-pysafe: REFUSED: the checker failed (exit %s)\n%s\n' "$rc" "$out" >&2 ;;
esac
exit 1
