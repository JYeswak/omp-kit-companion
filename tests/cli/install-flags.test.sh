#!/bin/sh
# install-flags.test.sh — INSTALLFLAG1 contract (ompkit-t7cn7.9).
# Every scripts/install-*.sh refuses an argument it does not know (usage line
# on stderr, exit 2, nothing written), and install-pre-push-gate.sh offers a
# read-only --check matching install-commit-msg-bead.sh (exit 3 with STALE or
# MISSING lines when the installed member differs, exit 0 when fresh, no
# writes). Fixture repos are disposable: nothing here touches the live
# checkout's hooks (the installers resolve their own checkout as ROOT).
set -u
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"
SCRIPTS=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)
# Owned fixture root, removed on exit and on HUP/INT/TERM (kitlib, J-2026-10-22-06).
# shellcheck source=scripts/kitlib-tmp.sh
. "$SCRIPTS/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT="$SCRIPTS/../var/agent-tmp"
kitlib_tmp TMP install-flags-test || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1

pass=0
fail=0
ok() {
	if [ "$1" = "$2" ]; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: got %s want %s\n' "$3" "$1" "$2"; fi
}
ok_grep() {
	if grep -q "$2" "$1"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: %s not found in %s\n' "$3" "$2" "$1"; fi
}
snapshot() {
	# $1 = dir; stable byte-identity listing for "writes nothing" assertions.
	(cd "$1" && find . -type f -exec cksum {} + | sort)
}

new_repo() {
	dir="$TMP/$1"
	mkdir -p "$dir"
	git -C "$dir" init -q 2>/dev/null
	printf '%s' "$dir"
}

# --- fixture: repo with a populated hooks tree the installers must not touch.
R=$(new_repo refusing)
mkdir -p "$R/.git/hooks/hooks.d/pre-push" "$R/.git/hooks/hooks.d/pre-commit"
printf '#!/bin/sh\nexit 0\n' > "$R/.git/hooks/pre-push"
printf '#!/bin/sh\nexit 0\n' > "$R/.git/hooks/pre-commit"
printf 'dummy\n' > "$R/.git/hooks/hooks.d/pre-push/00-dummy"
chmod +x "$R/.git/hooks/pre-push" "$R/.git/hooks/pre-commit"
BEFORE=$(snapshot "$R")

# 1. every installer refuses an unknown flag with a usage line and exit 2.
n=0
for script in install-pre-push-gate install-commit-msg-bead install-extensions install-agent-trailer-hook install-pre-commit-storage-root-gate install-sync-check; do
	n=$((n + 1))
	out="$TMP/refuse-$n.log"
	if sh "$SCRIPTS/$script.sh" --bogus-xyz >"$out" 2>&1; then rc=0; else rc=$?; fi
	ok "$rc" "2" "$script-unknown-rc"
	ok_grep "$out" "Usage:" "$script-unknown-usage"
	ok_grep "$out" "unknown argument" "$script-unknown-names-flag"
done
ok "$(snapshot "$R")" "$BEFORE" "refusals-write-nothing"

# 2. refusals precede repo checks: no-repo cwd still gets usage + exit 2.
mkdir -p "$TMP/norepo"
for script in install-pre-push-gate install-agent-trailer-hook install-pre-commit-storage-root-gate; do
	out="$TMP/norepo-$script.log"
	if (CDPATH='' cd -- "$TMP/norepo" && sh "$SCRIPTS/$script.sh" --bogus-xyz >"$out" 2>&1); then rc=0; else rc=$?; fi
	ok "$rc" "2" "$script-norepo-rc"
	ok_grep "$out" "Usage:" "$script-norepo-usage"
done

