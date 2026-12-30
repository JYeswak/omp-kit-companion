#!/bin/sh
# Install the archive-based fresh gate and the Board reservation member into the repo's hooks.d chains.
# Default install targets the kit checkout. Explicit foreign modes install or
# check only compatible kit members, leaving a foreign repo's own gate intact.
set -eu
usage() {
	echo "Usage: install-pre-push-gate.sh [--check [REPO] | --install REPO | --check-compatible REPO]" >&2
}
MODE=""
POS=""
while [ $# -gt 0 ]; do
	case "$1" in
		--check|--install|--check-compatible)
			[ -z "$MODE" ] || { printf 'install-pre-push-gate: conflicting modes: --%s and %s\n' "$MODE" "$1" >&2; usage; exit 2; }
			MODE=${1#--}; shift ;;
		--*) printf 'install-pre-push-gate: unknown argument: %s\n' "$1" >&2; usage; exit 2 ;;
		*) if [ -n "$POS" ]; then printf 'install-pre-push-gate: unexpected argument: %s\n' "$1" >&2; usage; exit 2; fi; POS=$1; shift ;;
	esac
done
ROOT=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
case "$MODE:$POS" in
	:?*) printf 'install-pre-push-gate: unexpected argument: %s\n' "$POS" >&2; usage; exit 2 ;;
	install:|check-compatible:) printf 'install-pre-push-gate: --%s requires REPO\n' "$MODE" >&2; usage; exit 2 ;;
