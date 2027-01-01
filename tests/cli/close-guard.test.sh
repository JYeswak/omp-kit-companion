#!/bin/sh
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"
# close-guard.test.sh — ID1 close guard contract
# (ompkit-rc-epic-land-fix-release-dogfood-rz5.108).
# A stub br serves canned bead JSON; a fixture git repo carries commit
# trailers. Every verdict comes from exit codes plus complete output.
set -u

REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
# CLOSE_GUARD_MODULE names the guard copy under test; plant-parent.sh points it at the parent's guard (planted negative).
CHECK="${CLOSE_GUARD_MODULE:-$REPO/scripts/close-guard.sh}"
# shellcheck source=scripts/kitlib-tmp.sh
. "$REPO/scripts/kitlib-tmp.sh"
kitlib_tmp TMP close-guard-test || exit 1

pass=0
fail=0
mkdir -p "$TMP/bin"
cat > "$TMP/bin/br" <<'EOF'
#!/bin/sh
cat "$BR_GUARD_JSON_FILE"
EOF
chmod +x "$TMP/bin/br"
export PATH="$TMP/bin:/usr/bin:/bin"
export BR_GUARD_JSON_FILE="$TMP/bead.json"
set_bead() {
	printf '%s' "$1" > "$TMP/bead.json"
}

