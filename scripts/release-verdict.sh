#!/bin/sh
# Produce exact-source main qualification before cutting. Tier-capable sources judge the
# main release set declared by their own manifest; old sources retain their full denominator.
#
# The detached starter owns the durable per-commit queue. This producer judges one
# commit with its own exported runner and the machine-wide suite lease.
# The exact stored verdict, not the producer's exit status, is qualification.
#
# Usage: scripts/release-verdict.sh [--commit SHA] [--no-fetch] [--readback]
# --readback emits validated exact-tree evidence without producing a verdict.
# --stored-trees lists main store candidates for bootstrapping (not proof).
set -eu
# Pin before the first Git/Python/tool lookup, including the private-copy bootstrap.
rv_root=${RELEASE_VERDICT_ROOT:-${RELEASE_VERDICT_REPO:-$(CDPATH='' cd -- "$(/usr/bin/dirname "$0")/.." && pwd -P)}}
# shellcheck source=scripts/fixed-env.sh
. "$rv_root/scripts/fixed-env.sh"
if [ "${1:-}" = --check-env ]; then
	cd "$rv_root/scripts"
	exec python3 -B -m suite-metrics runtime-environment
fi
# Run from a private copy (ompkit-6xxhu): a running sh reads its script as it goes, so a commit that
# rewrites this file while a verdict runs (e78aa29091 did, 2026-11-01) would feed the live run new bytes
# at old offsets. exec keeps the pid, so the lock still names this process; the copy unlinks itself
# at once (sh keeps reading the open file).
if [ -z "${RELEASE_VERDICT_ROOT:-}" ]; then
	RELEASE_VERDICT_ROOT=$rv_root
	rv_state="$(git -C "$RELEASE_VERDICT_ROOT" rev-parse --absolute-git-dir)/omp-kit"
	mkdir -p "$rv_state"
	rv_copy="$rv_state/release-verdict.run.$$.sh"
	cp "$0" "$rv_copy"
	RELEASE_VERDICT_ROOT=$RELEASE_VERDICT_ROOT RELEASE_VERDICT_COPY=$rv_copy exec sh "$rv_copy" "$@"
fi
[ -z "${RELEASE_VERDICT_COPY:-}" ] || rm -f "$RELEASE_VERDICT_COPY"
ROOT=$RELEASE_VERDICT_ROOT
# Children (the suite runs fixture copies of this script) must take their own copy of their own repo.
unset RELEASE_VERDICT_ROOT RELEASE_VERDICT_COPY RELEASE_VERDICT_REPO
COMMIT=""
FETCH=1
READBACK=0
while [ $# -gt 0 ]; do
	case "$1" in
		--commit) COMMIT=${2:-}; shift 2 ;;
		--no-fetch) FETCH=0; shift ;;
		-h|--help) sed -n '2,33p' "$0"; exit 0 ;;
		--readback) READBACK=1; shift ;;
		--stored-trees)
			if [ -f "$ROOT/scripts/full-suite-verdict-store.py" ]; then
				python3 -B - "$ROOT" <<'PY'
from importlib import import_module
from pathlib import Path
import sys

root = Path(sys.argv[1])
sys.path.insert(0, str(root / "scripts"))
store = import_module("full-suite-verdict-store")
for path in store.cache_directory(root, None).glob("*.main.*.json"):
    print(path.name.partition(".")[0])
PY
			fi
			exit ;;
		*) printf 'release-verdict: unknown argument: %s\n' "$1" >&2; exit 2 ;;
	esac
