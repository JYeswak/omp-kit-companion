#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
# shellcheck disable=SC1091
. "$here/../../scripts/kitlib-tmp.sh"
root=
kitlib_tmp root remote-run-sweep || exit 1
mkdir -p "$root/work"
old="$root/work/run-0123456789abcdef"
fresh="$root/work/run-fedcba9876543210"
empty="$root/work/run-cccccccccccccccc"
foreign="$root/work/keep-me"
running="$root/work/run-aaaaaaaaaaaaaaaa"
outside="$root/outside"
for d in "$old" "$fresh" "$empty" "$running"; do mkdir -p "$d"; done
for d in "$old" "$fresh" "$running"; do printf 'x\n' > "$d/log"; done
mkdir -p "$foreign" "$outside"
printf 'outside\n' > "$outside/file"
ln -s "$outside" "$root/work/run-bbbbbbbbbbbbbbbb"
touch -t 202001010000 "$old/log" "$old" 2>/dev/null || true
find "$old" -exec touch -t 202001010000 {} + 2>/dev/null || true
# The cwd check, not the age rule, must protect this old running run.
touch -t 202001010000 "$running/log" "$running" 2>/dev/null || true
find "$running" -exec touch -t 202001010000 {} + 2>/dev/null || true
# A live process whose cwd is inside the running run must protect it.
( cd "$running" && sleep 3 ) &
child=$!
sleep 0.2
mkdir -p "$root/proc/$child"
ln -s "$running" "$root/proc/$child/cwd"
SWEEP_PROC="$root/proc" HOME="$root" sh "$here/../../scripts/remote-run-sweep.sh" > "$root/out"
wait "$child" || true
[ ! -e "$old" ] || { echo 'old run survived' >&2; exit 1; }
[ -e "$fresh" ] || { echo 'fresh run removed' >&2; exit 1; }
[ -e "$empty" ] || { echo 'empty fresh run removed' >&2; exit 1; }
[ -e "$running" ] || { echo 'running run removed' >&2; exit 1; }
[ -e "$foreign" ] || { echo 'foreign name removed' >&2; exit 1; }
[ -L "$root/work/run-bbbbbbbbbbbbbbbb" ] || { echo 'symlink removed' >&2; exit 1; }
[ -e "$outside/file" ] || { echo 'symlink target changed' >&2; exit 1; }
grep -q 'SWEEP removed run-0123456789abcdef' "$root/out"
grep -q 'SWEEP removed run-bbbbbbbbbbbbbbbb' "$root/out" && { echo 'symlink was swept' >&2; exit 1; }
grep -q 'SWEEP removed run-aaaaaaaaaaaaaaaa' "$root/out" && { echo 'running run was swept' >&2; exit 1; }
# A failing find must be unknown, never old.
failing="$root/work/run-dddddddddddddddd"
mkdir -p "$failing"
touch -t 202001010000 "$failing" 2>/dev/null || true
mkdir -p "$root/bin"
printf '#!/bin/sh\nexit 1\n' > "$root/bin/find"
chmod +x "$root/bin/find"
SWEEP_FIND="$root/bin/find" HOME="$root" sh "$here/../../scripts/remote-run-sweep.sh" > "$root/out2"
[ -e "$failing" ] || { echo 'find failure removed run' >&2; exit 1; }
grep -q 'SWEEP unknown run-dddddddddddddddd' "$root/out2" || { echo 'find failure not reported unknown' >&2; exit 1; }
printf 'remote-run-sweep: pass\n'
