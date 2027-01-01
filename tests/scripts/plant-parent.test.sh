#!/bin/sh
# plant-parent.test.sh — PLANTHELPER1 (ompkit-0imn7): scripts/plant-parent.sh runs a
# command against the parent's copy of a module, the module's absence, or refuses (3).
# Usage: sh tests/scripts/plant-parent.test.sh [fires|shallow|extension|cleanup|usage]
#   fires      existing module failing at the parent -> the helper returns the test's rc and
#              removes the plant; a new module -> the test runs with the module absent and
#              fails for it; a module identical at the parent refuses with PLANT_IDENTICAL
#              (rc 2 by default, rc 3 with explicit PLANT_PARENT); a name with spaces.
#   shallow    history unreadable (shallow clone): exits with the helper's own rc, which must be
#              3 with PLANT_HISTORY_UNREADABLE on stderr (never 1); any other outcome exits 1.
#   extension  the copy keeps its extension so import(ENVVAR) yields the real exports, ENVVAR is
#              absolute (an import from a deep test directory resolves), PLANT_PARENT=<sha>
#              plants that commit's copy instead of HEAD~1.
#   cleanup    SIGINT and SIGTERM remove the copy and stop CMD (rc 130 / 143).
#   usage      a missing `--` or a bad ENVVAR is rc 2 and runs nothing.
#   (no arg)   all of the above, with shallow asserted equal to 3.
# Real git repos and real bun throughout; every fixture lives in one owned temp dir.
set -u

CASE=${1:-all}
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
HELPER="$ROOT/scripts/plant-parent.sh"
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
# shellcheck source=scripts/kitlib-proc.sh
. "$ROOT/scripts/kitlib-proc.sh"
kitlib_tmp TMP plant-parent-test || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1
export TMPDIR="$TMP"

export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@invalid.example
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@invalid.example
unset PLANT_PARENT

pass=0
fail=0
ok() { # ok <got> <want> <name>
	if [ "$1" = "$2" ]; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: got %s want %s\n' "$3" "$1" "$2"; fi
}

g() { git -C "$FIX" -c core.hooksPath=/dev/null -c commit.gpgsign=false "$@"; }
commit() { # commit <message>: stage everything in $FIX and commit
	g add -A && g commit -q -m "$1"
}
write_mod() { # write_mod <file> <value>
	mkdir -p "$(dirname -- "$FIX/$1")"
	printf 'export const v = %s;\n' "$2" >"$FIX/$1"
}

# The probe is the "test": it imports the module named by $MOD, prints v, records the value of
# $MOD in $OUT and passes only when v equals $WANT (default 2). It lives in a deep directory
# so a repo-relative MOD would fail to resolve there.
PROBE=tests/deep/er/probe.ts
write_probe() {
	mkdir -p "$FIX/tests/deep/er"
	cat >"$FIX/$PROBE" <<'EOF'
const p = process.env.MOD as string;
await Bun.write(process.env.OUT as string, p);
const m = await import(p);
console.log("v=" + m.v);
if (m.v !== Number(process.env.WANT ?? "2")) process.exit(1);
EOF
}

n=0
new_fixture() { # new_fixture: empty repo in $FIX with the probe committed
	n=$((n + 1))
	FIX="$TMP/fix$n"
	mkdir -p "$FIX" && git -C "$FIX" init -q -b main || exit 1
	write_probe
	printf 'seed\n' >"$FIX/README"
	commit probe || exit 1
}

run_helper() { # run_helper <file> [env...]: helper over the probe in $FIX; sets RC, OUTTXT, ERRTXT
	_f=$1
	shift
	(cd "$FIX" && rm -f "$TMP/out" &&
		env OUT="$TMP/out" "$@" sh "$HELPER" "$_f" MOD -- bun "$PROBE") \
		>"$TMP/stdout" 2>"$TMP/stderr"
	RC=$?
	OUTTXT=$(cat "$TMP/stdout")
	ERRTXT=$(cat "$TMP/stderr")
}
no_plants() { # no_plants <name>: no *.plant-* file is left in the fixture
	left=$(find "$FIX" -name '*.plant-*' -not -path '*/.git/*' | wc -l | tr -d ' ')
	ok "$left" 0 "$1 leaves no plant"
}

