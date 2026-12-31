#!/bin/sh
# WIPFASTGATE1 (ompkit-rhy9.49): a wip-branch push runs only the push
# protections (secret scan over the pushed content and check-push-identity.sh)
# and reports the fast path; main pushes keep the full gate path.
set -u
KITROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
REPO_TMP="$KITROOT/var/agent-tmp"
mkdir -p "$REPO_TMP" || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITROOT/scripts/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT="$REPO_TMP"
kitlib_tmp TMP pre-push-wip-fast || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_CEILING_DIRECTORIES="$TMP"

pass=0
fail=0
ok() {
	rc=$1 want=$2 label=$3
	if [ "$rc" = "$want" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s: rc=%s want=%s\n' "$label" "$rc" "$want"; fi
}
has() {
	label=$1 out=$2 text=$3
	if printf '%s\n' "$out" | grep -Fq -- "$text"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s: missing %s\n' "$label" "$text"; fi
}
hasnt() {
	label=$1 out=$2 text=$3
	if printf '%s\n' "$out" | grep -Fq -- "$text"; then fail=$((fail + 1)); printf 'FAIL %s: unexpected %s\n' "$label" "$text"; else pass=$((pass + 1)); fi
}

OMP_KIT_BIN_VALUE="bun $KITROOT/src/cli.ts"
MARKER="$TMP/fresh-gate-ran"
export WIPFAST_MARKER="$MARKER"

prepare_repo() {
	repo=$1
	mkdir -p "$repo/scripts" "$repo/tests/cli" "$repo/var/agent-tmp"
	git init -q --template= "$repo" || exit 1
	git -C "$repo" config user.email "wip-fast@example.invalid"
	git -C "$repo" config user.name "Wip Fast Test"
	git -C "$repo" symbolic-ref HEAD refs/heads/main
	for script in pre-push-gate.sh pre-push-wip-fast.sh check-push-identity.sh pre-commit-secret-scan.sh kitlib-tmp.sh; do
		cp "$KITROOT/scripts/$script" "$repo/scripts/$script" || exit 1
	done
	printf '#!/bin/sh\nprintf "FRESH-GATE-RAN\\n" >> "%s"\nexit 0\n' "$MARKER" > "$repo/scripts/fresh-gate.sh"
	chmod +x "$repo/scripts/pre-push-gate.sh" "$repo/scripts/pre-push-wip-fast.sh" "$repo/scripts/check-push-identity.sh" "$repo/scripts/pre-commit-secret-scan.sh" "$repo/scripts/fresh-gate.sh" 2>/dev/null || :
}

commit_base() {
	repo=$1
	git -C "$repo" add -A || exit 1
	git -C "$repo" commit -qm "[test] wip fast base" || exit 1
	BASE=$(git -C "$repo" rev-parse HEAD) || exit 1
}

commit_candidate() {
	repo=$1
	git -C "$repo" add -A || exit 1
	git -C "$repo" commit -qm "[test] wip fast candidate" || exit 1
	HEAD_SHA=$(git -C "$repo" rev-parse HEAD) || exit 1
}

# Empty digest set: the staged vault scan runs PASS without contacting Infisical.
DIGESTS="$TMP/digests.tsv"
printf '%064d\tunrelated/prod:DEMO_KEY\t8\n' 0 > "$DIGESTS"

run_gate() {
	repo=$1 lref=$2 lsha=$3 rref=$4 rsha=$5 out=$6 digests=${7:-$DIGESTS}
	printf '%s %s %s %s\n' "$lref" "$lsha" "$rref" "$rsha" |
		(cd "$repo" && env \
			AGENT_NAME=WipFastSeat \
			OMP_KIT_BIN="$OMP_KIT_BIN_VALUE" \
			OMP_KIT_SECRET_DIGESTS_FILE="$digests" \
			OMP_KIT_SECRET_SCAN_PROCESS_ENV= \
			OMP_KIT_SECRET_SCAN_RC_FILES= \
			OMP_KIT_SECRET_SCAN_TMUX_ENV= \
			OMP_KIT_SECRET_SCAN_PROCESS_COUNT= \
			OMP_KIT_RELEASE_VERDICT=0 \
			PRE_PUSH_FULL_SUITE=push \
			sh scripts/pre-push-gate.sh) > "$out" 2>&1
	printf '%s' "$?"
}

# Box 1: control - a wip push runs only the push protections and reports the fast path.
REPO1="$TMP/wip-fast-control"
prepare_repo "$REPO1"
commit_base "$REPO1"
printf 'candidate bytes\n' > "$REPO1/notes.txt"
commit_candidate "$REPO1"
OUT1="$TMP/out1"
RC=$(run_gate "$REPO1" refs/heads/main "$HEAD_SHA" refs/heads/wip/wipfastseat/sample "$BASE" "$OUT1")
O1=$(cat "$OUT1")
ok "$RC" 0 wip-fast-only
has wip-fast-only "$O1" 'GREEN push-identity seat=WipFastSeat'
has wip-fast-only "$O1" 'GREEN secret-scan'
has wip-fast-only "$O1" 'WIP fast-path (WIP_FAST_PATH)'
hasnt wip-fast-only "$O1" 'SKIP gate-wiring'
hasnt wip-fast-only "$O1" '== fresh-gate'
if [ -e "$MARKER" ]; then fail=$((fail + 1)); printf 'FAIL wip-fast-only: fresh-gate ran\n'; else pass=$((pass + 1)); fi

# Box 2: planted vault secret in the pushed wip content is refused; the same branch without it passes.
SECRET="wipfast_planted_vault_value_0123456789abcdef"
SECRET_DIGEST=$(python3 -B -c 'import hashlib,sys; sys.stdout.write(hashlib.sha256(sys.argv[1].encode()).hexdigest())' "$SECRET")
SECRET_LEN=$(printf '%s' "$SECRET" | wc -c | tr -d ' ')
SECRET_DIGESTS="$TMP/secret-digests.tsv"
printf '%s\tfixture/prod:PLANTED_SECRET\t%s\n' "$SECRET_DIGEST" "$SECRET_LEN" > "$SECRET_DIGESTS"
REPO2="$TMP/wip-secret-refused"
prepare_repo "$REPO2"
commit_base "$REPO2"
printf '%s\n' "$SECRET" > "$REPO2/secret.txt"
commit_candidate "$REPO2"
OUT2="$TMP/out2"
RC=$(run_gate "$REPO2" refs/heads/main "$HEAD_SHA" refs/heads/wip/wipfastseat/secret "$BASE" "$OUT2" "$SECRET_DIGESTS")
O2=$(cat "$OUT2")
if [ "$RC" != 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL wip-secret-refused: rc=0\n'; fi
has wip-secret-refused "$O2" 'RED secret-scan'
has wip-secret-refused "$O2" 'fixture/prod:PLANTED_SECRET'
hasnt wip-secret-refused "$O2" 'WIP fast-path (WIP_FAST_PATH)'
# Same digest set, same fixture shape, without the secret file: the branch passes.
REPO2C="$TMP/wip-secret-clean"
prepare_repo "$REPO2C"
commit_base "$REPO2C"
printf 'clean bytes\n' > "$REPO2C/clean.txt"
commit_candidate "$REPO2C"
OUT2C="$TMP/out2c"
RC=$(run_gate "$REPO2C" refs/heads/main "$HEAD_SHA" refs/heads/wip/wipfastseat/clean "$BASE" "$OUT2C" "$SECRET_DIGESTS")
O2C=$(cat "$OUT2C")
ok "$RC" 0 wip-secret-clean
has wip-secret-clean "$O2C" 'WIP fast-path (WIP_FAST_PATH)'

# Box 3: control - a main push with no reusable verdict runs the full gate path, never the wip fast path.
REPO3="$TMP/main-full-gate"
prepare_repo "$REPO3"
commit_base "$REPO3"
printf 'main candidate\n' > "$REPO3/notes.txt"
commit_candidate "$REPO3"
OUT3="$TMP/out3"
RC=$(run_gate "$REPO3" refs/heads/main "$HEAD_SHA" refs/heads/main "$BASE" "$OUT3")
O3=$(cat "$OUT3")
has main-full-gate "$O3" '== push-identity'
has main-full-gate "$O3" 'SKIP gate-wiring'
hasnt main-full-gate "$O3" 'WIP fast-path (WIP_FAST_PATH)'
hasnt main-full-gate "$O3" 'WIP_FAST_PATH'

# Box 4: planted parent - the fast-path test file does not exist at the parent (red),
# while the candidate fixture carries it and every case above passes.
REPO4="$TMP/parent-missing-test"
prepare_repo "$REPO4"
commit_base "$REPO4"
if git -C "$REPO4" cat-file -e "$BASE:tests/cli/pre-push-wip-fast.test.sh" 2>/dev/null; then
	fail=$((fail + 1)); printf 'FAIL parent-missing-test: test file exists at parent\n'
else
	pass=$((pass + 1))
fi
cp "$KITROOT/tests/cli/pre-push-wip-fast.test.sh" "$REPO4/tests/cli/pre-push-wip-fast.test.sh" || exit 1
commit_candidate "$REPO4"
if git -C "$REPO4" cat-file -e "$HEAD_SHA:tests/cli/pre-push-wip-fast.test.sh" 2>/dev/null; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL parent-missing-test: test file missing at candidate\n'
fi
OUT4="$TMP/out4"
RC=$(run_gate "$REPO4" refs/heads/main "$HEAD_SHA" refs/heads/wip/wipfastseat/parent "$BASE" "$OUT4")
O4=$(cat "$OUT4")
ok "$RC" 0 parent-missing-test
has parent-missing-test "$O4" 'WIP fast-path (WIP_FAST_PATH)'

printf 'pre-push-wip-fast: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]
