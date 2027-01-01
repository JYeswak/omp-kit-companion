# shellcheck shell=sh
# shellcheck disable=SC2154
# RELEASEK1 main-role K evidence producer, sourced by full-suite-verdict.sh.
K_EVIDENCE=""
K_REQ=""
K_DARWIN_DIR=""
K_LINUX_DIR=""
if [ "$JUDGE_ROLE" = main ] && [ -z "$SHARD_OUT" ]; then
	K_REQ="${entry%.json}.k-required.$$.json"
	if python3 -c 'import runpy, sys; path = sys.argv.pop(1); sys.argv[0] = path; runpy.run_path(path, run_name="__main__")' \
		"$SCRIPT_DIR/full-suite-verdict-store.py" k-required --repo "$ROOT" --commit "$COMMIT" >"$K_REQ" 2>/dev/null; then
		k_width=$(python3 -c 'import os; print(max(2, min(6, (os.cpu_count() or 4) // 4)))')
		k_selection_count=$(python3 -c 'import json, sys; print(len(json.load(open(sys.argv[1])).get("selection", [])))' "$K_REQ")
		k_release_mode=0
		[ "${OMP_KIT_RELEASE_K:-0}" = 1 ] && k_release_mode=1
		if [ "$k_selection_count" = 0 ] || [ "$k_release_mode" = 1 ]; then
			K_DARWIN_DIR="${entry%.json}.k-darwin.$$"
			K_LINUX_DIR="${entry%.json}.k-linux.$$"
			mkdir -p "$K_DARWIN_DIR/records" "$K_LINUX_DIR" || { cleanup_archive; fail "cannot stage K evidence"; exit 1; }
			python3 - "$K_REQ" "$K_DARWIN_DIR/files" "$K_LINUX_DIR/files" <<'PYKSPLIT'
import json, sys
req, darwin_file, linux_file = sys.argv[1:]
doc = json.load(open(req))
platforms = doc.get("platforms", {})
darwin = [path for path in doc.get("selection", []) if platforms.get(path) == "darwin"]
linux = [path for path in doc.get("selection", []) if platforms.get(path) != "darwin"]
open(darwin_file, "w").write("".join(path + "\n" for path in darwin))
open(linux_file, "w").write("".join(path + "\n" for path in linux))
PYKSPLIT
			k_darwin=$(tr '\n' ' ' <"$K_DARWIN_DIR/files")
			k_linux=$(tr '\n' ' ' <"$K_LINUX_DIR/files")
			if [ "$k_selection_count" -gt 0 ]; then
				if [ "$k_release_mode" != 1 ]; then
					:
				elif [ -n "$k_darwin" ]; then
					# shellcheck disable=SC2086
					if ! (cd "$ARCHIVE_DIR" && python3 -c 'import runpy, sys; path = sys.argv.pop(1); sys.argv[0] = path; runpy.run_path(path, run_name="__main__")' \
						"$SCRIPT_DIR/suite-metrics.py" load \
						--cwd "$ARCHIVE_DIR" --tree "$tree" --records "$K_DARWIN_DIR/records" \
						--policy-root "$SCRIPT_DIR/.." --changed-files "$K_DARWIN_DIR/files" \
						--workers "$k_width" $k_darwin) >"$K_DARWIN_DIR/load.out" 2>&1; then
						cat "$K_DARWIN_DIR/load.out" >&2
						rm -f "$K_REQ"; rm -rf "$K_DARWIN_DIR" "$K_LINUX_DIR"
						cleanup_archive; fail "K_EVIDENCE_RED: local Darwin K-copy wave failed; nothing was cached"; exit 1
					fi
				fi
				if [ "$k_release_mode" = 1 ] && [ -n "$k_linux" ]; then
					if ! FULL_SUITE_REMOTE="${FULL_SUITE_REMOTE:-1}" PYTHONPATH="$SCRIPT_DIR" \
						python3 -B -m full-suite-remote k-run --repo "$ROOT" --commit "$COMMIT" \
						--tree "$tree" --role "$JUDGE_ROLE" --checks "$checks" \
						--files "$K_LINUX_DIR/files" --out "$K_LINUX_DIR" --k "$k_width" \
						--deadline-s 600; then
						rm -f "$K_REQ"; rm -rf "$K_DARWIN_DIR" "$K_LINUX_DIR"
						cleanup_archive; fail "K_EVIDENCE_INCOMPLETE: Contabo Linux K-copy wave failed; nothing was cached"; exit 1
					fi
				fi
			fi
			K_EVIDENCE="${entry%.json}.k-evidence.$$.json"
			if ! K_REQ="$K_REQ" K_EVIDENCE="$K_EVIDENCE" K_COMMIT="$COMMIT" K_TREE="$tree" \
				K_CHECKS="$checks" K_RUNTIME="$runtime" K_ROLE="$JUDGE_ROLE" K_WIDTH="$k_width" \
				K_DARWIN_DIR="$K_DARWIN_DIR" K_LINUX_ROWS="$K_LINUX_DIR/k-linux-rows.json" \
				K_JUDGE_ROOT="$SCRIPT_DIR/.." python3 - <<'PYKCOMPOSE'
