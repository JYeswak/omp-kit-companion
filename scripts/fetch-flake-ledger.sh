#!/bin/sh
# decision: read the live artifact list from the GitHub API (name flake-ledger, head_branch main, per_page 100); reason: the trailing-week ledger is live state, never a hand-copied fact; who: AmberHeron; when: 2026-12-23
# Fetch the newest main-branch flake-ledger artifact into OUT_DIR. Requires REPO and GH_TOKEN in the environment.
# A failed fetch is a visible warning and never reds the run: the aggregator continues with a fresh seven-day window.
set -u
out=${1:?usage: fetch-flake-ledger.sh OUT_DIR}
warning() { printf '::warning title=flake-ledger fetch::%s\n' "$1" >&2; }
mkdir -p "$out" || { warning "cannot create $out"; exit 0; }
tmp="$out/artifacts.json"
if ! gh api --paginate --slurp "repos/$REPO/actions/artifacts?name=flake-ledger&per_page=100" > "$tmp"; then
	warning "artifact list request failed; the flake list starts a fresh seven-day window"
	rm -f "$tmp"
	exit 0
fi
id="$(jq -r '[.[].artifacts[] | select(.expired | not) | select(.workflow_run.head_branch == "main")] | sort_by(.created_at) | last | .id // empty' "$tmp" 2>/dev/null)"
rm -f "$tmp"
if [ -z "$id" ]; then exit 0; fi
if ! gh api "repos/$REPO/actions/artifacts/$id/zip" > "$out/ledger.zip"; then
	warning "ledger artifact download failed; the flake list starts a fresh seven-day window"
	rm -f "$out/ledger.zip"
	exit 0
fi
if ! unzip -o -q "$out/ledger.zip" -d "$out"; then
	warning "ledger artifact unzip failed; the flake list starts a fresh seven-day window"
	rm -f "$out/ledger.zip"
	exit 0
fi
rm -f "$out/ledger.zip"
ledger="$(find "$out" -type f -name flake-ledger.json -print -quit)"
if [ -n "$ledger" ] && [ "$ledger" != "$out/flake-ledger.json" ]; then mv "$ledger" "$out/flake-ledger.json"; fi
