# Negative evidence

Refuted hypotheses and no-ship experiments for omp-kit: TTSR rules, and the pipeline, conveyor and lane failures whose cause is already on a tracker bead. Read before changing TTSR policy, changing tripwire wording, adding a rule, or starting a pipeline, land, verdict or preflight change (NE-13 and later cover lane failures). Entries NE-1 to NE-12 retain their original identifiers and verdicts. Historical model/corpus measurements in them came from private sessions that are **not distributed** with this repository. They are observations, not independently reproducible public benchmarks; use the named retry condition and run the relevant public gates before changing a rule. `sh scripts/check-negative-evidence.sh` checks the ledger: every entry needs a retry condition, and NE-13 and later carry all seven template fields.

## NE-1 (2026-09-24) — `contextMode: keep` exposes a blocked partial tool call

- Hypothesis: with `ttsr.contextMode: keep`, an aborted assistant message retains the partial tool call, helping the model identify the blocked command.
- Historical result: in four aborted messages examined under omp 18.3.0, the retained message contained text but no `toolCall` block. `keep` preserves earlier prose; it does not make the blocked call visible. The session JSONL is private and is not included here.
- Verdict: REFUTED.
- Retry condition: a future omp release persists partial tool calls after a TTSR abort or passes matched text to the interrupt template. Inspect a fresh, consented probe session before changing attribution wording.

## NE-2 (2026-09-24) — "Your last `bash` call" stops retry loops

- Hypothesis: describing the blocked call as "your last bash call" prevents the model from retrying it.
- Historical result: in a private A/B experiment with six runs per wording, the older wording produced one loop-free run; wording that says the call was cut off while being written produced six. An aborted tool call was not the last visible call in the transcript. Private model runs and their grading files are not included here; these counts are not a portable performance claim.
- Verdict: REFUTED.
- Retry condition: NE-1's retry condition becomes true and the blocked call is actually visible.

## NE-3 (2026-09-24) — add a rule against local cargo builds

- Hypothesis: local Rust builds bypassing a remote-build shim remain frequent enough to warrant a new TTSR rule.
- Historical result: private bash-session sampling showed a high historical rate that declined near the end of the sampled period. The recent window had 11 potential hits in roughly 69,000 commands and no confirmed local builds. The corpus and paths to it are private; do not treat those figures as a public baseline.
- Verdict: NO-SHIP.
- Retry condition: a newly authorized command corpus shows at least 20 matching local-cargo calls with confirmed local builds in any seven-day window after 2026-09-24.

## NE-4 (2026-09-24) — accept a closing `'` as a bypass-flag boundary

- Hypothesis: adding a single quote to the flag lookahead catches real single-quoted shell bypass flags without new false fires.
- Historical result: in the historical corpus comparison, the two newly matched calls were quoted heredoc documentation, not bypasses. A separate executable-flag bypass after a search command revealed a narrower lookbehind defect; the rule and `cases/cases.tsv` retain that distinction. The historical corpus is not distributed. Later cases also exercise a single-quoted `--no-verify` flag, so do not assume this old result describes every quoted-flag case in the current rule.
- Verdict: REFUTED for the broad lookahead change; not a finding that single-quoted flags are safe.
- Retry condition: an executable bypass followed by `'` is observed and a candidate catches it without firing on heredoc prose or quiet streamed prefixes.

## NE-5 (2026-09-25) — treat every encoded newline as a Git command boundary

- Hypothesis: recognizing `\\n` beside `git` captures column-zero shell commands without confusing input data with execution.
- Historical result: one newly matched call used a quoted heredoc as test input to `omp ttsr test`, not as an executable bypass. This counterexample defeated the no-new-false-fire hypothesis. The original corpus row is private. The runtime guard's shell lexer, rather than this lexical TTSR expansion, must assess executable heredoc bodies.
- Verdict: NO-SHIP.
- Retry condition: a candidate separates executable shell input from quoted test/documentation input on a fresh authorized corpus and preserves every quiet streamed prefix, without a blanket heredoc exemption.

## NE-6 (2026-09-24; retried 2026-10-01) — AST candidate for kit-test-skip

- Hypothesis: AST patterns distinguish actual test-skip markers from text mentions without losing blocking behavior.
- Historical result: on OMP 18.3.0, astCondition was evaluated after the write, so both private live skip scenarios wrote their target files. Verdict was NO-SHIP and G1 rejected blocking AST tripwires.
- Retry result on OMP 18.4.9: the AST candidate with astLiveScenario test-skip-ts-fire blocked before execution; web/app.test.ts was absent. The same scenario with the AST plugin disabled wrote web/app.test.ts and named no rule (planted negative). G1/G2/G3 passed 278/278 cases with 0 quiet-prefix fires. The regex conditions remain as a compatibility fallback.
- Verdict: SHIP candidate evidence is green on OMP 18.4.9; the kit gate accepts a blocking astCondition only when it names the pre-execution live scenario. This is not coverage of all test-skip forms or older OMP releases.
- Retry condition: if a future OMP release fails the named live scenario or the AST candidate loses a required fire/quiet case, revert to the regex-only rule and reopen NE-6.

## NE-7 (2026-09-24) — replace `rs-unsafe-added-router`'s regex with AST patterns

- Hypothesis: AST patterns catch syntactic `unsafe` added to Rust while ignoring comments and strings.
- Historical result: the best pattern set matched 11/19 private samples against 16/19 for the regex. Pattern strings could not express every item carrying an unsafe modifier, and the observed TTSR interface accepted pattern strings rather than structured ast-grep rules. The sample script is not distributed, so the count is an archival observation rather than a current conformance claim.
- Verdict: NO-SHIP.
- Retry condition: omp accepts structured ast-grep rule objects, or a new pattern set matches at least the regex's 16/19 on equivalent samples while retaining every positive case.

## NE-8 (2026-10-01) — late TTSR interrupt aborts the run instead of continuing the turn

- Hypothesis: a TTSR interrupt that fires at or after assistant-message completion still continues the turn with the interrupt message.
- Historical result: `test-skip-ts-fire` (short post-match tail) failed 8/20 local runs on omp 18.4.6 and 4/28 on 18.4.8 with the identical signature — 1 model request, rule named 0x, omp exit 1, file correctly absent — while three control scenarios passed 30/30 and the same scenario with a ~25-line post-match tail passed 10/10. Root-cause path: the installed `@oh-my-pi/pi-coding-agent` package schedules the post-interrupt continuation 50 ms out, and the turn continues only if the abort is still pending, the prompt generation is unchanged, and the target message is still found; otherwise the gate resolves without continuing and the run ends. An upstream issue draft with file:line refs was prepared from this evidence; filing is tracked separately.
- Verdict: NO kit fix — the abort/continue decision is inside omp. The gating `test-skip-ts-fire` scenario carries a realistic post-match tail, and the short-tail shape survives as the report-only `omp-late-interrupt-probe` scenario.
- Retry condition: when an omp release continues 20/20 on the probe scenario, make it gating again and delete this note.

## NE-9 (2026-10-02) — `update --apply` from a release whose rule-case counts differ

- Hypothesis: `omp-kit update --apply` from v0.2.0 to v0.2.1 completes on a real HOME, as the 0.2.0 → candidate journey did.
- Result: refused on the maintainer's machine (OMP 18.4.9 unchanged before and after). The postcheck reported `OMP_CHANGED_DURING_KIT_UPDATE` with G2/G3 "case count did not match the shipped contract". The running binary judges the new release with its own compiled counts (v0.2.0: 274 cases, 138 quiet; v0.2.1: 278 and 140 after the quoted-text fixes), and a failed run's missing OMP version is misread as an OMP change. The earlier journey passed only because its candidate had the same case count. `omp-kit undo` restored v0.2.0 cleanly; the installer then installed v0.2.1, and `test` passes on it.
- Verdict: kit bug. The fix takes the expected counts from the release being judged and reports an OMP change only when two successful identity reads differ. Until a release carrying the fix is the one running the update, upgrade by reinstalling with the installer (README).
- Retry condition: an update from a fixed release to a build with more cases completes in the journey test, and a mutant that uses the running binary's counts fails it.

## NE-10 (2026-10-02) — metamorphic relation breaks recorded as known limits

- Hypothesis: the five MT3 relations hold for every rule case (quoting suppresses;
  whitespace, env prefix, path form and chaining preserve the verdict).
- Measured result (`bun scripts/ttsr-harness.ts --metamorphic-json`, 276 tool
  cases / 1726 variants after text-scope cases were excluded from shell
  relations, OMP 18.4.10): 170 breaks. Quoting 126 (quoted payload still fires;
  rules deliberately match quoted shell words, e.g. `''commit''` forms, and a local
  regex cannot tell `echo "..."` from `bash -c "..."`); backslash-newline
  continuations 37 (wire-position anchors match at wire start or after shell
  separators, not after a continuation); env-prefix 4 fire-quiet (same anchor
  family, e.g. `FOO=1 pkill`) plus 3 quiet-fire where the prefix defeats the
  HOME=/tmp test-harness exemption; leading/trailing space, chaining and
  path-form hold everywhere (the one leading-space miss, kit-no-pattern-kill,
  was fixed by allowing `\s*` after wire starts). 19 text/thinking-scope prose
  cases (kit-structure-not-truth, kit-unverified-done, kit-no-ask-rmrf and
  7 more) take no shell relations: prose in quotes is the same claim, so the
  harness skips all five relations for text scope rather than counting breaks.
