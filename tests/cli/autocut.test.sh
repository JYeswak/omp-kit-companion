#!/bin/sh
# autocut.test.sh -- AUTOCUT1 (ompkit-2uubn) contract for scripts/autocut.sh on an owned fixture repo.
# Each fixture commit carries a stub full-suite-verdict-store.py that answers PASS only for trees listed in
# $PASS_TREES, so verdicts are planted per tree; release and install are stub commands that record their args.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
AUTOCUT="${AUTOCUT_UNDER_TEST:-$REPO/scripts/autocut.sh}"
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP autocut-test || exit 1
pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

origin="$TMP/origin.git"
git init -q --bare "$origin"
repo="$TMP/repo"
git init -q -b main "$repo"
git -C "$repo" config user.email t@example.invalid
export GIT_CEILING_DIRECTORIES="$TMP"
git -C "$repo" config user.name t
mkdir -p "$repo/scripts"
cat > "$repo/scripts/full-suite-verdict-store.py" <<'PY'
import os, sys
assert sys.argv[1] == "require-pass" and sys.argv[sys.argv.index("--role") + 1] == "main"
tree = sys.argv[sys.argv.index("--tree") + 1]
listed = open(os.environ["PASS_TREES"]).read().split() if os.path.exists(os.environ.get("PASS_TREES", "")) else []
pinned = os.environ.get("PINNED_DIR")
# AUTOCUTENV1: like the real store, a verdict is readable only by the interpreter order it was judged under.
if pinned and not os.environ.get("PATH", "").startswith(pinned + ":"):
    print("MISS")
    sys.exit(1)
print("PASS" if tree in listed else "MISS")
sys.exit(0 if tree in listed else 1)
PY
# The fixture's pinned tool order (the real one is scripts/fixed-env.sh): a no-op unless the test sets PINNED_DIR.
# shellcheck disable=SC2016 # the fixture's fixed-env.sh expands PINNED_DIR when sourced, not this shell
printf 'PATH="${PINNED_DIR:+$PINNED_DIR:}$PATH"\nexport PATH\n' > "$repo/scripts/fixed-env.sh"
# shellcheck disable=SC2016 # the suite probe expands its own fixture environment
printf 'printf "suite started\\n" >"$PASS_TREES.suite"\nexit 4\n' > "$repo/scripts/release-verdict.sh"
printf '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\n- Base.\n' > "$repo/CHANGELOG.md"
mkdir -p "$repo/src" "$repo/changelog.d"
commit() { # VERSION MESSAGE -> prints the new sha
	printf '{"name":"fixture","version":"%s"}\n' "$1" > "$repo/package.json"
	printf '%s\n' "$2" > "$repo/note.txt"
	git -C "$repo" add -A
	git -C "$repo" commit -q -m "$2" --no-verify
	git -C "$repo" rev-parse HEAD
}
base=$(commit 0.1.0 base)
git -C "$repo" tag v0.1.0 "$base"
git -C "$repo" remote add origin "$origin"
git -C "$repo" push -q origin main --tags 2>/dev/null
none=$(commit 0.1.1 "prepare 0.1.1")
for i in 1 2 3 4 5 6 7 8 9 10; do
	printf 'fixture %s\n' "$i" > "$repo/src/product-$i.txt"
	printf '### Added\n- Fixture %s.\n' "$i" > "$repo/changelog.d/ompkit-auto$i.md"
	git -C "$repo" add -- "src/product-$i.txt" "changelog.d/ompkit-auto$i.md"
	git -C "$repo" commit -qm "deliver test product $i" -m "Bead: ompkit-auto$i" --no-verify || exit 1
done
c2=$(commit 0.1.1 "work two")
c3=$(commit 0.1.1 "work three")
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
tree() { git -C "$repo" rev-parse "$1^{tree}"; }
export PASS_TREES="$TMP/pass-trees" AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" AUTOCUT_ADVANCE=true
releases() { # PUBLISHED_AT for v0.1.0
	printf '[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"%s"}]]\n' "$1" > "$TMP/releases.json"
}
releases "2026-01-01T00:00:00Z"
export AUTOCUT_RELEASES_JSON="$TMP/releases.json"
field() { printf '%s\n' "$1" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED") | .'"$2" | tail -n 1; }

# Exact source workflow lookup; all other GitHub calls in this fixture use
# the existing local release-list and publication seams.
mkdir -p "$TMP/ci-bin"
cat > "$TMP/ci-bin/gh" <<'SH'
#!/bin/sh
[ "$1 $2 $3 $5 $6 $7 $9 ${10}" = 'run list --repo --workflow ci.yml --commit --branch main' ] || exit 92
sha=$8
case "${CI_TEST_MODE:-green}" in
	error) exit 93 ;;
	missing) printf '[]\n'; exit 0 ;;
	dispatch) event=workflow_dispatch ;;
	*) event=push ;;
