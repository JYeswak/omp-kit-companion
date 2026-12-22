#!/bin/sh
# REFTXNF1 frozen TEST-ONLY capsule: fast reference-transaction path.
# Runs against the installer named by $REFTXNF1_INSTALLER (default
# scripts/install-commit-msg-bead.sh). Modes: all (default), main-guard, fast.
set -u
MODE=${1:-all}
ORIG_PATH=$PATH
TIMER_PY=$(command -v python3) || { printf 'REFTXNF1 need python3 for timing\n' >&2; exit 2; }
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"

INSTALLER=${REFTXNF1_INSTALLER:-scripts/install-commit-msg-bead.sh}
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
mkdir -p "$REPO/var/agent-tmp" || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$REPO/scripts/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT="$REPO/var/agent-tmp"
kitlib_tmp TMP reftxnfast1 || exit 1

pass=0
fail=0
ok() {
	if [ "$1" = "$2" ]; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: got %s want %s\n' "$3" "$1" "$2"; fi
}
now() { "$TIMER_PY" -B -c 'import time; print(time.monotonic())'; }

mkdir -p "$TMP/bin"
cat > "$TMP/bin/br" <<EOF
#!/bin/sh
id=""
for arg in "\$@"; do id="\$arg"; done
case " \$KNOWN_IDS " in
	*" \$id "*) exit 0 ;;
	*) exit 3 ;;
esac
EOF
chmod +x "$TMP/bin/br"
export BR_BIN="$TMP/bin/br"
export BEADS_DB="$TMP/beads.db"
: > "$BEADS_DB"
export KNOWN_IDS="ompkit-2w7h"
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@invalid.example GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@invalid.example

git init -q --bare --template= "$TMP/origin.git"
R="$TMP/repo"
git init -q -b main "$R"
rm -f "$R/.git/hooks/commit-msg" "$R/.git/hooks/commit-msg-"*
git -C "$R" remote add origin "$TMP/origin.git"
git -C "$R" commit -q --allow-empty -m "root ompkit-2w7h"
git -C "$R" push -q origin main
sh "$INSTALLER" "$R" > "$TMP/install.out" 2>&1
# shellcheck disable=SC2181
if [ "$?" = 0 ] && [ -x "$R/.git/hooks/reference-transaction" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL install-rc\n'; fi

# fake python3 proves whether the hook entered the Python driver at all
cat > "$TMP/bin/python3" <<EOF
#!/bin/sh
printf 'python-called\n' >> "$TMP/python.log"
exit 99
EOF
chmod +x "$TMP/bin/python3"
HEAD=$(git -C "$R" rev-parse HEAD)

fast() {
	rm -f "$TMP/python.log"
	started=$(now)
	printf '%s %s refs/remotes/origin/main\n' "$HEAD" "$HEAD" | (CDPATH='' cd -- "$R" && PATH="$TMP/bin:$PATH" .git/hooks/reference-transaction prepared) > "$TMP/fast.out" 2> "$TMP/fast.err"
	rc=$?
	finished=$(now)
	elapsed=$(awk -v a="$started" -v b="$finished" 'BEGIN { printf "%.3f", b - a }')
	if [ -f "$TMP/python.log" ]; then
		printf 'FAIL REFTXNF1_FAST_PATH_ABSENT: remote-ref update invoked the Python driver\n'
		fail=$((fail + 1))
	else
		pass=$((pass + 1))
	fi
	ok "$rc" "0" fast-rc
	if awk -v e="$elapsed" 'BEGIN { exit !(e < 2.0) }'; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL fast-elapsed: %s s >= 2 s\n' "$elapsed"; fi
}

main_guard() {
	before=$(git -C "$R" rev-parse HEAD)
	plant=$(printf 'probe: id-less ref-guard plant\n' | git -C "$R" commit-tree "$(git -C "$R" rev-parse 'HEAD^{tree}')" -p "$before")
	printf '%s %s refs/remotes/origin/main\n%s %s refs/heads/main\n' "$before" "$before" "$before" "$plant" | (CDPATH='' cd -- "$R" && PATH="$ORIG_PATH" BEADS_DB="$TMP/beads.db" .git/hooks/reference-transaction prepared) > "$TMP/main.out" 2> "$TMP/main.err"
	rc=$?
	if [ "$rc" -ne 0 ] && [ "$(git -C "$R" rev-parse HEAD)" = "$before" ]; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL main-guard: rc=%s head-moved\n' "$rc"; fi
	grep -q "ref-txn-bead: refusing refs/heads/main update: commit $plant" "$TMP/main.err"
	ok "$?" "0" main-guard-names-commit
}

case "$MODE" in
	main-guard) main_guard ;;
	fast) fast ;;
	*) fast; main_guard ;;
esac
printf 'REFTXNF1 %s pass %s fail %s\n' "$MODE" "$pass" "$fail"
[ "$fail" = 0 ]
