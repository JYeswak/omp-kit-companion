#!/bin/sh
# shellcheck disable=SC2016,SC2317,SC2329 # mutators are called by name through plant; the sed scripts and needles hold literal $VAR text on purpose
# ship-doc-plant.sh: the planted-negative box for tests/cli/ship-doc.test.ts (ompkit-ytzx5).
#
#   sh tests/scripts/ship-doc-plant.sh
#
# Copies docs/ship.md (and AGENTS.md) once per plant, breaks the copy in exactly
# one way, and points the doc test at the copy through SHIP_DOC / SHIP_AGENTS.
# A plant is REFUSED only when the test run fails AND its output names the break
# (the block, step or line), so a test that fails for another reason cannot
# stand in for the check under test. Each plant prints one line:
#
#   REFUSED <plant>: <the output line that named it>
#   ESCAPED <plant>: <why the plant was not refused>
#
# Exit 1 only when every plant printed REFUSED, so rc 1 cannot come from one
# caught plant. Exit 4 when any plant escaped. Exit 5 on a fixture error: the
# unplanted control fails, a mutation changed nothing, or an input is missing.
set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 5
ROOT=$(CDPATH='' cd -- "$HERE/../.." && pwd -P) || exit 5
TEST=tests/cli/ship-doc.test.ts

for f in docs/ship.md AGENTS.md "$TEST" docs/planning/plan-beads.tsv; do
	[ -f "$ROOT/$f" ] || { printf 'fixture error: %s is missing\n' "$f" >&2; exit 5; }
done
mkdir -p "$ROOT/var/agent-tmp" || exit 5
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
[ -n "$(printenv TMPDIR)" ] || KITLIB_TMP_ROOT=$ROOT/var/agent-tmp
work=''
kitlib_tmp work ship-doc-plant || { echo 'fixture error: cannot create a work dir' >&2; exit 5; }

fixture_error() {
	printf 'fixture error: %s\n' "$1" >&2
	exit 5
}

cd "$ROOT" || exit 5

# The control: the unplanted tree passes, so a failure below is the plant's.
if ! bun test "./$TEST" >"$work/control.out" 2>&1; then
	cat "$work/control.out" >&2
	fixture_error 'the unplanted doc test fails; every plant would look refused'
fi

refused=0
escaped=0
total=0

# plant NAME FILTER NEEDLE MUTATOR [ARG...]
#   MUTATOR runs as: MUTATOR DOC_COPY AGENTS_COPY [ARG...] and edits one of them in place.
plant() {
	name=$1
	filter=$2
	needle=$3
	mutator=$4
	shift 4
	total=$((total + 1))
	dir=$work/$name
	mkdir -p "$dir" || fixture_error "cannot make $dir"
	cp "$ROOT/docs/ship.md" "$dir/ship.md" || fixture_error 'cannot copy docs/ship.md'
	cp "$ROOT/AGENTS.md" "$dir/AGENTS.md" || fixture_error 'cannot copy AGENTS.md'
	"$mutator" "$dir/ship.md" "$dir/AGENTS.md" "$@" || fixture_error "mutation $mutator failed for $name"
	if cmp -s "$ROOT/docs/ship.md" "$dir/ship.md" && cmp -s "$ROOT/AGENTS.md" "$dir/AGENTS.md"; then
		fixture_error "mutation $mutator changed nothing for plant $name"
	fi
	SHIP_DOC=$dir/ship.md SHIP_AGENTS=$dir/AGENTS.md bun test "./$TEST" -t "$filter" >"$dir/out" 2>&1
	rc=$?
	if [ "$rc" -eq 0 ]; then
		printf 'ESCAPED %s: the doc test passed on the planted copy\n' "$name"
		escaped=$((escaped + 1))
	elif grep -qF -- "$needle" "$dir/out"; then
		hit=$(grep -F -- "$needle" "$dir/out" | head -n 1 | cut -c1-220)
		printf 'REFUSED %s: %s\n' "$name" "$hit"
		refused=$((refused + 1))
	else
		printf 'ESCAPED %s: the test failed (rc %s) without naming the break (%s)\n' "$name" "$rc" "$needle"
		escaped=$((escaped + 1))
	fi
}