esac
status=success
[ "$sha" != "${CI_TEST_RED_SHA:-}" ] || status=failure
printf '[{"databaseId":1,"headSha":"%s","event":"push","status":"completed","conclusion":"success"},{"databaseId":2,"headSha":"%s","event":"%s","status":"completed","conclusion":"%s"}]\n' \
	"0000000000000000000000000000000000000000" "$sha" "$event" "$status"
SH
chmod +x "$TMP/ci-bin/gh"
PATH="$TMP/ci-bin:$PATH"
export PATH

# A version bump with no product bead, plus a full-suite PASS and green CI,
# still cannot cut, including --now: that option only changes the time floor.
tree "$none" > "$PASS_TREES"
out=$(sh "$AUTOCUT" plan --repo "$repo" --now 2>&1)
if [ "$(field "$out" action)" = WAIT ] && printf '%s' "$out" | grep -q 'RELEASE_PRODUCT_FLOOR: 0/1 product beads'; then ok; else bad "zero product beads must wait: $out"; fi

# A locally passing tree still cannot cut from red, absent, unreadable, or
# input-overridable CI. A passed older candidate may be selected instead.
tree "$c3" > "$PASS_TREES"
for state in red error missing dispatch; do
	if [ "$state" = red ]; then
		out=$(CI_TEST_RED_SHA="$c3" sh "$AUTOCUT" plan --repo "$repo" 2>&1)
	else
		out=$(CI_TEST_MODE="$state" sh "$AUTOCUT" plan --repo "$repo" 2>&1)
	fi
	if [ "$(field "$out" action)" = WAIT ] && printf '%s' "$out" | grep -q 'CI_NOT_GREEN'; then
		ok
	else
		bad "CI $state must wait despite full-suite PASS: $out"
	fi
done
tree "$c2" >> "$PASS_TREES"
out=$(CI_TEST_RED_SHA="$c3" sh "$AUTOCUT" plan --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c2" ]; then ok; else bad "red CI skips newest tree: $out"; fi

# 1. Newest commit FAIL/missing, previous PASS: the PASS one is picked (planted FAIL skips to the previous PASS).
tree "$c2" > "$PASS_TREES"
out=$(sh "$AUTOCUT" plan --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c2" ] && [ "$(field "$out" version)" = 0.1.1 ]; then ok; else bad "plan picks newest PASS: $out"; fi

# 1b. AUTOCUTENV1 (ompkit-2uubn): the verdict reader runs under the PATH the candidate's scripts/fixed-env.sh pins, not the caller's.
# The launchd job's PATH put Homebrew python 3.15 before /usr/bin 3.9.6, so every PASS judged under the pinned order read back MISS.
mkdir -p "$TMP/pinned"
ln -sf "$(command -v python3)" "$TMP/pinned/python3"
tree "$c2" > "$PASS_TREES"
out=$(PINNED_DIR="$TMP/pinned" sh "$AUTOCUT" plan --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c2" ]; then ok; else bad "pinned-order read finds the PASS: $out"; fi

# 2. Missing PASS refuses without touching the release, install or suite.
: > "$PASS_TREES"
out=$(AUTOCUT_RELEASE_LOCAL="touch $TMP/cut-without-pass" AUTOCUT_INSTALL="touch $TMP/install-without-pass" sh "$AUTOCUT" run --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = WAIT ] && printf '%s' "$out" | grep -q 'NOT_QUALIFIED(MISS)' \
	&& [ ! -e "$PASS_TREES.suite" ] && [ ! -e "$TMP/cut-without-pass" ] && [ ! -e "$TMP/install-without-pass" ]; then ok; else bad "no PASS waits: $out"; fi

# 3. A stable release at 00:30Z blocks the 21:30Z cut, even with --now and a zero optional floor.
tree "$c3" > "$PASS_TREES"
mkdir -p "$TMP/clock"
cat > "$TMP/clock/date" <<'SH'
#!/bin/sh
case "$*" in
	'-u +%Y-%m-%d') echo 2030-05-02 ;;
	'-u +%Y-%m-%dT%H:%M:%SZ') echo 2030-05-02T21:30:00Z ;;
	'+%s') jq -nr '"2030-05-02T21:30:00Z" | fromdateiso8601' ;;
	*) exec /bin/date "$@" ;;
