#!/bin/sh
# check-stale-worktree.sh MSGFILE — commit-msg member (STALEWT1, ompkit-fp72.120.10; STALEWT2 fp72.123).
# Refuses a commit that would revert lines already landed in HEAD. Two rules:
#   (a) stale: a removed line blamed to a commit NEWER than the file's last
#       worktree write (the worktree predates the landing);
#   (b) foreign-bead: a removed line blamed to a commit carrying a `Bead:`
#       trailer different from this message's bead, unless the blamed sha is
#       declared with a `Revert: <sha>` or `Supersedes: <sha>` trailer line.
#       Judged per staged hunk in two steps (STALEEXACT1 rework,
#       ompkit-1ra0d.132):
#       R1, always on: a hunk that re-adds the blamed commits' pre-image is
#       a revert regardless of what else it adds — the combined pre-image
#       (non-empty) is a sub-multiset of the hunk's added lines, compared
#       after trimming trailing whitespace, count-aware. A hunk that adds no
#       replacement is a pure deletion, and is a revert when the staged file
#       blob restores a version of the path that existed before the blamed
#       commit. A replacement with a new value is not a revert. Only Revert:
#       or Supersedes: admits an R1 revert; an Authored-On base never does.
#       R2, everything else: an edit to new content, or a deletion of lines
#       a peer only added, is exempt only by provenance, not by bytes. A
#       blamed commit already contained in the message's single
#       `Authored-On: <sha>` base (ancestor of or equal to it, with the base
#       itself an ancestor of or equal to HEAD) passes. In a non-linked tree
#       with no Authored-On claim, HEAD is the default R2 base; the hook
#       records that trailer only after the whole commit passes. Linked
#       sources still need an explicit base. A base before the blamed commit,
#       an unparseable, unknown, or off-history sha, or several different
#       Authored-On values, grant no exemption.
# Same-bead rework passes silently. Pure additions pass. Unborn HEAD passes.
# Not judged: lines re-added byte-identically in the same commit at least as
# often as removed (moves, count-aware; rule (b) only — rule (a) still fires
# on stale mtimes, so re-adding elsewhere launders nothing), and tracker
# export regenerations that lose no issue row (every removed row's issue id
# still present in the staged file; any lost id falls through, fail closed).
# A same-file, same-hunk re-add with strictly deeper indentation can also
# preserve a line under both rules, but never exempts a landed pre-image.
# Reads the effective tree through the index (GIT_INDEX_FILE is respected, so
# `git commit --only` temporary indexes are judged). Renames are read as
# delete+add (no -M follow): the delete side is judged by the rules above.
# Exit 1 refuses the commit, naming path, sha and subject.
set -u
msg=${1:?usage: check-stale-worktree.sh MSGFILE or --review}
review=0
[ "$msg" != --review ] || review=1
root=$(git rev-parse --show-toplevel) || { printf 'stale-worktree: not inside a work tree\n' >&2; exit 1; }
# STALELOCK1 (ompkit-fp72.120.16.229, from CFS cfs-y4jwx): git holds the
# index lock for the whole hook run. A commit killed mid-hook (tool timeout,
# agent deadline) leaves .git/index.lock with no holder and blocks every
# later commit. GITLOCK1 (src/index-lock.ts reapLockFile) refuses non-empty
# locks, and a killed commit's lock holds the new index, so this member
# reaps its OWN orphan under GITLOCK1's gates plus two owner gates:
#   (1) the git that started this hook (nearest git ancestor) is dead;
#   (2) the lock was not modified after this hook started. Age bound: our
#       git wrote its lock before running hooks, so anything newer belongs
#       to another git; this replaces GITLOCK1's 120 s, which a lock killed
#       seconds ago never reaches;
#   (3) lsof: no process has the lock open (lsof missing/erroring: keep);
#   (4) no live git process has its cwd in this worktree (index writers);
#   (5) inode/size/mtime unchanged since judged.
# Then, like GITLOCK1: rename aside to <lock>.stale-<utc> (never unlink),
# under the .omp-kit-index-lock-mover guard, one ledger row in
# $HOME/.local/state/omp-kit/index-lock-ledger.jsonl, evidence on stderr.
# A group SIGKILL cannot be trapped; `omp-kit scratch index-lock` remains.
stalelock_owner=""
stalelock_marker=""
stalelock_comm_is_git() {
	case "$(ps -p "$1" -o comm= 2>/dev/null)" in git | */git | git-*) return 0 ;; esac
	return 1
}
stalelock_find_owner() {
	p=$PPID n=0
	while [ "${p:-0}" -gt 1 ] && [ "$n" -lt 8 ]; do
		stalelock_comm_is_git "$p" && { stalelock_owner=$p; return 0; }
		p=$(ps -p "$p" -o ppid= 2>/dev/null | tr -d ' ')
		n=$((n + 1))
	done
	return 1
}
# shellcheck disable=SC2317,SC2329 # reached through the EXIT/signal traps
# GNU stat first: on GNU, `stat -f` is filesystem status and succeeds with the wrong fields; BSD stat refuses -c.
stalelock_ident() { stat -c '%i %s %Y' "$1" 2>/dev/null || stat -f '%i %z %m' "$1" 2>/dev/null; }
# shellcheck disable=SC2317,SC2329 # reached through the EXIT/signal traps
stalelock_reap_one() {
	lf=$1
	[ -f "$lf" ] || return 0
	[ -n "$(find "$lf" -newer "$stalelock_marker" 2>/dev/null)" ] && return 0
	id1=$(stalelock_ident "$lf") || return 0
	command -v lsof > /dev/null 2>&1 || return 0
	held=$(lsof -- "$lf" 2>&1); lrc=$?
	[ "$lrc" -eq 1 ] && [ -z "$held" ] || return 0
	cwds=$(lsof -a -c git -d cwd -Fn 2>&1); lrc=$?
	{ [ "$lrc" -eq 0 ] || { [ "$lrc" -eq 1 ] && [ -z "$cwds" ]; }; } || return 0
	printf '%s\n' "$cwds" | grep -q -e "^n$root\$" -e "^n$root/" && return 0
	[ "$(stalelock_ident "$lf")" = "$id1" ] || return 0
	moved="$lf.stale-$(date -u +%Y-%m-%dT%H-%M-%SZ)"
	mv -- "$lf" "$moved" || return 0
	ev="owner git $stalelock_owner dead, mtime<=hook start, no lsof holder, no live git cwd, identity $id1"
	printf 'stale-worktree: STALELOCK1 reaped orphan index lock %s -> %s (%s)\n' "$lf" "$moved" "$ev" >&2
	ledger="${HOME:-}/.local/state/omp-kit/index-lock-ledger.jsonl"
	[ -n "${HOME:-}" ] && mkdir -p "$(dirname "$ledger")" 2>/dev/null &&
		printf '{"repo":"%s","lock":"%s","movedTo":"%s","checks":"owner-dead,not-newer-than-hook,file-clear,git-cwd-clear,identity","identity":"%s","owner":"%s","atMs":"%s","by":"STALELOCK1"}\n' \
			"$root" "$lf" "$moved" "$id1" "$stalelock_owner" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ledger" 2>/dev/null
	return 0
}
# shellcheck disable=SC2317,SC2329 # reached through the EXIT/signal traps
stalelock_reap() {
	[ -n "$stalelock_owner" ] && [ -n "$stalelock_marker" ] && [ -f "$stalelock_marker" ] || return 0
	stalelock_comm_is_git "$stalelock_owner" && { rm -f "$stalelock_marker"; return 0; }
	gd=$(git rev-parse --absolute-git-dir 2>/dev/null) || return 0
	guard="$gd/.omp-kit-index-lock-mover"
	if (set -C; : > "$guard") 2>/dev/null; then
		[ -n "${GIT_INDEX_FILE:-}" ] && stalelock_reap_one "$GIT_INDEX_FILE.lock"
		[ "${GIT_INDEX_FILE:-}" = "$gd/index" ] || stalelock_reap_one "$gd/index.lock"
		rm -f "$guard"
	fi
	rm -f "$stalelock_marker"
}
# shellcheck disable=SC2317,SC2329 # reached through the EXIT/signal traps
stalelock_on_signal() {
	# Give a dying git up to ~10 s to release before judging its lock orphaned.
	n=0
	while [ -n "$stalelock_owner" ] && stalelock_comm_is_git "$stalelock_owner" && [ "$n" -lt 5 ]; do
		sleep 2; n=$((n + 1))
	done
	stalelock_reap
	exit 143
}
stalelock_arm() {
	gd=$(git rev-parse --absolute-git-dir 2>/dev/null) || return 0
	stalelock_marker="$gd/stale-worktree-hookstart.$$"
	: > "$stalelock_marker" 2>/dev/null || { stalelock_marker=""; return 0; }
	trap stalelock_reap EXIT
	trap stalelock_on_signal HUP INT TERM
}
if [ "$msg" = --reap-orphan-lock ]; then
	# Planted-test and manual entry: judge OWNER_PID as this hook's git.
	stalelock_owner=${2:?usage: check-stale-worktree.sh --reap-orphan-lock OWNER_PID}
	stalelock_arm
	exit 0
