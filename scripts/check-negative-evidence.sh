#!/bin/sh
# check-negative-evidence.sh [--min-entries N] [FILE] | --selftest (NEBACKFILL1, ompkit-1vuzx)
#
# Judges the negative-evidence ledger (default: NEGATIVE_EVIDENCE.md at the repo root). Findings print
# `FILE:LINE: NE-<n> <finding>` (LINE is the entry's heading) and the exit is 1; a clean ledger exits 0.
#
# Two generations of entry:
#   NE-1..NE-12 are legacy and keep their text. They need only a `Retry condition:` or `Retry-condition:` line.
#   NE-13 and later carry the seven fields of the negative-evidence-ledger template, in this order:
#     Hypothesis:, Minimal repro / experiment:, Expected signal (if hypothesis true):,
#     Result (measured, inline):, Verdict: (REFUTED | NO-SHIP | VEIN-EXHAUSTED), Retry-condition:, Evidence:
#   A Retry-condition of under 5 words, or `later`, `n/a`, `tbd`, is refused. Entry numbers only increase.
# --min-entries N additionally requires at least N `## NE-` headings, so the count is a checked fact.
# Exit 2: usage error or unreadable file.
set -u

LEGACY_MAX=12

judge() {
	file=$1
	min=$2
	[ -r "$file" ] || { printf 'check-negative-evidence: cannot read %s\n' "$file" >&2; return 2; }
	awk -v file="$file" -v min="$min" -v legacy_max="$LEGACY_MAX" '
	function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }
	function words(s,   a) { return split(trim(s), a, /[ \t]+/) }
	function finding(msg) { printf "%s:%d: NE-%s %s\n", file, hline, num, msg; bad = 1 }
	function finish(   i, lab, last, v, lv) {
		if (num == "") return
		if (num + 0 <= legacy_max) {
			if (!("Retry-condition:" in val)) finding("missing Retry-condition:")
			return
		}
		last = 0
		for (i = 1; i <= 7; i++) {
			lab = L[i]
			if (!(lab in val) || trim(val[lab]) == "") { finding("missing " lab); continue }
			if (pos[lab] < last) finding("out of order " lab)
			else last = pos[lab]
		}
		if (("Verdict:" in val) && trim(val["Verdict:"]) != "" && val["Verdict:"] !~ /^[ \t]*(REFUTED|NO-SHIP|VEIN-EXHAUSTED)([^A-Za-z-]|$)/)
			finding("bad Verdict: (want REFUTED, NO-SHIP or VEIN-EXHAUSTED)")
		if (("Retry-condition:" in val) && trim(val["Retry-condition:"]) != "") {
			v = trim(val["Retry-condition:"]); lv = tolower(v); sub(/[.]$/, "", lv)
			if (lv == "later" || lv == "n/a" || lv == "tbd" || words(v) < 5) finding("weak Retry-condition: (a predicate of at least 5 words)")
		}
	}
	BEGIN {
		L[1] = "Hypothesis:"; L[2] = "Minimal repro / experiment:"; L[3] = "Expected signal (if hypothesis true):"
		L[4] = "Result (measured, inline):"; L[5] = "Verdict:"; L[6] = "Retry-condition:"; L[7] = "Evidence:"
		prev = 0; count = 0; bad = 0; num = ""; cur = ""
	}
	/^## NE-[0-9]+/ {
		finish()
		delete val; delete pos; cur = ""; k = 0
		num = $2; sub(/^NE-/, "", num); sub(/[^0-9].*$/, "", num)
		hline = NR; count++
		if (num + 0 <= prev) finding("not monotonic (follows NE-" prev ")")
		else prev = num + 0
		next
	}
	num != "" && /^- (Hypothesis|Minimal repro \/ experiment|Expected signal \(if hypothesis true\)|Result \(measured, inline\)|Historical result|Verdict|Retry[ -][Cc]ondition|Evidence):/ {
		line = $0
		sub(/^- /, "", line)
		lab = line; sub(/:.*$/, "", lab)
		rest = line; sub(/^[^:]*:/, "", rest)
		if (lab == "Expected signal (if hypothesis true)") { rest = line; sub(/^Expected signal \(if hypothesis true\):/, "", rest) }
		if (lab == "Result (measured, inline)") { rest = line; sub(/^Result \(measured, inline\):/, "", rest) }
		if (lab ~ /^Retry[ -][Cc]ondition$/) lab = "Retry-condition"
		cur = lab ":"
		if (cur in val) next
		val[cur] = rest; pos[cur] = ++k
		next
	}
	num != "" && cur != "" && !/^#/ && !/^- / { val[cur] = val[cur] " " $0 }
	END {
		finish()
		if (min + 0 > count) { printf "%s:1: ledger has %d entries, fewer than --min-entries %d\n", file, count, min; bad = 1 }
		exit bad
	}' "$file"
}