esac
SH
chmod +x "$TMP/clock/date"
# A bare `sh` is not a fixed program: the omp bash tool answers `sh` with an in-process shell whose `date` is a builtin that
# precedes PATH, so the fake clock never reached autocut.sh and `today` was the real date (published_at "in the future").
# Run every clock-dependent case under the system shell binary, where `date` resolves through PATH, and prove the fixture
# clock wins before relying on it.
CLOCK_SH=/bin/sh
if [ "$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" -c 'date -u +%Y-%m-%d')" = 2030-05-02 ]; then ok; else bad "fixture clock must win over the real date under $CLOCK_SH"; fi
releases "2030-05-02T00:30:00Z"
out=$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" "$AUTOCUT" plan --repo "$repo" --now --floor-hours 0 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c3" ] \
	&& ! printf '%s' "$out" | grep -q 'RELEASE_CADENCE_WAIT'; then ok; else bad "same-day stable release is not throttled by the retired cadence: $out"; fi
out=$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" "$AUTOCUT" plan --repo "$repo" --hotfix-decision 'J-2030-05-02-01' 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c3" ] \
	&& grep -q 'RELEASE_CADENCE_HOTFIX: J-2030-05-02-01' "$repo/.git/omp-kit/autocut.log"; then ok; else bad "hotfix should cut and log its decision: $out"; fi
out=$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" "$AUTOCUT" plan --repo "$repo" --hotfix-decision 'arbitrary reason' 2>&1); rc=$?
if [ "$rc" = 2 ] && printf '%s' "$out" | grep -q 'decision authorizes a hotfix'; then ok; else bad "invalid hotfix decision: rc=$rc $out"; fi
releases "2030-05-01T23:30:00Z"
out=$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" "$AUTOCUT" plan --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c3" ]; then ok; else bad "previous UTC day can cut: $out"; fi
out=$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" "$AUTOCUT" plan --repo "$repo" --floor-hours 23 2>&1)
if [ "$(field "$out" action)" = WAIT ] && printf '%s' "$out" | grep -q 'floor'; then ok; else bad "optional floor waits: $out"; fi
out=$(PATH="$TMP/clock:$PATH" "$CLOCK_SH" "$AUTOCUT" plan --repo "$repo" --floor-hours 23 --now 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c3" ]; then ok; else bad "--now skips only the optional floor: $out"; fi
releases "2026-01-01T00:00:00Z"

# 4. A version not newer than the release is never a candidate (no prepare commit yet).
c4=$(commit 0.1.0 "unprepared work")
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
tree "$c4" > "$PASS_TREES"
out=$(sh "$AUTOCUT" plan --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = WAIT ] && printf '%s' "$out" | grep -q 'version-0.1.0'; then ok; else bad "unprepared version waits: $out"; fi

# 5. run --dry-run: release-local gets the exact version, source and --dry-run; nothing installed.
tree "$c3" > "$PASS_TREES"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" > "%s/release-args"\n' "$TMP" > "$TMP/release-stub"
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_INSTALL="false" sh "$AUTOCUT" run --repo "$repo" --dry-run 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(cat "$TMP/release-args")" = "--version 0.1.1 --source $c3 --dry-run" ]; then ok; else bad "dry run args: $out / $(cat "$TMP/release-args" 2>/dev/null)"; fi

# 6. A push landing mid-cut never changes what is released (no freeze needed).
cat > "$TMP/release-pushes" <<EOF
#!/bin/sh
printf '%s\n' "\$*" > "$TMP/release-args"
printf 'mid-cut\n' > "$repo/mid.txt"
git -C "$repo" add mid.txt && git -C "$repo" commit -q -m "landed mid-cut" --no-verify && git -C "$repo" push -q origin main 2>/dev/null
EOF
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-pushes" AUTOCUT_INSTALL="echo" sh "$AUTOCUT" run --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c3" ] \
	&& [ "$(cat "$TMP/release-args")" = "--version 0.1.1 --source $c3 --no-install" ] \
	&& [ "$(git -C "$origin" rev-parse main)" != "$c3" ]; then ok; else bad "mid-cut push: $out"; fi

# 7. An install that reads back another version fails the run (exit 4), never reports CUT.
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_INSTALL="echo 0.0.9 #" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 4 ] && [ "$(field "$out" action)" = FAILED ]; then ok; else bad "wrong installed version: rc=$rc $out"; fi

# 8. A refused release-local fails the run and never installs.
out=$(AUTOCUT_RELEASE_LOCAL="false" AUTOCUT_INSTALL="echo 0.1.1 #" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 4 ] && [ "$(field "$out" action)" = FAILED ]; then ok; else bad "refused release: rc=$rc $out"; fi

