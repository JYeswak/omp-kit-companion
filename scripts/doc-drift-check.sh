#!/bin/sh
# doc-drift-check.sh — PUB1a doc-drift gate
# (ompkit-rc-epic-land-fix-release-dogfood-rz5.106.1).
# A push that changes the CLI surface without touching its docs (docs/ or
# README.md, whose command reference lists every command) is refused,
# naming the undocumented surface. The surface is derived from the command
# registry (src/commands.ts COMMANDS export) at each revision, never from grep
# of source text. A pure-internal change (identical surface) passes quietly
# even with no doc change.
#
# DOCDRIFTHANG1: this gate runs inside git hooks, so it uses only git commands that
# read objects. The linked checkouts it used to create also reset an index and moved a
# ref, which ran the repository's own hooks from inside the hook and never returned.
#   - Most pushes touch nothing the registry is built from (REGISTRY_ROOTS): two tree
#     comparisons answer those and nothing is written to disk.
#   - Otherwise only REGISTRY_ROOTS is extracted, for both revisions at once, under one
#     deadline. A registry import from outside REGISTRY_ROOTS cannot load, so it is
#     refused by name instead of being missed: add the new root to the list.
#   - Scratch is REPO/var/agent-tmp, or, when REPO/.git is a file (an ovnfs checkout, whose mount
#     cannot reliably delete a tree), the private gate-work root pre-push-gate.sh uses for the same
#     reason. Never an inherited TMPDIR: it may belong to another repository, and a gate for one
#     repository must not write into a second one.
# Prints added surface lines; exit 1 on drift, 0 when clean, 2 when it cannot judge
# (every refusal starts with a DOC_DRIFT_* name).
# Usage: doc-drift-check.sh BASE HEAD [REPO]
set -u

REGISTRY_ROOTS="src extensions skills package.json tsconfig.json bunfig.toml scripts/kitlib-manifest-pack.txt scripts/readme-check.ts"

fail() {
	printf 'doc-drift: %s\n' "$1" >&2
	exit 2
}
refuse() {
	printf 'doc-drift: %s\n' "$1" >&2
	exit 1
}

# surface ROLE SHA: write the sorted surface of SHA to $WORK/ROLE.surface.
surface() {
	role=$1
	sha=$2
	tree="$WORK/$role"
	mkdir "$tree" || fail "DOC_DRIFT_SCRATCH_UNAVAILABLE: cannot create $tree"
	# git archive refuses a pathspec that matches nothing, so name only the roots this revision has.
	# shellcheck disable=SC2086 # REGISTRY_ROOTS is a word list
	roots=$(git -C "$REPO" ls-tree --name-only "$sha" -- $REGISTRY_ROOTS) || fail "DOC_DRIFT_TREE_UNAVAILABLE: cannot list the $role tree $sha"
	if [ -n "$roots" ]; then
		# shellcheck disable=SC2086
		git -C "$REPO" archive --format=tar -o "$tree.tar" "$sha" -- $roots || fail "DOC_DRIFT_TREE_UNAVAILABLE: git archive could not read the $role tree $sha"
		tar -xf "$tree.tar" -C "$tree" || fail "DOC_DRIFT_TREE_UNAVAILABLE: cannot extract the $role tree $sha into $tree"
	fi
	if [ ! -f "$tree/src/commands.ts" ]; then
		printf 'doc-drift: no registry at %s, skipping surface check\n' "$sha" >&2
		: > "$WORK/$role.surface"
		return 0
	fi
	# shellcheck disable=SC2016
	BUN_REG="$tree/src/commands.ts" bun --no-install -e '
const registry = await import(process.env.BUN_REG);
const walk = (commands, prefix) => {
  for (const command of commands ?? []) {
    const path = prefix ? `${prefix} ${command.name}` : command.name;
    for (const flag of command.flags ?? []) console.log(`${path}|flag:${flag.name}`);
    console.log(`${path}|usage:${command.usage ?? ""}`);
    walk(command.subcommands, path);
  }
};
walk(registry.COMMANDS, "");
' > "$WORK/$role.raw" 2> "$WORK/$role.err" || {
		grep -v '^[[:space:]]*$' "$WORK/$role.err" | tail -n 5 >&2
		fail "DOC_DRIFT_SURFACE_UNREADABLE: the command registry at $role $sha does not load from: $REGISTRY_ROOTS"
	}
	sort -u "$WORK/$role.raw" > "$WORK/$role.surface" || fail "DOC_DRIFT_SCRATCH_UNAVAILABLE: cannot sort the $role surface"
}

