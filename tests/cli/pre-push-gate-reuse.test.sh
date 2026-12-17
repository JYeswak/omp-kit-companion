#!/bin/sh
# GATEREUSE1 (2026-12-17): the pre-push adapter used to run the same fresh gate omp-kit land had
# already run on the exact candidate, doubling every landing to 4-11 minutes. A land that judged
# GREEN writes a verdict record; the duplicate run is skipped only when a fresh PASS record matches
# this push on schema, candidate, tree, base and the judge/selection digests this run computes.
# The digests below are produced by the production module (src/land-gate-verdict.ts), so a drift in
# either the shell mirror or the module fails a case instead of silently widening the skip.
pass=0
fail=0
# shellcheck source=tests/cli/pre-push-gate-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/pre-push-gate-fixtures.sh"

marker="$TMP/reuse-marker"
: > "$marker"
export GATEREUSE_MARKER="$marker"

mkrepo reuse-case 'exit 0' 'exit 0' > /dev/null
repo="$TMP/reuse-case"
# The seed carries the real judging scripts; only a missing one gets a valid stub, never a broken one.
[ -f "$repo/scripts/suite-metrics.py" ] || printf '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n' > "$repo/scripts/suite-metrics.py"
for f in scripts/test-budget.ts scripts/full-suite-verdict-store.py scripts/affected-tests.ts; do
	[ -f "$repo/$f" ] || printf '#!/bin/sh\nexit 0\n' > "$repo/$f"
done
git -C "$repo" add -A
git -C "$repo" commit -qm '[test] judging closure'
# The stub reads GATEREUSE_MARKER when it runs, so the variable must survive into the written file.
# shellcheck disable=SC2016
printf '#!/bin/sh\nprintf "gate-ran\\n" >> "$GATEREUSE_MARKER"\nexit 0\n' > "$repo/scripts/fresh-gate.sh"
printf 'tests/x.test.ts\n' > "$repo/scripts/gate-ci-only.tsv"
git -C "$repo" add -A
git -C "$repo" commit -qm '[test] candidate'
base=$(git -C "$repo" rev-parse HEAD~1)
head=$(git -C "$repo" rev-parse HEAD)
tree=$(git -C "$repo" rev-parse "$head^{tree}")
affected=$(git -C "$repo" rev-parse "$base:scripts/affected-tests.ts")
manifest=$(git -C "$repo" rev-parse "$head:scripts/gate-ci-only.tsv")
changed=$(git -C "$repo" diff --name-only "$base" "$head")
fresh=$(git -C "$repo" rev-parse "$base:scripts/fresh-gate.sh")
metrics=$(git -C "$repo" rev-parse "$base:scripts/suite-metrics.py")
budget=$(git -C "$repo" rev-parse "$base:scripts/test-budget.ts")
storepy=$(git -C "$repo" rev-parse "$base:scripts/full-suite-verdict-store.py")

