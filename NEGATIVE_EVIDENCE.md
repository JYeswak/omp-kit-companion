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