# CLOSEGUARDRECEIPT1: a close needs verify's pre-act permit under the kit state dir. The fixture state dir is private to this run.
export HOME="$TMP/home"
unset XDG_STATE_HOME BEADS_DB
mkdir -p "$HOME"
EXPORT=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
# issue_permit BEAD KIND EXPORT ATTEMPT VERIFIER TRACKER AGE_MS: write a permit as `omp-kit verify` does before its close act.
issue_permit() {
	P_BEAD=$1 P_KIND=$2 P_EXPORT=$3 P_ATTEMPT=$4 P_VERIFIER=$5 P_TRACKER=$6 P_AGE=$7 python3 - <<'PY'
import json, os, time
e = os.environ
now = int(time.time() * 1000)
issued = now - int(e["P_AGE"])
directory = os.path.join(e["HOME"], ".local", "state", "omp-kit", "close-permit")
os.makedirs(directory, mode=0o700, exist_ok=True)
doc = {"schema": 1, "kind": e["P_KIND"], "export": e["P_EXPORT"], "attempt_id": e["P_ATTEMPT"] or None, "verifier": e["P_VERIFIER"],
       "bead": e["P_BEAD"], "tracker": e["P_TRACKER"], "issued_at_ms": issued, "expires_at_ms": issued + 600000}
fd = os.open(os.path.join(directory, e["P_BEAD"] + ".json"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, json.dumps(doc).encode())
os.close(fd)
PY
}
# ledger_event PHASE ATTEMPT BEAD EXPORT VERIFIER TRACKER: append a verify-ledger event the way verify records its attempt.
ledger_event() {
	L_PHASE=$1 L_ATTEMPT=$2 L_BEAD=$3 L_EXPORT=$4 L_VERIFIER=$5 L_TRACKER=$6 python3 - <<'PY'
import json, os
e = os.environ
directory = os.path.join(e["HOME"], ".local", "state", "omp-kit", "verify-evidence")
os.makedirs(directory, mode=0o700, exist_ok=True)
event = {"schema_version": 1, "phase": e["L_PHASE"], "id": e["L_ATTEMPT"]}
if e["L_PHASE"] == "begin":
    # A live-readback attempt names no export commit (JSON null); export-kind attempts name their SHA.
    export_commit = e["L_EXPORT"] if e["L_EXPORT"] not in ("", "installed") else None
    event["context"] = {"tracker": e["L_TRACKER"], "bead": e["L_BEAD"], "export_commit": export_commit, "verifier": {"actor": e["L_VERIFIER"]}}
with open(os.path.join(directory, "2026-01-01.jsonl"), "a", encoding="utf-8") as handle:
    handle.write(json.dumps(event) + "\n")
PY
}
seq_n=0
# issue_ok: a begun, unfinalized attempt and its matching permit for $BEAD on the fixture tracker.
issue_ok() {
	seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
	ledger_event begin "$ATTEMPT" "$BEAD" "$EXPORT" Verifier "$TMP/db"
	issue_permit "$BEAD" export "$EXPORT" "$ATTEMPT" Verifier "$TMP/db" 0
}
# check_close LABEL WANT_RC PATTERN: one close through the guard in the fixture repo must exit WANT_RC and print PATTERN.
check_close() {
	(cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT
Lesson: ok") > "$TMP/out" 2>&1
	rc=$?
	if [ "$rc" = "$2" ] && grep -q -- "$3" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: rc=%s want %s out<<<%s>>>\n' "$1" "$rc" "$2" "$(cat "$TMP/out")"; fi
}

export AGENT_NAME="GuardTest"
BEAD=bead-1

# 1. caller holds the claim -> refused
set_bead '{"id":"bead-1","status":"in_progress","assignee":"GuardTest","labels":[]}'
if sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close > "$TMP/out" 2>&1; then
	fail=$((fail + 1)); printf 'FAIL claim: rc=0\n'
elif grep -q "holds the claim" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL claim: wrong refusal\n'
fi
# 2. another holder -> passes
set_bead '{"id":"bead-1","status":"in_progress","assignee":"OtherWorker","labels":[]}'
if sh "$CHECK" "$BEAD" --db "$TMP/db" > "$TMP/out" 2>&1; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL other: rc!=0\n'
fi

# 3. a fresh-context marker never bypasses a same-pane claim
set_bead '{"id":"bead-1","status":"in_progress","assignee":"GuardTest","labels":["reviewer-fresh-context:muse"]}'
if sh "$CHECK" "$BEAD" --db "$TMP/db" > "$TMP/out" 2>&1; then
	fail=$((fail + 1)); printf 'FAIL fresh-same-pane: rc=0\n'
else
	if grep -q "holds the claim" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL fresh-same-pane: wrong refusal\n'; fi
fi

# 4. unclaimed bead but caller trailer on a naming commit -> refused
repo="$TMP/repo"
mkdir -p "$repo"
git -C "$repo" init -q
git -C "$repo" config user.email "test@example.invalid"
git -C "$repo" config user.name "worker-1"
printf 'work\n' > "$repo/f.txt"
git -C "$repo" add f.txt
git -C "$repo" commit -qm "[test] work bead-1" -m "Agent: GuardTest" --no-verify 2>/dev/null
set_bead '{"id":"bead-1","status":"in_progress","assignee":"","labels":[]}'
if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" > "$TMP/out" 2>&1); then
	fail=$((fail + 1)); printf 'FAIL trailer: rc=0\n'
else
	if grep -q "Agent trailer" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL trailer: wrong refusal\n'; fi
fi

# 5. same repo, different caller -> passes
AGENT_NAME=SomebodyElse
export AGENT_NAME
if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" > "$TMP/out" 2>&1); then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL other-caller: rc!=0 out<<<%s>>>\n' "$(cat "$TMP/out")"
 fi
 
 # 6. LESSONOPTIONAL1: close without a lesson warns and passes
 set_bead '{"id":"bead-1","status":"in_progress","assignee":"","labels":[],"acceptance_criteria":"- [ ] [a] [build] control: gate prints ok \u0060printf ok\u0060 -> rc 0\n- [ ] [b] [build] planted: failure refused \u0060false\u0060 -> rc 1"}'
issue_ok
 if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT" > "$TMP/out" 2>&1); then
 	if grep -q "WARNING no Lesson:" "$TMP/out"; then
 		pass=$((pass + 1))
 	else
 		fail=$((fail + 1)); printf 'FAIL no-lesson: missing warning\n'
 	fi
 else
 	fail=$((fail + 1)); printf 'FAIL no-lesson: rc!=0\n'
 fi
 # 7. LESSON1: close with explicit none passes
issue_ok
 if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT
none" > "$TMP/out" 2>&1); then
 	pass=$((pass + 1))
 else
 	fail=$((fail + 1)); printf 'FAIL explicit-none: rc!=0\n'
 fi
 # 8. LESSON1: close with a real lesson passes
issue_ok
 if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT
Lesson: plant the negative case first" > "$TMP/out" 2>&1); then
 	pass=$((pass + 1))
 else
 	fail=$((fail + 1)); printf 'FAIL real-lesson: rc!=0\n'
 fi
 # 9. The Agent-trailer author may hand off to review without claiming a close.
 if (cd -- "$repo" && AGENT_NAME=GuardTest sh "$CHECK" "$BEAD" --db "$TMP/db" --sub update > "$TMP/out" 2>&1); then
 	pass=$((pass + 1))
 else
	fail=$((fail + 1)); printf 'FAIL author-review-handoff: rc!=0\n'
 fi

# 10-12 (ompkit-fp72.98): every historical implementer is refused, not only the
# first Agent trailer. Two commits: Alice then Bob; the claim moved to Carol.
repo2="$TMP/repo2"
mkdir -p "$repo2"
git -C "$repo2" init -q
git -C "$repo2" config user.email "test@example.invalid"
git -C "$repo2" config user.name "worker-2"
printf 'a\n' > "$repo2/f.txt"; git -C "$repo2" add f.txt
git -C "$repo2" commit -qm "[test] first pass fx-1.1" -m "Agent: Alice" --no-verify 2>/dev/null
printf 'b\n' > "$repo2/f.txt"; git -C "$repo2" add f.txt
git -C "$repo2" commit -qm "[test] second pass fx-1.1" -m "Agent: Bob" --no-verify 2>/dev/null
# an unrelated bead whose id extends fx-1.1 as a prefix
printf 'c\n' > "$repo2/f.txt"; git -C "$repo2" add f.txt
git -C "$repo2" commit -qm "[test] other bead fx-1.112" -m "Agent: Dave" --no-verify 2>/dev/null
set_bead '{"id":"fx-1.1","status":"in_progress","assignee":"Carol","labels":[]}'
for who in Bob Alice; do
	if (cd -- "$repo2" && AGENT_NAME=$who sh "$CHECK" fx-1.1 --db "$TMP/db" > "$TMP/out" 2>&1); then
		fail=$((fail + 1)); printf 'FAIL all-trailers %s: rc=0 out<<<%s>>>\n' "$who" "$(cat "$TMP/out")"
	else
		rc=$?
		if [ "$rc" = 4 ] && grep -q "Agent trailer" "$TMP/out"; then pass=$((pass + 1));
		else fail=$((fail + 1)); printf 'FAIL all-trailers %s: rc=%s out<<<%s>>>\n' "$who" "$rc" "$(cat "$TMP/out")"; fi
	fi
done
# 12. Dave implemented only fx-1.112; he may close fx-1.1 (exact id token)
if (cd -- "$repo2" && AGENT_NAME=Dave sh "$CHECK" fx-1.1 --db "$TMP/db" > "$TMP/out" 2>&1); then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL exact-id Dave: rc=%s out<<<%s>>>\n' "$?" "$(cat "$TMP/out")"
fi
# 13. Dave is still refused for his own bead fx-1.112
set_bead '{"id":"fx-1.112","status":"in_progress","assignee":"","labels":[]}'
if (cd -- "$repo2" && AGENT_NAME=dave sh "$CHECK" fx-1.112 --db "$TMP/db" > "$TMP/out" 2>&1); then
	fail=$((fail + 1)); printf 'FAIL own-bead Dave: rc=0\n'
else
	pass=$((pass + 1))
fi

# 14-15 (ompkit-fp72.98): a claim revision that moves between the first read
# and the decision is refused. This stub br serves bead.json on its first call
# and bead2.json afterwards, counting calls in $TMP/br.count.
mkdir -p "$TMP/bin2"
cat > "$TMP/bin2/br" <<'EOF'
#!/bin/sh
n=$(cat "$BR_GUARD_COUNT" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s\n' "$n" > "$BR_GUARD_COUNT"
if [ "$n" -gt 1 ]; then cat "$BR_GUARD_JSON_FILE2"; else cat "$BR_GUARD_JSON_FILE"; fi
EOF
chmod +x "$TMP/bin2/br"
set_bead '{"id":"fx-1.1","status":"in_progress","assignee":"Carol","updated_at":"2026-10-16T10:00:00Z","labels":[]}'
printf '%s' '{"id":"fx-1.1","status":"in_progress","assignee":"Erin","updated_at":"2026-10-16T10:00:05Z","labels":[]}' > "$TMP/bead2.json"
rm -f "$TMP/br.count"
if (cd -- "$repo2" && PATH="$TMP/bin2:$PATH" BR_GUARD_COUNT="$TMP/br.count" BR_GUARD_JSON_FILE2="$TMP/bead2.json" AGENT_NAME=Dave sh "$CHECK" fx-1.1 --db "$TMP/db" > "$TMP/out" 2>&1); then
	fail=$((fail + 1)); printf 'FAIL claim-moved: rc=0 out<<<%s>>>\n' "$(cat "$TMP/out")"
else
	rc=$?
	if [ "$rc" = 4 ] && grep -q "changed during the check (assignee Carol->Erin" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL claim-moved: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"; fi
fi
# 15. an unchanged second read proceeds
cp "$TMP/bead.json" "$TMP/bead2.json"
rm -f "$TMP/br.count"
if (cd -- "$repo2" && PATH="$TMP/bin2:$PATH" BR_GUARD_COUNT="$TMP/br.count" BR_GUARD_JSON_FILE2="$TMP/bead2.json" AGENT_NAME=Dave sh "$CHECK" fx-1.1 --db "$TMP/db" > "$TMP/out" 2>&1); then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL claim-stable: out<<<%s>>>\n' "$(cat "$TMP/out")"
fi
# 16-26 (ompkit-8c3k6): a native close is admitted only with verify's own pre-act permit for the exact attempt.
set_bead '{"id":"bead-1","status":"in_review","assignee":"","labels":[],"acceptance_criteria":"- [ ] [a] [build] control: gate prints ok \u0060printf ok\u0060 -> rc 0\n- [ ] [b] [build] planted: failure refused \u0060false\u0060 -> rc 1"}'
# 16. no permit: refused, even from a non-author with a clean history
check_close receiptless-close 4 "NO_VERIFY_RECEIPT"
# 17. a fresh permit with its begun attempt passes and is consumed
issue_ok
check_close fresh-permit 0 "close-guard: OK"
if [ -e "$HOME/.local/state/omp-kit/close-permit/$BEAD.json" ]; then fail=$((fail + 1)); printf 'FAIL consumed: permit still on disk\n'; else pass=$((pass + 1)); fi
# 18. the same permit cannot admit a second close
check_close reused-permit 4 "NO_VERIFY_RECEIPT"
# 19. a hand-written permit with no attempt in the ledger admits nothing
issue_permit "$BEAD" export "$EXPORT" att-forged Verifier "$TMP/db" 0
check_close forged-permit 4 "not in the verify ledger"
# 20. an attempt that already finalized cannot admit a close
issue_ok
ledger_event finalize "$ATTEMPT" "$BEAD" "$EXPORT" Verifier "$TMP/db"
check_close finalized-attempt 4 "already finalized"
# 21. a permit written for another bead and moved onto this one
issue_permit bead-2 export "$EXPORT" att-x Verifier "$TMP/db" 0
cp "$HOME/.local/state/omp-kit/close-permit/bead-2.json" "$HOME/.local/state/omp-kit/close-permit/$BEAD.json"
check_close other-bead 4 "names bead-2"
# 22. a permit for another tracker
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" "$EXPORT" Verifier "$TMP/other-db"
issue_permit "$BEAD" export "$EXPORT" "$ATTEMPT" Verifier "$TMP/other-db" 0
check_close other-tracker 4 "names tracker"
# 23. an expired permit
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" "$EXPORT" Verifier "$TMP/db"
issue_permit "$BEAD" export "$EXPORT" "$ATTEMPT" Verifier "$TMP/db" 700000
check_close expired-permit 4 "validity window"
# 24. the permit's verifier or export differs from the ledger's attempt
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" "$EXPORT" Verifier "$TMP/db"
issue_permit "$BEAD" export "$EXPORT" "$ATTEMPT" SomeoneElse "$TMP/db" 0
check_close verifier-mismatch 4 "does not match"
issue_permit "$BEAD" export bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb "$ATTEMPT" Verifier "$TMP/db" 0
check_close export-mismatch 4 "does not match"
# 25. a live-readback permit binds the attempt verify opened for the readback; a file alone admits nothing
issue_permit "$BEAD" live-readback installed "" Verifier "$TMP/db" 0
check_close live-readback-no-attempt 4 "live-readback permit"
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close live-readback-no-begin 4 "not in the verify ledger"
ledger_event begin "$ATTEMPT" "$BEAD" installed Verifier "$TMP/db"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close live-readback 0 "close-guard: OK"
# 25b. REPLAYGATE1: a valid permit cannot close prose-only acceptance, and the refusal names
# acceptance line 1 and the missing command. This is the real close-guard seam the planted box binds.
set_bead '{"id":"bead-1","status":"in_review","assignee":"","labels":[],"acceptance_criteria":"- [ ] [a] [build] prose only with no replay command"}'
issue_ok
if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT
Lesson: ok") > "$TMP/out" 2>&1; then
	fail=$((fail + 1)); printf 'FAIL replaygate-prose: rc=0 out<<<%s>>>\n' "$(cat "$TMP/out")"
elif grep -q "REPLAYGATE1" "$TMP/out" && grep -q "acceptance line 1" "$TMP/out" && grep -q "no-command" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL replaygate-prose: wrong refusal out<<<%s>>>\n' "$(cat "$TMP/out")"
fi
# 25c. REPLAYGATE1: the cited close sha must match the export the verify permit bound
CANONICAL_ACCEPTANCE="- [ ] [a] [build] control: gate prints ok \`printf ok\` -> rc 0\n- [ ] [b] [build] planted: failure refused \`false\` -> rc 1"
set_bead "{\"id\":\"bead-1\",\"status\":\"in_review\",\"assignee\":\"\",\"labels\":[],\"acceptance_criteria\":\"$CANONICAL_ACCEPTANCE\"}"
issue_ok
if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
Lesson: ok") > "$TMP/out" 2>&1; then
	fail=$((fail + 1)); printf 'FAIL replaygate-unrelated-sha: rc=0\n'
elif grep -q "REPLAYGATE1" "$TMP/out" && grep -q "matching the close permit export" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL replaygate-unrelated-sha: wrong refusal out<<<%s>>>\n' "$(cat "$TMP/out")"
fi
# 25d. REPLAYGATE1 fails closed when the checker is not beside the guard
set_bead "{\"id\":\"bead-1\",\"status\":\"in_review\",\"assignee\":\"\",\"labels\":[],\"acceptance_criteria\":\"$CANONICAL_ACCEPTANCE\"}"
issue_ok
guard_only="$TMP/guard-only"
mkdir -p "$guard_only"
cp "$REPO/scripts/close-guard.sh" "$guard_only/close-guard.sh"
for dep in br-update-lint.py kitlib_run.py kitlib_tmp.py pysafe.py; do
	cp "$REPO/scripts/$dep" "$guard_only/$dep"
done
if (cd -- "$repo" && sh "$guard_only/close-guard.sh" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT
Lesson: ok") > "$TMP/out" 2>&1; then
	fail=$((fail + 1)); printf 'FAIL replaygate-missing-checker: rc=0\n'
elif grep -q "REPLAYGATE1" "$TMP/out" && grep -q "checker missing" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL replaygate-missing-checker: wrong refusal out<<<%s>>>\n' "$(cat "$TMP/out")"
fi
# 25d2. REPLAYGATE1 runs the checker through python3, so a packaged non-executable 0644 checker still closes.
cp "$REPO/scripts/check-bead-replayable.py" "$guard_only/check-bead-replayable.py"
cp "$REPO/scripts/ac_phase.py" "$guard_only/ac_phase.py"
chmod 0644 "$guard_only/check-bead-replayable.py"
set_bead "{\"id\":\"bead-1\",\"status\":\"in_review\",\"assignee\":\"\",\"labels\":[],\"acceptance_criteria\":\"$CANONICAL_ACCEPTANCE\"}"
issue_ok
if (cd -- "$repo" && sh "$guard_only/close-guard.sh" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
replayed at $EXPORT
Lesson: ok") > "$TMP/out" 2>&1; then
	if grep -q "close-guard: OK" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL replaygate-readonly-checker: wrong output out<<<%s>>>\n' "$(cat "$TMP/out")"; fi
else
	fail=$((fail + 1)); printf 'FAIL replaygate-readonly-checker: rc!=0 out<<<%s>>>\n' "$(cat "$TMP/out")"
fi
# 25e. REPLAYGATE1/live-readback: a normal unlabeled all-live bead (the direct all-live readback shape)
# closes under an installed live-readback permit without a planted [build] box. Before AmberHeron this
# was refused no-planted-negative. It carries no live-readback label on purpose.
LIVE_ONLY_AC='- [ ] [a] [live] on the installed kit \u0060printf ok\u0060 -> rc 0'
set_bead "{\"id\":\"bead-1\",\"status\":\"open\",\"assignee\":\"Author\",\"labels\":[],\"acceptance_criteria\":\"$LIVE_ONLY_AC\"}"
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" installed Verifier "$TMP/db"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close replaygate-live-readback-all-live 0 "close-guard: OK"
# 25f. the same installed permit still refuses a malformed [live] box (no replay command), so verify
# refuses it before ticking and no recovery close is needed.
set_bead '{"id":"bead-1","status":"open","assignee":"Author","labels":[],"acceptance_criteria":"- [ ] [a] [live] prose-only live box with no replay command"}'
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" installed Verifier "$TMP/db"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close replaygate-live-readback-malformed 4 "REPLAYGATE1"
# 25g. AmberHeron: native verify admits a checked [build] box plus an open [live] box (every OPEN box is
# live/after) and ticks [b] before close. Both the pre-tick shape and the post-tick all-checked shape close
# under an installed live-readback permit.
CHECKED_BUILD_LIVE_AC='- [x] [a] [build] control: earlier verified box \u0060true\u0060 -> rc 0\n- [ ] [b] [live] readback \u0060printf ok\u0060 -> rc 0 and contains ok'
set_bead "{\"id\":\"bead-1\",\"status\":\"open\",\"assignee\":\"Author\",\"labels\":[],\"acceptance_criteria\":\"$CHECKED_BUILD_LIVE_AC\"}"
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" installed Verifier "$TMP/db"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close replaygate-live-readback-checked-build 0 "close-guard: OK"
CHECKED_BUILD_TICKED_AC='- [x] [a] [build] control: earlier verified box \u0060true\u0060 -> rc 0\n- [x] [b] [live] readback \u0060printf ok\u0060 -> rc 0 and contains ok'
set_bead "{\"id\":\"bead-1\",\"status\":\"open\",\"assignee\":\"Author\",\"labels\":[],\"acceptance_criteria\":\"$CHECKED_BUILD_TICKED_AC\"}"
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" installed Verifier "$TMP/db"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close replaygate-live-readback-checked-build-ticked 0 "close-guard: OK"
# 25h. an unchecked [build] obligation is never dropped under the installed permit: without a planted
# negative the close is still refused.
OPEN_BUILD_LIVE_AC='- [ ] [a] [build] control: not yet verified \u0060true\u0060 -> rc 0\n- [ ] [b] [live] readback \u0060printf ok\u0060 -> rc 0'
set_bead "{\"id\":\"bead-1\",\"status\":\"open\",\"assignee\":\"Author\",\"labels\":[],\"acceptance_criteria\":\"$OPEN_BUILD_LIVE_AC\"}"
seq_n=$((seq_n + 1)); ATTEMPT="att-$seq_n"
ledger_event begin "$ATTEMPT" "$BEAD" installed Verifier "$TMP/db"
issue_permit "$BEAD" live-readback installed "$ATTEMPT" Verifier "$TMP/db" 0
check_close replaygate-live-readback-open-build 4 "no-planted-negative"
# 26. the handoff to review needs no permit
if (cd -- "$repo" && sh "$CHECK" "$BEAD" --db "$TMP/db" --sub update > "$TMP/out" 2>&1); then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL update-needs-no-permit\n'; fi
# 27. a relative state dir is unusable, not a silent fallback
if (cd -- "$repo" && XDG_STATE_HOME=relative/state sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
Lesson: ok" > "$TMP/out" 2>&1); then fail=$((fail + 1)); printf 'FAIL relative-state: rc=0\n';
elif grep -q "no usable kit state dir" "$TMP/out"; then pass=$((pass + 1));
else fail=$((fail + 1)); printf 'FAIL relative-state: wrong refusal\n'; fi
# 28. no HOME and no XDG_STATE_HOME is unusable
if (cd -- "$repo" && env -u HOME -u XDG_STATE_HOME sh "$CHECK" "$BEAD" --db "$TMP/db" --sub close --reason "done, all green
Lesson: ok" > "$TMP/out" 2>&1); then fail=$((fail + 1)); printf 'FAIL no-home: rc=0\n';
elif grep -q "no usable kit state dir" "$TMP/out"; then pass=$((pass + 1));
else fail=$((fail + 1)); printf 'FAIL no-home: wrong refusal\n'; fi
# 29. a bead id that cannot name a permit file is refused before any ledger read
if (cd -- "$repo" && sh "$CHECK" "a/b" --db "$TMP/db" --sub close --reason "done, all green
Lesson: ok" > "$TMP/out" 2>&1); then fail=$((fail + 1)); printf 'FAIL bad-bead: rc=0\n';
elif grep -q "not a valid permit name" "$TMP/out"; then pass=$((pass + 1));
else fail=$((fail + 1)); printf 'FAIL bad-bead: wrong refusal\n'; fi
 
 printf 'close-guard: %s pass %s fail\n' "$pass" "$fail"
 [ "$fail" = "0" ]