fi
stalelock_find_owner && stalelock_arm
if ! git rev-parse -q --verify 'HEAD^{commit}' > /dev/null; then
	# Failure is not an unborn verdict. Git 2.46+ --exists distinguishes
	# absence (2) from lookup failure (1); quiet --verify does not.
	unborn_ref=$(git symbolic-ref --quiet HEAD 2>/dev/null) || { printf 'stale-worktree: unreadable HEAD\n' >&2; exit 1; }
	case "$unborn_ref" in refs/heads/*) ;; *) printf 'stale-worktree: unreadable HEAD\n' >&2; exit 1 ;; esac
	git check-ref-format "$unborn_ref" >/dev/null 2>&1 || { printf 'stale-worktree: unreadable HEAD\n' >&2; exit 1; }
	git show-ref --exists "$unborn_ref" >/dev/null 2>&1
	unborn_status=$?
	[ "$unborn_status" -eq 2 ] && exit 0
	printf 'stale-worktree: unreadable HEAD (proving unborn requires Git 2.46+ show-ref --exists)\n' >&2
	exit 1
fi

# Current message bead and declared reverts (empty when absent). A
# `Supersedes: <sha>` trailer declares an intended rewrite with the same
# strength as `Revert: <sha>`; the trailer line itself logs it in the commit.
# Review has no rewrite authority and no base to prove: attribute every
# foreign-bead removal with the SAME move/export/mtime predicates as commit
# admission below, and never exempt by provenance.
authored_claimed=0
if [ "$review" -eq 1 ]; then
	bead=brief-review
	reverts=""
	authored_on=""
else
	bead=$(grep -E -m1 '^[[:space:]]*[Bb]ead:[[:space:]]*[A-Za-z0-9._-]+' "$msg" 2>/dev/null | sed -e 's/^[^:]*:[[:space:]]*//' -e 's/[[:space:]]*$//')
	reverts=$(grep -E -o '^[[:space:]]*[Rr]evert:[[:space:]]*[0-9a-fA-F]{7,64}|^[[:space:]]*[Ss]upersedes:[[:space:]]*[0-9a-fA-F]{7,64}' "$msg" 2>/dev/null | sed -e 's/^[^:]*:[[:space:]]*//')
	# R2 (STALEEXACT1 rework, ompkit-1ra0d.132): at most ONE distinct
	# Authored-On base, from the message's trailer block. Any mention counts
	# as a claim: malformed, body-only or conflicting claims grant no
	# exemption and must not be replaced with HEAD. A trailer block written
	# directly after body prose (no blank line) is still the author's trailer
	# block even though Git parses none: use the contiguous trailer-shaped
	# run at the end, where a prose line stops the run.
	authored_on=""
	if grep -qi 'authored-on' "$msg" 2>/dev/null; then
		authored_claimed=1
		authored_block=$(git interpret-trailers --parse < "$msg" 2>/dev/null)
		case "$authored_block" in
			*[Aa]uthored-[Oo]n:*) ;;
			*)
				authored_block=$(awk '
					{ line[NR] = $0 }
					END {
						last = NR
						while (last >= 1 && line[last] ~ /^[[:space:]]*$/) last--
						start = last + 1
						for (i = last; i >= 1; i--) {
							if (line[i] ~ /^[A-Za-z][-A-Za-z0-9]*:[[:space:]]/) start = i
							else break
						}
						for (i = start; i <= last; i++) print line[i]
					}' "$msg" 2>/dev/null) ;;
		esac
		authored_on=$(printf '%s\n' "$authored_block" | grep -E -o '^[Aa]uthored-[Oo]n:[[:space:]]*[0-9a-fA-F]{7,64}[[:space:]]*$' | sed -e 's/^[^:]*:[[:space:]]*//' -e 's/[[:space:]]*$//' | sort -u)
		authored_first=$(printf '%s\n' "$authored_on" | sed -n '1p')
		[ "$authored_first" = "$authored_on" ] || authored_on=""
	fi
	[ -f "$msg" ] || { printf 'stale-worktree: cannot read %s\n' "$msg" >&2; exit 1; }
fi
# The proven base for R2: resolves to a commit that is an ancestor of (or
# equal to) HEAD. Anything else — unparseable, unknown, or off-history —
# grants no exemption. Computed lazily on first need (only a path with
# foreign candidates pays for it) and cached for the invocation.
authored_base=""
authored_state="unproven"
authored_auto=0

# Check the producer before using empty output as "nothing committed".
# Actual path data is materialized NUL-separated below; --only stays judged.
changed_paths=$(git diff --cached --name-only HEAD -- 2>/dev/null) || { printf 'stale-worktree: cannot list committed paths\n' >&2; exit 1; }
[ -n "$changed_paths" ] || exit 0
 tree=$(git write-tree) || { printf 'stale-worktree: cannot write the effective tree\n' >&2; exit 1; }

# The invocation owner, not the piped path-loop subshell, owns cache cleanup
# and signal handlers. Retention is never appropriate for these private facts.
facts_here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
[ -f "$facts_here/kitlib-tmp.sh" ] || { printf 'stale-worktree: kitlib-tmp.sh missing beside gate\n' >&2; exit 1; }
# shellcheck source=scripts/kitlib-tmp.sh
. "$facts_here/kitlib-tmp.sh"
KITLIB_TMP_AUTO_CLEANUP=1
metadata_dir=""
kitlib_tmp metadata_dir stale-worktree-facts || exit 1

mtime_of() {
	# $1 = worktree path; prints epoch mtime, or nothing when absent.
	[ -e "$1" ] || return 0
	stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || return 0
}

# Capture the producer status before interpreting its output. A partial diff
# cannot be used as an authoritative removal or move inventory.
capture_diff() {
	git diff -U0 --no-color --no-ext-diff "$HEAD" "$tree" -- "$@" > "$metadata_dir/diff.raw" 2>/dev/null
}

removed_lines() {
	# Prints removed HEAD line numbers in the current staged path diff by
	# walking each zero-context hunk body (- lines consume old numbers).
	# Only hunks count: a removed "-- x" line renders as "--- x" and must
	# not be eaten as the file header, or every later number shifts.
	awk '
		/^diff --git / { inat = 0; next }
		/^@@ / {
			old = substr($2, 2);
			split(old, r, ",");
			old = r[1] + 0;
			inat = 1;
			next;
		}
		!inat { next }
		/^-/ { print old; old++; next }
		/^\+/ { next }
		/^ / { old++; next }
		/^\\/ { next }' "$metadata_dir/diff.raw"
}
blame_map() {
	# $1 = path, $2 = revision; reads sorted line numbers at that revision.
	# Incremental blame omits the line text and gives ranges; keep the
	# original numbering too, so the first walk level can reuse HEAD blame.
	mpath=$1
	mrev=$2
	# Intended split: only -L and numeric ranges. For very fragmented input
	# use one unrestricted blame rather than overflowing Git's argv.
	margs=$(awk '
		function range() { if (++n <= 1024) printf "-L %d,%d ", s, e }
		NR == 1 { s = e = $1; next }
		$1 <= e + 1 { if ($1 > e) e = $1; next }
		{ range(); s = e = $1 }
		END { if (NR) range(); if (n > 1024) print "full" }
	') || return 1
	[ -n "$margs" ] || return 0
	case "$margs" in *full) margs="" ;; esac
	# shellcheck disable=SC2086
	git blame --incremental $margs "$mrev" -- "$mpath" > "$metadata_dir/blame.raw" 2>/dev/null || return 1
	awk '/^[0-9a-f]{40} [0-9]+ [0-9]+ [0-9]+$/ {
		for (i = 0; i < $4; i++) print $3 + i, $2 + i, $1
	}' "$metadata_dir/blame.raw"
}

