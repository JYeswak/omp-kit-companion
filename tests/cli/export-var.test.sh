#!/bin/sh
# export-var.test.sh -- EXPORTVAR1 (ompkit-t6c6z): the gate's exported tree never carries the
# checkout's gitignored var/ (bytecode caches, verdict caches, fixtures). The real pre-push archive
# producer excludes root var/ and stamps only its own var/agent-tmp; fresh-gate refuses a supplied
# archive whose var/ predates the export, and suite-hermetic-env refuses it before any suite.
# FRESH_GATE_SCRIPT and PRE_PUSH_GATE_SCRIPT swap in parent copies for the planted negatives.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
GATE=${FRESH_GATE_SCRIPT:-$REPO/scripts/fresh-gate.sh}
PRE_PUSH=${PRE_PUSH_GATE_SCRIPT:-$REPO/scripts/pre-push-gate.sh}
case "$GATE" in /*) ;; *) GATE=$(pwd -P)/$GATE ;; esac
case "$PRE_PUSH" in /*) ;; *) PRE_PUSH=$(pwd -P)/$PRE_PUSH ;; esac
REPO_TMP="$REPO/var/agent-tmp"
mkdir -p "$REPO_TMP" || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT=${KITLIB_TMP_ROOT:-$REPO_TMP} kitlib_tmp TMP export-var-test || exit 1

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR BEADS_DB
export GIT_CEILING_DIRECTORIES="$TMP"
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null

pass=0
fail=0
ok() { if [ "$1" = 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n' "$2"; fi; }
suite_metrics() { python3 -c 'import runpy, sys; sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$REPO/scripts/suite-metrics.py" "$@"; }

# Fixture checkout: non-empty gitignored var/pycache, with one force-added path so a stock archive
# carries checkout var/ bytes (the parent producer does; the fixed producer excludes them).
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
GIT_AUTHOR_DATE=2000-01-01T00:00:00Z GIT_COMMITTER_DATE=2000-01-01T00:00:00Z \
	git -C "$repo" commit -qm "fixture with non-empty gitignored var/pycache" || {
	printf 'export-var: fixture commit failed\n' >&2
	exit 1
}
commit=$(git -C "$repo" rev-parse HEAD)

# Run the real archive-production block cut out of the pre-push gate, so the fixture exercises the
# mounted path that builds the tree fresh-gate receives with --archive-dir.
snippet="$TMP/pre-push-archive.sh"
awk '
	/^[[:space:]]*archive="\$archive_root\/tree"[[:space:]]*$/ { on = 1 }
	on && /^[[:space:]]*set -- --archive-dir "\$archive"[[:space:]]*$/ { exit }
	on { print }
' "$PRE_PUSH" > "$snippet"
grep -qF "git -C \"\$ROOT\" archive" "$snippet" || {
	printf 'export-var: pre-push archive block not found in %s\n' "$PRE_PUSH" >&2
	exit 1
}
pre_root="$TMP/pre-root"
mkdir -p "$pre_root/tree"
archive_root="$pre_root" ROOT="$repo" local_sha="$commit" \
	sh "$snippet" >"$TMP/pre.out" 2>"$TMP/pre.err"
pre_rc=$?
archive="$pre_root/tree"
if [ "$pre_rc" != 0 ]; then
	fail=$((fail + 1))
	printf 'FAIL pre-push archive build rc=%s: %s\n' "$pre_rc" "$(cat "$TMP/pre.err")"
else
	ok 0 "pre-push archive block ran"
	extra=$(find "$archive/var" -mindepth 1 \
		! -path "$archive/var/agent-tmp" ! -path "$archive/var/agent-tmp/*" -print 2>/dev/null)
	[ -z "$extra" ]
	ok $? "control: pre-push export has no var/ path other than var/agent-tmp (found: $extra)"
	[ -d "$archive/var/agent-tmp" ]
	ok $? "control: pre-push export declares var/agent-tmp"
	[ -f "$archive/var/agent-tmp/.export-stamp" ]
	ok $? "control: pre-push export writes its export stamp under var/agent-tmp"
	[ ! -e "$archive/var/pycache/checkout.pyc" ]
	ok $? "control: force-added checkout var/pycache is excluded from the export"
	[ -f "$archive/scripts/keep.sh" ]
	ok $? "control: commit content is exported"
	[ -f "$repo/var/pycache/untracked.pyc" ]
	ok $? "control: checkout var/pycache is left untouched in the checkout"

	# The clean pre-push export is accepted by suite-hermetic and not refused by fresh-gate.
	clean_arch="$TMP/hermetic-clean-archive"
	cp -R "$archive" "$clean_arch"
	mkdir -p "$TMP/hermetic-clean"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$clean_arch" \
		--scratch "$TMP/hermetic-clean" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-clean.out" 2>"$TMP/hermetic-clean.err"
	clean_hermetic_rc=$?
	[ "$clean_hermetic_rc" = 0 ]
	ok $? "control: suite-hermetic accepts the clean pre-push export (rc=$clean_hermetic_rc)"
	clean_copy="$TMP/clean-copy"
	cp -R "$archive" "$clean_copy"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$clean_copy" >"$TMP/clean-gate.out" 2>"$TMP/clean-gate.err"
	if grep -q "export carries var/" "$TMP/clean-gate.err"; then false; else true; fi
	ok $? "control: fresh-gate --archive-dir does not refuse the clean pre-push export"

	# Borrowed archive control: a cooperating invocation creating a run dir in the borrowed
	# archive scratch while this gate runs must survive gate EXIT (including a failed gate).
	borrowed="$TMP/borrowed-later"
	cp -R "$archive" "$borrowed"
	: > "$borrowed/.git"
	cat > "$borrowed/scripts/build-manifest.sh" <<'BORROW_STUB'
#!/bin/sh
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
: > "$root/var/agent-tmp/.borrow-ready"
n=0
while [ ! -f "$root/var/agent-tmp/.borrow-created" ] && [ "$n" -lt 5000 ]; do sleep 0.01; n=$((n + 1)); done
exit 1
BORROW_STUB
	: > "$borrowed/scripts/ttsr-harness.ts"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$borrowed" >"$TMP/borrowed-gate.out" 2>"$TMP/borrowed-gate.err" &
	borrowed_pid=$!
	borrow_n=0
	while [ ! -f "$borrowed/var/agent-tmp/.borrow-ready" ] && [ "$borrow_n" -lt 5000 ]; do
		sleep 0.01; borrow_n=$((borrow_n + 1))
	done
	mkdir -p "$borrowed/var/agent-tmp/later-other-run"
	printf 'other\n' > "$borrowed/var/agent-tmp/later-other-run/keep"
	: > "$borrowed/var/agent-tmp/.borrow-created"
	wait "$borrowed_pid"; borrowed_rc=$?
	[ -f "$borrowed/var/agent-tmp/later-other-run/keep" ]
	ok $? "borrowed archive preserves unrelated later-created run dir on EXIT (gate rc=$borrowed_rc)"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$borrowed" >"$TMP/borrowed-again.out" 2>"$TMP/borrowed-again.err"
	borrowed_again_rc=$?
	[ "$borrowed_again_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/borrowed-again.err" && [ -f "$borrowed/var/agent-tmp/later-other-run/keep" ]
	ok $? "borrowed archive is refused on the next runner, not qualified by pruning (rc=$borrowed_again_rc)"

	# Working-tree intent is explicit and verified: a real Git checkout accepts its own var/,
	# while archive mode validates producer shape and a malformed .git marker with stale var fails.
	mkdir -p "$TMP/hermetic-worktree" "$TMP/hermetic-repo-archive"
	sh "$REPO/scripts/suite-hermetic-env.sh" --working-tree --archive "$repo" \
		--scratch "$TMP/hermetic-worktree" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-worktree.out" 2>"$TMP/hermetic-worktree.err"
	worktree_rc=$?
	[ "$worktree_rc" = 0 ]
	ok $? "suite-hermetic --working-tree accepts a real Git checkout with its own var/ (rc=$worktree_rc)"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$repo" \
		--scratch "$TMP/hermetic-repo-archive" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-repo-archive.out" 2>"$TMP/hermetic-repo-archive.err"
	repo_archive_rc=$?
	[ "$repo_archive_rc" = 125 ] && grep -q "holds a path the gate did not create" "$TMP/hermetic-repo-archive.err"
	ok $? "suite-hermetic archive mode validates producer shape, not .git presence (rc=$repo_archive_rc)"
	marker_bad="$TMP/marker-bad"
	cp -R "$archive" "$marker_bad"
	: > "$marker_bad/.git"
	mkdir -p "$marker_bad/var/pycache" "$TMP/hermetic-marker-archive" "$TMP/hermetic-marker-working"
	printf 'stale\n' > "$marker_bad/var/pycache/stale.pyc"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$marker_bad" \
		--scratch "$TMP/hermetic-marker-archive" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-marker-archive.out" 2>"$TMP/hermetic-marker-archive.err"
	marker_archive_rc=$?
	[ "$marker_archive_rc" = 125 ] && grep -q "holds a path the gate did not create" "$TMP/hermetic-marker-archive.err"
	ok $? "suite-hermetic archive mode refuses invalid .git marker with stale var (rc=$marker_archive_rc)"
	sh "$REPO/scripts/suite-hermetic-env.sh" --working-tree --archive "$marker_bad" \
		--scratch "$TMP/hermetic-marker-working" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-marker-working.out" 2>"$TMP/hermetic-marker-working.err"
	marker_working_rc=$?
	[ "$marker_working_rc" = 125 ] && grep -q "not a git checkout" "$TMP/hermetic-marker-working.err"
	ok $? "suite-hermetic --working-tree verifies the resolved Git top level (rc=$marker_working_rc)"

	# suite-metrics run/stage carry explicit checkout intent and default strict on a real checkout.
	repo_tree=$(git -C "$repo" rev-parse 'HEAD^{tree}')
	mkdir -p "$repo/tests/cli"
	printf '#!/bin/sh\nexit 0\n' > "$repo/tests/cli/metrics-ok.test.sh"
	mkdir -p "$TMP/sm-run-default" "$TMP/sm-run-worktree" "$TMP/sm-stage-default" "$TMP/sm-stage-worktree"
	suite_metrics run \
		--record "$TMP/sm-run-default/record.json" --path tests/cli/metrics-ok.test.sh \
		--runner sh --tree "$repo_tree" --cwd "$repo" --deadline 30 -- /bin/sh -c : \
		>"$TMP/sm-run-default.out" 2>"$TMP/sm-run-default.err"
	sm_default_rc=$?
	[ "$sm_default_rc" = 125 ]
	ok $? "suite-metrics run defaults to strict archive mode on a real checkout (rc=$sm_default_rc)"
	suite_metrics run --working-tree \
		--record "$TMP/sm-run-worktree/record.json" --path tests/cli/metrics-ok.test.sh \
		--runner sh --tree "$repo_tree" --cwd "$repo" --deadline 30 -- /bin/sh -c : \
		>"$TMP/sm-run-worktree.out" 2>"$TMP/sm-run-worktree.err"
	sm_worktree_rc=$?
	[ "$sm_worktree_rc" = 0 ]
	ok $? "suite-metrics run --working-tree accepts a real checkout with stale var/ (rc=$sm_worktree_rc)"
	suite_metrics stage \
		--records "$TMP/sm-stage-default/records" --cwd "$repo" --tree "$repo_tree" \
		--deadline 30 --workers 1 --summary "$TMP/sm-stage-default/summary.json" \
		--runner scripts tests/cli/metrics-ok.test.sh \
		>"$TMP/sm-stage-default.out" 2>"$TMP/sm-stage-default.err"
	sm_stage_default_rc=$?
	[ "$sm_stage_default_rc" != 0 ]
	ok $? "suite-metrics stage defaults to strict archive mode on a real checkout (rc=$sm_stage_default_rc)"
	suite_metrics stage --working-tree \
		--records "$TMP/sm-stage-worktree/records" --cwd "$repo" --tree "$repo_tree" \
		--deadline 30 --workers 1 --summary "$TMP/sm-stage-worktree/summary.json" \
		--runner scripts tests/cli/metrics-ok.test.sh \
		>"$TMP/sm-stage-worktree.out" 2>"$TMP/sm-stage-worktree.err"
	sm_stage_worktree_rc=$?
	[ "$sm_stage_worktree_rc" = 0 ]
	ok $? "suite-metrics stage --working-tree propagates checkout intent (rc=$sm_stage_worktree_rc)"

	# Clean two-worker initialization: concurrent suite-hermetic workers sharing one fresh archive
	# must both initialize the cache, not race each other into an unmarked-pycache refusal.
	two_arch="$TMP/two-worker-archive"
	cp -R "$archive" "$two_arch"
	mkdir -p "$TMP/two-w1" "$TMP/two-w2"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$two_arch" --scratch "$TMP/two-w1" \
		--suite export-var-test -- /bin/sh -c : >"$TMP/two-w1.out" 2>"$TMP/two-w1.err" &
	two_w1=$!
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$two_arch" --scratch "$TMP/two-w2" \
		--suite export-var-test -- /bin/sh -c : >"$TMP/two-w2.out" 2>"$TMP/two-w2.err" &
	two_w2=$!
	wait "$two_w1"; two_w1_rc=$?
	wait "$two_w2"; two_w2_rc=$?
	[ "$two_w1_rc" = 0 ] && [ "$two_w2_rc" = 0 ] && [ -d "$TMP/two-w1/pycache" ] && [ -d "$TMP/two-w2/pycache" ]
	ok $? "control: two concurrent suite-hermetic workers use owned scratch caches (rc=$two_w1_rc/$two_w2_rc)"
	[ ! -e "$two_arch/var/pycache" ]
	ok $? "control: parallel workers leave no pycache in the shared archive"

	# Real full-suite worker control: one tiny suite through full-suite-verdict's real pool and
	# suite-hermetic from a producer-shaped supplied archive; runtime scratch stays outside the archive.
	fs_repo="$TMP/fs-repo"
	fs_archive="$TMP/fs-archive"
	mkdir -p "$fs_repo/tests/cli"
	closure=$(cd "$REPO" && python3 -B scripts/suite-metrics.py judging-files)
	if [ -z "$closure" ]; then
		ok 1 "control: judging closure is available for the full-suite worker"
	else
		for rel in $closure; do
			mkdir -p "$fs_repo/$(dirname "$rel")"
			cp "$REPO/$rel" "$fs_repo/$rel"
		done
		cat > "$fs_repo/tests/cli/one.test.sh" <<'FS_SUITE'
#!/bin/sh
set -eu
name=$(basename "$0" .test.sh)
mkdir -p "$(pwd -P)/var/agent-tmp/fs-probe"
printf '%s\n' "$name" > "$(pwd -P)/var/agent-tmp/fs-probe/$name"
printf 'FULLSUITE_EXPORTVAR_OK\n'
FS_SUITE
		cp "$fs_repo/tests/cli/one.test.sh" "$fs_repo/tests/cli/two.test.sh"
		git -C "$fs_repo" init -q
		git -C "$fs_repo" config user.email export-var@example.invalid
		git -C "$fs_repo" config user.name export-var-test
		git -C "$fs_repo" add -A
		git -C "$fs_repo" commit -qm "[test] full-suite worker fixture"
		fs_sha=$(git -C "$fs_repo" rev-parse HEAD)
		mkdir -p "$fs_archive"
		git -C "$fs_repo" archive "$fs_sha" | tar -xf - -C "$fs_archive"
		mkdir -p "$fs_archive/var/agent-tmp"
		: > "$fs_archive/var/agent-tmp/.export-stamp"
		fs_bad="$TMP/fs-bad"
		cp -R "$fs_archive" "$fs_bad"
		mkdir -p "$fs_bad/var/agent-tmp/stale-scratch"
		: > "$fs_bad/var/agent-tmp/stale-scratch/leftover"
		(cd "$fs_repo" && OMP_KIT_OMP_SRC_FETCH=0 FULL_SUITE_JOBS=1 FULL_SUITE_LEASE_DIR="$TMP/fs-lease-bad" \
			OMP_KIT_ARCHIVE_VALIDATED="$fs_bad" \
			sh "$fs_repo/scripts/full-suite-verdict.sh" --repo "$fs_repo" --commit "$fs_sha" \
			--judge-role base --archive-dir "$fs_bad" --cache-dir "$TMP/fs-cache-bad") \
			>"$TMP/fs-bad.out" 2>&1
		fs_bad_rc=$?
		[ "$fs_bad_rc" != 0 ] && grep -q "carries pre-existing var/" "$TMP/fs-bad.out"
		ok $? "full-suite refuses contaminated archive despite inherited marker (rc=$fs_bad_rc)"
		(cd "$fs_repo" && OMP_KIT_OMP_SRC_FETCH=0 FULL_SUITE_JOBS=2 FULL_SUITE_LEASE_DIR="$TMP/fs-lease" \
			sh "$fs_repo/scripts/full-suite-verdict.sh" --repo "$fs_repo" --commit "$fs_sha" \
			--judge-role base --archive-dir "$fs_archive" --cache-dir "$TMP/fs-cache") \
			>"$TMP/fs.out" 2>&1
		fs_rc=$?
		[ "$fs_rc" = 0 ] && grep -q '^FULL-SUITE: VERDICT PASS ' "$TMP/fs.out" && grep -q 'shell=2 python=0' "$TMP/fs.out"
		ok $? "control: real full-suite parallel worker pair runs from a producer-shaped archive (rc=$fs_rc)"
		fs_probe="$fs_archive/var/agent-tmp/fs-probe"
		[ -f "$fs_probe/one" ] && [ -f "$fs_probe/two" ] && [ -f "$fs_archive/var/agent-tmp/.export-stamp" ] && [ ! -e "$fs_archive/var/pycache" ]
		ok $? "control: parallel suites share archive scratch without revalidation refusal"
	fi

	# Real untracked carrier: copy the checkout's untracked var/pycache into a supplied archive with
	# fresh mtimes (>= the archive root). Fresh-gate and suite-hermetic must refuse it without any
	# root-mtime fallback.
	supplied="$TMP/supplied-copy"
	cp -R "$archive" "$supplied"
	cp -R "$repo/var/pycache" "$supplied/var/pycache"
	[ -f "$supplied/var/pycache/untracked.pyc" ]
	ok $? "setup: checkout untracked pycache copied into a supplied archive"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$supplied" >"$TMP/supplied-gate.out" 2>"$TMP/supplied-gate.err"
	supplied_gate_rc=$?
	[ "$supplied_gate_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/supplied-gate.err" && ! grep -q "archive is missing the gate scripts" "$TMP/supplied-gate.err"
	ok $? "fresh-gate --archive-dir refuses a supplied archive with copied checkout pycache (rc=$supplied_gate_rc)"
	mkdir -p "$TMP/hermetic-supplied"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$supplied" \
		--scratch "$TMP/hermetic-supplied" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-supplied.out" 2>"$TMP/hermetic-supplied.err"
	supplied_hermetic_rc=$?
	[ "$supplied_hermetic_rc" = 125 ] && grep -q "holds a path the gate did not create" "$TMP/hermetic-supplied.err"
	ok $? "suite-hermetic refuses a supplied archive with copied checkout pycache (rc=$supplied_hermetic_rc)"

	# A copied prior-suite cache with the expected ownership marker file is still refused.
	marked="$TMP/supplied-marked"
	cp -R "$archive" "$marked"
	mkdir -p "$marked/var/pycache" "$TMP/hermetic-marked"
	printf 'suite-hermetic cache\n' > "$marked/var/pycache/.suite-hermetic-owned"
	printf 'pyc\n' > "$marked/var/pycache/stale.pyc"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$marked" >"$TMP/marked-gate.out" 2>"$TMP/marked-gate.err"
	marked_gate_rc=$?
	[ "$marked_gate_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/marked-gate.err" && ! grep -q "archive is missing the gate scripts" "$TMP/marked-gate.err"
	ok $? "fresh-gate --archive-dir refuses a marked copied pycache (rc=$marked_gate_rc)"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$marked" \
		--scratch "$TMP/hermetic-marked" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-marked.out" 2>"$TMP/hermetic-marked.err"
	marked_hermetic_rc=$?
	[ "$marked_hermetic_rc" = 125 ] && grep -q "holds a path the gate did not create" "$TMP/hermetic-marked.err"
	ok $? "suite-hermetic refuses a marked copied pycache (rc=$marked_hermetic_rc)"

	# Copied nonempty agent-tmp is refused by shape, even with the producer stamp present.
	scratch_copy="$TMP/supplied-scratch"
	cp -R "$archive" "$scratch_copy"
	mkdir -p "$scratch_copy/var/agent-tmp/stale-scratch"
	printf 'stale\n' > "$scratch_copy/var/agent-tmp/stale-scratch/leftover"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$scratch_copy" >"$TMP/scratch-gate.out" 2>"$TMP/scratch-gate.err"
	scratch_gate_rc=$?
	[ "$scratch_gate_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/scratch-gate.err" && ! grep -q "archive is missing the gate scripts" "$TMP/scratch-gate.err"
	ok $? "fresh-gate --archive-dir refuses copied nonempty agent-tmp (rc=$scratch_gate_rc)"
	mkdir -p "$TMP/hermetic-scratchcopy"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$scratch_copy" \
		--scratch "$TMP/hermetic-scratchcopy" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-scratchcopy.out" 2>"$TMP/hermetic-scratchcopy.err"
	scratch_hermetic_rc=$?
	[ "$scratch_hermetic_rc" = 125 ] && grep -q "holds a path the gate did not create" "$TMP/hermetic-scratchcopy.err"
	ok $? "suite-hermetic refuses copied nonempty agent-tmp (rc=$scratch_hermetic_rc)"

	# A stale inherited marker naming the supplied archive is not a validation receipt.
	OMP_KIT_ARCHIVE_VALIDATED="$scratch_copy" FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$scratch_copy" >"$TMP/stale-gate.out" 2>"$TMP/stale-gate.err"
	stale_gate_rc=$?
	[ "$stale_gate_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/stale-gate.err"
	ok $? "fresh-gate refuses contaminated archive despite inherited marker (rc=$stale_gate_rc)"
	OMP_KIT_ARCHIVE_VALIDATED="$scratch_copy" sh "$REPO/scripts/suite-hermetic-env.sh" \
		--archive "$scratch_copy" --scratch "$TMP/hermetic-scratchcopy" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic-stale.out" 2>"$TMP/hermetic-stale.err"
	stale_hermetic_rc=$?
	[ "$stale_hermetic_rc" = 125 ] && grep -q "holds a path the gate did not create" "$TMP/hermetic-stale.err"
	ok $? "suite-hermetic ignores stale inherited marker (rc=$stale_hermetic_rc)"

	# Without a producer stamp, fresh-gate validates before writing one.
	scratch_nostamp="$TMP/supplied-scratch-nostamp"
	cp -R "$archive" "$scratch_nostamp"
	rm -f "$scratch_nostamp/var/agent-tmp/.export-stamp"
	mkdir -p "$scratch_nostamp/var/agent-tmp/stale-scratch"
	printf 'stale\n' > "$scratch_nostamp/var/agent-tmp/stale-scratch/leftover"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$scratch_nostamp" >"$TMP/nostamp-gate.out" 2>"$TMP/nostamp-gate.err"
	nostamp_gate_rc=$?
	[ "$nostamp_gate_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/nostamp-gate.err" && [ ! -e "$scratch_nostamp/var/agent-tmp/.export-stamp" ]
	ok $? "fresh-gate refuses copied nonempty agent-tmp before writing a stamp (rc=$nostamp_gate_rc)"

	# A raw archive carrying checkout var/pycache is refused by fresh-gate before gate scripts run.
	bad="$TMP/bad-archive"
	mkdir -p "$bad"
	git -C "$repo" archive "$commit" | tar -xf - -C "$bad"
	FRESH_GATE_REPO="$repo" FRESH_GATE_LEDGER="" \
		sh "$GATE" --archive-dir "$bad" >"$TMP/bad-gate.out" 2>"$TMP/bad-gate.err"
	bad_rc=$?
	[ "$bad_rc" != 0 ] && grep -q "export carries var/ that the gate did not create" "$TMP/bad-gate.err" && ! grep -q "archive is missing the gate scripts" "$TMP/bad-gate.err"
	ok $? "fresh-gate --archive-dir refuses a supplied archive carrying var/ (rc=$bad_rc)"
	grep -q "var/pycache" "$TMP/bad-gate.err"
	ok $? "fresh-gate refusal names the carried var/ path"

	# suite-hermetic-env refuses a carried var/ path even with a plausibly named cache dir.
	carried="$TMP/carried-export"
	cp -R "$archive" "$carried"
	mkdir -p "$carried/var/pycache" "$TMP/hermetic-scratch"
	printf 'carried\n' > "$carried/var/pycache/carried.pyc"
	touch -t 200001010000 "$carried/var/pycache/carried.pyc"
	sh "$REPO/scripts/suite-hermetic-env.sh" --archive "$carried" \
		--scratch "$TMP/hermetic-scratch" --suite export-var-test -- /bin/sh -c : \
		>"$TMP/hermetic.out" 2>"$TMP/hermetic.err"
	hermetic_rc=$?
	[ "$hermetic_rc" = 125 ]
	ok $? "suite-hermetic refuses an archive carrying var/pycache (rc=$hermetic_rc)"
	grep -q "holds a path the gate did not create" "$TMP/hermetic.err"
	ok $? "suite-hermetic refusal names the carried var/ path"
fi

# Tiny actual pre-push sequence: trusted previous helper writes persistent archive/var/pycache;
# candidate checker contracts use that helper over the candidate tree, then the candidate fresh
# gate must reach its focused stage without refusing inherited cache.
pp_repo="$TMP/prepush-tiny"
pp_tmp="$TMP/prepush-tmp"
pp_out="$TMP/prepush.out"
mkdir -p "$pp_repo/scripts" "$pp_repo/tests/cli" "$pp_repo/var/agent-tmp" "$pp_tmp"
for helper in suite-metrics.py fixed-env.sh kitlib_run.py kitlib_tmp.py pysafe.py kitlib-tmp.sh kitlib-proc.sh kitlib-shimpath.sh commit-msg-bead.sh; do
	cp "$REPO/scripts/$helper" "$pp_repo/scripts/$helper"
done
cp "$REPO/tests/cli/commit-msg-bead.test.sh" "$pp_repo/tests/cli/commit-msg-bead.test.sh"
printf '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n' > "$pp_repo/scripts/regexploit-gate.py"
cat > "$pp_repo/scripts/affected-tests.ts" <<'PP_AFFECTED'
#!/usr/bin/env bun
console.log("tests/cli/commit-msg-bead.test.sh");
PP_AFFECTED
cat > "$pp_repo/scripts/suite-hermetic-env.sh" <<'PP_OLD_HELPER'
#!/bin/sh
archive= marker=
while [ "$#" -gt 0 ]; do
	case "$1" in
		--archive) archive=$2; shift 2 ;;
		--scratch|--suite) shift 2 ;;
		--exec-marker) marker=$2; shift 2 ;;
		--allow-env|--loopback-port) shift 2 ;;
		--) shift; break ;;
		*) exit 2 ;;
	esac
done
mkdir -p "$archive/var/pycache" || exit 125
printf 'OLD-TRUSTED-HELPER\n' >&2
[ -z "$marker" ] || python3 -c 'import sys,time; open(sys.argv[1],"w").write(str(time.time_ns()))' "$marker"
exec "$@"
PP_OLD_HELPER
cat > "$pp_repo/scripts/fresh-gate.sh" <<'PP_BASE_GATE'
#!/bin/sh
printf 'BASE-JUDGE-STAGE\n'
exit 0
PP_BASE_GATE
printf '#!/bin/sh\nexit 0\n' > "$pp_repo/scripts/build-manifest.sh"
: > "$pp_repo/scripts/ttsr-harness.ts"
for checker_test in publishability.test.sh doc-drift.test.sh derived-check.test.sh dispatch-check.test.sh br-shim.test.sh public-files.test.sh check-pushed-beads.test.sh release-train.test.sh check-staged-br-init.test.sh full-suite-verdict-incomplete.test.sh pre-push-gate.test.sh; do
	printf '#!/bin/sh\nprintf "CHECKER-PASS: %%s\\n" "%s"\n' "$checker_test" > "$pp_repo/tests/cli/$checker_test"
done
git init -q -b main "$pp_repo" || {
	printf 'export-var: pre-push fixture init failed\n' >&2
	exit 1
}
git -C "$pp_repo" config user.email export-var@example.invalid
git -C "$pp_repo" config user.name export-var-test
git -C "$pp_repo" add -A
git -C "$pp_repo" commit -qm '[test] base trusted helper'
pp_base=$(git -C "$pp_repo" rev-parse HEAD)
cp "$REPO/scripts/suite-hermetic-env.sh" "$pp_repo/scripts/suite-hermetic-env.sh"
cp "$REPO/scripts/fresh-gate.sh" "$pp_repo/scripts/fresh-gate.sh"
git -C "$pp_repo" add -A
git -C "$pp_repo" commit -qm '[test] candidate gate'
pp_head=$(git -C "$pp_repo" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$pp_head" "$pp_base" |
	(cd "$pp_repo" && GIT_DIR="$pp_repo/.git" GIT_WORK_TREE="$pp_repo" OMP_KIT_RELEASE_VERDICT=0 PRE_PUSH_FULL_SUITE=push \
		FULL_SUITE_JOBS=1 XDG_CONFIG_HOME="$pp_tmp/xdg-config" XDG_STATE_HOME="$pp_tmp/xdg-state" \
		sh "$REPO/scripts/pre-push-gate.sh") >"$pp_out" 2>&1
pp_rc=$?
grep -q '^== checker-contract commit-msg-bead.test.sh role=candidate$' "$pp_out" && grep -q '^GREEN checker-contract commit-msg-bead.test.sh role=candidate$' "$pp_out" && grep -q 'OLD-TRUSTED-HELPER' "$pp_out"
ok $? "pre-push tiny: trusted previous helper runs selected real checker contract over candidate copy (rc=$pp_rc)"
grep -q '^== fresh-gate role=base$' "$pp_out" && grep -q '^BASE-JUDGE-STAGE$' "$pp_out"
ok $? "pre-push tiny: trusted base judge phase preserved"
grep -q '^FRESH-GATE: runner tree=' "$pp_out" && ! grep -q 'export carries var/ that the gate did not create' "$pp_out" && ! grep -q 'holds a path the gate did not create' "$pp_out"
ok $? "pre-push tiny: candidate fresh gate enters focused stage without inherited cache refusal (rc=$pp_rc)"

printf 'export-var: %s passed, %s failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
