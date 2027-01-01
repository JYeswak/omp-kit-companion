#!/bin/sh
# Integration-only adapter for scripts/fresh-gate.sh; the installed router handles save pushes.
# The gate is always executed from the exact commit archive, never the working tree.
set -eu
ROOT=$(git rev-parse --show-toplevel)
# Git supplies repository selectors to hooks. ROOT is resolved first; fixture
# processes below must not inherit those selectors or config overrides.
for name in $(env | cut -d= -f1); do
	case "$name" in
		GIT_*) [ "$name" = GIT_TERMINAL_PROMPT ] || unset "$name" ;;
	esac
done
IFS=' '
read -r local_ref local_sha remote_ref remote_sha || exit 0
: "${remote_ref:-}"
# GATESCR1: the ref line is the only stdin; every checker and suite gets /dev/null instead of a writerless pipe.
exec </dev/null
# An inherited FRESH_GATE_SKIP_REGEX must never skip the regex budget on main; only scratch refs set it below.
unset FRESH_GATE_SKIP_REGEX
# ttsr-harness resolves repo-relative case paths against OMP_KIT_CASE_CWD (76a722f2), not the archive root.
export OMP_KIT_CASE_CWD="$ROOT"
# Scratch measurement refs skip only the regex-budget judgment; every other check and all main pushes are judged.
case "${remote_ref:-}" in refs/heads/scratch/*) export FRESH_GATE_SKIP_REGEX="scratch measurement ref; main pushes still judged" ;;
	refs/heads/wip/*) [ ! -f "$ROOT/scripts/pre-push-wip-fast.sh" ] || exec sh "$ROOT/scripts/pre-push-wip-fast.sh" "$ROOT" "$local_ref" "$local_sha" "$remote_sha" "$remote_ref" ;;
esac
case "${local_ref:-}" in
	''|delete|*:delete) exit 0 ;;
esac
case "${local_sha:-}" in
	''|0000000000000000000000000000000000000000) exit 0 ;;
esac
# Each extract is a reaper-owned dir (ompkit-fp72.40); .owner records this pid so the reaper can take it.
# OVNFSARCHIVE1: a checkout with a .git FILE stages on the local gate-work fallback, not the ovnfs mount.
archive_base() {
	if [ -f "$ROOT/.git" ]; then
		printf '%s\n' "${OMP_KIT_GATE_WORK_ROOT:-${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/gate-work}"
	else
		printf '%s\n' "$ROOT/var/agent-tmp"
	fi
}
owned_dir() {
	# A fresh clone has no var/ (it is gitignored); every clone's first gate run must create the scratch root.
	mkdir -p "$ROOT/var/agent-tmp" || return 1
	# Self-contained on purpose: tests/cli/release-local-advance-installers.test.ts slices this
	# function out of the file and runs it alone, so it must not call archive_base().
	base="$ROOT/var/agent-tmp"
	if [ -f "$ROOT/.git" ]; then
		base="${OMP_KIT_GATE_WORK_ROOT:-${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/gate-work}"
	fi
	# A shared root must not be world-readable: every private-repo extract lands inside it.
	( umask 077; mkdir -p "$base" ) || return 1
	dir=$(mktemp -d "$base/$1.$$.XXXXXX") || return 1 # tempsafe: gate-owned archive root, own .owner record, reclaimed by sweep_dead_extracts
	start=$(ps -p $$ -o lstart= 2>/dev/null | sed 's/^ *//;s/ *$//')
	created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
	if [ -n "$start" ]; then
		printf 'pid=%s\nprocess_start=%s\nlabel=%s\nrepo=%s\ncreated_at=%s\nargv0=%s\n' "$$" "$start" "$1" "$ROOT" "$created" "$0" > "$dir/.owner"
	else
		printf 'pid=%s\nlabel=%s\nrepo=%s\ncreated=%s\n' "$$" "$1" "$ROOT" "$created" > "$dir/.owner"
	fi
	mkdir "$dir/tree"
	printf '%s' "$dir"
}
archive_root=""
base_root=""
gate_red=0
# Cleanup removes files, symlinks and sockets; a red gate keeps only gate.log and .owner for reading.
cleanup() {
	for dir in ${archive_root:+"$archive_root"} ${base_root:+"$base_root"}; do
		[ -d "$dir" ] || continue
		chmod -R u+w "$dir" 2>/dev/null || true
		if [ "$gate_red" = 1 ] && [ "$dir" = "$archive_root" ]; then
			find "$dir" ! -type d ! -path "$dir/gate.log" ! -path "$dir/.owner" -delete 2>/dev/null || true
		else
			find "$dir" ! -type d -delete 2>/dev/null || true
		fi
		find "$dir" -depth -type d -empty -delete 2>/dev/null || true
	done
}
# A new tag on the push destination's main is admitted by the installed
# hosted proof reader. It never runs a test suite or loads policy from the tag.
tag_on_main_verdict() {
	url=$4
	case "$url" in
		https://github.com/*) repository=${url#https://github.com/} ;;
		git@github.com:*) repository=${url#git@github.com:} ;;
		ssh://git@github.com/*) repository=${url#ssh://git@github.com/} ;;
		*) printf 'pre-push-gate: REFUSED new tag %s: cannot resolve the GitHub push destination\n' "$1" >&2; exit 1 ;;
	esac
	repository=${repository%.git}
	if ! printf '%s\n' "$repository" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'; then
		printf 'pre-push-gate: REFUSED new tag %s: invalid GitHub repository\n' "$1" >&2
		exit 1
	fi
	tag_hook_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
	if ! (cd -- "$tag_hook_dir" && python3 -B pysafe.py run --timeout 40 -- \
		sh ./release-preflight.sh ci "$repository" "$2"); then
		printf 'pre-push-gate: REFUSED new tag %s: hosted qualification did not pass for %s\n' "$1" "$2" >&2
		exit 1
	fi
	printf 'pre-push-gate: ADMIT new tag %s: %s is %s; exact hosted qualification PASS\n' "$1" "$2" "$3"
	exit 0
}
ZERO40=0000000000000000000000000000000000000000
case "${remote_ref:-}" in
	refs/tags/*)
		if [ "${remote_sha:-}" = "$ZERO40" ]; then
			push_remote=${1:-}
			if [ -z "$push_remote" ]; then
				push_remote=origin
				remote_note="admitted with remote unknown to the hook; judged against origin/main"
			else
				remote_note="an ancestor of $push_remote/main"
			fi
			tag_target=$(git -C "$ROOT" rev-parse "$local_sha^{commit}" 2>/dev/null) || tag_target=
			destination=${2:-$(git -C "$ROOT" config --get "remote.$push_remote.pushurl" 2>/dev/null ||
				git -C "$ROOT" config --get "remote.$push_remote.url" 2>/dev/null || printf '%s' "$push_remote")}
			if [ -n "$tag_target" ] && git -C "$ROOT" fetch -q "$destination" refs/heads/main 2>/dev/null; then
				main_tip=$(git -C "$ROOT" rev-parse FETCH_HEAD 2>/dev/null) || main_tip=
				if [ -n "$main_tip" ] && git -C "$ROOT" merge-base --is-ancestor "$tag_target" "$main_tip" 2>/dev/null; then
					tag_on_main_verdict "${remote_ref#refs/tags/}" "$tag_target" "$remote_note" "$destination"
				fi
			fi
		fi
		;;
esac
trusted_ref=""
case "${remote_ref:-}:${remote_sha:-}" in
	refs/heads/wip/*:"$ZERO40")
		# PRBRANCHBASE1: a new WIP ref has no old OID. Judge against the exact push
		# destination's main, not a tracking ref, root commit, or candidate policy.
		push_destination=${2:-${1:-origin}}
		hook_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
		if ! main_advertisement=$(cd "$hook_dir" && GIT_TERMINAL_PROMPT=0 PYTHONPATH='' python3 -B -m pysafe run --timeout 8 -- \
			git -C "$ROOT" ls-remote --exit-code --refs -- "$push_destination" refs/heads/main 2>/dev/null); then
			printf 'pre-push-gate: WIP_BASE_UNAVAILABLE: cannot read destination main; nothing was pushed\n' >&2
			exit 1
		fi
		main_tip=$(printf '%s\n' "$main_advertisement" |
			awk -F '\t' 'NF == 2 && $2 == "refs/heads/main" && length($1) == 40 && $1 ~ /^[0-9a-f]+$/ { print $1 }')
		# WIPBEHIND1: a merge queue accepts a BEHIND candidate; land re-parents and re-gates the successor.
		if [ -z "$main_tip" ]; then
			printf 'pre-push-gate: WIP_BASE_UNAVAILABLE: destination main advertisement had no main ref; nothing was pushed\n' >&2
			exit 1
		fi
		if git -C "$ROOT" merge-base --is-ancestor "$main_tip" "$local_sha" 2>/dev/null; then
			base_ref=$main_tip # the candidate already contains the live tip
		elif git -C "$ROOT" merge-base "$main_tip" "$local_sha" >/dev/null 2>&1; then
			# PUSHBEHIND1: judge the behind candidate's merge-base..candidate range; destination main stays the trusted archive.
			trusted_ref=$main_tip
			base_ref=$(git -C "$ROOT" merge-base "$main_tip" "$local_sha") || { printf 'pre-push-gate: cannot find merge base with destination main\n' >&2; exit 1; }
		else
			printf 'pre-push-gate: WIP_BASE_NOT_ANCESTOR: the candidate diverged from destination main; rebase before opening this branch\n' >&2
			exit 1
		fi
		;;
	*:"$ZERO40"|*:)
		base=$(git -C "$ROOT" rev-list --max-parents=0 "$local_sha" | tail -n 1)
		if git -C "$ROOT" cat-file -e "$base^" 2>/dev/null; then base_ref=$base; else base_ref=; fi
		;;
	*) base_ref=$remote_sha ;;
esac
# Pre-push wakes the reconciler to confirm origin/main and request every landed commit; OMP_KIT_RELEASE_VERDICT=0 opts out.
start_release_verdict() {
	if [ "${OMP_KIT_RELEASE_VERDICT:-1}" != 0 ] && [ "${remote_ref:-}" = refs/heads/main ] \
		&& [ -n "$log_git" ] && [ -n "${local_sha:-}" ] && [ -f "$ROOT/scripts/release-verdict.sh" ] \
		&& [ -f "$ROOT/scripts/release-verdict-start.py" ]; then
		# AUTOCUTVERDICT1 (ompkit-hbt6q): the child lives in scripts/release-verdict-start.py so omp-kit land, whose
		# exact-parent push runs from a private checkout that has no hooks, schedules the same qualification.
		if OMP_KIT_RELEASE_VERDICT_PREVIOUS_MAIN="$remote_sha" \
			python3 -B "$ROOT/scripts/release-verdict-start.py" "$ROOT" "$local_sha" </dev/null >>"$log_git/omp-kit/release-verdict.log" 2>&1; then
			printf 'release verdict: scheduled for %s (log %s)\n' "$local_sha" "$log_git/omp-kit/release-verdict.log"
		else
			printf 'release verdict: could not schedule %s (log %s)\n' "$local_sha" "$log_git/omp-kit/release-verdict.log" >&2
		fi
	fi
}
# COMMITPARITY1 (ompkit-9d9fx): the commit gate records tree, parent, normalized message, base and mirror blob; any mismatch runs the full gate.
if [ -n "${base_ref:-}" ] && [ "$base_ref" = "${remote_sha:-}" ] && [ "${PRE_PUSH_FULL_SUITE:-release}" != push ]; then
	reuse_parents=$(git -C "$ROOT" rev-list --parents -n 1 "$local_sha" 2>/dev/null) || reuse_parents=
	reuse_parent=${reuse_parents#* }
	case "$reuse_parent" in *' '*|"$reuse_parents") reuse_parent= ;; esac
	reuse_tree=$(git -C "$ROOT" rev-parse -q --verify "$local_sha^{tree}" 2>/dev/null) || reuse_tree=
	reuse_message=$(git -C "$ROOT" cat-file commit "$local_sha" 2>/dev/null | sed '1,/^$/d' | git -C "$ROOT" stripspace | git -C "$ROOT" hash-object --stdin) || reuse_message=
	reuse_gate=$(git -C "$ROOT" hash-object -- "$0" 2>/dev/null) || reuse_gate=
	log_git=$(git -C "$ROOT" rev-parse --absolute-git-dir 2>/dev/null) || log_git=
	if [ -n "$reuse_parent" ] && [ -n "$reuse_tree" ] && [ -n "$reuse_message" ] && [ -n "$reuse_gate" ] && [ -n "$log_git" ]; then
		reuse_key=$(printf 'commit-gate-v1\n%s\n%s\n%s\n%s\n%s\n' "$reuse_tree" "$reuse_parent" "$base_ref" "$reuse_message" "$reuse_gate" | git -C "$ROOT" hash-object --stdin) || reuse_key=
		if [ -n "$reuse_key" ] && [ -f "$log_git/omp-kit/commit-gate-pass/$reuse_key" ]; then
			printf 'FRESH-GATE: VERDICT REUSED commit-gate PASS commit=%s tree=%s base=%s record=%s\n' "$local_sha" "$reuse_tree" "$base_ref" "$reuse_key"
			start_release_verdict
			exit 0
		fi
	fi
fi
# COMMITADMISSION1 (ompkit-commit-admission-t1qyz): exact sole-parent enrolled main advances
# reuse a mode-discriminated parent-owned admission record only after all range checks.
log_git=$(git -C "$ROOT" rev-parse --absolute-git-dir 2>/dev/null) || log_git=
admission_mode=0 admission_reuse=0 admission_eligible=0 admission_key='' admission_tree='' admission_message='' admission_mirror='' admission_policy=''
admission_record_valid() {
	[ -f "$1" ] || return 1
	for admission_field in "mode=admission" "tree=$admission_tree" "parent=$base_ref" "base=$base_ref" "message=$admission_message" "mirror=$admission_mirror" "policy=$admission_policy"; do
		grep -Fxq "$admission_field" "$1" 2>/dev/null || return 1
	done
}
if [ -n "${base_ref:-}" ] && [ "$base_ref" = "${remote_sha:-}" ] && [ "${PRE_PUSH_FULL_SUITE:-release}" != push ] && [ "${local_ref:-}" = refs/heads/main ] && [ "${remote_ref:-}" = refs/heads/main ]; then
	admission_parents=$(git -C "$ROOT" rev-list --parents -n 1 "$local_sha" 2>/dev/null) || admission_parents=
	admission_parent=${admission_parents#* }
	case "$admission_parent" in *' '*|"$admission_parents") admission_parent= ;; esac
	if [ "$admission_parent" = "$base_ref" ]; then
		admission_tree=$(git -C "$ROOT" rev-parse -q --verify "$local_sha^{tree}" 2>/dev/null) || admission_tree=
		admission_message=$(git -C "$ROOT" cat-file commit "$local_sha" 2>/dev/null | sed '1,/^$/d' | git -C "$ROOT" stripspace | git -C "$ROOT" hash-object --stdin) || admission_message=
		admission_mirror=$(git -C "$ROOT" hash-object -- "$0" 2>/dev/null) || admission_mirror=
		admission_policy=$(git -C "$ROOT" rev-parse -q --verify "$base_ref:scripts/fresh-gate.sh" 2>/dev/null) || admission_policy=
		if [ -n "$admission_tree" ] && [ -n "$admission_message" ] && [ -n "$admission_mirror" ] && [ -n "$admission_policy" ] && git -C "$ROOT" cat-file blob "$admission_policy" 2>/dev/null | grep -Fxq '# omp-kit land-admission v1'; then
			admission_key=$(printf 'commit-gate-admission-v1\nmode=admission\n%s\n%s\n%s\n%s\n%s\n%s\n' "$admission_tree" "$base_ref" "$base_ref" "$admission_message" "$admission_mirror" "$admission_policy" | git -C "$ROOT" hash-object --stdin) || admission_key=
			[ -n "$admission_key" ] && admission_eligible=1
		fi
	fi
fi
if [ "${OMP_KIT_COMMIT_ADMISSION:-0}" = 1 ]; then
	if [ "$admission_eligible" != 1 ]; then
		printf 'pre-push-gate: REFUSED stale or ineligible commit admission request: exact sole-parent enrolled main advance required (base %s)\n' "${base_ref:-none}" >&2
		exit 1
	fi
	admission_mode=1
elif [ "$admission_eligible" = 1 ] && [ -n "$admission_key" ] && [ -n "$log_git" ] && admission_record_valid "$log_git/omp-kit/commit-gate-pass/admission-$admission_key"; then
	admission_reuse=1 admission_mode=1
fi
# GATESCR1: an interrupted run is red; stop_descendants TERMs every descendant and group this gate started,
# then KILLs survivors after a 5 s grace, so cleanup never waits on a hung suite and keeps only .owner + gate.log.
# shellcheck disable=SC2329,SC2317
stop_descendants() {
	tree=$(ps -A -o pid= -o ppid= -o pgid= 2>/dev/null | awk -v root="$$" '
		{ n++; pid[n] = $1; parent[$1] = $2; group[$1] = $3 }
		END {
			mine[root] = 1; grew = 1
			while (grew) { grew = 0; for (i = 1; i <= n; i++) { p = pid[i]; if (!(p in mine) && (parent[p] in mine)) { mine[p] = 1; grew = 1 } } }
			for (p in mine) if (p != root) print p, group[p]
		}')
	[ -n "$tree" ] || return 0
	own_group=$(ps -o pgid= -p "$$" 2>/dev/null | tr -d ' ')
	pids=""
	while read -r p g; do
		pids="$pids $p"
		kill -s TERM "$p" 2>/dev/null || :
		if [ "$g" = "$p" ] && [ "$g" != "$own_group" ]; then kill -s TERM -- "-$g" 2>/dev/null || :; fi
	done <<EOF
$tree
EOF
	grace=0
	while [ "$grace" -lt 50 ]; do
		running=$(ps -A -o pid= -o stat= 2>/dev/null | awk -v want="$pids" '
			BEGIN { n = split(want, w, " "); for (i = 1; i <= n; i++) set[w[i]] = 1 }
			($1 in set) && $2 !~ /Z/ { print $1 }')
		[ -z "$running" ] && return 0
		sleep 0.1
		grace=$((grace + 1))
	done
	for p in $running; do kill -s KILL "$p" 2>/dev/null || :; done
	return 0
}
# shellcheck disable=SC2329,SC2317
on_signal() {
	trap - EXIT
	trap '' HUP INT TERM
	gate_red=1
	stop_descendants
	cleanup
	exit "$1"
}
# GATESCR1 start-up sweep: remove dead gate extracts in this gate's naming class when no process holds them (bounded lsof +D); keep red records (.owner + gate.log).
SWEEP_LSOF_TICKS=${OMP_KIT_GATE_SWEEP_LSOF_TICKS:-300}
# shellcheck disable=SC2329,SC2317
epoch_of() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || printf '0\n'; }
# shellcheck disable=SC2329,SC2317
owner_running() {
	ps -p "$1" >/dev/null 2>&1 || return 1
	if [ -n "$2" ]; then
		[ "$(ps -p "$1" -o lstart= 2>/dev/null | sed 's/^ *//;s/ *$//')" = "$2" ]
		return
	fi
	[ "$3" -ge "$boot" ]
}
# held DIR: status 0 when a process has a file or cwd under DIR, or lsof did not finish in time.
# shellcheck disable=SC2329,SC2317
held() {
	command -v lsof >/dev/null 2>&1 || return 0
	res=$(
		lsof -t +D "$1" 2>/dev/null &
		lp=$!
		( t=0; while [ "$t" -lt "$SWEEP_LSOF_TICKS" ] && kill -0 "$lp" 2>/dev/null; do sleep 0.1; t=$((t + 1)); done; [ "$t" -lt "$SWEEP_LSOF_TICKS" ] || kill -s TERM "$lp" 2>/dev/null ) >/dev/null 2>&1 &
		# This subshell runs under set -e: lsof's "nothing open" status 1 must not end it.
		lrc=0
		wait "$lp" || lrc=$?
		wait
		printf 'rc=%s\n' "$lrc"
	)
	[ "$res" != "rc=1" ]
}
# shellcheck disable=SC2329,SC2317
sweep_dead_extracts() {
	boot=$(sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ sec = \([0-9]*\),.*/\1/p')
	[ -n "$boot" ] || boot=$(awk '$1 == "btime" { print $2 }' /proc/stat 2>/dev/null)
	[ -n "$boot" ] || boot=0
	sweep_base=$(archive_base)
	for dir in "$sweep_base"/pre-push-gate.* "$sweep_base"/pre-push-gate-base.* "$sweep_base"/pre-push-gate-tag.* "$sweep_base"/fresh-gate.* "$ROOT"/var/agent-tmp/pre-push-gate.* "$ROOT"/var/agent-tmp/pre-push-gate-base.* "$ROOT"/var/agent-tmp/pre-push-gate-tag.* "$ROOT"/var/agent-tmp/fresh-gate.*; do
		if [ ! -d "$dir" ] || [ -L "$dir" ]; then continue; fi
		name=${dir##*/}
		label=${name%%.*}
		rest=${name#*.}
		name_pid=${rest%%.*}
		[ "$name_pid" != "$rest" ] || name_pid=
		case "$name_pid" in *[!0-9]*) name_pid= ;; esac
		if [ -f "$dir/.owner" ]; then
			pid=$(sed -n 's/^pid=//p' "$dir/.owner" | head -n 1)
			start=$(sed -n 's/^process_start=//p' "$dir/.owner" | head -n 1)
			[ "$(sed -n 's/^label=//p' "$dir/.owner" | head -n 1)" = "$label" ] || continue
			[ -z "$name_pid" ] || [ "$name_pid" = "$pid" ] || continue
			created=$(epoch_of "$dir/.owner")
		else
			pid=$name_pid
			start=
			created=$(epoch_of "$dir")
		fi
		case "$pid" in ''|*[!0-9]*) continue ;; esac
		owner_running "$pid" "$start" "$created" && continue
		find "$dir" -mindepth 1 -maxdepth 1 ! -name .owner ! -name gate.log | grep -q . || continue
		if held "$dir"; then
			printf 'gate-sweep: kept %s: owner pid %s is gone but a process holds it (or lsof timed out)\n' "$dir" "$pid" >&2
			continue
		fi
		kib=$(du -sk "$dir" 2>/dev/null | cut -f1)
		chmod -R u+w "$dir" 2>/dev/null || :
		if [ "$label" = pre-push-gate ] && [ -f "$dir/.owner" ] && [ -f "$dir/gate.log" ]; then
			find "$dir" ! -type d ! -path "$dir/gate.log" ! -path "$dir/.owner" -delete 2>/dev/null || :
		else
			find "$dir" ! -type d -delete 2>/dev/null || :
		fi
		find "$dir" -depth -type d -empty -delete 2>/dev/null || :
		printf 'gate-sweep: removed extract %s (%s KiB): owner pid %s is gone and no process holds it\n' "$dir" "${kib:-?}" "$pid" >&2
	done
}
trap cleanup EXIT
trap 'on_signal 129' HUP
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
sweep_dead_extracts || :
archive_root=$(owned_dir pre-push-gate) || { printf 'pre-push-gate: cannot stage archive\n' >&2; exit 1; }
# Both owned dirs are made here, in the shell that owns the trap: the body below runs in a subshell,
# and cleanup must know every dir it has to remove.
if [ -n "${base_ref:-}" ]; then
	base_root=$(owned_dir pre-push-gate-base) || { printf 'pre-push-gate: cannot stage base archive\n' >&2; exit 1; }
fi
# Everything from here to the gate runs in gate_body, whose whole output (every checker, not only
# fresh-gate) streams to the terminal and to archive_root/gate.log; a red at any step keeps the log.
gate_body() {
gate_t0=$(date +%s)
archive="$archive_root/tree"
mkdir -p "$archive/var/agent-tmp" && : >"$archive/var/agent-tmp/.export-stamp" && git -C "$ROOT" archive "$local_sha" -- . ':(exclude)var' | tar -xf - -C "$archive" || exit 1
set -- --archive-dir "$archive"
if [ -n "${base_ref:-}" ]; then
	changed=$(git -C "$ROOT" diff --no-renames --name-only "$base_ref" "$local_sha")
else
	changed=$(git -C "$ROOT" diff-tree --root --no-commit-id --name-only -r "$local_sha")
fi
while IFS= read -r path; do
	[ -n "$path" ] && set -- "$@" --changed-file "$path"
done <<EOF
$changed
EOF
# GATE1-B: only executable judging-input changes need the second fresh gate; rules/cases data is judged, never executed.
base_gate_changed=0
while IFS= read -r gate_path; do
	case "$gate_path" in
		src/*|tests/*|bin/*|bunfig.toml|tsconfig.json|package.json|\
		scripts/pre-push-gate.sh|scripts/fresh-gate.sh|scripts/check-*.sh|\
		scripts/gate-wiring.py|.omp/gate-wiring.json|\
		scripts/full-suite-verdict.sh|scripts/full-suite-verdict-store.py|\
		scripts/suite-metrics.py|scripts/suite-hermetic-env.sh|scripts/suite-lease.sh|\
		scripts/kitlib*|scripts/pysafe.py|scripts/tempsafe_check.py|scripts/br_init_check.py|\
		scripts/regexploit-gate.py|scripts/doc-drift-check.sh|scripts/commit-msg-bead.sh|\
		scripts/ref-txn-witness.py|scripts/portable_paths_check.py|scripts/portable-paths-baseline.json|\
		scripts/build-manifest.sh|scripts/runtime-adapter.sh|scripts/rule-class.ts|\
		scripts/ttsr-harness.ts|scripts/test-budget.ts|scripts/affected-tests.ts|\
		scripts/gate-disk-floor.ts|scripts/regex-budget.ts|scripts/regex-budget-ladder.ts|scripts/readme-check.ts|\
		scripts/release-notes.sh|scripts/release-notes.ts|scripts/release_reuse.py|\
		scripts/gate-ci-only.tsv|.github/test-budget.json|.github/core-test-timings.json|.github/release-test-tiers.json)
			base_gate_changed=1
			break ;;
	esac
done <<GATE_PATHS_EOF
$changed
GATE_PATHS_EOF
if [ -n "${base_ref:-}" ]; then
	set -- "$@" --base "$base_ref" --commit "$local_sha"
fi
gate_scripts="$archive"
if [ -n "${base_ref:-}" ]; then
	base_archive="$base_root/tree"
	trusted_base=${trusted_ref:-$base_ref}
	if ! { mkdir -p "$base_archive/var/agent-tmp" && : >"$base_archive/var/agent-tmp/.export-stamp" && git -C "$ROOT" archive "$trusted_base" -- . ':(exclude)var' | tar -xf - -C "$base_archive"; }; then printf 'pre-push-gate: cannot extract base archive\n' >&2; exit 1; fi
	gate_scripts="$base_archive"
fi
 # PUSHIDENTITY1: resolve the pushing seat first from the base archive; refuse an unidentified push before judging.
 if [ ! -f "$gate_scripts/scripts/check-push-identity.sh" ]; then
 	printf 'SKIP push-identity: checker absent from base archive\n' >&2
 else
 	printf '== push-identity\n'
 	identity_out=$(sh "$gate_scripts/scripts/check-push-identity.sh") && identity_rc=0 || identity_rc=$?
 	if [ "$identity_rc" = 0 ]; then
 		identity_seat=${identity_out#seat=}
 		printf 'GREEN push-identity %s\n' "$identity_out"
 		OMP_KIT_PUSH_SEAT="$identity_seat"
 		export OMP_KIT_PUSH_SEAT
 	else
 		printf '%s\n' "$identity_out" >&2
 		printf 'RED push-identity producer_rc=%s\n' "$identity_rc" >&2
 		exit "$identity_rc"
 	fi
 fi
# GATE1 item 6: audit candidate bytes with the base's checker and repo policy.
# On first adoption only, the candidate supplies the checker/policy. Never read
# these from the shared worktree, and never turn an absent checker into a pass.
if [ -f "$gate_scripts/.omp/gate-wiring.json" ] || [ -f "$archive/.omp/gate-wiring.json" ]; then
	wiring_scripts="$gate_scripts"
	[ -f "$wiring_scripts/scripts/gate-wiring.py" ] || wiring_scripts="$archive"
	if [ ! -f "$wiring_scripts/scripts/gate-wiring.py" ]; then
		printf 'RED gate-wiring: configured audit checker missing\n' >&2
		exit 1
	fi
	(cd "$wiring_scripts" && python3 -B scripts/gate-wiring.py --repo "$archive" --policy-root "$gate_scripts")
else
	printf 'SKIP gate-wiring: .omp/gate-wiring.json not configured; no wiring judgment\n'
fi
if [ -n "${base_ref:-}" ]; then
	merge_base=$(git -C "$ROOT" merge-base "$local_sha" "$base_ref") || { printf 'pre-push-gate: cannot find merge base\n' >&2; exit 1; }
	if [ "$merge_base" != "$base_ref" ]; then
		land_paths=$(git -C "$ROOT" diff --name-only "$base_ref" "$local_sha") || { printf 'pre-push-gate: cannot list pushed paths\n' >&2; exit 1; }
		if [ -n "$land_paths" ]; then
			# shellcheck disable=SC2086
			bun run --no-env-file --config=/dev/null "$gate_scripts/src/land-guard.ts" --repo "$ROOT" --base "$merge_base" --tip "$base_ref" --tree "$local_sha" --paths $land_paths || exit 1
		fi
	fi
fi
# TEMPGATE1 (ompkit-dhmzg): the pushed range adds no temp creation outside kitlib; bounded by pysafe.py from the base archive.
if [ ! -f "$gate_scripts/scripts/tempsafe_check.py" ]; then
	printf 'SKIP tempsafe-range: checker absent from base archive\n' >&2
else
	printf '== tempsafe-range\n'
	if python3 -B "$gate_scripts/scripts/pysafe.py" run --timeout 300 -- python3 -B "$gate_scripts/scripts/tempsafe_check.py" --repo "$ROOT" ${base_ref:+--base "$base_ref"} --head "$local_sha"; then
		printf 'GREEN tempsafe-range\n'
	else
		rc=$?
		printf 'RED tempsafe-range producer_rc=%s: the range creates temp dirs outside kitlib (use ownedTmp from src/kitlib/tmp.ts, owned_tmp from scripts/kitlib_tmp.py, or kitlib_tmp from scripts/kitlib-tmp.sh; or justify the line inline with "tempsafe: <reason>")\n' "$rc" >&2
		exit "$rc"
	fi
fi
# KITLIB-RATCHET (ompkit-qwqh1): the pushed range adds no hand-rolled kitlib primitive (raw-spawn/timeout).
if [ ! -f "$gate_scripts/scripts/kitlib_ratchet.py" ]; then
	printf 'SKIP kitlib-range: checker absent from base archive\n' >&2
else
	printf '== kitlib-range\n'
	if python3 -B "$gate_scripts/scripts/pysafe.py" run --timeout 300 -- python3 -B "$gate_scripts/scripts/kitlib_ratchet.py" --repo "$ROOT" ${base_ref:+--base "$base_ref"} --head "$local_sha"; then
		printf 'GREEN kitlib-range\n'
	else
		rc=$?
		printf 'RED kitlib-range producer_rc=%s: the range hand-rolls a kitlib primitive or raises scripts/kitlib-ratchet-baseline.json (spawn through kitlib_run.run from scripts/kitlib_run.py or run() from src/kitlib/run.ts; the allowlist only shrinks, and a "kitlib: <reason>" pragma admits no site it does not count)\n' "$rc" >&2
		exit "$rc"
	fi
fi
# BRINITPIN1: new pushed-range br init sites must bind the fixture's own tracker; the base-archive checker owns policy.
if [ ! -f "$gate_scripts/scripts/br_init_check.py" ]; then
	printf 'SKIP br-init-range: checker absent from base archive\n' >&2
else
	printf '== br-init-range\n'
	if python3 -B "$gate_scripts/scripts/pysafe.py" run --timeout 300 -- python3 -B "$gate_scripts/scripts/br_init_check.py" --repo "$ROOT" ${base_ref:+--base "$base_ref"} --head "$local_sha"; then
		printf 'GREEN br-init-range\n'
	else
		rc=$?
		printf 'RED br-init-range producer_rc=%s: the range adds an unpinned br init (pass --db <fixture/.beads/beads.db> or inline BEADS_DB for that path)\n' "$rc" >&2
		exit "$rc"
	fi
fi
# PORTGATE1: evaluate pushed additions against the base-archive checker and ratchet.
if [ ! -f "$gate_scripts/scripts/check-portable-paths.sh" ]; then
	printf 'SKIP portable-paths-range: checker absent from base archive\n' >&2
else
	printf '== portable-paths-range\n'
	if sh "$gate_scripts/scripts/check-portable-paths.sh" --repo "$ROOT" ${base_ref:+--base "$base_ref"} --head "$local_sha"; then
		printf 'GREEN portable-paths-range\n'
	else
		rc=$?
		printf 'RED portable-paths-range producer_rc=%s: new machine-local paths require resolution through the installed release or a documented config/env setting\n' "$rc" >&2
		exit "$rc"
	fi
fi
# RXRANGE1 (ompkit-cjgav): scanner from the base archive (no .git); --repo names the checkout with the commits; skipped when absent.
if [ ! -f "$gate_scripts/scripts/regexploit-gate.py" ]; then
	printf 'SKIP regexploit-range: checker absent from base archive\n' >&2
elif [ -n "${base_ref:-}" ]; then
	PYTHONPATH="$gate_scripts/scripts" python3 -B -m regexploit-gate --repo "$ROOT" --base "$base_ref" --head "$local_sha"
else
	PYTHONPATH="$gate_scripts/scripts" python3 -B -m regexploit-gate --repo "$ROOT" --head "$local_sha"
fi
# Base owns policy and the bounded bootstrap; its required contracts must remain present.
# Candidate PASS is mandatory, so GATE2's extra base execution cannot change admission.
checker_contracts() {
	contract_root=$1
	contract_role=$2
	if [ ! -f "$gate_scripts/scripts/suite-metrics.py" ]; then
		printf 'pre-push-gate: missing trusted bounded suite executor\n' >&2
		exit 1
	fi
	# GATESPEED1: run only contracts reached by pushed paths via the base archive's affected-tests.ts; selection failure runs all.
	contract_select=""
	contract_selected=0
	contract_run=""
	if [ "$contract_role" = candidate ] && [ -n "${base_ref:-}" ] && [ -f "${base_archive:-}/scripts/affected-tests.ts" ]; then
		set --
		while IFS= read -r contract_changed; do
			[ -n "$contract_changed" ] && set -- "$@" --changed-file "$contract_changed"
		done <<CONTRACT_EOF
$changed
CONTRACT_EOF
		if contract_select=$(bun run --no-env-file --config=/dev/null "$base_archive/scripts/affected-tests.ts" --root "$contract_root" "$@" 2>/dev/null); then
			contract_selected=1
		fi
	fi
for checker_test in \
	publishability.test.sh \
	doc-drift.test.sh \
	derived-check.test.sh \
	dispatch-check.test.sh \
	br-shim.test.sh \
	public-files.test.sh \
	commit-msg-bead.test.sh \
	check-pushed-beads.test.sh \
	release-train.test.sh \
	check-staged-br-init.test.sh \
	full-suite-verdict-incomplete.test.sh \
	pre-push-gate.test.sh
do
	case "$checker_test" in
		full-suite-verdict-incomplete.test.sh|pre-push-gate.test.sh)
			[ "$contract_role" = candidate ] || continue ;;
	esac
	test_path="$contract_root/tests/cli/$checker_test"
	if [ ! -f "$test_path" ]; then
		printf 'pre-push-gate: missing checker contract %s\n' "$checker_test" >&2
		exit 1
	fi
	[ "$contract_role" = candidate ] || continue
	if [ "$contract_selected" = 1 ] && ! printf '%s\n' "$contract_select" | grep -Fqx "tests/cli/$checker_test"; then
		printf 'SKIP checker-contract %s: no pushed path reaches it\n' "$checker_test"
		continue
	fi
	contract_run="$contract_run $checker_test"
done
# GATESPEED1: plan reached contracts against the push budget; changed-test and gate-own contracts are mandatory.
if [ "$contract_selected" = 1 ] && [ -n "$contract_run" ]; then
	contract_mandatory=""
	contract_optional=""
	for checker_test in $contract_run; do
		if printf '%s\n' "$changed" | grep -Fqx "tests/cli/$checker_test"; then
			contract_mandatory="$contract_mandatory $checker_test"
		elif { [ "$checker_test" = pre-push-gate.test.sh ] || [ "$checker_test" = full-suite-verdict-incomplete.test.sh ]; } \
			&& printf '%s\n' "$changed" | grep -Eq '^(scripts/(pre-push-gate\.sh|fresh-gate\.sh|full-suite-verdict\.sh|full-suite-verdict-store\.py|suite-metrics\.py|affected-tests\.ts)|src/affected-tests\.ts)$'; then
			contract_mandatory="$contract_mandatory $checker_test"
		else
			contract_optional="$contract_optional $checker_test"
		fi
	done
	contract_budget=$((${PRE_PUSH_BUDGET_SECS:-55} - ($(date +%s) - gate_t0) - 30))
	contract_kept=""
	if [ -n "$contract_optional" ] && [ "$contract_budget" -ge 1 ]; then
		set -- --timings "$base_archive/.github/core-test-timings.json"
		if contract_tables=$(python3 "$base_archive/scripts/full-suite-verdict-store.py" timings --repo "$ROOT" 2>/dev/null); then
			set -- "$@" --timings "$contract_tables/script-test-timings.json"
		fi
		for checker_test in $contract_mandatory; do set -- "$@" --changed-file "tests/cli/$checker_test"; done
		set -- "$@" --
		for checker_test in $contract_mandatory $contract_optional; do set -- "$@" "tests/cli/$checker_test"; done
		contract_kept=$(bun run --no-env-file --config=/dev/null "$base_archive/scripts/affected-tests.ts" --plan \
			--budget-secs "$contract_budget" --workers 12 "$@" 2>/dev/null) || contract_kept=""
	fi
	contract_run="$contract_mandatory"
	for checker_test in $contract_optional; do
		if printf '%s\n' "$contract_kept" | grep -Fqx "tests/cli/$checker_test"; then
			contract_run="$contract_run $checker_test"
		else
			printf 'DEFERRED checker-contract %s: over the push budget; the release full suite runs it\n' "$checker_test"
		fi
	done
fi
# GATESPEED1: the selected contracts run at the same time, each to its own record and output, and
# are reported in list order; any red refuses the push after all have finished. The ones that pass
# are handed to fresh-gate, which does not run them again in the focused stage.
contract_pids=""
mkdir -p "$archive_root/contracts" "$archive_root/contract-tmp"
# Trusted judge contracts run in their own stamped tree with scratch outside the archive.
for checker_test in $contract_run; do
	(
		# gate_body runs under set -e: capture the status in an AND-OR list, or a red contract ends
		# this subshell before its code is written and reads back as 1.
		contract_child_rc=0
		TMPDIR="$archive_root/contract-tmp" python3 -c 'import runpy, sys; sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$gate_scripts/scripts/suite-metrics.py" run --record "$archive_root/contracts/$contract_role-$checker_test.json" --path "tests/cli/$checker_test" --runner sh --tree "$local_sha" --cwd "$contract_root" --deadline "${FULL_SUITE_TIMEOUT_SECS:-1800}" -- sh "$contract_root/tests/cli/$checker_test" >"$archive_root/contracts/$checker_test.out" 2>&1 || contract_child_rc=$?
		printf '%s\n' "$contract_child_rc" >"$archive_root/contracts/$checker_test.rc"
	) &
	contract_pids="$contract_pids $!"
done
for contract_pid in $contract_pids; do wait "$contract_pid" || :; done
contract_red=0
for checker_test in $contract_run; do
	printf '== checker-contract %s role=%s\n' "$checker_test" "$contract_role"
	cat "$archive_root/contracts/$checker_test.out"
	contract_rc=$(cat "$archive_root/contracts/$checker_test.rc" 2>/dev/null) || contract_rc=1
	case "$contract_rc" in ''|*[!0-9]*) contract_rc=1 ;; esac
	if [ "$contract_rc" = 0 ]; then
		printf 'GREEN checker-contract %s role=%s\n' "$checker_test" "$contract_role"
		printf 'tests/cli/%s\n' "$checker_test" >>"$archive_root/contracts-passed.txt"
	else
		printf 'RED checker-contract %s producer_rc=%s\n' "$checker_test" "$contract_rc" >&2
		[ "$contract_red" != 0 ] || contract_red=$contract_rc
	fi
done
[ "$contract_red" = 0 ] || exit "$contract_red"
}
if [ "$gate_scripts" != "$archive" ] && [ "${admission_mode:-0}" != 1 ]; then
	checker_contracts "$gate_scripts" base
fi
# COMMIT1: every pushed non-merge commit names a bead id that exists in the
# repo tracker. Reads git objects only, so commit-tree landings are checked.
# Skipped until the base archive carries the checker (first landing).
if [ ! -f "$gate_scripts/scripts/check-pushed-beads.sh" ]; then
	printf 'SKIP pushed-bead-ids: checker absent from base archive\n' >&2
elif [ -n "${base_ref:-}" ]; then
	printf '== pushed-bead-ids\n'
	if sh "$gate_scripts/scripts/check-pushed-beads.sh" --repo "$ROOT" --base "$base_ref" --tip "$local_sha"; then
		printf 'GREEN pushed-bead-ids\n'
	else
		rc=$?
		printf 'RED pushed-bead-ids producer_rc=%s\n' "$rc" >&2
		exit "$rc"
	fi
else
	printf 'SKIP pushed-bead-ids: no base to range against\n' >&2
fi
# FLY2-3: every pushed non-merge commit must import only files present in its
# own tree. Skipped until the base archive carries the checker (first landing).
if [ ! -f "$gate_scripts/scripts/check-commit-imports.sh" ]; then
	printf 'SKIP commit-imports: checker absent from base archive\n' >&2
elif [ -n "${base_ref:-}" ]; then
	printf '== commit-imports\n'
	if sh "$gate_scripts/scripts/check-commit-imports.sh" --repo "$ROOT" --base "$base_ref" --tip "$local_sha"; then
		printf 'GREEN commit-imports\n'
	else
		rc=$?
		printf 'RED commit-imports producer_rc=%s\n' "$rc" >&2
		exit "$rc"
	fi
else
	printf 'SKIP commit-imports: no base to range against\n' >&2
fi
# PUB1a: a push that changes the CLI surface without touching its docs is
# refused, naming the undocumented surface. Skipped until the base archive
# carries the checker (first landing).
if [ ! -f "$gate_scripts/scripts/doc-drift-check.sh" ]; then
	printf 'SKIP doc-drift: checker absent from base archive\n' >&2
elif [ -n "${base_ref:-}" ]; then
	printf '== doc-drift\n'
	if sh "$gate_scripts/scripts/doc-drift-check.sh" "$base_ref" "$local_sha" "$ROOT"; then
		printf 'GREEN doc-drift\n'
	else
		rc=$?
		printf 'RED doc-drift producer_rc=%s\n' "$rc" >&2
		exit "$rc"
	fi
else
	printf 'SKIP doc-drift: no base to range against\n' >&2
fi
if [ "${admission_mode:-0}" = 1 ]; then
	if [ "${admission_reuse:-0}" = 1 ]; then
		printf 'FRESH-GATE: VERDICT REUSED commit-admission PASS commit=%s tree=%s base=%s record=%s\n' "$local_sha" "$admission_tree" "$base_ref" "$admission_key"
		exit 0
	fi
	admission_script="$base_archive/scripts/fresh-gate.sh"
	admission_runner="$base_archive/scripts/pysafe.py"
	if [ ! -f "$admission_script" ] || [ ! -f "$admission_runner" ] || [ "$(git -C "$ROOT" hash-object -- "$admission_script" 2>/dev/null)" != "$admission_policy" ]; then
		printf 'RED commit-admission: parent policy gate or bounded runner missing or does not match %s\n' "$admission_policy" >&2
		exit 1
	fi
	admission_timeout=${OMP_KIT_COMMIT_ADMISSION_TIMEOUT_S:-60}
	case "$admission_timeout" in ''|*[!0-9]*|0) admission_timeout=60 ;; esac
	admission_log="$archive_root/commit-admission.log"
	admission_rc=0
	(cd "$base_archive" && FRESH_GATE_REPO="$ROOT" FRESH_GATE_LEDGER="" OMP_KIT_CASE_CWD="$ROOT" \
		python3 -B "$admission_runner" run --timeout "$admission_timeout" -- \
		sh "$admission_script" --admission --commit "$local_sha" --base "$base_ref") >"$admission_log" 2>&1 || admission_rc=$?
	cat "$admission_log"
	admission_passes=$(grep -Fxc "FRESH-GATE: ADMISSION PASS commit=$local_sha base=$base_ref" "$admission_log" 2>/dev/null | awk '{ n += $1 } END { print n + 0 }')
	if [ "$admission_rc" != 0 ] || [ "$admission_passes" != 1 ] || grep -Eq '^FRESH-GATE: (GREEN|COMPLETION|VERDICT REUSED)\b' "$admission_log"; then
		printf 'RED commit-admission: bounded parent admission did not return an authentic PASS for %s against %s (rc=%s)\n' "$local_sha" "$base_ref" "$admission_rc" >&2
		[ "$admission_rc" != 0 ] || admission_rc=1
		exit "$admission_rc"
	fi
	printf '== commit-admission\nGREEN commit-admission parent=%s base=%s\n' "$admission_policy" "$base_ref"
	exit 0
fi
# Not `exec`: exec replaces this shell, so the EXIT trap above never ran and every push leaked
# its archive extracts into var/agent-tmp (ompkit-fp72.40). The gate runs as a child.
# GATE1-B: when judging code changes, the base's fresh gate judges candidate
# data before the candidate can judge itself. Unchanged judging code needs no
# duplicate run. RUNFROMTREE1 still requires the candidate runner/contracts;
# only its focused report may qualify its main-role full-suite verdict.
candidate_contract_root="$archive"; if [ "$gate_scripts" != "$archive" ]; then candidate_contract_root="$archive_root/contract-tree"; if ! { mkdir -p "$candidate_contract_root/var/agent-tmp" && : >"$candidate_contract_root/var/agent-tmp/.export-stamp" && git -C "$ROOT" archive "$local_sha" -- . ':(exclude)var' | tar -xf - -C "$candidate_contract_root"; }; then printf 'pre-push-gate: cannot stage contract tree\n' >&2; exit 1; fi; fi
checker_contracts "$candidate_contract_root" candidate
ledger_git=$(git -C "$ROOT" rev-parse --absolute-git-dir) || { printf 'pre-push-gate: cannot resolve git dir for fresh-gate ledger\n' >&2; exit 1; }
# NODOUBLEPASS1 (ompkit-bp50d): the focused gate reports what it ran GREEN on this tree; the verdict
# below runs only the complement. The report lives beside the archive, inside this gate's owned dir.
focused_passed="$archive_root/focused-passed.txt"
rm -f "$focused_passed"
# GATESPEED1 (J-2026-10-31-09): a push takes under 1 minute. The focused tests get what is left of
# a 55 s push budget after the stages above, less 15 s for fresh-gate's own judging (measured 12 s),
# with a 15 s minimum; the planner defers the rest by name to the release's full suite.
# PRE_PUSH_BUDGET_SECS or FRESH_GATE_TEST_BUDGET_SECS set by the caller wins.
gate_elapsed=$(($(date +%s) - gate_t0))
focus_budget=$((${PRE_PUSH_BUDGET_SECS:-55} - gate_elapsed - 15))
[ "$focus_budget" -ge 15 ] || focus_budget=15
printf 'push budget: %ss used before the focused stage; focused budget %ss\n' "$gate_elapsed" "${FRESH_GATE_TEST_BUDGET_SECS:-$focus_budget}"; export FRESH_GATE_FAST_ONLY=1
if [ -n "${base_ref:-}" ] && [ "$base_gate_changed" = 1 ]; then
	printf '== fresh-gate role=base\n'
	base_judge_tree="$archive_root/base-judge-tree"; if ! { mkdir -p "$base_judge_tree/var/agent-tmp" && : >"$base_judge_tree/var/agent-tmp/.export-stamp" && git -C "$ROOT" archive "$local_sha" -- . ':(exclude)var' | tar -xf - -C "$base_judge_tree"; }; then printf 'pre-push-gate: cannot stage base judge tree\n' >&2; exit 1; fi
	FRESH_GATE_TEST_BUDGET_SECS="${FRESH_GATE_TEST_BUDGET_SECS:-$focus_budget}" \
	FRESH_GATE_REPO="$ROOT" FRESH_GATE_LEDGER="$ledger_git/omp-kit/fresh-gate-runs.jsonl" \
	FRESH_GATE_PASSED_OUT="$archive_root/base-focused-passed.txt" FRESH_GATE_PASSED_IN="$archive_root/contracts-passed.txt" \
		sh "$gate_scripts/scripts/fresh-gate.sh" "$@" --archive-dir "$base_judge_tree"
	# GATESPEED1 (ompkit-774u.71): when the candidate's judging files hash to the base's judge (a change
	# under src/ or tests/ only), both passes run the same runner on the same tree, so the base pass's
	# focused GREEN is the candidate pass's answer; the full-suite cache reuses on the same three keys.
	# A changed judging file gives a different judge, and the candidate pass runs everything again.
	base_passed="$archive_root/base-focused-passed.txt"
	if [ -s "$base_passed" ] &&
		[ "$(sed -n '1s/^tree //p' "$base_passed")" = "$(git -C "$ROOT" rev-parse "$local_sha^{tree}")" ] &&
		candidate_judge=$(cd "$archive/scripts" && python3 -B suite-metrics.py identity --root "$archive" --scope focused </dev/null 2>/dev/null) &&
		[ -n "$candidate_judge" ] && [ "$(sed -n '2s/^judge //p' "$base_passed")" = "$candidate_judge" ]; then
		sed -n '4,$p' "$base_passed" >>"$archive_root/contracts-passed.txt"
		printf 'focused: candidate judge %s equals the base pass judge; its GREEN files are reused\n' "$candidate_judge"
	fi
fi
gate_scripts="$archive"
FRESH_GATE_TEST_BUDGET_SECS="${FRESH_GATE_TEST_BUDGET_SECS:-$focus_budget}" \
FRESH_GATE_REPO="$ROOT" FRESH_GATE_LEDGER="$ledger_git/omp-kit/fresh-gate-runs.jsonl" FRESH_GATE_PASSED_OUT="$focused_passed" FRESH_GATE_PASSED_IN="$archive_root/contracts-passed.txt" \
	sh "$gate_scripts/scripts/fresh-gate.sh" "$@"
if [ "${PRE_PUSH_FULL_SUITE:-release}" != push ]; then
	# GATESPEED1 (ompkit-774u.71, J-2026-10-31-09): pushes take under 4 minutes, so the complete suite
	# (about 25 minutes) gates the release instead: release-local refuses unless the exact source
	# tree has a main-role full-suite PASS. PRE_PUSH_FULL_SUITE=push restores the in-push run.
	printf 'DEFERRED full-suite-verdict: the complete suite gates the release, not the push; before release-local run: sh scripts/full-suite-verdict.sh --repo %s --commit %s --judge-role main\n' "$ROOT" "$local_sha"
elif [ ! -f "$gate_scripts/scripts/full-suite-verdict.sh" ]; then
	if [ -n "${base_ref:-}" ] && [ -f "$base_archive/scripts/full-suite-verdict.sh" ]; then
		printf 'RED full-suite-verdict CANDIDATE_RUNNER_MISSING: candidate removed the required runner\n' >&2
		exit 1
	fi
	printf 'SKIP full-suite-verdict: checker absent from base archive\n' >&2
else
	printf '== full-suite-verdict\n'
	set -- --repo "$ROOT" --commit "$local_sha" --judge-role main --archive-dir "$archive"
	[ -f "$focused_passed" ] && set -- "$@" --focused-passed "$focused_passed"
	if sh "$gate_scripts/scripts/full-suite-verdict.sh" "$@"; then
		printf 'GREEN full-suite-verdict\n'
	else
		rc=$?
		printf 'RED full-suite-verdict producer_rc=%s\n' "$rc" >&2
		exit "$rc"
	fi
fi
}
# The body runs as a plain subshell, not inside `||`: POSIX ignores set -e anywhere in an AND-OR
# list, so `( gate_body ) || st=$?` would let a failing early checker fall through. set +e is
# scoped to this group only; the subshell re-enables set -e for every step of the body. The status
# goes through a file because a pipeline reports tee's.
# GATESCR1: the body runs in the background and the shell waits for it, because a POSIX shell defers
# a trap until its foreground job ends: with a hung suite in the foreground, HUP/INT/TERM never ran
# the handler and the extract stayed (pids 4475, 2964, 2026-10-18). `wait` returns on the signal.
{ set +e; ( set -e; gate_body ); printf '%s\n' "$?" >"$archive_root/gate.rc"; } 2>&1 | tee "$archive_root/gate.log" &
wait "$!" || :
gate_rc=$(cat "$archive_root/gate.rc" 2>/dev/null) || gate_rc=1
case "$gate_rc" in ''|*[!0-9]*) gate_rc=1 ;; esac
[ "$gate_rc" = 0 ] || gate_red=1
# CI-SPEED (ompkit-bp50d): a green gate's log is the only record of its phase anatomy and of the
# full-suite join decision; keep it beside the fresh-gate ledger, local to this checkout, never committed.
log_git=$(git -C "$ROOT" rev-parse --absolute-git-dir 2>/dev/null) || log_git=""
if [ -f "$archive_root/gate.log" ] && [ -n "$log_git" ] && mkdir -p "$log_git/omp-kit/gate-logs" 2>/dev/null; then
	cp "$archive_root/gate.log" "$log_git/omp-kit/gate-logs/${local_sha:-unknown}.$(date -u +%Y%m%dT%H%M%SZ).log" 2>/dev/null || :
fi
# RELCLOCK1: see start_release_verdict above.
if [ "$gate_rc" = 0 ]; then
	start_release_verdict
fi
trap - EXIT
cleanup
exit "$gate_rc"