history_helper() (
	# Import the installed sibling, never a same-named module in the repo
	# being judged. The helper restores the original cwd before any Git call.
	here_cwd=$PWD
	cd "$facts_here" || exit 1
	PYTHONPATH='' python3 -B -m stale_worktree_hunks "$here_cwd" "$@"
)

# Commit facts are immutable within this pinned invocation, not per removed
# line (ompkit-axz7m.9). The cache survives the path-loop subshell and is owned
# by the existing temp primitive; unsuccessful Git observations are not cached.
load_facts() {
	# Read full messages to keep the incumbent first matching Bead line,
	# even when it appears outside Git's trailer block. NUL framing leaves
	# subjects and bodies opaque to the record parser.
	git log --no-walk=unsorted --stdin -z --format='%H%x00%ct%x00%s%x00%B' > "$metadata_dir/facts.raw" 2>/dev/null || return 1
	history_helper --facts "$metadata_dir"
}

commit_facts() {
	facts_file="$metadata_dir/facts.$1"
	if [ ! -f "$facts_file" ]; then
		# A deeper, refused walk can name commits not blamed at HEAD.
		printf '%s\n' "$1" > "$metadata_dir/facts.wanted" || return 1
		load_facts < "$metadata_dir/facts.wanted" || return 1
	fi
	{ IFS= read -r cdate && IFS= read -r subject && IFS= read -r cbead; } < "$facts_file" || return 1
	[ "$cdate" -eq "$cdate" ] 2>/dev/null
}