# The record's judge/selection digests come from the module land itself uses, not from the shell mirror.
key=$(cd "$KITREPO" && bun -e '
import { judgeDigest, selectionDigest, VERDICT_SCHEMA } from "./src/land-gate-verdict.ts";
const [tree, base, affected, manifest, changed, fresh, metrics, budget, storepy] = process.argv.slice(1);
const judge = judgeDigest([
  { path: "scripts/fresh-gate.sh", sha: fresh },
  { path: "scripts/suite-metrics.py", sha: metrics },
  { path: "scripts/test-budget.ts", sha: budget },
  { path: "scripts/full-suite-verdict-store.py", sha: storepy },
]);
const selection = selectionDigest({ changed: changed.split("\n").filter(Boolean), affectedTests: affected, gateCiOnly: manifest });
console.log(JSON.stringify({ schema: VERDICT_SCHEMA, tree, base, judge, selection }));
' "$tree" "$base" "$affected" "$manifest" "$changed" "$fresh" "$metrics" "$budget" "$storepy")
python3 - "$tree" "$base" "$affected" "$manifest" "$changed" "$fresh" "$metrics" "$budget" "$storepy" <<'PYMIRROR' > "$TMP/mirror-key.json" 2>/dev/null
import hashlib, json, sys
(tree, base, affected, manifest, changed, fresh, metrics, budget, storepy) = sys.argv[1:10]
def digest(parts):
    h = hashlib.sha256()
    h.update(b"OMP-KIT-LAND-GATE-VERDICT-v1\0")
    h.update(json.dumps(list(parts), separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    return h.hexdigest()
judge = digest([f"{p}:{b}" for p, b in sorted([
    ("scripts/fresh-gate.sh", fresh),
    ("scripts/suite-metrics.py", metrics),
    ("scripts/test-budget.ts", budget),
    ("scripts/full-suite-verdict-store.py", storepy),
])])
selection = digest(["\n".join(sorted([line for line in changed.split("\n") if line])), affected, manifest])
print(json.dumps({"schema": "omp-kit-land-gate-verdict-v1", "tree": tree, "base": base, "judge": judge, "selection": selection}, separators=(",", ":")))
PYMIRROR
mirror=$(cat "$TMP/mirror-key.json")
# The shell mirror the adapter runs must equal the module land writes with, byte for byte; a drift
# here would silently widen the skip, so it fails the fixture instead of printing a warning.
if [ "$key" != "$mirror" ]; then
	printf 'GATEREUSE1 mirror drift\nKEYMODULE  %s\nKEYMIRROR %s\n' "$key" "$mirror"
	exit 1
fi
if [ -z "$key" ]; then
	printf 'GATEREUSE1 fixture: could not compute the production key\n'
	exit 1
fi

# with_verdict <createdMs> <key-json-without-braces> [candidate]
with_verdict() {
	store="$repo/.git/omp-kit/gate-verdicts"
	mkdir -p "$store"
	candidate=${3:-$head}
	cat > "$store/case.json" <<EOF
{"version":1,"key":$(printf '%s' "$2" | sed "s/^{/{\"candidate\":\"$candidate\",/")},"verdict":"PASS","createdMs":$1}
EOF
}

# full_key: the module's key fields (the candidate is added by with_verdict).
full_key=$(printf '%s' "$key" | sed 's/}$//')
zeros40=$(printf '%040d' 0)
now=$(python3 -c 'import time; print(int(time.time() * 1000))')

# 1. Exact key match: the duplicate run is skipped and the head gate never runs.
: > "$marker"
with_verdict "$now" "$full_key"
rc=$(run_adapter "$repo")
out=$(cat "$TMP/out")
if [ "$rc" = 0 ] && printf '%s' "$out" | grep -Fq 'reuse land verdict' && ! grep -Fqx 'gate-ran' "$marker"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1))
	printf 'GATEREUSE1 exact-key FAILED rc=%s marker=[%s]\n%s\n' "$rc" "$(cat "$marker")" "$out"
fi

# 2. Base mismatch: a pass judged against another base is not this push's verdict.
: > "$marker"
with_verdict "$now" "$(printf '%s' "$full_key" | sed "s/\"base\":\"$base\"/\"base\":\"$zeros40\"/")"
rc=$(run_adapter "$repo")
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 base-mismatch FAILED: the gate did not run rc=%s\n' "${rc:-?}"; tail -6 "$TMP/out"; fi

# 3. Judge mismatch: a record from a different judging closure is not this run's verdict.
: > "$marker"
with_verdict "$now" "$(printf '%s' "$full_key" | sed "s/\"judge\":\"[0-9a-f]*\"/\"judge\":\"$zeros40\"/")"
rc=$(run_adapter "$repo")
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 judge-mismatch FAILED: the gate did not run rc=%s\n' "${rc:-?}"; tail -6 "$TMP/out"; fi

# 4. Selection mismatch: the changed set or manifest moved.
: > "$marker"
with_verdict "$now" "$(printf '%s' "$full_key" | sed "s/\"selection\":\"[0-9a-f]*\"/\"selection\":\"$zeros40\"/")"
rc=$(run_adapter "$repo")
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 selection-mismatch FAILED: the gate did not run rc=%s\n' "${rc:-?}"; tail -6 "$TMP/out"; fi

# 5. Stale record: outside the window, it is re-judged.
: > "$marker"
with_verdict "$((now - 20 * 60 * 1000))" "$full_key"
rc=$(run_adapter "$repo")
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 stale-record FAILED: the gate did not run rc=%s\n' "${rc:-?}"; tail -6 "$TMP/out"; fi

# 6. Record for another commit: not this push.
: > "$marker"
with_verdict "$now" "$full_key" "$base"
rc=$(run_adapter "$repo")
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 foreign-record FAILED: the gate did not run rc=%s\n' "${rc:-?}"; tail -6 "$TMP/out"; fi

# 7. No store at all.
: > "$marker"
rm -rf "$repo/.git/omp-kit/gate-verdicts"
rc=$(run_adapter "$repo")
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 no-store FAILED: the gate did not run rc=%s\n' "${rc:-?}"; tail -6 "$TMP/out"; fi

printf 'pre-push-gate-reuse: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = 0 ]
