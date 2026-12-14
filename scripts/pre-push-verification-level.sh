#!/bin/sh
# pre-push-verification-level.sh — VLEVEL-PUSH1 (ompkit-2w7h.2).
# A push whose range holds a non-exempt commit with no verification level in
# its subject is refused, naming the sha and subject. The fleet's documented
# private-index landing (GIT_INDEX_FILE + hash-object + commit-tree) never runs
# the commit-msg hook, so commit-tree commits reach the push with no level
# unless a pre-push member judges the range. Merge, revert and fixup commits
# stay exempt, matching the paired commit-msg member
# (hooks.d/commit-msg/41-omp-kit-commit-msg-vlevel, canonical source
# scripts/commit-msg-verification-level.sh), which closes the same rule at
# commit time. VLEVELGAP1: the pre-push member alone only strands level-less
# commits at push, so --check refuses a repo with one member and not the other,
# and VLEVELDRIFT1: the installed chain member refuses every push while its
# paired commit-msg member is missing or differs from CM_SHA256.
#
# The level and exempt patterns below are byte-identical in intent to that
# hook's level_of()/exempt(): LEVELS=(pending selftest test mutation oracle
# live); a subject claims one via "[level]", "<level> pending|verified" or
# "<level>-level"; exempt subjects match ^(Merge |Revert |fixup! |squash! ).
# If the commit-msg hook changes, update both and re-run --selftest.
#
# Usage:
#   pre-push-verification-level.sh --repo DIR --base SHA --tip SHA
#       refuse (exit 4) when git rev-list TIP --not BASE holds a non-exempt
#       level-less commit. BASE is the exclusion floor (the remote sha).
#   pre-push-verification-level.sh --pre-push [<remote-name>] [--repo DIR]
#       pre-push hook body: read "<lref> <lsha> <rref> <rsha>" lines on stdin
#       and check each pushed range. Deletions pass; a zero remote sha (new
#       ref) is judged against the remote-tracking refs of <remote-name>.
#   pre-push-verification-level.sh --check [REPO]
#       both installed chain members (pre-push 41 and paired commit-msg 41)
#       present, executable and current (exit 3), like
#       install-commit-msg-bead.sh --check. Prints "hooks fresh" on pass.
#   pre-push-verification-level.sh --selftest
#       planted temp-repo proof: (a) level-less commit-tree push refused and
#       origin unchanged; (b) same with [pending] pushed; (c) levelless merge
#       pushed; (d) empty range passes; (e) --check refuses a repo with the
#       pre-push member but no paired commit-msg member; (f) --check passes
#       with both members fresh. A mutant with the member skipped fails
#       (a), proving the member is the catcher.
#       (g) GATE1-B: a pushed commit deleting the canonical gate source still
#       leaves a level-less tip refused (installed code judges, never pushed
#       content); a no-op'ed installed member passes (a), proving the
#       installed member is the authority.
#       (h) VLEVELDRIFT1: the installed chain member refuses a leveled push
#       when the paired commit-msg member is missing or stale and passes it
#       with both present; a mutant without the paired check passes the
#       missing case. All fixtures live under
#       "${TMPDIR:-/tmp}" and are removed on exit.
#       (i) PUSHADMIT2 (ompkit-fp72.120.14.4): a reviewed, applied history
#       plan (tests/cli/ref-txn-witness-fixtures.py) rewriting main and the
#       non-branch writable ref refs/backup/x: the backup ref's mapped new
#       root with a level-less subject is admitted; an unmapped extra commit
#       on it, a wrong new oid and a stale lease are refused by the witness;
#       once origin holds a new root, a later leveled push on main or the
#       backup ref is ordinary again. A mutant witness that routes only
#       refs/heads/main refuses the reviewed backup push, and a mutant with the
#       PUSHADMIT1 claim rule (any descendant of the new root) refuses the
#       ordinary later main push.
set -u

SELF=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)/$(basename -- "$0")
MEMBER="hooks.d/pre-push/41-omp-kit-pushed-vlevel"
# Paired commit-msg close (VLEVELGAP1): the commit-time close for the same rule.
# Canonical source ships beside this file as commit-msg-verification-level.sh;
# CM_SHA256 pins its bytes so the installed member (no source beside it) can
# still judge the paired close stale. Re-pin when that source changes; the
# selftest refuses a pin that differs from the shipped source. COMMITMERGE1
# folded the 41 commit-msg member into the 55 aggregator; the paired close is
# either the old executable member or the aggregator helper beside 55.
CM_MEMBER="hooks.d/commit-msg/41-omp-kit-commit-msg-vlevel"
CM_SHA256="07b3208b91f8b01f2966abeb1faf2493b5e4c938ae262d781da278c57a161b98"