moved_lines() {
	# Prints HEAD line numbers from the current path cancelled by same-commit
	# re-adds, consuming from the GLOBAL $mvavail multiset (built from
	# $mvadd_sorted minus already-consumed $mvused). Consumption persists
	# across paths: one add excuses exactly one removal, wherever they sit.
	# Appends each consumed text to $mvused and re-sorts it.
	[ -s "$mvavail" ] || return 0
	awk '
		/^diff --git / { inat = 0; next }
		/^@@ / { old = substr($2, 2); split(old, r, ","); old = r[1] + 0; inat = 1; next }
		!inat { next }
		/^-/ { print old "\t" substr($0, 2); old++ }' "$metadata_dir/diff.raw" > "$mvrm" || return 1
	awk -F'\t' 'NR == FNR { add[$0]++; next } { text = substr($0, index($0, "\t") + 1); if (add[text] > 0) { print; add[text]-- } }' "$mvavail" "$mvrm" > "$mvhit" || return 1
	cut -f2- "$mvhit" >> "$mvused" || return 1
	sort -o "$mvused" "$mvused" || return 1
	cut -f1 "$mvhit"
}

reindented_lines() {
	# The old whitespace must be a prefix of the new whitespace.
	# Exclude additions usable by the exact global move bag so one add
	# can never excuse both an exact and an indentation-only move.
	awk '
		function finish(  i,j,k,key,best) {
			for (i = 1; i <= nold; i++) {
				key = oldbody[i]
				best = 0
				for (j = 1; j <= slots[key]; j++) {
					k = slot[key,j]
					if (left[k] > 0 && length(indent[k]) > length(oldindent[i]) &&
					    (oldindent[i] == "" || index(indent[k], oldindent[i]) == 1) &&
					    (!best || length(indent[k]) < length(indent[best]))) best = k
				}
				if (best) { print oldline[i]; left[best]-- }
			}
			for (i in slots) delete slots[i]
			for (i in unique) delete unique[i]
			nold = nadd = 0
		}
		FILENAME == ARGV[1] { exact[$0] = 1; next }
		/^diff --git / { finish(); inat = 0; next }
		/^@@ / {
			finish()
			split(substr($2, 2), range, ",")
			old = range[1] + 0
			inat = 1
			next
		}
		!inat { next }
		/^[+-]/ {
			text = substr($0, 2)
			match(text, /^[ \t]*/)
			lead = substr(text, 1, RLENGTH)
			body = substr(text, RLENGTH + 1)
			if (/^-/) {
				if (body != "") {
					i = ++nold
					oldbody[i] = body
					oldindent[i] = lead
					oldline[i] = old
				}
				old++
			} else if (body != "" && lead != "" && !(text in exact)) {
				if (!(text in unique)) {
					k = unique[text] = ++nadd
					slot[body,++slots[body]] = k
					indent[k] = lead
					left[k] = 0
				}
				left[unique[text]]++
			}
		}
		END { finish() }
	' "$metadata_dir/removals.raw" "$metadata_dir/diff.raw"
}

