#!/bin/sh
# decision: read the live artifact list from the GitHub API (name flake-ledger, head_branch main, per_page 100); reason: the trailing-week ledger is live state, never a hand-copied fact; who: AmberHeron; when: 2026-12-23
# Fetch the newest main-branch flake-ledger artifact into OUT_DIR. Requires REPO and GH_TOKEN in the environment.
set -eu
out=${1:?usage: fetch-flake-ledger.sh OUT_DIR}
mkdir -p "$out"
tmp="$out/artifacts.json"
gh api --paginate --slurp "repos/$REPO/actions/artifacts?name=flake-ledger&per_page=100" > "$tmp"
id="$(jq -r '[.[].artifacts[] | select(.expired | not) | select(.workflow_run.head_branch == "main")] | sort_by(.created_at) | last | .id // empty' "$tmp")"
rm -f "$tmp"
if [ -n "$id" ]; then
	gh api "repos/$REPO/actions/artifacts/$id/zip" > "$out/ledger.zip"
	unzip -o -q "$out/ledger.zip" -d "$out"
	rm -f "$out/ledger.zip"
	ledger="$(find "$out" -type f -name flake-ledger.json -print -quit)"
	if [ -n "$ledger" ] && [ "$ledger" != "$out/flake-ledger.json" ]; then
		mv "$ledger" "$out/flake-ledger.json"
	fi
fi
