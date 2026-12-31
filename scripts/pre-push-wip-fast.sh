#!/bin/sh
# WIPFASTGATE1 (ompkit-rhy9.49): a push to refs/heads/wip/* runs only the push
# protections (push identity and a secret scan of the pushed content), then
# exits 0. The full gate contracts, fresh-gate judging and focused tests are
# skipped for these throwaway branches; land and hosted CI still judge.
set -eu
root=${1:?pre-push-wip-fast: missing repository root}
local_ref=${2:-}
local_sha=${3:-}
remote_sha=${4:-}
remote_ref=${5:-}
ZERO40=0000000000000000000000000000000000000000
case "$local_ref" in
	''|delete|*:delete) exit 0 ;;
esac
case "$local_sha" in
	''|"$ZERO40") exit 0 ;;
esac
case "$remote_ref" in
	refs/heads/wip/*) ;;
	*) exit 2 ;;
esac
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$here/kitlib-tmp.sh"
work='' # assigned by kitlib_tmp via eval
kitlib_tmp work pre-push-wip-fast || { printf 'pre-push-gate: cannot stage WIP fast-path scan\n' >&2; exit 1; }

identity_script="$root/scripts/check-push-identity.sh"
if [ ! -f "$identity_script" ]; then
	printf 'RED push-identity: checker missing from candidate tree\n' >&2
	exit 1
fi
printf '== push-identity\n'
identity_out=$(sh "$identity_script") && identity_rc=0 || identity_rc=$?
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

# Scan the pushed content: the files changed from the previous remote tip (or
# the branch's base) to this tip. The staged-blob source scan is the same vault
# secret scan the pre-commit hook runs; isolate it in a temporary repository so
# the checkout's index and HEAD are never touched.
scan_script="$root/scripts/pre-commit-secret-scan.sh"
if [ ! -f "$scan_script" ]; then
	printf 'RED secret-scan: checker missing from candidate tree\n' >&2
	exit 1
fi
scan_base=
case "$remote_sha" in
	''|"$ZERO40") ;;
	*)
		if git -C "$root" cat-file -e "$remote_sha^{commit}" 2>/dev/null; then
			scan_base=$remote_sha
		fi
		;;
esac
if [ -z "$scan_base" ]; then
	for candidate_ref in refs/remotes/origin/main refs/heads/main; do
		tip=$(git -C "$root" rev-parse -q --verify "$candidate_ref^{commit}" 2>/dev/null) || continue
		merge_base=$(git -C "$root" merge-base "$tip" "$local_sha" 2>/dev/null) || continue
		[ "$merge_base" != "$local_sha" ] || continue
		scan_base=$merge_base
		break
	done
fi
if [ -z "$scan_base" ]; then
	scan_base=$(git -C "$root" rev-parse -q --verify "$local_sha^" 2>/dev/null) || scan_base=
fi
scan_repo="$work/repo"
git init -q --template= "$scan_repo"
objects=$(git -C "$root" rev-parse --path-format=absolute --git-path objects)
printf '%s\n' "$objects" > "$scan_repo/.git/objects/info/alternates"
git -C "$scan_repo" symbolic-ref HEAD refs/heads/base
if [ -n "$scan_base" ]; then
	git -C "$scan_repo" update-ref refs/heads/base "$scan_base"
else
	empty_tree=$(git -C "$scan_repo" mktree </dev/null)
	scan_base=$(printf 'wip fast-path empty base\n' |
		GIT_AUTHOR_NAME=wip GIT_AUTHOR_EMAIL=wip@invalid.example \
		GIT_COMMITTER_NAME=wip GIT_COMMITTER_EMAIL=wip@invalid.example \
		git -C "$scan_repo" commit-tree "$empty_tree")
	git -C "$scan_repo" update-ref refs/heads/base "$scan_base"
fi
git -C "$scan_repo" read-tree "$local_sha"
printf '== secret-scan\n'
scan_rc=0
(cd "$scan_repo" && sh "$scan_script") || scan_rc=$?
if [ "$scan_rc" != 0 ]; then
	printf 'RED secret-scan producer_rc=%s: pushed content holds a secret value; nothing was pushed\n' "$scan_rc" >&2
	exit "$scan_rc"
fi
printf 'GREEN secret-scan\n'
printf 'pre-push-gate: WIP fast-path (WIP_FAST_PATH) ref=%s commit=%s base=%s: secret-scan + push-identity only; full gate skipped\n' "$remote_ref" "$local_sha" "$scan_base"
exit 0
