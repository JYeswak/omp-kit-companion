#!/bin/sh
# release-advance-reparent.test.sh -- NEXTVERRACE1 (ompkit-9xe2j) contract for the next-version advance when hosted main
# moves while the advance's commit gate runs (v0.2.171: 752 s gate, conveyor landed a19ca416 meanwhile).
#
#   sh tests/cli/release-advance-reparent.test.sh disjoint   main moved by a commit that touches none of the advance's
#                                                            paths: the advance is re-parented, the gate runs once, land
#                                                            publishes it on top of the moved main.
#   sh tests/cli/release-advance-reparent.test.sh overlap    main moved by commits that touch package.json (an advance
#                                                            path): NEXT_VERSION_MAIN_MOVED, land is never called.
#   sh tests/cli/release-advance-reparent.test.sh pr-hang    REPARENTTEST1 (ompkit-y4cy8): the advance whose unrepaired PR
#                                                            step pushes hosted main for real (the worker failure) hangs
#                                                            inside its own bound: rc 1, no next-version commit on main.
#
# The "conveyor" is the fixture clone's pre-commit hook, which runs inside the advance's `git commit` (its commit gate) and
# pushes one commit to origin from a second clone. RELEASE_LOCAL names the release-local.sh under test (plant-parent.sh
# points it at the parent commit's copy). With no argument (the fresh gate's invocation) both cases run. Exit 0 pass,
# 1 any failed check.
#
# Bound: the cases spend most of their wall time in `git commit`'s hook, so a shard that kills the file at a flat
# sub-maximum wall bound reads as a failed assertion. The ceiling is .github/test-budget.json changed_file_budget
# (90 s qualified wall, frozen CPU references); PASS prints on its own line so a truncated run cannot read as a pass.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
RELEASE_LOCAL="${RELEASE_LOCAL:-$REPO/scripts/release-local.sh}"
CASE="${1:-}"
if [ -z "$CASE" ]; then
	all_rc=0
	for each in disjoint overlap; do sh "$0" "$each" || all_rc=1; done
	exit "$all_rc"
fi
case "$CASE" in
disjoint | overlap | pr-hang) ;;
*) echo "usage: sh tests/cli/release-advance-reparent.test.sh disjoint|overlap|pr-hang" >&2; exit 2 ;;
esac
# The PR step's staleness bound under a planted hang: the shipped step is bounded 900 s; the planted negative is a
# failing run, so the test holds the advance to a checkable 20 s wall and requires the failure.
PR_HANG_BOUND_S=20
[ -f "$RELEASE_LOCAL" ] || { echo "release-advance-reparent: no release-local.sh at $RELEASE_LOCAL" >&2; exit 1; }
BUN=$(command -v bun) || { echo "release-advance-reparent: bun is required" >&2; exit 1; }
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP release-advance-reparent || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P)
fail=0
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES="$TMP"
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid

origin="$TMP/origin.git"
repo="$TMP/repo"
gate_log="$TMP/gate.log"
land_log="$TMP/land.log"
pr_log="$TMP/pr.log"
git init -q --bare -b main "$origin" || exit 1
git init -q -b main "$repo" || exit 1
git -C "$repo" config user.name fixture
git -C "$repo" config user.email fixture@example.invalid
mkdir -p "$repo/scripts" "$repo/changelog.d" "$TMP/bin"
# Resolve the cutter's known script roots to fixture-relative paths. Bare scripts/ paths
# include commands run after cd and files passed to git archive, diff, or show.
script_refs=$(LC_ALL=C awk '
	/^[[:space:]]*#/ {next}
	{
		gsub(/\$\{OMP_KIT_RELEASE_CONTROL_SCRIPTS:-\$ROOT\/scripts\}\//, "scripts/")
		gsub(/\$(\{scripts\}|scripts)\//, "scripts/")
		gsub(/\$(\{(ROOT|SRC|export|clone)\}|ROOT|SRC|export|clone)\/scripts\//, "scripts/")
		gsub(/\$(\{(ROOT|store)\}|ROOT|store)\/skills\//, "skills/")
		while (match($0, /(^|[[:space:]"=;(])(scripts\/|skills\/[[:alnum:]_.-]+\/scripts\/)[[:alnum:]_.\/-]+/)) {
			path = substr($0, RSTART, RLENGTH)
			sub(/^[[:space:]"=;(]/, "", path)
			# The fixture owns these two $clone hook installers; they are created below.
			if (path != "scripts/install-commit-msg-bead.sh" && path != "scripts/install-pre-push-gate.sh")
				print path
			$0 = substr($0, RSTART + RLENGTH)
		}
	}' "$RELEASE_LOCAL") || exit 1
[ -n "$script_refs" ] || { bad "RELEASE_FIXTURE_DEPENDENCIES_EMPTY"; exit 1; }
# Keep the explicit exported-note inputs even when testing a cutter that names them indirectly.
required_scripts=$(printf '%s\n' "$script_refs" scripts/release-notes.ts scripts/stamp-release-line.sh | LC_ALL=C sort -u) || exit 1
for path in $required_scripts; do
	[ "${path#scripts/}" != "${RELEASE_FIXTURE_OMIT_SCRIPT:-}" ] || continue
	mkdir -p "$(dirname -- "$repo/$path")" || exit 1
	cp "$REPO/$path" "$repo/$path" || exit 1
done
for path in $required_scripts; do
	[ -f "$repo/$path" ] || { bad "RELEASE_FIXTURE_DEPENDENCY_MISSING: $path"; exit 1; }
done
printf '# fixture\n\n<!-- kit-release:start -->\nCurrent release: v1.2.3\n<!-- kit-release:end -->\n' >"$repo/README.md"
printf '{\n  "name": "fixture",\n  "version": "1.2.4",\n  "omp": {\n    "version": "1.2.4"\n  }\n}\n' >"$repo/package.json"
printf '# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n\n### Changed\n\n- Base release.\n' >"$repo/CHANGELOG.md"
printf '### Fixed\n\n- Shipped in the tagged source.\n' >"$repo/changelog.d/shipped.md"
git -C "$repo" add . && git -C "$repo" commit -qm 'fixture base' || exit 1
git -C "$repo" remote add origin "$origin"
git -C "$repo" tag v1.2.3 && git -C "$repo" push -q origin main v1.2.3 || exit 1
source_sha=$(git -C "$repo" rev-parse HEAD)
git -C "$repo" tag v1.2.4 "$source_sha" && git -C "$repo" push -q origin v1.2.4 || exit 1
# Work that landed after the tagged source keeps its fragment for the next release.
printf '### Added\n\n- Landed after the tag.\n' >"$repo/changelog.d/later.md"
git -C "$repo" add . && git -C "$repo" commit -qm 'later work' || exit 1

# The conveyor: one commit pushed to origin from a second clone.
cat >"$TMP/conveyor.sh" <<EOF
#!/bin/sh
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
set -e
n=\$((\$(cat "$TMP/conveyor.n" 2>/dev/null || echo 0) + 1))
echo "\$n" >"$TMP/conveyor.n"
rm -rf "$TMP/conveyor"
git clone -q "$origin" "$TMP/conveyor"
cd "$TMP/conveyor"
git config user.name conveyor
git config user.email conveyor@example.invalid
if [ "$CASE" = overlap ]; then
	sed "s/\"name\": \"[^\"]*\"/\"name\": \"fixture-\$n\"/" package.json >package.json.new
	mv package.json.new package.json
else
	echo "conveyor bead \$n" >"conveyor-\$n.txt"
fi
git add -A
git commit -q -m "conveyor landed \$n"
git push -q origin HEAD:refs/heads/main
EOF
# The fixture's hook installers put the "commit gate" in the clone: it counts its runs, then lets the conveyor land.
cat >"$repo/scripts/install-commit-msg-bead.sh" <<EOF
#!/bin/sh
mkdir -p "\$1/.git/hooks"
cat >"\$1/.git/hooks/pre-commit" <<'HOOK'
#!/bin/sh
echo gate >>"$gate_log"
exec sh "$TMP/conveyor.sh"
HOOK
chmod +x "\$1/.git/hooks/pre-commit"
EOF
printf '#!/bin/sh\nexit 0\n' >"$repo/scripts/install-pre-push-gate.sh"
# The real cutter is invoked from the fixture worktree; its helper files were committed above.
cp "$RELEASE_LOCAL" "$repo/scripts/release-local.sh" || exit 1
git -C "$repo" add scripts/install-commit-msg-bead.sh scripts/install-pre-push-gate.sh
git -C "$repo" commit -qm 'advance tooling' || exit 1
git -C "$repo" push -q origin main || exit 1
git -C "$repo" fetch -q origin '+refs/heads/main:refs/remotes/origin/main'
before=$(git -C "$origin" rev-parse refs/heads/main)

# Land stub: publishes like omp-kit land --exact-parent does (a fast-forward push), and records every call.
cat >"$TMP/bin/land-stub" <<EOF
#!/bin/sh
printf '%s\t%s\n' "\$PWD" "\$*" >>"$land_log"
[ "\$1" = --exact-parent ] && [ "\$3" = --apply ] && [ "\$4" = --yes ] || exit 97
git cat-file -e "\$2^{commit}" || exit 96
git push -q origin "\$2:refs/heads/main"
EOF
chmod +x "$TMP/bin/land-stub"
# ADVANCEPR1: the shipped advance publishes its own pull request through $RELEASE_PR_CMD (default `omp-kit pr open`),
# so the fixture must name that command too - an ambient omp-kit made this file depend on the host's PATH (rc 127 here,
# and a real network push on a worker, which ran past the file's bound there). The stub records the call and the HEAD of
# the checkout it ran in, and answers with the only thing the advance reads: .data.pr.url.
cat >"$TMP/bin/pr-stub" <<EOF
#!/bin/sh
printf '%s\t%s\t%s\n' "\$PWD" "\$(git rev-parse HEAD)" "\$*" >>"$pr_log"
printf '{"data":{"pr":{"url":"https://example.invalid/pull/1"}}}\n'
EOF
chmod +x "$TMP/bin/pr-stub"
# pr-hang: the advance's PR step as an UNREPAIRED script runs it (`omp-kit pr open`, a real push to hosted main) hangs.
# A repaired script names RELEASE_PR_CMD (pr-stub) and never reaches this step, so the plant only fires on the defect.
cat >"$TMP/bin/pr-hang" <<'HANG'
#!/bin/sh
exec sleep 45
HANG
chmod +x "$TMP/bin/pr-hang"
# Published release evidence the advance-only admission reads (release view and attestations).
digest="sha256:$(printf 'a%.0s' $(seq 64))"
printf '{"tagName":"v1.2.4","isDraft":false,"isPrerelease":false,"assets":[' >"$TMP/release.json"
sep=''
for name in SHA256SUMS release-index.json omp-kit-v1.2.4-darwin-arm64-none.tar.gz omp-kit-v1.2.4-linux-arm64-gnu.tar.gz omp-kit-v1.2.4-linux-x64-gnu.tar.gz; do
	printf '%s{"name":"%s","digest":"%s"}' "$sep" "$name" "$digest" >>"$TMP/release.json"
	sep=,
done
printf ']}\n' >>"$TMP/release.json"
cat >"$TMP/bin/gh" <<EOF
#!/bin/sh
case "\$*" in
  "release view v1.2.4 "*) cat "$TMP/release.json" ;;
  "api --hostname github.com "*"/attestations/sha256:"*) printf '%s\n' '{"attestations":[{"bundle":{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json"}}]}' ;;
  *) echo "unexpected gh \$*" >&2; exit 97 ;;
esac
EOF
chmod +x "$TMP/bin/gh"
# fixed-env.sh puts $HOME/Library/Application Support/Tern/omp/bin first on PATH.
mkdir -p "$TMP/Library/Application Support/Tern/omp"
ln -s "$TMP/bin" "$TMP/Library/Application Support/Tern/omp/bin"
ln -s "$BUN" "$TMP/bin/bun"

out="$TMP/release.out"
case "$CASE" in
disjoint | overlap) pr_cmd="$TMP/bin/pr-stub" ;;
# Its own checkout holds only the scripts the advance reads and no omp-kit pr, so the default PR command is the plant.
pr-hang) pr_cmd="$TMP/bin/pr-hang" ;;
esac
started=$(date +%s)
rc=0
if [ "$CASE" = pr-hang ]; then
	( cd "$repo" && python3 -B scripts/pysafe.py run --timeout "$PR_HANG_BOUND_S" -- env HOME="$TMP" TMPDIR="$TMP" AGENT_NAME=fixture \
		README_GATE="$TMP/no-readme-update-gate" RELEASE_LAND_CMD="$TMP/bin/land-stub" \
		RELEASE_RESERVE_CMD=true RELEASE_RELEASE_CMD=true RELEASE_PR_CMD="$pr_cmd" \
		bash scripts/release-local.sh --advance-only --fresh-main --version 1.2.4 ) >"$out" 2>&1 || rc=$?
else
	( cd "$repo" && env HOME="$TMP" TMPDIR="$TMP" AGENT_NAME=fixture \
		README_GATE="$TMP/no-readme-update-gate" RELEASE_LAND_CMD="$TMP/bin/land-stub" \
		RELEASE_RESERVE_CMD=true RELEASE_RELEASE_CMD=true RELEASE_PR_CMD="$pr_cmd" \
		bash scripts/release-local.sh --advance-only --fresh-main --version 1.2.4 ) >"$out" 2>&1 || rc=$?
fi
elapsed=$(( $(date +%s) - started ))
after=$(git -C "$origin" rev-parse refs/heads/main)
land_calls=0
[ ! -f "$land_log" ] || land_calls=$(wc -l <"$land_log" | tr -d ' ')
pr_calls=0
[ ! -f "$pr_log" ] || pr_calls=$(wc -l <"$pr_log" | tr -d ' ')
gate_runs=0
[ ! -f "$gate_log" ] || gate_runs=$(wc -l <"$gate_log" | tr -d ' ')

if [ "$CASE" = disjoint ]; then
	# ADVANCEPR1: the advance is published as its own pull request. The shipped path re-parents, reproduces, opens the PR
	# through RELEASE_PR_CMD and stops at the prepared state (rc 3, NEXT_VERSION_PR_PENDING); it does not push hosted main
	# and does not call land, because no PR carries the commit yet.
	[ "$rc" = 3 ] || bad "disjoint: advance ended rc $rc, not 3 (prepared: PR pending)"
	grep -q 'NEXT_VERSION_REPARENTED' "$out" || bad "disjoint: the advance did not report NEXT_VERSION_REPARENTED"
	grep -q 'NEXT_VERSION_PR_PENDING' "$out" || bad "disjoint: the advance did not report NEXT_VERSION_PR_PENDING"
	grep -q 'NEXT_VERSION_MAIN_MOVED' "$out" && bad "disjoint: the advance refused NEXT_VERSION_MAIN_MOVED"
	[ "$gate_runs" = 1 ] || bad "disjoint: the commit gate ran $gate_runs times, not once"
	[ "$land_calls" = 0 ] || bad "disjoint: land was called $land_calls times; the PR path never lands"
	[ "$pr_calls" = 1 ] || bad "disjoint: the PR command ran $pr_calls times, not once"
	if [ "$pr_calls" = 1 ]; then
		# The advance names its own commit (NEXT_VERSION_REPARENTED: <prepared> -> <reparented>), and the PR command must
		# run at exactly that commit - in a throwaway checkout, not the canonical work tree, and not on hosted main.
		advance_sha=$(sed -n 's/.*NEXT_VERSION_REPARENTED: [0-9a-f]* -> \([0-9a-f]*\).*/\1/p' "$out" | tail -1)
		pr_head=$(cut -f2 "$pr_log")
		pr_cwd=$(cut -f1 "$pr_log")
		pr_args=$(cut -f3- "$pr_log")
		[ -n "$advance_sha" ] || bad "disjoint: the output does not name the re-parented advance commit"
		[ "$pr_head" = "$advance_sha" ] || bad "disjoint: the PR ran at $pr_head, not the advance commit $advance_sha"
		[ "$pr_cwd" != "$repo" ] || bad "disjoint: the PR command ran in the canonical work tree"
		git -C "$repo" show -s --format=%s "$pr_head" | grep -q '^chore(release): next version ' || bad "disjoint: the PR ran at a commit that is not the next-version advance"
		git -C "$repo" cat-file -e "$pr_head^{commit}" 2>/dev/null || bad "disjoint: the PR's commit is not in the fixture repository"
		git -C "$origin" cat-file -e "$pr_head^{commit}" 2>/dev/null && bad "disjoint: the advance commit is already on hosted main before its PR"
		case "$pr_args" in *--bead\ ompkit-d8qic*) ;; *) bad "disjoint: the PR command did not receive --bead ompkit-d8qic ($pr_args)" ;; esac
		case "$pr_args" in *--slug\ next-version-1.2.5*) ;; *) bad "disjoint: the PR command did not receive --slug next-version-1.2.5 ($pr_args)" ;; esac
		conveyor=$(git -C "$origin" log -1 --format=%H --grep='^conveyor landed' refs/heads/main)
		[ -n "$conveyor" ] || bad "disjoint: the conveyor commit is not on hosted main"
		[ "$after" = "$conveyor" ] || bad "disjoint: hosted main's tip is not the conveyor commit"
		[ "$after" != "$before" ] || bad "disjoint: the conveyor did not move hosted main while the gate ran"
		git -C "$origin" cat-file -e "refs/heads/main:conveyor-1.txt" 2>/dev/null || bad "disjoint: the conveyor's file was lost"
		# Nothing is promoted onto hosted main on the PR path: the tagged source keeps its fragment for whoever lands the PR.
		git -C "$origin" cat-file -e "refs/heads/main:changelog.d/shipped.md" 2>/dev/null || bad "disjoint: the tagged source's fragment was lost from hosted main"
	fi
elif [ "$CASE" = overlap ]; then
	[ "$rc" = 4 ] || bad "overlap: advance ended rc $rc, not 4 (refused)"
	grep -q 'NEXT_VERSION_MAIN_MOVED' "$out" || bad "overlap: the refusal is not NEXT_VERSION_MAIN_MOVED"
	grep -q 'NEXT_VERSION_REPARENTED' "$out" && bad "overlap: the advance re-parented over a package.json change"
	[ "$land_calls" = 0 ] || bad "overlap: land was called $land_calls times"
	[ "$pr_calls" = 0 ] || bad "overlap: the PR command ran $pr_calls times; a refused advance opens no PR"
	git -C "$origin" show refs/heads/main:package.json | grep -q '"version": "1.2.5"' && bad "overlap: hosted main states 1.2.5"
	git -C "$origin" log -1 --format=%s refs/heads/main | grep -q '^conveyor landed ' || bad "overlap: hosted main's tip is not the conveyor's"
fi

if [ "$CASE" = pr-hang ]; then
	# The planted negative: the PR step never returns. The file must fail (rc not 0) inside its own bound, never claim a
	# pending PR, and never publish; a repaired script that still honored the plant would pass, which is the defect this
	# box catches.
	[ "$rc" != 0 ] || bad "pr-hang: the advance succeeded while its PR step hung"
	grep -q 'NEXT_VERSION_PR_PENDING' "$out" && bad "pr-hang: a hung PR step reported pending"
	[ "$elapsed" -le "$PR_HANG_BOUND_S" ] || bad "pr-hang: the file spent ${elapsed}s past its ${PR_HANG_BOUND_S}s bound"
	[ "$land_calls" = 0 ] || bad "pr-hang: land was called $land_calls times; the PR path never lands"
	git -C "$origin" show refs/heads/main:package.json | grep -q '"version": "1.2.5"' && bad "pr-hang: the advance reached hosted main"
	git -C "$origin" log -1 --format=%s refs/heads/main | grep -q '^conveyor landed ' || bad "pr-hang: hosted main's tip is not the conveyor's"
	bad "pr-hang: planted hang reached the PR step; the test fails as the negative requires"
fi

if [ "$fail" != 0 ]; then
	printf -- '--- release-local output (rc %s, gate runs %s, land calls %s, pr calls %s, %ss) ---\n' "$rc" "$gate_runs" "$land_calls" "$pr_calls" "$elapsed"
	cat "$out"
	exit 1
fi
printf 'release-advance-reparent %s: ok in %ss\n' "$CASE" "$elapsed"
exit 0