- Verdict: record, do not fix by loosening anchors here. Anchor and quoting
  semantics are recall/precision tradeoffs owned per rule; loosening them risks
  the prose false-fires S4/R1 closed. Per-rule fixes go to fix beads (quoting
  exclusions Q1/Q2/Q3, continuation matching W, env-prefix anchors E); this
  entry keeps the measurement.
- Ratchet history (2026-10-02): the first MT3 adoption used a checked-in baseline of known breaks (170 ids with per-class reasons) so the existing pack could adopt strict checking without masking new breaks. After Q1/Q2/Q3/W/E fixes drove the measured break set to zero, L1 deleted that baseline and its loader/plumbing. `scripts/ladder.sh` now runs `--metamorphic-json` without an exemption file: every break is a RED, and fixed breaks disappear by fixing the rule/case rather than editing a golden. The current strict run is 304 tool cases / 1866 variants / 0 breaks / 0 stale, with 19 text/thinking prose cases excluded from shell relations by design.
- Retry condition: re-run the strict metamorphic report after any rule-condition or case edit; any nonzero break blocks the ladder until the behavior is fixed and the relevant fire/quiet case remains explicit.

## NE-11 (2026-10-12) — bounding kit-no-gh-poll separator-scan runs {0,24} is a ~0-gain lever
- Hypothesis: gh-poll stream cost (48.4 + 39.5 ms of a 171 ms stream) comes from
  unbounded separator-scan runs `(?:\s|\\[nrt]|\\\\\\[nrt])*` evaluated per
  separator position; bounding all 8 sites at {0,24} cuts it (micro isolation
  showed 1.5x on separator-stripped input).
- Minimal repro / experiment: origin 00ee942a rules plus the 8-site bound
  (fidelity-proven: diff is exactly eight `*` to `{0,24}`); repo RX1 gate
  stream section, 5 baseline runs vs 5 candidate runs, same fingerprint
  (M3 Ultra 32c, Bun 1.4.0, load ~8.6, wire scripts/e2e-live.sh 20819B,
  1302 deltas/condition).
- Expected signal (if hypothesis true): gh-poll#0/#1 stream means drop materially.
- Result (measured, inline): gh-poll#1 48.26 vs 48.42 ms, gh-poll#0 39.12 vs
  39.48 ms — noise (variance under 1 pct within each arm). Isomorphism held
  throughout: G2/G3 475/0, metamorphic 448/2359/0, oracle 475/0, gh-poll
  fire/quiet rows identical 4/4.
- Verdict: NO-SHIP
- Retry-condition: a gate by_rule profile shows a condition whose measured cost
  drops when ONLY its separator runs are bounded (i.e., long separator runs
  demonstrably dominate that condition on the measured wire), or the matcher
  gains per-position prefiltering that changes scan economics.
- Evidence: artifacts var/agent-tmp/ghprof/run1-5.log (baseline) and re1-5.log
  (candidate); verify log var/agent-tmp/ghprof/verify-harness.log; bead
  ompkit-fp72.64 comments; file restored to origin, nothing landed.

## NE-12 (2026-10-12) — literal-first lookbehind anchors are refused by native TtsrManager.addRule
- Hypothesis: moving gh-poll's context prefix into a lookbehind behind a leading
  `gh` (resp. loopword) literal cuts scan positions ~200x while preserving
  verdicts (same sublanguages, existential detection).
- Minimal repro / experiment: anchored rewrites of both gh-poll conditions;
  repo ttsr-harness --gate G1 registration + G2 rows.
- Expected signal (if hypothesis true): G1 registers; fire/quiet rows identical.
- Result (measured, inline): G1 RED — `TtsrManager.addRule refused it: loads
  and never fires`; both fire rows went quiet (380, 381). Native refuses the
  shape (variable-length lookbehind anchor) while plain bounded repeats pass.
  Sibling evidence that anchors CAN pass: settings-gap bound (no lookbehind)
  and secret noun-anchor both register and hold all rows (landed 00ee942a).
- Verdict: REFUTED (as a shippable lever on this OMP version)
- Retry-condition: native TtsrManager.addRule registers a leading
  variable-length-lookbehind condition (OMP version change), or an anchor
  restructured into an addRule-accepted shape with a fresh profile showing the
  win on the gate stream metric.
- Evidence: harness log var/agent-tmp/streamcost/harness2.log (G1 RED lines
  541-543); rejected file kept in director scratch rule-restore3.*; bead
  ompkit-fp72.64 comments.

## NE-13 (2026-12-06) — a moved origin/main is a terminal state for a reviewed candidate
- Hypothesis: when land refuses because origin/main moved after review, the conveyor can end the run
  BLOCKED and a rerun lands the same candidate.
- Minimal repro / experiment: land a reviewed, APPROVEd candidate while another lane lands a commit
  on origin/main during the landing gate; read the run's terminal state and the next attempt's parent.
- Expected signal (if hypothesis true): the run ends with the bead blocked for a named reason and the
  rerun lands without rework.
- Result (measured, inline): the first driver ended BLOCKED:parent-moved on EXACT_PARENT_NOT_TIP
  (ompkit-f5b7j). After it learned to re-parent (at most 3
  retries, accepted only when the full-index diff hash equals the approved one), land's other refusal,
  LAND_EXACT_PARENT_CHANGED, was still matched as a reservation conflict: 1 of 1 approved candidates
  (ompkit-1vuzx attempt 1, review APPROVE) ended BLOCKED:land-reservation when ompkit-9xe2j landed
  876fad2b22 on another lane during its land gate.
- Verdict: REFUTED
- Retry-condition: a conveyor run that ends BLOCKED on a parent move with an approved candidate and a
  disjoint or identical-diff tip is observed again after the re-parent classes land.
- Evidence: ompkit-f5b7j commit 6c8476af1c; ompkit-vv7qr commit b946a30378; ompkit-9xe2j commit
  876fad2b22.

## NE-14 (2026-12-06) — path holds taken by a run are released by whoever ends the run
- Hypothesis: reserving the bead's owned paths once under the seat covers the builder's edits, land and
  the release, so a run needs no hold bookkeeping of its own.
- Minimal repro / experiment: run the conveyor against a bead that owns tracked paths, kill it
  between the reserve call and the terminal release, and rerun; separately let the builder edit a
  tracked path held under the seat.
- Expected signal (if hypothesis true): the builder's tracked edits pass the reservation guard, and a
  rerun finds no hold left over.
- Result (measured, inline): the guard admits a builder's tracked edits only under the builder's own
  label, so admission now reserves under the builder label and moves the hold to the seat after APPROVE
  (ompkit-ix243). A run killed after the reserve call left holds nobody could release; the ledger
  now names each hold on disk before the reserve call and SIGTERM/SIGINT
  release it (ompkit-jj9aj). A release advance that never took its hold was refused
  RESERVATION_REQUIRED for every path of its commit (ompkit-jx8bw).
- Verdict: REFUTED
- Retry-condition: a run is killed between its reserve call and its terminal release and the rerun
  still finds a hold its ledger did not name, or a hold moves to a different label without a record.
- Evidence: ompkit-ix243 commit d438df3f4a; ompkit-jj9aj commit 6b367f837d; ompkit-jx8bw commit
  68c0c11cb8.

## NE-15 (2026-12-06) — claiming the bead and spawning immediately needs no cleanup on a failed spawn
- Hypothesis: the driver can claim the bead, reserve its paths and spawn the role in the fresh
  checkout in one step, because a failed spawn leaves nothing to undo.
- Minimal repro / experiment: create the builder checkout with `ovnfs new` and spawn in it at once;
  end a run BLOCKED after its bead reached in_review and rerun with --claim.
- Expected signal (if hypothesis true): the spawn finds the checkout, and every terminal state returns
  the bead to open with no assignee.
- Result (measured, inline): `ovnfs new` returned before the mount showed the checkout, so the spawn
  died with an unhandled ENOENT and left the ledger BUILDING with the claim and holds kept; the driver
  now polls the checkout for at most 5 s and ends a failed spawn BLOCKED:spawn-failed (ompkit-1fvsj).
  Releasing from in_review ran `br update --status open --assignee ""`, which the strict policy
  refuses (no in_review to open edge); being atomic it left the builder label on the bead, so the bead
  was stranded and the rerun's --claim was refused; release now follows in_review to rework to open
  (ompkit-ben9m).
- Verdict: REFUTED
- Retry-condition: a run ends BLOCKED with the claim, a hold or a checkout still recorded after the
  terminal release, on a tracker whose status edges or checkout visibility differ from these.
- Evidence: ompkit-1fvsj commit 0ae8952705; ompkit-ben9m commit 3458978107.

## NE-16 (2026-12-06) — a verdict worker that qualifies requests oldest first keeps up with the lands
- Hypothesis: qualifying every main land in arrival order, one at a time, gives the newest tip a
  verdict soon enough for the stop-the-line check and release readiness.
- Minimal repro / experiment: queue ten pending main-suite requests behind one verdict worker
  (`max_workers=1`) and read how long the newest tip waits for its stored verdict.
- Expected signal (if hypothesis true): the tip's verdict arrives within about one suite run.
- Result (measured, inline): one suite takes about 21 minutes on the remote workers and lands arrive
  about 5 per hour; with ten requests pending the newest tip had no verdict for hours, while the
  stop-the-line check and release readiness read the tip. Newest-first order (ompkit-o3fn2) fixes
  the order only: the lane is still one judge at a time.
- Verdict: REFUTED
- Retry-condition: the verdict worker still runs one judge at a time and a queue of 5 pending
  requests leaves the tip without a stored verdict for longer than two suite runs.
- Evidence: ompkit-o3fn2 commit 522de70245; ompkit-kw9py (open: wider shards, superseded ancestors).

