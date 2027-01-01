#!/bin/sh
# shellcheck disable=SC2030,SC2031,SC2317
# Keep each independent adapter contract family schedulable by the shared suite pool.
# Preserve one-hop affected-test edges for the shared fixture's production inputs:
# scripts/pre-push-gate.sh scripts/fresh-gate.sh scripts/check-commit-gate.sh
# scripts/full-suite-verdict.sh scripts/full-suite-verdict-store.py
# scripts/suite-metrics.py scripts/suite-hermetic-env.sh scripts/kitlib-tmp.sh
# scripts/kitlib_run.py scripts/kitlib_tmp.py scripts/pysafe.py
# scripts/regexploit-gate.py scripts/doc-drift-check.sh src/cli.ts src/land-guard.ts
# shellcheck source=tests/cli/pre-push-gate-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/pre-push-gate-fixtures.sh"
scratch_cases
# NFSSCRATCHOWN1 (ompkit-ok8mp): on NFS/ovnfs two concurrent mkdir calls can both succeed, so the
# .owner O_EXCL claim is one owner decision. A refused claim must leave the live owner's bytes and
# retry a fresh suffix (mutant: cleanup on owner-claim failure deletes the other caller's tree).
# shellcheck disable=SC2034,SC2329
(
	. "$KITREPO/scripts/kitlib-tmp.sh"
	owner_root="$TMP/scratch-owner-dup"
	mkdir -p "$owner_root"
	owner_win="$owner_root/dup.$$.aaaaaa"
	mkdir -p "$owner_win"
	printf 'pid=other\nlabel=dup\nrepo=/\ncreated=2000-01-01T00:00:00Z\n' > "$owner_win/.owner"
	printf 'live owner bytes\n' > "$owner_win/keep"
	kitlib__tmp_seq=0
	kitlib__tmp_suffix() {
		kitlib__tmp_seq=$((kitlib__tmp_seq + 1))
		case $kitlib__tmp_seq in
			1) kitlib__tmp_out=aaaaaa ;;
			2) kitlib__tmp_out=bbbbbb ;;
			*) return 1 ;;
		esac
	}
	mkdir() {
		command mkdir -p -- "$4"
	}
	KITLIB_TMP_ROOT=$owner_root
	KITLIB_TMP_AUTO_CLEANUP=0
	kitlib_tmp OWNER_PATH dup
	owner_rc=$?
	printf '%s\n' "$owner_rc" > "$TMP/scratch-owner-rc"
	[ -n "${OWNER_PATH:-}" ] && printf '%s\n' "$OWNER_PATH" > "$TMP/scratch-owner-path"
) > "$TMP/scratch-owner.out" 2>&1
owner_rc=$(cat "$TMP/scratch-owner-rc" 2>/dev/null)
owner_path=$(cat "$TMP/scratch-owner-path" 2>/dev/null)
owner_win="$TMP/scratch-owner-dup/dup.$$.aaaaaa"
if [ "$owner_rc" = "0" ] && [ "$owner_path" = "$TMP/scratch-owner-dup/dup.$$.bbbbbb" ] \
	&& [ -f "$owner_win/keep" ] && [ -f "$owner_win/.owner" ] && grep -qx 'pid=other' "$owner_win/.owner" \
	&& [ -f "$owner_path/.owner" ] && grep -qx "pid=$$" "$owner_path/.owner"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scratch-owner-dup: rc=%s path=%s keep=%s out<<<%s>>>\n' \
		"$owner_rc" "$owner_path" "$([ -f "$owner_win/keep" ] && echo yes || echo no)" "$(cat "$TMP/scratch-owner.out" 2>/dev/null)"
fi
# A claimant that opens .owner exclusively but fails its body write must not publish a path,
# including when KITLIB_TMP_BEAD is unset (mutant: a succeeding absence test masks printf failure).
# shellcheck disable=SC2034,SC2329
(
	. "$KITREPO/scripts/kitlib-tmp.sh"
	fail_root="$TMP/scratch-owner-fail"
	mkdir -p "$fail_root"
	kitlib__tmp_suffix() {
		kitlib__tmp_out=aaaaaa
	}
	printf() {
		if [ "${1:-}" = '%s\n' ]; then
			case ${2:-} in pid=*) return 1 ;; esac
		fi
		command printf "$@"
	}
	KITLIB_TMP_ROOT=$fail_root
	KITLIB_TMP_AUTO_CLEANUP=0
	unset KITLIB_TMP_BEAD
	kitlib_tmp FAIL_PATH dup
	fail_rc=$?
	printf '%s\n' "$fail_rc" > "$TMP/scratch-fail-rc"
	[ -n "${FAIL_PATH:-}" ] && printf '%s\n' "$FAIL_PATH" > "$TMP/scratch-fail-path"
) > "$TMP/scratch-fail.out" 2>&1
fail_rc=$(cat "$TMP/scratch-fail-rc" 2>/dev/null)
fail_path=$(cat "$TMP/scratch-fail-path" 2>/dev/null)
fail_dir="$TMP/scratch-owner-fail/dup.$$.aaaaaa"
if [ -n "$fail_rc" ] && [ "$fail_rc" != "0" ] && [ -z "$fail_path" ] && [ ! -e "$fail_dir" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scratch-owner-fail: rc=%s path=%s dir=%s out<<<%s>>>\n' \
		"$fail_rc" "$fail_path" "$([ -e "$fail_dir" ] && echo yes || echo no)" "$(cat "$TMP/scratch-fail.out" 2>/dev/null)"
fi
printf 'pre-push-gate-scratch: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]