selftest() {
	dir=$(mktemp -d "${TMPDIR:-/tmp}/ne-selftest.XXXXXX") || return 2 # tempsafe: one dir, removed below, under the gate's TMPDIR
	rc=0
	good='## NE-13 (2026-12-06) — a good entry
- Hypothesis: h
- Minimal repro / experiment: m
- Expected signal (if hypothesis true): s
- Result (measured, inline): 3 of 4 runs failed
- Verdict: REFUTED
- Retry-condition: a fresh profile shows the lever dominates the cost
- Evidence: ompkit-x abc1234
'
	legacy='## NE-1 (2026-09-24) — legacy
- Hypothesis: h
- Historical result: r
- Verdict: REFUTED.
- Retry condition: a future release changes the behavior
'
	expect() { # NAME WANT_RC FILE [ARGS...]
		name=$1; want=$2; f=$3; shift 3
		out=$(judge "$f" "${1:-0}" 2>&1); got=$?
		if [ "$got" -ne "$want" ]; then
			printf 'check-negative-evidence selftest: FAIL %s: rc %s, want %s\n%s\n' "$name" "$got" "$want" "$out" >&2
			rc=1
		fi
	}
	printf '%s\n%s' "$legacy" "$good" > "$dir/ok.md"
	expect clean-two-generations 0 "$dir/ok.md"
	printf '%s\n%s' "$legacy" "$good" | grep -v '^- Retry-condition:' > "$dir/noretry.md"
	expect missing-retry-condition 1 "$dir/noretry.md"
	printf '%s\n%s' "$legacy" "$good" | sed 's/^- Retry-condition: .*/- Retry-condition: later/' > "$dir/later.md"
	expect later-refused 1 "$dir/later.md"
	printf '%s\n%s' "$legacy" "$good" | sed 's/^- Retry-condition: .*/- Retry-condition: when it matters/' > "$dir/short.md"
	expect four-word-retry-refused 1 "$dir/short.md"
	printf '%s\n%s' "$legacy" "$good" | sed 's/^- Verdict: REFUTED$/- Verdict: MAYBE/' > "$dir/verdict.md"
	expect closed-verdict-vocabulary 1 "$dir/verdict.md"
	printf '%s\n%s' "$legacy" "$good" | grep -v '^- Evidence:' > "$dir/noevidence.md"
	expect missing-evidence 1 "$dir/noevidence.md"
	printf '%s\n%s' "$legacy" "$legacy" > "$dir/dup.md"
	expect non-monotonic 1 "$dir/dup.md"
	printf '%s' "$legacy" | grep -v '^- Retry condition:' > "$dir/legacy-noretry.md"
	expect legacy-needs-retry 1 "$dir/legacy-noretry.md"
	expect min-entries-met 0 "$dir/ok.md" 2
	expect min-entries-short 1 "$dir/ok.md" 3
	rm -rf "$dir"
	if [ "$rc" -eq 0 ]; then printf 'check-negative-evidence selftest: PASS\n'; fi
	return "$rc"
}

min=0
file=
mode=check
while [ "$#" -gt 0 ]; do
	case $1 in
	--selftest) mode=selftest ;;
	--min-entries)
		[ "$#" -ge 2 ] || { printf 'check-negative-evidence: --min-entries needs a number\n' >&2; exit 2; }
		min=$2; shift
		case $min in '' | *[!0-9]*) printf 'check-negative-evidence: --min-entries needs a number, got %s\n' "$min" >&2; exit 2 ;; esac
		;;
	-*) printf 'usage: check-negative-evidence.sh [--min-entries N] [FILE] | --selftest\n' >&2; exit 2 ;;
	*) file=$1 ;;
	esac
	shift
done

if [ "$mode" = selftest ]; then selftest; exit $?; fi
if [ -z "$file" ]; then
	root=$(git rev-parse --show-toplevel 2>/dev/null) || { printf 'check-negative-evidence: not in a git repo; pass FILE\n' >&2; exit 2; }
	file=$root/NEGATIVE_EVIDENCE.md
fi
judge "$file" "$min"