## NE-17 (2026-12-06) — heavy preflights and suites on the Studio give an honest signal under load
- Hypothesis: builders and the verdict worker can run the affected tests and the full suite on this
  host while the pipeline keeps running, and a red result means a product defect.
- Minimal repro / experiment: run the full suite and the affected-test preflight at host load 30 to
  40, and read which failures are product defects and which are fixture deadlines.
- Expected signal (if hypothesis true): failures track product changes, not load.
- Result (measured, inline): at load 30 to 40 the full suite failed 9 heavy.test.ts cases and the
  work-doctor reservation case: 42 pass, 7 skip, 9 fail before; 52 pass, 7 skip, 0 fail once the
  limits measured the product's own records (commit 24de681c4f). Five more
  load-bound tests turned the main-role verdict red on one tree. The pipeline saw load 53 to 117 and
  refuses to spawn at 80, so builders' local heavy suites compete with the run that needs them.
- Verdict: REFUTED
- Retry-condition: the driver runs the affected tests once through full-suite-remote.py after APPROVE
  and the digest shows a landed bead with no local-required path and a nonzero pre-land local run.
- Evidence: ompkit-t1vhe (open: HEAVYCENTRAL1); ompkit-1ra0d.109 commit dff165eb12; commit 24de681c4f.

## NE-18 (2026-12-07) — every land refusal with exit 1 means the reviewed candidate is bad
- Hypothesis: a land that exits rc 1 judges the candidate, so the run can end BLOCKED:land-1 and discard a
  reviewed candidate with nothing to resume.
- Minimal repro / experiment: count the conveyor attempts in attempts.jsonl whose class is BLOCKED:land-1
  and read the refusal text of each.
- Expected signal (if hypothesis true): every refusal names a defect of the candidate itself.
- Result (measured, inline): 18 attempts ended BLOCKED:land-1 (ompkit-hx1yq, ompkit-pp9o2,
  ompkit-1ra0d.247.1.2 among them). 8 carry an `ok:false` envelope whose check reason is `not_started`,
  8 are LAND_PUBLICATION_REFUSED from the fresh gate (RED or REFUSED, 3 with a signal exit and no
  failing test named), and 2 are a Board that could not be read: "BOARD_UNREACHABLE: The Board could not
  be read (TimeoutError: The operation timed out.); the last-good snapshot is 271 s old, and a snapshot
  never admits a land". None of the 10 non-gate refusals says anything about the candidate.
- Verdict: REFUTED
- Retry-condition: a land refusal that blames the Board or an environment step still ends the run
  BLOCKED:land-1 with the reviewed candidate discarded.
- Evidence: LANDCLASS1 ompkit-l3ery (open), ROLETIMEOUT1 ompkit-xs07j (open); attempts.jsonl class
  BLOCKED:land-1.

## NE-19 (2026-12-07) — a lane runner can start every bead in its queue at once
- Hypothesis: the lane runner may start a bead whenever one is next in its queue, because the driver
  admits it or defers it harmlessly.
- Minimal repro / experiment: count the conveyor attempts ended DEFERRED:admit:concurrency and read the
  in-flight count each one names.
- Expected signal (if hypothesis true): deferrals are rare, and a deferred bead starts on the next pass.
- Result (measured, inline): 16 attempts (ompkit-0abvj, ompkit-1h7or, ompkit-3yr0t among them) were
  DEFERRED:admit:concurrency, every one with the same reason shape: "5 role agent(s) in flight across
  /Users/josh/.local/state/omp-kit/pipeline/chief-171; cap is 5 per seat including reviewer and
  verifier". Each deferral is an attempt row with no work done and no owner of the cause.
- Verdict: REFUTED
- Retry-condition: a lane runner that reads the in-flight role count before starting a bead still
  records DEFERRED:admit:concurrency within the same hour.
- Evidence: no fix bead filed; attempts.jsonl class DEFERRED:admit:concurrency; the lane runner is
  .triage/pipe-run-thr.sh in the chief's checkout.

## NE-20 (2026-12-07) — a bead's paths: line lists every file a correct change touches
- Hypothesis: the paths: line of a bead names every path the builder must edit, so a candidate touching
  other paths is out of scope and refused.
- Minimal repro / experiment: read the unowned paths of each attempt ended BLOCKED:CANDIDATE_ESCAPES_PATHS
  and sort them by kind.
- Expected signal (if hypothesis true): the unowned paths are stray edits the builder should not have made.
- Result (measured, inline): 14 attempts (ompkit-13mx3, ompkit-bfcdo, ompkit-dnwu7 among them) were
  refused: 10 touch a file under tests/ the bead did not list, 2 touch the changelog.d/ release-note
  fragment the commit gate requires, the rest touch one sibling src, script or skill file. Example:
  "candidate touches unowned paths: tests/pipeline/harness-mode.test.ts". The gate that requires a
  test or fragment and the paths: line that forbids it disagree, so a correct builder is refused.
- Verdict: REFUTED
- Retry-condition: a builder candidate that adds only the tests and release-note fragment its bead's
  acceptance requires is refused as BLOCKED:CANDIDATE_ESCAPES_PATHS again.
- Evidence: FRAGOWN1 ompkit-pe6fj (open); attempts.jsonl class BLOCKED:CANDIDATE_ESCAPES_PATHS.

## NE-21 (2026-12-07) — a bead that reads well to a person is admissible to the conveyor
- Hypothesis: a bead with a clear WHAT, CHANGE and acceptance list is admitted by the conveyor without
  the author running the admission check first.
- Minimal repro / experiment: count the attempts ended BLOCKED:needs-spec and read the admission event in
  the ledger of each.
- Expected signal (if hypothesis true): refusals are rare and name a gap a person would also see.
- Result (measured, inline): 10 attempts (ompkit-owu6p, ompkit-1ra0d.62.2, ompkit-j41qr among them) ended
  BLOCKED:needs-spec with no run work; the attempt row's reason is empty, and the ledger event says:
  "not admissible: no planted box: write `planted:` as the leading word of one acceptance box (it is
  judged by its stated rc)". The rule is checkable before admission but the author is told only after.
- Verdict: REFUTED
- Retry-condition: a bead that passes box-lint still ends BLOCKED:needs-spec on the conveyor's own
  admission parser.
- Evidence: BOXLINTADMIT1 ompkit-91owl (open); attempts.jsonl class BLOCKED:needs-spec; ledgers
  chief-171/ompkit-owu6p.json.

## NE-22 (2026-12-07) — three rework rounds converge on an approvable candidate
- Hypothesis: a candidate refused before review or sent back by the reviewer reaches APPROVE within
  three rework rounds.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:rework-exhausted.
- Expected signal (if hypothesis true): the third round differs from the first two.
- Result (measured, inline): 8 attempts (ompkit-ni1bm, ompkit-5mqnm, ompkit-2xovj among them) ended
  BLOCKED:rework-exhausted: 4 on CONTROL_PASSES_AT_PARENT (the control already meets its stated outcome at
  the parent, refused before review a third time) and 4 on "reviewer asked for a third rework; findings
  go to a new bead". A rework builder was given no reason for the rework and returned the same commit;
  a new attempt of a bead starts without the reasons of the earlier ones.
- Verdict: REFUTED
- Retry-condition: a rework builder that receives the earlier refusal reason in its packet still returns
  a commit identical to the refused one, ending BLOCKED:rework-exhausted.
- Evidence: REWORKPASS1 ompkit-7e9jf (closed); ATTEMPTMEMORY1 ompkit-gpmee (open); attempts.jsonl class
  BLOCKED:rework-exhausted.

## NE-23 (2026-12-07) — a bead still assigned to a seat can be claimed by the conveyor
- Hypothesis: the conveyor can claim any open bead, because a seat that stopped no longer holds its
  assignee.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:admit:preflight.
- Expected signal (if hypothesis true): refusals come from live holders only.
- Result (measured, inline): 12 attempts (ompkit-83duc, ompkit-89qba, ompkit-dih0e among them) were
  refused at preflight: 9 because the bead was still assigned to a seat (6 RoseSquirrel, 2 PeachLeopard,
  1 PreflightManifest), as in "ompkit-83duc is assigned to RoseSquirrel: ask the holder", and 3 because
  the preflight claim was refused. Stopped seats left as assignees block the bead until a person acts.
- Verdict: REFUTED
- Retry-condition: a bead whose assignee seat is no longer running is still refused as
  BLOCKED:admit:preflight with no release of the assignee.
- Evidence: no fix bead filed; attempts.jsonl class BLOCKED:admit:preflight.

## NE-24 (2026-12-07) — a builder that cannot meet acceptance still returns DONE
- Hypothesis: a builder given the packet returns verdict DONE, or the conveyor gets a candidate to
  review.
- Minimal repro / experiment: read the builder verdict of each attempt ended BLOCKED:BUILDER_NOT_DONE.
- Expected signal (if hypothesis true): refusals are rare and each names a builder mistake.
- Result (measured, inline): 10 attempts (ompkit-pp9o2, ompkit-4eeko, ompkit-ytzx5 among them) ended
  BLOCKED:BUILDER_NOT_DONE: 9 with 'builder verdict is "BLOCKED", not DONE' and 1 with 'builder verdict
  is "BLOCKED:CONTROL_CANNOT_BE_RED_WITH_NON_PRODUCT_OWNED_PATHS", not DONE'. The builders' own findings
  name the causes: a busy host turning commit-preflight's fixed member deadline into UNJUDGED, and owned
  paths that cannot hold a red control.