# The deadline below re-enters this file here, so one process group covers both extractions.
if [ "${1:-}" = --surfaces ]; then
	REPO=$2
	WORK=$5
	( surface base "$3" ) &
	base_pid=$!
	( surface head "$4" ) &
	head_pid=$!
	surfaces_rc=0
	wait "$base_pid" || surfaces_rc=$?
	wait "$head_pid" || surfaces_rc=$?
	exit "$surfaces_rc"
fi

BASE=${1:-}
HEAD=${2:-}
REPO=${3:-.}
if [ -z "$BASE" ] || [ -z "$HEAD" ]; then
	fail "usage: doc-drift-check.sh BASE HEAD [REPO]"
fi
command -v git >/dev/null 2>&1 || fail "DOC_DRIFT_TOOL_MISSING: git is required"
# One git process answers the common push; everything after it is the slow path.
top_roots=
for root in $REGISTRY_ROOTS; do top_roots="$top_roots :(top)$root"; done
changed_rc=0
# shellcheck disable=SC2086 # REGISTRY_ROOTS is a word list
git -C "$REPO" diff-tree -r --quiet "$BASE^{commit}" "$HEAD^{commit}" -- $top_roots || changed_rc=$?
case "$changed_rc" in
	0) printf 'doc-drift: OK (no registry input changed)\n'; exit 0 ;;
	1) ;;
	*) fail "DOC_DRIFT_TREE_UNAVAILABLE: cannot compare $BASE with $HEAD in $REPO" ;;
esac

for tool in bun python3; do
	command -v "$tool" >/dev/null 2>&1 || fail "DOC_DRIFT_TOOL_MISSING: $tool is required"
done
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || fail "DOC_DRIFT_TOOL_MISSING: cannot resolve the directory of $0"
[ -f "$here/pysafe.py" ] || fail "DOC_DRIFT_TOOL_MISSING: pysafe.py is missing beside $here/doc-drift-check.sh"
REPO=$(git -C "$REPO" rev-parse --show-toplevel) || fail "DOC_DRIFT_TREE_UNAVAILABLE: not a git work tree"
base_sha=$(git -C "$REPO" rev-parse --verify --quiet "$BASE^{commit}") || fail "DOC_DRIFT_TREE_UNAVAILABLE: no commit $BASE in $REPO"
head_sha=$(git -C "$REPO" rev-parse --verify --quiet "$HEAD^{commit}") || fail "DOC_DRIFT_TREE_UNAVAILABLE: no commit $HEAD in $REPO"

# shellcheck source=scripts/kitlib-tmp.sh
. "$here/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp"
if [ -f "$REPO/.git" ]; then
	KITLIB_TMP_ROOT="${OMP_KIT_GATE_WORK_ROOT:-${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/gate-work}"
fi
( umask 077; mkdir -p "$KITLIB_TMP_ROOT" ) || fail "DOC_DRIFT_SCRATCH_UNAVAILABLE: cannot create $KITLIB_TMP_ROOT"
kitlib_tmp WORK doc-drift || fail "DOC_DRIFT_SCRATCH_UNAVAILABLE: cannot create a work dir in $KITLIB_TMP_ROOT"

deadline=${DOC_DRIFT_DEADLINE_SECS:-20}
surfaces_rc=0
( cd "$here" && PYTHONPATH='' python3 -B -m pysafe run --timeout "$deadline" -- \
	sh ./doc-drift-check.sh --surfaces "$REPO" "$base_sha" "$head_sha" "$WORK" </dev/null ) || surfaces_rc=$?
case "$surfaces_rc" in
	0) ;;
	124) fail "DOC_DRIFT_DEADLINE: the two command registries were not read within ${deadline}s; nothing was judged. Retry, or set DOC_DRIFT_DEADLINE_SECS on a slow machine" ;;
	2) exit 2 ;; # surface() already printed the named refusal
	*) fail "DOC_DRIFT_SURFACE_UNREADABLE: the surface reader stopped with rc=$surfaces_rc" ;;
esac

added=$(comm -13 "$WORK/base.surface" "$WORK/head.surface") || fail "DOC_DRIFT_SURFACE_UNREADABLE: cannot compare the two surfaces"
if [ -z "$added" ]; then
	printf 'doc-drift: OK (no surface change)\n'
	exit 0
fi
docs_changed=$(git -C "$REPO" diff-tree -r --name-only "$base_sha" "$head_sha" -- docs/ README.md) || fail "DOC_DRIFT_TREE_UNAVAILABLE: cannot list the doc changes"
if [ -n "$docs_changed" ]; then
	printf 'doc-drift: OK (surface changed, docs touched)\n'
	exit 0
fi
printf 'undocumented surface:\n%s\n' "$added" >&2
refuse "CLI surface changed with no docs/ or README.md change in $BASE..$HEAD"