done
# SUITESHIMPATH1 (ompkit-774u.60.1): the publisher runs this from a seat whose PATH puts the omp-kit
# agent-bin br shim first, which turns every fixture br call red. full-suite-verdict.sh refuses such a
# PATH, so drop it before calling the runner (shared with fresh-gate.sh, SHIMPATH2).
# shellcheck source=scripts/kitlib-shimpath.sh
. "$ROOT/scripts/kitlib-shimpath.sh"
kitlib_drop_agent_bin release-verdict
resolve_head() {
	if [ -n "$COMMIT" ]; then git -C "$ROOT" rev-parse --verify "$COMMIT^{commit}"; return; fi
	[ "$FETCH" = 0 ] || git -C "$ROOT" fetch -q origin main </dev/null || :
	git -C "$ROOT" rev-parse --verify refs/remotes/origin/main
}
sha=$(resolve_head) || { printf 'release-verdict: cannot resolve the commit\n' >&2; exit 2; }
rv_parent=$(git -C "$ROOT" rev-parse --verify --quiet "$sha^1" 2>/dev/null || :)
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp WORK release-verdict || exit 1
# SUITESERIAL1 (ompkit-fp72.120.16.264): one full suite at a time machine-wide, whatever launched it. Each
# commit is judged under the suite lease (scripts/suite-lease.sh), held around its runner.
# The runner sees this enclosing lease and takes none. Release-verdict requests go first in the lease queue, so the
# release-local stage waiting on this run is never starved. A checkout whose JUDGING_FILES predate the lease
# runs without it (SUITE_LEASE_ABSENT); one whose closure lists scripts/suite-lease.sh refuses when it is missing.
rv_lease=0
if [ -f "$ROOT/scripts/suite-lease.sh" ]; then
	SUITE_LEASE_LIB="$ROOT/scripts"
	# shellcheck source=scripts/suite-lease.sh
	. "$ROOT/scripts/suite-lease.sh"
	rv_lease=1
else
	rv_closure=''
	if [ -f "$ROOT/scripts/suite-metrics.py" ]; then
		rv_closure=$(PYTHONPATH="$ROOT/scripts" python3 -B -m suite-metrics judging-files) || {
			printf 'release-verdict: the judging closure of %s is unreadable\n' "$ROOT" >&2; exit 1;
		}
	fi
	if printf '%s\n' "$rv_closure" | grep -qx 'scripts/suite-lease.sh'; then
		printf 'release-verdict: SUITE_LEASE_MISSING: scripts/suite-lease.sh is absent from %s, but its JUDGING_FILES list it\n' "$ROOT" >&2
		exit 1
	fi
	printf 'release-verdict: SUITE_LEASE_ABSENT: %s predates scripts/suite-lease.sh, so this run takes no suite lease\n' "$ROOT"
fi
# RELFAST1: wall-clock runner intervals, matching release-local's substep format.
substep_start() {
	rv_substep_t0=$(date +%s)
	printf '== substep %s start=%s\n' "$1" "$rv_substep_t0"
}
substep_end() {
	rv_substep_t1=$(date +%s)
	printf '== substep %s took %ss start=%s end=%s\n' "$1" "$((rv_substep_t1 - $2))" "$2" "$rv_substep_t1"
}
tree="$WORK/tree.$sha"
substep_start verdict.archive-export
mkdir -p "$tree"
git -C "$ROOT" archive --format=tar -o "$WORK/source.tar" "$sha"
tar -xf "$WORK/source.tar" -C "$tree"
substep_end verdict.archive-export "$rv_substep_t0"
rv_tree=$(git -C "$ROOT" rev-parse "$sha^{tree}") || exit 2
# Historical trees carry a verdict store without the enrolled K reader arguments. Probe the
# exported reader's CLI so historical --readback and cached-verdict reuse keep their legacy call
# shape while current trees stay fail-closed through the enrolled arguments.
rv_store_k=0
if [ -f "$tree/scripts/full-suite-verdict-store.py" ] && \
	python3 -B "$tree/scripts/full-suite-verdict-store.py" require-pass --help 2>/dev/null | grep -q -- '--require-k'; then
	rv_store_k=1
fi
# A producer rc is never a verdict. Use the same exact-key lookup and record
# validator as require-pass, and describe only the evidence that lookup accepted.
if [ "$READBACK" = 1 ]; then
	if [ ! -f "$tree/scripts/full-suite-verdict-store.py" ]; then
		printf 'null\n'
		exit 0
	fi
	env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u BEADS_DB -u BEADS_DIR TMPDIR="$WORK" \
		python3 -B - "$ROOT" "$tree" "$rv_tree" "$sha" "$rv_parent" "$rv_store_k" <<'PY'
from importlib import import_module
import json
from pathlib import Path
import sys

repo, judge_root = map(Path, sys.argv[1:3])
tree = sys.argv[3]
commit = sys.argv[4]
parent = sys.argv[5] or None
store_k = sys.argv[6] == "1"
sys.path.insert(0, str(judge_root / "scripts"))
store = import_module("full-suite-verdict-store")
store.load_metrics(judge_root).pin_runtime()
checks = store.judge_identity(judge_root)
runtime = store.runtime_identity(judge_root)
if store_k:
    entry, reason = store.lookup(repo, tree, "main", checks, runtime, judge_root=judge_root,
                                 cache_dir=None, suite_root=judge_root, commit=commit,
                                 parent=parent, require_k=True)