- Verdict: REFUTED
- Retry-condition: a builder on an idle host with owned product paths still returns BLOCKED and the
  conveyor ends BLOCKED:BUILDER_NOT_DONE.
- Evidence: PREFLIGHTLOAD1 ompkit-4eeko (blocked); FRAGOWN1 ompkit-pe6fj (open); attempts.jsonl class
  BLOCKED:BUILDER_NOT_DONE.

## NE-25 (2026-12-07) — a one-hour builder role cap is enough for a builder to exit
- Hypothesis: a builder finishes or fails inside its role timeout, so the cap only catches a hung
  process.
- Minimal repro / experiment: read the timeout and role label of each attempt ended
  BLOCKED:ROLE_TIMEOUT.
- Expected signal (if hypothesis true): timeouts are few and follow no pattern in the work.
- Result (measured, inline): 9 attempts (ompkit-8c3k6, ompkit-kup44.22, ompkit-kutup among them) hit the
  cap, 6 at 3600 s on a rework round (-r1 or -r2): "role builder (conveyor-builder-ompkit-kup44.22-r2)
  did not exit within 3600s". A builder sent back by a red fresh gate reruns the full publication gate
  until the cap, and a late exit after a valid APPROVE discards the verdict.
- Verdict: REFUTED
- Retry-condition: a rework builder sent back by a red fresh gate runs to its role cap again on a
  repository whose fresh gate takes under ten minutes.
- Evidence: ROLETIMEOUT1 ompkit-xs07j (open); ompkit-ifyoy ROLEEXITLATE1; attempts.jsonl class
  BLOCKED:ROLE_TIMEOUT.

## NE-26 (2026-12-07) — a 4M-token builder budget parks only runaway builds
- Hypothesis: a builder that spends more than 4,000,000 tokens is stuck, so parking it
  (PARKED:budget-exhausted) with its output discarded loses nothing worth keeping.
- Minimal repro / experiment: read the token total and verdict of each attempt ended
  PARKED:budget-exhausted.
- Expected signal (if hypothesis true): the parked builders have no DONE result.
- Result (measured, inline): 4 attempts (ompkit-6dp7g, ompkit-qu3mp, ompkit-3yr0t among them) were parked,
  at 5,569,112, 8,961,414 and 12,131,323 tokens: "used 5569112 tokens over its 4000000 budget; output
  discarded". Since TOKENUSAGE1 the total counts cached context reads, so a normal build crosses the
  budget; one parked after DONE.
- Verdict: REFUTED
- Retry-condition: the budget counts uncached tokens or cost and a DONE builder is still parked as
  PARKED:budget-exhausted under it.
- Evidence: TOKENBUDGET1 ompkit-r54bi (open); attempts.jsonl class PARKED:budget-exhausted.

## NE-27 (2026-12-07) — a driver replay of the builder's boxes agrees with the builder's own run
- Hypothesis: a box the builder passed passes again when the driver replays it at the candidate, so
  BLOCKED:replay-fail marks a defective candidate.
- Minimal repro / experiment: read the replayed box and rc of each attempt ended BLOCKED:replay-fail.
- Expected signal (if hypothesis true): the replayed boxes fail the same way on each rerun.
- Result (measured, inline): 5 attempts (ompkit-0n0jy, ompkit-iuggs, ompkit-usszy among them) were refused
  at replay, for example "box [a] `bash tests/cli/gate-events.test.sh` exited rc 1, which does not meet
  its stated outcome "rc 0"". Not all are timing: ompkit-usszy's planted box [c] exited rc 0 where rc 3 was
  stated. The release verdict fails a different timing-bound test on each run of an unchanged tree
  (RELFLAKE1), so replay under host load is not a stable judge.
- Verdict: REFUTED
- Retry-condition: the same unchanged tree replays a box green on one run and red on the next while
  the host load stays under the spawn limit.
- Evidence: RELFLAKE1 ompkit-1ra0d.109 (open); attempts.jsonl class BLOCKED:replay-fail.

## NE-28 (2026-12-07) — a ROLE_FAILED reason line names why the role stopped
- Hypothesis: the reason on a BLOCKED:ROLE_FAILED row tells the next attempt why the builder failed.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:ROLE_FAILED and compare it
  with the builder session's last message.
- Expected signal (if hypothesis true): the reason names the real cause.
- Result (measured, inline): 5 attempts (ompkit-303pf, ompkit-6r8a3, ompkit-t7cn7.14 among them) carry a
  reason that starts with a fleet-guard stderr banner: "role builder (conveyor-builder-ompkit-6r8a3)
  exited 1: fleet-guard: Agent Mail storage-root discovery unavailable; reservation admission reports
  storage failures separately". For ompkit-6r8a3 and ompkit-t7cn7.14 the builder's last message showed
  the real cause: an Anthropic workspace usage limit (400, "You have reached your specified workspace API
  usage limits").
- Verdict: REFUTED
- Retry-condition: a builder that stops on a provider usage limit is recorded with that limit as its
  reason, or PARKED:provider-refusal, instead of the stderr banner.
- Evidence: PROVIDERLIMIT2 ompkit-29hot (open); attempts.jsonl class BLOCKED:ROLE_FAILED.

## NE-29 (2026-12-07) — a verifier FAIL carries the findings that explain it
- Hypothesis: when the verifier answers FAIL, the row says what failed, so the findings can go to a new
  bead without reading the verifier's session.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:verify-fail.
- Expected signal (if hypothesis true): each reason names a failing check.
- Result (measured, inline): 2 attempts (ompkit-15czb, ompkit-6c4va) ended BLOCKED:verify-fail. One reason
  is empty after the colon: "verifier FAIL at 79e87f31e9f2: ; findings go to a new bead, no rebuild"; the
  other names a failing passing control (1 pass, 2 fail). Landed code is stranded and the failing output
  is kept only as a hash.
- Verdict: REFUTED
- Retry-condition: a verifier FAIL with an empty findings list is recorded again while the failing
  output is retained only as a hash.
- Evidence: VERIFYEVIDENCE1 ompkit-erwmm (open); attempts.jsonl class BLOCKED:verify-fail.

## NE-30 (2026-12-07) — a reviewer result file always names the agent the driver stated
- Hypothesis: the reviewer writes its result with the agent name the driver gave it, so the label check
  passes on every run.
- Minimal repro / experiment: read the agent field of each reviewer result refused as
  BLOCKED:REVIEWER_LABEL_MISMATCH.
- Expected signal (if hypothesis true): the field matches the stated agent.
- Result (measured, inline): 3 attempts on 2 beads (ompkit-hx1yq, ompkit-f5b7j) were refused:
  "reviewer result names agent undefined, not "PeachLeopard-reviewer-ompkit-hx1yq"". The builder side
  showed the same shape (ompkit-6gh0a, ompkit-e9b76, ompkit-id3dl: result names "PipeSonnetBuilder", not
  the stated label). A run that did the work is discarded on a label.
- Verdict: REFUTED
- Retry-condition: a reviewer result file written from a packet that states the exact agent name still
  omits or changes that name.
- Evidence: no fix bead filed; attempts.jsonl class BLOCKED:REVIEWER_LABEL_MISMATCH.

## NE-31 (2026-12-07) — a land that is killed reports why it refused
- Hypothesis: every land refusal names its cause, so rc -9 with no text cannot occur.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:land--9.
- Expected signal (if hypothesis true): the reason names a gate or a push error.
- Result (measured, inline): 2 attempts (ompkit-33o4x, ompkit-pp9o2) ended BLOCKED:land--9 with the reason
  "land refused (rc -9): " and nothing after it; rc -9 is SIGKILL of the land process. Whether the
  driver's timeout or the host killed it is not recorded [INFERENCE]. A chief-run release advance showed
  the same signature, a land `timeout` child killed (rc 137) when the seat's omp reloaded in place.
- Verdict: REFUTED
- Retry-condition: a land that ends on SIGKILL still produces an attempt row whose reason is empty
  after the rc.
- Evidence: no fix bead filed; attempts.jsonl class BLOCKED:land--9; chief row release-0.2.174
  advance attempt 2.

## NE-32 (2026-12-07) — a resumed run can create the checkout a killed run left
- Hypothesis: the driver can create the builder's ovnfs checkout by name on every run, because no earlier
  run left one behind.
- Minimal repro / experiment: kill a run after its checkout exists and rerun; read the reason of each
  attempt ended BLOCKED:admit:checkout.
- Expected signal (if hypothesis true): the rerun creates a fresh checkout.
- Result (measured, inline): 2 attempts (ompkit-qu3mp, ompkit-r54bi) were refused: "ovnfs checkout
  w1-ompkit-qu3mp-build-1 at 339ee109113089825a64e29e522198646d2afce4 failed (rc 1): exists: checkout
  w1-ompkit-qu3mp-build-1 already exists". A parent checkout refusal has the same shape (ompkit-33o4x).
- Verdict: REFUTED
- Retry-condition: a rerun after a killed run still ends BLOCKED on a checkout its own ledger names.
- Evidence: RESUMECKOUT1 ompkit-0abvj (open); attempts.jsonl class BLOCKED:admit:checkout.

## NE-33 (2026-12-07) — queue order and shared mark files are safe across five lanes
- Hypothesis: a lane runner that puts an overlapping bead second in its queue, and keeps new-attempt
  marks in one file rewritten by every lane, behaves like five independent queues.
- Minimal repro / experiment: run five lanes with two beads that own overlapping paths and read the chief
  rows of bead "lanes" in attempts.jsonl.
- Expected signal (if hypothesis true): each bead waits its turn and each mark survives.
- Result (measured, inline): two overlapping beads swapped places every 15 s and starved HOT2 and COLD2
  from 00:13 to 00:15Z: "second place assumes the head bead can run; fixed: end of queue". One shared
  marks file rewritten by five lanes and the chief lost ompkit-4eeko's mark, and its run skipped with
  'ledger exists' at 00:27Z: "concurrent grep -vx + mv rewrites; fixed: one mark file per bead in
  .triage/na/".
- Verdict: REFUTED
- Retry-condition: two lanes rewrite one shared state file with a read, filter and move, and a mark or a
  queue entry is lost again.
- Evidence: fixed in the chief's lane runner .triage/pipe-run-thr.sh (later() puts a blocked bead at the
  end of the queue); chief rows bead "lanes" in attempts.jsonl.

