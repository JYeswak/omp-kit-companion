#!/bin/sh
# Installer contract cases; production literals retained for affected-tests.ts.
# scripts/br_init_check.py scripts/check-commit-gate.sh scripts/check-commit-imports.sh scripts/check-commit-kitlib-reversal.sh
# scripts/check-commit-notes.sh scripts/check-deploy-step.sh scripts/check-portable-paths.sh
# scripts/check-pushed-beads.sh scripts/check-pushed-on-main.sh scripts/check-staged-br-init.sh scripts/check-staged-fragments.sh
# scripts/check-staged-imports.sh scripts/check-staged-kitlib.sh scripts/check-staged-pysafe.sh scripts/check-staged-readme.sh
# scripts/check-staged-regexploit.sh scripts/check-staged-tempsafe.sh scripts/check-staged-wallclock.sh
# scripts/check-stale-worktree.sh scripts/commit-msg-bead.sh scripts/gate-event.sh scripts/install-commit-msg-bead.sh
# scripts/kitlib-findings.sh scripts/kitlib-tmp.sh scripts/kitlib_io.py scripts/kitlib_jsonl.py
# scripts/kitlib_lock.py scripts/kitlib_ratchet.py scripts/kitlib_ratchet_core.py scripts/kitlib_run.py
# scripts/kitlib_tmp.py scripts/limit-process-tree.sh scripts/portable_paths_check.py scripts/pre-push-verification-level.sh
# scripts/pysafe.py scripts/pysafe_check.py scripts/pysafe_inline.py scripts/pysafe_inline_literals.py
# scripts/readme-check.ts scripts/ref-txn-bead.sh scripts/release-notes.ts scripts/sources.py
# scripts/tempsafe_check.py scripts/wallclock_check.py
# scripts/ref-txn-witness.py tests/cli/ref-txn-witness-fixtures.py
# shellcheck source=tests/cli/install-commit-msg-bead.lib.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/install-commit-msg-bead.lib.sh"
ok "$baseline_install_rc" "0" "absent-install-rc"

# HISTADMIT1 (ompkit-2w7h.3): the actually installed reference-transaction
# chain, in an owned fixture, admits only the exact independently reviewed
# history transform. It refuses an unrelated id-less update before any ref
# moves, and a missing witness reader refuses that operation while ordinary
# updates keep working. --check covers the reader and its pysafe.py copy.
group_witness() {
CLI_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
fx() { (CDPATH='' cd -- "$CLI_DIR" && python3 -B ref-txn-witness-fixtures.py "$@"); }
mkdir -p "$TMP/bin"
cat > "$TMP/bin/br" <<'EOF'
#!/bin/sh
id=""
for arg in "$@"; do id="$arg"; done
case " $KNOWN_IDS " in *" $id "*) exit 0 ;; *) exit 3 ;; esac
EOF
chmod +x "$TMP/bin/br"
BR_BIN="$TMP/bin/br" BEADS_DB="$TMP/beads.db" KNOWN_IDS="ompkit-2w7h"
export BR_BIN BEADS_DB KNOWN_IDS
: > "$BEADS_DB"
BUILD=$(fx build "$TMP") || { fail=$((fail + 1)); printf 'FAIL witness-fixture-build\n'; return 1; }
H=$(printf '%s\n' "$BUILD" | sed -n 's/^repo //p')
git -C "$H" config user.name "Witness fixture"
git -C "$H" config user.email "witness@example.invalid"
ROOT=$(printf '%s\n' "$BUILD" | sed -n 's/^root //p')
L1=$(printf '%s\n' "$BUILD" | sed -n 's/^l1 //p')
L2=$(printf '%s\n' "$BUILD" | sed -n 's/^l2 //p')
sh "$INSTALLER" "$H" > "$TMP/o-witness" 2>&1
ok "$?" "0" "witness-install-rc"
RTX="$H/.git/hooks/hooks.d/reference-transaction"
SRC=$(dirname -- "$INSTALLER")
if cmp -s "$RTX/ref-txn-witness.py" "$SRC/ref-txn-witness.py" && cmp -s "$RTX/pysafe.py" "$SRC/pysafe.py" &&
	[ ! -x "$RTX/ref-txn-witness.py" ] && [ ! -x "$RTX/pysafe.py" ]; then rc=0; else rc=1; fi