split_hunks() {
	# $1 = hunk dir. Parses the staged diff for the current path from the
	# current $metadata_dir/diff.raw — callers capture it for this same path
	# first (removed_lines, moved_lines just above), so no extra git call is
	# spent here — into $1/hunkmap ("HEAD-line hunk-seq" per removed line)
	# and $1/added ("hunk-seq<TAB>added-line" per added line). Both files and
	# $1/fsites always exist afterwards. Redirection targets are function
	# arguments (POSIX awk `print > expr`, no parens).
	awk -v map="$1/hunkmap" -v adds="$1/added" '
		/^diff --git / { inat = 0; next }
		/^@@ / { old = substr($2, 2); split(old, r, ","); old = r[1] + 0; hseq++; inat = 1; next }
		!inat { next }
		/^-/ { print old " " hseq > map; old++; next }
		/^\+/ { print hseq "\t" substr($0, 2) > adds; next }' "$metadata_dir/diff.raw" || return 1
	[ -f "$1/hunkmap" ] || : > "$1/hunkmap" || return 1
	[ -f "$1/added" ] || : > "$1/added" || return 1
	[ -f "$1/added.0" ] || : > "$1/added.0" || return 1
	[ -f "$1/fsites" ] || : > "$1/fsites" || return 1
	return 0
}

prove_authored_base() {
	# Lazily proves an explicit base or the non-linked canonical default.
	# Cache the verdict; only paths with foreign candidates pay for it.
	[ "$authored_state" = "unproven" ] || return 0
	authored_state="proven"
	if [ -z "$authored_on" ]; then
		[ "$review" -eq 0 ] && [ "$authored_claimed" -eq 0 ] || return 0
		# Automated release messages declare their metadata scope with
		# specific Supersedes entries, not blanket authority over HEAD.
		if grep -Fqx 'Gap-Bead: none (release metadata)' "$msg"; then return 0; fi
		# Native land can reconstruct a patch onto main. Its Git action
		# identifies that commit, not the checkout the patch came from.
		case "${GIT_REFLOG_ACTION:-}" in omp-kit-land-*) return 0 ;; esac
		authored_dirs=$(git rev-parse --path-format=absolute --git-dir --git-common-dir) || return 1
		authored_git_dir=${authored_dirs%%"$nl"*}
		authored_common_dir=${authored_dirs#*"$nl"}
		[ "$authored_git_dir" != "$authored_dirs" ] || return 1
		[ -n "$authored_git_dir" ] && [ "$authored_git_dir" = "$authored_common_dir" ] || return 0
		# HEAD was already verified; keep all per-commit membership and
		# restoration checks below, without re-resolving the same commit.
		authored_base="$HEAD"
		authored_auto=1
		return 0
	fi
	if resolved=$(git rev-parse --verify --quiet "$authored_on^{commit}" 2>/dev/null) && [ -n "$resolved" ]; then
		if git merge-base --is-ancestor "$resolved" "$HEAD" > /dev/null 2>&1; then
			authored_base="$resolved"
		fi
	fi
}