## NE-34 (2026-12-07) — a release draft kept after a transient failure is resumed by the next cut
- Hypothesis: when autocut keeps a draft release after a transient failure, a later autocut run retries
  it, so the release line resumes without a person.
- Minimal repro / experiment: read the chief rows of bead release-0.2.174 for the v0.2.174 cut.
- Expected signal (if hypothesis true): the next autocut run resumes the draft and publishes it.
- Result (measured, inline): 2 attest runs (47723876752, 47724127573) failed on GitHub HTTP 502, leaving
  draft v0.2.174 kept; autocut would not retry it "because v0.2.174 is already tagged". A person resumed
  it by hand (release-local --resume-from-draft) and v0.2.174 was published at 01:03Z, 21 minutes after
  the 00:42Z cut began.
- Verdict: REFUTED
- Retry-condition: a kept draft after a transient attest failure is still not retried by a later autocut
  run within one cut interval.
- Evidence: AUTOCUTRESUME1 ompkit-sx22n (open); chief row release-0.2.174 in attempts.jsonl.

## NE-35 (2026-12-07) — a kill by name pattern stops only the caller's own runs
- Hypothesis: `pkill -f "pipeline run"` ends the conveyor runs of the seat that typed it and no others,
  so it is a safe way to stop your own work.
- Minimal repro / experiment: read which conveyor runs ended at 01:58:48Z on 2026-12-07, the second
  claude-poi ran `pkill -f "pipeline run"`, and which seat started each.
- Expected signal (if hypothesis true): only claude-poi's runs receive the signal.
- Result (measured, inline): the one command SIGTERMed 9 runs that other seats had started, 4 of them
  omp-kit conveyor runs (ompkit-moa7n, ompkit-ejd0y, ompkit-vsa81, ompkit-6r8a3). A name pattern matches
  every process on the host with that command line, whoever started it; claude-poi reported the kill
  itself on Board #89638.
- Verdict: REFUTED
- Retry-condition: none: no observation reopens a kill by name pattern; stop a process only by the pid
  you started.
- Evidence: NAMEKILL1 ompkit-dlj7z (closed), commit 6092fc3fc6; Board #89638.

## NE-36 (2026-12-07) — a role still running at its deadline has produced nothing worth keeping
- Hypothesis: a role that has not exited when its deadline passes wrote no usable result, so ending the
  run BLOCKED:ROLE_TIMEOUT discards nothing.
- Minimal repro / experiment: compare the time ompkit-qu3mp attempt 2's reviewer wrote its result file
  with the time the run ended.
- Expected signal (if hypothesis true): no valid result file exists before the deadline.
- Result (measured, inline): the reviewer wrote a valid APPROVE at 01:50:51Z, 10 s before its 1200 s
  deadline; the process had not exited, and the run ended BLOCKED:ROLE_TIMEOUT at 01:51:01Z with the
  verdict discarded.
- Verdict: REFUTED
- Retry-condition: a role result that is valid and written before the deadline is discarded again as
  BLOCKED:ROLE_TIMEOUT because the process had not exited.
- Evidence: ROLEEXITLATE1 ompkit-ifyoy (closed), commit 6a83f43393; ompkit-qu3mp attempt 2.

## NE-37 (2026-12-07) — a box that is red in the conveyor's checkout is red because of the candidate
- Hypothesis: when an acceptance box fails at the candidate inside the conveyor's ovnfs checkout, the
  candidate broke it.
- Minimal repro / experiment: run the same box at the parent commit in the same kind of checkout (ovnfs)
  and compare it with the candidate run.
- Expected signal (if hypothesis true): the box is green at the parent and red only at the candidate.
- Result (measured, inline): the scratch tests and commit-preflight's nativeFixtureRoot fail at the parent
  and at the candidate alike inside an ovnfs checkout: scratch-root-unrecognized, and renamex_np with
  RENAME_EXCL returns ENOTSUP on that mount. Boxes ompkit-qu3mp [g] and ompkit-t7cn7.14 [e] could never
  pass there, whatever the candidate changed.
- Verdict: REFUTED
- Retry-condition: a box passes at the parent in an ovnfs checkout and fails at the candidate in the
  same kind of checkout; only then does the red box judge the candidate.
- Evidence: SCRATCHTESTMOUNT1 ompkit-ysf2y (closed), commit b143f2774b; boxes ompkit-qu3mp [g] and
  ompkit-t7cn7.14 [e].

## NE-38 (2026-12-07) — every PARKED end state means the bead needs rework
- Hypothesis: a stopgap script may move bead status by the prefix of the run's end state, because every
  PARKED:* end leaves work to rebuild.
- Minimal repro / experiment: read the end state of each bead the chief's lane scripts moved from
  in_review to rework.
- Expected signal (if hypothesis true): no moved bead has landed code.
- Result (measured, inline): the scripts moved every PARKED:* end to rework, including
  PARKED:awaiting-install, whose code has already landed and waits only for a release to be installed.
  2 beads with landed code were sent back: ompkit-ejd0y and ompkit-4k2ux. The scripts were corrected on
  2026-12-07 before 02:10Z.
- Verdict: REFUTED
- Retry-condition: a script moves bead status by matching an end-state prefix and a bead whose code has
  landed is sent back to rework again.
- Evidence: CLAIMLABEL1 ompkit-utf9q (open; retires the stopgap); .triage/pipe-run-thr.sh and
  .triage/resume-one.sh in the chief's checkout.

## NE-39 (2026-12-07) — a release step that lands or pushes can run detached from a seat
- Hypothesis: after a release is published, `release-local --advance-only` can run in a detached session,
  because the land and push gates do not need a seat identity.
- Minimal repro / experiment: run the advance detached after 0.2.174 published and read the refusal of
  each try.
- Expected signal (if hypothesis true): the version commit lands and is pushed on the first try.
- Result (measured, inline): 4 tries failed: LAND_EXACT_PARENT_CHANGED; a SIGKILL when the seat's omp
  reloaded; push-identity RED with AGENT_NAME unset; land OWNER_UNKNOWN with no live pane. Tries 3 and 4
  failed on the same root: a detached session carries no seat identity, so a retry could not succeed.
- Verdict: REFUTED
- Retry-condition: a step that lands or pushes runs in an identified seat pane, or carries an explicit
  identity the gate accepts, and is still refused for identity.
- Evidence: AUTOCUTRESUME1 ompkit-sx22n (closed), commit d270df0366; chief row release-0.2.174 in
  attempts.jsonl.

## NE-40 (2026-12-07) — retiring Agent Mail left no caller of its binary on a live path
- Hypothesis: once Agent Mail was retired, no code that role agents run still calls `am`.
- Minimal repro / experiment: search the shipped extensions for `am robot reservations` and count the
  refused calls in ~/.local/state/omp-kit/chief/agentmail-attempts.log.
- Expected signal (if hypothesis true): no caller in the tree and no refused call in the log.
- Result (measured, inline): extensions/kit-save-guard.ts:1105 still runs `am robot reservations --all
  --project <root> --json` to read foreign path holds, and role agents reach it through the save
  guard. The log held more than eighty refused `robot reservations` calls, 103 when this entry's bead was
  reviewed on 2026-12-07, and it grows as roles retry.
- Verdict: REFUTED
- Retry-condition: the save guard reads path holds from the Board and the attempts log still gains a
  refused `robot reservations` call.
- Evidence: SAVEGUARDBOARD1 ompkit-i28cb (blocked); extensions/kit-save-guard.ts:1105 at aa236350de;
  ~/.local/state/omp-kit/chief/agentmail-attempts.log.

## NE-41 (2026-12-07) — two in-flight changes to one gate test can land in either order
- Hypothesis: two beads that change the same gate test can be built at once, and whichever lands second
  rebases cleanly.
- Minimal repro / experiment: land BATCHQUAL1 ompkit-xnnjm after VERDICTHOLDCAP1 ompkit-moa7n (commit
  3325aa2e6e) landed on the same test.
- Expected signal (if hypothesis true): the second land rebases without a conflict in the test.
- Result (measured, inline): the land conflicted. 3325aa2e6e pinned all four post orders, including a
  fourth per-request post that batching removes by design, so one change's test asserted what the other
  change deletes. It took 2 separate non-author approvals to resolve (diff 0b57b2f4…, test diff
  fc1f0e25…).
- Verdict: REFUTED
- Retry-condition: one owner orders two in-flight changes to the same gate test and the second land
  still conflicts on an assertion the first pinned.
- Evidence: BATCHQUAL1 ompkit-xnnjm (in progress); VERDICTHOLDCAP1 ompkit-moa7n (closed), commit
  3325aa2e6e; approvals of diff 0b57b2f4… and test diff fc1f0e25….

## NE-42 (2026-12-07) — a replay box that fails was green at the parent
- Hypothesis: a box the driver replays red at the candidate passes at the parent, so BLOCKED:replay-fail
  may discard the reviewed candidate.
