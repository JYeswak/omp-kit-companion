#!/bin/sh
# PRELOADSHIMRACE1 (ompkit-kfk0g): the LOADGATE1 wave runs K copies of one test file in ONE export, so K
# processes import tests/test-preload.ts at once and all reach the shim-link install. Before the fix that
# install was `rmSync` then `symlinkSync` (tests/test-preload.ts): every process but one died
#   EEXIST: file already exists, symlink '<archive>/scripts/ovnfs-shim.sh' -> '<archive>/var/agent-tmp/ovnfs-shim-bin/ovnfs'
# and the file reported "0 pass 1 fail 1 error" before any test ran.
#
# This case reproduces the install path in a throwaway directory so it never touches the checkout's own shim:
# K=6 installers run concurrently against an absent link, and the case asserts every one exits 0, that the link
# resolves to the shim, and that no per-process staging link is left behind. The planted half runs the OLD
# sequence in a second directory and requires at least one installer to fail EEXIST - so the case fails on the
# pre-fix code for the reason the bead names.
set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 2
ROOT=$(CDPATH='' cd -- "$HERE/../.." && pwd -P) || exit 2
PRELOAD="$ROOT/tests/test-preload.ts"

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "ok - $1"; }
not_ok() { fail=$((fail + 1)); echo "not ok - $1"; }

# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
# shellcheck disable=SC1091
kitlib_tmp TMP preload-shim-race || exit 1

[ -f "$PRELOAD" ] || { echo "not ok - preload missing at $PRELOAD"; exit 1; }

# The two installers are the preload's own sequence and the fixed one. They are written out rather than imported
# so the case can run the OLD sequence as a planted negative; the real file is asserted separately below.
write_installers() { # write_installers <dir>
	mkdir -p "$1"
	cat >"$1/fixed.ts" <<'TS'
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";
const link = process.argv[2]!;
const shim = process.argv[3]!;
mkdirSync(dirname(link), { recursive: true });
const staging = `${link}.${process.pid}`;
rmSync(staging, { force: true });
symlinkSync(shim, staging);
renameSync(staging, link);
TS
	cat >"$1/old.ts" <<'TS'
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";
const link = process.argv[2]!;
const shim = process.argv[3]!;
mkdirSync(dirname(link), { recursive: true });
rmSync(link, { force: true });
// The pre-fix window, widened so a test is deterministic: the live code's rm -> symlink gap is small, which is
// why the gate hit it about one run in six and a hand-run never did. The sequence is otherwise identical.
await Bun.sleep(50);
symlinkSync(shim, link);
TS
}

# race <dir> <installer>: K=6 concurrent installers of one link; echoes the number that failed
race() {
	d=$1
	installer=$2
	link="$d/bin/ovnfs"
	mkdir -p "$d/bin"
	rm -f "$link"
	i=1
	while [ "$i" -le 6 ]; do
		(
			bun "$installer" "$link" "$ROOT/scripts/ovnfs-shim.sh" >"$d/out-$i" 2>&1
			printf '%s\n' "$?" >"$d/rc-$i"
		) &
		i=$((i + 1))
	done
	wait
	bad=0
	i=1
	while [ "$i" -le 6 ]; do
		rc=$(cat "$d/rc-$i" 2>/dev/null || echo missing)
		if [ "$rc" != 0 ]; then
			bad=$((bad + 1))
			printf 'installer %s exited %s: %s\n' "$i" "$rc" "$(tr '\n' ' ' <"$d/out-$i" | cut -c1-160)" >&2
		fi
		i=$((i + 1))
	done
	printf '%s' "$bad"
}

write_installers "$TMP/new"
write_installers "$TMP/old"

fixed_dir="$TMP/fixed-race"
fixed_bad=$(race "$fixed_dir" "$TMP/new/fixed.ts")
if [ "$fixed_bad" = 0 ]; then ok "six concurrent fixed installers all exit 0"; else not_ok "$fixed_bad of 6 fixed installers failed"; fi
target=$(readlink "$fixed_dir/bin/ovnfs" 2>/dev/null || echo "")
if [ "$target" = "$ROOT/scripts/ovnfs-shim.sh" ]; then ok "the link resolves to the shim"; else not_ok "the link resolves to '${target}'"; fi
strays=$(find "$fixed_dir/bin" -maxdepth 1 -name 'ovnfs.*' 2>/dev/null | wc -l | tr -d ' ')
if [ "$strays" = 0 ]; then ok "no staging link was left behind"; else not_ok "$strays staging link(s) left behind"; fi

old_dir="$TMP/old-race"
old_bad=$(race "$old_dir" "$TMP/new/old.ts")
if [ "$old_bad" -gt 0 ]; then ok "planted: the pre-fix sequence races ($old_bad of 6 failed EEXIST)"; else not_ok "planted: the pre-fix sequence did not race, so this case proves nothing"; fi

# The real file must carry the fixed sequence; a passing companion test with a reverted preload would be worthless.
if grep -Fq 'renameSync(staging, link)' "$PRELOAD"; then
	ok "tests/test-preload.ts installs the link with the atomic rename"
else
	not_ok "tests/test-preload.ts no longer installs the link with the atomic rename"
fi

printf '%s passed, %s failed\n' "$pass" "$fail"
# OUTCOMEGRAMMAR1: verify judges a box's stated outcome by token, so the summary carries the house form
# (`N pass M fail`) as well as the prose line above. `0 failed` does not match `0 fail`, and a correct script
# then fails a correct predicate (AmberHeron, 2026-12-09).
printf '%s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
exit 0