# 8b. The current controller runs against the exact candidate in an isolated clone.
# A candidate controller that predates this read-only qualification route must never run.
printf '#!/bin/sh\nprintf "candidate controller ran\\n" >&2\nexit 97\n' > "$repo/scripts/release-local.sh"
mkdir -p "$TMP/driver/scripts"
for name in autocut.sh kitlib-tmp.sh pysafe.py release-preflight.sh release-notes.sh release-notes.ts; do
	ln -s "$REPO/scripts/$name" "$TMP/driver/scripts/$name"
done
cat > "$TMP/driver/scripts/release-local.sh" <<EOF
#!/bin/sh
here=\${OMP_KIT_RELEASE_LOCAL_ROOT:?}
printf '%s\n%s\n%s\n' "\$*" "\$here" "\$(git -C "\$here" rev-parse HEAD)" > "$TMP/clone-args"
EOF
c5=$(commit 0.1.2 "release stub in tree")
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
tree "$c5" > "$PASS_TREES"
out=$(AUTOCUT_INSTALL="echo" sh "$TMP/driver/scripts/autocut.sh" run --repo "$repo" 2>&1)
clone_args=$(sed -n 1p "$TMP/clone-args" 2>/dev/null); clone_here=$(sed -n 2p "$TMP/clone-args" 2>/dev/null); clone_head=$(sed -n 3p "$TMP/clone-args" 2>/dev/null)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c5" ] \
	&& [ "$clone_args" = "--version 0.1.2 --source $c5 --no-install" ] && [ "$clone_head" = "$c5" ] \
	&& [ -n "$clone_here" ] && [ "$clone_here" != "$repo" ]; then ok; else bad "clone cut: $out / $clone_args / $clone_here / $clone_head"; fi

# 8c. A transient failure that left a draft (release-local says so) is resumed once, with --resume-from-draft and no source.
cat > "$TMP/release-flaky" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$TMP/flaky-args"
if [ "\$(wc -l < "$TMP/flaky-args" | tr -d ' ')" = 1 ]; then
	printf 'release-local: refused: attest-local run 1 ended: completed failure (draft v0.1.2 kept; fix and redispatch, never re-tag)\n' >&2
	exit 4
fi
EOF
rm -f "$TMP/flaky-args"
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-flaky" AUTOCUT_INSTALL="echo" sh "$AUTOCUT" run --repo "$repo" 2>&1)
if [ "$(field "$out" action)" = CUT ] && [ "$(wc -l < "$TMP/flaky-args" | tr -d ' ')" = 2 ] \
	&& [ "$(sed -n 1p "$TMP/flaky-args")" = "--version 0.1.2 --source $c5 --no-install" ] \
	&& [ "$(sed -n 2p "$TMP/flaky-args")" = "--resume-from-draft --version 0.1.2 --no-install" ]; then ok; else bad "resume once: $out / $(cat "$TMP/flaky-args" 2>/dev/null)"; fi

# 8d. Planted: a failure that kept no draft is never retried, and a second failure after a resume is FAILED, not a loop.
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/plain-args"\nprintf "release-local: refused: dirty tree\\n" >&2\nexit 4\n' "$TMP" > "$TMP/release-plain"
rm -f "$TMP/plain-args"
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-plain" AUTOCUT_INSTALL="echo" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 4 ] && [ "$(field "$out" action)" = FAILED ] && [ "$(wc -l < "$TMP/plain-args" | tr -d ' ')" = 1 ]; then ok; else bad "no retry without a kept draft: rc=$rc $out / $(cat "$TMP/plain-args" 2>/dev/null)"; fi
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/twice-args"\nprintf "release-local: refused: attest ended (draft v0.1.2 kept; fix and redispatch)\\n" >&2\nexit 4\n' "$TMP" > "$TMP/release-twice"
rm -f "$TMP/twice-args"
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-twice" AUTOCUT_INSTALL="echo" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 4 ] && [ "$(field "$out" action)" = FAILED ] && [ "$(wc -l < "$TMP/twice-args" | tr -d ' ')" = 2 ]; then ok; else bad "one resume only: rc=$rc $out / $(cat "$TMP/twice-args" 2>/dev/null)"; fi