- Minimal repro / experiment: run each box that ended a run BLOCKED:replay-fail at the parent commit in
  the same kind of checkout.
- Expected signal (if hypothesis true): every such box is green at the parent.
- Result (measured, inline): 4 boxes fail at the parent too: ompkit-6r8a3 [d] and ompkit-i28cb [a] on
  bun's 5000 ms per-test timeout under host load, ompkit-t7cn7.14 [e] and ompkit-qu3mp [g] on the ovnfs
  mount (NE-37). Each run ended BLOCKED:replay-fail and discarded a reviewed candidate. Containment until
  the fix was a lane cap of 2.
- Verdict: REFUTED
- Retry-condition: a replay box that also misses its stated outcome at the parent in the same kind of
  checkout ends the run BLOCKED:replay-fail again.
- Evidence: REPLAYENV1 ompkit-p5iks (closed), commit 9620dbdd4f;
  ~/.local/state/omp-kit/evidence/replayenv1/.

## NE-43 (2026-12-07) — every row in the attempts log is a distinct attempt end
- Hypothesis: the attempts log holds one row per attempt end, so its count of repeated failures can be
  acted on as measured.
- Minimal repro / experiment: trace each of the 'repeats' the log showed at 02:20Z back to the ledger it
  was read from.
- Expected signal (if hypothesis true): each repeat is a separate attempt with its own end.
- Result (measured, inline): 5 of 6 'repeats' were copies of one failure. `pipeline run --new-attempt`
  archives the old ledger with a rewritten updatedAt, and the log keyed a row on that time, so an archived
  ledger counted again. The log now keys an attempt end on bead, attempt, state and candidate.
- Verdict: REFUTED
- Retry-condition: the attempts log keyed on bead, attempt, state and candidate still counts one attempt
  end twice.
- Evidence: FLOORMETRICS1 ompkit-pb8jl (open); .triage/attempt-log.py in the chief's checkout.

## NE-44 (2026-12-07) — a Board that cannot confirm a reservation at admit means the paths are held
- Hypothesis: when the Board does not confirm a run's path reservation at admit, another run holds the
  paths, so the run may end terminal.
- Minimal repro / experiment: read the end state and reason of ompkit-4eeko attempt 2.
- Expected signal (if hypothesis true): the reason names the holder of the paths.
- Result (measured, inline): the run ended BLOCKED:reservation at 02:34:56Z on
  BOARD_RESERVATION_UNRESOLVED while the host load was 70. No holder was named: the Board had not
  answered, and that is transient. A terminal end waits for a person where a retry would have run.
- Verdict: REFUTED
- Retry-condition: a Board UNRESOLVED or UNAVAILABLE answer at admit ends a run terminal again; the run
  itself is retried as soon as the Board answers.
- Evidence: ADMITUNRESOLVED1 ompkit-7siw6 (closed), commit aa236350de; ompkit-4eeko attempt 2.

## NE-23 (2026-12-07) — a bead still assigned to a seat can be claimed by the conveyor
- Hypothesis: the conveyor can claim any open bead, because a seat that stopped no longer holds its
  assignee.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:admit:preflight.
- Expected signal (if hypothesis true): refusals come from live holders only.
- Result (measured, inline): 12 attempts (ompkit-83duc, ompkit-89qba, ompkit-dih0e among them) were
  refused at preflight: 9 because the bead was still assigned to a seat (6 RoseSquirrel, 2 PeachLeopard,
  1 PreflightManifest), as in "ompkit-83duc is assigned to RoseSquirrel: ask the holder", and 3 because
  the preflight claim was refused. Stopped seats left as assignees block the bead until a person acts.
- Verdict: REFUTED
- Retry-condition: a bead whose assignee seat is no longer running is still refused as
  BLOCKED:admit:preflight with no release of the assignee.
- Evidence: no fix bead filed; attempts.jsonl class BLOCKED:admit:preflight.

## NE-24 (2026-12-07) — a builder that cannot meet acceptance still returns DONE
- Hypothesis: a builder given the packet returns verdict DONE, or the conveyor gets a candidate to
  review.
- Minimal repro / experiment: read the builder verdict of each attempt ended BLOCKED:BUILDER_NOT_DONE.
- Expected signal (if hypothesis true): refusals are rare and each names a builder mistake.
- Result (measured, inline): 10 attempts (ompkit-pp9o2, ompkit-4eeko, ompkit-ytzx5 among them) ended
  BLOCKED:BUILDER_NOT_DONE: 9 with 'builder verdict is "BLOCKED", not DONE' and 1 with 'builder verdict
  is "BLOCKED:CONTROL_CANNOT_BE_RED_WITH_NON_PRODUCT_OWNED_PATHS", not DONE'. The builders' own findings
  name the causes: a busy host turning commit-preflight's fixed member deadline into UNJUDGED, and owned
  paths that cannot hold a red control.
- Verdict: REFUTED
- Retry-condition: a builder on an idle host with owned product paths still returns BLOCKED and the
  conveyor ends BLOCKED:BUILDER_NOT_DONE.
- Evidence: PREFLIGHTLOAD1 ompkit-4eeko (blocked); FRAGOWN1 ompkit-pe6fj (open); attempts.jsonl class
  BLOCKED:BUILDER_NOT_DONE.

## NE-25 (2026-12-07) — a one-hour builder role cap is enough for a builder to exit
- Hypothesis: a builder finishes or fails inside its role timeout, so the cap only catches a hung
  process.
- Minimal repro / experiment: read the timeout and role label of each attempt ended
  BLOCKED:ROLE_TIMEOUT.
- Expected signal (if hypothesis true): timeouts are few and follow no pattern in the work.
- Result (measured, inline): 9 attempts (ompkit-8c3k6, ompkit-kup44.22, ompkit-kutup among them) hit the
  cap, 6 at 3600 s on a rework round (-r1 or -r2): "role builder (conveyor-builder-ompkit-kup44.22-r2)
  did not exit within 3600s". A builder sent back by a red fresh gate reruns the full publication gate
  until the cap, and a late exit after a valid APPROVE discards the verdict.
- Verdict: REFUTED
- Retry-condition: a rework builder sent back by a red fresh gate runs to its role cap again on a
  repository whose fresh gate takes under ten minutes.
- Evidence: ROLETIMEOUT1 ompkit-xs07j (open); ompkit-ifyoy ROLEEXITLATE1; attempts.jsonl class
  BLOCKED:ROLE_TIMEOUT.

## NE-26 (2026-12-07) — a 4M-token builder budget parks only runaway builds
- Hypothesis: a builder that spends more than 4,000,000 tokens is stuck, so parking it
  (PARKED:budget-exhausted) with its output discarded loses nothing worth keeping.
- Minimal repro / experiment: read the token total and verdict of each attempt ended
  PARKED:budget-exhausted.
- Expected signal (if hypothesis true): the parked builders have no DONE result.
- Result (measured, inline): 4 attempts (ompkit-6dp7g, ompkit-qu3mp, ompkit-3yr0t among them) were parked,
  at 5,569,112, 8,961,414 and 12,131,323 tokens: "used 5569112 tokens over its 4000000 budget; output
  discarded". Since TOKENUSAGE1 the total counts cached context reads, so a normal build crosses the
  budget; one parked after DONE.
- Verdict: REFUTED
- Retry-condition: the budget counts uncached tokens or cost and a DONE builder is still parked as
  PARKED:budget-exhausted under it.
- Evidence: TOKENBUDGET1 ompkit-r54bi (open); attempts.jsonl class PARKED:budget-exhausted.

## NE-27 (2026-12-07) — a driver replay of the builder's boxes agrees with the builder's own run
- Hypothesis: a box the builder passed passes again when the driver replays it at the candidate, so
  BLOCKED:replay-fail marks a defective candidate.
- Minimal repro / experiment: read the replayed box and rc of each attempt ended BLOCKED:replay-fail.
- Expected signal (if hypothesis true): the replayed boxes fail the same way on each rerun.
- Result (measured, inline): 5 attempts (ompkit-0n0jy, ompkit-iuggs, ompkit-usszy among them) were refused
  at replay, for example "box [a] `bash tests/cli/gate-events.test.sh` exited rc 1, which does not meet
  its stated outcome "rc 0"". Not all are timing: ompkit-usszy's planted box [c] exited rc 0 where rc 3 was
  stated. The release verdict fails a different timing-bound test on each run of an unchanged tree
  (RELFLAKE1), so replay under host load is not a stable judge.
- Verdict: REFUTED
- Retry-condition: the same unchanged tree replays a box green on one run and red on the next while
  the host load stays under the spawn limit.
- Evidence: RELFLAKE1 ompkit-1ra0d.109 (open); attempts.jsonl class BLOCKED:replay-fail.

## NE-28 (2026-12-07) — a ROLE_FAILED reason line names why the role stopped
- Hypothesis: the reason on a BLOCKED:ROLE_FAILED row tells the next attempt why the builder failed.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:ROLE_FAILED and compare it
  with the builder session's last message.