sha256_of() {
	if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

paired_fresh() {
	# paired_fresh PATH: the paired commit-msg close exists and carries the pinned
	# canonical bytes; names the failure otherwise. COMMITMERGE1 accepts the
	# folded close: the 55 aggregator (executable) with its helper copy
	# scripts/commit-msg-verification-level.sh (non-executable, same sha) beside it.
	if [ -x "$1" ] && [ "$(sha256_of "$1")" = "$CM_SHA256" ]; then return 0; fi
	chain_dir=$(dirname -- "$1")
	for helper in "$chain_dir/scripts/commit-msg-verification-level.sh" "$chain_dir/commit-msg-verification-level.sh"; do
		if [ -x "$chain_dir/55-omp-kit-commit-gate" ] && [ -f "$helper" ] && [ "$(sha256_of "$helper")" = "$CM_SHA256" ]; then return 0; fi
	done
	if [ ! -x "$1" ] && [ ! -f "$chain_dir/scripts/commit-msg-verification-level.sh" ] && [ ! -f "$chain_dir/commit-msg-verification-level.sh" ]; then
		printf 'pre-push-verification-level: MISSING paired commit-msg member: %s (install executable copy of scripts/commit-msg-verification-level.sh)\n' "$1" >&2
		return 1
	fi
	printf 'pre-push-verification-level: STALE paired commit-msg member: %s differs from canonical sha256 %s\n' "$1" "$CM_SHA256" >&2
	return 1
}

level_of() {
	# prints the level claimed by the subject, or nothing; mirrors
	# commit-msg-verification-level.sh level_of()
	subject="$1"
	for lv in pending selftest test mutation oracle live; do
		if printf '%s' "$subject" | grep -qiE "\[${lv}\]|\b${lv}[- ](pending|verified)\b|\b${lv}-level\b"; then
			printf '%s' "$lv"
			return 0
		fi
	done
	return 1
}

is_exempt() {
	# mirrors commit-msg-verification-level.sh exempt()
	printf '%s' "$1" | grep -qiE '^(Merge |Revert |fixup! |squash! )'
}

reviewed_commits() {
	# reviewed_commits REPO TIP RREF RSHA: PUSHADMIT1 (ompkit-fp72.120.16.221). With no reviewed plan copy
	# (<git-common-dir>/omp-kit/history-review/*.plan.json) return 3 and spawn nothing. Otherwise
	# ref-txn-witness.py push-admit decides: 3 keeps the ordinary range, 0 prints the range minus the
	# reviewed rewrite's mapped counterparts, anything else refuses the push.
	common=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 3
	for plan in "$common"/omp-kit/history-review/*.plan.json; do
		[ -e "$plan" ] || return 3
		break
	done
	dir=${SELF%/*}
	for w in "$dir" "$dir/../reference-transaction"; do
		if [ -f "$w/ref-txn-witness.py" ]; then
			# A literal -c runner keeps the Python argv statically judged (staged-pysafe); the reader is cwd-bound to the repo.
			(CDPATH='' cd -- "$1" && python3 -B -c 'import runpy, sys; sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$w/ref-txn-witness.py" push-admit "$2" "$3" "$4" -- "$2" --not "$4")
			return $?
		fi
	done
	return 3
}

check_range() {
	# check_range REPO BASE TIP [RREF]: refuse when the range holds a non-exempt
	# level-less commit. Empty ranges pass. RREF (pre-push only) enables the
	# reviewed-rewrite route for a concrete remote sha BASE.
	repo="$1" base="$2" tip="$3" wrc=3
	if [ -n "${4:-}" ]; then
		commits=$(reviewed_commits "$repo" "$tip" "$4" "$base")
		wrc=$?
		if [ "$wrc" != "0" ] && [ "$wrc" != "3" ]; then
			printf 'pre-push-verification-level: REFUSED %s -> %s: a reviewed history plan claims this push and its witness refused (exit %s)\n' "$tip" "$4" "$wrc" >&2
			return 4
		fi
	fi
	if [ "$wrc" = "3" ]; then
		commits=$(git -C "$repo" rev-list "$tip" --not "$base" 2>/dev/null) || {
			printf 'pre-push-verification-level: cannot list range %s --not %s\n' "$tip" "$base" >&2
			return 2
		}
	fi
	for sha in $commits; do
		subject=$(git -C "$repo" log --format=%s -n 1 "$sha" 2>/dev/null) || {
			printf 'pre-push-verification-level: cannot read %s\n' "$sha" >&2
			return 2
		}
		if is_exempt "$subject"; then
			continue
		fi
		if level_of "$subject" >/dev/null 2>&1; then
			continue
		fi
		printf 'pre-push-verification-level: REFUSED %s subject=%s\n' "$sha" "$subject" >&2
		printf '  a pushed commit subject must say what it PROVED: [pending], [selftest], [test], [mutation], [oracle] or [live].\n' >&2
		printf '  merge, revert and fixup commits are exempt. Land private-index commits only after\n' >&2
		printf '  GIT_INDEX_FILE=<idx> git hook run commit-msg -- <msgfile> exits 0 for the same message.\n' >&2
		return 4
	done
	return 0
}

pre_push() {
	# pre_push REMOTE REPO: check every pushed range from stdin
	remote="${1:-origin}" repo="$2" rc=0 line=""
	# VLEVELDRIFT1: as an installed chain member, refuse the push while the
	# paired commit-msg member is missing or stale (the rule must close at
	# commit time too, not only strand commits here).
	case "$SELF" in
		*/hooks.d/pre-push/41-omp-kit-pushed-vlevel)
			paired_fresh "${SELF%/hooks.d/pre-push/*}/$CM_MEMBER" || {
				printf 'pre-push-verification-level: REFUSED push: repair with install-commit-msg-bead.sh, then push again\n' >&2
				return 4
			}
			;;
	esac
	while IFS= read -r line || [ -n "$line" ]; do
		# shellcheck disable=SC2086
		set -- $line
		[ $# -eq 4 ] || continue
		lsha="$2" rsha="$4" rref="$3"
		case "$lsha" in
			0000000000000000000000000000000000000000) continue ;; # deletion: nothing to judge
		esac
		case "$rsha" in
			0000000000000000000000000000000000000000)
				# VLEVELREMOTE1: the live chain can hand the member the remote URL or the
				# repository path instead of a remote name. `--remotes=<URL|path>` matches
				# no ref, so the exclusion floor vanished and the whole history was judged:
				# a new branch above current main was refused on an already-landed commit
				# (2a1a5589, an ancestor of origin/main) and no seat could push a wip/
				# branch at all.
				#
				# The floor must never be WIDER than the remote being pushed to. Bare
				# `--remotes` means every remote, so a level-less commit that only a second
				# remote covers would be excluded and the push admitted - a silent widening
				# measured at review (rev-list TIP --not --remotes=origin -> 2, --not
				# --remotes -> 1).
				#
				# Review finding on this change, 2026-12-14: substituting
				# `origin` when the pushed remote is NOT origin is the same widening by
				# another name. `git push <url> <branch>` hands the hook the URL as argv 1,
				# and a level-less commit that exists only on origin was then excluded from
				# a push to a repository that lacks it - measured at review, base refused
				# rc=4 and this file admitted rc=0. So the raw value is kept: an
				# unrecognised remote matches no ref, nothing is excluded, and the refusal
				# stays loud rather than quietly excluding something.
				#
				# VLEVELURLFLOOR1 (ompkit-vlevelurlfloor1-ya6oc): the raw form is still
				# wrong for `git push <url> <branch>`, which hands the hook the URL as both
				# arguments. The URL matches no remote name, the floor is EMPTY, and all
				# history is judged: measured at review on real history, a clean URL push
				# above a level-less landed ancestor is refused (base admitted rc=0).
				#
				# Resolve the argument to the configured remote that carries it, so the
				# floor is that remote's own refs - neither wider nor narrower. A value that
				# matches no configured URL keeps the raw form and fails closed.
				#
				# The match is exact, which leaves hazard 3 in place for a shape that names
				# the same repository differently: a trailing slash, file:// against a plain
				# path, a case difference, a missing .git, a pushurl-only remote, or a
				# url.<base>.insteadOf rewrite. All of those keep the raw form and fail
				# closed - a refusal, never an admission - and they are listed here so the
				# next reader does not assume the resolution is complete.
				#
				# Review finding, third round: resolving a VALUE that is already a remote
				# NAME is the widening this branch exists to prevent. If some other remote's
				# configured URL happens to be the string `origin`, a push to `origin` would
				# have taken that remote's refs as its floor. So a name that is itself a
				# configured remote is never resolved through URLs.
				resolved=""
				if ! git -C "$repo" config --get "remote.$remote.url" >/dev/null 2>&1 &&
					! git -C "$repo" config --get "remote.$remote.pushurl" >/dev/null 2>&1; then
					resolved=$(git -C "$repo" config --get-regexp '^remote\..*\.url$' 2>/dev/null | while IFS=' ' read -r key url; do
						[ "$url" = "$remote" ] || continue
						name=${key#remote.}
						printf '%s' "${name%.url}"
						break
					done)
				fi
				if [ -n "$resolved" ]; then base="--remotes=$resolved"; else base="--remotes=$remote"; fi
				rref=""
				;;
			*) base="$rsha" ;;
		esac
		# shellcheck disable=SC2086
		check_range "$repo" $base "$lsha" "$rref" || rc=$?
	done
	return "$rc"
}