# 8e. The default install path (no AUTOCUT_INSTALL seam) with a fake gh and a fake omp-kit on PATH and a private HOME.
# The fake omp-kit prints $FAKE_ENVELOPE for `update` and exits $FAKE_RC; `--version` prints $FAKE_VERSION.
mkdir -p "$TMP/fakebin" "$TMP/fakehome"
cat > "$TMP/fakebin/gh" <<'EOF'
#!/bin/sh
if [ "$1" = run ]; then exec "$(dirname -- "$0")/../ci-bin/gh" "$@"; fi
[ "$1 $2" = 'release download' ] || exit 92
dir=''
while [ $# -gt 0 ]; do [ "$1" = --dir ] && dir=$2; shift; done
[ -n "$dir" ] || exit 92
printf '{}\n' > "$dir/release-index.json"
printf 'archive-bytes\n' > "$dir/omp-kit-v0.1.2-darwin-arm64-none.tar.gz"
if [ "${FAKE_BAD_SUMS:-0}" = 1 ]; then printf '%064d  omp-kit-v0.1.2-darwin-arm64-none.tar.gz\n' 0 > "$dir/SHA256SUMS"
else (cd "$dir" && shasum -a 256 omp-kit-v0.1.2-darwin-arm64-none.tar.gz > SHA256SUMS); fi
EOF
cat > "$TMP/fakebin/omp-kit" <<'EOF'
#!/bin/sh
if [ "$1" = --version ]; then printf 'omp-kit %s\n' "$FAKE_VERSION"; exit 0; fi
printf 'update called\n' >> "$FAKE_CALLS"
cat "$FAKE_ENVELOPE"
exit "${FAKE_RC:-0}"
EOF
chmod +x "$TMP/fakebin/gh" "$TMP/fakebin/omp-kit"
envelope() { # POSTCHECK -> an update envelope for 0.1.2 with manifest findings
	printf '{"ok":false,"data":{"action":"UPDATED","overall":"FINDINGS","active_version":"0.1.2","matcher":"PASS","live":"PASS","postcheck":"%s"},"errors":[{"code":"MANIFEST_APPLY_FAILED","message":"service:cc: FLEET_ADAPTER_ABSENT: no fleet checkout"},{"code":"MANIFEST_APPLY_FAILED","message":"rules:rules: RULE_COLLISION"}]}\n' "$1" > "$TMP/envelope.json"
}
default_install() { # RC VERSION POSTCHECK [BAD_SUMS] -> output; leaves the calls file for the caller
	envelope "$3"
	rm -f "$TMP/update-calls"
	HOME="$TMP/fakehome" PATH="$TMP/fakebin:$PATH" FAKE_ENVELOPE="$TMP/envelope.json" FAKE_CALLS="$TMP/update-calls" FAKE_RC="$1" FAKE_VERSION="$2" FAKE_BAD_SUMS="${4:-0}" \
		AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" sh "$AUTOCUT" run --repo "$repo" 2>&1
}
# an update that exits 1 with the release active and every judge PASS is an installed release with named findings
out=$(default_install 1 0.1.2 PASS)
if [ "$(field "$out" action)" = CUT ] && printf '%s' "$out" | grep -q 'INSTALLED_WITH_FINDINGS' && printf '%s' "$out" | grep -q 'FLEET_ADAPTER_ABSENT' && printf '%s' "$out" | grep -q 'RULE_COLLISION' && [ "$(jq -r .data.action "$repo/.git/omp-kit/autocut-update-0.1.2.json")" = UPDATED ]; then ok; else bad "installed with findings: $out"; fi
# the same exit with a failed postcheck, or with another version active, is a refusal
out=$(default_install 1 0.1.2 FAIL); rc=$?
if [ "$rc" = 4 ] && ! printf '%s' "$out" | grep -q '"action":"CUT"' && grep -q 'postcheck=FAIL' "$repo/.git/omp-kit/autocut.log" && [ "$(jq -r .data.postcheck "$repo/.git/omp-kit/autocut-update-0.1.2.json")" = FAIL ]; then ok; else bad "failed postcheck must refuse, log its evidence and keep the envelope: rc=$rc $out"; fi
out=$(default_install 1 0.0.9 PASS); rc=$?
if [ "$rc" = 4 ] && ! printf '%s' "$out" | grep -q '"action":"CUT"'; then ok; else bad "other active version must refuse: rc=$rc $out"; fi
# a clean exit is a plain CUT with no findings decision
out=$(default_install 0 0.1.2 PASS)
if [ "$(field "$out" action)" = CUT ] && ! printf '%s' "$out" | grep -q 'INSTALLED_WITH_FINDINGS'; then ok; else bad "clean install: $out"; fi
# assets that do not match SHA256SUMS never reach the updater
out=$(default_install 0 0.1.2 PASS 1); rc=$?
if [ "$rc" = 4 ] && [ ! -e "$TMP/update-calls" ]; then ok; else bad "bad checksums must stop before update: rc=$rc $(cat "$TMP/update-calls" 2>/dev/null) $out"; fi

# 8f. An advance which refuses still leaves a successful verified-tag install.
# The worker's failure is a separate durable decision; a refused cut starts neither lane.
cat > "$TMP/advance-stub" <<'SH'
#!/bin/sh
[ "$*" = "--advance-only --fresh-main --version 0.1.2" ] || exit 99
printf 'attempted\n' > "$TMPDIR/../advance-started"
echo "fixture advance refused" >&2
exit 4
SH
cat > "$TMP/install-record" <<EOF
#!/bin/sh
printf '%s\n' "\$1" > "$TMP/installed-version"
printf '%s\n' "\$1"
EOF
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_ADVANCE="sh $TMP/advance-stub" AUTOCUT_INSTALL="sh $TMP/install-record" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = CUT ] && [ "$(cat "$TMP/installed-version")" = 0.1.2 ] \
	&& printf '%s' "$out" | grep -q 'fixture advance refused' \
	&& tail -n 1 "$repo/.git/omp-kit/autocut.log" | jq -e --arg sha "$c5" '.action == "ADVANCE_FAILED" and .source == $sha and .version == "0.1.2"' >/dev/null; then ok; else bad "advance failure must not fail install: rc=$rc $out"; fi
