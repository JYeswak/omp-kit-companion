#!/bin/sh
# commit-gate-ovnfs.test.sh -- OVNFSCOMMIT1 contract for scripts/check-commit-gate.sh.
# A clean ovnfs checkout at its pinned base is admitted on detached HEAD; unbound or
# stale-base checkouts get a typed refusal and create no commit.
set -u

REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
CHECK="${COMMIT_GATE_CHECK:-$REPO/scripts/check-commit-gate.sh}"
PREFLIGHT="$REPO/scripts/commit-preflight.sh"
planted=0
[ "${1:-}" = --planted ] && planted=1
mkdir -p "$REPO/var/agent-tmp" || exit 1
TMP=$(mktemp -d "$REPO/var/agent-tmp/commit-gate-ovnfs-test.$$.XXXXXX") || exit 1 # tempsafe: owned test dir with .owner, removed on exit
printf 'pid=%s label=commit-gate-ovnfs-test repo=%s\n' "$$" "$REPO" > "$TMP/.owner"
trap 'chmod -R u+w "$TMP" 2>/dev/null; find "$TMP" -depth -delete 2>/dev/null' EXIT
pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
same() { if [ "$1" = "$2" ]; then ok; else bad "$3: got '$1' want '$2'"; fi; }
is() { if [ "$1" = "$2" ]; then ok; else bad "$3: got '$1'"; fi; }

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export HOME="$TMP/home" XDG_STATE_HOME="$TMP/state" GIT_CONFIG_GLOBAL=/dev/null
mkdir -p "$HOME" "$XDG_STATE_HOME" "$TMP/bin"
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/br"
chmod +x "$TMP/bin/br"
export PATH="$TMP/bin:$PATH" BR_BIN="$TMP/bin/br" GATE_LOG="$TMP/gate.log"
: > "$GATE_LOG"

remote="$TMP/remote.git"
source="$TMP/source"
git init -q --bare "$remote"
git init -q -b main "$source"
git -C "$source" config user.email test@example.invalid
git -C "$source" config user.name commit-gate-ovnfs-test
printf 'base\n' > "$source/a.txt"
git -C "$source" add a.txt
git -C "$source" commit -qm base --no-verify
git -C "$source" remote add origin "$remote"
git -C "$source" push -q origin main 2>/dev/null
git -C "$source" fetch -q origin
base=$(git -C "$source" rev-parse refs/remotes/origin/main)

hooks="$source/.git/hooks"
mkdir -p "$hooks/hooks.d/pre-push"
printf "#!/bin/sh\nexec sh \"%s\" \"\$1\" message\n" "$CHECK" > "$hooks/commit-msg"
chmod +x "$hooks/commit-msg"
gate="$hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
cat > "$gate" <<'EOF'
#!/bin/sh
read -r lref lsha rref rsha
printf '%s %s %s %s|%s|%s\n' "$lref" "$lsha" "$rref" "$rsha" "${OMP_KIT_RELEASE_VERDICT:-unset}" "$1" > "$GATE_LOG"
if git ls-tree --name-only "$lsha" | grep -qx BROKEN; then echo "stub gate: RED BROKEN present" >&2; exit 7; fi
exit 0
EOF
chmod +x "$gate"

checkout="$TMP/checkout"
gitdir="$TMP/git/checkout"
mkdir -p "$TMP/git"
git init -q --separate-git-dir "$gitdir" "$checkout"
mkdir -p "$gitdir/objects/info"
printf '%s/.git/objects\n' "$source" > "$gitdir/objects/info/alternates"
git -C "$checkout" config user.email test@example.invalid
git -C "$checkout" config user.name commit-gate-ovnfs-test
git -C "$checkout" config ovnfs.checkout "ovnfs-commit-gate-test"
git -C "$checkout" config ovnfs.source "$source"
git -C "$checkout" config core.hooksPath "$hooks"
git -C "$checkout" update-ref refs/remotes/origin/main "$base"
git -C "$checkout" checkout -q --detach "$base"

msg="$TMP/msg"
printf 'change [test]\n\nBead: x-1\n' > "$msg"
printf 'change\n' >> "$checkout/a.txt"
git -C "$checkout" add a.txt

run_gate() {
	(cd "$checkout" && sh "$CHECK" --prepare "$msg" "$@") > "$TMP/out" 2>&1
	gate_rc=$?
}
run_preflight() {
	(cd "$checkout" && sh "$PREFLIGHT" --message "$msg" "$@") > "$TMP/preflight.out" 2>&1
	preflight_rc=$?
}
assert_detached() {
	if (cd "$checkout" && git symbolic-ref -q HEAD >/dev/null 2>&1); then bad "$1: HEAD is attached"; else ok; fi
	if git -C "$checkout" show-ref --verify --quiet refs/heads/main; then bad "$1: private main exists"; else ok; fi
}