do_check() {
	# do_check REPO: both members must exist, be executable and be current;
	# a repo with one member and not the other is refused (VLEVELGAP1: the
	# pre-push member alone only strands level-less commits at push; the
	# commit-msg member closes the same rule at commit time).
	# Mirrors installer --check language: MISSING / STALE / hooks fresh.
	repo="$1"
	hooks=$(git -C "$repo" rev-parse --git-path hooks 2>/dev/null) || {
		printf 'pre-push-verification-level: %s is not a git repo\n' "$repo" >&2
		return 2
	}
	case "$hooks" in /*) ;; *) hooks="$repo/$hooks" ;; esac
	dest="$hooks/$MEMBER"
	stale=0
	if [ ! -x "$dest" ]; then
		printf 'pre-push-verification-level: MISSING installed member: %s\n' "$dest" >&2
		stale=1
	elif ! cmp -s "$SELF" "$dest"; then
		printf 'pre-push-verification-level: STALE installed member: %s differs from %s\n' "$dest" "$SELF" >&2
		stale=1
	fi
	paired_fresh "$hooks/$CM_MEMBER" || stale=1
	if [ "$stale" -ne 0 ]; then return 3; fi
	printf 'pre-push-verification-level: hooks fresh in %s\n' "$repo"
	return 0
}

do_selftest() {
	# Sourced here, not at the top: the installed hook (and the fixture copies below) run without kitlib beside them.
	# shellcheck source=scripts/kitlib-tmp.sh
	. "${SELF%/*}/kitlib-tmp.sh"
	root='' # assigned by kitlib_tmp via eval
	kitlib_tmp root vlevel-selftest || exit 2
	pass=0 fail=0
	# VLEVELCOUNT1: a deleted case must FAIL the run, not just lower a number. A fourth review of
	# this file measured the hole: deleting the fixture line that parks the level-less commit made
	# case (j) pass on the very build it exists to catch, deleting one case block printed the same
	# clean line as the control, and nothing in the repository compares this total to anything. So
	# the count is pinned here; adding a case means raising this number in the same edit.
	EXPECTED_CASES=25
	ok() { printf 'selftest: PASS %s\n' "$1"; pass=$((pass + 1)); }
	bad() { printf 'selftest: FAIL %s\n' "$1"; fail=$((fail + 1)); }

	mkfixture() {
		# mkfixture NAME: bare origin + work clone with the member installed
		# as the pre-push hook; echoes the work dir.
		name="$1"
		git init -q --bare "$root/$name.git" || return 1
		git init -q -b main "$root/$name" || return 1
		(cd "$root/$name" && git config user.email t@t && git config user.name t \
			&& git commit -q --allow-empty -m "seed [test]" \
			&& git remote add origin "$root/$name.git" \
			&& git push -q origin main) || return 1
		cp "$SELF" "$root/$name/.git/hooks/pre-push" || return 1
		chmod +x "$root/$name/.git/hooks/pre-push" || return 1
		printf '%s' "$root/$name"
	}

	# (a) level-less commit-tree push: refused, origin unchanged
	w=$(mkfixture a) || { bad "fixture a setup"; w=""; }
	if [ -n "$w" ]; then
		before=$(git --git-dir="$root/a.git" rev-parse refs/heads/main)
		nt=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "quiet landing without a level") || nt=""
		(cd "$w" && git update-ref refs/heads/main "$nt")
		out=$(cd "$w" && git push origin main 2>&1); rc=$?
		after=$(git --git-dir="$root/a.git" rev-parse refs/heads/main)
		if [ "$rc" -ne 0 ] && [ "$after" = "$before" ]; then
			case "$out" in *"$nt"*) ok "(a) level-less commit-tree refused naming sha, origin unchanged" ;; *) bad "(a) refused but sha not named" ;; esac
		else
			bad "(a) level-less commit-tree push not refused (rc=$rc origin moved)"
		fi
	fi

	# (b) same commit with [pending]: pushed
	w=$(mkfixture b) || { bad "fixture b setup"; w=""; }
	if [ -n "$w" ]; then
		nt=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "quiet landing [pending]") || nt=""
		(cd "$w" && git update-ref refs/heads/main "$nt" && git push -q origin main 2>/dev/null); rc=$?
		after=$(git --git-dir="$root/b.git" rev-parse refs/heads/main)
		if [ "$rc" -eq 0 ] && [ "$after" = "$nt" ]; then ok "(b) [pending] commit-tree pushed"; else bad "(b) [pending] commit-tree not pushed"; fi
	fi

	# (c) merge commit without a level: pushed
	w=$(mkfixture c) || { bad "fixture c setup"; w=""; }
	if [ -n "$w" ]; then
		(cd "$w" && git checkout -qb side && git commit -q --allow-empty -m "side work [test]" \
			&& git checkout -q main && git merge -q --no-ff -m "Merge branch 'side'" side \
			&& git push -q origin main 2>/dev/null); rc=$?
		if [ "$rc" -eq 0 ]; then ok "(c) levelless merge pushed"; else bad "(c) levelless merge refused"; fi
	fi

	# (d) empty range passes
	w=$(mkfixture d) || { bad "fixture d setup"; w=""; }
	if [ -n "$w" ]; then
		sha=$(cd "$w" && git rev-parse HEAD)
		if printf 'refs/heads/main %s refs/heads/main %s\n' "$sha" "$sha" | (cd "$w" && sh "$SELF" --pre-push origin --repo "$w"); then
			ok "(d) empty range passes"
		else
			bad "(d) empty range refused"
		fi
	fi

	# mutant: member skipped -> (a) is NOT refused (the catcher is gone)
	w=$(mkfixture m) || { bad "mutant fixture setup"; w=""; }
	if [ -n "$w" ]; then
		rm "$w/.git/hooks/pre-push"
		nt=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "quiet landing without a level") || nt=""
		(cd "$w" && git update-ref refs/heads/main "$nt" && git push -q origin main 2>/dev/null); rc=$?
		if [ "$rc" -eq 0 ]; then ok "mutant without member fails (a): push unrefused"; else bad "mutant unexpectedly refused (a)"; fi
	fi

	cm_src="${SELF%/*}/commit-msg-verification-level.sh"
	# pin: CM_SHA256 must equal the shipped canonical commit-msg source
	if [ -f "$cm_src" ] && [ "$(sha256_of "$cm_src")" = "$CM_SHA256" ]; then
		ok "(pin) CM_SHA256 equals shipped commit-msg-verification-level.sh"
	else
		bad "(pin) CM_SHA256 differs from $cm_src or the source is missing"
	fi

	chain() {
		# chain NAME: fixture with the pre-push member at its chain path and
		# the paired commit-msg member present; echoes the work dir.
		w=$(mkfixture "$1") || return 1
		mkdir -p "$w/.git/hooks/hooks.d/pre-push" "$w/.git/hooks/hooks.d/commit-msg" || return 1
		mv "$w/.git/hooks/pre-push" "$w/.git/hooks/hooks.d/pre-push/$(basename -- "$MEMBER")" || return 1
		cp "$cm_src" "$w/.git/hooks/hooks.d/commit-msg/$(basename -- "$CM_MEMBER")" || return 1
		chmod +x "$w/.git/hooks/hooks.d/commit-msg/$(basename -- "$CM_MEMBER")" || return 1
		printf '%s' "$w"
	}

	# (e) --check refuses a repo with the pre-push member but no paired member
	w=$(chain e) || { bad "fixture e setup"; w=""; }
	if [ -n "$w" ]; then
		rm "$w/.git/hooks/hooks.d/commit-msg/$(basename -- "$CM_MEMBER")"
		sh "$SELF" --check "$w" >/dev/null 2>&1; rc=$?
		if [ "$rc" -eq 3 ]; then ok "(e) half-installed repo refused by --check"; else bad "(e) --check rc=$rc want 3"; fi
	fi

	# (f) --check passes with both members fresh
	w=$(chain f) || { bad "fixture f setup"; w=""; }
	if [ -n "$w" ]; then
		if sh "$SELF" --check "$w" >/dev/null 2>&1; then ok "(f) both members fresh passes --check"; else bad "(f) both members fresh refused by --check (rc=$?)"; fi
	fi

	# (g) GATE1-B no self-weakening: a pushed commit that deletes the
	# canonical gate source is still judged by the installed (base) member,
	# so a level-less tip in the same push is refused and origin is unchanged.
	w=$(mkfixture g) || { bad "fixture g setup"; w=""; }
	if [ -n "$w" ]; then
		before=$(git --git-dir="$root/g.git" rev-parse refs/heads/main)
		(cd "$w" && mkdir -p scripts && cp "$SELF" scripts/pre-push-verification-level.sh \
			&& git add -A && git commit -q -m "ship canonical gate source [test]" \
			&& git rm -q scripts/pre-push-verification-level.sh \
			&& git commit -q -m "delete the gate step [test]") || w=""
	fi
	if [ -n "$w" ]; then
		nt=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "quiet landing without a level") || nt=""
		(cd "$w" && git update-ref refs/heads/main "$nt")
		out=$(cd "$w" && git push origin main 2>&1); rc=$?
		after=$(git --git-dir="$root/g.git" rev-parse refs/heads/main)
		if [ "$rc" -ne 0 ] && [ "$after" = "$before" ]; then
			case "$out" in *"$nt"*) ok "(g) gate-deleting push still refused naming sha, origin unchanged" ;; *) bad "(g) refused but sha not named" ;; esac
		else
			bad "(g) gate-deleting push not refused (rc=$rc origin moved): self-weakening"
		fi
	fi

	# mutant: member no-op'ed -> (a) PASSES (the installed member is the
	# authority; weakening installed code weakens judgment, pushed content cannot)
	w=$(mkfixture n) || { bad "mutant no-op fixture setup"; w=""; }
	if [ -n "$w" ]; then
		printf '#!/bin/sh\nexit 0\n' >"$w/.git/hooks/pre-push"
		chmod +x "$w/.git/hooks/pre-push"
		nt=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "quiet landing without a level") || nt=""
		(cd "$w" && git update-ref refs/heads/main "$nt" && git push -q origin main 2>/dev/null); rc=$?
		if [ "$rc" -eq 0 ]; then ok "mutant no-op member fails (a): push unrefused"; else bad "mutant no-op member unexpectedly refused (a)"; fi
	fi

	# (h) VLEVELDRIFT1: the installed chain member judges its paired member
	# on every push. leveled() feeds one [test] commit range to MEMBERFILE.
	leveled() {
		nt=$(cd "$1" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "leveled landing [test]") || return 9
		base=$(cd "$1" && git rev-parse HEAD)
		printf 'refs/heads/main %s refs/heads/main %s\n' "$nt" "$base" | (cd "$1" && sh "$2" --pre-push origin --repo "$1" >/dev/null 2>&1)
	}
	w=$(chain h) || { bad "fixture h setup"; w=""; }
	if [ -n "$w" ]; then
		pm="$w/.git/hooks/hooks.d/pre-push/$(basename -- "$MEMBER")"
		cm="$w/.git/hooks/hooks.d/commit-msg/$(basename -- "$CM_MEMBER")"
		leveled "$w" "$pm"; rc=$?
		if [ "$rc" -eq 0 ]; then ok "(h) both members present: leveled push passes"; else bad "(h) both present refused (rc=$rc)"; fi
		printf '\n# drift\n' >>"$cm"
		leveled "$w" "$pm"; rc=$?
		if [ "$rc" -eq 4 ]; then ok "(h) stale paired member: push refused"; else bad "(h) stale paired member rc=$rc want 4"; fi
		rm "$cm"
		leveled "$w" "$pm"; rc=$?
		if [ "$rc" -eq 4 ]; then ok "(h) missing paired member: push refused"; else bad "(h) missing paired member rc=$rc want 4"; fi
		# mutant: the paired check disabled -> the missing case passes
		# shellcheck disable=SC2016  # the sed pattern names the literal ${SELF%...} text
		sed 's|paired_fresh "${SELF%/hooks.d|true \|\| paired_fresh "${SELF%/hooks.d|' "$pm" >"$pm.mut" && mv "$pm.mut" "$pm"
		leveled "$w" "$pm"; rc=$?
		if [ "$rc" -eq 0 ]; then ok "mutant without paired check passes missing case"; else bad "mutant without paired check still refused (rc=$rc)"; fi
	fi

	# (i) PUSHADMIT2: every writable ref a reviewed plan rewrites is decided by push-admit, not only main.
	fxdir="${SELF%/*}/../tests/cli"
	fx() { (CDPATH='' cd -- "$fxdir" && python3 -B ref-txn-witness-fixtures.py "$@"); }
	ct() { # ct REPO PARENT SUBJECT [TREE-OF]: a fixture commit-tree commit
		printf '%s\n' "$3" | git -C "$1" -c user.email=t@t -c user.name=t commit-tree "${4:-$2}^{tree}" -p "$2"
	}
	H=""
	if [ -f "$fxdir/ref-txn-witness-fixtures.py" ] && BUILD=$(fx build "$root"); then
		H=$(printf '%s\n' "$BUILD" | sed -n 's/^repo //p')
		R0=$(printf '%s\n' "$BUILD" | sed -n 's/^root //p')
		L1=$(printf '%s\n' "$BUILD" | sed -n 's/^l1 //p')
		L2=$(printf '%s\n' "$BUILD" | sed -n 's/^l2 //p')
		B=$(ct "$H" "$L2" "backup: work in progress without a level") && git -C "$H" update-ref refs/backup/x "$B" || H=""
	else
		bad "(i) history fixture build ($fxdir/ref-txn-witness-fixtures.py)"
	fi
	if [ -n "$H" ]; then
		if ! { fx rewrite "$H" "$H/.git/scrub.map.json" --l1 "$L1" --l2 "$L2" "$L2" "$B" >/dev/null \
			&& PLAN=$(fx plan "$H" "$H/.git/scrub.map.json" "$H/.git/scrub.plan.json" --old "$L2" --public "$R0" \
				--authority J-TEST-scrub --backup "refs/backup/x=$B") \
			&& fx approval "$H" "$H/.git/scrub.approval.json" --plan "$H/.git/scrub.plan.json" --id 51 --from independent-reviewer >/dev/null \
			&& (CDPATH='' cd -- "$H" && python3 -B -c 'import runpy, sys; sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' \
				"${SELF%/*}/ref-txn-witness.py" review --plan "$H/.git/scrub.plan.json" --reviewer independent-reviewer \
				--approval-message-id 51 --approval-file "$H/.git/scrub.approval.json") >/dev/null \
			&& [ "$(fx drive "$H" "$H/.git/scrub.plan.json" --no-lock 2>/dev/null)" = COMMITTED ]; }; then
			bad "(i) reviewed plan setup"
			H=""
		fi
	fi
	if [ -n "$H" ]; then
		NEW=${PLAN#* }
		NB=$(python3 -B -c 'import json, sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$H/.git/scrub.map.json" "$B")
		X=$(ct "$H" "$NB" "extra on the rewritten backup [test]")
		W=$(ct "$H" "$B" "wrong new root [test]" "$NB")
		S=$(ct "$H" "$B" "origin moved [test]")
		M=$(ct "$H" "$NEW" "later work on main [test]")
		# feed MEMBER LINE: the member as git runs it, with the pusher named; stderr kept for reasons
		feed() { printf '%s\n' "$2" | (cd "$H" && AGENT_NAME=applier sh "$1" --pre-push origin --repo "$H" 2>"$root/i.err" >/dev/null); }
		feed "$SELF" "refs/backup/x $NB refs/backup/x $B"; rc=$?
		if [ "$rc" -eq 0 ] && grep -qF "ADMITTED reviewed rewrite push plan=${PLAN%% *} ref=refs/backup/x" "$root/i.err"; then
			ok "(i) reviewed backup-ref push admitted by the witness"
		else
			bad "(i) reviewed backup-ref push rc=$rc want 0: $(cat "$root/i.err")"
		fi
		for c in "unmapped extra commit|$X|$B|PUSH_TIP_NOT_REVIEWED_NEW_ROOT" "wrong new oid|$W|$B|PUSH_TIP_NOT_REVIEWED_NEW_ROOT" \
			"stale lease|$NB|$S|STALE_LEASE"; do
			IFS='|' read -r what tip rsha reason <<EOF
$c
EOF
			feed "$SELF" "refs/backup/x $tip refs/backup/x $rsha"; rc=$?
			if [ "$rc" -eq 4 ] && grep -qF "REFUSED $reason" "$root/i.err"; then ok "(i) backup-ref $what refused ($reason)"; else bad "(i) backup-ref $what rc=$rc want 4 $reason"; fi
		done
		feed "$SELF" "refs/backup/x $X refs/backup/x $NB"; rc=$?
		if [ "$rc" -eq 0 ] && ! grep -q ref-txn-witness "$root/i.err"; then ok "(i) published backup root: later push ordinary"; else bad "(i) published backup root: later push rc=$rc"; fi
		feed "$SELF" "refs/heads/main $M refs/heads/main $NEW"; rc=$?
		if [ "$rc" -eq 0 ] && ! grep -q ref-txn-witness "$root/i.err"; then ok "(i) published main root: later push ordinary"; else bad "(i) published main root: later push rc=$rc"; fi
		# mutant: the PUSHADMIT1 witness that routed only refs/heads/main judges the backup tip itself
		mkdir -p "$root/mut" && cp "$SELF" "${SELF%/*}/pysafe.py" "$root/mut/" \
			&& sed 's/^    if set(tip) == {"0"} or set(remote) == {"0"}:$/    if ref != MAIN or set(tip) == {"0"} or set(remote) == {"0"}:/' \
				"${SELF%/*}/ref-txn-witness.py" >"$root/mut/ref-txn-witness.py"
		if cmp -s "$root/mut/ref-txn-witness.py" "${SELF%/*}/ref-txn-witness.py"; then
			bad "mutant main-only witness did not apply"
		else
			feed "$root/mut/${SELF##*/}" "refs/backup/x $NB refs/backup/x $B"; rc=$?
			if [ "$rc" -eq 4 ] && grep -qF "REFUSED $NB subject=backup:" "$root/i.err"; then
				ok "mutant main-only witness refuses the reviewed backup push"
			else
				bad "mutant main-only witness rc=$rc want 4"
			fi
		fi
		# mutant: the PUSHADMIT1 claim rule (any tip descending from the new root, even once origin holds it)
		# refuses the ordinary later main push: the outage once origin main moved to the reviewed root
		sed 's/^            if roots is None or remote == roots\[1\]:$/            if roots is None:/' \
			"${SELF%/*}/ref-txn-witness.py" >"$root/mut/ref-txn-witness.py"
		if cmp -s "$root/mut/ref-txn-witness.py" "${SELF%/*}/ref-txn-witness.py"; then
			bad "mutant old claim rule did not apply"
		else
			feed "$root/mut/${SELF##*/}" "refs/heads/main $M refs/heads/main $NEW"; rc=$?
			if [ "$rc" -eq 4 ] && grep -qF "REFUSED PUSH_TIP_NOT_REVIEWED_NEW_ROOT $M" "$root/i.err"; then
				ok "mutant old claim rule refuses the ordinary later main push"
			else
				bad "mutant old claim rule rc=$rc want 4"
			fi
		fi
	fi

	# (j) VLEVELURLFLOOR1: a new-ref push to a remote that is NOT configured must judge the
	# whole history, so a level-less commit that only origin covers is still refused. Substituting
	# origin's floor for it admitted the push (first review), and so did taking a remote name
	# through another remote's URL (third review).
	ZERO=0000000000000000000000000000000000000000
	w=$(mkfixture j) || { bad "fixture j setup"; w=""; }
	if [ -n "$w" ]; then
		ll=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "landed without a level") || ll=""
		(cd "$w" && git update-ref refs/remotes/origin/main "$ll")
		# VLEVELCOUNT1: the fixture is part of the case. Deleting the line above made (j) pass on the
		# very build it exists to catch, silently, so the precondition is asserted independently.
		if [ "$(cd "$w" && git rev-parse --verify -q refs/remotes/origin/main)" != "$ll" ]; then
			bad "fixture j precondition: the level-less commit is not at refs/remotes/origin/main"
		fi
		tip=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p "$ll" -m "clean tip [test]") || tip=""
		rc=0
		printf 'refs/heads/new %s refs/heads/new %s\n' "$tip" "$ZERO" \
			| (cd "$w" && sh "$SELF" --pre-push ../elsewhere.git 2>"$root/j.err" >/dev/null) || rc=$?
		if [ "$rc" -eq 4 ] && grep -qF "REFUSED $ll" "$root/j.err"; then
			ok "(j) a push to an unconfigured remote does not borrow origin's floor"
		else
			bad "(j) unconfigured remote rc=$rc want 4: $(cat "$root/j.err")"
		fi
	fi

	# (k) VLEVELURLFLOOR1: a remote whose configured URL is the literal string `origin` must not
	# become the floor of a push to `origin`. A name is used as a name; only a value that is not a
	# configured remote is resolved through URLs.
	w=$(mkfixture k) || { bad "fixture k setup"; w=""; }
	if [ -n "$w" ]; then
		ll=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "landed without a level") || ll=""
		(cd "$w" && git update-ref refs/remotes/shadow/main "$ll" && git config remote.shadow.url origin)
		# VLEVELCOUNT1: same reason as (j) - losing the shadow mapping made (k) pass on the build that
		# resolves a name through another remote's URL.
		if [ "$(cd "$w" && git config --get remote.shadow.url 2>/dev/null)" != "origin" ]; then
			bad "fixture k precondition: remote.shadow.url is not the literal string origin"
		fi
		tip=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p "$ll" -m "clean tip [test]") || tip=""
		rc=0
		printf 'refs/heads/new %s refs/heads/new %s\n' "$tip" "$ZERO" \
			| (cd "$w" && sh "$SELF" --pre-push origin 2>"$root/k.err" >/dev/null) || rc=$?
		if [ "$rc" -eq 4 ] && grep -qF "REFUSED $ll" "$root/k.err"; then
			ok "(k) a remote name is never resolved through another remote's URL"
		else
			bad "(k) stolen floor rc=$rc want 4: $(cat "$root/k.err")"
		fi
	fi

	# (l) VLEVELREMOTE1: the incident this branch exists to fix, named by RoseSquirrel's non-author
	# review. The live chain calls the member as `pre-push <name> <repo path>`; the second positional
	# used to overwrite the remote, so the floor became the repo path, matched no ref, and a NEW ref
	# whose tip is already landed on the remote was refused on a level-less commit from long before.
	# Refusing a push whose own range is empty is the outage; the range here is empty by construction.
	w=$(mkfixture l) || { bad "fixture l setup"; w=""; }
	if [ -n "$w" ]; then
		ll=$(cd "$w" && tree=$(git rev-parse "HEAD^{tree}") && git commit-tree "$tree" -p HEAD -m "landed without a level") || ll=""
		(cd "$w" && git update-ref refs/remotes/origin/main "$ll")
		rc=0
		printf 'refs/heads/landed %s refs/heads/landed %s\n' "$ll" "$ZERO" \
			| (cd "$w" && sh "$SELF" --pre-push origin "$w" 2>"$root/l.err" >/dev/null) || rc=$?
		if [ "$rc" -eq 0 ]; then
			ok "(l) an already-landed tip is admitted with the chain's name+path form"
		else
			bad "(l) chain form refused an already-landed tip rc=$rc: $(cat "$root/l.err")"
		fi
	fi

	printf 'selftest: %d passed, %d failed\n' "$pass" "$fail"
	if [ "$pass" -ne "$EXPECTED_CASES" ]; then
		printf 'selftest: FAIL expected %d cases, counted %d (a case was added or removed without updating EXPECTED_CASES)\n' "$EXPECTED_CASES" "$pass"
		fail=$((fail + 1))
	fi
	[ "$fail" -eq 0 ]
}

