#!/bin/sh
# LANDQUEUE1 (ompkit-land-queue-37n99) end to end: two single-commit candidates whose sole parent is an
# ancestor of origin/main are drained through the land queue in one run. For each, the queue re-parents the
# reviewed patch onto the live tip, proves the approved digest, runs the parent's gate on the PUBLISHED sha
# and publishes; the gate log must name the published sha, and the published tree must be the merge-tree of
# the tip and the reviewed commit. Nothing here touches the caller's repository: it is a throwaway clone.
set -eu

KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
REPO_TMP="$KITREPO/var/agent-tmp"
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITREPO/scripts/kitlib-tmp.sh"
# shellcheck disable=SC2034
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP land-queue-live || exit 1

BUN=$(command -v bun) || { printf 'FAIL LANDQUEUE1 live: bun is not on PATH\n' >&2; exit 1; }
PYTHON=$(command -v python3) || { printf 'FAIL LANDQUEUE1 live: python3 is not on PATH\n' >&2; exit 1; }

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0
git init -q --bare --initial-branch=main "$TMP/origin.git"
git clone -q "$TMP/origin.git" "$TMP/work"
git -C "$TMP/work" config user.name "land queue live"
git -C "$TMP/work" config user.email "land-queue@example.invalid"

GATE_LOG="$TMP/gate.log"
: >"$GATE_LOG"
mkdir -p "$TMP/work/scripts"
cat >"$TMP/work/scripts/fresh-gate.sh" <<GATE
#!/bin/sh
printf '%s\n' "\$2" >>"$GATE_LOG"
printf 'FRESH-GATE: GREEN commit=%s\n' "\$2"
GATE
chmod +x "$TMP/work/scripts/fresh-gate.sh"
printf 'owned baseline\n' >"$TMP/work/owned.txt"
printf 'peer baseline\n' >"$TMP/work/peer.txt"
git -C "$TMP/work" add -A
git -C "$TMP/work" commit -qm "base [test]"
git -C "$TMP/work" push -q -u origin HEAD:refs/heads/main

# An ovnfs stand-in, as the TypeScript land fixtures use: the gate's fixed PATH carries no ovnfs, and land
# publishes from a private checkout. `new` copies this repository and detaches at the rev; `rm` removes it.
mkdir -p "$TMP/bin" "$TMP/checkouts"
cat >"$TMP/bin/ovnfs" <<OVNFS
#!/bin/sh
case "\$1" in
  new)
    shift; name=""; rev=""
    while [ \$# -gt 0 ]; do case "\$1" in --name) name="\$2"; shift 2 ;; --rev) rev="\$2"; shift 2 ;; *) shift ;; esac; done
    dest="$TMP/checkouts/\$name"
    if [ -e "\$dest" ]; then printf 'checkout %s exists\n' "\$name" >&2; exit 1; fi
    cp -R "\$PWD" "\$dest" || exit 1
    git -C "\$dest" checkout -q --detach "\$rev" || exit 1
    printf '%s\n' "\$dest" ;;
  rm) rm -r -- "$TMP/checkouts/\$2" ;;
  snap) printf 'snap-%s\n' "\$2" ;;
  *) exit 2 ;;
esac
OVNFS
chmod +x "$TMP/bin/ovnfs"
PATH="$TMP/bin:$PATH"
export PATH

# A gh stand-in: the reviewed candidate reads as a green pull request for exactly the sha in gh-sha.
cat >"$TMP/bin/gh" <<GH
#!/bin/sh
sha=\$(cat "$TMP/gh-sha")
case "\$1 \$2" in
  "pr list") printf '[{"number":7,"url":"https://example.invalid/pr/7","headRefOid":"%s"}]\n' "\$sha" ;;
  "pr view") printf '{"headRefOid":"%s","baseRefName":"main","url":"https://example.invalid/pr/7"}\n' "\$sha" ;;
  "pr checks") printf '[{"workflow":"ci.yml","state":"SUCCESS","name":"verify","bucket":"pass"}]\n' ;;
  *) exit 1 ;;
esac
GH
chmod +x "$TMP/bin/gh"

land() {
	( cd "$TMP/work" && AGENT_NAME=LandQueueLive TMUX_PANE=%60 OMP_KIT_GH="$TMP/bin/gh" "$BUN" "$KITREPO/src/cli.ts" land \
		--exact-parent "$1" --queue --approved-diff "$2" --apply --yes --json ) >"$TMP/land-$3.json" 2>"$TMP/land-$3.err"
}

assert() {
	if ! "$@"; then
		printf 'FAIL LANDQUEUE1 live: %s\n' "$*" >&2
		exit 1
	fi
}