esac
TARGET=${POS:-$ROOT}
TARGET=$(CDPATH='' cd -- "$TARGET" && pwd -P) || { printf 'install-pre-push-gate: cannot enter %s\n' "${POS:-$TARGET}" >&2; exit 2; }
TOP=$(git -C "$TARGET" rev-parse --show-toplevel) || { printf 'install-pre-push-gate: %s is not a git repo\n' "$TARGET" >&2; exit 2; }
[ "$TOP" = "$TARGET" ] || { printf 'install-pre-push-gate: expected repository root: %s\n' "$TOP" >&2; exit 2; }
HOOKS=$(git -C "$TARGET" rev-parse --git-path hooks) || exit 2
case "$HOOKS" in
	/*) ;;
	*) HOOKS="$TARGET/$HOOKS" ;;
esac
DEST="$HOOKS/hooks.d/pre-push/40-omp-kit-fresh-gate"
PUSH_ENTRY="$HOOKS/pre-push"
INTEGRATE_ENTRY="$HOOKS/pre-push.integrate"
SAVE_TMP_LIB="$HOOKS/pre-push-save-kitlib-tmp"
PYSAFE="$HOOKS/hooks.d/pre-push/pysafe.py"
RELEASE_PREFLIGHT="$HOOKS/hooks.d/pre-push/release-preflight.sh"
BOARD_MEMBER="$HOOKS/hooks.d/pre-commit/50-omp-kit-board-reservations"
BACKUP="$TARGET/var/agent-tmp/hook-backups"
# The archive gate runs these from the target's committed tree.
missing=""
for dependency in scripts/fresh-gate.sh scripts/regexploit-gate.py scripts/suite-metrics.py scripts/pysafe.py; do
	if [ "$(git -C "$TARGET" cat-file -t "HEAD:$dependency" 2>/dev/null)" != blob ]; then
		missing="${missing}${missing:+, }$dependency"
	fi
done
case "$MODE" in
	install|check-compatible)
		if [ -n "$missing" ]; then
			if [ -e "$DEST" ] || [ -L "$DEST" ]; then
				printf 'install-pre-push-gate: REFUSED incompatible installed member %s: missing from target HEAD: %s; have the repo owner remove it\n' "$DEST" "$missing" >&2
				exit 3
			fi
			printf 'install-pre-push-gate: SKIP 40-omp-kit-fresh-gate: missing from target HEAD: %s\n' "$missing"
		fi
		;;
esac
# Verify every member this install would write exists in the source tree before anything is
# written. An installer that produces a checkout whose installed gate cannot import its module
# is worse than no installer.
if [ "$MODE" != check ] && [ "$MODE" != check-compatible ]; then
	set -- check-staged-board-reservations.sh
	[ -n "$missing" ] || set -- "$@" pre-push-gate.sh pysafe.py release-preflight.sh
	for member do
		source="$ROOT/scripts/$member"
		if [ ! -f "$source" ] || [ -L "$source" ]; then
			printf 'install-pre-push-gate: REFUSED missing source member: %s\n' "$source" >&2
			exit 2
		fi
	done
fi

# Retire only the explicitly marked block from the legacy bootstrap installer.
# Inspect both runners before writing either: a malformed second runner must
# not leave a half-migrated chain or move away the member it still calls.
storage_bootstraps() {
	found=0
	for phase in pre-commit pre-push; do
		runner="$HOOKS/$phase"
		[ -f "$runner" ] || continue
		if grep -qE 'omp-kit agent-mail storage-root bootstrap|10-omp-kit-storage-root' "$runner"; then
			found=1
		fi
	done
	[ "$found" = 1 ] || return 0
	python3 -B - "$1" "$HOOKS" "$BACKUP" <<'PY'
import os
from pathlib import Path
import stat
import sys
import time

mode, hooks_path, backup_path = sys.argv[1:]
checking = mode == "check"
hooks, backups = Path(hooks_path), Path(backup_path)
begin = b"# omp-kit agent-mail storage-root bootstrap begin"
end = b"# omp-kit agent-mail storage-root bootstrap end"
retired = "10-omp-kit-storage-root"
limit = 1024 * 1024
changes, problems = [], []
for phase in ("pre-commit", "pre-push"):
    runner = hooks / phase
    if not runner.is_file():
        continue
    member = hooks / "hooks.d" / phase / retired
    try:
        with runner.open("rb") as source:
            original = source.read(limit + 1)
        if len(original) > limit:
            raise ValueError("chain runner exceeds 1 MiB")
        if begin not in original and end not in original and retired.encode() not in original:
            continue
        lines = original.splitlines(keepends=True)
        markers = [(index, line.rstrip(b"\r\n")) for index, line in enumerate(lines)
                   if line.rstrip(b"\r\n") in (begin, end)]
        if [marker for _, marker in markers] != [begin, end]:
            raise ValueError("incomplete or duplicate storage-root bootstrap markers")
        (first, _), (last, _) = markers
        if (f"# mcp-agent-mail chain-runner ({phase})".encode() not in original
                or retired.encode() not in b"".join(lines[first + 1:last])):
            raise ValueError("unrecognized storage-root bootstrap")
        updated = b"".join(lines[:first] + lines[last + 1:])
        if retired.encode() in updated:
            raise ValueError("storage-root bootstrap reference outside its markers")
        if checking:
            if not member.is_file() or not os.access(member, os.X_OK):
                raise ValueError("bootstrap calls a missing or non-executable member")
        else:
            if runner.is_symlink():
                raise ValueError("refusing to patch a linked chain runner")
            changes.append((runner, original, updated, stat.S_IMODE(runner.stat().st_mode)))
    except (OSError, ValueError) as error:
        problems.append(f"{runner} ({member}): {error}")
if problems:
    for problem in problems:
        print(f"install-pre-push-gate: {'STALE' if checking else 'REFUSED'} {problem}", file=sys.stderr)
    raise SystemExit(3 if checking else 2)

def write_new(path, content, permissions):
    with path.open("xb") as output:
        output.write(content)
        os.fchmod(output.fileno(), permissions)

if changes:
    backups.mkdir(parents=True, exist_ok=True)
for runner, original, updated, permissions in changes:
    stamp = f"{os.getpid()}.{time.time_ns()}"
    backup = backups / f"{runner.name}-storage-root-bootstrap.{stamp}"
    write_new(backup, original, permissions)
    replacement = runner.with_name(f"{runner.name}.retire-storage-root.{stamp}")
    output = replacement.open("xb")
    try:
        with output:
            output.write(updated)
            os.fchmod(output.fileno(), permissions)
        replacement.replace(runner)
    finally:
        replacement.unlink(missing_ok=True)
    print(f"install-pre-push-gate: retired {retired} bootstrap in {runner}; backup {backup}")
PY
}

# Route before hooks.d: a fresh-gate member cannot short-circuit the other
# members. Keep the previous runner beside this entry so all its relative
# paths (including any repo-owned hooks) still resolve for integration.
save_router_body() {
	cat <<'SAVE_ROUTER'
#!/bin/sh
# omp-kit save-push router (SAVEPUSH1); integrate via the existing hooks.d chain.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
zero=0000000000000000000000000000000000000000
remote=${1:-}
destination=${2:-}
main_base=
main_resolved=0

# An independent, private bundle of the exact pushed OID, including raw-SHA
# refspecs. The temporary Git repository names the OID without writing a ref
# into the pushing repository (where a concurrent mirror push could see it).
save_bundle() (
	umask 077
	common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 1
	objects=$(git rev-parse --path-format=absolute --git-path objects) || exit 1
	format=$(git rev-parse --show-object-format) || exit 1
	store="$common/omp-kit/save-bundles"
	mkdir -p "$store" || exit 1
	. "$here/pre-push-save-kitlib-tmp" || exit 1
	KITLIB_TMP_ROOT="$store" kitlib_tmp staging save-bundle || exit 1
	for variable in $(git rev-parse --local-env-vars); do unset "$variable"; done
	export GIT_NO_REPLACE_OBJECTS=1
	git init -q --bare --template= --object-format="$format" "$staging/repo" || exit 1
	printf '%s\n' "$objects" > "$staging/repo/objects/info/alternates" || exit 1
	git -C "$staging/repo" -c core.hooksPath=/dev/null update-ref refs/heads/saved "$1" || exit 1
	git -C "$staging/repo" bundle create "$staging/saved.bundle" refs/heads/saved || exit 1
	mv -f "$staging/saved.bundle" "$store/$1.bundle" || exit 1
	printf 'pre-push-gate: saved locally at %s\n' "$store/$1.bundle" >&2
)

scan_save() {
	if ! commit=$(git rev-parse --verify "$2^{commit}" 2>/dev/null) || [ "$2" != "$commit" ]; then
		printf 'pre-push-gate: SAVE_OID_UNREADABLE: cannot read commit for %s; nothing was pushed\n' "$1" >&2
		return 1
	fi
	if ! command -v gitleaks >/dev/null 2>&1; then
		reason=GITLEAKS_UNAVAILABLE
	else
		base=
		if [ "$3" != "$zero" ]; then
			base=$(git rev-parse --verify "$3^{commit}" 2>/dev/null) || base=
		else
			if [ "$main_resolved" = 0 ]; then
				main_resolved=1
				# A tracking ref is usable only for the remote we track, not
				# an unrelated push URL/fork. Without a base, scan full history.
				if [ -n "$remote" ] && [ -n "$destination" ] &&
					fetch_url=$(git remote get-url -- "$remote" 2>/dev/null) && [ "$fetch_url" = "$destination" ]; then
					main_base=$(git rev-parse --verify "refs/remotes/$remote/main^{commit}" 2>/dev/null) || main_base=
				fi
			fi
			base=$main_base
		fi
		# Use built-in rules, not candidate-controlled config or suppression.
		# Include merge deltas and commits later reverted; scan objects only.
		if (
			unset GITLEAKS_CONFIG
			export GIT_NO_REPLACE_OBJECTS=1
			export GITLEAKS_CONFIG_TOML='[extend]
useDefault = true'
			exec gitleaks git --redact=100 --no-banner --ignore-gitleaks-allow \
				--gitleaks-ignore-path /dev/null \
				--log-opts="--diff-merges=first-parent $commit ${base:+^$base}" .
		) </dev/null >/dev/null 2>&1; then
			return 0
		fi
		reason=GITLEAKS_REJECTED
	fi
	printf 'pre-push-gate: %s for %s; nothing was pushed\n' "$reason" "$1" >&2
	if ! save_bundle "$commit"; then
		printf 'pre-push-gate: LOCAL_BUNDLE_FAILED: commit %s is still in the local repository\n' "$commit" >&2
	fi
	return 1
}

integrate=
failed=0
while IFS=' ' read -r local_ref local_sha remote_ref remote_sha; do
	case "$remote_ref" in
		refs/heads/main|refs/heads/release/*|refs/tags/*)
			integrate="$integrate$local_ref $local_sha $remote_ref $remote_sha
"
			;;
		refs/heads/*)
			[ "$local_sha" = "$zero" ] || scan_save "$remote_ref" "$local_sha" "$remote_sha" || failed=1
			;;
		*)
			integrate="$integrate$local_ref $local_sha $remote_ref $remote_sha
"
			;;
	esac
done
[ "$failed" = 0 ] || exit 1
[ -n "$integrate" ] || exit 0
# The kit's POSIX shell runner uses $0's basename to select its hook chain.
# Replay it under its original name, with the original hook arguments.
run_integrate() {
	case "$(head -n 1 "$here/pre-push.integrate")" in
		'#!/bin/sh') sh -c 'runner=$1; shift; . "$runner"' "$here/pre-push" "$here/pre-push.integrate" "$@" ;;
		*) "$here/pre-push.integrate" "$@" ;;
	esac
}
# Each protected update gets the full chain; several existing members consume
# only the first Git ref line they receive.
while IFS= read -r update; do
	[ -n "$update" ] || continue
	printf '%s\n' "$update" | run_integrate "$@" || failed=1
done <<UPDATES
$integrate
UPDATES
exit "$failed"
SAVE_ROUTER
}

check_save_router() {
	if [ ! -x "$PUSH_ENTRY" ] || ! save_router_body | cmp -s - "$PUSH_ENTRY" || [ ! -x "$INTEGRATE_ENTRY" ]; then
		printf 'install-pre-push-gate: STALE save-push router: %s; rerun %s\n' "$PUSH_ENTRY" "$0" >&2
		return 1
	fi
	check_member "$SAVE_TMP_LIB" "$ROOT/scripts/kitlib-tmp.sh"
}

install_save_router() {
	for path in "$PUSH_ENTRY" "$INTEGRATE_ENTRY" "$SAVE_TMP_LIB"; do
		tracked=
		case "$path" in "$TARGET/"*) tracked=$(git -C "$TARGET" ls-files -- "$path") || return 2 ;; esac
		if [ -L "$path" ] || [ -n "$tracked" ]; then
			printf 'install-pre-push-gate: refusing to replace tracked or linked runner: %s\n' "$path" >&2
			return 2
		fi
	done
	if grep -Fq '# omp-kit save-push router (SAVEPUSH1)' "$PUSH_ENTRY"; then
		[ -x "$INTEGRATE_ENTRY" ] || { printf 'install-pre-push-gate: missing integration runner: %s\n' "$INTEGRATE_ENTRY" >&2; return 2; }
	elif [ ! -e "$INTEGRATE_ENTRY" ]; then
		cp -p "$PUSH_ENTRY" "$INTEGRATE_ENTRY" || return 2
	elif ! cmp -s "$PUSH_ENTRY" "$INTEGRATE_ENTRY"; then
		printf 'install-pre-push-gate: integration runner slot already in use: %s\n' "$INTEGRATE_ENTRY" >&2
		return 2
	fi
	staged="$HOOKS/.pre-push-save.$$"
	if cp "$ROOT/scripts/kitlib-tmp.sh" "$SAVE_TMP_LIB" && save_router_body > "$staged" &&
		chmod +x "$staged" && mv -f "$staged" "$PUSH_ENTRY"; then
		return 0
	fi
	rm -f "$staged"
	return 2
}

check_member() {
	if [ ! -f "$1" ]; then
		printf 'install-pre-push-gate: MISSING installed member: %s\n' "$1" >&2
		return 1
	fi
	if ! cmp -s "$1" "$2"; then
		printf 'install-pre-push-gate: STALE installed member: %s differs from %s; rerun %s\n' "$1" "$2" "$0" >&2
		return 1
	fi
}
# pysafe.py is a helper imported by the gate and shared with the commit-msg installer.
# It must stay inert: the chain runner executes every executable member arg-less.
check_helper() {
	check_member "$1" "$2" || return 1
	if [ -x "$1" ]; then
		printf 'install-pre-push-gate: STALE installed member: %s differs from %s; rerun %s (helper executable, the chain would run it arg-less)\n' "$1" "$2" "$0" >&2
		return 1
	fi
}
case "$MODE" in
	check|check-compatible)
		stale=0
		if [ -z "$missing" ] || [ "$MODE" = check ]; then
			check_member "$DEST" "$ROOT/scripts/pre-push-gate.sh" || stale=1
		fi
		[ -n "$missing" ] || check_save_router || stale=1
		[ -n "$missing" ] || check_helper "$PYSAFE" "$ROOT/scripts/pysafe.py" || stale=1
		[ -n "$missing" ] || check_helper "$RELEASE_PREFLIGHT" "$ROOT/scripts/release-preflight.sh" || stale=1
		check_member "$BOARD_MEMBER" "$ROOT/scripts/check-staged-board-reservations.sh" || stale=1
		storage_bootstraps check || stale=1
		[ "$stale" = 0 ] || exit 3
		if [ "$MODE" = check-compatible ]; then
			for path in "$BOARD_MEMBER" "$DEST"; do
				[ "$path" != "$DEST" ] || [ -z "$missing" ] || continue
				if [ ! -x "$path" ]; then
					printf 'install-pre-push-gate: STALE installed member: %s is not executable; rerun %s --install\n' "$path" "$0" >&2
					exit 3
				fi
				printf 'install-pre-push-gate: compatible member fresh: %s\n' "$path"
			done
		fi
		printf 'install-pre-push-gate: hooks fresh in %s\n' "$TARGET"
		exit 0
		;;
esac
# Custody is enforced when work is edited/committed: the pre-commit member 50-omp-kit-board-reservations checks every
# staged path against other seats' exclusive reservations on the Board (ompkit-tnqyr.3). Agent Mail is removed from
# this path (J-2026-11-24-09): this installer never runs `am`, and moves any Agent Mail pre-commit/pre-push plugin and
# the storage-root bootstrap members that only served it into the repo's var/agent-tmp/hook-backups (never deleted).
# Publication judges the immutable shared-main snapshot, so no reservation member is installed on pre-push
# (SNAPSHOTPUB1 ompkit-v66l.14); history admission stays with 30-omp-kit-on-main.
# The chain runners themselves are plain hooks.d dispatchers an earlier install left behind; a repository without
# them is refused rather than guessed at.
for hook in pre-push pre-commit; do
	[ "$hook" != pre-push ] || [ -z "$missing" ] || [ "$MODE" != install ] || continue
	path="$HOOKS/$hook"
	[ -x "$path" ] || { echo "install-pre-push-gate: expected executable chain runner: $path" >&2; exit 2; }
	if ! grep -q 'hooks.d' "$path" || { [ "$hook" = pre-push ] && ! grep -q 'pre-push' "$path"; }; then
		echo "install-pre-push-gate: refusing to replace an existing non-chain $hook hook" >&2
		exit 2
	fi
done
if [ "$MODE" = install ]; then
	set -- "$BOARD_MEMBER"
	[ -n "$missing" ] || set -- "$@" "$DEST" "$PYSAFE" "$RELEASE_PREFLIGHT"
	for path do
		case "$path" in
			"$TARGET/"*) tracked=$(git -C "$TARGET" ls-files -- "$path") || exit 2 ;;
			*) tracked="" ;;
		esac
		if [ -n "$tracked" ] || [ -L "$path" ]; then
			printf 'install-pre-push-gate: refusing to overwrite tracked or linked member: %s\n' "$path" >&2
			exit 2
		fi
	done
else
	storage_bootstraps retire || exit 2
fi
install_member() {
	mkdir -p "$(dirname "$2")"
	cp "$ROOT/scripts/$1" "$2"
	chmod +x "$2"
}
install_helper() {
	mkdir -p "$(dirname "$2")"
	cp "$ROOT/scripts/$1" "$2"
	chmod -x "$2"
}
if [ -z "$missing" ] || [ "$MODE" != install ]; then
	install_helper pysafe.py "$PYSAFE"
	install_helper release-preflight.sh "$RELEASE_PREFLIGHT"
	install_member pre-push-gate.sh "$DEST"
	printf 'installed pre-push fresh gate: %s\n' "$DEST"
fi
if [ -z "$missing" ]; then
	install_save_router || exit 2
	printf 'installed save-push router: %s\n' "$PUSH_ENTRY"
fi
install_member check-staged-board-reservations.sh "$BOARD_MEMBER"
printf 'installed board reservation member: %s\n' "$BOARD_MEMBER"
# An explicit foreign install never moves an existing hook.
[ "$MODE" != install ] || exit 0
for old in pre-commit/50-agent-mail.py pre-push/50-agent-mail.py pre-commit/10-omp-kit-storage-root pre-push/10-omp-kit-storage-root; do
	if [ -e "$HOOKS/hooks.d/$old" ]; then
		mkdir -p "$BACKUP"
		mv "$HOOKS/hooks.d/$old" "$BACKUP/$(printf '%s' "$old" | tr / -).$$"
		printf 'install-pre-push-gate: moved %s to %s\n' "$old" "$BACKUP"
	fi
done