case_fires() {
	# existing module: v=1 at the parent, v=2 at HEAD; the probe wants 2
	new_fixture
	write_mod src/m.ts 1 && commit parent
	write_mod src/m.ts 2 && commit fix
	(cd "$FIX" && env OUT="$TMP/out" MOD="$FIX/src/m.ts" bun "$PROBE" >/dev/null 2>&1)
	ok "$?" 0 "fires-existing control: the probe passes against HEAD's module"
	run_helper src/m.ts
	ok "$RC" 1 "fires-existing returns the test's rc against the parent copy"
	ok "$OUTTXT" "v=1" "fires-existing ran the parent's real export"
	no_plants fires-existing
	ok "$(cat "$FIX/src/m.ts")" "export const v = 2;" "fires-existing leaves the working file alone"

	# identical-parent: nothing differs, so the byte-identical plant is refused
	new_fixture
	write_mod src/m.ts 2 && commit parent
	printf 'x\n' >"$FIX/other" && commit other
	run_helper src/m.ts
	ok "$RC" 2 "identical-parent default HEAD~1 refuses with rc 2"
	ok "$OUTTXT" "" "identical-parent default command never ran"
	case $ERRTXT in *PLANT_IDENTICAL*) mark=1 ;; *) mark=0 ;; esac
	ok "$mark" 1 "identical-parent default names PLANT_IDENTICAL on stderr"
	no_plants identical-parent-default
	# an explicit PLANT_PARENT that is also byte-identical exits 3 with PLANT_IDENTICAL
	run_helper src/m.ts PLANT_PARENT="$(g rev-parse HEAD~1)"
	ok "$RC" 3 "identical-parent explicit PLANT_PARENT refuses with rc 3"
	ok "$OUTTXT" "" "identical-parent explicit command never ran"
	case $ERRTXT in *PLANT_IDENTICAL*) mark=1 ;; *) mark=0 ;; esac
	ok "$mark" 1 "identical-parent explicit names PLANT_IDENTICAL on stderr"
	no_plants identical-parent-explicit

	# new module: absent at the parent, the test runs with a path that does not exist
	new_fixture
	printf 'x\n' >"$FIX/other" && commit parent
	write_mod src/n.ts 2 && commit add-module
	(cd "$FIX" && env OUT="$TMP/out" MOD="$FIX/src/n.ts" bun "$PROBE" >/dev/null 2>&1)
	ok "$?" 0 "fires-new-module control: the probe passes against HEAD's module"
	run_helper src/n.ts
	ok "$RC" 1 "fires-new-module returns the test's rc with the module absent"
	ok "$(cat "$TMP/out")" "$FIX/src/n.plant-absent.ts" "fires-new-module ENVVAR is the absolute absent path"
	ok "$([ -e "$FIX/src/n.plant-absent.ts" ] && echo exists || echo absent)" absent "fires-new-module absent path does not exist"
	no_plants fires-new-module

	# a name with spaces
	new_fixture
	write_mod "src/my mod.ts" 1 && commit parent
	write_mod "src/my mod.ts" 2 && commit fix
	run_helper "src/my mod.ts"
	ok "$RC" 1 "spaces: returns the test's rc"
	ok "$OUTTXT" "v=1" "spaces: ran the parent's export"
	ok "$(cat "$TMP/out")" "$FIX/src/my mod.plant-parent.ts" "spaces: ENVVAR is the absolute copy path"
	no_plants spaces
}

case_shallow() {
	new_fixture
	write_mod src/m.ts 1 && commit parent
	write_mod src/m.ts 2 && commit fix
	SH="$TMP/shallow$n"
	git clone -q --depth 1 "file://$FIX" "$SH" || exit 1
	FIX_SAVE=$FIX
	FIX=$SH
	run_helper src/m.ts
	SHALLOW_RC=$RC
	case $ERRTXT in *PLANT_HISTORY_UNREADABLE*) SHALLOW_MARK=1 ;; *) SHALLOW_MARK=0 ;; esac
	SHALLOW_RAN=$OUTTXT
	# an explicit PLANT_PARENT the clone does not have is the same refusal
	run_helper src/m.ts PLANT_PARENT="$(git -C "$FIX_SAVE" rev-parse HEAD~1)"
	ok "$RC" 3 "shallow: an absent PLANT_PARENT sha is rc 3"
	FIX=$FIX_SAVE
	ok "$SHALLOW_RAN" "" "shallow: the command never ran"
	ok "$SHALLOW_MARK" 1 "shallow: PLANT_HISTORY_UNREADABLE on stderr"
}

