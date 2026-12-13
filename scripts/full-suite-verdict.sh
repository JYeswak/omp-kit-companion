#!/bin/sh
# Every unquoted expansion in this file splits newline-separated archive-relative paths with no
# spaces.
# shellcheck disable=SC2086
# full-suite-verdict.sh -- require and cache the full-suite verdict for an exact candidate tree.
# (ompkit-rhy9.12)
#
# Usage:
#   scripts/full-suite-verdict.sh --repo ROOT --commit SHA [--judge-role base|main]
#     [--archive-dir DIR] [--cache-dir DIR] [--focused-passed FILE] [--rerun-reason TEXT]
#
# The complete declared repo suite runs against the exact-commit archive: every bun test under
# tests/cli, tests/fleet-guard, tests/pipeline, extensions and src, every shell suite tests/cli/*.test.sh, and every python suite
# tests/cli + tests/scripts + tests/kit-gate (*_test.py, *.test.py). Only a complete measured run can be PASS.
# Main-role failures in at most three files get one local rerun under the same suite lease (RELFLAKE1).
# Rows of scripts/gate-ci-only.tsv stay excluded from base-role local checks.
# Main-role qualification runs every declared file, including those rows.
#
# The verdict store is shared by clones of the same repository and configured outside every
# checkout. A record is keyed by exact candidate tree, judge role, complete judging-code identity,
# and runtime identity. `base` judges a proposed commit using the base revision's gate; `main`
# judges a commit already on main using its own gate. The two roles never satisfy each other's
# lookup.
# Only complete suite runs are recorded. Missing, corrupt, timed-out or incomplete evidence is a
# miss. A complete FAIL is reusable as FAIL but never as PASS. `--rerun-reason TEXT` reruns a
# cached FAIL and retains the superseded record and log.
# OMPUPDATE1 (ompkit-8a3hp): the runtime identity is probed before the suite. When OMP resolves another
# release after it (an update mid-run), the run prints `FULL-SUITE: UNVERIFIED runtime changed; nothing
# cached`, writes no record and no log, and exits 2. Match that line, not the status: usage errors exit 2 too.
# FULL_SUITE_VERDICT_CACHE_DIR overrides the configured store for isolated tests and operators.
# Otherwise scripts/full-suite-verdict-store.py uses
# $XDG_CONFIG_HOME/omp-kit/full-suite-verdict.json and $XDG_STATE_HOME/omp-kit/full-suite-verdicts.
# Files share FULL_SUITE_JOBS workers (default ncpu/4 clamped to 2..6; see the measurement at pool_default),
# and no width exceeds 6 (SUITESERIAL1).
# Unknown files run first, then longest recorded elapsed time for this judge/role.
# Suite bound: FULL_SUITE_TIMEOUT_SECS (default 1800). The suite runs at nice 10 inside the gate's
# own admission; it takes no heavy slot.
# SUITESERIAL1 (ompkit-fp72.120.16.264): a run that needs a suite takes the machine-wide suite lease
# (scripts/suite-lease.sh) after the cache misses; a request for the exact tree and role of the running
# holder joins it and reads its verdict, and any other waits in a bounded queue or exits 75 with
# SUITE_LEASE_QUEUE_FULL or SUITE_LEASE_WAIT_TIMEOUT. Cache hits take no lease. A judge whose
# JUDGING_FILES predate the lease prints SUITE_LEASE_ABSENT and runs unserialized; one whose closure
# lists scripts/suite-lease.sh refuses when it is missing.
# SUITEREMOTE1 (ompkit-qsktr): when rch lists Linux workers that scripts/suite-worker-setup.sh brought to CI
# parity, scripts/full-suite-remote.py runs every declared file except the store's local-required set (the
# macOS-only files) on those workers, sharded longest-first from the exact `git archive` of the candidate,
# while this host runs the local-required files in its own pool. Each worker runs this same script in shard
# mode (--shard-files LIST --shard-out DIR: the listed files only, no store, no lease, no verdict). The one
# record keeps this host's runtime key and lists every worker shard with its own runtime and producer under
# evidence.remote; the store validates each subset against its own producer. Any shard that does not finish
# with complete evidence ends the run with no verdict (never PASS). A tiered main run with any
# Linux files refuses if the adapter is disabled or workers are unavailable; legacy untiered runs
# retain their announced local fallback. release-verdict.sh opts into the remote adapter.
set -eu
umask 077
SCRIPT_DIR=$(CDPATH='' cd -- "$(/usr/bin/dirname "$0")" && pwd -P)
# shellcheck source=scripts/fixed-env.sh
. "$SCRIPT_DIR/fixed-env.sh"
# shellcheck source=scripts/kitlib-proc.sh
. "$SCRIPT_DIR/kitlib-proc.sh"
run_started_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
load_start=$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))')
ROOT=
COMMIT=
ARCHIVE_DIR=
CACHE_DIR=
RERUN_REASON=
RERUN=0
JUDGE_ROLE=base
TIMEOUT_SECS=${FULL_SUITE_TIMEOUT_SECS:-1800}
FOCUSED_PASSED=
CHECK_ENV=0
SHARD_FILES=
SHARD_OUT=
usage() {
	echo "usage: full-suite-verdict.sh --repo ROOT --commit SHA [--judge-role base|main] [--archive-dir DIR] [--cache-dir DIR] [--focused-passed FILE] [--rerun-reason TEXT]" >&2
	echo "       full-suite-verdict.sh --repo ROOT --commit SHA --judge-role ROLE --archive-dir DIR --shard-files LIST --shard-out DIR   (worker shard)" >&2
	echo "       full-suite-verdict.sh --check-env   (run only the environment guard below)" >&2
}

fail() {
	echo "FULL-SUITE: RED: $*" >&2
	return 1
}

while [ "$#" -gt 0 ]; do
	case "$1" in
		--repo) [ "$#" -ge 2 ] || { usage; exit 2; }; ROOT=$2; shift 2 ;;
		--commit) [ "$#" -ge 2 ] || { usage; exit 2; }; COMMIT=$2; shift 2 ;;
		--judge-role) [ "$#" -ge 2 ] || { usage; exit 2; }; JUDGE_ROLE=$2; shift 2 ;;
		--archive-dir) [ "$#" -ge 2 ] || { usage; exit 2; }; ARCHIVE_DIR=$2; shift 2 ;;
		--cache-dir) [ "$#" -ge 2 ] || { usage; exit 2; }; CACHE_DIR=$2; shift 2 ;;
		--rerun-reason) [ "$#" -ge 2 ] || { usage; exit 2; }; RERUN=1; RERUN_REASON=$2; shift 2 ;;
		--focused-passed) [ "$#" -ge 2 ] || { usage; exit 2; }; FOCUSED_PASSED=$2; shift 2 ;;
		--shard-files) [ "$#" -ge 2 ] || { usage; exit 2; }; SHARD_FILES=$2; shift 2 ;;
		--shard-out) [ "$#" -ge 2 ] || { usage; exit 2; }; SHARD_OUT=$2; shift 2 ;;
		--check-env) CHECK_ENV=1; shift ;;
		-h|--help) usage; exit 0 ;;
		*) usage; exit 2 ;;
	esac
done
# SUITESHIMPATH1 (ompkit-774u.60.1): a seat PATH puts the omp-kit agent-bin br shim first; every fixture
# br call then hits the live shim and is refused, so the suite goes red for the environment, not the tree
# (bun_fail=99 on 2026-11-02, again 2026-11-04). Refuse before the runtime identity or any suite, with no
# verdict written. The agent-bin dir is $HOME/.local/share/omp-kit/agent-bin, the path
# scripts/agent-spawn-env.sh installs; any br whose realpath ends in scripts/br-shim.sh is refused too.
shim_agent_bin="${HOME:-}/.local/share/omp-kit/agent-bin"
shim_br=$(command -v br 2>/dev/null) || shim_br=
if [ -n "$shim_br" ]; then
	shim_dir=$(CDPATH='' cd -- "$(dirname -- "$shim_br")" 2>/dev/null && pwd -P) || shim_dir=$(dirname -- "$shim_br")
	shim_real=$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$shim_br" 2>/dev/null) || shim_real=$shim_br
	shim_bin_real=$(CDPATH='' cd -- "$shim_agent_bin" 2>/dev/null && pwd -P) || shim_bin_real=$shim_agent_bin
	case "$shim_dir|$shim_real" in
		"$shim_bin_real|"*|*"|"*/scripts/br-shim.sh)
			echo "FULL_SUITE_SHIM_PATH: br resolves to $shim_br; remove $(dirname -- "$shim_br") from PATH" >&2
			exit 2 ;;
	esac
fi
if [ "$CHECK_ENV" = 1 ]; then
	(cd "$SCRIPT_DIR" && python3 -B -m suite-metrics runtime-environment)
	exit 0
fi
if [ -z "$ROOT" ] || [ -z "$COMMIT" ]; then
	usage
	exit 2
fi
# VERDICTREPOABS1 (ompkit-fp72.120.16.189): a relative --repo stops resolving once the suite runner changes directory
# (it sourced ./var/agent-tmp/.../kitlib-tmp.sh and ended RED with no evidence), so resolve it once, physically.
ROOT_ARG=$ROOT
ROOT=$(CDPATH='' cd -- "$ROOT_ARG" 2>/dev/null && pwd -P) || { echo "full-suite-verdict: --repo $ROOT_ARG is not a directory" >&2; exit 2; }
if [ "$RERUN" = 1 ] && [ -z "$RERUN_REASON" ]; then
	fail "--rerun-reason needs a non-empty reason; the cached verdict is kept and nothing reruns"
	exit 1
fi
case "$TIMEOUT_SECS" in ''|*[!0-9]*|0) fail "FULL_SUITE_TIMEOUT_SECS must be a positive integer" ; exit 1 ;; esac
# No suite may block on stdin (pre-push hooks inherit a pipe whose writer never closes).
exec </dev/null
# HERMETIC1-B: discard caller authority before Git probes and suite execution, not the requested verdict.
unset GIT_DIR GIT_WORK_TREE BEADS_DB BEADS_DIR
case "$JUDGE_ROLE" in base|main) ;; *) fail "--judge-role must be base or main"; exit 2 ;; esac
# SUITEREMOTE1: a worker shard judges exactly its listed files in a caller-supplied archive and writes their
# rows to --shard-out; it reads and writes no verdict store and takes no lease (its coordinator holds one).
if [ -n "$SHARD_FILES$SHARD_OUT" ]; then
	if [ -z "$SHARD_FILES" ] || [ -z "$SHARD_OUT" ] || [ -z "$ARCHIVE_DIR" ]; then usage; exit 2; fi
	[ -f "$SHARD_FILES" ] || { fail "--shard-files $SHARD_FILES is not a file"; exit 2; }
	if [ -n "$FOCUSED_PASSED" ] || [ "$RERUN" != 0 ]; then fail "a shard takes no focused report and no rerun"; exit 2; fi
	mkdir -p "$SHARD_OUT" || { fail "cannot create --shard-out $SHARD_OUT"; exit 1; }
	SHARD_OUT=$(CDPATH='' cd -- "$SHARD_OUT" && pwd -P)
	SHARD_FILES="$(CDPATH='' cd -- "$(dirname -- "$SHARD_FILES")" && pwd -P)/$(basename -- "$SHARD_FILES")"
fi

command -v bun >/dev/null 2>&1 || { fail "bun is not on PATH; the full suite cannot run"; exit 1; }
command -v python3 >/dev/null 2>&1 || { fail "python3 is not on PATH; verdict evidence cannot be recorded"; exit 1; }

