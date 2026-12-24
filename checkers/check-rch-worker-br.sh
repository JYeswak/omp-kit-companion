#!/bin/sh
# check-rch-worker-br.sh: refuse a candidate RCH worker whose br is older than
# the pinned 0.7.6 (ompkit-rhy9.35).
#
# RCH admission has no br-version dimension, so a stale worker br makes remote
# re-tests red for a foreign reason (observed contabo-4 at 0.7.4, contabo-2 at
# 0.5.10 on 2026-12-23). This read-only checker is the per-candidate gate:
# admit workers at or above the pin, refuse older versions naming the worker
# and version, and fail closed on any unreadable, empty, or malformed version.
#
# Usage: check-rch-worker-br.sh --worker NAME --version VERSION
#        check-rch-worker-br.sh --selftest [--only healthy|stale-br|unknown]
# Exit 0: admitted (or selftest passed).
# Exit 1: refused, stale, unreadable version, or selftest assertion failed.
# Exit 2: usage error.
set -u

PIN=0.7.6

case "$0" in
  /*) SELF=$0 ;;
  *)  SELF=$(pwd)/$0 ;;
esac

# The shell running this script; selftest sub-runs reuse it, so a selftest
# under /bin/sh never silently exercises bash through the shebang.
self_sh() {
  if [ -n "${KIT_SH:-}" ]; then printf '%s\n' "$KIT_SH"; return; fi
  if [ -n "${BASH:-}" ]; then printf '%s\n' "$BASH"; return; fi
  c=$(ps -p $$ -o comm= 2>/dev/null | sed 's/^-//')
  if [ -n "$c" ] && p=$(command -v "$c" 2>/dev/null) && [ -n "$p" ]; then
    printf '%s\n' "$p"
    return
  fi
  printf '%s\n' /bin/sh
}

usage() {
  echo "usage: $0 --worker NAME --version VERSION | --selftest [--only healthy|stale-br|unknown]" >&2
}

# parse_version <raw>: print "MAJOR MINOR PATCH" when readable, else return 1.
# Accepts an optional leading "br " and "v" and surrounding whitespace so a raw
# `br --version` string can be passed; every component must be digits.
parse_version() {
  v=$1
  v=$(printf '%s' "$v" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  case "$v" in
    "br "*) v=${v#br } ;;
  esac
  case "$v" in
    v[0-9]*) v=${v#v} ;;
  esac
  case "$v" in
    ''|*[!0-9.]*) return 1 ;;
  esac
  old_ifs=$IFS
  IFS=.
  # shellcheck disable=SC2086
  set -- $v
  IFS=$old_ifs
  [ $# -eq 3 ] || return 1
  for c in "$1" "$2" "$3"; do
    case "$c" in
      ''|*[!0-9]*) return 1 ;;
    esac
  done
  printf '%s %s %s\n' "$1" "$2" "$3"
  return 0
}

pin_parsed=$(parse_version "$PIN") || {
  echo "FAIL: pinned br version unreadable: $PIN" >&2
  exit 2
}

# version_vs_pin <raw>: 0 at/above pin, 1 below pin, 2 unreadable.
version_vs_pin() {
  raw=$1
  parsed=$(parse_version "$raw") || return 2
  # shellcheck disable=SC2086
  set -- $parsed
  v_maj=$1 v_min=$2 v_pat=$3
  # shellcheck disable=SC2086
  set -- $pin_parsed
  p_maj=$1 p_min=$2 p_pat=$3
  if [ "$v_maj" -gt "$p_maj" ]; then return 0; fi
  if [ "$v_maj" -lt "$p_maj" ]; then return 1; fi
  if [ "$v_min" -gt "$p_min" ]; then return 0; fi
  if [ "$v_min" -lt "$p_min" ]; then return 1; fi
  if [ "$v_pat" -ge "$p_pat" ]; then return 0; fi
  return 1
}

# admit <worker> <version>: the single admission path used by normal runs and
# by every selftest fixture.
admit() {
  worker=$1
  version=$2
  case "$worker" in
    '')
      echo "FAIL: rch-worker <empty> br version '$version' refused: worker name missing (fail closed)" >&2
      return 1
      ;;
  esac
  version_vs_pin "$version"
  status=$?
  case "$status" in
    0)
      echo "PASS: rch-worker $worker br $version >= pin $PIN (admitted)"
      return 0
      ;;
    1)
      echo "FAIL: rch-worker $worker br $version is older than pinned $PIN (refused)" >&2
      return 1
      ;;
    *)
      echo "FAIL: rch-worker $worker br version '$version' unreadable (fail closed)" >&2
      return 1
      ;;
  esac
}

selftest() {
  sh_bin=$(self_sh)
  case "$ONLY" in
    ''|healthy|stale-br|unknown) ;;
    *)
      echo "check-rch-worker-br: unknown selftest case '$ONLY' (want healthy|stale-br|unknown)" >&2
      exit 2
      ;;
  esac
  failed=0
  ran=

  # expect_admit <case> <worker> <version> <rc> <out>
  fail_case() {
    echo "SELFTEST_FAIL $1: $2" >&2
    failed=1
  }

  if [ "$ONLY" = "" ] || [ "$ONLY" = healthy ]; then
    ran=1
    # At pin is admitted.
    out=$("$sh_bin" "$SELF" --worker contabo-1 --version 0.7.6 2>&1); rc=$?
    if [ "$rc" -ne 0 ]; then
      fail_case healthy "at-pin 0.7.6 refused (rc=$rc): $out"
    else
      case "$out" in
        *PASS*contabo-1*0.7.6*) ;;
        *) fail_case healthy "at-pin admission did not name worker and version: $out" ;;
      esac
    fi
    # At or above the pin is admitted, compared numerically (not lexically):
    # 0.7.10 > 0.7.6 and 0.10.0 > 0.7.6 even though they sort lower as text.
    for pair in \
      "contabo-2:0.7.7" \
      "contabo-3:0.8.0" \
      "contabo-4:0.7.10" \
      "contabo-1:0.10.0" \
      "contabo-1:br 0.7.6" \
      "contabo-1:v0.7.6"
    do
      w=${pair%%:*}
      ver=${pair#*:}
      out=$("$sh_bin" "$SELF" --worker "$w" --version "$ver" 2>&1); rc=$?
      if [ "$rc" -ne 0 ]; then
        fail_case healthy "at/above-pin worker $w br $ver refused (rc=$rc): $out"
      fi
    done
    if [ "$failed" -eq 0 ]; then
      echo "SELFTEST_PASS healthy: at-pin and above-pin workers admitted"
    fi
  fi

  if [ "$ONLY" = "" ] || [ "$ONLY" = stale-br ]; then
    ran=1
    # Causal control: the same worker form at the pin is admitted.
    out=$("$sh_bin" "$SELF" --worker contabo-4 --version 0.7.6 2>&1); rc=$?
    if [ "$rc" -ne 0 ]; then
      fail_case stale-br "control at-pin 0.7.6 not admitted (rc=$rc): $out"
    fi
    # Identical worker input except br below pin: refused nonzero, and the
    # refusal must name both the worker and the version.
    for pair in \
      "contabo-4:0.7.4" \
      "contabo-2:0.5.10" \
      "contabo-1:0.7.5" \
      "contabo-3:0.6.9"
    do
      w=${pair%%:*}
      ver=${pair#*:}
      out=$("$sh_bin" "$SELF" --worker "$w" --version "$ver" 2>&1); rc=$?
      if [ "$rc" -eq 0 ]; then
        fail_case stale-br "stale worker $w br $ver was admitted: $out"
        continue
      fi
      case "$out" in
        *"$w"*) ;;
        *) fail_case stale-br "stale refusal omitted worker $w: $out" ;;
      esac
      case "$out" in
        *"$ver"*) ;;
        *) fail_case stale-br "stale refusal omitted version $ver: $out" ;;
      esac
    done
    if [ "$failed" -eq 0 ]; then
      echo "SELFTEST_PASS stale-br: below-pin workers refused naming worker and version"
    fi
  fi

  if [ "$ONLY" = "" ] || [ "$ONLY" = unknown ]; then
    ran=1
    # Empty, unreadable, and malformed versions fail closed (exit 1, not a
    # usage exit) and the refusal names the worker and version.
    for pair in \
      "contabo-1:" \
      "contabo-1:banana" \
      "contabo-1:0.7" \
      "contabo-1:0.7.x" \
      "contabo-1:0.7.6-rc1" \
      "contabo-1:0.7.6.1"
    do
      w=${pair%%:*}
      ver=${pair#*:}
      out=$("$sh_bin" "$SELF" --worker "$w" --version "$ver" 2>&1); rc=$?
      if [ "$rc" -eq 0 ]; then
        fail_case unknown "unreadable version '$ver' was admitted: $out"
        continue
      fi
      if [ "$rc" -ne 1 ]; then
        fail_case unknown "unreadable version '$ver' exited $rc, want refusal 1: $out"
      fi
      case "$out" in
        *FAIL*"$w"*) ;;
        *) fail_case unknown "fail-closed refusal did not name worker $w: $out" ;;
      esac
      case "$out" in
        *FAIL*"unreadable"*) ;;
        *) fail_case unknown "fail-closed refusal did not say unreadable: $out" ;;
      esac
      if [ -n "$ver" ]; then
        case "$out" in
          *"$ver"*) ;;
          *) fail_case unknown "fail-closed refusal omitted version '$ver': $out" ;;
        esac
      fi
    done
    if [ "$failed" -eq 0 ]; then
      echo "SELFTEST_PASS unknown: empty and malformed versions refused fail-closed"
    fi
  fi

  if [ -z "$ran" ]; then
    echo "check-rch-worker-br: no selftest case selected" >&2
    exit 2
  fi
  if [ "$failed" -ne 0 ]; then
    exit 1
  fi
  if [ "$ONLY" != "" ]; then
    echo "SELFTEST_PASS: $ONLY"
  else
    echo "SELFTEST_PASS: healthy stale-br unknown"
  fi
  exit 0
}

MODE=check
WORKER=
HAVE_WORKER=0
VERSION=
HAVE_VERSION=0
ONLY=

while [ $# -gt 0 ]; do
  case "$1" in
    --selftest)
      MODE=selftest
      shift
      ;;
    --only)
      [ $# -ge 2 ] || { usage; exit 2; }
      ONLY=$2
      shift 2
      ;;
    --only=*)
      ONLY=${1#--only=}
      shift
      ;;
    --worker)
      [ $# -ge 2 ] || { usage; exit 2; }
      WORKER=$2
      HAVE_WORKER=1
      shift 2
      ;;
    --worker=*)
      WORKER=${1#--worker=}
      HAVE_WORKER=1
      shift
      ;;
    --version)
      [ $# -ge 2 ] || { usage; exit 2; }
      VERSION=$2
      HAVE_VERSION=1
      shift 2
      ;;
    --version=*)
      VERSION=${1#--version=}
      HAVE_VERSION=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "check-rch-worker-br: unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [ "$MODE" = "selftest" ]; then
  selftest
fi

if [ "$HAVE_WORKER" -ne 1 ] || [ "$HAVE_VERSION" -ne 1 ]; then
  usage
  exit 2
fi

admit "$WORKER" "$VERSION"