rm -f "$TMP/advance-started" "$TMP/installed-version"
out=$(AUTOCUT_RELEASE_LOCAL="sh $TMP/release-plain" AUTOCUT_ADVANCE="sh $TMP/advance-stub" AUTOCUT_INSTALL="sh $TMP/install-record" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 4 ] && [ "$(field "$out" action)" = FAILED ] && [ ! -e "$TMP/advance-started" ] \
	&& [ ! -e "$TMP/installed-version" ]; then ok; else bad "no publish means no advance or install: rc=$rc $out"; fi

# 8g. AUTOCUTRECONCILE1: an update left PARTIAL by fleet writes under the kit state root (and nothing else) is reconciled by the run;
# a failed stage, a failure outside the state root, or a missing receipt id is never reconciled.
cat > "$TMP/fakebin/omp-kit" <<'EOF'
#!/bin/sh
if [ "$1" = --version ]; then printf 'omp-kit %s\n' "$FAKE_VERSION"; exit 0; fi
case "$*" in
	*--reconcile*) printf 'reconcile %s\n' "$*" >> "$FAKE_CALLS"; printf '{"ok":true,"data":{"action":"RECONCILED"}}\n'; exit "${FAKE_RECONCILE_RC:-0}" ;;
esac
printf 'update called\n' >> "$FAKE_CALLS"
cat "$FAKE_ENVELOPE"
exit "${FAKE_RC:-0}"
EOF
chmod +x "$TMP/fakebin/omp-kit"
partial_envelope() { # FAILURE_JSON_ARRAY FAILED_STAGES_JSON_ARRAY RECEIPT -> a PARTIAL envelope for 0.1.2
	printf '{"ok":false,"data":{"action":"PARTIAL","overall":"FAIL","active_version":"0.1.2","matcher":"PASS","live":"PASS","postcheck":"FAIL","receipt_id":"%s","postcheck_detail":{"failed_stages":%s,"failures":%s}},"errors":[{"code":"KIT_POSTCHECK_FAILED","message":"x"}]}\n' "$3" "$2" "$1" > "$TMP/envelope.json"
}
partial_install() { # -> output; uses $TMP/envelope.json
	rm -f "$TMP/update-calls"
	HOME="$TMP/fakehome" PATH="$TMP/fakebin:$PATH" FAKE_ENVELOPE="$TMP/envelope.json" FAKE_CALLS="$TMP/update-calls" FAKE_RC=1 FAKE_VERSION=0.1.2 \
		AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" sh "$AUTOCUT" run --repo "$repo" 2>&1
}
RCPT=95d0b12e-0fed-4076-a194-67256f795829
partial_envelope '["Operator file changed during isolated test: ~/.local/state/omp-kit/pregrade/evidence/x","Operator file changed during isolated test: ~/.local/state/omp-kit/pregrade/x.json"]' '[]' "$RCPT"
out=$(partial_install)
if [ "$(field "$out" action)" = CUT ] && printf '%s' "$out" | grep -q INSTALLED_RECONCILED && grep -q "reconcile update --reconcile $RCPT --yes --json" "$TMP/update-calls"; then ok; else bad "fleet-write PARTIAL is reconciled: $out / $(cat "$TMP/update-calls" 2>/dev/null)"; fi
partial_envelope '["Operator file changed during isolated test: ~/.agents/rules/mine.md"]' '[]' "$RCPT"
out=$(partial_install); rc=$?
if [ "$rc" = 4 ] && ! grep -q reconcile "$TMP/update-calls"; then ok; else bad "a failure outside the state root must not be reconciled: rc=$rc $out"; fi
partial_envelope '["Operator file changed during isolated test: ~/.local/state/omp-kit/pregrade/x.json"]' '["cli-crosscheck"]' "$RCPT"
out=$(partial_install); rc=$?
if [ "$rc" = 4 ] && ! grep -q reconcile "$TMP/update-calls"; then ok; else bad "a failed stage must not be reconciled: rc=$rc $out"; fi
partial_envelope '["Operator file changed during isolated test: ~/.local/state/omp-kit/pregrade/x.json","Planted negative control was not named RED"]' '[]' "$RCPT"
out=$(partial_install); rc=$?
if [ "$rc" = 4 ] && ! grep -q reconcile "$TMP/update-calls"; then ok; else bad "one non-fleet failure among fleet ones must not be reconciled: rc=$rc $out"; fi
partial_envelope '["Operator file changed during isolated test: ~/.local/state/omp-kit/pregrade/x.json"]' '[]' "not-a-receipt"
out=$(partial_install); rc=$?
if [ "$rc" = 4 ] && ! grep -q reconcile "$TMP/update-calls"; then ok; else bad "no valid receipt id must not be reconciled: rc=$rc $out"; fi