ok "$rc" "0" "witness-reader-installed-inert"
printf '# drift\n' >> "$RTX/ref-txn-witness.py"
sh "$INSTALLER" --check "$H" > "$TMP/o-witness-check" 2>&1
rc=$?
if [ "$rc" -ne 0 ] && grep -q 'ref-txn-witness.py' "$TMP/o-witness-check"; then rc=0; else rc=1; fi
ok "$rc" "0" "witness-reader-stale-named-by-check"
sh "$INSTALLER" "$H" > /dev/null 2>&1
cmp -s "$RTX/ref-txn-witness.py" "$SRC/ref-txn-witness.py"
ok "$?" "0" "witness-reader-refreshed"
fx rewrite "$H" "$H/.git/good.map.json" --l1 "$L1" --l2 "$L2" "$L2" "$ROOT"
read -r SHA NEW <<EOF
$(fx plan "$H" "$H/.git/good.map.json" "$H/.git/reviewed.plan.json" --old "$L2" --public "$ROOT" --authority J-TEST-installed)
EOF
PLAN="$H/.git/reviewed.plan.json"
fx approval "$H" "$H/.git/reviewed.approval.json" --plan "$PLAN" --id 61 --from independent-reviewer > /dev/null
(CDPATH='' cd -- "$H" && python3 -B -c 'import runpy, sys; sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$RTX/ref-txn-witness.py" review --plan "$PLAN" --reviewer independent-reviewer --approval-message-id 61 --approval-file "$H/.git/reviewed.approval.json") > /dev/null
ok "$?" "0" "witness-installed-review-rc"
fx check-legacy-head-rows "$H" "$PLAN"
ok "$?" "0" "witness-legacy-head-exact-not-extra-ref"
refs_now() { git -C "$H" for-each-ref --format='%(refname) %(objectname)'; }
PRE="refs/preserve/history-scrub/$L2"
D=$(printf 'unrelated work with no identity\n' | git -C "$H" commit-tree "$NEW^{tree}" -p "$NEW")
# An unrelated id-less update during the reviewed operation: refused before mutation.
before=$(refs_now)
out=$(fx drive "$H" "$PLAN" --commands "[\"create $PRE/main $L2\", \"create $PRE/public/heads/main $ROOT\", \"update refs/heads/main $D $L2\"]" 2> "$TMP/o-witness-d")
ok "$out" "PREPARE_REFUSED" "witness-unrelated-idless-refused"
ok "$(refs_now)" "$before" "witness-unrelated-idless-refs-unchanged"
# The same id-less update with no operation context: the unchanged ordinary refusal.
if git -C "$H" update-ref refs/heads/main "$D" "$L2" 2> "$TMP/o-witness-o"; then rc=1; else rc=0; fi
ok "$rc" "0" "witness-ordinary-idless-refused"
grep -q "commit $D names no existing bead id" "$TMP/o-witness-o"
ok "$?" "0" "witness-ordinary-idless-reason"
ok "$(refs_now)" "$before" "witness-ordinary-idless-refs-unchanged"
# A missing reader refuses the reviewed operation only; an ordinary id'd update still flows.
mv "$RTX/ref-txn-witness.py" "$TMP/witness.moved"
out=$(fx drive "$H" "$PLAN" 2> "$TMP/o-witness-m")
ok "$out" "PREPARE_REFUSED" "witness-reader-missing-refused"
grep -q 'witness reader is missing' "$TMP/o-witness-m"
ok "$?" "0" "witness-reader-missing-reason"
ok "$(refs_now)" "$before" "witness-reader-missing-refs-unchanged"
X=$(printf 'ordinary fix ompkit-2w7h\n' | git -C "$H" commit-tree "$L2^{tree}" -p "$L2")
git -C "$H" update-ref refs/heads/main "$X" "$L2"
ok "$?" "0" "witness-reader-missing-ordinary-flows"
git -C "$H" update-ref refs/heads/main "$L2" "$X"
mv "$TMP/witness.moved" "$RTX/ref-txn-witness.py"
# The paired admitted control: the reviewed transform through the installed chain.
out=$(fx drive "$H" "$PLAN" 2> "$TMP/o-witness-p")
[ "$out" = COMMITTED ] || cat "$TMP/o-witness-p" >&2
ok "$out" "COMMITTED" "witness-reviewed-transform-committed"
ok "$(git -C "$H" rev-parse refs/heads/main)" "$NEW" "witness-reviewed-transform-main"
grep -q "ADMITTED reviewed history transform plan=$SHA ref=refs/heads/main old=$L2 new=$NEW mapped=3" "$TMP/o-witness-p"
ok "$?" "0" "witness-reviewed-transform-provenance"
}