else:
    entry, reason = store.lookup(repo, tree, "main", checks, runtime, judge_root=judge_root,
                                 cache_dir=None, suite_root=judge_root, commit=None)
result = None
if entry is not None:
    result = {"result": entry["verdict"]}
    digest = entry["evidence"].get("long_tier_manifest_sha256")
    if digest is not None:
        result["long_tier_manifest_sha256"] = digest
    if entry["verdict"] == "FAIL":
        flakes = {item["file"] for item in entry.get("flakes", [])}
        result["file"] = next((row["path"] for row in entry["evidence"]["files"]
                               if row["rc"] != 0 and row["path"] not in flakes), None)
        result["log"] = str(store.cache_directory(repo, None) / (store.record_key(tree, "main", checks, runtime) + ".log"))
elif reason.startswith("K_EVIDENCE_"):
    result = {"result": None, "reason": reason}
print(json.dumps(result))
PY
	exit
fi
# A complete exact-tree verdict (including FAIL) needs no suite lease.
main_result=''
substep_start verdict.store-lookup
if [ -f "$tree/scripts/full-suite-verdict-store.py" ]; then
	if [ "$rv_store_k" = 1 ]; then
		if [ -n "$rv_parent" ]; then
			main_result=$(env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u BEADS_DB -u BEADS_DIR TMPDIR="$WORK" \
				python3 -B "$tree/scripts/full-suite-verdict-store.py" require-pass --repo "$ROOT" \
				--tree "$rv_tree" --role main --judge-root "$tree" --suite-root "$tree" \
				--commit "$sha" --parent "$rv_parent" 2>/dev/null) || :
		else
			main_result=$(env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u BEADS_DB -u BEADS_DIR TMPDIR="$WORK" \
				python3 -B "$tree/scripts/full-suite-verdict-store.py" require-pass --repo "$ROOT" \
				--tree "$rv_tree" --role main --judge-root "$tree" --suite-root "$tree" \
				--commit "$sha" 2>/dev/null) || :
		fi
	else
		main_result=$(env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u BEADS_DB -u BEADS_DIR TMPDIR="$WORK" \
			python3 -B "$tree/scripts/full-suite-verdict-store.py" require-pass --repo "$ROOT" \
			--tree "$rv_tree" --role main --judge-root "$tree" --suite-root "$tree" 2>/dev/null) || :
	fi
fi
substep_end verdict.store-lookup "$rv_substep_t0"
case "$main_result" in
	PASS|FAIL)
		printf 'release-verdict: VERDICT reusing exact-tree main %s for %s\n' "$main_result" "$sha"
		[ "$main_result" = PASS ] && exit 0
		exit 1 ;;
esac
if [ "$rv_lease" = 1 ]; then
	lease_rc=0
	substep_start verdict.suite-lease-wait
	# Queue into the existing machine lease, then let the runner's existing
	# readback see any exact verdict written while this producer waited.
	suite_lease_take release-verdict "$rv_tree" main "$sha" "${FULL_SUITE_VERDICT_CACHE_DIR:-}" 0 '' || lease_rc=$?
	substep_end verdict.suite-lease-wait "$rv_substep_t0"
	if [ "$lease_rc" != 0 ]; then
		printf 'release-verdict: %s not judged: no suite lease (rc=%s)\n' "$sha" "$lease_rc"
		exit "$lease_rc"
	fi
	printf 'release-verdict: suite lease %s for %s (%s)\n' "$SUITE_LEASE_STATE" "$sha" "$SUITE_LEASE_DETAIL"
fi
printf 'release-verdict: judging %s with its own runner\n' "$sha"
rc=0
substep_start verdict.main-judge
env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u BEADS_DB -u BEADS_DIR TMPDIR="$WORK" \
	FULL_SUITE_REMOTE="${FULL_SUITE_REMOTE:-1}" OMP_KIT_RELEASE_K="${OMP_KIT_RELEASE_K:-1}" \
	sh "$tree/scripts/full-suite-verdict.sh" --repo "$ROOT" --commit "$sha" --judge-role main </dev/null || rc=$?
substep_end verdict.main-judge "$rv_substep_t0"
printf 'release-verdict: %s producer_rc=%s\n' "$sha" "$rc"
exit "$rc"
