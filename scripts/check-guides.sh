#!/bin/sh
# check-guides.sh — GUIDES1 walkthrough step checker (ompkit-ipctz.3).
#
# Every fenced `sh`, `bash` or `shell` step under docs/guides/ must:
#   1. parse (sh -n, or bash -n for a bash fence), and
#   2. when it invokes the kit, name a verb that exists in `omp-kit --help`.
# A guide with no runnable step is a finding: prose alone cannot be checked.
#
# A kit step starts with the program, optionally after `sudo`, `env`, `command`,
# `nohup` or `NAME=value` assignments, and is spelled `omp-kit`, `$KIT`,
# `${KIT}` or a path ending in /omp-kit. `omp-kit --version`, `--help` and the
# global flags are accepted without a verb.
#
# Usage: sh scripts/check-guides.sh [--guides DIR]
#   --guides DIR  directory to check (default: <repo>/docs/guides)
# Environment:
#   OMP_KIT_BIN   installed kit binary whose --help is the grammar
#   OMP_KIT_BUN   bun executable used to read <repo>/src/cli.ts --help
# Exit: 0 clean, 1 findings, 2 usage or setup failure.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 2
GUIDES=$ROOT/docs/guides

while [ "$#" -gt 0 ]; do
	case $1 in
		--guides)
			[ "$#" -ge 2 ] || { printf 'check-guides: --guides needs a directory\n' >&2; exit 2; }
			GUIDES=$2
			shift 2
			;;
		-h | --help)
			sed -n '2,20p' "$0"
			exit 0
			;;
		*)
			printf 'check-guides: unknown argument: %s\n' "$1" >&2
			exit 2
			;;
	esac
done

[ -d "$GUIDES" ] || { printf 'GUIDE_SETUP: guide directory not found: %s\n' "$GUIDES" >&2; exit 2; }

if [ -n "${OMP_KIT_BIN:-}" ]; then
	KIT=$OMP_KIT_BIN
	KIT_SOURCE=
elif [ -n "${OMP_KIT_BUN:-}" ] && [ -f "$ROOT/src/cli.ts" ]; then
	KIT=$OMP_KIT_BUN
	KIT_SOURCE=$ROOT/src/cli.ts
elif [ -f "$ROOT/src/cli.ts" ] && BUN=$(command -v bun); then
	KIT=$BUN
	KIT_SOURCE=$ROOT/src/cli.ts
elif KIT=$(command -v omp-kit); then
	KIT_SOURCE=
else
	printf 'GUIDE_SETUP: no kit grammar source (no src/cli.ts with bun, no omp-kit on PATH)\n' >&2
	exit 2
fi

TAB=$(printf '\t')
NL='
'

# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp work guides-check || { printf 'GUIDE_SETUP: cannot create the owned work directory\n' >&2; exit 2; }
# shellcheck disable=SC2154 # kitlib_tmp assigns the named variable in this shell
tmp=$work

if [ -n "$KIT_SOURCE" ]; then
	"$KIT" "$KIT_SOURCE" --help >"$tmp/help.txt" 2>"$tmp/help.err"
else
	"$KIT" --help >"$tmp/help.txt" 2>"$tmp/help.err"
fi
rc=$?
if [ "$rc" -ne 0 ]; then
	printf 'GUIDE_SETUP: kit --help failed (%s): %s\n' "$rc" "$(tr '\n' ' ' <"$tmp/help.err")" >&2
	exit 2
fi

# Command lines read `  verb ...` inside the `Commands:` block; alternatives
# separated by `|` each start with the same user-typed verb.
awk '
	/^Commands:[[:space:]]*$/ { in_commands = 1; next }
	/^Global flags:[[:space:]]*$/ { in_commands = 0; next }
	in_commands && /^  [a-z]/ {
		line = $0
		sub(/^  /, "", line)
		n = split(line, parts, "\\|")
		for (i = 1; i <= n; i++) {
			piece = parts[i]
			sub(/^[[:space:]]+/, "", piece)
			split(piece, words, /[[:space:]]+/)
			if (words[1] ~ /^[a-z][a-z0-9-]*$/) print words[1]
		}
	}
' "$tmp/help.txt" | LC_ALL=C sort -u >"$tmp/verbs.txt"

verb_count=$(wc -l <"$tmp/verbs.txt" | tr -d ' ')
if [ "${verb_count:-0}" -lt 20 ]; then
	printf 'GUIDE_SETUP: extracted %s verbs from kit --help; the grammar is unreadable\n' "${verb_count:-0}" >&2
	exit 2
fi