# 8h. AUTOCUTRESUME1 (ompkit-sx22n): a draft an earlier run kept (v0.2.9, tagged on a main commit that states 0.2.9) is
# resumed by a later run, at most once an hour, and every attempt is logged with what failed. No tree has a PASS here:
# a resume needs no fresh candidate, and a run that cannot resume can only wait behind the tagged commit. The other two
# drafts must never be resumed: v0.3.0 is tagged on a commit that is not on main, v0.0.9 is older than the release.
c9=$(commit 0.2.9 "prepare 0.2.9")
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
git -C "$repo" tag v0.2.9 "$c9"
side=$(git -C "$repo" commit-tree -p "$c9" -m "never landed" "$(tree "$c9")")
git -C "$repo" tag v0.3.0 "$side"
git -C "$repo" tag v0.0.9 "$base"
draft_releases() { # TAG... -> the published v0.1.0 plus one draft row per tag
	rows='{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}'
	for tag in "$@"; do rows="$rows,{\"tag_name\":\"$tag\",\"draft\":true,\"prerelease\":false,\"published_at\":null}"; done
	printf '[[%s]]\n' "$rows" > "$TMP/releases.json"
}
draft_releases v0.0.9 v0.2.9 v0.3.0
: > "$PASS_TREES"
mkdir -p "$TMP/clock2"
cat > "$TMP/clock2/date" <<EOF
#!/bin/sh
now=\$(cat "$TMP/clock2/now")
case "\$*" in
	'-u +%Y-%m-%d') printf '%s\n' "\${now%T*}" ;;
	'-u +%Y-%m-%dT%H:%M:%SZ') printf '%s\n' "\$now" ;;
	'+%s') jq -nr --arg t "\$now" '\$t | fromdateiso8601' ;;
	*) exec /bin/date "\$@" ;;