# ---- mutators: each edits its copy in place ----
sub_doc() { # sub_doc DOC AGENTS SED_SCRIPT
	sed "$3" "$1" >"$1.new" && mv "$1.new" "$1"
}
first_replace() { # first_replace DOC AGENTS MATCH_ERE FROM TO: replace FROM by TO on the first line matching MATCH
	awk -v m="$3" -v from="$4" -v to="$5" '!done && $0 ~ m { i = index($0, from); if (i) { $0 = substr($0, 1, i - 1) to substr($0, i + length(from)); done = 1 } } { print }' "$1" >"$1.new" && mv "$1.new" "$1"
}
drop_who() { # drop_who DOC AGENTS STEP: delete the Who runs this line of one step
	awk -v n="$3" '
		/^## / { insec = ($0 ~ ("^## Step " n ":")) }
		insec && !done && /^\*\*Who runs this:\*\*/ { done = 1; next }
		{ print }' "$1" >"$1.new" && mv "$1.new" "$1"
}
append_doc() { # append_doc DOC AGENTS TEXT
	printf '\n%s\n' "$3" >>"$1"
}
append_agents() { # append_agents DOC AGENTS TEXT
	printf '\n%s\n' "$3" >>"$2"
}

# ---- block plants (SHIP_DOC) ----
plant planned-already-resolves 'every planned block of the real doc' \
	'planned block: bead=ISOCFG1 already resolves' \
	sub_doc 's|^omp-kit isolation show --project "$REPO" --json$|omp-kit status --json|'
plant planned-unknown-key 'every planned block of the real doc' \
	'bead=NOSUCHKEY9 is not a row of docs/planning/plan-beads.tsv' \
	first_replace 'sh planned bead=ISOCFG1' 'ISOCFG1' 'NOSUCHKEY9'
plant planned-unknown-attribute 'every planned block of the real doc' \
	'unknown key "bogus"' \
	first_replace 'sh planned bead=ISOCFG1' 'bead=ISOCFG1' 'bead=ISOCFG1 bogus=1'
plant verified-bad-flag 'verified blocks pass in the isolated HOME' \
	'verified block (omp-kit planning --no-such-flag-xyz) failed' \
	sub_doc 's|^omp-kit planning --help$|omp-kit planning --no-such-flag-xyz|'
plant file-block-no-path 'every block of the real doc is well formed' \
	'file block has no path' \
	first_replace 'text file path=' 'file path=$REPO/.gitignore' 'file'
plant br-var-flag-value "the real doc's walk blocks and prose" \
	'br create --title value "$TITLE" is not a single-quoted literal' \
	sub_doc "s|--title 'Example: add a hello page'|--title \"\$TITLE\"|"
plant br-no-cd-no-db "the real doc's walk blocks and prose" \
	'br dep has no cd before it in its block' \
	sub_doc "s|^cd '<REPO>' && br dep cycles|br dep cycles|"

# ---- step plants: each step that must say who runs it ----
for n in 5 6 7 9 10; do
	plant "who-runs-step-$n" 'conveyor-route: steps 5' \
		"step $n: no \"**Who runs this:**\" line" \
		drop_who "$n"
done

# ---- AGENTS.md plant (SHIP_AGENTS) ----
plant agents-cites-absent-record 'agents-md-records: the mission line' \
	'cites .omp/nonesuch-record.toml, which is absent from the tree' \
	append_agents 'Records: .omp/nonesuch-record.toml.'

# ---- provenance plants ----
plant provenance-round-tag 'no-provenance: the doc carries' 'round tag "R3-"' \
	append_doc 'This is why (see R3-S5).'
plant provenance-v-row 'no-provenance: the doc carries' 'V-row id "V59"' \
	append_doc 'The guard behaves so (V59).'
plant provenance-decision-id 'no-provenance: the doc carries' 'decision id "D19"' \
	append_doc 'Chosen by D19.'
plant provenance-round-reference 'no-provenance: the doc carries' 'round reference "round 8"' \
	append_doc 'It RAN in round 8 and passed.'
plant provenance-source-cite 'no-provenance: the doc carries' 'source file:line cite "src/cli.ts:120"' \
	append_doc 'The refusal is at src/cli.ts:120.'

printf '%s of %s plants refused, %s escaped\n' "$refused" "$total" "$escaped"
if [ "$escaped" -ne 0 ]; then
	exit 4
fi
if [ "$refused" -ne "$total" ] || [ "$total" -eq 0 ]; then
	fixture_error 'the plant count does not add up'
fi
exit 1
