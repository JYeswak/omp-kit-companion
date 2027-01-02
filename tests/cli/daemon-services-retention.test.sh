#!/bin/sh
# daemon-services-retention.test.sh — OMPRUNRETENTION1 (ompkit-dxxz21) planted
# controls for scripts/check-ompdaemon-retention.py and its declaration:
#   - fresh delivery record under the ceiling: dry-run receipt names kept/reaped
#   - synthetic old delivery record above the age ceiling is not reaped: check
#     exits non-zero naming the record path
#   - owner row absent from the declaration: check exits non-zero naming the
#     declaration path
#   - byte ceiling above the declared max_bytes refuses and names the record
#   - --reap removes the planned over-ceiling record, then dry-run passes
set -u
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH='' cd -- "$HERE/../.." && pwd -P)
CHECKER="$ROOT/scripts/check-ompdaemon-retention.py"
CONFIG="$ROOT/config/ompdaemon-retention.json"
[ -f "$CHECKER" ] || { printf 'FAIL: checker missing: %s\n' "$CHECKER" >&2; exit 1; }
[ -f "$CONFIG" ] || { printf 'FAIL: declaration missing: %s\n' "$CONFIG" >&2; exit 1; }
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP daemon-services-retention || exit 1

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

check() {
	(CDPATH='' cd -- "$ROOT" && python3 scripts/check-ompdaemon-retention.py "$@" 2>&1)
}

make_config() {
	python3 - "$CONFIG" "$1" "$2" "$3" <<'PY'
import json
import sys
src, dst, age, size = sys.argv[1:5]
data = json.loads(open(src, encoding="utf-8").read())
row = data["rows"][0]
row["max_age_days"] = int(age)
row["max_bytes"] = int(size)
open(dst, "w", encoding="utf-8").write(json.dumps(data, indent=2) + "\n")
PY
}

write_record() {
	dir="$1/$2/$3"
	mkdir -p "$dir" || exit 1
	printf '%s\n' '#!/bin/sh' > "$dir/shell.sh" || exit 1
}

age_record() {
	python3 - "$1" "$2" <<'PY'
import os
import sys
import time
path, days = sys.argv[1], float(sys.argv[2])
when = time.time() - days * 86400
for dirpath, dirnames, filenames in os.walk(path, topdown=False):
	for name in filenames:
		os.utime(os.path.join(dirpath, name), (when, when))
	os.utime(dirpath, (when, when))
PY
}

# Control: fresh delivery record below the declared ceiling gives a clean
# receipt naming kept/reaped counts.
fresh_root="$TMP/fresh-root"
write_record "$fresh_root" "shard1" "delivery-fresh"
fresh_cfg="$TMP/fresh.json"
make_config "$fresh_cfg" 90 1048576 || exit 1
out=$(check --config "$fresh_cfg" --root "$fresh_root"); rc=$?
[ "$rc" -eq 0 ] || fail "control expected rc 0, got $rc: $out"
printf '%s\n' "$out" | grep -q 'kept=1' || fail "control receipt missing kept=1: $out"
printf '%s\n' "$out" | grep -q 'reaped=0' || fail "control receipt missing reaped=0: $out"

# Planted: a synthetic old delivery record above the age ceiling is not reaped
# by dry-run; the check must exit non-zero naming the record path.
old_root="$TMP/old-root"
write_record "$old_root" "shard1" "delivery-old"
age_record "$old_root/shard1/delivery-old" 400 || exit 1
old_cfg="$TMP/old.json"
make_config "$old_cfg" 90 1048576 || exit 1
out=$(check --config "$old_cfg" --root "$old_root"); rc=$?
[ "$rc" -ne 0 ] || fail "planted old record above ceiling passed check: $out"
printf '%s\n' "$out" | grep -Fq "$old_root/shard1/delivery-old" || fail "planted refusal did not name record path: $out"

# Planted: owner row absent from the declaration; the check must exit
# non-zero naming the declaration path.
no_owner="$TMP/no-owner.json"
python3 - "$CONFIG" "$no_owner" <<'PY'
import json
import sys
src, dst = sys.argv[1:3]
data = json.loads(open(src, encoding="utf-8").read())
data["rows"][0].pop("owner_row", None)
open(dst, "w", encoding="utf-8").write(json.dumps(data, indent=2) + "\n")
PY
out=$(check --config "$no_owner" --root "$fresh_root"); rc=$?
[ "$rc" -ne 0 ] || fail "owner-row-absent declaration passed check: $out"
printf '%s\n' "$out" | grep -Fq "$no_owner" || fail "owner-row refusal did not name declaration path: $out"

# Planted: a record above the declared byte ceiling refuses and names its path.
byte_root="$TMP/byte-root"
write_record "$byte_root" "shard1" "teal-big"
python3 - "$byte_root/shard1/teal-big/shell.sh" <<'PY'
import sys
open(sys.argv[1], "w", encoding="utf-8").write("#" * 200 + "\n")
PY
byte_cfg="$TMP/byte.json"
make_config "$byte_cfg" 90 100 || exit 1
out=$(check --config "$byte_cfg" --root "$byte_root"); rc=$?
[ "$rc" -ne 0 ] || fail "planted byte-ceiling record passed check: $out"
printf '%s\n' "$out" | grep -Fq "$byte_root/shard1/teal-big" || fail "byte refusal did not name record path: $out"

# Reaper: --reap removes the planned over-ceiling record; the check then passes.
out=$(check --config "$old_cfg" --root "$old_root" --reap); rc=$?
[ "$rc" -eq 0 ] || fail "reap expected rc 0, got $rc: $out"
[ ! -e "$old_root/shard1/delivery-old" ] || fail "reap left old delivery record behind"
out=$(check --config "$old_cfg" --root "$old_root"); rc=$?
[ "$rc" -eq 0 ] || fail "post-reap check expected rc 0, got $rc: $out"
printf '%s\n' "$out" | grep -q 'kept=0' || fail "post-reap receipt missing kept=0: $out"

printf 'PASS: daemon-services-retention\n'