if [ "$planted" -eq 0 ]; then
	# Control: exact staged paths on a clean pinned base reach the push gate and stay detached.
	: > "$GATE_LOG"
	run_gate --files a.txt
	same "$gate_rc" 0 "prepare: pinned-base rc"
	if grep -q 'commit-gate: GREEN' "$TMP/out"; then ok; else bad "prepare: no GREEN: $(cat "$TMP/out")"; fi
	if [ -s "$GATE_LOG" ] && grep -q "^refs/heads/main .* refs/heads/main $base|0|origin$" "$GATE_LOG"; then ok; else bad "prepare: gate not called with pinned base: $(cat "$GATE_LOG")"; fi
	same "$(git -C "$checkout" rev-parse HEAD)" "$base" "prepare: HEAD moved"
	assert_detached "prepare"

	: > "$GATE_LOG"
	run_preflight --files a.txt
	same "$preflight_rc" 0 "presence: preflight rc"
	if grep -Eq 'commit-preflight: [0-9]+ checks, 0 refused/unjudged' "$TMP/preflight.out"; then ok; else bad "preflight summary: $(cat "$TMP/preflight.out")"; fi
	if grep -q 'commit-gate: GREEN' "$TMP/preflight.out"; then ok; else bad "preflight did not reach gate: $(cat "$TMP/preflight.out")"; fi
	if [ -s "$GATE_LOG" ] && grep -q "^refs/heads/main .* refs/heads/main $base|0|origin$" "$GATE_LOG"; then ok; else bad "preflight gate not called with pinned base: $(cat "$GATE_LOG")"; fi
	same "$(git -C "$checkout" rev-parse HEAD)" "$base" "preflight: HEAD moved"
	assert_detached "preflight"
else
	# Planted: unbound, attached private main, and stale-base checkouts refuse with typed codes.
	git -C "$checkout" update-ref -d refs/remotes/origin/main
	run_gate --files a.txt
	if [ "$gate_rc" -ne 0 ] && grep -q 'commit-gate: REFUSED OVNFS_UNBOUND' "$TMP/out"; then ok; else bad "unbound pin: rc=$gate_rc $(cat "$TMP/out")"; fi
	if [ ! -s "$GATE_LOG" ]; then ok; else bad "unbound pin reached gate: $(cat "$GATE_LOG")"; fi
	same "$(git -C "$checkout" rev-parse HEAD)" "$base" "unbound pin: HEAD moved"
	git -C "$checkout" update-ref refs/remotes/origin/main "$base"

	git -C "$checkout" update-ref refs/heads/main "$base"
	git -C "$checkout" symbolic-ref HEAD refs/heads/main
	run_gate --files a.txt
	if [ "$gate_rc" -ne 0 ] && grep -q 'commit-gate: REFUSED OVNFS_UNBOUND' "$TMP/out"; then ok; else bad "attached private main: rc=$gate_rc $(cat "$TMP/out")"; fi
	same "$(git -C "$checkout" rev-parse HEAD)" "$base" "attached private main: HEAD moved"
	git -C "$checkout" checkout -q --detach "$base"
	git -C "$checkout" update-ref -d refs/heads/main
	assert_detached "attached private main"

	git -C "$source" commit -q --allow-empty --no-verify -m advance
	git -C "$checkout" update-ref refs/remotes/origin/main "$(git -C "$source" rev-parse HEAD)"
	run_gate --files a.txt
	if [ "$gate_rc" -ne 0 ] && grep -q 'commit-gate: REFUSED OVNFS_STALE_BASE' "$TMP/out"; then ok; else bad "stale base: rc=$gate_rc $(cat "$TMP/out")"; fi
	same "$(git -C "$checkout" rev-parse HEAD)" "$base" "stale base: HEAD moved"
	: > "$GATE_LOG"
	(cd "$checkout" && git commit -q -F "$msg") > "$TMP/commit.out" 2>&1
	commit_rc=$?
	if [ "$commit_rc" -ne 0 ] && grep -q 'commit-gate: REFUSED OVNFS_STALE_BASE' "$TMP/commit.out"; then ok; else bad "stale commit: rc=$commit_rc $(cat "$TMP/commit.out")"; fi
	same "$(git -C "$checkout" rev-parse HEAD)" "$base" "stale commit: created a commit"
	if [ ! -s "$GATE_LOG" ]; then ok; else bad "stale commit reached gate: $(cat "$GATE_LOG")"; fi
	git -C "$checkout" update-ref refs/remotes/origin/main "$base"

	# Pinned-base candidate prepares and commits cleanly on detached HEAD.
	: > "$GATE_LOG"
	run_gate
	same "$gate_rc" 0 "pinned prepare rc"
	if grep -q 'commit-gate: GREEN' "$TMP/out"; then ok; else bad "pinned prepare: $(cat "$TMP/out")"; fi
	(cd "$checkout" && git commit -q -F "$msg") > "$TMP/commit.out" 2>&1
	commit_rc=$?
	same "$commit_rc" 0 "pinned commit rc"
	if [ "$commit_rc" -eq 0 ]; then
		same "$(git -C "$checkout" rev-parse HEAD^)" "$base" "pinned commit parent"
		if [ "$(git -C "$checkout" rev-parse HEAD)" != "$base" ]; then ok; else bad "pinned commit did not advance"; fi
		same "$(git -C "$checkout" log -1 --format=%s)" "change [test]" "pinned commit subject"
	else
		bad "pinned commit: $(cat "$TMP/commit.out")"
	fi
	assert_detached "pinned commit"
fi

printf 'commit-gate-ovnfs: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