find "$GUIDES" -type f -name '*.md' -print | LC_ALL=C sort >"$tmp/files.txt"
file_count=$(wc -l <"$tmp/files.txt" | tr -d ' ')
if [ "${file_count:-0}" -eq 0 ]; then
	printf 'GUIDE_SETUP: no *.md guides under %s\n' "$GUIDES" >&2
	exit 2
fi

findings=0
steps=0
blocks=0
HAVE_BASH=$(command -v bash) || HAVE_BASH=

report() { printf 'GUIDE_FINDING: %s\n' "$*" >&2; findings=$((findings + 1)); }

check_verb() {
	set -f
	# shellcheck disable=SC2086 # deliberate word splitting; globbing is off
	set -- $1
	set +f
	while [ "$#" -gt 0 ]; do
		case $1 in
			sudo | command | exec | nohup) shift ;;
			[A-Za-z_][A-Za-z0-9_]*=*) shift ;;
			*) break ;;
		esac
	done
	[ "$#" -gt 0 ] || return 0
	cv_prog=$1
	shift
	# The quoted spellings are literal program tokens the guide may write.
	# shellcheck disable=SC2016
	case $cv_prog in
		omp-kit | */omp-kit | '$KIT' | '"$KIT"' | '${KIT}' | '"${KIT}"' | '$OMP_KIT' | '"$OMP_KIT"') ;;
		*) return 0 ;;
	esac
	cv_verb=
	for cv_arg in "$@"; do
		case $cv_arg in
			-* | '$'*) continue ;;
			*) cv_verb=$cv_arg; break ;;
		esac
	done
	if [ -z "$cv_verb" ]; then
		for cv_arg in "$@"; do
			case $cv_arg in
				--json | --robot | --no-color | --version | -v | --help | -h) ;;
				*) report "$current_file:$group_start: 'omp-kit' has no verb and '$cv_arg' is not a global flag"; return 0 ;;
			esac
		done
		return 0
	fi
	[ "$cv_verb" = help ] && return 0
	if ! grep -Fxq -- "$cv_verb" "$tmp/verbs.txt"; then
		report "$current_file:$group_start: 'omp-kit $cv_verb' is not a verb in omp-kit --help"
	fi
}

flush_group() {
	[ -n "$cur" ] || return 0
	fg_cmd=$cur
	cur=
	steps=$((steps + 1))
	if [ "$group_lang" = bash ]; then
		if [ -z "$HAVE_BASH" ]; then
			printf 'GUIDE_SETUP: a bash fence needs bash on PATH\n' >&2
			exit 2
		fi
		if ! printf '%s\n' "$fg_cmd" | bash -n 2>"$tmp/parse.err"; then
			report "$current_file:$group_start: step does not parse under bash: $(tr '\n' ' ' <"$tmp/parse.err")"
		fi
	else
		if ! printf '%s\n' "$fg_cmd" | sh -n 2>"$tmp/parse.err"; then
			report "$current_file:$group_start: step does not parse under sh: $(tr '\n' ' ' <"$tmp/parse.err")"
		fi
	fi
	check_verb "$fg_cmd"
}

while IFS= read -r current_file; do
	file_blocks=0
	cur=
	group_lang=
	group_start=0
	awk '
		/^[ \t]*```/ {
			if (in_block) { in_block = 0; next }
			info = $0
			sub(/^[ \t]*```/, "", info)
			sub(/[ \t].*/, "", info)
			if (info == "sh" || info == "bash" || info == "shell") {
				in_block = 1
				printf "B\t%s\t%d\t\n", info, FNR
			}
			next
		}
		in_block { printf "L\t%s\t%d\t%s\n", info, FNR, $0 }
	' "$current_file" >"$tmp/steps.txt"
	while IFS=$TAB read -r type lang lineno text; do
		case $type in
			B)
				flush_group
				file_blocks=$((file_blocks + 1))
				blocks=$((blocks + 1))
				group_lang=$lang
				group_start=$lineno
				;;
			L)
				[ -n "$text" ] || { flush_group; continue; }
				case $text in
					'#'*) flush_group; continue ;;
					'$ '*) text=${text#'$ '} ;;
					'> '*) text=${text#'> '} ;;
				esac
				if [ -z "$cur" ]; then group_start=$lineno; fi
				case $text in
					*\\) cur=$cur${cur:+$NL}${text%\\} ;;
					*) cur=$cur${cur:+$NL}$text; flush_group ;;
				esac
				;;
		esac
	done <"$tmp/steps.txt"
	flush_group
	if [ "$file_blocks" -eq 0 ]; then
		report "$current_file:0: no fenced sh/bash step; a guide must show runnable commands"
	fi
done <"$tmp/files.txt"

printf 'guides: %s files, %s steps, %s fenced blocks, %s findings\n' \
	"$file_count" "$steps" "$blocks" "$findings"
[ "$findings" -eq 0 ] || exit 1
exit 0
