#!/usr/bin/env python3
"""ANDON1/J-2026-12-04-13: read the latest stored main-role verdict for a hosted main tree."""
import importlib.util
import json
import pathlib
import sys


def emit(value):
    print(json.dumps(value, separators=(",", ":")))


def main():
    repo, base, tree, root = sys.argv[1:5]
    helper = pathlib.Path(__file__).resolve().with_name("full-suite-verdict-store.py")
    try:
        spec = importlib.util.spec_from_file_location("land_andon_store", str(helper))
        store = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(store)
        repo_path, root_path = pathlib.Path(repo), pathlib.Path(root)
        directory = store.cache_directory(repo_path, None)

        def rows_for(tree_id):
            found = []
            if not directory.is_dir():
                return found
            for path in directory.glob(f"{tree_id}.main.*.json"):
                entry, _reason = store.validate_record(path, judge_root=root_path, tree=tree_id, role="main",
                                                       exact_filename=True, historical=True)
                if entry is not None:
                    found.append((entry.get("timing", {}).get("started_ms", 0), path.name, entry))
            return found

        rows = rows_for(tree)
        if not rows:
            emit({"status": "UNKNOWN", "detail": "no stored main-role verdict for hosted main"})
            raise SystemExit
        entry = max(rows, key=lambda row: row[:2])[2]

        def red_files(e):
            culprit = e.get("culprit", {})
            files = {row["path"] for row in e["evidence"]["files"] if row["rc"] != 0}
            if culprit.get("method") == "flake-rerun":
                files.difference_update(culprit.get("failing_files", []))
            return files

        def is_red(e):
            if e is None or e["verdict"] != "FAIL":
                return False
            return e["exit_code"] != 0 and (
                bool(red_files(e)) or bool(e.get("minimum_run", {}).get("shortfalls"))
                or e.get("culprit", {}).get("method") != "flake-rerun")

        if not is_red(entry):
            emit({"status": "PASS" if entry["verdict"] == "PASS" else "UNKNOWN",
                  "detail": "stored main-role verdict is not a red failure"})
            raise SystemExit

        def git(*args):
            result = store.run(["git", "-C", repo, *args], deadline_s=10, max_output_bytes=4 << 20)
            if result.rc != 0 or result.timed_out or result.truncated:
                raise ValueError("git evidence unavailable")
            return result.stdout.decode("utf-8", errors="strict").strip()

        culprit = entry.get("culprit", {})
        bead = None
        if culprit.get("method") == "bisect":
            first = culprit["sha"]
            bead = culprit.get("bead")
        else:
            first = base
            for row in git("log", "--first-parent", "--max-count=128", "--format=%H:%T", base).splitlines():
                sha, tree_id = row.split(":", 1)
                prior_rows = rows_for(tree_id)
                prior = max(prior_rows, key=lambda row: row[:2])[2] if prior_rows else None
                if prior is None:
                    continue
                if not is_red(prior):
                    break
                first = sha
            message = git("log", "-1", "--format=%B", first)
            for line in message.splitlines():
                key, separator, value = line.partition(":")
                if separator and key == "Bead" and store.BEAD_ID.fullmatch(value.strip()):
                    bead = value.strip()
                    break
        emit({"status": "FAIL", "first_red": first, "bead": bead, "files": sorted(red_files(entry))})
    except SystemExit:
        raise
    except Exception as error:
        emit({"status": "UNKNOWN", "detail": type(error).__name__ + ": " + (str(error).splitlines()[0] if str(error) else "read error")})


if __name__ == "__main__":
    main()
