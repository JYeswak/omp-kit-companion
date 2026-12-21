#!/bin/sh
# fresh-gate-remote-shard.sh — SHARDSUITE1 (shardsuite1): the remote split ships the
# candidate's own worker-declared suite and reports a refusing shard instead of
# re-running it locally. Subcommands (every path is a caller-owned file):
#   filter --suite-root DIR --files LIST --shippable OUT --routed OUT
#     Intersect LIST with `full-suite-verdict-store tier-selection --suite-root DIR`
#     (the exact set the worker membership check enforces). The remainder runs on
#     the local leg from the start. When tier-selection is unreadable the split
#     ships the whole list, and the worker's own refusal still reports it.
#   partition --remote-files F --selected F --local-files F
#     local-files = the selected lines absent from remote-files, order kept.
#   refused --run-out F
#     Exit 0 when F holds a coordinator INCOMPLETE caused by a declared-suite
#     refusal, printing the refused files and the reason; exit 1 otherwise, so
#     only a genuinely unreachable remote falls back to a full local rerun.
set -u
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
usage() {
	echo "usage: fresh-gate-remote-shard.sh filter --suite-root DIR --files LIST --shippable OUT --routed OUT" >&2
	echo "       fresh-gate-remote-shard.sh partition --remote-files F --selected F --local-files F" >&2
	echo "       fresh-gate-remote-shard.sh refused --run-out F" >&2
	[ "$#" -eq 0 ] || echo "fresh-gate-remote-shard: $1" >&2
}
cmd_filter() {
	suite_root=
	files=
	shippable=
	routed=
	while [ "$#" -gt 0 ]; do
		case "$1" in
			--suite-root) [ "$#" -ge 2 ] || { usage "filter needs a value for $1"; exit 2; }; suite_root=$2; shift 2 ;;
			--files) [ "$#" -ge 2 ] || { usage "filter needs a value for $1"; exit 2; }; files=$2; shift 2 ;;
			--shippable) [ "$#" -ge 2 ] || { usage "filter needs a value for $1"; exit 2; }; shippable=$2; shift 2 ;;
			--routed) [ "$#" -ge 2 ] || { usage "filter needs a value for $1"; exit 2; }; routed=$2; shift 2 ;;
			-h | --help) usage; exit 0 ;;
			*) usage "unknown filter argument $1"; exit 2 ;;
		esac
	done
	if [ -z "$suite_root" ] || [ -z "$files" ] || [ -z "$shippable" ] || [ -z "$routed" ]; then usage "filter needs --suite-root, --files, --shippable and --routed"; exit 2; fi
	[ -f "$files" ] || { usage "filter: $files is not a file"; exit 2; }
	selection=
	if selection=$(PYTHONPATH="$here" python3 -B -m full-suite-verdict-store tier-selection --suite-root "$suite_root" 2>/dev/null); then
		digest=$(printf '%s\n' "$selection" | head -n 1)
		printf '%s\n' "$selection" | tail -n +2 >"$shippable.allowed"
		grep -v '^$' "$files" | grep -Fx -f "$shippable.allowed" >"$shippable" || :
		grep -v '^$' "$files" | grep -Fxv -f "$shippable.allowed" >"$routed" || :
		rm -f "$shippable.allowed"
		echo "SHARD FILTER manifest_sha256=$digest ship=$(awk 'NF { n++ } END { print n + 0 }' "$shippable") routed=$(awk 'NF { n++ } END { print n + 0 }' "$routed")"
	else
		grep -v '^$' "$files" >"$shippable" || :
		: >"$routed"
		echo "SHARD FILTER tier-selection unreadable for $suite_root; shipping the whole selection"
	fi
}
cmd_partition() {
	remote_files=
	selected=
	local_files=
	while [ "$#" -gt 0 ]; do
		case "$1" in
			--remote-files) [ "$#" -ge 2 ] || { usage "partition needs a value for $1"; exit 2; }; remote_files=$2; shift 2 ;;
			--selected) [ "$#" -ge 2 ] || { usage "partition needs a value for $1"; exit 2; }; selected=$2; shift 2 ;;
			--local-files) [ "$#" -ge 2 ] || { usage "partition needs a value for $1"; exit 2; }; local_files=$2; shift 2 ;;
			-h | --help) usage; exit 0 ;;
			*) usage "unknown partition argument $1"; exit 2 ;;
		esac
	done
	if [ -z "$remote_files" ] || [ -z "$selected" ] || [ -z "$local_files" ]; then usage "partition needs --remote-files, --selected and --local-files"; exit 2; fi
	[ -f "$selected" ] || { usage "partition: $selected is not a file"; exit 2; }
	if [ -f "$remote_files" ]; then
		grep -Fxv -f "$remote_files" "$selected" >"$local_files" || :
	else
		cat "$selected" >"$local_files"
	fi
}
cmd_refused() {
	run_out=
	while [ "$#" -gt 0 ]; do
		case "$1" in
			--run-out) [ "$#" -ge 2 ] || { usage "refused needs a value for $1"; exit 2; }; run_out=$2; shift 2 ;;
			-h | --help) usage; exit 0 ;;
			*) usage "unknown refused argument $1"; exit 2 ;;
		esac
	done
	[ -n "$run_out" ] || { usage "refused needs --run-out"; exit 2; }
	[ -f "$run_out" ] || exit 1
	grep -q 'INCOMPLETE ' "$run_out" || exit 1
	hits=$(grep -e "is not in the candidate's declared suite" -e 'RELEASE_TIER_INVALID' "$run_out" || :)
	[ -n "$hits" ] || exit 1
	files=$(printf '%s\n' "$hits" | sed -n 's/.*shard file \([^ ][^ ]*\) is not in.*/\1/p' | sort -u)
	if [ -z "$files" ]; then files="(tier manifest rejected; see RELEASE_TIER_INVALID above)"; fi
	count=$(printf '%s\n' "$files" | grep -c .)
	reason=$(printf '%s\n' "$hits" | head -n 1 | sed 's/^.*FULL-SUITE: //')
	echo "FRESH-GATE: RED: the workers refused $count file(s) outside the candidate declared suite: $(printf '%s' "$files" | tr '\n' ' ')"
	echo "FRESH-GATE: RED: reason: $reason"
	echo "FRESH-GATE: refused shards end here; no local rerun (only an unreachable remote falls back)"
}
[ "$#" -ge 1 ] || { usage; exit 2; }
action=$1
shift
case "$action" in
	filter) cmd_filter "$@" ;;
	partition) cmd_partition "$@" ;;
	refused) cmd_refused "$@" ;;
	-h | --help) usage; exit 0 ;;
	*) usage "unknown subcommand $action"; exit 2 ;;
esac