# RUNNERCHECK1 (ompkit-fp72.120.16.236): --check reads the chain runners with the
# installer's own upgrade predicate and the pushed-beads wrapper against its generator.
group_runnercheck() {
R=$(installed_repo runnercheck) || exit 1
sh "$INSTALLER" --check "$R" > "$TMP/o-rc-fresh" 2>&1
ok "$?" "0" "runnercheck-control-fresh-rc"
# Planted: fresh members, but the pre-push runner is a v5 generation.
sed 's/GATEEVENTS1 runner v[0-9][0-9]*/GATEEVENTS1 runner v5/' "$R/.git/hooks/pre-push" > "$TMP/v5" && cat "$TMP/v5" > "$R/.git/hooks/pre-push"
sh "$INSTALLER" --check "$R" > "$TMP/o-rc-v5" 2>&1
ok "$?" "3" "runnercheck-v5-runner-rc"
grep -q "STALE chain runner: $R/.git/hooks/pre-push" "$TMP/o-rc-v5"
ok "$?" "0" "runnercheck-v5-runner-named"
grep -c 'STALE chain runner' "$TMP/o-rc-v5" | grep -qx 1
ok "$?" "0" "runnercheck-only-planted-runner-named"
# Mutant: the same installer with --check's runner test removed reads the v5 runner as fresh.
mkdir -p "$TMP/mut/src" && cp -R "$(dirname -- "$INSTALLER")" "$TMP/mut/scripts" && cp "$(dirname -- "$INSTALLER")/../src/"*.v1.json "$TMP/mut/src/"
# shellcheck disable=SC2016 # literal $ in the sed pattern, matched in the installer source
sed 's/if runner_stale "\$HOOKS\/\$runner_type"; then/if false; then/' "$INSTALLER" > "$TMP/mut/scripts/install-commit-msg-bead.sh"
sh "$TMP/mut/scripts/install-commit-msg-bead.sh" --check "$R" > "$TMP/o-rc-mut" 2>&1
ok "$?" "0" "runnercheck-mutant-misses-v5"
grep -q 'STALE chain runner' "$TMP/o-rc-mut"
ok "$?" "1" "runnercheck-mutant-silent"
sh "$INSTALLER" "$R" > /dev/null 2>&1
sh "$INSTALLER" --check "$R" > /dev/null 2>&1
ok "$?" "0" "runnercheck-reinstall-fresh"
# SAVERUNNER1: the exact v9 dispatcher lost the usual managed-runner marker.
# It must be recognized as stale, then upgraded without becoming a bespoke member.
cat > "$TMP/v9" <<'V9'
#!/bin/sh
# GATEEVENTS1 runner v9: reuse one driver and screened receipt writer per hook.
set -u
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
exec python3 -B "$here/hooks.d/commit-msg/gate_event_replay.py" --chain "$here" "${0##*/}" "$@"
V9
# A v9-derived user hook with one extra step must survive a real reinstall.
sed '/^exec /i\
: user-custom-step
' "$TMP/v9" > "$TMP/v9-custom"
cat "$TMP/v9-custom" > "$R/.git/hooks/pre-push"
sh "$INSTALLER" "$R" > "$TMP/o-rc-v9-custom" 2>&1
ok "$?" "0" "runnercheck-v9-custom-reinstall"
cmp -s "$TMP/v9-custom" "$R/.git/hooks/pre-push"
ok "$?" "0" "runnercheck-v9-custom-preserved"
cat "$TMP/v9" > "$R/.git/hooks/pre-push"
sh "$INSTALLER" --check "$R" > "$TMP/o-rc-v9" 2>&1
ok "$?" "3" "runnercheck-v9-runner-rc"
grep -q "STALE chain runner: $R/.git/hooks/pre-push" "$TMP/o-rc-v9"
ok "$?" "0" "runnercheck-v9-runner-named"
sh "$INSTALLER" "$R" > "$TMP/o-rc-v9-reinstall" 2>&1
ok "$?" "0" "runnercheck-v9-reinstall"
sh "$INSTALLER" --check "$R" > "$TMP/o-rc-v9-fresh" 2>&1
ok "$?" "0" "runnercheck-v9-upgrade-fresh"
test ! -e "$R/.git/hooks/hooks.d/pre-push/10-pre-push"
ok "$?" "0" "runnercheck-v9-not-moved-into-chain"
# Planted: a stale generated pushed-beads wrapper.
printf '# stale wrapper\n' >> "$R/.git/hooks/hooks.d/pre-push/40-omp-kit-pushed-beads"
sh "$INSTALLER" --check "$R" > "$TMP/o-rc-wrap" 2>&1
ok "$?" "3" "runnercheck-stale-wrapper-rc"
grep -q "STALE pushed-beads member: $R/.git/hooks/hooks.d/pre-push/40-omp-kit-pushed-beads" "$TMP/o-rc-wrap"
ok "$?" "0" "runnercheck-stale-wrapper-named"
sed 's/! pushed_beads_wrapper | cmp -s - /false \&\& cmp -s - /' "$INSTALLER" > "$TMP/mut/scripts/install-commit-msg-bead.sh"
sh "$TMP/mut/scripts/install-commit-msg-bead.sh" --check "$R" > /dev/null 2>&1
ok "$?" "0" "runnercheck-mutant-misses-wrapper"
}