MODE="" REPO="" BASE="" TIP="" REMOTE="origin" REMOTE_SEEN=0
while [ $# -gt 0 ]; do
	case "$1" in
		--repo) REPO=${2:-}; shift 2 ;;
		--base) BASE=${2:-}; shift 2 ;;
		--tip) TIP=${2:-}; shift 2 ;;
		--pre-push) MODE=prepush; shift ;;
		--check) MODE=check; shift ;;
		--check-pair)
			[ -n "${2:-}" ] || { printf 'pre-push-verification-level: --check-pair needs a hooks root\n' >&2; exit 2; }
			MODE=pair PAIR_ROOT=$2; shift 2 ;;
		--selftest) MODE=selftest; shift ;;
		--) shift; break ;;
		-*) printf 'pre-push-verification-level: unknown argument %s\n' "$1" >&2; exit 2 ;;
		# A bare positional after --check is the repo (usage: --check [REPO]);
		# elsewhere it is the remote name for --pre-push passthrough.
		# VLEVELREMOTE1: git calls the member as "pre-push <name> <url>" and the live chain
		# can hand it "<name> <repo path>". Only the FIRST bare positional names the remote;
		# a second one used to overwrite it, so a new-ref push built --remotes=<url|path>,
		# matched no ref, lost its exclusion floor and refused an already-landed commit.
		*) if [ "$MODE" = "check" ] && [ -z "$REPO" ]; then REPO="$1"
		   elif [ "$REMOTE_SEEN" = 1 ]; then :
		   else REMOTE="$1" REMOTE_SEEN=1
		   fi; shift ;;
	esac
done
case "$MODE" in
	prepush)
		[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel 2>/dev/null) || {
			printf 'pre-push-verification-level: --pre-push needs --repo DIR or a checkout cwd\n' >&2
			exit 2
		}
		pre_push "$REMOTE" "$REPO"
		;;
	check) do_check "${1:-${REPO:-.}}" ;;
	pair) paired_fresh "$PAIR_ROOT/$CM_MEMBER" ;;
	selftest) do_selftest ;;
	*)
		# No mode flags: behave as the installed pre-push member (git calls
		# the hook as "pre-push <name> <url>" with push lines on stdin). An
		# explicit --repo/--base/--tip triple selects the direct check.
		if [ -n "$REPO" ] && [ -n "$BASE" ] && [ -n "$TIP" ]; then
			check_range "$REPO" "$BASE" "$TIP"
		else
			[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel 2>/dev/null) || {
				printf 'usage: pre-push-verification-level.sh --repo DIR --base SHA --tip SHA | [--pre-push [REMOTE] [--repo DIR]] | --check [REPO] | --selftest\n' >&2
				exit 2
			}
			pre_push "$REMOTE" "$REPO"
		fi
		;;
esac
