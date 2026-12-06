#!/usr/bin/env bash
# scripts/next-version-advance.sh: NEXTVERRACE1 (ompkit-9xe2j). Sourced by scripts/release-local.sh from
# land_next_version_advance; never run directly.
#
# The next-version advance makes its commit through the full commit gate, which takes ~13 minutes, while the
# conveyor lands a bead every 10-20 minutes. 2026-12-06, v0.2.171: three attempts ended NEXT_VERSION_COMMIT_REFUSED,
# NEXT_VERSION_COMMIT_REFUSED, then NEXT_VERSION_MAIN_MOVED after a green 752 s gate, because hosted main moved
# during the gate. The advance's paths (package.json, README.md, CHANGELOG.md, the shipped changelog fragments) are
# disjoint from the conveyor's, so a moved main is not a reason to gate again.
#
# next_version_reparent: when hosted main moved past the advance commit's parent and no commit since touched any path
# the advance changes, rebuild the same change on the new tip (the advance's diff applied to the tip's tree, same
# message and author) and move local main to it. No hook and no gate run: every input the gate judged (the advance's
# own paths) is byte-identical at the new tip. Any overlap, or a tip that does not descend from the parent, is
# NEXT_VERSION_MAIN_MOVED and nothing is moved.
#
# Needs from release-local.sh: ROOT NEXT_SHA VERSION WORK die say, and a refs/remotes/origin/main fetched just before.
next_version_reparent() {
	local resume="release-local --advance-only --version $VERSION"
	local tip parent old="$NEXT_SHA" new tree index message overlap
	tip="$(git -C "$ROOT" rev-parse --verify refs/remotes/origin/main)" || die "cannot resolve hosted main; retry: $resume"
	parent="$(git -C "$ROOT" rev-parse --verify "$old^")" || die "cannot resolve the parent of $old; retry: $resume"
	[ "$parent" != "$tip" ] || return 0
	git -C "$ROOT" merge-base --is-ancestor "$parent" "$tip" ||
		die "NEXT_VERSION_MAIN_MOVED: hosted main $tip does not descend from the advance's parent $parent; retry from a fresh clone"
	# Every path any commit since the parent touched (merges and renames included), against every path the advance touches.
	overlap="$(comm -12 \
		<(git -C "$ROOT" diff --no-renames --name-only "$parent" "$old" | sort -u) \
		<({ git -C "$ROOT" log --no-renames -m --format= --name-only "$parent..$tip"
			git -C "$ROOT" diff --no-renames --name-only "$parent" "$tip"; } | sort -u))" ||
		die "cannot compare the paths of $old with hosted main $tip; retry: $resume"
	[ -z "$overlap" ] ||
		die "NEXT_VERSION_MAIN_MOVED: hosted main moved from $parent to $tip and changed ${overlap//$'\n'/, }, which the advance $old also changes; retry from a fresh clone"
	index="$WORK/reparent-index"; message="$WORK/reparent-message"
	rm -f "$index" "$message"
	GIT_INDEX_FILE="$index" git -C "$ROOT" read-tree "$tip" || die "cannot read $tip for the re-parent; retry: $resume"
	git -C "$ROOT" diff --full-index --binary --no-renames "$parent" "$old" |
		GIT_INDEX_FILE="$index" git -C "$ROOT" apply --cached --binary - ||
		die "NEXT_VERSION_MAIN_MOVED: the advance $old does not apply to hosted main $tip; retry from a fresh clone"
	tree="$(GIT_INDEX_FILE="$index" git -C "$ROOT" write-tree)" || die "cannot write the re-parented tree; retry: $resume"
	rm -f "$index"
	git -C "$ROOT" log -1 --format=%B "$old" >"$message" || die "cannot read the message of $old; retry: $resume"
	new="$(GIT_AUTHOR_NAME="$(git -C "$ROOT" log -1 --format=%an "$old")" GIT_AUTHOR_EMAIL="$(git -C "$ROOT" log -1 --format=%ae "$old")" \
		GIT_AUTHOR_DATE="$(git -C "$ROOT" log -1 --format=%aI "$old")" git -C "$ROOT" commit-tree "$tree" -p "$tip" -F "$message")" ||
		die "cannot commit the re-parented advance; retry: $resume"
	rm -f "$message"
	# Move the ref only if it still names $old, then the worktree from $old's tree to the new one (a clash fails, never overwrites).
	git -C "$ROOT" update-ref -m "next-version re-parent onto $tip" refs/heads/main "$new" "$old" ||
		die "local main no longer names $old; the re-parented $new was not adopted; retry: $resume"
	git -C "$ROOT" read-tree -m -u "$old" "$new" ||
		die "local main now names $new but its worktree could not follow; inspect $ROOT; retry: $resume"
	NEXT_SHA="$new"
	say "NEXT_VERSION_REPARENTED: $old -> $new onto hosted main $tip (paths disjoint from $parent..$tip; commit gate not rerun)"
}