group_foreign_index() {
	TARGET_REPO=$(new_repo target-index) || return 1
	CALLER_REPO=$(new_repo caller-index) || return 1
	FOREIGN_INDEX="$CALLER_REPO/.git/expired-scratch/staged-index"
	# Model a target-owned commit hook that must acquire the target index lock.
	cat > "$TARGET_REPO/.git/hooks/commit-msg" <<'HOOK'
#!/bin/sh
git read-tree HEAD || exit
gitdir=$(git rev-parse --absolute-git-dir) || exit
: > "$gitdir/target-probe-ran"
HOOK
	chmod +x "$TARGET_REPO/.git/hooks/commit-msg"
	rc=0
	(CDPATH='' cd -- "$CALLER_REPO" && GIT_INDEX_FILE="$FOREIGN_INDEX" sh "$INSTALLER" "$TARGET_REPO") > "$TMP/o-index" 2>&1 || rc=$?
	[ "$rc" = 0 ] || cat "$TMP/o-index" >&2
	ok "$rc" "0" "foreign-index-target-install"
	if [ ! -e "$FOREIGN_INDEX" ] && [ ! -e "$CALLER_REPO/.git/target-probe-ran" ]; then rc=0; else rc=1; fi
	ok "$rc" "0" "foreign-index-caller-untouched"
	test -f "$TARGET_REPO/.git/target-probe-ran"
	ok "$?" "0" "foreign-index-target-probe-ran"
	sh "$INSTALLER" --check "$TARGET_REPO" > "$TMP/o-index-check" 2>&1
	ok "$?" "0" "foreign-index-target-hooks-fresh"
}

start_group group_witness
run_installer_groups group_plain group_sibling group_pathbound group_refusing group_restore group_idless group_stdin group_upgrade group_inert group_runnercheck group_modedrift group_foreign_index