import hashlib, importlib.util, json, os, sys
from pathlib import Path

req = json.loads(Path(os.environ["K_REQ"]).read_text())
commit = os.environ["K_COMMIT"]
tree = os.environ["K_TREE"]
checks = os.environ["K_CHECKS"]
runtime = os.environ["K_RUNTIME"]
role = os.environ["K_ROLE"]
width = int(os.environ["K_WIDTH"])
judge = {"role": role, "checks_sha256": checks, "runtime": runtime}
environment = json.loads(os.environ["RUNTIME_ENVIRONMENT"])["environment"]
selection = req.get("selection", [])
obligations = req.get("obligations", [])
block = {
    "version": 1, "commit": commit, "tree": tree, "parent": req.get("parent"), "judge": judge,
    "k": width, "selection": selection, "explicit_empty": not selection,
    "obligations": obligations, "rows": [],
}
if selection:
    store_path = Path(os.environ["K_JUDGE_ROOT"]) / "scripts" / "full-suite-verdict-store.py"
    sys.path.insert(0, str(store_path.parent))
    spec = importlib.util.spec_from_file_location("release_k_store_compose", store_path)
    store = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(store)
    metrics = store.load_metrics(Path(os.environ["K_JUDGE_ROOT"]))
    producer = store.default_producer(metrics.JUDGE_SHA256, metrics.suite_environment())
    rows = []
    darwin_dir = Path(os.environ["K_DARWIN_DIR"]) / "records"
    if darwin_dir.is_dir():
        counts = {}
        for directory in sorted(darwin_dir.iterdir(), key=lambda p: int(p.name) if p.name.isdigit() else 0):
            if not directory.is_dir():
                continue
            for path in sorted(directory.glob("*.json")):
                row = json.loads(path.read_text())
                item = row.get("path")
                counts[item] = counts.get(item, 0) + 1
                if row.get("complete") is not True or row.get("rc") != 0 or row.get("workers") != width:
                    raise SystemExit(f"K_EVIDENCE_RED: Darwin K copy for {item} did not pass at width {width}")
                rows.append({
                    "path": item, "platform": "darwin", "copy": counts[item], "k": width,
                    "commit": commit, "tree": tree, "origin": "local", "worker": None,
                    "runtime": runtime, "environment": environment, "judge": producer,
                    "rc": row.get("rc"), "complete": row.get("complete"),
                    "output_sha256": row.get("output_sha256"),
                })
    linux_file = Path(os.environ["K_LINUX_ROWS"])
    if linux_file.is_file():
        rows.extend(json.loads(linux_file.read_text()))
    expected = {path for path in selection}
    counts = {}
    for row in rows:
        if row.get("platform") == "darwin":
            counts[row["path"]] = counts.get(row["path"], 0) + 1
    for path in sorted(expected):
        platform = req.get("platforms", {}).get(path, "linux")
        seen = sum(1 for row in rows if row["path"] == path and row["platform"] == platform)
        if seen != width:
            raise SystemExit(f"K_EVIDENCE_INCOMPLETE: {path} has {seen} of {width} {platform} K copies")
    block["rows"] = rows
Path(os.environ["K_EVIDENCE"]).write_text(json.dumps(block, indent=2, sort_keys=True) + "\n")
PYKCOMPOSE
			then
				rm -f "$K_REQ"; rm -rf "$K_DARWIN_DIR" "$K_LINUX_DIR"
				cleanup_archive; fail "K_EVIDENCE_INCONSISTENT: K evidence could not be composed; nothing was cached"; exit 1
			fi
			rm -f "$K_REQ"; rm -rf "$K_DARWIN_DIR" "$K_LINUX_DIR"
			K_REQ=""; K_DARWIN_DIR=""; K_LINUX_DIR=""
		else
			rm -f "$K_REQ"; K_REQ=""
		fi
	fi
fi