esac
EOF
chmod +x "$TMP/clock2/date"
at() { printf '%s\n' "$1" > "$TMP/clock2/now"; }
# The release stub records its arguments; while $TMP/resume-fail exists it fails like the 502 that kept v0.2.174 a draft,
# with a long last line and a trailing blank one.
cat > "$TMP/resume-stub" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$TMP/resume-args"
[ -e "$TMP/resume-fail" ] || exit 0
printf 'release-local: stage attest\n' >&2
printf 'release-local: refused: gh: Server Error (HTTP 502) %0400d\n\n' 0 >&2
exit 4
EOF
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/resume-advance"\n' "$TMP" > "$TMP/advance-record"
resume_run() { # MODE [ARG...] -> output, under the 8h clock
	rm -f "$TMP/resume-args" "$TMP/resume-advance" "$TMP/installed-version"
	PATH="$TMP/clock2:$PATH" AUTOCUT_RELEASE_LOCAL="sh $TMP/resume-stub" AUTOCUT_ADVANCE="sh $TMP/advance-record" \
		AUTOCUT_INSTALL="sh $TMP/install-record" "$CLOCK_SH" "$AUTOCUT" "$@" --repo "$repo" 2>&1
}
nothing_called() { [ ! -e "$TMP/resume-args" ] && [ ! -e "$TMP/resume-advance" ] && [ ! -e "$TMP/installed-version" ]; }
draft_rows() { jq -Rr 'fromjson? | select(.version == "0.2.9" and .mode == "run") | .action' "$repo/.git/omp-kit/autocut.log" | tr '\n' ' '; }
RESUME_ARGS="--resume-from-draft --version 0.2.9 --no-install"
at 2031-01-01T12:00:00Z
out=$(resume_run plan)
if [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c9" ] && [ "$(field "$out" version)" = 0.2.9 ] \
	&& field "$out" reason | grep -q 'planned: resume draft' && nothing_called; then ok; else bad "plan reports the kept draft: $out"; fi
out=$(resume_run run --dry-run)
if [ "$(field "$out" action)" = WAIT ] && nothing_called && [ -z "$(draft_rows)" ]; then ok; else bad "a dry run never resumes: $out"; fi
# no RESUMING row yet: the draft is resumed without a source, installed and advanced like a fresh cut
out=$(resume_run run); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = CUT ] && [ "$(field "$out" source)" = "$c9" ] && [ "$(field "$out" version)" = 0.2.9 ] \
	&& [ "$(cat "$TMP/resume-args" 2>/dev/null)" = "$RESUME_ARGS" ] && [ "$(cat "$TMP/installed-version" 2>/dev/null)" = 0.2.9 ] \
	&& [ "$(cat "$TMP/resume-advance" 2>/dev/null)" = "--advance-only --fresh-main --version 0.2.9" ] \
	&& [ "$(draft_rows)" = "RESUMING CUT ADVANCE_OK " ]; then ok; else bad "kept draft is resumed and installed: rc=$rc $out / $(cat "$TMP/resume-args" 2>/dev/null) / $(draft_rows)"; fi
# a RESUMING row 10 minutes old, and one a second short of the hour: WAIT, nothing called
for clock in 2031-01-01T12:10:00Z 2031-01-01T12:59:59Z; do
	at "$clock"
	out=$(resume_run run); rc=$?
	if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(field "$out" version)" = 0.2.9 ] && nothing_called; then ok; else bad "resume within the hour must wait ($clock): rc=$rc $out"; fi
done
out=$(resume_run plan)
if [ "$(field "$out" action)" = WAIT ] && [ "$(field "$out" version)" = 0.2.9 ]; then ok; else bad "plan within the hour reports the wait: $out"; fi
# the hour has passed and the resume fails: FAILED names the last non-empty error line (capped), exit 4, nothing installed
touch "$TMP/resume-fail"
at 2031-01-01T13:00:00Z
out=$(resume_run run); rc=$?
reason=$(field "$out" reason)
if [ "$rc" = 4 ] && [ "$(field "$out" action)" = FAILED ] && [ "$(field "$out" version)" = 0.2.9 ] \
	&& printf '%s' "$reason" | grep -q 'release-local: refused: gh: Server Error (HTTP 502) 0' && ! printf '%s' "$reason" | grep -q '0\{290\}' \
	&& [ "$(cat "$TMP/resume-args" 2>/dev/null)" = "$RESUME_ARGS" ] && [ ! -e "$TMP/installed-version" ] && [ ! -e "$TMP/resume-advance" ] \
	&& [ "$(draft_rows)" = "RESUMING CUT ADVANCE_OK WAIT WAIT RESUMING FAILED " ]; then ok; else bad "failed resume is logged with its last error line: rc=$rc $out / $(draft_rows)"; fi
# a run within the hour of that failed attempt waits; it does not retry
at 2031-01-01T13:30:00Z
out=$(resume_run run); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(field "$out" version)" = 0.2.9 ] && nothing_called; then ok; else bad "run within the hour of a failed resume must wait: rc=$rc $out"; fi
# a draft off main and a draft older than the release are never resumed, however old the last attempt
rm -f "$TMP/resume-fail"
draft_releases v0.0.9 v0.3.0
at 2031-01-02T13:30:00Z
out=$(resume_run run); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(field "$out" version)" = null ] && nothing_called \
	&& [ -z "$(jq -Rr 'fromjson? | select(.version == "0.3.0" or .version == "0.0.9") | .action' "$repo/.git/omp-kit/autocut.log")" ]; then ok; else bad "drafts off main or older than the release are not resumed: rc=$rc $out"; fi
releases "2026-01-01T00:00:00Z"

# 9. Every decision is logged.
if [ "$(wc -l < "$repo/.git/omp-kit/autocut.log" | tr -d ' ')" -ge 9 ]; then ok; else bad "autocut.log has $(wc -l < "$repo/.git/omp-kit/autocut.log") lines"; fi

printf 'autocut: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