HEAD=$(git rev-parse --verify 'HEAD^{commit}') || exit 1
nl=$(printf '\nX'); nl=${nl%X}
# Moved-text multiset over the whole staged diff: every added line's exact
# text, one per line. A removed line whose text is re-added at least as many
# times is a move, not a revert (count-aware: each add cancels one removal,
# globally across paths).
mvadd_sorted="$metadata_dir/added"
mvused="$metadata_dir/used"
mvavail="$metadata_dir/avail"
mvrm="$metadata_dir/removed"
mvhit="$metadata_dir/hit"
# All invocation scratch shares the existing owner and cleanup, including
# when a linked worktree's .git is a file rather than a directory.
# Join I/O failures propagate in pipeline status, not a disk error marker.
capture_diff || { printf 'stale-worktree: cannot read staged diff\n' >&2; exit 1; }
: > "$metadata_dir/removals.raw" || exit 1
awk -v removed="$metadata_dir/removals.raw" '
	/^diff --git /{inat=0;next} /^@@ /{inat=1;next} !inat{next}
	/^\+/{print substr($0,2)} /^-/{print substr($0,2) > removed}
' "$metadata_dir/diff.raw" > "$metadata_dir/additions.raw" || exit 1
sort "$metadata_dir/additions.raw" > "$mvadd_sorted" || exit 1
: > "$mvused" || exit 1
hunk_n=0
fresh_floor=""
git diff --cached --name-only -z HEAD -- > "$metadata_dir/paths.raw" || exit 1
tr '\0' '\n' < "$metadata_dir/paths.raw" > "$metadata_dir/paths.lines" || exit 1
while IFS= read -r path; do
	[ -n "$path" ] || continue
	case "$path" in */*..*|..*|*"$nl"*) continue ;; esac
	capture_diff "$path" || { printf 'stale-worktree: cannot read staged diff: %s\n' "$path" >&2; exit 1; }
	diffout=$(cat "$metadata_dir/diff.raw") || exit 1
	case "$diffout" in *Binary\ files\ *differ*) continue ;; esac
	removed=$(removed_lines) || { printf 'stale-worktree: cannot read removed sites: %s\n' "$path" >&2; exit 1; }
	[ -n "$removed" ] || continue
	# Tracker export records belong to beads, not to the serializing commit.
	# A regeneration that loses no issue row is not a revert: when every
	# removed row's issue id still has a row in the staged file, rule (b)
	# skips this path. Any lost id, or no ids at all, falls through to the
	# normal rules (fail closed). Rule (a) always still applies to it.
	export_ok=0
	case "$path" in .beads/issues.jsonl|*/.beads/issues.jsonl)
		removed_ids=$(printf '%s\n' "$diffout" | awk '/^@@ /{inat=1;next} !inat{next} /^-/{print substr($0,2)}' | grep -o '"id":"[^"]*"' | sort -u)
		if [ -n "$removed_ids" ]; then
			export_rows=$(git show "$tree:$path" 2>/dev/null) || { printf 'stale-worktree: unreadable staged export: %s\n' "$path" >&2; exit 1; }
			new_ids=$(printf '%s\n' "$export_rows" | grep -o '"id":"[^"]*"' | sort -u)
			lost=0
			for id in $removed_ids; do
				printf '%s\n' "$new_ids" | grep -qxF -- "$id" || lost=1
			done
		[ "$lost" -eq 0 ] && export_ok=1
		fi
		;;
	esac
	# Moved lines (same-commit re-adds, count-aware across the whole commit)
	# skip rule (b) only. Rule (a) judges them on mtime: a stale deletion
	# re-added elsewhere still refuses, so no text-bag launders a real
	# stale revert.
	comm -23 "$mvadd_sorted" "$mvused" > "$mvavail" || exit 1
	moved_numbers=$(moved_lines) || { printf 'stale-worktree: cannot read moved sites: %s\n' "$path" >&2; exit 1; }
	moved=" $(printf '%s\n' "$moved_numbers" | tr '\n' ' ')"
	reindent_numbers=$(reindented_lines) || { printf 'stale-worktree: cannot read re-indented sites: %s\n' "$path" >&2; exit 1; }
	reindented=" $(printf '%s\n' "$reindent_numbers" | tr '\n' ' ')"
	mt=$(mtime_of "$root/$path")
	hunk_n=$((hunk_n + 1))
	hdir="$metadata_dir/h$hunk_n"
	mkdir -p "$hdir" || exit 1
	split_hunks "$hdir" || { printf 'stale-worktree: cannot read staged hunks: %s\n' "$path" >&2; exit 1; }
	# No blame when no rule can refuse this path (ompkit-xa5s.30: closing an
	# old tracker row cost one 32 s blame). Rule (b) needs a message bead and
	# a path outside the loss-free export exemption. Rule (a) needs a blamed
	# commit dated after the worktree file; every blamed commit is HEAD or an
	# ancestor, so a file no older than the newest of those cannot be stale.
	# An unreadable history keeps the blame (fail closed).
	if [ "$export_ok" -eq 1 ] || [ -z "$bead" ]; then
		[ -n "$mt" ] || continue
		# A successful empty answer proves there is no younger ancestor.
		# Unlike --since, --since-as-filter does not prune a skewed history
		# at an old commit. Ask for one witness, not every commit epoch.
		if [ -n "$fresh_floor" ] && [ "$mt" -ge "$fresh_floor" ] 2>/dev/null; then continue; fi
		if [ "$mt" -ge 0 ] 2>/dev/null && cutoff=$((mt + 1)) && [ "$cutoff" -gt "$mt" ] &&
			younger=$(git log -1 --since-as-filter="@$cutoff" --format=%ct "$HEAD" 2>/dev/null) &&
			[ -z "$younger" ]; then
			fresh_floor=$mt
			continue
		fi
	fi
	seen=""
	blamed=$(printf '%s\n' "$removed" | blame_map "$path" "$HEAD") || { printf 'stale-worktree: unreadable attribution: %s\n' "$path" >&2; exit 1; }
	[ -n "$blamed" ] || { printf 'stale-worktree: unreadable attribution: %s\n' "$path" >&2; exit 1; }
	# Join once, retaining removed-site order and the incumbent's first-match
	# semantics. Move allocation has consumed these two scratch files already.
	if ! printf '%s\n' "$removed" > "$mvrm"; then
		printf 'stale-worktree: cannot materialize removed sites: %s\n' "$path" >&2
		exit 1
	fi
	if ! printf '%s\n' "$blamed" | awk '
		ARGV[1] == FILENAME { order[++n] = $1; next }
		ARGV[2] == FILENAME { hseq[$1] = $2; next }
		!($1 in sha) { sha[$1] = $3; orig[$1] = $2 }
		END {
			for (i = 1; i <= n; i++)
				if (order[i] in sha) print order[i], sha[order[i]], (order[i] in hseq ? hseq[order[i]] : 0), orig[order[i]]
				else missing = 1
			exit missing
		}' "$mvrm" "$hdir/hunkmap" - > "$mvhit"; then
		printf 'stale-worktree: cannot join removed sites: %s\n' "$path" >&2
		exit 1
	fi
	awk -v dir="$metadata_dir" '!seen[$2]++ {
		f = dir "/facts." $2
		if ((getline line < f) < 1) print $2
		close(f)
	}' "$mvhit" > "$hdir/wanted" || exit 1
	if [ -s "$hdir/wanted" ] && ! load_facts < "$hdir/wanted"; then
		IFS= read -r unreadable < "$hdir/wanted" || exit 1
		printf 'UNREADABLE_COMMIT_FACTS %s %s\n' "$path" "$unreadable" >&2
		exit 1
	fi
	while IFS=' ' read -r ln sha hseq _orig; do
		[ -n "$sha" ] || continue
		if ! commit_facts "$sha"; then
			printf 'UNREADABLE_COMMIT_FACTS %s %s\n' "$path" "$sha" >&2
			exit 1
		fi
		declared=0
		for r in $reverts; do
			case "$sha" in "$r"*) declared=1 ;; esac
		done
		deeper=0
		if [ "$export_ok" -eq 0 ] && [ -n "$bead" ] && [ -n "$cbead" ] && [ "$cbead" != "$bead" ]; then
			case "$reindented" in *" $ln "*) deeper=1 ;; esac
		fi
		# Keep the original stale check for exact global moves.
		case "$moved" in *" $ln "*) deeper=0 ;; esac
		# The local match may satisfy rule (a), but still enters
		# the foreign-bead pre-image checks below.
		if [ "$deeper" -eq 0 ] && [ -n "$mt" ] && [ -n "$cdate" ] && [ "$cdate" -gt "$mt" ] && [ "$declared" -eq 0 ]; then
			[ "$review" -eq 0 ] || printf 'REVIEW_CANDIDATE\t%s\t%s\t%s\t%s\n' "$path" "$sha" "$cbead" "$ln"
			case "$seen" in *"$sha"*) ;; *) printf 'STALE_WORKTREE %s reverts %s (%s)\n' "$path" "$sha" "$subject" >> "$metadata_dir/report" || exit 1; printf '%s\n' "$sha" >> "$metadata_dir/shas" || exit 1 ;; esac
			seen="$seen $sha"
			printf '1\n' >> "$metadata_dir/refused" || exit 1
			continue
		fi
		# Rule (b): foreign-bead restoration without declaration (STALEEXACT1).
		# Skipped for loss-free export regenerations and for moved lines
		# (re-added in this same commit, count-aware); rule (a) above already
		# judged those lines. Candidate removals are collected per staged
		# hunk ("line sha hunk deeper") and judged after the loop: a hunk that
		# restores the blamed commits' pre-image refuses. Each removed line
		# is evaluated (multiset); the report names each sha once.
		skip_b=0
		[ "$export_ok" -eq 1 ] && skip_b=1
		case "$moved" in *" $ln "*) skip_b=1 ;; esac
		if [ "$skip_b" -eq 0 ] && [ -n "$cbead" ] && [ -n "$bead" ] && [ "$cbead" != "$bead" ] && [ "$declared" -eq 0 ]; then
			printf '%s %s %s %s\n' "$ln" "$sha" "$hseq" "$deeper" >> "$hdir/fsites" || exit 1
		fi
	done < "$mvhit" || exit 1
	# Rule (b) hunk judgement (STALEEXACT1 rework): each staged hunk holding
	# foreign candidate removals is judged in two steps. The batched walker
	# retains exact writer coordinates and applies the same per-hunk
	# multisets and first-parent depth limit before returning findings.
	if [ -s "$hdir/fsites" ]; then
		prove_authored_base || { printf 'stale-worktree: unreadable authoring base: %s\n' "$path" >&2; exit 1; }
		history_helper "$hdir" "$mvhit" "$path" "$authored_base" "$HEAD" "$tree" \
			> "$hdir/findings" || exit 1
		while IFS=' ' read -r code sha detail; do
			if [ "$code" = STOP ]; then
				[ "$review" -eq 0 ] || printf 'REVIEW_WALK_STOPPED\t%s\t%s\t%s\n' "$path" "$sha" "$detail"
				continue
			fi
			if ! commit_facts "$sha"; then
				printf 'UNREADABLE_COMMIT_FACTS %s %s\n' "$path" "$sha" >&2
				exit 1
			fi
			[ "$review" -eq 0 ] || printf 'REVIEW_CANDIDATE\t%s\t%s\t%s\t%s\n' "$path" "$sha" "$cbead" "$detail"
			case "$seen" in *"$sha"*) ;; *)
				printf 'STALE_WORKTREE %s reverts %s (%s) from bead %s\n' "$path" "$sha" "$subject" "$cbead" >> "$metadata_dir/report" || exit 1
				printf '%s\n' "$sha" >> "$metadata_dir/shas" || exit 1 ;;
			esac
			seen="$seen $sha"
			printf '1\n' >> "$metadata_dir/refused" || exit 1
			if [ "$code" = R2 ]; then printf '1\n' >> "$metadata_dir/r2refused" || exit 1; fi
		done < "$hdir/findings"
	fi
 done < "$metadata_dir/paths.lines" || { printf 'stale-worktree: cannot evaluate removed sites\n' >&2; exit 1; }
 if [ -s "$metadata_dir/refused" ]; then
	[ "$review" -eq 0 ] || exit 1
 	report=$(cat "$metadata_dir/report" 2>/dev/null)
	printf 'stale-worktree: REFUSED: commit would revert landed lines:\n%s\n' "$report" >&2
	printf 'stale-worktree: next, run %s in this repository to inspect affected paths; rework accidental reversions on current bytes before retrying the commit.\n' 'omp-kit doctor --scope stale-worktree --json' >&2
 	printf 'stale-worktree: declare each intended revert with a "Revert: <sha>" trailer line (or "Supersedes: <sha>" for a rewrite), or rework on a fresh worktree\n' >&2
	# whole set is one edit, never a round per sha. Rule (a) refusals on a stale worktree are still best fixed by
	# reworking on fresh bytes; the block is for intended rewrites.
	printf 'stale-worktree: if every revert above is intended, add this block to the commit message:\n' >&2
	sort -u "$metadata_dir/shas" | sed 's/^/Supersedes: /' >&2
	# An R2 refusal (not a restoration) has a second way out: authoring
	# provenance. Never a ready-made sha: the author names the base their
	# checkout was at, and a base from before those commits is refused.
	if [ -s "$metadata_dir/r2refused" ]; then
		printf 'stale-worktree: or, if this edit was authored on a checkout whose base already contained the lines named above, add one trailer: Authored-On: <sha of the commit your checkout was at when you made the edit>. A base from before those commits is refused. omp-kit land --patch FILE --base <sha> proves the base and writes the trailer for you.\n' >&2
	fi
 	exit 1
 fi
if [ "$authored_auto" -eq 1 ]; then
	git interpret-trailers --in-place --no-divider --where start --if-exists doNothing --if-missing add --trailer "Authored-On: $authored_base" "$msg" || {
		printf 'stale-worktree: cannot record automatic Authored-On base\n' >&2
		exit 1
	}
	printf 'stale-worktree: AUTO_COMPLETED Authored-On: %s\n' "$authored_base" >&2
fi
 exit 0