case_extension() {
	new_fixture
	write_mod src/m.ts 1 && commit c1
	c1=$(g rev-parse HEAD)
	write_mod src/m.ts 2 && commit c2
	write_mod src/m.ts 3 && commit c3
	run_helper src/m.ts WANT=2
	ok "$OUTTXT" "v=2" "extension: default parent is HEAD~1 and import() yields the real export"
	ok "$RC" 0 "extension: the probe passes against that copy"
	ok "$(cat "$TMP/out")" "$FIX/src/m.plant-parent.ts" "extension: absolute path, extension kept"
	run_helper src/m.ts PLANT_PARENT="$c1" WANT=1
	ok "$OUTTXT" "v=1" "plant-parent-env: PLANT_PARENT plants that commit's copy"
	ok "$RC" 0 "plant-parent-env: rc of the probe against c1's copy"
	no_plants extension
}

wait_for() { # wait_for <file>: up to 5 s
	i=0
	while [ ! -e "$1" ] && [ "$i" -lt 100 ]; do sleep 0.05; i=$((i + 1)); done
	[ -e "$1" ]
}
case_cleanup() {
	for sig in INT TERM; do
		new_fixture
		write_mod src/m.ts 1 && commit parent
		write_mod src/m.ts 2 && commit fix
		rm -f "$TMP/cpid"
		# job control gives the background helper default signal dispositions (a plain `&`
		# in a non-interactive shell would start it ignoring SIGINT)
		set -m
		cd "$FIX" || exit 1
		sh "$HELPER" src/m.ts MOD -- sh -c 'echo $$ > "$1.tmp" && mv "$1.tmp" "$1" || exit 125; exec sleep 30' sh "$TMP/cpid" >/dev/null 2>&1 &
		hp=$!
		cd "$ROOT" || exit 1
		set +m
		if ! wait_for "$TMP/cpid"; then
			kitlib_signal TERM "$hp"
			wait "$hp" 2>/dev/null
			ok missing present "cleanup-$sig: CMD published its PID"
			no_plants "cleanup-$sig"
			continue
		fi
		ok "$([ -e "$FIX/src/m.plant-parent.ts" ] && echo present || echo missing)" present "cleanup-$sig: copy exists while CMD runs"
		cp=$(cat "$TMP/cpid")
		kitlib_signal "$sig" "$hp"
		wait "$hp"
		hrc=$?
		if [ "$sig" = INT ]; then want=130; else want=143; fi
		ok "$hrc" "$want" "cleanup-$sig: helper exits 128+signal"
		no_plants "cleanup-$sig"
		i=0
		while kitlib_signal 0 "$cp" 2>/dev/null && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
		ok "$(kitlib_signal 0 "$cp" 2>/dev/null && echo alive || echo dead)" dead "cleanup-$sig: CMD was stopped"
		kitlib_signal TERM "$cp" 2>/dev/null
	done
}

case_usage() {
	new_fixture
	write_mod src/m.ts 1 && commit parent
	write_mod src/m.ts 2 && commit fix
	(cd "$FIX" && sh "$HELPER" src/m.ts MOD bun "$PROBE") >/dev/null 2>&1
	ok "$?" 2 "usage: missing -- is rc 2"
	(cd "$FIX" && sh "$HELPER" src/m.ts 'BAD NAME' -- true) >/dev/null 2>&1
	ok "$?" 2 "usage: bad ENVVAR is rc 2"
	(cd "$FIX" && sh "$HELPER" /abs/m.ts MOD -- true) >/dev/null 2>&1
	ok "$?" 2 "usage: absolute FILE is rc 2"
}

finish() {
	if [ "$fail" -ne 0 ]; then
		printf '%s passed, %s failed\n' "$pass" "$fail"
		exit 1
	fi
	printf '%s passed\n' "$pass"
	exit 0
}

case $CASE in
	fires) case_fires; finish ;;
	extension) case_extension; finish ;;
	cleanup) case_cleanup; finish ;;
	usage) case_usage; finish ;;
	shallow)
		case_shallow
		if [ "$fail" -ne 0 ] || [ "$SHALLOW_MARK" != 1 ]; then
			printf 'shallow: helper rc %s, marker %s\n' "$SHALLOW_RC" "$SHALLOW_MARK" >&2
			exit 1
		fi
		# the helper's own rc: 3 is the pass, anything else (0 vacuous, 1 test rc) is a failure
		exit "$SHALLOW_RC"
		;;
	all)
		case_fires
		case_extension
		case_cleanup
		case_usage
		case_shallow
		ok "$SHALLOW_RC" 3 "shallow: rc 3, never 1"
		finish
		;;
	*)
		printf 'usage: sh %s [fires|shallow|extension|cleanup|usage]\n' "$0" >&2
		exit 2
		;;
esac