type=$(git -C "$ROOT" cat-file -t "$COMMIT" 2>/dev/null) || { fail "candidate $COMMIT is not a git object in $ROOT"; exit 1; }
[ "$type" = "commit" ] || { fail "candidate $COMMIT is a $type, not a commit"; exit 1; }
# FULLSHA1: an abbreviated or symbolic --commit (HEAD, a branch, a 12-hex prefix) is resolved to its full object name
# once, here. Every later use hands COMMIT to another process, and a main-role shard's `git fetch --depth 1 <sha>`
# fails on an abbreviation (2026-11-20), so the verdict records and forwards only the full name.
COMMIT=$(git -C "$ROOT" rev-parse --verify "$COMMIT^{commit}" 2>/dev/null) || { fail "candidate $COMMIT does not resolve to one commit in $ROOT"; exit 1; }
tree=$(git -C "$ROOT" rev-parse "$COMMIT^{tree}" 2>/dev/null) || { fail "candidate $COMMIT has no readable tree"; exit 1; }
case "$tree" in *[!0-9a-f]*|???????????????????????????????????????) fail "candidate tree hash is not hex: $tree"; exit 1 ;; esac
[ "${#tree}" -ge 40 ] || { fail "candidate tree hash is too short: $tree"; exit 1; }

# Judge identity is fixed across checkout and archive invocations. The helper owns identity,
# runtime, repository-store resolution and validation so every producer and reader agrees.
[ -f "$SCRIPT_DIR/full-suite-verdict.sh" ] || { fail "judging script is absent beside the gate"; exit 1; }
[ -f "$SCRIPT_DIR/full-suite-verdict-store.py" ] || { fail "verdict store helper is absent beside the gate"; exit 1; }
[ -f "$SCRIPT_DIR/fresh-gate.sh" ] || { fail "scripts/fresh-gate.sh is absent beside the gate"; exit 1; }
# SUITESERIAL1: a judge whose JUDGING_FILES list the suite lease must carry it; only a closure that
# predates the lease (an old export or a partial copy of one) may run without it, and says so below.
LEASE_PRESENT=1
if [ ! -f "$SCRIPT_DIR/suite-lease.sh" ]; then
	lease_closure=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m suite-metrics judging-files) || {
		fail "the judging closure is unreadable, so a missing scripts/suite-lease.sh cannot be excused"; exit 1;
	}
	if printf '%s\n' "$lease_closure" | grep -qx 'scripts/suite-lease.sh'; then
		fail "SUITE_LEASE_MISSING: scripts/suite-lease.sh is absent beside the gate, but this judge's JUDGING_FILES list it"
		exit 1
	fi
	LEASE_PRESENT=0
fi
checks=$(python3 "$SCRIPT_DIR/suite-metrics.py" identity --root "$SCRIPT_DIR/.." --scope full) || {
	fail "the complete judging dependency identity is unreadable"; exit 1;
}
runtime=$(python3 "$SCRIPT_DIR/suite-metrics.py" runtime) || {
	fail "the complete judging runtime identity is unreadable"; exit 1;
}
RUNTIME_ENVIRONMENT=$(cd "$SCRIPT_DIR" && python3 -B -m suite-metrics runtime-environment) || exit 1
export RUNTIME_ENVIRONMENT
if [ -z "$CACHE_DIR" ]; then CACHE_DIR=${FULL_SUITE_VERDICT_CACHE_DIR:-}; fi
# An explicit store is an isolated one (tests, fixtures); its suite lease lives beside it (suite-lease.sh).
STORE_OVERRIDE=$CACHE_DIR
if [ -n "$SHARD_OUT" ]; then
	# A shard's evidence lives only in its own output directory; nothing is cached on a worker.
	entry="$SHARD_OUT/shard.json"
elif [ -n "$CACHE_DIR" ]; then
	entry=$(python3 "$SCRIPT_DIR/full-suite-verdict-store.py" path --repo "$ROOT" --tree "$tree" \
		--role "$JUDGE_ROLE" --checks "$checks" --runtime "$runtime" --judge-root "$SCRIPT_DIR/.." \
		--cache-dir "$CACHE_DIR") || { fail "cannot resolve the shared verdict record path"; exit 1; }
else
	entry=$(python3 "$SCRIPT_DIR/full-suite-verdict-store.py" path --repo "$ROOT" --tree "$tree" \
		--role "$JUDGE_ROLE" --checks "$checks" --runtime "$runtime" --judge-root "$SCRIPT_DIR/..") || {
		fail "cannot resolve the shared verdict record path"; exit 1;
	}