# 3. extra positionals are refused, not silently ignored.
if sh "$SCRIPTS/install-commit-msg-bead.sh" "$R" "$R" >"$TMP/extra1.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "commit-msg-bead-extra-positional-rc"
ok_grep "$TMP/extra1.log" "Usage:" "commit-msg-bead-extra-positional-usage"
if sh "$SCRIPTS/install-sync-check.sh" "$R" "$R" >"$TMP/extra2.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "sync-check-extra-positional-rc"
ok_grep "$TMP/extra2.log" "Usage:" "sync-check-extra-positional-usage"
if sh "$SCRIPTS/install-extensions.sh" --dry-run --bogus >"$TMP/extra3.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "extensions-second-arg-rc"
ok_grep "$TMP/extra3.log" "Usage:" "extensions-second-arg-usage"
if sh "$SCRIPTS/install-pre-push-gate.sh" "$R" >"$TMP/extra4.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "pre-push-install-positional-rc"
ok_grep "$TMP/extra4.log" "Usage:" "pre-push-install-positional-usage"
ok "$(snapshot "$R")" "$BEFORE" "extra-positionals-write-nothing"

# 3b. PREPUSHMODULE1 source pre-flight: an installer whose own scripts dir lacks
# pysafe.py refuses before writing anything.
P=$(new_repo sourcemissing)
mkdir -p "$P/scripts" "$P/.git/hooks/hooks.d/pre-push" "$P/.git/hooks/hooks.d/pre-commit"
for hook in pre-commit pre-push; do printf '#!/bin/sh\n# hooks.d %s\nexit 0\n' "$hook" > "$P/.git/hooks/$hook"; chmod +x "$P/.git/hooks/$hook"; done
cp "$SCRIPTS/install-pre-push-gate.sh" "$SCRIPTS/pre-push-gate.sh" "$SCRIPTS/check-staged-board-reservations.sh" "$P/scripts/"
P_BEFORE=$(snapshot "$P")
if sh "$P/scripts/install-pre-push-gate.sh" >"$TMP/source-missing.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "source-missing-pysafe-refused"
ok_grep "$TMP/source-missing.log" "REFUSED missing source member: .*pysafe.py" "source-missing-names-pysafe"
ok "$(snapshot "$P")" "$P_BEFORE" "source-missing-writes-nothing"

# 4. pre-push --check: MISSING member reports and exits 3, writes nothing.
C=$(new_repo checkmissing)
mkdir -p "$C/.git/hooks/hooks.d/pre-push"
printf 'dummy\n' > "$C/.git/hooks/hooks.d/pre-push/00-dummy"
C_BEFORE=$(snapshot "$C")
if sh "$SCRIPTS/install-pre-push-gate.sh" --check "$C" >"$TMP/check-missing.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "3" "check-missing-rc"
ok_grep "$TMP/check-missing.log" "MISSING installed member: .*40-omp-kit-fresh-gate" "check-missing-names-fresh-gate"
ok_grep "$TMP/check-missing.log" "MISSING installed member: .*50-omp-kit-board-reservations" "check-missing-names-board-member"
ok "$(snapshot "$C")" "$C_BEFORE" "check-missing-writes-nothing"

# 5. pre-push --check: FRESH member exits 0 with the fresh line, writes nothing.
F=$(new_repo checkfresh)
mkdir -p "$F/.git/hooks/hooks.d/pre-push"
printf 'dummy\n' > "$F/.git/hooks/hooks.d/pre-push/00-dummy"
cp "$SCRIPTS/pre-push-gate.sh" "$F/.git/hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
for helper in pysafe.py release-preflight.sh; do
	cp "$SCRIPTS/$helper" "$F/.git/hooks/hooks.d/pre-push/$helper"
	chmod -x "$F/.git/hooks/hooks.d/pre-push/$helper"
done
mkdir -p "$F/.git/hooks/hooks.d/pre-commit"
cp "$SCRIPTS/check-staged-board-reservations.sh" "$F/.git/hooks/hooks.d/pre-commit/50-omp-kit-board-reservations"
F_BEFORE=$(snapshot "$F")
if sh "$SCRIPTS/install-pre-push-gate.sh" --check "$F" >"$TMP/check-fresh.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "check-fresh-rc"
ok_grep "$TMP/check-fresh.log" "hooks fresh" "check-fresh-names-fresh"
ok "$(snapshot "$F")" "$F_BEFORE" "check-fresh-writes-nothing"

# 6. pre-push --check: STALE member exits 3 naming the drift, writes nothing.
printf '# stale-marker\n' >> "$F/.git/hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
F_STALE_BEFORE=$(snapshot "$F")
if sh "$SCRIPTS/install-pre-push-gate.sh" --check "$F" >"$TMP/check-stale.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "3" "check-stale-rc"
ok_grep "$TMP/check-stale.log" "STALE installed member" "check-stale-names-member"
ok_grep "$TMP/check-stale.log" "differs from" "check-stale-names-source"
ok "$(snapshot "$F")" "$F_STALE_BEFORE" "check-stale-writes-nothing"