- Expected signal (if hypothesis true): the reason names the real cause.
- Result (measured, inline): 5 attempts (ompkit-303pf, ompkit-6r8a3, ompkit-t7cn7.14 among them) carry a
  reason that starts with a fleet-guard stderr banner: "role builder (conveyor-builder-ompkit-6r8a3)
  exited 1: fleet-guard: Agent Mail storage-root discovery unavailable; reservation admission reports
  storage failures separately". For ompkit-6r8a3 and ompkit-t7cn7.14 the builder's last message showed
  the real cause: an Anthropic workspace usage limit (400, "You have reached your specified workspace API
  usage limits").
- Verdict: REFUTED
- Retry-condition: a builder that stops on a provider usage limit is recorded with that limit as its
  reason, or PARKED:provider-refusal, instead of the stderr banner.
- Evidence: PROVIDERLIMIT2 ompkit-29hot (open); attempts.jsonl class BLOCKED:ROLE_FAILED.

## NE-29 (2026-12-07) — a verifier FAIL carries the findings that explain it
- Hypothesis: when the verifier answers FAIL, the row says what failed, so the findings can go to a new
  bead without reading the verifier's session.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:verify-fail.
- Expected signal (if hypothesis true): each reason names a failing check.
- Result (measured, inline): 2 attempts (ompkit-15czb, ompkit-6c4va) ended BLOCKED:verify-fail. One reason
  is empty after the colon: "verifier FAIL at 79e87f31e9f2: ; findings go to a new bead, no rebuild"; the
  other names a failing passing control (1 pass, 2 fail). Landed code is stranded and the failing output
  is kept only as a hash.
- Verdict: REFUTED
- Retry-condition: a verifier FAIL with an empty findings list is recorded again while the failing
  output is retained only as a hash.
- Evidence: VERIFYEVIDENCE1 ompkit-erwmm (open); attempts.jsonl class BLOCKED:verify-fail.

## NE-30 (2026-12-07) — a reviewer result file always names the agent the driver stated
- Hypothesis: the reviewer writes its result with the agent name the driver gave it, so the label check
  passes on every run.
- Minimal repro / experiment: read the agent field of each reviewer result refused as
  BLOCKED:REVIEWER_LABEL_MISMATCH.
- Expected signal (if hypothesis true): the field matches the stated agent.
- Result (measured, inline): 3 attempts on 2 beads (ompkit-hx1yq, ompkit-f5b7j) were refused:
  "reviewer result names agent undefined, not "PeachLeopard-reviewer-ompkit-hx1yq"". The builder side
  showed the same shape (ompkit-6gh0a, ompkit-e9b76, ompkit-id3dl: result names "PipeSonnetBuilder", not
  the stated label). A run that did the work is discarded on a label.
- Verdict: REFUTED
- Retry-condition: a reviewer result file written from a packet that states the exact agent name still
  omits or changes that name.
- Evidence: no fix bead filed; attempts.jsonl class BLOCKED:REVIEWER_LABEL_MISMATCH.

## NE-31 (2026-12-07) — a land that is killed reports why it refused
- Hypothesis: every land refusal names its cause, so rc -9 with no text cannot occur.
- Minimal repro / experiment: read the reason of each attempt ended BLOCKED:land--9.
- Expected signal (if hypothesis true): the reason names a gate or a push error.
- Result (measured, inline): 2 attempts (ompkit-33o4x, ompkit-pp9o2) ended BLOCKED:land--9 with the reason
  "land refused (rc -9): " and nothing after it; rc -9 is SIGKILL of the land process. Whether the
  driver's timeout or the host killed it is not recorded [INFERENCE]. A chief-run release advance showed
  the same signature, a land `timeout` child killed (rc 137) when the seat's omp reloaded in place.
- Verdict: REFUTED
- Retry-condition: a land that ends on SIGKILL still produces an attempt row whose reason is empty
  after the rc.
- Evidence: no fix bead filed; attempts.jsonl class BLOCKED:land--9; chief row release-0.2.174
  advance attempt 2.

## NE-32 (2026-12-07) — a resumed run can create the checkout a killed run left
- Hypothesis: the driver can create the builder's ovnfs checkout by name on every run, because no earlier
  run left one behind.
- Minimal repro / experiment: kill a run after its checkout exists and rerun; read the reason of each
  attempt ended BLOCKED:admit:checkout.
- Expected signal (if hypothesis true): the rerun creates a fresh checkout.
- Result (measured, inline): 2 attempts (ompkit-qu3mp, ompkit-r54bi) were refused: "ovnfs checkout
  w1-ompkit-qu3mp-build-1 at 339ee109113089825a64e29e522198646d2afce4 failed (rc 1): exists: checkout
  w1-ompkit-qu3mp-build-1 already exists". A parent checkout refusal has the same shape (ompkit-33o4x).
- Verdict: REFUTED
- Retry-condition: a rerun after a killed run still ends BLOCKED on a checkout its own ledger names.
- Evidence: RESUMECKOUT1 ompkit-0abvj (open); attempts.jsonl class BLOCKED:admit:checkout.

## NE-33 (2026-12-07) — queue order and shared mark files are safe across five lanes
- Hypothesis: a lane runner that puts an overlapping bead second in its queue, and keeps new-attempt
  marks in one file rewritten by every lane, behaves like five independent queues.
- Minimal repro / experiment: run five lanes with two beads that own overlapping paths and read the chief
  rows of bead "lanes" in attempts.jsonl.
- Expected signal (if hypothesis true): each bead waits its turn and each mark survives.
- Result (measured, inline): two overlapping beads swapped places every 15 s and starved HOT2 and COLD2
  from 00:13 to 00:15Z: "second place assumes the head bead can run; fixed: end of queue". One shared
  marks file rewritten by five lanes and the chief lost ompkit-4eeko's mark, and its run skipped with
  'ledger exists' at 00:27Z: "concurrent grep -vx + mv rewrites; fixed: one mark file per bead in
  .triage/na/".
- Verdict: REFUTED
- Retry-condition: two lanes rewrite one shared state file with a read, filter and move, and a mark or a
  queue entry is lost again.
- Evidence: fixed in the chief's lane runner .triage/pipe-run-thr.sh (later() puts a blocked bead at the
  end of the queue); chief rows bead "lanes" in attempts.jsonl.

## NE-34 (2026-12-07) — a release draft kept after a transient failure is resumed by the next cut
- Hypothesis: when autocut keeps a draft release after a transient failure, a later autocut run retries
  it, so the release line resumes without a person.
- Minimal repro / experiment: read the chief rows of bead release-0.2.174 for the v0.2.174 cut.
- Expected signal (if hypothesis true): the next autocut run resumes the draft and publishes it.
- Result (measured, inline): 2 attest runs (47723876752, 47724127573) failed on GitHub HTTP 502, leaving
  draft v0.2.174 kept; autocut would not retry it "because v0.2.174 is already tagged". A person resumed
  it by hand (release-local --resume-from-draft) and v0.2.174 was published at 01:03Z, 21 minutes after
  the 00:42Z cut began.
- Verdict: REFUTED
- Retry-condition: a kept draft after a transient attest failure is still not retried by a later autocut
  run within one cut interval.
- Evidence: AUTOCUTRESUME1 ompkit-sx22n (open); chief row release-0.2.174 in attempts.jsonl.

## NE-35 (2026-12-07) — a kill by name pattern stops only the caller's own runs
- Hypothesis: `pkill -f "pipeline run"` ends the conveyor runs of the seat that typed it and no others,
  so it is a safe way to stop your own work.
- Minimal repro / experiment: read which conveyor runs ended at 01:58:48Z on 2026-12-07, the second
  claude-poi ran `pkill -f "pipeline run"`, and which seat started each.
- Expected signal (if hypothesis true): only claude-poi's runs receive the signal.
- Result (measured, inline): the one command SIGTERMed 9 runs that other seats had started, 4 of them
  omp-kit conveyor runs (ompkit-moa7n, ompkit-ejd0y, ompkit-vsa81, ompkit-6r8a3). A name pattern matches
  every process on the host with that command line, whoever started it; claude-poi reported the kill
  itself on Board #89638.
- Verdict: REFUTED
- Retry-condition: none: no observation reopens a kill by name pattern; stop a process only by the pid
  you started.
- Evidence: NAMEKILL1 ompkit-dlj7z (closed), commit 6092fc3fc6; Board #89638.

## NE-36 (2026-12-07) — a role still running at its deadline has produced nothing worth keeping
- Hypothesis: a role that has not exited when its deadline passes wrote no usable result, so ending the
  run BLOCKED:ROLE_TIMEOUT discards nothing.
- Minimal repro / experiment: compare the time ompkit-qu3mp attempt 2's reviewer wrote its result file
  with the time the run ended.
- Expected signal (if hypothesis true): no valid result file exists before the deadline.
- Result (measured, inline): the reviewer wrote a valid APPROVE at 01:50:51Z, 10 s before its 1200 s
  deadline; the process had not exited, and the run ended BLOCKED:ROLE_TIMEOUT at 01:51:01Z with the
  verdict discarded.
- Verdict: REFUTED
- Retry-condition: a role result that is valid and written before the deadline is discarded again as
  BLOCKED:ROLE_TIMEOUT because the process had not exited.
- Evidence: ROLEEXITLATE1 ompkit-ifyoy (closed), commit 6a83f43393; ompkit-qu3mp attempt 2.

## NE-37 (2026-12-07) — a box that is red in the conveyor's checkout is red because of the candidate
- Hypothesis: when an acceptance box fails at the candidate inside the conveyor's ovnfs checkout, the
  candidate broke it.
- Minimal repro / experiment: run the same box at the parent commit in the same kind of checkout (ovnfs)
  and compare it with the candidate run.
- Expected signal (if hypothesis true): the box is green at the parent and red only at the candidate.
- Result (measured, inline): the scratch tests and commit-preflight's nativeFixtureRoot fail at the parent
  and at the candidate alike inside an ovnfs checkout: scratch-root-unrecognized, and renamex_np with
  RENAME_EXCL returns ENOTSUP on that mount. Boxes ompkit-qu3mp [g] and ompkit-t7cn7.14 [e] could never
  pass there, whatever the candidate changed.
