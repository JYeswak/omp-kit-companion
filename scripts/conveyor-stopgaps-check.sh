#!/bin/sh
# conveyor-stopgaps-check.sh [--doc PATH]: every live row of the stopgap
# inventory names the kit bead that retires it.
# Prints "live=N unretired=M in_use=N" and exits 1 when any live stopgap
# has no retiring bead. See docs/conveyor-stopgaps.md.
set -u

DOC="docs/conveyor-stopgaps.md"
case "${1:-}" in
  --doc) DOC="${2:?usage: $0 [--doc PATH]}"; shift 2 ;;
  -h|--help) echo "usage: $0 [--doc PATH]"; exit 0 ;;
  "") ;;
  *) echo "usage: $0 [--doc PATH]" >&2; exit 2 ;;
esac

if [ ! -f "$DOC" ]; then
  echo "conveyor-stopgaps: doc not found: $DOC" >&2
  exit 2
fi

# Live data rows are table rows whose last column is exactly "live".
# Header, separator and retired rows never match.
result=$(awk -F'|' '
  /^\|/ {
    status = $(NF - 1); gsub(/^[ \t]+|[ \t]+$/, "", status)
    if (status != "live") next
    script = $2; gsub(/^[ \t`]+|[ \t`]+$/, "", script)
    bead = $(NF - 2); gsub(/^[ \t`]+|[ \t`]+$/, "", bead)
    live++

    if (bead !~ /^ompkit-[a-z0-9.]+([` \t(]|$)/) { unretired++; bad = bad " " script }
  }
  END { print live + 0, unretired + 0, bad }
' "$DOC")

# shellcheck disable=SC2086 # intended splitting of awk's three fields
set -- $result
live=${1:-0}
unretired=${2:-0}
shift 2 || true

echo "conveyor stopgaps: live=$live unretired=$unretired in_use=$live"
if [ "$unretired" -gt 0 ]; then
  # shellcheck disable=SC2145
  echo "STOPGAP WITHOUT BEAD:$@"
  exit 1
fi
if [ "$live" -eq 0 ]; then
  echo "conveyor-stopgaps: no live rows parsed from $DOC" >&2
  exit 2
fi
exit 0