# 7. pre-push --check against a non-repo refuses without writing.
# GIT_CEILING_DIRECTORIES stops upward discovery into the enclosing checkout,
# so the target really is a non-repo.
if GIT_CEILING_DIRECTORIES="$TMP" sh "$SCRIPTS/install-pre-push-gate.sh" --check "$TMP/norepo" >"$TMP/check-norepo.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "check-norepo-rc"

# 8. BOARDHOOK1 (ompkit-tnqyr.3): install puts 50-omp-kit-board-reservations in pre-commit, never runs `am`, and moves
# the Agent Mail plugins (and the storage-root bootstrap that served them) into var/agent-tmp/hook-backups. The fixture
# is a disposable kit copy (the installer resolves its own checkout as ROOT) with a PATH `am` that records any call.
K=$(new_repo bk)
mkdir -p "$K/scripts" "$K/.git/hooks/hooks.d/pre-commit" "$K/.git/hooks/hooks.d/pre-push" "$TMP/bin"
cp "$SCRIPTS/install-pre-push-gate.sh" "$SCRIPTS/pre-push-gate.sh" "$SCRIPTS/check-staged-board-reservations.sh" "$SCRIPTS/pysafe.py" "$SCRIPTS/release-preflight.sh" "$K/scripts/"
for hook in pre-commit pre-push; do printf '#!/bin/sh\n# hooks.d %s\nexit 0\n' "$hook" > "$K/.git/hooks/$hook"; chmod +x "$K/.git/hooks/$hook"; done
for old in pre-commit/50-agent-mail.py pre-push/50-agent-mail.py pre-commit/10-omp-kit-storage-root; do printf 'old\n' > "$K/.git/hooks/hooks.d/$old"; done
printf '#!/bin/sh\nprintf called >> "%s/am-called"\nexit 0\n' "$TMP" > "$TMP/bin/am"; chmod +x "$TMP/bin/am"
if PATH="$TMP/bin:$PATH" sh "$K/scripts/install-pre-push-gate.sh" >"$TMP/boardhook.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "boardhook-install-rc"
ok "$([ -f "$K/.git/hooks/hooks.d/pre-commit/50-omp-kit-board-reservations" ] && echo yes || echo no)" "yes" "boardhook-member-installed"
ok "$([ -e "$K/.git/hooks/hooks.d/pre-commit/50-agent-mail.py" ] && echo present || echo absent)" "absent" "boardhook-no-agent-mail-precommit"
ok "$([ -e "$K/.git/hooks/hooks.d/pre-push/50-agent-mail.py" ] && echo present || echo absent)" "absent" "boardhook-no-agent-mail-prepush"
ok "$(find "$K/var/agent-tmp/hook-backups" -type f | wc -l | tr -d ' ')" "3" "boardhook-old-members-backed-up-not-deleted"
ok "$([ -e "$TMP/am-called" ] && echo called || echo never)" "never" "boardhook-installer-never-runs-am"
# PREPUSHMODULE1 (ompkit-80kzx): the installed hook directory carries the module the gate
# imports, the check passes on the installed checkout, and a planted install without the
# module is refused at check instead of discovered at push.
ok "$([ -f "$K/.git/hooks/hooks.d/pre-push/pysafe.py" ] && echo yes || echo no)" "yes" "boardhook-pysafe-member-installed"
if sh "$K/scripts/install-pre-push-gate.sh" --check "$K" >"$TMP/pysafe-check.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "installed-check-rc"
mv "$K/.git/hooks/hooks.d/pre-push/pysafe.py" "$TMP/pysafe.saved"
if sh "$K/scripts/install-pre-push-gate.sh" --check "$K" >"$TMP/pysafe-missing.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "3" "planted-missing-pysafe-refused"
ok_grep "$TMP/pysafe-missing.log" "MISSING installed member: .*hooks.d/pre-push/pysafe.py" "planted-missing-pysafe-named"
mv "$TMP/pysafe.saved" "$K/.git/hooks/hooks.d/pre-push/pysafe.py"
mv "$K/.git/hooks/hooks.d/pre-push/release-preflight.sh" "$TMP/release-preflight.saved"
if sh "$K/scripts/install-pre-push-gate.sh" --check "$K" >"$TMP/preflight-missing.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "3" "planted-missing-hosted-checker-refused"
ok_grep "$TMP/preflight-missing.log" "MISSING installed member: .*hooks.d/pre-push/release-preflight.sh" "planted-missing-hosted-checker-named"
mv "$TMP/release-preflight.saved" "$K/.git/hooks/hooks.d/pre-push/release-preflight.sh"