fi
CACHE_DIR=${entry%/*}
log_entry=${entry%.json}.log
incomplete_log="${entry%.json}.incomplete.$$.log"
timings_csv="${entry%.json}.timings.$$.csv"
mkdir -p "$CACHE_DIR" || { fail "verdict store is not writable: $CACHE_DIR"; exit 1; }

# A record is reusable only after the canonical store validates its role, judge/runtime identity,
# exact commit suite set, complete measured rows and paired log digest.
# verdict_lookup: set cached to PASS, FAIL <rc> or MISS for this exact tree, role and identity.
verdict_lookup() {
	cached=MISS
	[ -f "$entry" ] || return 0
	if ! cached=$(python3 "$SCRIPT_DIR/full-suite-verdict-store.py" lookup --repo "$ROOT" \
		--tree "$tree" --role "$JUDGE_ROLE" --checks "$checks" --runtime "$runtime" \
		--judge-root "$SCRIPT_DIR/.." --commit "$COMMIT" --cache-dir "$CACHE_DIR"); then
		fail "shared verdict lookup failed"
		exit 1
	fi
}
# verdict_reuse: report a reusable verdict and exit with it; return for a miss and for a FAIL being rerun.
verdict_reuse() {
	case "$cached" in
		PASS)
			echo "FULL-SUITE: VERDICT REUSED PASS tree=$tree role=$JUDGE_ROLE checks=$checks runtime=$runtime"
			exit 0 ;;
		FAIL*)
			[ "$RERUN" = 0 ] || return 0
			code=$(printf '%s' "$cached" | cut -d' ' -f2)
			case "$code" in ''|*[!0-9]*|0) code=1 ;; esac
			[ "$code" -gt 125 ] && code=1
			echo "FULL-SUITE: VERDICT REUSED FAIL tree=$tree role=$JUDGE_ROLE checks=$checks runtime=$runtime producer_rc=$code; the push is refused without rerun" >&2
			exit "$code" ;;
		MISS) return 0 ;;
		*) fail "shared verdict lookup returned an invalid result"; exit 1 ;;
	esac
}
cached=MISS
if [ -z "$SHARD_OUT" ]; then
	verdict_lookup
	verdict_reuse
fi
case "$cached" in
	FAIL*)
		if [ "$RERUN" = 1 ]; then
			# Preserve the complete superseded FAIL and its matching log before rerunning.
			superseded_digest=$(shasum -a 256 "$entry" | cut -d' ' -f1) || {
				fail "cached verdict is unreadable; the cached FAIL is kept and nothing reruns"; exit 1;
			}
			[ -n "$superseded_digest" ] || {
				fail "cached verdict is unreadable; the cached FAIL is kept and nothing reruns"; exit 1;
			}
			superseded_stamp=$(date -u +%Y-%m-%dT%H:%M:%SZ) || {
				fail "the clock is unreadable; the cached FAIL is kept and nothing reruns"; exit 1;
			}
			SUPERSEDED_BASE="${entry%.json}.superseded-$superseded_stamp"
			cp "$entry" "$SUPERSEDED_BASE.json" || {
				fail "cannot keep the superseded verdict; the cached FAIL is kept and nothing reruns"; exit 1;
			}
			cp "$log_entry" "$SUPERSEDED_BASE.log" || {
				rm -f "$SUPERSEDED_BASE.json"
				fail "cannot keep the superseded log; the cached FAIL is kept and nothing reruns"; exit 1;
			}
			RERUN_ACTOR=${AGENT_NAME:-${USER:-unknown}}
			[ -n "$RERUN_ACTOR" ] || RERUN_ACTOR=unknown
			export SUPERSEDED_DIGEST="$superseded_digest" SUPERSEDED_FILE="$SUPERSEDED_BASE.json"
			echo "FULL-SUITE: RERUN reason='$RERUN_REASON' actor='$RERUN_ACTOR' superseded=$SUPERSEDED_BASE.json; running the complete suite again"
		fi ;;
	*) [ -n "$SHARD_OUT" ] || echo "FULL-SUITE: cache miss for tree $tree role=$JUDGE_ROLE (no reusable verdict); running the complete suite" ;;
esac

# SUITESERIAL1 (ompkit-fp72.120.16.264): one full suite at a time machine-wide, whatever launched it
# (scripts/suite-lease.sh). A cache hit never reaches here. kitlib-tmp.sh is sourced once, here: the lease
# registers its release in kitlib's exit registry, and a second source would reset that registry.
# shellcheck source=scripts/kitlib-tmp.sh
. "$SCRIPT_DIR/kitlib-tmp.sh"
if [ -n "$SHARD_OUT" ]; then
	echo "FULL-SUITE: shard of tree $tree role=$JUDGE_ROLE; its coordinator holds the suite lease"
elif [ "$LEASE_PRESENT" = 0 ]; then
	echo "FULL-SUITE: SUITE_LEASE_ABSENT: this judge's JUDGING_FILES predate scripts/suite-lease.sh, so this run takes no suite lease and may overlap another suite"
else
	SUITE_LEASE_LIB=$SCRIPT_DIR
	# shellcheck source=scripts/suite-lease.sh
	. "$SCRIPT_DIR/suite-lease.sh"
	lease_store=''
	[ -z "$STORE_OVERRIDE" ] || lease_store=$CACHE_DIR
	# A rerun is explicit: it never joins another run's verdict. Otherwise the request joins a holder judging
	# this exact tree and role, or returns as soon as this record appears.
	lease_join=1
	lease_entry=$entry
	if [ "$RERUN" = 1 ]; then lease_join=0; lease_entry=''; fi
	lease_rc=0
	suite_lease_take full-suite-verdict "$tree" "$JUDGE_ROLE" "$COMMIT" "$lease_store" "$lease_join" "$lease_entry" || lease_rc=$?
	if [ "$lease_rc" = 0 ] && [ "$SUITE_LEASE_STATE" = joined ]; then
		echo "FULL-SUITE: JOINED the suite run for tree $tree role=$JUDGE_ROLE ($SUITE_LEASE_DETAIL); reading its verdict"
		verdict_lookup
		verdict_reuse
		echo "FULL-SUITE: the joined run left no reusable verdict for tree $tree role=$JUDGE_ROLE; queueing for a run of its own"
		suite_lease_take full-suite-verdict "$tree" "$JUDGE_ROLE" "$COMMIT" "$lease_store" 0 '' || lease_rc=$?
	fi
	if [ "$lease_rc" != 0 ]; then
		echo "FULL-SUITE: REFUSED: no suite lease for tree $tree role=$JUDGE_ROLE (rc=$lease_rc); no suite ran and nothing was cached" >&2
		exit "$lease_rc"
	fi
	case "$SUITE_LEASE_STATE" in
		held)
			echo "FULL-SUITE: suite lease held by run $$ for tree $tree role=$JUDGE_ROLE ($SUITE_LEASE_DETAIL)"
			# A run for this exact tree may have recorded its verdict while this one queued.
			if [ "$RERUN" = 0 ]; then
				verdict_lookup
				verdict_reuse
			fi ;;
		nested) echo "FULL-SUITE: suite lease held by the enclosing run ($SUITE_LEASE_DETAIL); this nested run takes none" ;;
		*) fail "suite lease ended in state '$SUITE_LEASE_STATE'"; exit 75 ;;
	esac
fi

# The exact-commit archive under judgment. A caller-supplied archive (the pre-push gate's
# candidate extract) is used as is; otherwise the candidate is exported from git objects only,
# never the working tree.
OWN_ARCHIVE=0
if [ -z "$ARCHIVE_DIR" ]; then
	WORK_PARENT="$ROOT/var/agent-tmp"
	mkdir -p "$WORK_PARENT" || { fail "cannot stage the candidate archive"; exit 1; }
	export KITLIB_TMP_ROOT="$WORK_PARENT"
	# kitlib-tmp.sh is already sourced (SUITESERIAL1, above).
	kitlib_tmp ARCHIVE_DIR full-suite-verdict || { fail "cannot stage the candidate archive"; exit 1; }
	OWN_ARCHIVE=1
fi
cleanup_archive() {
	if [ "$OWN_ARCHIVE" = 1 ]; then kitlib_tmp_cleanup "$ARCHIVE_DIR" 2>/dev/null || :; fi
	return 0
}
if [ "$OWN_ARCHIVE" = 1 ] && ! git -C "$ROOT" archive "$COMMIT" | tar -xf - -C "$ARCHIVE_DIR"; then
	cleanup_archive
	fail "cannot export candidate $COMMIT"
	exit 1
fi
if [ ! -d "$ARCHIVE_DIR/tests" ]; then
	cleanup_archive
	fail "candidate archive has no tests/ tree"
	exit 1
fi
# JUDGEIDENT1: a main-role verdict qualifies the tree it judges with that tree's own judge. The judging closure is the
# scripts this run executes (SCRIPT_DIR) and ships to every shard; launched from another checkout (the canonical working
# directory sat on a stale HEAD: no CATALOG1, no FULLSHA1) it judges a different suite and produces a record no release
# can read back. Compare the closure's identity over the candidate's own files with this judge's and refuse a mismatch.
# A candidate tree that carries no judging closure at all (a fixture, never a release) has no identity to compare: its
# identity is unreadable and it is left to the reader's own judge-root check.
if [ "$JUDGE_ROLE" = main ] && [ -z "$SHARD_OUT" ]; then
	candidate_checks=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m suite-metrics identity --root "$ARCHIVE_DIR" --scope full 2>/dev/null) || candidate_checks=
	if [ -n "$candidate_checks" ] && [ "$candidate_checks" != "$checks" ]; then
		cleanup_archive
		fail "JUDGE_NOT_CANDIDATE: this run's judging scripts ($SCRIPT_DIR) are not byte-identical to the candidate's own (judge $checks, candidate $candidate_checks); launch scripts/full-suite-verdict.sh from a clean checkout of $COMMIT"
		exit 1
	fi
fi
if [ "$JUDGE_ROLE" = main ]; then
	# Packaging journeys archive the exact source commit from the qualification export.
	git -C "$ARCHIVE_DIR" -c init.defaultBranch=main init -q
	git -C "$ARCHIVE_DIR" fetch -q --depth 1 "$ROOT" "$COMMIT"
fi

# release-test-tiers-v1
# Exact candidate runner capability, never manifest presence, selects scoped main coverage.
tier_manifest_sha=
tier_probe=1
if [ "$JUDGE_ROLE" = main ]; then
	tier_probe=0
	git -C "$ROOT" grep -q -e '^# release-test-tiers-v1$' "$COMMIT" -- scripts/full-suite-verdict.sh || tier_probe=$?
	if [ "$tier_probe" -gt 1 ]; then cleanup_archive; fail "cannot read the exact suite runner" || exit 2; fi
fi
if [ "$tier_probe" = 0 ]; then
	if [ -z "$SHARD_OUT" ] && [ "$(uname -s)" = Darwin ]; then
		if ! PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-remote runtime --check-role; then
			cleanup_archive
			fail "RELEASE_ROLE_DRIFT: Studio tools did not verify against the test-role pins; no tests started" || exit 75
		fi
	fi
	[ -z "$FOCUSED_PASSED" ] || { cleanup_archive; fail "release-set main requires its own measurements" || exit 2; }
	bun_files=''; shell_suites=''; py_suites=''
	tier_manifest=.github/release-test-tiers.json
	if ! candidate_manifest=$(git -C "$ROOT" rev-parse --verify "$COMMIT:$tier_manifest") ||
		! staged_manifest=$(git -C "$ROOT" hash-object "$ARCHIVE_DIR/$tier_manifest") ||
		[ "$candidate_manifest" != "$staged_manifest" ]; then
		cleanup_archive
		fail "RELEASE_TIER_INVALID: staged manifest differs from the exact candidate" || exit 2
	fi
	if ! tier_selection=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-verdict-store tier-selection \
		--suite-root "$ARCHIVE_DIR"); then
		cleanup_archive
		fail "RELEASE_TIER_INVALID: cannot read generated release tiers" || exit 2
	fi
	set -- $tier_selection
	tier_manifest_sha=$1; shift
	for candidate do
		case "$candidate" in
			*.test.ts) bun_files="$bun_files $candidate" ;;
			*.test.sh) shell_suites="$shell_suites $candidate" ;;
			*.py) py_suites="$py_suites $candidate" ;;
		esac
	done
	printf 'FULL-SUITE: RELEASE_SET manifest_sha256=%s files=%s\n' "$tier_manifest_sha" "$#"
else
bun_files=""
if [ -d "$ARCHIVE_DIR/tests/cli" ]; then
	bun_files="$bun_files $(cd "$ARCHIVE_DIR" && find tests/cli -name '*.test.ts' -not -path '*/var/agent-tmp/*' | sort)"
fi
if [ -d "$ARCHIVE_DIR/tests/fleet-guard" ]; then
	bun_files="$bun_files $(cd "$ARCHIVE_DIR" && find tests/fleet-guard -name '*.test.ts' -not -path '*/var/agent-tmp/*' | sort)"
fi
# PIPELINEROOT1 (measured 2026-12-10): the store declares tests/pipeline (`declared_suite_files`) and the
# remote coordinator shards from that set, but this enumeration omitted the root - so every shard handed a
# pipeline file died with `shard file ... is not in the candidate's declared suite`, the coordinator returned
# rc=1, and EVERY code land fell back to running its whole affected set locally (`remote-unavailable: the
# shards did not finish with complete evidence`). Two such falls back were 41 files / 191 tests and 81 files /
# 557 tests, hours of land latency. Keep this list in parity with the store.
if [ -d "$ARCHIVE_DIR/tests/pipeline" ]; then
	bun_files="$bun_files $(cd "$ARCHIVE_DIR" && find tests/pipeline -name '*.test.ts' -not -path '*/var/agent-tmp/*' | sort)"
fi
# CATALOG1: no CI group runs extensions/ or src/ Bun tests or the tests/kit-gate Python suite, so before this the
# verdict never judged them; the declared catalog (full-suite-verdict-store.py declared_suite_files) names the same
# roots and the record is refused when the two differ.
for bun_root in extensions src; do
	if [ -d "$ARCHIVE_DIR/$bun_root" ]; then
		bun_files="$bun_files $(cd "$ARCHIVE_DIR" && find "$bun_root" -name '*.test.ts' -not -path '*/var/agent-tmp/*' | sort)"
	fi
done
shell_suites=""
if [ -d "$ARCHIVE_DIR/tests/cli" ]; then
	shell_suites=$(cd "$ARCHIVE_DIR" && find tests/cli -maxdepth 1 -name '*.test.sh' | sort)
fi
py_suites=""
for pydir in tests/cli tests/scripts tests/kit-gate; do
	if [ -d "$ARCHIVE_DIR/$pydir" ]; then
		found=$(cd "$ARCHIVE_DIR" && find "$pydir" -maxdepth 1 \( -name '*_test.py' -o -name '*.test.py' \) | sort)
		py_suites="$py_suites $found"
	fi
done
fi
# The separate legacy CI-only registry applies to base; main was selected above.
excluded=""
kept_bun=""; kept_shell=""; kept_py=""
if [ "$JUDGE_ROLE" = base ] && [ -f "$SCRIPT_DIR/gate-ci-only.tsv" ]; then
	manifest="$SCRIPT_DIR/gate-ci-only.tsv"
	for candidate in $bun_files $shell_suites $py_suites; do
		[ -n "$candidate" ] || continue
		if awk -F '\t' -v p="$candidate" 'NR > 1 && $1 == p { found=1; exit 0 } END { exit found ? 0 : 1 }' "$manifest"; then
			excluded="$excluded $candidate"
			echo "full-suite: excluded $candidate (gate-ci-only manifest; CI runs it)"
		fi
	done
fi
for candidate in $bun_files; do
	[ -n "$candidate" ] || continue
	case " $excluded " in *" $candidate "*) ;; *) kept_bun="$kept_bun $candidate" ;; esac
done
for candidate in $shell_suites; do
	[ -n "$candidate" ] || continue
	case " $excluded " in *" $candidate "*) ;; *) kept_shell="$kept_shell $candidate" ;; esac
done
for candidate in $py_suites; do
	[ -n "$candidate" ] || continue
	case " $excluded " in *" $candidate "*) ;; *) kept_py="$kept_py $candidate" ;; esac
done
set -- $kept_bun; bun_count=$#
set -- $kept_shell; shell_count=$#
set -- $kept_py; py_count=$#
set -- $excluded; excluded_count=$#
# SUITETREE1: the declared suite is the commit's own. A file enumerated from the staging directory that the commit does not
# contain (an untracked leftover in a directory passed as --archive-dir) used to reach a worker shard, which refused it
# ("not in the candidate's declared suite") only after the local stages had run; refuse it here, by name.
if [ "$JUDGE_ROLE" = main ] && [ -z "$SHARD_OUT" ]; then
	suite_names=$(printf '%s\n' $kept_bun $kept_shell $kept_py)
	commit_files=$(git -C "$ROOT" ls-tree -r --name-only "$COMMIT") || { cleanup_archive; fail "SUITE_TREE_UNREADABLE: cannot list the tree of $COMMIT in $ROOT"; exit 1; }
	suite_extra=$(printf '%s\n' "$commit_files" | SUITE_NAMES="$suite_names" awk '
		BEGIN { n = split(ENVIRON["SUITE_NAMES"], names, "\n"); for (i = 1; i <= n; i++) if (names[i] != "") want[names[i]] = 1 }
		{ delete want[$0] }
		END { for (name in want) print name }' | sort)
	if [ -n "$suite_extra" ]; then
		cleanup_archive
		fail "SUITE_NOT_IN_COMMIT: the staging directory declares files the commit does not contain (an untracked leftover in --archive-dir?): $(printf '%s' "$suite_extra" | tr '\n' ' ')"
		exit 1
	fi
fi
echo "full-suite: bun=$bun_count shell=$shell_count python=$py_count excluded_ci_only=$excluded_count"
# NODOUBLEPASS1 (ompkit-bp50d): the focused gate judged part of this same tree already. Its report
# names the tree and every file it ran GREEN; those files are subtracted from the complete suite and
# recorded as covered, so the verdict still spans the declared suite while this run pays only for
# the complement. A report for another tree, or a name the archive does not enumerate, is printed
# and ignored: nothing is subtracted on trust.
covered_bun=""; covered_shell=""; covered_py=""; covered_ignored=""
# The join decision is recorded in the verdict json (focused_join), not only on stdout a caller may drop.
focused_join="no-report"
focused_metrics=""
if [ -n "$FOCUSED_PASSED" ]; then
	if [ ! -f "$FOCUSED_PASSED" ]; then
		focused_join="absent"
		echo "full-suite: focused-passed report $FOCUSED_PASSED is absent; running the complete suite"
	else
		report_tree=$(sed -n '1s/^tree //p' "$FOCUSED_PASSED")
		report_judge=$(sed -n 's/^judge //p' "$FOCUSED_PASSED" | head -n 1)
		report_runtime=$(sed -n 's/^runtime //p' "$FOCUSED_PASSED" | head -n 1)
		own_judge=$(python3 "$SCRIPT_DIR/suite-metrics.py" identity --root "$SCRIPT_DIR/.." --scope focused) || own_judge=""
		if [ "$report_tree" != "$tree" ]; then
			focused_join="tree-mismatch:${report_tree:-?}"
			echo "full-suite: focused-passed report is for tree ${report_tree:-?}, not candidate $tree; ignored, running the complete suite"
		elif [ "$report_judge" != "$own_judge" ] || [ -z "$report_judge" ]; then
			focused_join="judge-mismatch:${report_judge:-?}"
			echo "full-suite: focused-passed report was written by judge ${report_judge:-?}, not this gate's fresh-gate.sh ${own_judge:-?}; ignored, running the complete suite"
		elif [ "$report_runtime" != "$runtime" ]; then
			focused_join="runtime-mismatch:${report_runtime:-?}"
			echo "full-suite: focused-passed report ran on runtime ${report_runtime:-?}, not $runtime; ignored, running the complete suite"
		else
			focused_join="joined"
			rest_bun=""; rest_shell=""; rest_py=""
			reported=$(grep -v -E '^(tree|judge|runtime) ' "$FOCUSED_PASSED" | awk 'NF && !seen[$0]++')
			for candidate in $kept_bun; do
				case "
$reported
" in *"
$candidate
"*) covered_bun="$covered_bun $candidate" ;; *) rest_bun="$rest_bun $candidate" ;; esac
			done
			for candidate in $kept_shell; do
				case "
$reported
" in *"
$candidate
"*) covered_shell="$covered_shell $candidate" ;; *) rest_shell="$rest_shell $candidate" ;; esac
			done
			for candidate in $kept_py; do
				case "
$reported
" in *"
$candidate
"*) covered_py="$covered_py $candidate" ;; *) rest_py="$rest_py $candidate" ;; esac
			done
			for name in $reported; do
				case " $kept_bun $kept_shell $kept_py " in *" $name "*) ;; *) covered_ignored="$covered_ignored $name"; echo "full-suite: focused-passed names $name, not in the declared suite; ignored" ;; esac
			done
			if [ -n "$covered_bun$covered_shell$covered_py" ]; then
				if METRICS="$SCRIPT_DIR/suite-metrics.py" FILE="$FOCUSED_PASSED.timings.json" \
					COVERED="$covered_bun $covered_shell $covered_py" TREE="$tree" python3 - <<'PYEOF'
import importlib.util, json, os
try:
    spec = importlib.util.spec_from_file_location("metrics", os.environ["METRICS"])
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with open(os.environ["FILE"]) as handle:
        rows = json.load(handle)
    wanted = os.environ["COVERED"].split()
    rows = [row for row in rows if row["path"] in wanted]
    assert module.complete_records(rows, wanted)
    assert all(row["rc"] == 0 and row["closure"]["tree"] == os.environ["TREE"] for row in rows)
except (OSError, ValueError, TypeError, KeyError, AssertionError):
    raise SystemExit(1)
PYEOF
				then
					focused_metrics="$FOCUSED_PASSED.timings.json"
					kept_bun=$rest_bun; kept_shell=$rest_shell; kept_py=$rest_py
				else
					focused_join="timing-record-missing"
					covered_bun=""; covered_shell=""; covered_py=""
					echo "full-suite: focused timing evidence absent or incomplete; running the complete suite"
				fi
			fi
			set -- $covered_bun; cb=$#; set -- $covered_shell; cs=$#; set -- $covered_py; cp=$#
			set -- $kept_bun; bun_count=$#
			set -- $kept_shell; shell_count=$#
			set -- $kept_py; py_count=$#
			echo "full-suite: covered by the focused pass on the same tree: bun=$cb shell=$cs python=$cp; complement bun=$bun_count shell=$shell_count python=$py_count"
		fi
	fi
fi
# SUITEREMOTE1: a shard runs exactly its listed files, each of which the candidate itself declares.
if [ -n "$SHARD_OUT" ]; then
	shard_list=$(awk 'NF' "$SHARD_FILES")
	if [ -n "$(printf '%s\n' "$shard_list" | sort | uniq -d)" ]; then cleanup_archive; fail "shard list names a file twice"; exit 1; fi
	shard_bun=""; shard_shell=""; shard_py=""
	for name in $shard_list; do
		case " $kept_bun " in *" $name "*) shard_bun="$shard_bun $name"; continue ;; esac
		case " $kept_shell " in *" $name "*) shard_shell="$shard_shell $name"; continue ;; esac
		case " $kept_py " in *" $name "*) shard_py="$shard_py $name"; continue ;; esac
		cleanup_archive
		fail "shard file $name is not in the candidate's declared suite"
		exit 1
	done
	kept_bun=$shard_bun; kept_shell=$shard_shell; kept_py=$shard_py
	set -- $kept_bun; bun_count=$#
	set -- $kept_shell; shell_count=$#
	set -- $kept_py; py_count=$#
	echo "full-suite: shard runs bun=$bun_count shell=$shell_count python=$py_count of the declared suite"
fi
if [ "$bun_count" -eq 0 ] && [ "$shell_count" -eq 0 ] && [ "$py_count" -eq 0 ]; then
	if [ -n "$covered_bun$covered_shell$covered_py" ]; then
		echo "full-suite: the focused pass covered the whole declared suite; nothing left to run"
	else
		cleanup_archive
		fail "candidate archive enumerates no runnable suite"
		exit 1
	fi
fi

# Contributor-only paths (the Bun fallback in runtime-adapter.sh) require .git, so the archive
# gets one, like the focused gate. MANIFEST.tsv is generated when absent, like the focused gate.
[ -e "$ARCHIVE_DIR/.git" ] || git -C "$ARCHIVE_DIR" init -q
if [ ! -f "$ARCHIVE_DIR/MANIFEST.tsv" ] && [ -f "$ARCHIVE_DIR/scripts/build-manifest.sh" ]; then
	if (cd "$ARCHIVE_DIR" && sh scripts/build-manifest.sh --stdout >MANIFEST.tsv); then
		echo "full-suite manifest generation: OK"
	else
		cleanup_archive
		fail "manifest generation failed"
		exit 1
	fi
fi

pool_override=${FULL_SUITE_JOBS:-${FULL_SUITE_SHELL_JOBS:-}}
if [ -n "$pool_override" ]; then
	# Normalize before numeric comparisons: 00 is zero, and a long digit string must not overflow test(1).
	pool_override=${pool_override#"${pool_override%%[!0]*}"}
	case "$pool_override" in
		''|*[!0-9]*) cleanup_archive; fail "FULL_SUITE_PREFLIGHT_CONFIG: FULL_SUITE_JOBS must be a positive integer; no suite started"; exit 1 ;;
	esac
fi

# SUITEREMOTE1: hand everything but the store's local-required (macOS-only) files to ready Linux workers.
# plan exits 0 with an assignment, 3 when there are no admitted workers, or a nonzero failure.
# Only an untiered run can fall back to judging Linux files here.
REMOTE_DIR=""
remote_bun=""; remote_shell=""; remote_py=""
if [ -z "$SHARD_OUT" ] && [ -n "$kept_bun$kept_shell$kept_py" ]; then
	if [ "${FULL_SUITE_REMOTE:-}" != 1 ]; then
		if [ -n "$tier_manifest_sha" ]; then
			if ! local_names=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-verdict-store local-required \
				--suite-root "$ARCHIVE_DIR" --release-set); then
				cleanup_archive; fail "the release local-required file set is unreadable"; exit 1
			fi
			local_names=" $(printf '%s\n' "$local_names" | tr '\n' ' ')"
			for remote_name in $kept_bun $kept_shell $kept_py; do
				case "$local_names" in
					*" $remote_name "*) ;;
					*) cleanup_archive
					   fail "RELEASE_WORKER_UNAVAILABLE: remote execution is required for $remote_name; no local fallback" || exit 75 ;;
				esac
			done
		fi
		echo "FULL-SUITE: REMOTE: off (FULL_SUITE_REMOTE=${FULL_SUITE_REMOTE:-unset}; set 1 to use workers); running the complete suite on this host"
	elif [ ! -f "$SCRIPT_DIR/full-suite-remote.py" ]; then
		if [ -n "$tier_manifest_sha" ]; then
			cleanup_archive; fail "RELEASE_WORKER_UNAVAILABLE: no remote runner; no local fallback" || exit 75
		fi
		echo "FULL-SUITE: REMOTE: off (this judge has no scripts/full-suite-remote.py); running the complete suite on this host"
	else
		REMOTE_DIR="${entry%.json}.remote.$$.$run_started_ms"
		mkdir "$REMOTE_DIR" || { cleanup_archive; fail "cannot create remote shard state"; exit 1; }
		for remote_name in $kept_bun $kept_shell $kept_py; do printf '%s\n' "$remote_name"; done >"$REMOTE_DIR/files"
		tier_arg='' role_arg=''
		if [ "$tier_probe" = 0 ]; then
			tier_arg=--release-set
			role_arg=--require-role-fleet
		fi
		if ! PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-verdict-store local-required \
			--suite-root "$ARCHIVE_DIR" $tier_arg >"$REMOTE_DIR/local-required"; then
			rm -rf "$REMOTE_DIR"; cleanup_archive; fail "the local-required file set is unreadable"; exit 1
		fi
		remote_rc=0
		FULL_SUITE_PRIORITY_ARCHIVE="$ARCHIVE_DIR" PYTHONPATH="$SCRIPT_DIR" \
			python3 -B -m full-suite-remote plan --repo "$ROOT" --commit "$COMMIT" --tree "$tree" \
			--role "$JUDGE_ROLE" --checks "$checks" --files "$REMOTE_DIR/files" \
			--local-required "$REMOTE_DIR/local-required" --cache-dir "$CACHE_DIR" --out "$REMOTE_DIR" $role_arg || remote_rc=$?
		case "$remote_rc" in
			0)
				remote_names=" $(tr '\n' ' ' <"$REMOTE_DIR/remote-files") "
				rest_bun=""; rest_shell=""; rest_py=""
				for remote_name in $kept_bun; do
					case "$remote_names" in *" $remote_name "*) remote_bun="$remote_bun $remote_name" ;; *) rest_bun="$rest_bun $remote_name" ;; esac
				done
				for remote_name in $kept_shell; do
					case "$remote_names" in *" $remote_name "*) remote_shell="$remote_shell $remote_name" ;; *) rest_shell="$rest_shell $remote_name" ;; esac
				done
				for remote_name in $kept_py; do
					case "$remote_names" in *" $remote_name "*) remote_py="$remote_py $remote_name" ;; *) rest_py="$rest_py $remote_name" ;; esac
				done
				kept_bun=$rest_bun; kept_shell=$rest_shell; kept_py=$rest_py
				set -- $kept_bun; bun_count=$#
				set -- $kept_shell; shell_count=$#
				set -- $kept_py; py_count=$#
				set -- $remote_bun $remote_shell $remote_py
				echo "FULL-SUITE: REMOTE: $# files on Linux workers; this host runs bun=$bun_count shell=$shell_count python=$py_count (local-required)" ;;
			3)
				rm -rf "$REMOTE_DIR"; REMOTE_DIR=""
				if [ -n "$tier_manifest_sha" ]; then
					cleanup_archive; fail "RELEASE_WORKER_UNAVAILABLE: remote plan unavailable; no local fallback" || exit 75
				fi ;;
			*) rm -rf "$REMOTE_DIR"; cleanup_archive; fail "remote shard planning failed (rc=$remote_rc); nothing ran and nothing was cached"; exit 1 ;;
		esac
	fi
fi

# One timing-split pool: unknown files first, then longest processing time first.
ncpu=$(getconf _NPROCESSORS_ONLN 2>/dev/null) || ncpu=1
case "$ncpu" in ''|*[!0-9]*|0) ncpu=1 ;; esac
# Width from a measured sweep (2026-11-03, 32 cores, frozen 67f835b939, 401 files, load 11-20):
# width 6 652.7 s with 1 contention failure; 10 593.1 s with 9; 16 544.4 s with 36; 28 (the old
# default) ~800 s with ~40. System CPU grows with width (1,954 -> 2,558 s): wider pools mostly add
# contention. Default ncpu/4 clamped to 2..6 (6 here, 2 on a 4-core runner).
pool_default=$((ncpu / 4))
[ "$pool_default" -ge 2 ] || pool_default=2
[ "$pool_default" -le 6 ] || pool_default=6
# Legacy name retained until the foreign-dirty complement test is migrated by its owner.
# An explicit width is authoritative up to the cap below; load includes this release's own tests.
POOL_JOBS=${pool_override:-$pool_default}
# SUITESERIAL1: at most 6 inner workers, whatever is asked. omp-kit/var/sitrep/capacity-plan.md line 259: at 28
# workers 0 of 9 runs passed (P(clean) 0.00, run-load 35.7) against 0.45 at 6 (line 258); the sweep above agrees.
POOL_CAP=6
if [ "${#POOL_JOBS}" -gt 1 ] || [ "$POOL_JOBS" -gt "$POOL_CAP" ]; then
	echo "full-suite: FULL_SUITE_JOBS=$POOL_JOBS exceeds the inner-worker cap; using $POOL_CAP (SUITESERIAL1)"
	POOL_JOBS=$POOL_CAP
fi
pool_files=$((bun_count + shell_count + py_count))
if [ "$pool_files" -gt 0 ] && [ "$POOL_JOBS" -gt "$pool_files" ]; then POOL_JOBS=$pool_files; fi
SHELL_JOBS=$POOL_JOBS
echo "full-suite: global timing-split pool: $POOL_JOBS workers"

SUITE_OUT="${entry%.json}.running.$$.log"
# Runner-owned summaries, never parsed from the combined log: nested tests print the same
# markers, but cannot contribute to this invocation's counts (FULLSUITECOUNT1).
SUITE_STATUS="$SUITE_OUT.status"
# Runner-private shell stage state: per suite N (sorted order) a claim dir N.claim, its output N.out
# and its exit code N.rc. The deadline watchdog touches the timed-out mark before it kills anything
# and reads the runner subshell's own pid from RUNNER_PID.
SHELL_DIR="$SUITE_OUT.shell"
RUNNER_PID="$SUITE_OUT.runner"
timeout_mark="$SUITE_OUT.timed-out"
# Per-invocation claim state is never reused, even for a recorded rerun of one tree.
METRICS_DIR="$SUITE_OUT.files.$$"
METRICS_ROWS="$SUITE_OUT.files.$$.json"
METRICS_DECLARED="$SUITE_OUT.declared.$$"
if ! mkdir "$METRICS_DIR"; then cleanup_archive; fail "cannot create fresh suite measurement state"; exit 1; fi
for metric_path in $kept_bun $kept_shell $kept_py $covered_bun $covered_shell $covered_py; do printf '%s\n' "$metric_path"; done >"$METRICS_DECLARED"
rm -f "$SUITE_STATUS" "$RUNNER_PID" "$timeout_mark"
rm -rf "$SHELL_DIR"
if ! : >"$SUITE_OUT" || ! : >"$SUITE_STATUS" || ! mkdir "$SHELL_DIR"; then cleanup_archive; fail "cannot write suite evidence"; exit 1; fi
# finish_logs DEST: preserve unmerged per-file output before dropping private worker state.
finish_logs() {
	for fl_output in "$METRICS_DIR"/bun-*.out "$METRICS_DIR"/python-*.out; do
		[ -f "$fl_output" ] || continue
		{ echo "full-suite: unfinished worker output follows ($fl_output)"; cat "$fl_output"; } >>"$SUITE_OUT"
	done
	for fl_suite in ${unfinished:-}; do
		echo "full-suite: script-suite $fl_suite did not finish before the declared deadline; retained partial output follows" >>"$SUITE_OUT"
	done
	if [ -d "$SHELL_DIR" ]; then
		fl_i=0
		for fl_suite in $kept_shell; do
			fl_i=$((fl_i + 1))
			if [ ! -f "$SHELL_DIR/$fl_i.out" ]; then continue; fi
			if [ -f "$SHELL_DIR/$fl_i.rc" ]; then
				echo "full-suite: script-suite $fl_suite exited rc=$(cat "$SHELL_DIR/$fl_i.rc") but the run ended before recording it; its output follows"
			else
				echo "full-suite: script-suite $fl_suite did not finish; its partial output follows"
			fi
			cat "$SHELL_DIR/$fl_i.out"
		done >>"$SUITE_OUT"
		rm -rf "$SHELL_DIR"
	fi
	# Native bytes bypass the metric supervisor's pipes. Preserve their retained
	# file even when a suite killed that supervisor before it could write its row.
	for fl_output in "$METRICS_DIR"/*.native.log; do
		[ -f "$fl_output" ] || continue
		fl_record="${fl_output%.native.log}.json"
		if ! python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("complete") is True else 1)' "$fl_record" 2>/dev/null; then
			{ echo "full-suite: retained unfinished native output follows"; cat "$fl_output"; } >>"$SUITE_OUT"
		fi
	done
	[ ! -d "$1" ] || { echo "full-suite: cannot publish evidence log over a directory: $1" >&2; return 1; }
	mv -f "$SUITE_OUT" "$1"
	[ -z "${consumed_red_dir:-}" ] || clear_red_checkpoint "$consumed_red_dir"
	rm -f "$SUITE_STATUS" "$RUNNER_PID"
	rm -rf "$METRICS_DIR"
}
# shell_unfinished: native file execution, not merely the logging supervisor's
# exit status. The measurement survives removal of the shell worker claims.
shell_unfinished() {
	su_i=0
	for su_suite in $kept_shell; do
		su_i=$((su_i + 1))
		if [ -d "$SHELL_DIR/$su_i.claim" ] || [ -f "$METRICS_DIR/shell-$su_i.native.log" ]; then
			if ! python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); limit=int(sys.argv[2] or "0"); sys.exit(0 if r.get("complete") is True and (not limit or r["finished_ms"] <= limit) else 1)' "$METRICS_DIR/shell-$su_i.json" "${timeout_at_ms:-0}" 2>/dev/null; then printf ' %s' "$su_suite"; fi
		fi
	done
}

# One deadline for the whole suite: every phase runs to completion and appends to the evidence
# log, so a failing suite yields a complete FAIL record (cached RED) instead of an incomplete run.
# Timeout kills the suite's process tree, refuses, and records nothing, so a retry reruns.
run_suite() {
	(
		append_suite_status() {
			{
				printf '%s\n' "$@"
			} >>"$SUITE_STATUS"
		}
		# Publisher tracker selection must not redirect tests away from their own fixtures.
		# Tests can still select an explicit tracker after the suite child starts.
		unset BEADS_DB BEADS_DIR
		cd "$ARCHIVE_DIR"
		# This subshell's own pid ($$ names the verdict process here). The deadline's TERM round spares
		# it: the kitlib trap installed below re-raises a caught TERM at $$, which would kill the verdict
		# process before it reports. Its children get TERM; it ends on its own or gets KILL 5 s later.
		sh -c 'echo "$PPID"' >"$RUNNER_PID" || exit 1
		# SAVEFIRST1: this full-suite process is a sibling of fresh-gate, so its descendants do not inherit
		# the fresh-gate process's save-only disk observer. Keep nested heavy calls on statfs; their physical
		# 10 GiB floor still refuses when the suite cannot fit.
		export OMP_KIT_DISK_OBSERVER=statfs
		export KITLIB_TMP_ROOT="$ARCHIVE_DIR/var/agent-tmp"
		mkdir -p "$KITLIB_TMP_ROOT"
		. "$ARCHIVE_DIR/scripts/kitlib-tmp.sh"
		# The full suite is a sibling of the pre-push harness; its inherited TMPDIR may
		# be the harness's plain bucket. Give every suite a private owned temp root.
		kitlib_tmp TMPDIR full-suite-run || exit 1
		export TMPDIR
		export OMP_KIT_CASE_CWD="$ARCHIVE_DIR"
		if [ -f "$ARCHIVE_DIR/bunfig.toml" ]; then
			export BUN_CONFIG_FILE="$ARCHIVE_DIR/bunfig.toml"
			bun_config="--config=$ARCHIVE_DIR/bunfig.toml"
		else
			bun_config=""
		fi
		# dfl CMD...: run CMD with SIGINT and SIGQUIT at their defaults, as in a foreground run. This
		# subshell runs as `run_suite &`, and a non-interactive shell starts background lists with both
		# ignored; a shell cannot un-ignore them, so suites inherited SIG_IGN and a test expecting death
		# by SIGINT exited 0 here only (kitlib_tmp_test test_03_sigint, ompkit-lrbd.3). exec keeps the pid.
		dfl() {
			python3 -c 'import os, signal, sys
for sig in (signal.SIGINT, signal.SIGQUIT):
    signal.signal(sig, signal.SIG_DFL)
os.execvp(sys.argv[1], sys.argv[1:])' "$@"
		}
		failed=0
		failure_origin=local
		[ -z "$SHARD_OUT" ] || failure_origin=shard
		# All languages claim work from the same immutable timing-sorted queue.
		queue="$METRICS_DIR/queue"
		KEPT_BUN="$kept_bun" KEPT_SH="$kept_shell" KEPT_PY="$kept_py" CACHE="$CACHE_DIR" ROLE="$JUDGE_ROLE" \
			CHECKS="$checks" SHARD_ORDER="$SHARD_FILES" PRIORITY_FILE="${REMOTE_DIR:+$REMOTE_DIR/priority}" \
			POOL_JOBS="$POOL_JOBS" PYTHONPATH="$SCRIPT_DIR" python3 -B - <<'PYQUEUE' >"$queue"
import json, os
from pathlib import Path
history = {}
# Only this judge/role supplies scheduling hints; a hint never supplies a verdict.
shard_order = os.environ["SHARD_ORDER"]
for entry in (() if shard_order else sorted(Path(os.environ['CACHE']).glob('*.json'), key=lambda p: p.stat().st_mtime, reverse=True)):
    try:
        data = json.loads(entry.read_text())
        # The store also holds non-record JSON (lists); a hint that is not a record is skipped, never fatal.
        if not isinstance(data, dict):
            continue
        if data.get('judge_role') != os.environ['ROLE'] or data.get('checks') != os.environ['CHECKS']:
            continue
        evidence = data.get('evidence')
        rows = evidence.get('files', []) if isinstance(evidence, dict) else []
        for row in rows if isinstance(rows, list) else []:
            history.setdefault(row['path'], row['elapsed_ms'] / 1000)
    except (ValueError, KeyError, OSError, TypeError, AttributeError):
        continue
items = []
for kind, key in [('bun','KEPT_BUN'), ('shell','KEPT_SH'), ('python','KEPT_PY')]:
    for index, path in enumerate(os.environ[key].split(), 1):
        items.append((kind, index, path))
# A shard already has its complete order from the coordinator; its local cache cannot improve it.
if shard_order:
    order = {path: index for index, path in enumerate(Path(shard_order).read_text().split())}
    items.sort(key=lambda item: order[item[2]])
else:
    items.sort(key=lambda item: (item[2] in history, -history.get(item[2], 0), item[2]))
if not shard_order and os.environ["PRIORITY_FILE"] and Path(os.environ["PRIORITY_FILE"]).is_file():
    from importlib import import_module
    paths = [item[2] for item in items]
    priorities = Path(os.environ["PRIORITY_FILE"]).read_text().split()
    order = import_module("full-suite-remote").promote_front(paths, priorities, int(os.environ["POOL_JOBS"]))
    items_by_path = {item[2]: item for item in items}
    items = [items_by_path[path] for path in order]
for kind, index, path in items:
    print(kind, index, path)
PYQUEUE
		# Allocate staging in the supervisor: kitlib's signal traps re-raise at $$,
		# which in POSIX worker subshells still names the outer verdict process.
		# suite-metrics creates and cleans a fresh owned scratch for EVERY file;
		# suite-hermetic-env assigns TMPDIR/TMP/TEMP to that private scratch.
		# Only the worker's launcher root and Bun timing transport are shared.
		# RELFAST1: avoid serially allocating a redundant outer root per file and
		# a second directory per Bun file (779 directories for 446 suites).
		w=0
		while [ "$w" -lt "$POOL_JOBS" ]; do
			w=$((w + 1))
			kitlib_tmp worker_tmp full-suite-worker || exit 1
			eval "worker_tmp_$w=\$worker_tmp"
		done
		workers=""
		# shellcheck disable=SC2317,SC2329 # invoked indirectly: kitlib_tmp_atexit runs it on exit
		stop_workers() {
			for worker in $workers; do kill_tree "$worker" TERM; done
			for worker in $workers; do wait "$worker" 2>/dev/null || :; done
		}
		kitlib_tmp_atexit 'stop_workers'
		pool_worker() {
			# Workers inherit paths, not signal traps; the supervisor owns their cleanup.
			worker_tmp=""
			eval "worker_tmp=\$worker_tmp_$1"
			TMPDIR=$worker_tmp
			export TMPDIR
			while read -r kind index suite; do
				[ ! -e "$timeout_mark" ] || return 0
				mkdir "$METRICS_DIR/$kind-$index.claim" 2>/dev/null || continue
				case "$kind" in
					bun) runner='bun'; set -- bun "${bun_config:---config=/dev/null}" test --timeout=120000 "--timings=$worker_tmp/bun.timings" --update-timings "./$suite" ;;
					shell) runner='sh'; set -- sh "$suite"; mkdir "$SHELL_DIR/$index.claim" ;;
					python) runner='python3'; set -- python3 "$suite" ;;
				esac
				rc=0
				dfl nice -n 10 python3 "$SCRIPT_DIR/suite-metrics.py" run \
					--record "$METRICS_DIR/$kind-$index.json" --path "$suite" --runner "$runner" \
					--tree "$tree" --cwd "$ARCHIVE_DIR" --workers "$POOL_JOBS" --deadline "$TIMEOUT_SECS" \
					--failure-context "$COMMIT" "$JUDGE_ROLE" "$checks" "$failure_origin" "${FULL_SUITE_SHARD_RUN_ID:-}" -- "$@" \
					>"$METRICS_DIR/$kind-$index.out" 2>&1 || rc=$?
				echo "$rc" >"$METRICS_DIR/$kind-$index.rc"
				if [ "$kind" = shell ]; then cp "$METRICS_DIR/$kind-$index.out" "$SHELL_DIR/$index.out"; echo "$rc" >"$SHELL_DIR/$index.rc"; fi
			done <"$queue"
		}
		w=0
		while [ "$w" -lt "$POOL_JOBS" ]; do
			w=$((w + 1)); pool_worker "$w" & workers="$workers $!"
		done
		lost=0
		for worker in $workers; do wait "$worker" || lost=1; done
		workers=""
		bun_rc=0; b_tests=0; b_failed=0
		for kind in shell python bun; do
			case "$kind" in shell) suites=$kept_shell; label=script-suite ;; python) suites=$kept_py; label=python-suite ;; bun) suites=$kept_bun ;; esac
			i=0
			for suite in $suites; do
				i=$((i + 1))
				src=$(cat "$METRICS_DIR/$kind-$i.rc" 2>/dev/null) || { lost=1; continue; }
				cat "$METRICS_DIR/$kind-$i.out"
				if [ "$kind" = bun ]; then
					counts=$(python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(r["test_count"],r["test_failures"])' "$METRICS_DIR/$kind-$i.json") || { lost=1; continue; }
					set -- $counts; b_tests=$((b_tests + $1)); b_failed=$((b_failed + $2))
					[ "$src" -eq 0 ] || bun_rc=1
				else
					if [ "$src" -eq 0 ]; then line="GREEN $label $suite"; else line="RED $label $suite rc=$src"; failed=1; fi
					echo "$line"; append_suite_status "$line"
				fi
				if [ "$kind" = shell ]; then rm -f "$SHELL_DIR/$i.out" "$SHELL_DIR/$i.rc"; rmdir "$SHELL_DIR/$i.claim"; fi
				rm -f "$METRICS_DIR/$kind-$i.out"
			done
		done
		if [ "$bun_count" -gt 0 ]; then
			append_suite_status "BUN rc=$bun_rc" "BUN_RAN $b_tests" "BUN_FAIL $b_failed"
			[ "$bun_rc" -eq 0 ] || failed=1
		fi
		echo "full-suite: shell stage: $shell_count suites, $SHELL_JOBS at a time (shared global pool)"
		[ "$lost" -eq 0 ] || exit 2
		exit "$failed"
	# Open the supervisor stream before redirecting the ordinary, ordered suite log.
	) 9>&1 >>"$SUITE_OUT" 2>&1
}

# kill_tree PID SIG [SPARE]: post-order signal to the suite process tree, skipping the pids listed in
# SPARE (their children are still signalled). A plain kill of the subshell leaves its bun
# grandchildren running; this walks parent links instead (same ps snapshot shape as the gate's
# stop_descendants). Reparented strays are out of reach, like in the gate. PID stays in $1, the only
# function-local state in POSIX sh: with PID in a global the recursion overwrote it and only the last
# leaf was signalled, so a hung suite's shell and the runner went on past the deadline (FULLSUITEPAR1).
kill_tree() {
	kitlib_safe_pid "$1" >/dev/null || return 2
	kt_children=$(ps -A -o pid= -o ppid= 2>/dev/null | awk -v r="$1" '$2 == r { print $1 }')
	for kt_child in $kt_children; do kill_tree "$kt_child" "$2" "${3:-}"; done
	case " ${3:-} " in
		*" $1 "*) ;;
		*) kitlib_signal "$2" "$1" 2>/dev/null || true ;;
	esac
}

timed_out=0
timeout_at_ms=0
suite_rc=0
# Both branches consume the same process-host monotonic deadline. The worker derives its
# own monotonic budget from the remaining transport time; monotonic epochs are not shared
# across hosts.
suite_deadline_ns=$(python3 -c 'import sys, time; print(time.monotonic_ns() + int(sys.argv[1]) * 1_000_000_000)' "$TIMEOUT_SECS") || exit 1
remote_pid=""
remote_rc=0
consumed_red_dir=""
complete_red_dir=""
clear_red_checkpoint() {
	[ -d "$1" ] || return 0
	rm -f "$1"/partial-red-*.log || :
	rmdir "$1" 2>/dev/null || :
}
if [ -n "$REMOTE_DIR" ]; then
	# Duplicate the live stream before redirecting coordinator logs; the order matters.
	FULL_SUITE_COORDINATOR_DEADLINE_NS="$suite_deadline_ns" PYTHONPATH="$SCRIPT_DIR" \
		python3 -B -m full-suite-remote run --out "$REMOTE_DIR" --deadline "$TIMEOUT_SECS" \
		--live-failures 9>&1 >"$REMOTE_DIR/run.out" 2>&1 &
	remote_pid=$!
	echo "FULL-SUITE: REMOTE: shards started; progress in $REMOTE_DIR/run.out"
	echo "FULL-SUITE: REMOTE: validated partial RED checkpoints, if any: $REMOTE_DIR.red"
fi
# finish_remote: append the coordinator's output to the suite log and drop its state.
finish_remote() {
	[ -n "$REMOTE_DIR" ] || return 0
	if [ -n "$remote_pid" ]; then
		kill_tree "$remote_pid" TERM
		wait "$remote_pid" 2>/dev/null || :
		remote_pid=""
	fi
	{ echo "full-suite: remote coordinator output follows"; cat "$REMOTE_DIR/run.out" 2>/dev/null || :; } >>"$SUITE_OUT"
	if [ "${1:-incomplete}" = incomplete ]; then
		for red_checkpoint in "$REMOTE_DIR.red"/partial-red-*.log; do
			[ -f "$red_checkpoint" ] || continue
			if ! cat "$red_checkpoint" >>"$SUITE_OUT"; then
				echo "full-suite: could not append validated RED; retained at $red_checkpoint" >&2
				return 0
			fi
		done
		consumed_red_dir="$REMOTE_DIR.red"
	else
		complete_red_dir="$REMOTE_DIR.red"
	fi
	rm -rf "$REMOTE_DIR"
}
run_suite &
suite_pid=$!
# Wait on the suite itself; a watchdog enforces the deadline. Polling every 5 s made even an
# instant suite cost a full 5 s per verdict (every land call paid it). The TERM round spares the
# runner subshell and its parent (RUNNER_PID): they end once their children are gone, and the KILL
# round ends them otherwise.
(
	python3 -c 'import os, sys, time
time.sleep(max(0, (int(sys.argv[1]) - time.monotonic_ns()) / 1e9))
marker = sys.argv[2]
with open(marker + ".pending", "w", encoding="ascii") as output:
    print(time.time_ns() // 1000000, file=output)
os.replace(marker + ".pending", marker)' "$suite_deadline_ns" "$timeout_mark" || :
	# Failure to record the timeout must never suppress shutdown.
	kill_tree "$suite_pid" TERM "$suite_pid $(cat "$RUNNER_PID" 2>/dev/null || :)"
	sleep 5
	kill_tree "$suite_pid" KILL
) 2>/dev/null &
watchdog_pid=$!
wait "$suite_pid" 2>/dev/null || suite_rc=$?
kill_tree "$watchdog_pid" TERM
wait "$watchdog_pid" 2>/dev/null || true
if [ -n "$remote_pid" ] && [ ! -f "$timeout_mark" ]; then
	wait "$remote_pid" 2>/dev/null || remote_rc=$?
	remote_pid=""
fi
if [ -f "$timeout_mark" ]; then
	timeout_at_ms=$(cat "$timeout_mark")
	rm -f "$timeout_mark"
	timed_out=1
elif ! python3 -c 'import sys, time; sys.exit(time.monotonic_ns() >= int(sys.argv[1]))' "$suite_deadline_ns"; then
	# The watchdog marker is evidence, not the authority for an on-time verdict.
	timed_out=1
fi
if [ "$timed_out" = 1 ]; then
	unfinished=$(shell_unfinished)
	finish_remote
	finish_logs "$incomplete_log"
	cleanup_archive
	fail "full suite timed out after ${TIMEOUT_SECS}s${unfinished:+; unfinished script suites:$unfinished}; incomplete evidence is non-pass and nothing was cached; partial log: $incomplete_log"
	exit 1
fi

# Counts come from the final native summary in each isolated file output, summed by
# the runner into its private status file. Never manufacture a native Bun summary.
bun_ran=$(awk '$1 == "BUN_RAN" { print $2 }' "$SUITE_STATUS")
bun_fail=$(awk '$1 == "BUN_FAIL" { print $2 }' "$SUITE_STATUS")
bun_ran=${bun_ran:-0}
bun_fail=${bun_fail:-0}
bun_status=$(grep -c '^BUN rc=' "$SUITE_STATUS" 2>/dev/null || true)
bun_status_rc=$(sed -n 's/^BUN rc=//p' "$SUITE_STATUS" 2>/dev/null | tail -n 1)
shell_green=$(grep -c '^GREEN script-suite ' "$SUITE_STATUS" 2>/dev/null || true)
shell_red=$(grep -c '^RED script-suite ' "$SUITE_STATUS" 2>/dev/null || true)
py_green=$(grep -c '^GREEN python-suite ' "$SUITE_STATUS" 2>/dev/null || true)
py_red=$(grep -c '^RED python-suite ' "$SUITE_STATUS" 2>/dev/null || true)
# suite_set KIND: sorted suite paths the status file accounts for, one per line, duplicates kept.
suite_set() { awk -v k="$1" '($1 == "GREEN" || $1 == "RED") && $2 == k { print $3 }' "$SUITE_STATUS" 2>/dev/null | sort; }
want_set() { for s in $1; do [ -n "$s" ] && echo "$s"; done | sort; }
complete=1
# The suite subshell exits 0 or 1 ("$failed", or 1 when it cannot set up), or 2 when shell suites went
# unrecorded (a worker died, or the deadline passed). Any other status means it was killed, so its
# status lines may not cover every suite it would have run: incomplete.
case "$suite_rc" in 0|1) ;; *) complete=0 ;; esac
if [ "$bun_count" -eq 0 ] 2>/dev/null; then
	[ "$bun_status" -eq 0 ] 2>/dev/null || complete=0
elif [ "$bun_count" -gt 0 ] 2>/dev/null && [ "$bun_ran" -gt 0 ] 2>/dev/null && [ "$bun_status" -eq 1 ] 2>/dev/null; then
	:
else
	complete=0
fi
[ "$((shell_green + shell_red))" -eq "$shell_count" ] 2>/dev/null || complete=0
[ "$((py_green + py_red))" -eq "$py_count" ] 2>/dev/null || complete=0
[ "$(suite_set script-suite)" = "$(want_set "$kept_shell")" ] || complete=0
[ "$(suite_set python-suite)" = "$(want_set "$kept_py")" ] || complete=0
if [ "$complete" -ne 1 ]; then
	unfinished=$(shell_unfinished)
	finish_remote
	finish_logs "$incomplete_log"
	cleanup_archive
	fail "full suite ended without complete evidence (rc=$suite_rc bun_ran=$bun_ran shell=$shell_green/$shell_count python=$py_green/$py_count)${unfinished:+; unfinished script suites:$unfinished}; incomplete evidence is non-pass and nothing was cached; partial log: $incomplete_log"
	exit 1
fi

# A complete textual run is not reusable without the complete measured file set.
# Keep the same declared suites and the same wall bound; missing rows fail cold.
set --
[ -z "$focused_metrics" ] || set -- --covered "$focused_metrics"
if ! python3 "$SCRIPT_DIR/suite-metrics.py" collect \
	--records "$METRICS_DIR" --declared "$METRICS_DECLARED" --output "$METRICS_ROWS" \
	--csv "$timings_csv" --cwd "$ARCHIVE_DIR" --tables-dir "$CACHE_DIR/timings" "$@"; then
	finish_remote
	finish_logs "$incomplete_log"
	cleanup_archive
	fail "per-file timing evidence is incomplete; nothing was cached; partial log: $incomplete_log"
	exit 1
fi
# SUITEREMOTE1: fold the complete worker shards into this run's counts, rows, status and log. A coordinator
# that did not finish with complete, validated shard evidence leaves no verdict.
REMOTE_EVIDENCE=""
if [ -n "$REMOTE_DIR" ]; then
	if [ "$remote_rc" != 0 ] || ! PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-remote merge --out "$REMOTE_DIR" \
		--rows "$METRICS_ROWS" --declared "$METRICS_DECLARED"; then
		# SHARDEVIDENCE1: the whole coordinator output, not only its INCOMPLETE lines: a finished shard's failing rows are in it.
		cat "$REMOTE_DIR/run.out" >&2 || :
		finish_remote
		finish_logs "$incomplete_log"
		cleanup_archive
		fail "remote shards ended without complete evidence (coordinator rc=$remote_rc); incomplete evidence is non-pass and nothing was cached; partial log: $incomplete_log"
		exit 1
	fi
	r_status="$REMOTE_DIR/status"
	bun_ran=$((bun_ran + $(awk '$1 == "BUN_RAN" { s += $2 } END { print s + 0 }' "$r_status")))
	bun_fail=$((bun_fail + $(awk '$1 == "BUN_FAIL" { s += $2 } END { print s + 0 }' "$r_status")))
	[ "$(awk '$1 == "BUN" && $2 != "rc=0" { n++ } END { print n + 0 }' "$r_status")" = 0 ] || bun_status_rc=1
	shell_red=$((shell_red + $(grep -c '^RED script-suite ' "$r_status" || true)))
	py_red=$((py_red + $(grep -c '^RED python-suite ' "$r_status" || true)))
	set -- $remote_bun; bun_count=$((bun_count + $#))
	set -- $remote_shell; shell_count=$((shell_count + $#))
	set -- $remote_py; py_count=$((py_count + $#))
	cat "$r_status" >>"$SUITE_STATUS"
	cp "$REMOTE_DIR/evidence.json" "${entry%.json}.remote-evidence.$$.json"
	REMOTE_EVIDENCE="${entry%.json}.remote-evidence.$$.json"
	{ cat "$REMOTE_DIR/remote.log"; } >>"$SUITE_OUT"
	finish_remote complete
fi
run_finished_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
load_end=$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))')

if [ "$suite_rc" -eq 0 ] && [ "${bun_status_rc:-0}" = 0 ] && [ "$bun_fail" -eq 0 ] && [ "$shell_red" -eq 0 ] && [ "$py_red" -eq 0 ]; then
	verdict=PASS
	code=0
else
	verdict=FAIL
	code=$suite_rc
	[ "$code" -ne 0 ] || code=1
fi

# Record the finished verdict atomically beside its evidence log. Only complete runs land here.
# PHANTOMRED1: keep the runner's own status rows (finish_logs removes their file) for the failing list.
suite_rows=$(cat "$SUITE_STATUS")
# SUITEREMOTE1: a shard hands its complete rows, status and log to its coordinator; it records no verdict.
if [ -n "$SHARD_OUT" ]; then
	finish_logs "$SHARD_OUT/shard.log"
	if ! SUITE_ROWS="$suite_rows" METRICS_ROWS="$METRICS_ROWS" METRICS_DECLARED="$METRICS_DECLARED" TREE=$tree COMMIT=$COMMIT \
		ROLE=$JUDGE_ROLE CHECKS=$checks RUNTIME=$runtime VERDICT=$verdict CODE=$code SUITE_RC=$suite_rc \
		RUN_START="$run_started_ms" RUN_END="$run_finished_ms" WORKERS="$POOL_JOBS" OUT="$SHARD_OUT" python3 - <<'PYSHARD'
import hashlib, json, os
out = os.environ["OUT"]
digest = hashlib.sha256()
with open(os.path.join(out, "shard.log"), "rb") as log:
    for chunk in iter(lambda: log.read(1 << 20), b""):
        digest.update(chunk)
with open(os.environ["METRICS_ROWS"]) as handle:
    rows = json.load(handle)
with open(os.environ["METRICS_DECLARED"]) as handle:
    declared = handle.read().split()
result = {
    "version": 1, "tree": os.environ["TREE"], "commit": os.environ["COMMIT"], "judge_role": os.environ["ROLE"],
    "checks": os.environ["CHECKS"], "runtime": os.environ["RUNTIME"],
    "environment": json.loads(os.environ["RUNTIME_ENVIRONMENT"])["environment"],
    "verdict": os.environ["VERDICT"], "exit_code": int(os.environ["CODE"]), "suite_rc": int(os.environ["SUITE_RC"]),
    "files": rows, "declared_files": declared, "status": os.environ["SUITE_ROWS"].splitlines(),
    "log_sha256": digest.hexdigest(), "workers": int(os.environ["WORKERS"]),
    "wall_ms": int(os.environ["RUN_END"]) - int(os.environ["RUN_START"]),
}
tmp = os.path.join(out, "result.json.tmp")
with open(tmp, "w", encoding="utf-8") as handle:
    json.dump(result, handle, sort_keys=True)
os.replace(tmp, os.path.join(out, "result.json"))
PYSHARD
	then
		fail "shard evidence could not be written"
		exit 1
	fi
	rm -f "$METRICS_ROWS" "$METRICS_DECLARED"
	echo "FULL-SUITE: SHARD COMPLETE tree=$tree role=$JUDGE_ROLE runtime=$runtime verdict=$verdict bun_fail=$bun_fail shell_red=$shell_red py_red=$py_red"
	exit 0
fi
# RELFLAKE1 (J-2026-11-10-04): select failures from complete producer rows, not log prose.
# Keep the first rows and log; passing reruns are additional evidence, never replacement results.
FLAKE_RESULT=""
if [ "$JUDGE_ROLE" = main ] && [ "$verdict" = FAIL ]; then
	FLAKE_RESULT="${entry%.json}.single-rerun.$$.json"
	if ! (cd "$SCRIPT_DIR" && python3 ./full-suite-verdict-store.py rerun-failures \
		--rows "$METRICS_ROWS" --archive "$ARCHIVE_DIR" --tree "$tree" --log "$SUITE_OUT" \
		--deadline "$TIMEOUT_SECS") >"$FLAKE_RESULT"; then
		finish_logs "$incomplete_log"
		cleanup_archive
		fail "single rerun evidence is incomplete; nothing was cached; partial log: $incomplete_log"
		exit 1
	fi
	python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); [print("FULL-SUITE: twice-failing file: " + p, file=sys.stderr) for p in r["twice_failing_files"]]' "$FLAKE_RESULT"
fi
# OMPUPDATE1 (ompkit-8a3hp): $runtime was probed once, before the suite. Probe OMP again after the last
# measured child (the main-role rerun included). If the resolved release moved, the files ran under more than
# one OMP and can fail for that reason alone (2026-12-07: 43 tests could not locate the 19.4.8 source in a
# run keyed omp-19.4.7), so the run says nothing about the tree: no record, no log, exit 2, never VERDICT FAIL.
start_omp=${runtime#*/omp-}
start_omp=${start_omp%%/*}
disposition_rc=0
disposition=$(cd "$SCRIPT_DIR" && python3 -B -m suite-metrics runtime-disposition --start-omp "$start_omp") || disposition_rc=$?
case "$disposition_rc:$disposition" in
	0:RECORD) ;;
	2:UNVERIFIED)
		end_runtime=$(cd "$SCRIPT_DIR" && python3 -B -m suite-metrics runtime) || end_runtime=unreadable
		finish_logs "$incomplete_log"
		rm -f "$incomplete_log" "$METRICS_ROWS" "$METRICS_DECLARED"
		[ -z "$REMOTE_EVIDENCE" ] || rm -f "$REMOTE_EVIDENCE"
		[ -z "$FLAKE_RESULT" ] || rm -f "$FLAKE_RESULT"
		cleanup_archive
		echo "FULL-SUITE: UNVERIFIED runtime changed; nothing cached" >&2
		echo "FULL-SUITE: UNVERIFIED start runtime=$runtime" >&2
		echo "FULL-SUITE: UNVERIFIED end runtime=$end_runtime" >&2
		exit 2 ;;
	*)
		finish_logs "$incomplete_log"
		rm -f "$METRICS_ROWS" "$METRICS_DECLARED"
		[ -z "$REMOTE_EVIDENCE" ] || rm -f "$REMOTE_EVIDENCE"
		[ -z "$FLAKE_RESULT" ] || rm -f "$FLAKE_RESULT"
		cleanup_archive
		fail "the end-of-run OMP probe gave no answer (rc=$disposition_rc); nothing was cached; partial log: $incomplete_log"
		exit 1 ;;
esac
finish_logs "$log_entry"
TIER_MANIFEST_SHA="$tier_manifest_sha"
export TIER_MANIFEST_SHA
write_complete_verdict() {
FLAKE_RESULT="$FLAKE_RESULT" METRICS_ROWS="$METRICS_ROWS" METRICS_DECLARED="$METRICS_DECLARED" RUN_START="$run_started_ms" RUN_END="$run_finished_ms" LOAD_START="$load_start" LOAD_END="$load_end" WORKERS_SHELL="$SHELL_JOBS" RERUN_FLAG=$RERUN RERUN_WHY="$RERUN_REASON" RERUN_WHO=${RERUN_ACTOR:-} RERUN_SUP_DIGEST=${SUPERSEDED_DIGEST:-} RERUN_SUP_FILE=${SUPERSEDED_FILE:-} TREE=$tree ROLE=$JUDGE_ROLE CHECKS=$checks RUNTIME=$runtime VERDICT=$verdict CODE=$code BUNF=$bun_count BUNRAN=$bun_ran BUNFAIL=$bun_fail SHC=$shell_count SHR=$shell_red PYC=$py_count PYR=$py_red EXCL="$excluded" COVB="$covered_bun" COVS="$covered_shell" COVP="$covered_py" COVI="$covered_ignored" FJOIN="$focused_join" ENTRY="$entry" LOG="$log_entry" REMOTE_EVIDENCE="$REMOTE_EVIDENCE" python3 - <<'PYEOF'
import hashlib, json, math, os
environment = json.loads(os.environ["RUNTIME_ENVIRONMENT"])["environment"]
log_digest = hashlib.sha256()
with open(os.environ["LOG"], "rb") as log:
    for chunk in iter(lambda: log.read(1024 * 1024), b""):
        log_digest.update(chunk)
from datetime import datetime, timezone
with open(os.environ["METRICS_ROWS"]) as handle:
    files = json.load(handle)
with open(os.environ["METRICS_DECLARED"]) as handle:
    declared_files = handle.read().splitlines()
def phase_total(rows, field):
    values = [row.get(field) for row in rows]
    if not values:
        return 0
    if any(not isinstance(value, (int, float)) or isinstance(value, bool)
           or not math.isfinite(value) or value < 0 for value in values):
        return None
    return sum(values)
stages = {}
for runner in ("bun", "sh", "python3"):
    selected = [row for row in files if row["runner"] == runner and row.get("origin") != "focused"]
    stages[runner] = {
        "wall_ms": max(row["finished_ms"] for row in selected) - min(row["started_ms"] for row in selected) if selected else 0,
        "wait_ms": phase_total(selected, "wait_ms"),
        "setup_ms": phase_total(selected, "setup_ms"),
        "run_ms": phase_total(selected, "run_ms"),
        "file_count": len(selected),
        "phase_basis": "per-file-sum",
        "cpu_user_ms": sum(row["cpu_user_ms"] for row in selected),
        "cpu_system_ms": sum(row["cpu_system_ms"] for row in selected),
    }
entry = {
    "version": 3,
    "tree": os.environ["TREE"],
    "judge_role": os.environ["ROLE"],
    "checks": os.environ["CHECKS"],
    "runtime": os.environ["RUNTIME"],
    "environment": environment,
    "verdict": os.environ["VERDICT"],
    "exit_code": int(os.environ["CODE"]),
    "judge": {"role": os.environ["ROLE"], "checks_sha256": os.environ["CHECKS"], "runtime": os.environ["RUNTIME"]},
    "timing": {
        "wall_ms": int(os.environ["RUN_END"]) - int(os.environ["RUN_START"]),
        "started_ms": int(os.environ["RUN_START"]),
        "load_start": json.loads(os.environ["LOAD_START"]),
        "load_end": json.loads(os.environ["LOAD_END"]),
        "workers": {"bun": min(int(os.environ["WORKERS_SHELL"]), int(os.environ["BUNF"])),
                    "shell": min(int(os.environ["WORKERS_SHELL"]), int(os.environ["SHC"])), "python": min(int(os.environ["WORKERS_SHELL"]), int(os.environ["PYC"]))},
        "stages": stages,
    },
    "evidence": {
        "log_sha256": log_digest.hexdigest(),
        "complete": True,
        "files": files,
        "declared_files": declared_files,
        "bun_files": int(os.environ["BUNF"]),
        "bun_ran": int(os.environ["BUNRAN"]),
        "bun_fail": int(os.environ["BUNFAIL"]),
        "shell_suites": int(os.environ["SHC"]),
        "shell_fail": int(os.environ["SHR"]),
        "py_suites": int(os.environ["PYC"]),
        "py_fail": int(os.environ["PYR"]),
        "excluded_ci_only": os.environ["EXCL"].split(),
        # NODOUBLEPASS1: files the focused pass judged GREEN on this same tree; this run paid only for the rest.
        "covered_by_focused": {"bun": os.environ["COVB"].split(), "shell": os.environ["COVS"].split(), "py": os.environ["COVP"].split(),
                               "ignored": os.environ["COVI"].split(), "join": os.environ["FJOIN"]},
    },
    "recorded_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}
if os.environ.get("TIER_MANIFEST_SHA"):
    entry["evidence"]["long_tier_manifest_sha256"] = os.environ["TIER_MANIFEST_SHA"]
# SUITEREMOTE1: the worker shards that ran part of this suite, each with its own runtime and producer.
if os.environ.get("REMOTE_EVIDENCE"):
    with open(os.environ["REMOTE_EVIDENCE"]) as handle:
        entry["evidence"]["remote"] = json.load(handle)
# RELFLAKE1: preserve schema-3 records without this optional evidence unchanged.
# culprit is FAIL-only historical attribution, so it cannot represent a flake-qualified PASS.
if os.environ.get("FLAKE_RESULT"):
    with open(os.environ["FLAKE_RESULT"]) as handle:
        single = json.load(handle)
    entry["flakes"] = single["flakes"]
    entry["evidence"]["reruns"] = single["reruns"]
    if single["reruns"] and not single["twice_failing_files"]:
        entry["verdict"] = "PASS"
        entry["exit_code"] = 0
# FSRERUN1 (ompkit-t7cn7.4): a rerun of a cached FAIL records why, who and what it superseded.
# A run without --rerun-reason records no rerun block, so the lookup above still matches.
if os.environ.get("RERUN_FLAG") == "1":
    entry["rerun"] = {
        "reason": os.environ.get("RERUN_WHY", ""),
        "actor": os.environ.get("RERUN_WHO", "") or "unknown",
        "superseded_digest": os.environ.get("RERUN_SUP_DIGEST", ""),
        "superseded_entry": os.environ.get("RERUN_SUP_FILE", ""),
    }
tmp = os.environ["ENTRY"] + ".tmp." + str(os.getpid())
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(entry, f, indent=2, sort_keys=True)
    f.write("\n")
    f.flush()
    os.fsync(f.fileno())
os.replace(tmp, os.environ["ENTRY"])
print(entry["verdict"])
PYEOF
}
recorded_verdict=$(write_complete_verdict) || { rm -f "$log_entry" "$REMOTE_EVIDENCE"; cleanup_archive; echo "FULL-SUITE: RED: verdict evidence could not be recorded; nothing was cached" >&2; exit 1; }
case "$recorded_verdict" in
	PASS) verdict=PASS; code=0 ;;
	FAIL)
		verdict=FAIL; [ "$code" -ne 0 ] || code=1
		# FLAKEQUAR1 (ompkit-g8gu3): the store reads a main FAIL whose every failing file is quarantined (tests/flake-quarantine.json,
		# owner bead plus validated evidence) back as PASS and names each one on stderr; any other failure stays FAIL.
		if [ "$JUDGE_ROLE" = main ] && quarantine_read=$(cd "$SCRIPT_DIR" && python3 ./full-suite-verdict-store.py lookup --repo "$ROOT" \
			--tree "$tree" --role "$JUDGE_ROLE" --checks "$checks" --runtime "$runtime" \
			--judge-root "$SCRIPT_DIR/.." --commit "$COMMIT" --cache-dir "$CACHE_DIR") && [ "$quarantine_read" = PASS ]; then
			verdict=PASS; code=0
		fi ;;
	*) cleanup_archive; fail "recorded verdict is invalid"; exit 1 ;;
esac
[ -z "$complete_red_dir" ] || clear_red_checkpoint "$complete_red_dir"
rm -f "$METRICS_ROWS" "$METRICS_DECLARED"
[ -z "$REMOTE_EVIDENCE" ] || rm -f "$REMOTE_EVIDENCE"
[ -z "$FLAKE_RESULT" ] || rm -f "$FLAKE_RESULT"
cleanup_archive
if [ "$verdict" = "PASS" ]; then
	set -- $covered_bun $covered_shell $covered_py; covered_count=$#
	echo "FULL-SUITE: VERDICT PASS tree=$tree role=$JUDGE_ROLE checks=$checks runtime=$runtime bun_ran=$bun_ran shell=$shell_count python=$py_count excluded_ci_only=$excluded_count covered_by_focused=$covered_count"
	exit 0
else
	echo "FULL-SUITE: VERDICT FAIL tree=$tree role=$JUDGE_ROLE checks=$checks runtime=$runtime producer_rc=$code bun_fail=$bun_fail shell_red=$shell_red py_red=$py_red; the push is refused" >&2
	# Keep failing names beside the reused log for the pre-push gate.
	echo "FULL-SUITE: failing tests (full log: $log_entry):" >&2
	printf '%s\n' "$suite_rows" | (cd -- "$SCRIPT_DIR" && python3 ./full-suite-verdict-store.py failing-tests --log "$log_entry") >&2 \
		|| echo "  (failing-test listing unavailable; read the full log)" >&2
	exit "$code"
fi