- Verdict: REFUTED
- Retry-condition: a box passes at the parent in an ovnfs checkout and fails at the candidate in the
  same kind of checkout; only then does the red box judge the candidate.
- Evidence: SCRATCHTESTMOUNT1 ompkit-ysf2y (closed), commit b143f2774b; boxes ompkit-qu3mp [g] and
  ompkit-t7cn7.14 [e].

## NE-38 (2026-12-07) — every PARKED end state means the bead needs rework
- Hypothesis: a stopgap script may move bead status by the prefix of the run's end state, because every
  PARKED:* end leaves work to rebuild.
- Minimal repro / experiment: read the end state of each bead the chief's lane scripts moved from
  in_review to rework.
- Expected signal (if hypothesis true): no moved bead has landed code.
- Result (measured, inline): the scripts moved every PARKED:* end to rework, including
  PARKED:awaiting-install, whose code has already landed and waits only for a release to be installed.
  2 beads with landed code were sent back: ompkit-ejd0y and ompkit-4k2ux. The scripts were corrected on
  2026-12-07 before 02:10Z.
- Verdict: REFUTED
- Retry-condition: a script moves bead status by matching an end-state prefix and a bead whose code has
  landed is sent back to rework again.
- Evidence: CLAIMLABEL1 ompkit-utf9q (open; retires the stopgap); .triage/pipe-run-thr.sh and
  .triage/resume-one.sh in the chief's checkout.

## NE-39 (2026-12-07) — a release step that lands or pushes can run detached from a seat
- Hypothesis: after a release is published, `release-local --advance-only` can run in a detached session,
  because the land and push gates do not need a seat identity.
- Minimal repro / experiment: run the advance detached after 0.2.174 published and read the refusal of
  each try.
- Expected signal (if hypothesis true): the version commit lands and is pushed on the first try.
- Result (measured, inline): 4 tries failed: LAND_EXACT_PARENT_CHANGED; a SIGKILL when the seat's omp
  reloaded; push-identity RED with AGENT_NAME unset; land OWNER_UNKNOWN with no live pane. Tries 3 and 4
  failed on the same root: a detached session carries no seat identity, so a retry could not succeed.
- Verdict: REFUTED
- Retry-condition: a step that lands or pushes runs in an identified seat pane, or carries an explicit
  identity the gate accepts, and is still refused for identity.
- Evidence: AUTOCUTRESUME1 ompkit-sx22n (closed), commit d270df0366; chief row release-0.2.174 in
  attempts.jsonl.

## NE-40 (2026-12-07) — retiring Agent Mail left no caller of its binary on a live path
- Hypothesis: once Agent Mail was retired, no code that role agents run still calls `am`.
- Minimal repro / experiment: search the shipped extensions for `am robot reservations` and count the
  refused calls in ~/.local/state/omp-kit/chief/agentmail-attempts.log.
- Expected signal (if hypothesis true): no caller in the tree and no refused call in the log.
- Result (measured, inline): extensions/kit-save-guard.ts:1105 still runs `am robot reservations --all
  --project <root> --json` to read foreign path holds, and role agents reach it through the save
  guard. The log held more than eighty refused `robot reservations` calls, 103 when this entry's bead was
  reviewed on 2026-12-07, and it grows as roles retry.
- Verdict: REFUTED
- Retry-condition: the save guard reads path holds from the Board and the attempts log still gains a
  refused `robot reservations` call.
- Evidence: SAVEGUARDBOARD1 ompkit-i28cb (blocked); extensions/kit-save-guard.ts:1105 at aa236350de;
  ~/.local/state/omp-kit/chief/agentmail-attempts.log.

## NE-41 (2026-12-07) — two in-flight changes to one gate test can land in either order
- Hypothesis: two beads that change the same gate test can be built at once, and whichever lands second
  rebases cleanly.
- Minimal repro / experiment: land BATCHQUAL1 ompkit-xnnjm after VERDICTHOLDCAP1 ompkit-moa7n (commit
  3325aa2e6e) landed on the same test.
- Expected signal (if hypothesis true): the second land rebases without a conflict in the test.
- Result (measured, inline): the land conflicted. 3325aa2e6e pinned all four post orders, including a
  fourth per-request post that batching removes by design, so one change's test asserted what the other
  change deletes. It took 2 separate non-author approvals to resolve (diff 0b57b2f4…, test diff
  fc1f0e25…).
- Verdict: REFUTED
- Retry-condition: one owner orders two in-flight changes to the same gate test and the second land
  still conflicts on an assertion the first pinned.
- Evidence: BATCHQUAL1 ompkit-xnnjm (in progress); VERDICTHOLDCAP1 ompkit-moa7n (closed), commit
  3325aa2e6e; approvals of diff 0b57b2f4… and test diff fc1f0e25….

## NE-42 (2026-12-07) — a replay box that fails was green at the parent
- Hypothesis: a box the driver replays red at the candidate passes at the parent, so BLOCKED:replay-fail
  may discard the reviewed candidate.
- Minimal repro / experiment: run each box that ended a run BLOCKED:replay-fail at the parent commit in
  the same kind of checkout.
- Expected signal (if hypothesis true): every such box is green at the parent.
- Result (measured, inline): 4 boxes fail at the parent too: ompkit-6r8a3 [d] and ompkit-i28cb [a] on
  bun's 5000 ms per-test timeout under host load, ompkit-t7cn7.14 [e] and ompkit-qu3mp [g] on the ovnfs
  mount (NE-37). Each run ended BLOCKED:replay-fail and discarded a reviewed candidate. Containment until
  the fix was a lane cap of 2.
- Verdict: REFUTED
- Retry-condition: a replay box that also misses its stated outcome at the parent in the same kind of
  checkout ends the run BLOCKED:replay-fail again.
- Evidence: REPLAYENV1 ompkit-p5iks (closed), commit 9620dbdd4f;
  ~/.local/state/omp-kit/evidence/replayenv1/.

## NE-43 (2026-12-07) — every row in the attempts log is a distinct attempt end
- Hypothesis: the attempts log holds one row per attempt end, so its count of repeated failures can be
  acted on as measured.
- Minimal repro / experiment: trace each of the 'repeats' the log showed at 02:20Z back to the ledger it
  was read from.
- Expected signal (if hypothesis true): each repeat is a separate attempt with its own end.
- Result (measured, inline): 5 of 6 'repeats' were copies of one failure. `pipeline run --new-attempt`
  archives the old ledger with a rewritten updatedAt, and the log keyed a row on that time, so an archived
  ledger counted again. The log now keys an attempt end on bead, attempt, state and candidate.
- Verdict: REFUTED
- Retry-condition: the attempts log keyed on bead, attempt, state and candidate still counts one attempt
  end twice.
- Evidence: FLOORMETRICS1 ompkit-pb8jl (open); .triage/attempt-log.py in the chief's checkout.

## NE-44 (2026-12-07) — a Board that cannot confirm a reservation at admit means the paths are held
- Hypothesis: when the Board does not confirm a run's path reservation at admit, another run holds the
  paths, so the run may end terminal.
- Minimal repro / experiment: read the end state and reason of ompkit-4eeko attempt 2.
- Expected signal (if hypothesis true): the reason names the holder of the paths.
- Result (measured, inline): the run ended BLOCKED:reservation at 02:34:56Z on
  BOARD_RESERVATION_UNRESOLVED while the host load was 70. No holder was named: the Board had not
  answered, and that is transient. A terminal end waits for a person where a retry would have run.
- Verdict: REFUTED
- Retry-condition: a Board UNRESOLVED or UNAVAILABLE answer at admit ends a run terminal again; the run
  itself is retried as soon as the Board answers.
- Evidence: ADMITUNRESOLVED1 ompkit-7siw6 (closed), commit aa236350de; ompkit-4eeko attempt 2.

## NE-45 (2026-12-09) - per-check custody (index/HOME/TMPDIR isolation) as the answer to gate wall time - 2026-12-09

- Hypothesis: a large share of gate wall time is lock contention on the shared worktree, index, HOME or
  TMPDIR, so giving each check its own custody would recover it.
- Method: sum the per-stage wait_ms and run_ms the gate already records (timing.stages, per-file-sum basis)
  over every ledger row that carries them - 3159 rows in .git/omp-kit/fresh-gate-runs.jsonl.
- Result:
  bun                       n=3159  wait 1,505,965 s  run   348,227 s   81.2% wait
  focused                   n=2875  wait    30,686 s  run   360,236 s    7.8%
  cli-compile-admission     n=2512  wait    21,845 s  run       606 s   97.3%
  sh                        n=3159  wait    14,809 s  run    57,547 s   20.5%
  harness-admission         n=2510  wait    11,293 s  run     3,638 s   75.6%
- Wait is not a lock: the dominant waits are on stages literally named *-admission, and the gate computes
  wait_ms from .admission.json intervals, i.e. the load-admission queue, not a file lock. Custody would add
  isolation cost to every check and leave 81% of the bun wait and 97% of the cli-compile wait untouched.
- Verdict: REFUTED (for the claimed cause). Custody is unsound to build as a latency lever.
- Retry-condition: a per-file profile showing wait_ms attributable to a named lock (index.lock, HOME lock,
  TMPDIR contention) rather than to admission intervals; or a change that removes admission as the dominant
  term (so the residual can be attributed to locks).
- Evidence: ompkit-verify-sweep-dtwaa; the aggregation above is reproducible from the ledger alone.