# 9. A non-kit repo's own pre-push hook stays intact, and uncommitted kit
# scripts cannot make the archive gate installable. The parent witness runs
# this same fixture with the first parent's installer.
FOREIGN_INSTALLER=${PLANT_INSTALLER:-"$SCRIPTS/install-pre-push-gate.sh"}
X=$(new_repo foreign)
git -C "$X" config core.hooksPath .githooks
mkdir -p "$X/.githooks" "$X/scripts"
cp -p "$K/.git/hooks/pre-commit" "$X/.githooks/pre-commit"
cp -p "$R/.git/hooks/pre-push" "$X/.githooks/pre-push"
for dep in fresh-gate.sh fresh-gate-phase-log.sh regexploit-gate.py suite-metrics.py pysafe.py; do cp "$SCRIPTS/$dep" "$X/scripts/$dep"; done
if sh "$FOREIGN_INSTALLER" --install "$X" >"$TMP/foreign.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "foreign-install-rc"
ok_grep "$TMP/foreign.log" "SKIP 40-omp-kit-fresh-gate: missing from target HEAD: scripts/fresh-gate.sh, scripts/fresh-gate-phase-log.sh, scripts/regexploit-gate.py, scripts/suite-metrics.py, scripts/pysafe.py" "foreign-install-skip-with-reason"
if sh "$FOREIGN_INSTALLER" --check-compatible "$X" >"$TMP/foreign-check.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "foreign-install-passes-compatible-check"
ok_grep "$TMP/foreign-check.log" "SKIP 40-omp-kit-fresh-gate" "foreign-check-names-skip"
if [ ! -e "$X/.githooks/hooks.d/pre-push/40-omp-kit-fresh-gate" ] &&
	[ -x "$X/.githooks/hooks.d/pre-commit/50-omp-kit-board-reservations" ] &&
	cmp -s "$X/.githooks/pre-commit" "$K/.git/hooks/pre-commit" &&
	cmp -s "$X/.githooks/pre-push" "$R/.git/hooks/pre-push"; then rc=0; else rc=1; fi
ok "$rc" "0" "foreign-install-only-board-member-existing-hooks-intact"

if sh "$FOREIGN_INSTALLER" --install "$R" >"$TMP/foreign-bespoke.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "2" "foreign-install-refuses-bespoke"
ok_grep "$TMP/foreign-bespoke.log" "refusing to replace an existing non-chain pre-commit hook" "foreign-install-names-bespoke"
ok "$(snapshot "$R")" "$BEFORE" "foreign-install-bespoke-writes-nothing"

# Commit the same dependencies: the compatible installer now installs both.
git -C "$X" add -- scripts &&
	git -C "$X" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm dependencies ||
	exit 1
cp -p "$K/.git/hooks/pre-push" "$X/.githooks/pre-push"
if sh "$FOREIGN_INSTALLER" --install "$X" >"$TMP/foreign-ready.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "foreign-install-with-committed-dependencies"
if sh "$FOREIGN_INSTALLER" --check-compatible "$X" >"$TMP/foreign-ready-check.log" 2>&1; then rc=0; else rc=$?; fi
ok "$rc" "0" "foreign-install-with-dependencies-passes-check"
ok_grep "$TMP/foreign-ready-check.log" "compatible member fresh: .*40-omp-kit-fresh-gate" "foreign-check-names-fresh-gate"
ok_grep "$TMP/foreign-ready-check.log" "compatible member fresh: .*50-omp-kit-board-reservations" "foreign-check-names-board-member"

printf 'install-flags: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]
