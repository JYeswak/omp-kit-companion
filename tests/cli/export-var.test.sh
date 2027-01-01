#!/bin/sh
# export-var.test.sh -- EXPORTVAR1 (ompkit-t6c6z): the gate's exported tree never carries the
# checkout's gitignored var/ (bytecode caches, verdict caches, fixtures). The export is built from
# the commit plus only the gate's own declared scratch dir ($ARCHIVE_DIR/var/agent-tmp), and the
# checker refuses a var/ path that predates the export. FRESH_GATE_SCRIPT swaps in another gate for
# the planted negative.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
SCRIPT=${FRESH_GATE_SCRIPT:-$REPO/scripts/fresh-gate.sh}
case "$SCRIPT" in /*) ;; *) SCRIPT=$(pwd -P)/$SCRIPT ;; esac
REPO_TMP="$REPO/var/agent-tmp"
mkdir -p "$REPO_TMP" || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$REPO/scripts/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT="$REPO_TMP"
KITLIB_TMP_ROOT="$REPO_TMP" kitlib_tmp TMP export-var-test || exit 1

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR BEADS_DB
export GIT_CEILING_DIRECTORIES="$TMP"
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null

pass=0
fail=0
ok() { if [ "$1" = 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n' "$2"; fi; }

# Fixture checkout: non-empty gitignored var/pycache, with one force-added path so the commit tree
# itself carries a var/ entry (parent git archive extracts it; the fixed export excludes it).
repo="$TMP/repo"
mkdir -p "$repo/scripts" "$repo/var/pycache" "$repo/var/fixtures"
printf 'var/\n' > "$repo/.gitignore"
printf 'keep\n' > "$repo/scripts/keep.sh"
printf 'carried\n' > "$repo/var/pycache/checkout.pyc"
printf 'untracked\n' > "$repo/var/pycache/untracked.pyc"
printf 'fixture\n' > "$repo/var/fixtures/state.json"
git init -q -b main "$repo" || {
	printf 'export-var: git init failed\n' >&2
	exit 1
}
git -C "$repo" config user.email export-var@example.invalid
git -C "$repo" config user.name export-var-test
git -C "$repo" add .gitignore scripts/keep.sh
git -C "$repo" add -f var/pycache/checkout.pyc
git -C "$repo" commit -qm "fixture with non-empty gitignored var/pycache" || {
	printf 'export-var: fixture commit failed\n' >&2
	exit 1
}
commit=$(git -C "$repo" rev-parse HEAD)

# Probe: source the gate under test in library mode with $0 set to the gate so its sibling scripts
# resolve, then run the rest file. Works on the parent gate too (whose export block has no exclusion).
cat > "$TMP/probe.sh" <<'PROBE'
#!/bin/sh
set -eu
GATE=$1
REST=$2
EXPORTVAR_GATE=$GATE
export EXPORTVAR_GATE EXPORTVAR_REST="$REST"
exec sh -c '
	ARCHIVE_DIR=$EXPORTVAR_WORK
	FRESH_GATE_LIB=1
	export ARCHIVE_DIR FRESH_GATE_LIB
	. "$0"
	. "$EXPORTVAR_REST"
' "$GATE"
PROBE
cat > "$TMP/probe-rest.sh" <<'REST'
# Sourcing the gate with ARCHIVE_DIR set runs make_work, whose EXIT trap owns its own WORK. Release
# that private work dir and trap before the fixture WORK replaces the variable.
if [ "${OWN_WORK:-0}" = 1 ] && [ -n "${WORK:-}" ]; then
	cleanup
fi
OWN_WORK=0
trap - EXIT HUP INT TERM
block=$(awk '
	index($0, "if [ -z \"${FRESH_GATE_LIB:-}\" ] && [ -z \"$ARCHIVE_DIR\" ]; then") == 1 { on = 1 }
	on && $0 == "else" { print "fi"; exit }
	on { print }
' "$EXPORTVAR_GATE")
make_work() { :; }
ROOT=$EXPORTVAR_REPO
FRESH_GATE_REPO=$EXPORTVAR_REPO
COMMIT=$EXPORTVAR_COMMIT
WORK=$EXPORTVAR_WORK
ARCHIVE_DIR=
FRESH_GATE_LIB=
unset FRESH_GATE_LIB
eval "$block"
printf '%s\n' "$ARCHIVE_DIR"
REST

work="$TMP/work"
mkdir -p "$work"
archive=$(EXPORTVAR_REPO="$repo" EXPORTVAR_COMMIT="$commit" EXPORTVAR_WORK="$work" \
	sh "$TMP/probe.sh" "$SCRIPT" "$TMP/probe-rest.sh" 2>"$TMP/probe.err")
build_rc=$?
if [ "$build_rc" != 0 ]; then
	fail=$((fail + 1))
	printf 'FAIL export build rc=%s: %s\n' "$build_rc" "$(cat "$TMP/probe.err")"
else
	ok 0 "export build runs the gate's real archive block"
	extra=$(find "$archive/var" -mindepth 1 \
		! -path "$archive/var/agent-tmp" ! -path "$archive/var/agent-tmp/*" -print 2>/dev/null)
	[ -z "$extra" ]
	ok $? "control: export contains no var/ path other than var/agent-tmp (found: $extra)"
	[ -d "$archive/var/agent-tmp" ]
	ok $? "control: export declares var/agent-tmp"
	[ ! -e "$archive/var/pycache" ]
	ok $? "control: committed var/pycache is excluded from the export"
	[ -f "$archive/var/agent-tmp/.export-stamp" ]
	ok $? "control: export leaves its export stamp under var/agent-tmp"
	[ -f "$archive/scripts/keep.sh" ]
	ok $? "control: commit content is exported"
	[ -f "$repo/var/pycache/untracked.pyc" ]
	ok $? "control: checkout var/pycache is left untouched in the checkout"

	# Checker assertion: an archive whose var/ predates the export is refused (carried checkout scratch).
	stale_work="$TMP/stale-work"
	mkdir -p "$stale_work/archive/var/pycache"
	printf 'old\n' > "$stale_work/archive/var/pycache/old.pyc"
	touch -t 200001010000 "$stale_work/archive/var/pycache/old.pyc"
	EXPORTVAR_REPO="$repo" EXPORTVAR_COMMIT="$commit" EXPORTVAR_WORK="$stale_work" \
		sh "$TMP/probe.sh" "$SCRIPT" "$TMP/probe-rest.sh" >"$TMP/assert.out" 2>"$TMP/assert.err"
	assert_rc=$?
	[ "$assert_rc" != 0 ]
	ok $? "checker refuses a var/ path that predates the export (rc=$assert_rc)"
	grep -q "predates the export" "$TMP/assert.err"
	ok $? "checker refusal names the predating var/ path"

	# suite-hermetic-env refuses a carried var/ path older than the export stamp before any suite.
	carried="$TMP/carried-export"
	cp -R "$archive" "$carried"
	mkdir -p "$carried/var/pycache" "$TMP/hermetic-scratch"
	printf 'carried\n' > "$carried/var/pycache/carried.pyc"
	touch -t 200001010000 "$carried/var/pycache/carried.pyc"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$carried" \
		--scratch "$TMP/hermetic-scratch" --suite export-var-test -- /bin/true \
		>"$TMP/hermetic.out" 2>"$TMP/hermetic.err"
	hermetic_rc=$?
	[ "$hermetic_rc" = 125 ]
	ok $? "suite-hermetic refuses an archive whose var/ predates its export (rc=$hermetic_rc)"
	grep -q "predates its export" "$TMP/hermetic.err"
	ok $? "suite-hermetic refusal names the carried var/ path"
fi

printf 'export-var: %s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
