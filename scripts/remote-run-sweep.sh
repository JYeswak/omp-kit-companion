#!/bin/sh
# Remove only abandoned full-suite run directories: $HOME/work/run-<16 hex>,
# not a symlink, no process cwd inside, newest file older than 24h.
# A sweep error is reported and never fails the run.
set -u
root="${HOME:?}/work"
find_cmd=${SWEEP_FIND:-find}
[ -d "$root" ] || exit 0
for d in "$root"/run-*; do
  [ -e "$d" ] || continue
  [ -L "$d" ] && continue
  name=${d##*/}
  case "$name" in
    run-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
    *) continue ;;
  esac
  busy=0
  proc=${SWEEP_PROC:-/proc}
  for cwd in "$proc"/[0-9]*/cwd; do
    [ -e "$cwd" ] || continue
    target=$(readlink "$cwd" 2>/dev/null) || continue
    case "$target" in "$d"|"$d"/*) busy=1; break ;; esac
  done
  [ "$busy" = 1 ] && continue
  if ! recent=$($find_cmd -P "$d" -newermt '-24 hours' -print -quit 2>/dev/null); then
    printf 'SWEEP unknown %s\n' "$name"
    continue
  fi
  [ -z "$recent" ] || continue
  bytes=$(du -sb "$d" 2>/dev/null | awk 'NR==1 {print $1}')
  [ -n "$bytes" ] || bytes=unknown
  if rm -rf -- "$d" 2>/dev/null && [ ! -e "$d" ]; then
    printf 'SWEEP removed %s bytes=%s\n' "$name" "$bytes"
  else
    printf 'SWEEP failed %s\n' "$name"
  fi
done
exit 0