drained=0
for round in 1 2; do
	git -C "$TMP/work" fetch -q origin main
	git -C "$TMP/work" switch -q -C "reviewed-$round" FETCH_HEAD
	printf 'candidate %s\n' "$round" >"$TMP/work/candidate-$round.txt"
	git -C "$TMP/work" add -- "candidate-$round.txt"
	git -C "$TMP/work" commit -qm "feat: queue candidate $round [test]"
	REVIEWED=$(git -C "$TMP/work" rev-parse HEAD)
	PARENT=$(git -C "$TMP/work" rev-parse "$REVIEWED^")
	git -C "$TMP/work" switch -q main
	git -C "$TMP/work" reset -q --hard origin/main

	# A peer advances the trunk on a path this candidate does not touch: the review's parent is now an ancestor.
	git clone -q "$TMP/origin.git" "$TMP/peer-$round"
	git -C "$TMP/peer-$round" config user.name peer
	git -C "$TMP/peer-$round" config user.email "peer@example.invalid"
	printf 'peer advance %s\n' "$round" >"$TMP/peer-$round/peer-$round.txt"
	git -C "$TMP/peer-$round" add -- "peer-$round.txt"
	git -C "$TMP/peer-$round" commit -qm "peer advance $round [test]"
	git -C "$TMP/peer-$round" push -q origin HEAD:refs/heads/main
	TIP=$(git -C "$TMP/origin.git" rev-parse refs/heads/main)
	assert test "$TIP" != "$PARENT"

	DIGEST=$(git -C "$TMP/work" diff "$REVIEWED^" "$REVIEWED" -- | shasum -a 256 | cut -d' ' -f1)
	printf '%s\n' "$REVIEWED" >"$TMP/gh-sha"
	if ! land "$REVIEWED" "$DIGEST" "$round"; then
		printf 'FAIL LANDQUEUE1 live: land refused candidate %s\n' "$round" >&2
		cat "$TMP/land-$round.json" >&2 || :
		cat "$TMP/land-$round.err" >&2 || :
		exit 1
	fi
	git -C "$TMP/work" fetch -q origin main
	"$PYTHON" - "$TMP/land-$round.json" "$REVIEWED" "$TIP" "$DIGEST" "$TMP/origin.git" "$TMP/work" <<'PY' || exit 1
import json, subprocess, sys
body, reviewed, tip, digest, bare, work = sys.argv[1:7]
data = json.load(open(body)).get("data") or {}
def fail(why):
    print(f"FAIL LANDQUEUE1 live: {why}", file=sys.stderr); sys.exit(1)
if data.get("overall") != "PUSHED": fail(f"overall {data.get('overall')!r}")
published = data.get("pushed_sha")
if not isinstance(published, str) or published == reviewed: fail("no successor published")
parent = subprocess.run(["git", "--git-dir", bare, "rev-parse", f"{published}^"], capture_output=True, text=True, check=True).stdout.strip()
if parent != tip: fail(f"published parent {parent} is not the tip {tip}")
queue = data.get("exact_parent_queue") or {}
if queue.get("approved_diff_sha256") != digest: fail("approved digest not recorded")
if queue.get("candidate") != published or queue.get("root_candidate") != reviewed: fail("queue record names the wrong shas")
main = subprocess.run(["git", "--git-dir", bare, "rev-parse", "refs/heads/main"], capture_output=True, text=True, check=True).stdout.strip()
if main != published: fail(f"origin/main is {main}, not {published}")
tree = subprocess.run(["git", "--git-dir", bare, "rev-parse", f"{published}^{{tree}}"], capture_output=True, text=True, check=True).stdout.strip()
merge_base = subprocess.run(["git", "-C", work, "rev-parse", f"{reviewed}^"], capture_output=True, text=True, check=True).stdout.strip()
merged = subprocess.run(["git", "-C", work, "merge-tree", "--write-tree", f"--merge-base={merge_base}", tip, reviewed], capture_output=True, text=True, check=True).stdout.split("\n")[0]
if tree != merged: fail("published tree is not merge-tree(tip, candidate)")
print(published)
PY
	PUBLISHED=$(git -C "$TMP/origin.git" rev-parse refs/heads/main)
	if ! grep -Fq "$PUBLISHED" "$GATE_LOG"; then
		printf 'FAIL LANDQUEUE1 live: the gate never named the published sha %s\n' "$PUBLISHED" >&2
		exit 1
	fi
	drained=$((drained + 1))
done

assert test "$drained" -ge 2
printf 'PASS LANDQUEUE1 live: %s stranded single-commit candidates drained through the queue; each gate named its published sha\n' "$drained"
