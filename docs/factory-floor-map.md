---
status: current
---

# Factory floor map: how the conveyor runs itself

## Contents

1. Every hand action, grouped into paths (P1..P9, 56 rows)
2. Picking work with no coordinator (serve tick, 7 steps)
3. Keeping the line up with no hands (supervisor = launchd pipeline-serve)
4. Every end state has an owner and a next move (434-ledger census, andon contract)
5. Each station's verdict as checked evidence (8 stations, 4 predicates, receipt)
6. Resources held in bounds by code (6 bounds, controllers, readings)
7. Admission: a bead is right before it is built (6 gates, 12-point contract)
8. The floor that runs itself (paths, button table, ordered beads, gaps, porting)

## Summary

56 hand rows fall into 9 paths; none is hands-off today, and the doc names
exactly what each path is missing. The target is one controller per path --
above all the launchd-installed `pipeline serve` tick that feeds, supervises,
releases and redelivers -- with typed refusals at every point of use and
verdicts a fresh agent can replay. Admission is where the money is: 26 of 56
hands are spec defects, and one CLOSED run burned 12.26M tokens against a
~0-token admit refusal. 42 bead ids named in sections 1-7 are status-verified; the ordered waves
run install, serve, redelivery plus oracle hardening, admission, resources.
Two "no bead" slots turned out to have owners (LANDCACHE1, LANDREVIEWBIND1);
one "in_review" bead is already CLOSED. What remains ownerless is listed
verbatim so the next pass can file it without re-reading seven sections.

## 1. Every hand action, grouped into paths

Source: `~/.local/state/omp-kit/chief/hand-interventions.jsonl`, 56 rows, 2026-12-06..12-10.
Denominator below is 56 unless a narrower one is named. Row stamps are the `at` field; rows 1-5
were recorded in one batch at 2026-12-06T23:47Z with stamps corrected to the real write time.

| # | Path | Rows (n/56) | Example rows | Trigger | Exact hand command |
|---|---|---|---|---|---|
| P1 | FEED the queue | 6 | 2026-12-06T23:47Z bulk requeue (5 attempts, 3 lanes); 2026-12-07T00:20:40Z yc5bt COLD2; 2026-12-10T02:13:23Z nmke9/qq3ug/247.8/fl9ms/h50i7 | lane empty or lane skipped admissible beads (COLD skipped tz1p6.5, 1ra0d.252.1: no paths line) | append bead ids to `~/.local/state/omp-kit/triage/queue-<LANE>.txt` after fresh `br ready --json` + paths/disjointness checks (playbook s8), or `pipeline run --new-attempt` for a terminal ledger |
| P2 | RESTART / RECOVER a lane or run | 6 | 2026-12-07T02:00:29Z x4 (moa7n, ejd0y, vsa7n, 6r8a3) after pkill; 2026-12-07T02:26:32Z vsa81 pane resume; 2026-12-10T00:39Z full lane-layer restore | driver SIGTERMed by another seat; detached-session resume refused (OWNER_UNKNOWN / land-1); lanes dead 31 h while services reported ready | `pipeline resume` from chief pane, or rebuild lane layer (`lane-routes.json`, redmain-528f checkout + `.triage` symlink) and restart queue services |
| P3 | STOP a doomed run | 2 | 2026-12-10T01:24:52Z ogz60 (pid 46900); 2026-12-10T02:13:11Z 5xe9u (pid 86648) | spec defect that every rebuild re-hits (control greps live ledger; second writer on `src/land.ts` under GapGrill) | `SIGTERM` to the exact pipeline pid (never pattern-kill), archive attempt, park bead with comment |
| P4 | RESET / RETIRE a ledger | 2 | 2026-12-10T00:44:21Z nn9ms orphan BUILDING; 2026-12-10T01:29:56Z 11 DEFERRED:admit:concurrency ledgers archived | orphan in-flight ledger holds a slot with no driver; 11 defer-retry rows would resume onto a refused model and stop the line (as 0abvj did at 00:45Z) | `python3 .triage/attempt-reset.py <bead> <RD>` (archives heads to `refs/chief-archive/`, moves ledger to `archive/`) |
| P5 | RE-SPEC a bead | 26 | 2026-12-07T00:20:40Z x8 fragmentPathFor renames; 2026-12-07T00:31Z 3wfss paths += installer blob; 2026-12-10T01:28Z ogz60 control rewrite; 2026-12-10T02:29Z wz6fu pysafe PITFALL | admission/refusal classes: fragmentPathFor, CANDIDATE_ESCAPES_PATHS, CONTROL_PASSES_AT_PARENT, staged pysafe literal-argv | `br update` paths/boxes/depends (e.g. fragment `changelog.d/<id>.md`, control box to repo test), then archive attempt + requeue |
| P6 | RELEASE a hold / reservation | 4 | 2026-12-06T23:47Z moa7n stale conveyor-builder claim; 2026-12-07T02:04Z x2 rework->in_review script-bug fix; 2026-12-10T02:10:56Z cs3pm Board reservation 99247 held by run's own r1 label | run's land refused by its own earlier role's hold (DEFERRED:reservation, would churn to TTL); stopgap script reworked PARKED:awaiting-install beads | `omp-kit release` under the holding AGENT_NAME, or `br update --status` correction; countermeasure CLAIMLABEL1 `ompkit-utf9q` (CLOSED 2026-12-10) |
| P7 | ANDON stop / release | 4 | 2026-12-10T00:50Z ALL + COLD2; 2026-12-10T01:28Z COLD 154 s; 2026-12-10T01:48Z REMOTE 51 402 s; 2026-12-10T02:57Z COLD2 | BLOCKED/PARKED end; repeat class; replay-fail on host below disk floor | `python3 .triage/andon.py release <LANE> --cause … --containment … --countermeasure <bead>`; stops also fire automatically from `pipe-run-thr.sh` |
| P8 | HAND-LAND (break-glass publish) | 2 | 2026-12-07T00:04:25Z 1ra0d.62.3 via ovnfs land; 2026-12-07T01:40:20Z xnnjm land-loop | approved in-flight hand candidate; fresh-gate RED fix | `ovnfs land` / land-loop of the reviewed sha, kimi-k3 reviewed (row 6) |
| P9 | LANE-SCRIPT / INFRA repair | 4 | 2026-12-06T23:47Z pipe-run-thr.sh pwrite + private-copy guard; lane-script runner note; 2026-12-10T05:08:39Z census-safe pass deleted redmain-528f via symlink-to-dir blind spot; 2026-12-10T05:26:48Z defer-retry and held-watch restored from a snapshot after they too had exec'd the removed checkout | stopgap bug; classifier skipped directory entries so a symlink-only change read as no change; 4 lanes failed every iteration from ~04:0xZ | in-place stopgap edit + restart on stable path `~/.local/state/omp-kit/triage/lane-queue.sh`; restarted services not marked persistent (o2ctl has no flag) |

Lane layer observed (read-only): `o2ctl services list` (exit 0) shows queue-REMOTE ready (up 3h27m)
and queue-HOT/HOT2/COLD ready (up 4-7m); `lane-cap` reads 2; `lane-queue.sh:1-17` pops one bead per
loop; `pipe-run-thr.sh:19-21,71-78,116-152` gates on andon, routes via `route.py`, uses
`--new-attempt` for terminal ledgers and `attempt-reset.py` otherwise. `lane-routes.json` (rebuilt
2026-12-10T00:5xZ after living only in the deleted checkout) pairs two families per lane, Claude off.

### Who half-owns each path, who claims it, and the gap

- **P1 FEED.** Half-owner: `lane-queue.sh:1-17` + `src/bead-pipeline.ts` (lines 5128) (`listServeCandidates`).
  Claimants: SERVEON1 `ompkit-fzkta` (OPEN, P1: enable always-on `pipeline serve`, currently Disabled)
  and FEEDASSIGNED1 `ompkit-xh1js` (OPEN, P1: serve/feed must drop beads assigned to another seat;
  measured on 162go 2026-12-10T01:25Z). Gap: feed is still the chief applying playbook s8 by hand on
  a fresh `br ready`; no code runs all six admission checks before queueing.
- **P2 RESTART.** Half-owner: `pipeline resume` (`src/bead-pipeline.ts` (lines 5505) `runResume`) +
  `.triage/resume-one.sh`; dead-lane detection exists nowhere in-kit. Claimants: ORPHANLEDGER1
  `ompkit-6riy6` (OPEN, P1), RESUMEROUTE1 `ompkit-75qvk` (OPEN, P2: resume re-resolves PENDING roles;
  measured on 0abvj 2026-12-10T00:45Z), LANESTALE1 `ompkit-wz6fu` (OPEN, P2: scoreboard flags stale
  lanes; 31 h dead while services read ready). Gap: nothing notices a silent lane or a vanished
  driver today; the 05:08Z restart also proved o2ctl persistence is UNVERIFIED by any flag.
- **P3 STOP.** Half-owner: `pipe-run-thr.sh:152` (andon stop on terminal end) + `pipeline cancel`
  (`src/bead-pipeline.ts` (lines 5611, 5700)). No open bead was found claiming "stop a doomed run and archive
  its attempt" (UNVERIFIED: would verify with `br search stop` on full text). Gap: the only fast
  stop is a hand SIGTERM to an exact pid; andon stops the lane, not the run.
- **P4 RESET.** Half-owner: `attempt-reset.py:1-60` (orphan/DEFERRED only) + `pipeline run
  --new-attempt` (`src/bead-pipeline.ts:4099-4152`, NEWATTEMPT1 shipped in 0.2.173 per
  `pipe-run-thr.sh:63-65`). No open bead found for bulk DEFERRED containment (row 47 was hand work
  under RESUMEROUTE1). Gap: retiring a set of poisoned DEFERRED ledgers before a resume wave is hand
  triage.
- **P5 RE-SPEC.** Half-owner: `bead_lint.py --bead` admission gate + `scripts/bead-oracle.py`
  (station-alignment: admit predicate landed `c55da8c7`). Claimants: CONTROLREPO1 `ompkit-e7l7w`
  (IN_PROGRESS: refuse control boxes outside the repo at creation/admission), GATEPREVIEW1
  `ompkit-92dci` (BLOCKED, P1: run the fresh gate before review, not at land). Gap: 26/56 hand rows
  are spec defects caught at build/review/land instead of at admit; PATHSEXTEND1 (row 42) bead id
  UNVERIFIED.
- **P6 RELEASE.** Half-owner: BLOCKED claim release (`src/bead-pipeline.ts` (lines 3787-3829), "claim kept"
  events). Claimant CLAIMLABEL1 `ompkit-utf9q` is CLOSED (verified 2026-12-10 on export
  c5e9699debebb5045519caeaeb7aa1b54b583db3). Gap: a run blocked by its *own* earlier label or Board
  reservation still needs a hand `release` under the right AGENT_NAME; self-release is proven only
  for the closed class.
- **P7 ANDON.** Half-owner: `.triage/andon.py` stop/release/status + `pipe-run-thr.sh:19-21`.
  Claimants: FLOORANDON1 `ompkit-q99zz` (OPEN, P1: kit-native `pipeline andon`), LANEIDLEHOLD
  `ompkit-dzlys` (OPEN, P2: reap heartbeat-less runners; REMOTE runner held a bead 3 h 42 m).
  Gap: release still needs three hand-named fields; a 14.3 h REMOTE stop went unnoticed (LANESTALE1).
- **P8 HAND-LAND.** Half-owner: `omp-kit land --exact-parent` + CONVEYORLAND1 `ompkit-301x4`
  (exists; status UNVERIFIED, would verify with `br show ompkit-301x4 --no-db`). Gap: none by
  design, see below; break-glass stays a hand act with a logged approval.
- **P9 SCRIPT/INFRA.** Half-owner: none in-kit; stopgaps name their retiring bead per playbook s8.
  Related: CAPCOUNT1 (inflight counts only post-first-ledger-write; id from `br search SERVEON1`
  output, status UNVERIFIED). Gap: route config lived only in a deletable checkout until the
  2026-12-10 rebuild; restarted services carry no persistent mark.

Counts check: 6 + 6 + 2 + 2 + 26 + 4 + 4 + 2 + 4 = 56.

### Hand actions that must stay hand actions

1. **Pattern-kill of runs.** Never `pkill -f "pipeline run"`: 2026-12-07T01:58:48Z one seat's
   pattern kill SIGTERMed four conveyor runs (rows 32-35). Hard stop: `~/.agents/AGENTS.md` rule 6
   ("stop only processes you started, never by matching a name pattern") and NAMEKILL1
   `ompkit-dlj7z` (CLOSED).
2. **Break-glass hand-land outside the conveyor.** Publishing without the line needs a named
   approver and a logged reason (rows 6, 31 cite J-2026-12-06-17 approval). Hard stops:
   `~/.agents/AGENTS.md` rule 2 (non-author verify at the exact revision; self-review never closes)
   and "money, clients, or anything public".
3. **Money-moving route/credit changes.** `route.py` paces spend against monthly/daily caps;
   changing caps or re-enabling a paid family is a spend decision. Hard stop: `~/.agents/AGENTS.md`
   "Hard stops: money".
4. **Deleting or archiving another seat's checkouts / rewriting history.** `attempt-reset.py`
   moves ledgers and fetches heads into `refs/chief-archive/`; a wrong bead string destroys another seat's work.
   Hard stops: "deleting anything you didn't create", "force-pushing, or rewriting history".
5. **Resuming a goal Joshua paused.** A lane restart that re-queues a bead Joshua held off is a
   resume of a paused goal. Hard stop: "resuming a goal Joshua paused".

## 2. Picking work with no coordinator

Scope: how the next bead is chosen, claimed, and released. P1 FEED plus the
claim/release half of P6. Supervision, non-answers, evidence binding, resources,
and admission internals belong to other passes.

### 2.1 Side-by-side: franken_lean | us today | gap

franken_lean source: `AGENT_FRONTIER_PROTOCOL.md` (whole, schema
`fln.agent-frontier/1`), docs/AGENT_HANDOFF.md, `AGENTS.md` lock/handoff
passages. franken_lean paths below are relative to the franken_lean repository root;
omp-kit paths to this repository's root.

| # | franken_lean mechanism | Our mechanism today (hand or code) | Gap |
|---|---|---|---|
| F1 Nomination vs claim | Nomination is advisory; claim is a separate explicit act rechecked against live state (`AGENT_FRONTIER_PROTOCOL.md:353-364`, docs/AGENT_HANDOFF.md (lines 43-51): "Nomination is not a claim"; selector reports `read_only: true, live_state_verified: false`) | `pipeline serve` merges them: `round()` (src/bead-pipeline.ts:5368-5429) lists, classifies, and starts in one pass. The hand feed is worse: appending to `queue-*.txt` is treated as the decision | No list-only pick step in the runner; `serve --plan` exists only as SERVEPLAN1 intent. A dry-run listing that commits to nothing is the missing primitive |
| F2 Who decides next | A deterministic selector over the tracker bytes: scripts/frontier_select.py (`AGENT_FRONTIER_PROTOCOL.md:334-351`); handoff re-parses the same bytes and requires digest agreement (docs/AGENT_HANDOFF.md (lines 27-29)) | Two deciders disagree: chief applies playbook s8 by hand (factory-floor.md s8: six checks on fresh `br ready`); `listServeCandidates` (src/bead-pipeline.ts:5128-5157) asks `bv --robot-triage`, falls back to `br ready` priority order | The selector is not one function of one input. `bv --robot-triage` returns 10 rows and misses admissible beads; `br ready` returns all rows but in priority order, not unlock order (SERVEPLAN1 `ompkit-oglsk`, OPEN: serve starts `fl9ry`, unblocks 0, before `f5b7j`, unblocks 5) |
| F3 Ordering | Score = priority + critical-path descendants + released acceptance + context reuse + seam isolation, minus collision risk, evidence cost, trusted-surface breadth, irreducible uncertainty (`AGENT_FRONTIER_PROTOCOL.md:164-184`); hard filters before scoring (`:178-185`) | `br ready` priority order, or `bv --robot-triage` order when it hits. `bv --robot-plan` (all 490 ranked, with `unblocks`) is never read by serve (SERVEPLAN1 description, `br show ompkit-oglsk --json`, exit 0) | No unlock-first ordering in code. SERVEPLAN1 (OPEN) owns it: rank by `bv --robot-plan` `unblocks` over the `br ready` rows, `--plan` prints the pick |
| F4 Ownership filter | Hard filter, not a score: `--owner` must exactly match the recorded assignee; `in_progress` with missing/null/empty assignee is excluded as `unowned_in_progress`, even with `--owner` (`AGENT_FRONTIER_PROTOCOL.md:345`) | Hand rule only: "assignee empty or `conveyor-*`" (factory-floor.md s8; measured on `162go` 2026-12-10T01:25Z). `readBeadFields` reads the assignee (src/bead-pipeline.ts:2433-2434) but serve does not filter on it | FEEDASSIGNED1 `ompkit-xh1js` (OPEN) owns the code filter. Until it lands, serve feeds beads admission will certainly refuse, and the refusal stops the lane |
| F5 Collision (two agents, one item) | Ownership over semantic seams, not files (`AGENT_FRONTIER_PROTOCOL.md:249-259`); pre-commit revalidation of blob hashes + intervening seam commits (":261-274"); guard refuses overlapping unexpired leases (":398") | Path-overlap wait inside one serve process: `pathsOverlap` (src/bead-pipeline.ts:5159-5168) + `knownPaths` + `held` list (":5403,5422-5426). Across processes/seats: the `omp-kit reserve` hold (`reservation: {paths, holder}`, src/bead-pipeline.ts:176-181) and hand disjointness checks | In-serve overlap does not see another seat's checkout or a hand-started run; cross-seat safety is still the chief asking seats. No capsule-freshness equivalent: nothing rechecks blob hashes at claim time |
| F6 Stalled-claim reclaim | Leases expire (`--lease 45m` in the proposed surface, ":299"); capsule carries `owner` + `lease_observed_at` (":53-59"); staleness is a first-class freshness state (docs/AGENT_HANDOFF.md (lines 19)) | `releaseClaim` (src/bead-pipeline.ts:3806-3860): a terminal run releases only claims held under its own builder labels (`builderClaimLabels`); BLOCKED parks the bead `blocked`, DEFERRED returns it `open`; foreign assignees and `closed/deferred/blocked` statuses are never touched ("claim kept" events). LANEIDLEHOLD `ompkit-dzlys` (OPEN) owns reaping heartbeat-less runners | No lease, no expiry timestamp, no stale-since metric. An orphaned in-flight hold waits for a hand `release` under the right AGENT_NAME (P6 rows: `moa7n`, `cs3pm` Board reservation 99247 held by the run's own r1 label) |
| F7 Computable from repo state | Handoff snapshot binds branch/commit/tree/clean-state, control-doc blob ids, bead JSONL digest, capsule freshness, overlap map (docs/AGENT_HANDOFF.md (lines 11-29)); projections declare source digest, observation time, completeness, freshness (protocol ":323-331") | Serve re-resolves `origin/main` every round (`resolveParent`, src/bead-pipeline.ts:2489-2496; round reads parent at ":5384") and re-lists candidates every round. Queue files are the opposite: hand-edited state with no digest, no freshness, silently popped entries (SERVELABEL1 `ompkit-5ff7m`, OPEN) | The tracker-as-queue (label + priority + deps, SERVELABEL1) is not the queue yet. Five shell lane loops still read `queue-*.txt`/`held-*.txt` |
| F8 Refusal surface | Typed refusals: exit 2 + `outcome: "refused"` on stderr for bad inputs; exit 3 when no candidate survives; unknown facts listed, excluded only in strict mode (protocol ":343-350") | `PipelineRefusal` codes (`BEAD_UNREADABLE`, `SERVE_CANDIDATES`, `MISSING_FLAG`, `CANCEL_SHARED_DRIVER` at src/bead-pipeline.ts:5621) plus `needs_spec` per-bead reasons in the serve result (":5456-5459"). Admission refusals are measured (P1: `6e4cv` held on `9igw7`, `303pf` stale ledger, port beads, missing `paths:`) | Serve classifies but does not refuse-to-queue on the s8 list: stale ledger, port/direct-build labels, Joshua-held, and seat-overlap checks live only in the chief's head and the playbook |

### 2.2 Target: what `pipeline serve` computes each tick

One tick = one `round()` (src/bead-pipeline.ts:5368-5429), extended until it
covers the whole s8 screen. Order matters: cheap tracker reads first, per-bead
`br show` last (SERVEPLAN1 notes ~435 `br show` calls, ~2.5 min, per tick today).

1. **List once.** Single `br ready --json` read (add `--label L` per SERVELABEL1
   when serving a labeled lane). This is the only candidate source; `bv` output
   reorders, never adds.
2. **Drop what admission will certainly refuse, before any per-bead read:**
   status not servable (`blocked/deferred` without a new attempt); assignee a
   non-conveyor seat (FEEDASSIGNED1 `ompkit-xh1js`); port beads
   (`ompkit-0ckbe.*`) and named direct-build fixes (`hybr0`, `14ice`) per
   J-2026-12-09-04/-05; Joshua-held/paused (section 2.3). Tracker-row fields
   only, no `br show` yet.
3. **Order by unlock, not title or priority.** Join each ready row with
   `bv --robot-plan` on bead id; sort by `unblocks` (desc), then `br ready`
   priority. `serve --plan` prints this pick list with the numbers
   (SERVEPLAN1 `ompkit-oglsk`). Fallback when `bv` is unrunnable: `br ready`
   order, recorded as `source: "br ready"` exactly as today.
4. **Per-bead screen, in pick order, stopping at the cap:** `readBeadFields`
   (src/bead-pipeline.ts:2417) + `admissibility` (":2463", control + planted
   boxes, live boxes runnable, `newPaths` covered) + ledger check (no live
   ledger in this result dir; stale BLOCKED ledger without `--new-attempt`
   stays out) + path screen: disjoint from in-flight `knownPaths`, from
   already-picked this tick, from queued beads, and from seat-held files.
   First failure goes to `needs_spec` with the box/paths reason, as today.
5. **Per-lane routing by hot file.** Beads touching `src/bead-pipeline.ts`
   (or any lane-pinned hot path) route to HOT only, one at a time; the overlap
   rule already serializes them, the router must also place them. Lane model
   pairs stay in `lane-routes.json` (rebuilt 2026-12-10T00:5xZ after living
   only in a deleted checkout; see section 1 P9).
6. **Cap as counted slots.** Cap reads `lane-cap` (2) and the spend line
   (`1 - reserve`, src/bead-pipeline.ts:5371-5381) as today, but inflight must
   count started-not-yet-ledgered runs: CAPCOUNT1 `ompkit-jagsg` (OPEN) notes
   the cap admits 3+ runners because counting starts at the first ledger write.
7. **Claim and release in the same tick.** Start = claim under the builder
   label (assignee set by admit). End = `releaseClaim` semantics unchanged:
   BLOCKED parks `blocked`, DEFERRED returns `open`, foreign holds are kept
   with a "claim kept" event (src/bead-pipeline.ts:3806-3830). Deferred-first
   ordering and cancel-request skip stay as coded (":5391-5398").

**Must refuse:** anything the s8 list refuses (step 2); a pick when usage is
unreadable (already coded: "Unreadable usage starts nothing", ":5369"); a
second writer on a path another run or seat holds (already coded in-process,
hand across seats); a start under `andon/<LANE>` or `andon/ALL` (lane layer,
not serve); publication or cap/route changes as feed side effects (money and
merge stops, section 1 P8/P9 notes).

**Bead coverage:** SERVEON1 `ompkit-fzkta` (OPEN) enables serve itself;
SERVELABEL1 `ompkit-5ff7m` (OPEN) makes the tracker the queue; SERVEPLAN1
`ompkit-oglsk` (OPEN) owns unlock ordering + `--plan`; FEEDASSIGNED1
`ompkit-xh1js` (OPEN) owns the assignee filter; CAPCOUNT1 `ompkit-jagsg`
(OPEN) owns honest inflight counting. SERVEMULTI1 `ompkit-t6pp2` is deferred
(multi-repo serve is not needed for one factory floor).

### 2.3 What stays human, and how serve sees it without a list

Three classes never become feed-eligible, and serve must read each from data,
never from a hand list or a queue file: (a) **Joshua-held or paused work** --
any bead whose assignee is Joshua/a seat, or whose status/labels mark a pause
(serve reads `assignee`/`status`/`labels` from the `br ready` row itself;
FEEDASSIGNED1 covers the assignee half, the pause-label half is a gap);
(b) **spend decisions** -- route/model changes, cap raises, re-enabling a paid
family (`lane-routes.json` `credit` block; factory-floor.md rule: changing caps
is a spend decision); (c) **break-glass publication** -- hand lands outside the
conveyor need a named approver and a logged reason (section 1 P8), and serve
must never land what it did not build. The queue files stay out of this path
entirely once SERVELABEL1 lands: the label on the tracker row plus `br ready`
priority plus dependencies is the queue, and a hand edit to a queue file is
then not a feed act but evidence the feed missed a refusal class -- file it as
a serve gap, the same way tonight's rows were filed.

### Corrections to earlier sections

None. Section 1's claimant table already lists SERVEON1, FEEDASSIGNED1,
RESUMEROUTE1, LANESTALE1, CLAIMLABEL1, FLOORANDON1, LANEIDLEHOLD, CAPCOUNT1
with the statuses re-verified above (`br show <id> --json` in
omp-kit-companion, exit 0, 2026-12-10): all OPEN except CLAIMLABEL1 (CLOSED)
and SERVEMULTI1 (deferred). Two precision notes, not corrections: (1) section 1
P1 cites `listServeCandidates` "near :5128" -- the function body verified at
src/bead-pipeline.ts:5128-5157, `runServe` at 5261-5479; (2) the P9 CAPCOUNT1
pointer ("id from search output, status UNVERIFIED") is now verified OPEN.

## 3. Keeping the line up with no hands

Scope: process supervision only -- how lanes and drivers are started, kept
alive, restarted, drained and stopped (path P2 RESTART, the process half of
P3 STOP, and P9). BLOCKED/DEFERRED semantics are pass 4; resources are pass 6.
External patterns below are standard Kubernetes/Celery/launchd knowledge,
labeled as such; no web fetch was run.

### 3.1 Side-by-side: concern | external pattern | franken_lean analog | ours today | gap

franken_lean paths are relative to the franken_lean repository root;
omp-kit paths to this repository's root.
franken_lean statement paths verified by grep, exit 0, 2026-12-10.

| Concern | Kubernetes / Celery / launchd pattern (external knowledge) | franken_lean analog (or none) | Ours today (file:line) | Gap |
|---|---|---|---|---|
| Desired state | Deployment declares N replicas; ReplicaSet + controller reconcile loop converges actual to declared, forever | None as a line: no fleet to supervise. Closest is determinism-as-contract (plan D7/FL-INV-01) plus Tribunal gates that run "from the moment each exists, forever" (plan:644) | No declared lane set anywhere. Desired state is five hand-started o2ctl queue services plus hand queue files (`~/.local/state/omp-kit/triage/queue-<LANE>.txt`); `lane-cap` (value 2, read 2026-12-10) is a number in a file, not a declaration | Nothing reconciles actual lanes to a declared set; a deleted checkout stays "ready" (see 3.3) |
| Liveness probe | kubelet `livenessProbe` (exec/HTTP): dead process restarts; deadlocked process fails the probe and restarts | Fault drills: kill -9 at every CAS promotion step, corrupted caches, disk-full, plugin crashes, each with an expected final state; "the process restarted" is explicitly NOT a pass (`AGENTS.md:336`). Torture under asupersync lab: cancellation storms, fault injection, crash-recovery of frankensqlite stores, seed-replay (`AGENTS.md:339`) | `o2ctl services list` reports `ready` + uptime + pid (exit 0, 2026-12-10). It checks the shell loop is alive, not that it does work | Ready means "loop spinning", not "beads moving". LANESTALE1 `ompkit-wz6fu` (OPEN) owns the real probe: scoreboard flags LANE_STALE / LINE_IDLE, exit 3 |
| Readiness probe | `readinessProbe`: pod gets traffic only when ready; unready pods are removed from endpoints without restart | Lantern daemon: one daemon, shared immutable import heap; fault isolation is per-session region cancellation, not per-process (`COMPREHENSIVE_PLAN...:418`); a crashing elaboration cancels a region, the supervisor restarts the session with the same client-visible semantics | None. A lane that just exec'd a missing script still takes its queue slot: `lane-queue.sh:1-17` pops unconditionally, then `pipe-run-thr.sh` fails every iteration | No pre-start entrypoint check; readiness is UNVERIFIED anywhere in-kit |
| Restart with backoff | `restartPolicy` + exponential backoff (10s, 20s ... 5min cap); CrashLoopBackOff surfaces chronic failure instead of hot-looping | Structured concurrency: elaboration is regions with obligations and `Cx` capability contexts; the lab runtime virtualizes time, scheduling, faults (`COMPREHENSIVE_PLAN...:149`) | No backoff. Failing lanes hot-loop: 4 lanes failed every iteration ~04:0x-05:08Z 2026-12-10 (P9 row). `slotq/` tickets serialize starts (`pipe-run-thr.sh:slot()`) but a crash re-queues immediately via `later()` + `sleep 15` | Chronic failure burns roles/spend at full speed; no CrashLoop equivalent |
| Drain on stop | `preStop` hook + `terminationGracePeriodSeconds`: SIGTERM first, finish in-flight, then SIGKILL; endpoint removal precedes the signal | Resource totality: every judgment runs under a typed budget with cooperative cancellation checkpoints; exhaustion is a typed `Inconclusive`, never a hang or OS kill (plan:314, `8.2c`). `fln doctor --sql` over the build database implies the store outlives the process | Half present. `pipeline cancel` is the sanctioned drain (`src/bead-pipeline.ts` (lines 5580-5671)): writes a cancel file beside the ledger, SIGTERMs only the run's own recorded driver pid, waits, then SIGKILLs (CANCELADMIT1). `onTerminationSignal` releases holds before exit (`:4168-4194`). But andon stops the lane, not the run: the runner finishes its `pipeline run` to completion under a stop; only the next start is held (`pipe-run-thr.sh:19-21`, and the second andon check after `slot()`) | No preStop equivalent: a stopped lane drains only by finishing a full (up to 3600 s) run; no deadline, no forced requeue of the drained bead |
| Redelivery of a lost run | Celery `acks_late` + `visibility_timeout`: a worker that dies before ack returns the task to the queue; `task_reject_on_worker_lost`, `worker_max_tasks_per_child`, autoretry with backoff | Asupersync obligations + `Outcome` lattice with crashpacks and seed-replay of every failure (plan:149); the Ledger/Tribunal evidence stores live in frankensqlite with WAL durability (plan:151) | Ledger-first, then partial. Admit confirms the reservation on disk before anything killable (`src/bead-pipeline.ts` (lines 1119): "Confirmed, and on disk before anything else can be killed"). SIGTERM/SIGINT releases custody via the armed handler (`:4194-4195`, `:4358`); SIGKILL leaves the ledger non-terminal with no driver. `pipeline resume` refuses a terminal ledger (`:4118`) and continues a live one (`runResume`, `:5505-5514`) | Two open holes, both with beads: ORPHANLEDGER1 `ompkit-6riy6` (OPEN: record driver pid + start time; treat a driverless non-terminal ledger as resumable) and KILLEDRESUME1 `ompkit-jlog8` (OPEN: SIGTERM during a station must record resumable DEFERRED, not terminal BLOCKED) |
| Persistence across reboot | launchd `RunAtLoad` + `KeepAlive`; systemd `Restart=always` + `WantedBy`; state in a durable store, not in RAM | None: the daemon is a session service, not a line. Durability comes from frankensqlite single-file stores with WAL + RaptorQ protection (plan:151), not from process persistence | Split. Kit jobs (`com.omp-kit.*`) are launchd-installed with `RunAtLoad`/`KeepAlive` semantics (`src/service.ts` (lines 120-188); `pipeline-serve` is `interval` 60 s, `lockedRun: true`, `installDisabled: true`). The lane layer is NOT installed: `o2ctl services list` 2026-12-10 shows queue-HOT/HOT2/COLD/COLD2/REMOTE with no `persistent` mark (vs `persistent` on defer-retry, held-watch, board-inspector), and section 1 P9 records restarted services carry no persistent mark (UNVERIFIED by any flag) | Lanes die on reboot and on checkout deletion; only the kit-native `pipeline-serve` job (SERVEON1 `ompkit-fzkta`, OPEN, currently Disabled) is designed to survive either |

### 3.2 Target supervisor design (concrete)

1. **One owner of the desired lane set: the kit's launchd-installed
   `pipeline serve`, not o2ctl services.** `pipeline-serve` is already
   specified in-kit (`src/service.ts` (lines 172-188)): every 60 s one
   `pipeline serve --once`, argv from operator config (`fleet-watch.json`
   `pipelineServe`), never a hardcoded path, `lockedRun` serializes ticks
   (SKIPPED-OVERLAP instead of overlap), install writes Disabled and a
   separate operator act enables it (SERVEON1 `ompkit-fzkta`, OPEN). The
   five o2ctl shell loops (`lane-queue.sh` + `pipe-run-thr.sh`) are stopgaps
   that retire when serve lands; until then they are five unsupervised
   pets with no reconcile loop. No new supervisor process is needed: the
   launchd job plus the serve tick IS the controller; o2ctl stays a
   read-only window (`omp-kit service status --all` shows Disabled vs
   loaded today).
2. **Liveness probe: three checks, cheapest first, every tick.**
   (a) Entrypoint resolves: the serve tick's repo + `.triage` scripts exist
   (the 12-10 outage was `can't open file
   '.../redmain-528f/.triage/inflight.py': No such file or directory`, exit
   2, in defer-retry logs). (b) Heartbeat advanced: a per-lane heartbeat
   file mtime within N (LANESTALE1 proposes 30 min: LANE_STALE for an andon
   stop older than 30 min, LINE_IDLE when queues are non-empty, nothing in
   flight, no ledger changed for 30 min; metric exits 3). (c) The run it
   claims exists: `inflight.py` already counts only ledgers with a live
   `pipeline run|resume --bead` driver in `ps` (non-terminal + driver = in
   flight; ORPHANLEDGER1 extends this to pid + process start time so pid
   reuse cannot fool it). Any check failing pages the chief tick; none of
   them restarts blindly.
3. **Driver crash mid-station: the ledger contract that makes redelivery
   safe (our `acks_late`).** Admit writes the confirmed reservation to the
   ledger before spawning anything killable (`src/bead-pipeline.ts` (lines 1119));
   the armed signal handler releases that exact hold on SIGTERM/SIGINT
   (`:4168-4194`); `pipeline cancel` signals only the recorded driver pid
   and refuses a shared serve driver (`:224-225`, `:267`, `:5619`). A crash
   that bypasses the handler (SIGKILL, host stop) leaves a non-terminal
   ledger with a dead driver: ORPHANLEDGER1 `ompkit-6riy6` makes the next
   tick reclaim it (pid + start-time proof of death), KILLEDRESUME1
   `ompkit-jlog8` makes a signalled run record resumable DEFERRED instead
   of terminal BLOCKED, and RESUMEROUTE1 `ompkit-75qvk` re-resolves PENDING
   roles' models at resume so a deferral never wakes on a refused model
   (measured on `0abvj`, 2026-12-10T00:45Z). Late-ack semantics: the hold
   releases exactly once, as its recorded holder
   (`releaseReservation`, `:981-987`); a rerun releases-then-reserves, never
   double-holds (`:178-179`, `:1119`).
4. **Stop/drain without a hand.** Stop stays two-layer, as today, but with
   a deadline: andon files gate *starts* (`pipe-run-thr.sh` checks before
   pop -- factory-floor.md section "A stop must stop the station", 2026-12-09
   fix: supervisor prints `LANE <NAME> HELD BY ANDON` and keeps the queue
   intact), while `pipeline cancel` stops a *run* (cancel file + SIGTERM +
   wait + SIGKILL, `:5556-5671`). Missing and uncovered: a drain deadline
   (today a stopped lane finishes a full run, up to 3600 s, before it is
   quiet), and a rule for what the drained bead does (requeue head vs park).
   No open bead was found owning the drain deadline (UNVERIFIED: would
   verify with `br search drain` on full text). FLOORANDON1 `ompkit-q99zz`
   (OPEN, P1) owns the kit-native andon; LANEIDLEHOLD `ompkit-dzlys`
   (OPEN, P2) owns reaping heartbeat-less runners (measured: REMOTE held a
   bead 3 h 42 m).

**Bead coverage:** SERVEON1 `ompkit-fzkta` (the supervisor itself, Disabled
today) + LANESTALE1 `ompkit-wz6fu` (liveness/readiness probe) + ORPHANLEDGER1
`ompkit-6riy6` + KILLEDRESUME1 `ompkit-jlog8` + RESUMEROUTE1 `ompkit-75qvk`
(the three redelivery legs) + FLOORANDON1 `ompkit-q99zz` + LANEIDLEHOLD
`ompkit-dzlys` (stop/drain legs) + CANCELADMIT1 (shipped sanctioned stop;
cited at `src/bead-pipeline.ts` (lines 47, 224, 5580)). **Uncovered gaps (not filed
per contract):** (a) no backoff/CrashLoop on repeated lane failure; (b) no
drain deadline or drained-bead disposition; (c) serve-tick entrypoint
readiness check (serve must refuse before popping, the way lanes now refuse
before starting).

### 3.3 Failure-mode table: the 12-10 incidents under the target design

| Incident (2026-12-10, UTC) | What happened | Target probe that catches it | How fast |
|---|---|---|---|
| Deleted-checkout exec, ~31 h | queue + defer-retry + held-watch exec'd `.triage/*.py|.sh` inside the removed ovnfs checkout `redmain-528f` after the checkout was removed; `o2ctl services list` read ready throughout (LANESTALE1 `ompkit-wz6fu`) | Liveness (a): entrypoint-resolves check at tick start; defer-retry log already shows the `No such file` exit-2 lines, but nothing reads them | Next 60 s serve tick: refuse + page instead of 31 h of ready-green failure |
| 4 lanes failing every iteration, ~04:0x-05:08Z | Same missing-file root cause through `lane-queue.sh` pop loop after the 05:08Z census-safe restart (P9 row) | Readiness: lane refuses before pop when its entrypoint is unresolvable; CrashLoop backoff after N consecutive identical failures | First failing iteration refuses; backoff caps the 1 h hot loop to a handful of attempts |
| Restarted lanes not persistent | Rebuilt lane layer (lane-routes.json, `.triage` symlink, queue services) carries no persistent mark; `o2ctl services list` shows queue-* without `persistent` (defer-retry/held-watch show it) | Desired-state reconcile: only launchd-installed `pipeline-serve` (RunAtLoad/KeepAlive class) owns lanes; o2ctl shell loops are not in the declared set | Reboot (or the next checkout move) converges back to serve; no hand rebuild |
| SIGTERMed driver + orphan ledger (ORPHANLEDGER1 `ompkit-6riy6`, RESUMEROUTE1 `ompkit-75qvk`, LANEIDLEHOLD `ompkit-dzlys`, KILLEDRESUME1 `ompkit-jlog8`) | A signalled driver leaves BLOCKED:<station>--9 (terminal; resume refuses, e.g. `33o4x`/`pp9o2` land--9) or a BUILDING ledger with no driver (e.g. `dpr3x` ~2 h); `inflight.py` caps and claims then jam | Liveness (c) + ledger contract: driverless non-terminal ledger is reclaimed by pid + start-time proof (ORPHANLEDGER1); signalled runs record resumable DEFERRED (KILLEDRESUME1); resume re-resolves refused models (RESUMEROUTE1); heartbeat-less runners are reaped (LANEIDLEHOLD) | Next tick after driver death: reclaim or requeue instead of a stuck slot; no hand `attempt-reset.py` / `pipeline resume` from the chief pane |

### Corrections to earlier sections

None structural. Two precision notes: (1) section 1 P2 says "dead-lane
detection exists nowhere in-kit" -- `conveyor-metric.py` LANE_STALE/LINE_IDLE
is specified in LANESTALE1 `ompkit-wz6fu` (OPEN) but UNVERIFIED as landed
code; the gap stands. (2) Section 1 P9 "restarted services not marked
persistent (o2ctl has no flag)" -- verified 2026-12-10 `o2ctl services list`
(exit 0): queue-HOT/HOT2/COLD/COLD2/REMOTE show no `persistent` mark while
defer-retry, held-watch, board-inspector do; whether o2ctl *has* a flag vs
the lanes merely lack it is UNVERIFIED (would verify with `o2ctl --help`).

## 4. Every end state has an owner and a next move

Scope: terminal and parked ledger states only (BLOCKED:*, DEFERRED:*,
PARKED:*, CLOSED). Supervision mechanics were pass 3; evidence binding is
pass 5. franken_lean paths below are relative to the franken_lean
repository root; omp-kit paths to this repository's root (line numbers
measured at the map's commit, exit 0, 2026-12-10).

### 4.1 Census and state table

Denominator: **434** ledgers carrying a `state` field, across
`~/.local/state/omp-kit/pipeline/*/ompkit-*.json` plus their `archive/`
dirs (936 files read by a Python one-off in memory, 2026-12-10; nothing
written). The other 502 files are per-role result records
(`*.builder|reviewer|verifier.result.json`) with no `state` and are not
attempt outcomes. `MOVED:chief-*` (54) are run-dir forwarding stubs from
the chief-168/169/170 moves, not verdicts; the table rows below sum to 380,
and 380 + 54 = 434. The 9 non-terminal ledgers (BUILDING 5, REVIEWING 3,
ADMITTED 1) are covered at the table foot.

Producer column is `src/bead-pipeline.ts:<line>`; consumer is what runs
today. "Code" = runs without a hand; "hand" = chief row.

| State class | n/434 | Producer file:line | Today's consumer (code or hand) | Right owner | Automatic next action | Open bead or GAP |
|---|---|---|---|---|---|---|
| BLOCKED:needs-spec | 19 | live-box screen :3743; finish :4320 | hand P5 re-spec (`spec-edit` x22) | planner seat (re-spec) | archive attempt, `br update` boxes/paths, requeue | CONTROLREPO1 `ompkit-e7l7w` (in_review, control-path half); GATEPREVIEW1 `ompkit-92dci` (blocked, gate-timing half) |
| BLOCKED:admit:* (preflight 13, checkout 2, claim 2, load 1) | 18 | :921,:926 (concurrency); :1086,:1090,:1096 (preflight); :1100 (claim) | deferral path = code retry; claim-held = hand P5 | code for concurrency/load; planner for claim-held | concurrency/load: defer + auto-resume; assignee-held: reassign or re-spec, never force-claim | FEEDASSIGNED1 `ompkit-xh1js` (open, assignee filter); GAP: no bead owns admit:checkout/load retry cap |
| BLOCKED:reservation | 49 | :1115 (board-transient); :4072,:4086 (reserve/release); :4379 (killed hold) | code `releaseReservation` :982-988 + DEFERRED:reservation retry; own-label churn = hand P6 release | code (release-then-reserve as recorded holder) | release as holder, re-reserve, resume; TTL 3600 s frees stale holds first | CLAIMLABEL1 `ompkit-utf9q` CLOSED (own-label half proven); GAP: foreign-hold release still hand |
| BLOCKED:CANDIDATE_ESCAPES_PATHS | 22 | :644,:646 | terminal, andon stop; hand P5 paths fix | builder rework once; planner on repeat | `--new-attempt` requeue once; second hit = re-spec (split paths), not a third build | GAP: no open bead (would verify with `br search escape`) |
| BLOCKED:builder-side (NOT_DONE 18, LABEL_MISMATCH 3) | 21 | :2033 (NOT_DONE); label-mismatch site UNVERIFIED (would verify with grep) | terminal, andon stop; hand requeue | builder (rework) | `--new-attempt` requeue; no auto re-spec | GAP: none filed (single-round rework is the design) |
| BLOCKED:review-side (LABEL 3, gate 1, MODEL_EQUALS 1, DIFF 2) | 7 | :2594 (reviewer-gate); other review sites UNVERIFIED | terminal, andon stop; hand P5 | builder rework; planner if the diff moved under review | rework to builder; clean rebase re-reviews, never auto-passes | REVIEWBIND intent noted in station-alignment; GAP: no open bead named |
| BLOCKED:ROLE_* (TIMEOUT 13, FAILED 12, NO_RESULT 2) | 27 | :1545 (TIMEOUT); :1548 (FAILED); NO_RESULT site UNVERIFIED | andon stop; five-whys role transcript read (playbook s4) | code retry once (transient/provider); then route change (environment) | one retry; repeat TIMEOUT = re-route model, record why | ROLEDIAG1 `ompkit-2dqpi` (open, records why a role never exited) |
| BLOCKED:replay-* (fail 13, live 1, checkout 1) | 15 | :2764,:2771 (fail); :2836 (checkout); wait :2866-2895 | andon stop; parent-vs-candidate check by hand (playbook s4) | environment if parent also fails (contain + re-route); else builder | parent fails too: contain, file countermeasure, bead waits; candidate-only: rework | HEAVYSTATFS1 `ompkit-kcoia` (in_review, measured host-disk class) |
| BLOCKED:land-* (1: 23, --9: 3, fresh-gate-red 6, reservation 4) | 36 | defer-then-terminal ladder :3354-3355; :3380,:3389,:3401 | `pipeline resume` refuses terminal :4248-4250; `--new-attempt` :4099-4152 | code retry for lease/reservation waits; KILLEDRESUME1 path for signalled runs | waits: auto-retry at land alone; signalled (--9): resumable DEFERRED, never terminal; fresh-gate-red: rework + gate fix | KILLEDRESUME1 `ompkit-jlog8` (open); GATEPREVIEW1 `ompkit-92dci` (blocked) |
| BLOCKED:rework-exhausted | 23 | :4505 (third round refuses) | hand P5 split (`reset-requeue` row 2026-12-10T00:52Z) | planner seat | split the bead or cut acceptance to one-builder boxes; a third round is never scheduled | GAP: no open bead (rule lives in code :4505, filing is hand) |
| BLOCKED:verify-* (fail 4, refused 1) | 5 | :3564 (findings go to a new bead, no rebuild); refused site UNVERIFIED | andon stop; hand files findings bead | new bead (findings); builder only if candidate-side | verify-fail never rebuilds the candidate; verify-refused re-specs | GAP: no open bead |
| BLOCKED:parent/candidate (moved 2, checkout 1, fetch 1) | 4 | :1747,:1794 (parent); :2812 (fetch) | code retry inside run; terminal after | code retry (transient); builder rework on repeat | retry checkout/fetch; parent-moved = rebase candidate, rebuild | GAP: none (transient class, retry is the design) |
| BLOCKED:proof-gates (CONTROL 2, PLANTED_* 3) | 5 | sites UNVERIFIED (would verify with grep) | andon stop; GapGrill analysis | line (countermeasure bead) if the plant/gate is wrong; builder if the candidate is | plant missed = line defect first, candidate second; never auto-pass | GapGrill pod owns analysis; GAP: no single open bead named |
| BLOCKED:other (spawn-failed 1, packet-over-budget 1) | 2 | :454 (spawn); :1965-1967 (packet) | terminal, andon stop | planner (packet); line (spawn env) | re-spec the packet; fix the spawn env | GAP: none (singletons) |
| DEFERRED:* (concurrency 12, land-reservation 2, admit:load 1, reservation 1) | 16 | :926 (concurrency); :4072,:4086,:4379 (reservation); :3354 (land waits); :2866 (replay-env) | code `defer-retry.sh:2,11` resumes each every 300 s | code, always | auto-resume; past PIPELINE_DEFER_MAX_TICKS=120 (:792-800) the refusal ends as its terminal `blocked` (:296,:899,:3965-3983) | RESUMEROUTE1 `ompkit-75qvk` (open, re-resolves refused models at resume) |
| PARKED:awaiting-install | 3 | :3623; resume path :3714 | nothing automatic; chief tracks `waits-install.txt` by hand | the installed release | wait for install, then resume; never rebuild while parked | GAP: no script reads `waits-install.txt` yet |
| PARKED:budget-exhausted | 5 | :4634 (PROVIDER_REFUSAL vs budget split) | hand stops; spend decision | Joshua (money stop, section 1 rule 3) | park; a person decides the budget, the line never raises its own cap | GAP: by design (money stays hand) |
| PARKED:provider-refusal | 1 | :4425,:4463,:4494,:4595 | hand re-route | environment (route change) | re-route model; repeat = countermeasure bead | GAP: none (singleton; route.py is the containment) |
| CLOSED | 93 | :3613 | scoreboard only; `pipeline run` refuses CLOSED ledgers :4117 | none | none: archive, measure; never retried, never resumed | n/a (terminal success) |
| Non-terminal orphans (BUILDING/REVIEWING/ADMITTED, driver dead) | 9 of 434 | admit confirms reservation on disk :1119; signal handler releases :4168-4194 | hand P4 `attempt-reset.py` (refuses live drivers via ps check) | code (ORPHANLEDGER1 reclaim by pid + start-time proof) | reclaim dead-driver ledger next tick; live-driver ledgers untouched | ORPHANLEDGER1 `ompkit-6riy6` (open); LANEIDLEHOLD `ompkit-dzlys` (open, reaps heartbeat-less runners) |

Three things checked and found correct: (1) `pipeline resume` on a
terminal ledger re-runs nothing and names `--new-attempt`
(:4248-4250; measured on `ompkit-vsa81`, factory-floor.md s8); (2) a
`DEFERRED:admit:concurrency` wave retried onto refused models stops the
line (row 2026-12-10T01:29:56Z retired 11 such ledgers before resume);
(3) `PARKED:awaiting-install` never fires andon (`pipe-run-thr.sh:152`
excludes it; `andon.py` stop text).

### 4.2 The andon contract for a hands-off floor

**Which classes stop which lane.** Any `BLOCKED:*` or `PARKED:*` end
(except `PARKED:awaiting-install`) stops the bead's own lane:
`pipe-run-thr.sh:152` calls `andon.py stop <lane> --bead --state`, and
the supervisor refuses every start while `andon/ALL` or `andon/<lane>`
exists (`pipe-run-thr.sh:19-21,24-25,128`: checked before pop *and* after
slot, the LANEIDLEHOLD fix). A repeat -- the same failure class as the
bead's previous failed attempt (`andon.py:90-92`, deduped over
`attempts.jsonl`) -- stops ALL lanes: a logged lesson that did not apply
is a line defect, not a bead defect. `DEFERRED:*` never stops (it is a
scheduled retry, not a verdict); `CLOSED` never stops.

**How a repeat escalates.** First failure of a class: own lane stops,
countermeasure bead goes to the front of a lane (factory-floor.md s6).
Same class again: ALL stops, cap drops one step (ramp gates, s1). The
class key is the ledger state string, so `BLOCKED:land-1` on a pysafe
refusal and `BLOCKED:land-1` on a signalled driver must not share a
countermeasure -- the release's `--cause` must name the mechanism, not
the state (measured: `wz6fu` 151 s vs `zum7i.280.1` 51 402 s under
different causes).

**How the line restarts itself.** Today `andon.py release` refuses without
all three of `--cause`, `--containment`, `--countermeasure <bead>`
(`andon.py:103-116`), typed by hand (P7 gap, FLOORANDON1 `ompkit-q99zz`
open). The hands-off target: the tick releases a lane when the
countermeasure bead reads CLOSED **and the installed release contains
it** -- lanes run the installed kit, so a land without an install
protects nothing (factory-floor.md s3: "counts once installed"). No
person types the release; the tick reads tracker state the way pass 2's
serve reads `br ready`. `PARKED:awaiting-install` beads resume on the
same signal (`:3714`). Money and break-glass land stay hand by design
(section 1 rules 3 and 8).

**Disagreeing oracles halt; they never outvote.** franken_lean's rule is
explicit: "disagreement halts rather than outvotes"
(`KERNEL_CONTRACT.md:673-674`); "no seat alone admits, and disagreement
halts" (KR-985, `:692`); consensus policies block publication with both
traces attached (plan `:320`). Our line already does this twice:
reviewer APPROVE discarded by driver `replay-fail` -- the replay binds
the candidate sha and refuses (`:2824-2836`; measured on `qu3mp`,
ROLEEXITLATE1); and the frontier contract's three exits -- 0 nominated,
2 refused, 3 none-survived (`AGENT_FRONTIER_PROTOCOL.md:343-350`) --
whose analog here is that refused, deferred and terminal are outcomes a
caller can never coerce into PASS (station-alignment predicate 2:
"`Inconclusive` and `InternalFault` mint nothing and promote to
nothing", `KERNEL_CONTRACT.md:717`). A second opinion (checker, foreign
kernel, re-review) joins the evidence; it never overrides a halt.

franken_lean resume parallel, cited for the mechanism not the code: a
halted run resumes from the exact base the kernel checked
(`KERNEL_CONTRACT.md:674` "writes into the exact base the kernel
checked against"), which is our `--exact-parent` land plus
`--new-attempt` rebuild -- never a resume that replays old verdicts onto
new bytes.

Toyota mapping (standard TPS/jidoka knowledge, labeled as such, no web
fetch): stop on the first abnormality = the `pipe-run-thr.sh:19-21` gate
before pop; fix the cause before restart = the release's three named
fields; the line restarts itself when the countermeasure is in = the
target above, replacing the hand release. Bring-up's "rate is low on
purpose" (factory-floor.md s2, cap 2) is the andon-era Toyota practice of
running slow while every stop teaches.

### Corrections to earlier sections

1. Section 3.3 row 2 ("4 lanes failing every iteration ... after the
05:08Z census-safe restart") reverses cause and fix. The chief's log
(hand-interventions.jsonl, kind `incident`, 2026-12-10T05:08:39Z) shows
the lanes failed from ~04:0xZ *because* the census-safe pass REMOVED
the `redmain-528f` checkout (its only change was the `.triage`
symlink-to-dir, which the classifier skipped as "no change"), and the
05:08:11Z restart onto the stable path
`~/.local/state/omp-kit/triage/lane-queue.sh` FIXED them.
2. The same removal also took down `defer-retry` and `held-watch`,
which exec'd from `redmain-528f/.triage` (233 `No such file` lines,
last good defer-retry iteration 03:20Z); both were restored from
triage-snapshot with paths rewritten and restarted on the stable path
at 05:25:50Z (hand-interventions.jsonl last row, kind `P9
SCRIPT/INFRA`). So the outage window covers three services, not lanes
alone; REMOTE was unaffected throughout (its script copy already used
absolute paths).
3. Section 1 P2's "the 05:08Z restart also proved o2ctl persistence is
UNVERIFIED" stands, and now covers the two restored services as well:
none of the rebuilt services carries a persistent mark.

## 5. Each station's verdict as checked evidence

Scope: what each station's verdict row carries so a fresh agent can replay it --
admit, build, review, driver replay, land, verify, close, release. End states were
pass 4; resources are pass 6; admission rules are pass 7. franken_lean paths are
relative to the franken_lean repository root; ours to this repository's root.
Our ledger specimen is one CLOSED run read in full:
`~/.local/state/omp-kit/pipeline/chief-171/ompkit-ruzff.json` (attempt 1,
CLOSED 2026-12-10T04:21:45Z) plus its three `*.result.json` role records.

### 5.1 What franken_lean binds to every verdict

- A certificate binds environment, dependencies, declaration, producer, build,
  mode, profile, policy, fuel, and engine id + nonzero version before any
  judgment (`CERTIFICATE_FORMAT.md:73-95`); verdicts are exactly
  `Accepted { receipt }`, `Rejected { stable class }`, `Inconclusive`, or
  `InternalFault` (plan `:312`), and exhaustion/cancellation/faults can never
  be encoded as result claims (`:134-138`).
- Attested checks append to a transparency log (Merkle Mountain Range over
  receipt roots, signed checkpoints; plan `:326`); item 15 of the program:
  "checked becomes auditable, not anecdotal" (plan `:693`).
- Every public claim is a matrix row with evidence state, freshness bound, and
  reproduction command; docs CI rejects wording stronger than the matrix
  permits (plan `:50`, `README.md:42`, `AGENTS.md:76`,
  `crates/fln-conformance/src/witness.rs:5-17`); compatibility is per-surface
  L0-L4 and per-release R0-R5, never one percentage (plan `:216`,
  `ci/PARITY_LEDGER.txt:25`, `crates/fln-conformance/src/ledger.rs:20-27`).
- Determinism is a contract (FL-INV-01), tested at {1, 8, 32} threads per
  commit over the Prelude (`AGENTS.md:72,338`,
  `crates/fln-conformance/src/campaign.rs:2265`); the corpus-scale matrix
  exists but runs on demand (5 observations, latest 2026-10-07), so
  corpus schedule-independence is one observation, not an invariant
  (`README.md:34,509`).
- Disagreement halts, never outvotes (`KERNEL_CONTRACT.md:673,692,717`;
  `README.md:148`); non-answers mint nothing and promote to nothing (`:717`,
  `AGENTS.md:148` on FL-INV-07). The Tribunal is the standing differential
  oracle feeding a row-per-symbol Parity Ledger (`README.md:524`).

### 5.2 Station table: what the verdict row carries today

Oracle = does the row name the checker (id + version/digest). Inputs = exact
digests a replayer needs. Non-answer = a typed outcome distinct from PASS.
Plant = a planted negative that must fail. Denominator: the ruzff ledger
(15 evidence rows ev-1..ev-15, 4 boxes a-d) unless named otherwise.

| Station | Verdict field(s) and where written | Oracle named? | Inputs bound? | Non-answer? | Plant? | franken_lean analog | Gap |
|---|---|---|---|---|---|---|---|
| admit | `admissibility()` ok/reason (`src/bead-pipeline.ts` (lines 2463), applied `:4308-4320`); ledger events "gates: disk/load/inflight" + "reserved <paths>" (ruzff `:122-125`) | Partly: `scripts/bead-oracle.py` (landed `c55da8c7`, per station-alignment) checks boxes only; its id/version is not recorded | No: `br show` fields, no digest of the bead row | Yes: `BEAD_UNREADABLE` (`:2420,2426`), `DEFERRED:admit:*` | No | Epoch/mode binding (`CERTIFICATE_FORMAT.md:73-95`) | No oracle pin, no input digest; ADMITPLANT1 `ompkit-nm3sx` (open) owns plant-at-admit |
| build | `builder.result.json` {candidateSha, commands[{cmd,rc,outputSha256}]}; ledger "builder DONE \<sha> diff \<sha> control PASS planted FAIL" (ruzff `:129`); evidence ev-3..ev-6 {command, rc, outputSha256, replayClass driver-replayed} | No: bare command strings, no tool version/digest | Yes: candidateSha + diffSha256; parent sha in reparent record (ruzff `:110-120`) | Yes: `NOT_DONE`, `ROLE_TIMEOUT/FAILED`, `CANDIDATE_ESCAPES_PATHS` | Yes: box b via `plant-parent.sh` rc 1 | Claimed-result + recompute fallback (`:45-50`) | Gate may record a run that deferred files as complete (`fresh-gate.sh:370-383`); VERDICTCOMPLETE1 `ompkit-0xl1a` (in_review) |
| review | `reviewer.result.json` {parentSha, candidateSha, diffSha256, commands, control, planted, verdict APPROVE}; ledger "reviewer APPROVE \<sha> diff \<sha>" (ruzff `:132`) | Partly: reviewer model named in ledger `models` map, no version digest | Yes: diffSha256 rechecked byte-identical at reparent (ruzff `:140`) | Yes: REWORK, `MODEL_EQUALS`, `LABEL_MISMATCH`, TIMEOUT | Yes: reviewer re-runs the planted box | Consensus receipt, second seat mandatory (plan `:320`) | A clean rebase can move the reviewed diff; tip-lock rows LANDTIPEVENTS1 `ompkit-r8opa` (in_review) + LOCKCODE1 `ompkit-v1mz8` (in_review) |
| driver replay | Evidence ev-7..ev-10 re-run at the NEW candidate after reparent (ruzff `:142`); "driver replay green at \<sha>: a=ev-7 b=ev-8 c=ev-9 d=ev-10" | No: same bare commands | Yes: candidate sha rebound before replay | Yes: `replay-fail` BLOCKED; env-deferral | Yes: box b fails at parent | Receipt re-check on recompute (`:45-50`) | None structural; strongest station on this bead |
| land | `--exact-parent` publish; LANDTIPEVENTS1 rows {PUBLISHED\|NOT_TIP\|TIP_MOVED, candidate, base, parent, mode, elapsed_ms} (`src/land.ts` (lines 500-508)); fresh-gate ledger v2 rows {commit, base, changed, selected_files, tests_ran, rc, evidence_level none/shape/behavioural, judge{sha256}, timing, evidence{complete, declared_files, files}} (`scripts/fresh-gate-ledger.py` (lines 56-73)) | Yes (closest): judge sha via `JUDGE_ID` or sha of JUDGE file (`:67-68`) | Yes: commit + base + changed_paths (`:59-64`) | Yes: UNJUDGED, UNQUALIFIED (76), REFUSED; EMPTYGREEN1 refuses selected 0 on code paths | Yes: gate suites carry planted negatives | Transparency-log append per attested check (plan `:326`) | Retried-attempt verdict misread (LANDVERDICT1 `ompkit-eqtl3`, open); EMPTYGREEN1 `ompkit-dpw5t` (in_review): 112 code-touching rc-0 rows with selected_files 0 on 2026-12-09 |
| verify | `verify.ts` UNJUDGED codes (`:300,1261,1311,1344,1440`), VACUOUS_PASS (`:463-466`), PENDING/ENVIRONMENT verdicts (`:1245,1515-1524`); `verifier.result.json` {landedSha, commands, control, planted, PASS}; ledger "verifier PASS at \<sha>" + driver ev-12..ev-15 (ruzff `:145-147`) | No: command strings only | Yes: landedSha + exact-export scratch clone (`:1318`) | Yes: richest -- UNJUDGED, PENDING, ENVIRONMENT, NOT_IN_REVIEW | Yes: planted box re-run at landed sha | `Inconclusive`/`InternalFault` mint nothing (`KERNEL_CONTRACT.md:717`) | None open on the replay shape; close-gate `min_reviewers` recorded (ruzff `:148-149`) |
| close | Ledger state CLOSED; `boxes[]` {box, satisfied, evidenceId} (ruzff `:159-180`); events "min_reviewers pass ... recorded", "closed at \<sha>" (ruzff `:149-151`); tracker readback | Partly: `min_reviewers` gate named, no version | Yes: closed-at sha; box->evidenceId join | Yes: verify-refused re-specs, never auto-close | No: no plant at close itself | Claim-matrix row with freshness bound (plan `:50`) | Custody gate refuses on unreadable inventory instead of reporting unknown (`FixLeftoverScope`, in flight per station-alignment); no timestamps on ledger events (FLOORMETRICS1 `ompkit-pb8jl`, open) |
| release | Full-suite PASS keyed to tree (FULLHANDOFF1 names the tree, `fresh-gate-ledger.py:74-78`); install readback before `PARKED:awaiting-install` clears | Partly: `full-suite-verdict.sh` named, no version digest | Partly: tree sha; reuse key omits engine identity + dependency root | Yes: UNQUALIFIED/UNJUDGED retryable, never rework (QUIETGATE1 `ompkit-pux2z`, open) | None found (UNVERIFIED; would verify with `br search plant release`) | R4 drop-in attestation per release (plan `:535-536`) | Largest gap: LANDCACHE1 reuse without engine identity stays default-OFF per station-alignment; SUITELEASE1 `ompkit-2tpol` (open, virtual-`$$` lease refusal) |

### 5.3 The four predicates, station by station

P1 determinism of selection (same inputs, same file set, any host). P2
non-answer propagation (one outcome no caller coerces to PASS). P3 evidence
binding (oracle id+version+digest and exact inputs on the row). P4 plant per
station (a negative that must fail).

| Station | P1 deterministic selection? | P2 non-answer? | P3 oracle+inputs? | P4 plant? |
|---|---|---|---|---|
| admit | No: serve falls back `bv --robot-triage` vs `br ready` order (pass 2 F2); no selection-hash comparison anywhere | Yes: BEAD_UNREADABLE / needs-spec / DEFERRED are terminal-or-retry, never PASS | No: oracle unpinned, bead row undigested | No (`ompkit-nm3sx` open) |
| build | Partly: same candidate+base reselects the same focused files by rule, but two hosts are never compared (no {1,8,32} analog) | Yes: TIMEOUT/FAILED/NOT_DONE block; deferred files must not record (0xl1a) | Partly: inputs yes, oracle no | Yes on this bead (box b rc 1 at parent) |
| review | Yes for binding, no for selection: diffSha256 byte check (ruzff `:140`) is deterministic; which reviewer runs is routing, not content | Yes: REWORK never auto-passes; rework-exhausted blocks at 3 rounds (`:4505`) | Partly: shas yes, model version no | Yes: planted box re-run by reviewer |
| driver replay | Yes: same sha replays the same boxes; reparent forces re-replay, never carries verdicts (ruzff `:133,142`) | Yes: replay-fail and replay-env deferral distinct from PASS | Partly: sha yes, tool versions no | Yes |
| land | Partly: gate selection is rule-deterministic per host, but a retried gate log reads as one verdict (eqtl3 shape 1-3) and EMPTYGREEN1 recorded judged-nothing as pass (dpw5t) | Yes: UNJUDGED / UNQUALIFIED / REFUSED / truncated-as-UNJUDGED (eqtl3c) | Yes, closest: judge sha + commit + base + declared set on every v2 row | Yes: gate tests plant-parent their scripts |
| verify | Yes: exact-export scratch clone replays fixed boxes (`verify.ts:1318`) | Yes: UNJUDGED / PENDING / ENVIRONMENT / VACUOUS_PASS can never satisfy a box (`:588`, ev `(verdict)` rows "never satisfies a box", ruzff `:128,131,145`) | Partly: landedSha + outputSha256 yes, oracle version no | Yes |
| close | N/A (no selection; joins recorded evidenceIds) | Yes: verify-fail never rebuilds the candidate; findings go to a new bead (pass 4) | Partly: evidenceId join yes, gate version no | No |
| release | No: reuse key omits engine identity + dependency root (LANDCACHE1) | Yes: UNQUALIFIED defers without rework (pux2z) | No: key incomplete by design until LANDCACHE1 lands | No (UNVERIFIED, see 5.2) |

### 5.4 Receipt design: the minimum row, and who already moves toward it

Every station's ledger row must carry: `oracle {id, version/digest}`,
`inputs {candidate/tree/base/selection digests}`, `command`, `rc`,
`outcome` (PASS/FAIL/non-answer code, never bare green), `evidence_level`
(none/shape/behavioural), `ts`, and `bead+attempt`. A fresh agent replays
with (oracle, inputs, command) and must reach (rc, outcome). The v2
fresh-gate row (`fresh-gate-ledger.py:56-73`) already carries all but oracle
version and per-tool digests; the ruzff evidence rows carry command+rc+
outputSha256+replayClass but no oracle version and no ts (pass 4
measurement gap: ledger events carry no timestamps).
Beads already moving toward it (`br search --json` in omp-kit-companion,
exit 0, 2026-12-10): EMPTYGREEN1 `ompkit-dpw5t` (in_review: evidence_level
none/shape/behavioural + refusal on selected 0); VERDICTCOMPLETE1
`ompkit-0xl1a` (in_review: producer completion token, no record without
`complete`); LANDVERDICT1 `ompkit-eqtl3` (open: last-attempt verdict,
truncation-as-UNJUDGED with exact-candidate replay receipt); CLEANCLOSE1
`ompkit-26x5d` (open: clean-close buckets incl. VACUOUS zero-match runs);
ADMITPLANT1 `ompkit-nm3sx` (open: plant-at-admit refusal); LANDLOCKSELF1
`ompkit-r8opa` (in_review) + LOCKCODE1 `ompkit-v1mz8` (in_review: tip-lock
rows naming candidate/base/elapsed_ms); QUIETGATE1 `ompkit-pux2z` (open:
UNQUALIFIED 76 for load-wave red); GATECOUNT1 `ompkit-w0zwq` (in_review:
fail counter names every failing producer). Uncovered (named, not filed per
contract): oracle version pins on reviewer/verifier rows; per-tool digest on
evidence rows; ts on ledger events; plant at close/release.

### 5.5 Worked example: a verdict that changed without its oracle catching it

Main CI's `fresh-gate affected-tests contract` job went red at `811ada2fc`
(EMPTYGREEN1 `ompkit-dpw5t`, break-glass land without review binding,
2026-12-10T01:40Z) and stayed red on 14 consecutive main commits; the
failing case is `tests/cli/fresh-gate-dispatch.test.ts` (lines 132) (verified:
the deletion-mixed case at `:121-146` asserts the refused ledger shape
`[[0, 0, 1]]` at `:133`). The station that changed was land: a publish
flowed while the review-binding half of the verdict was absent, and no
oracle on that row named the missing input -- exactly the P3 gap in 5.2/5.3.
The land verdict read GREEN-shaped (gate rc 0) over a selection that judged
the wrong thing, the EMPTYGREEN1 class: judged-nothing recorded as pass.

### 5.6 What the transparency log buys cheaply, and what is not worth copying

Cheap: an append-only verdict log keyed by bead+sha (our v2 fresh-gate rows
plus LANDTIPEVENTS1 rows already have the shape) with per-row inclusion a
third party can check without trusting the logger. That turns tonight's
hardest questions -- "did this sha ever get a verdict", "which attempt's
line won", "was anything judged at all" -- into lookups instead of
re-reads of 14 red CI runs. Not worth copying: Merkle Mountain Ranges,
signed checkpoints, consensus councils, dual engines, and foreign-witness
rechecking. Our claims are "this command passed at this revision", not
"this declaration is true in Lean's type theory" (station-alignment's
explicit non-goal); the machinery that serves the second claim costs
60-100 h and buys nothing for the first. One hash-chained JSONL per repo
plus the judge-sha discipline we already write is the whole purchase.

### Corrections to earlier sections

None structural. One precision: pass 4's census denominator (434 ledgers
with a `state` field) counts attempt outcomes, not verdict rows -- the
ruzff ledger alone carries 15 evidence rows for 4 boxes, so "evidence row"
and "ledger" are different units throughout passes 4 and 5.

Three things checked and found correct: (1) agent-reported verdicts never
satisfy a box -- ledger events say so verbatim for builder, reviewer, and
verifier (ruzff `:128,131,145`), and `boxes[]` joins only driver-replayed
evidenceIds (ruzff `:159-180`); (2) reparent replays every box at the new
candidate instead of carrying verdicts (ruzff `:133` vs `:142`, byte-identical
diff check at `:140`); (3) `verify.ts` already types the full non-answer
ladder -- UNJUDGED, PENDING, ENVIRONMENT, VACUOUS_PASS -- with "a verdict
cannot outlive incomplete execution" (`verify.ts:588`) matching
FL-INV-07's "never rendered as, cached as, or promoted" (`AGENTS.md:148`).

## 6. Resources held in bounds by code

Scope: finite resources the floor consumes -- disk, host load, lane slots,
provider spend, Board/tracker capacity. Admission *rules* (which bead may run
where) are pass 7; this pass is the *bounds* (how much may be consumed, and
what refuses when the bound is hit). Denominator for "today" numbers:
measured 2026-12-10, methods named per row.

### 6.1 The bounds table

| Resource | Budget/floor and where declared | Enforced at point of use by (file:line) | Enforced by hand today | What happened when it was not (dated) | franken_lean analog | Gap |
|---|---|---|---|---|---|---|
| Host disk floor | `sbh check --need 10G`; `~/.agents/AGENTS.md:115` (heavy waits for sbh + load under 2.5x cores) | `src/disk-stage.ts` (lines 86-107) (`DISK_HEAVY_REFUSED`/`DISK_WAVE_REFUSED`, exit 75/124/69 per `src/commands.ts` (lines 663-669)); admit gate `admit:disk` (`src/bead-pipeline.ts` (lines 928-935), default need 10 GiB at `:40`) | Chief ran the census by hand (J-2026-12-10-02); seats bypassing `heavy` rely on the AGENTS.md rule | 2026-12-10: sbh exit 1, free 13.66% (below floor); `DISK_HEAVY_REFUSED` fails local suites on disk, not code (CCCOMPACT1 comment 2026-12-10T03:08Z); measured host-disk replay class HEAVYSTATFS1 `ompkit-kcoia` (in_review) | Disk-full fault drills with an expected final state; "the process restarted" is explicitly NOT a pass (`AGENTS.md:336`) | No code stops a seat from running heavy work outside `heavy`; the rule is prose |
| ovnfs checkout store | 72 h idle cutoff; exit 3 on proven over-ceiling (scripts/ovnfs_reap.py (lines 9-26)) | Hourly launchd `ai.zeststream.ovnfs-reaper.plist` (snapshots only); supervised `ovnfs-reap-checkouts` service every 6 h; `OVNFSCAP1 ompkit-fvwfl` (BLOCKED) owns cap-at-creation | Census pass by hand: 151 -> 25 checkouts, 9.9% -> 14.0% free, bases 43.9 -> 2.9 GB (`SKILL.md:628-629`, J-2026-12-10-02) | 2026-11-27: 311 checkouts / 91 GB, 256 dirty, reaper protected all after a remount reset every `touched` (OVNFSCAP1); 2026-12-10 ~04:0x-05:08Z: census-safe pass removed `redmain-528f` (symlink-only change misread as no-change), 4 lanes failed every iteration until restart on the stable path (pass 4 corrections) | Closed dependency universe in one pin ceremony (`SUITE.lock:1-7`); five Ledger planes with separate retention (`COMPREHENSIVE_PLAN...:400`); epoch ratchet, never silent growth (`:410`) | OVNFSCAP1 BLOCKED: creation is still uncapped; a `touched`-rewriting daemon restart still blinds the idle cut |
| cc.db (ingest store) | 30-day retention horizon; 14% free-space floor before full VACUUM (CCCOMPACT1 `ompkit-1ra0d.62.4`, OPEN) | Nothing automatic today: `--compact-full` is operator-run, `--compact` daily step unwired | Operator acts: dry run 2026-12-10T05Z would delete 3,044,499 of 19,529,085 rows, `NO_VACUUM_PAGES_REUSED` (CCCOMPACT1 comment 2026-12-10T05:05Z) | 70 MiB on 11-23 (`SKILL.md:522`) -> 13.77 GB (#54228) -> 27.97 GB today (`stat`, 27,969,638,400 bytes, rc 0); no retention has ever deleted a row (freelist 0, auto_vacuum 0); growth ~0.8 GB/day, so the 30-day horizon itself holds ~24 GB | frankensqlite WAL + RaptorQ durability (`COMPREHENSIVE_PLAN...:151`); demand-node retention planes (`:400`); receipts bind fuel profiles (`:320`) | CCMAINTWIRE1 `ompkit-fu5fd` (OPEN): retention not wired to recurring maintenance; full VACUUM cannot meet its own 14% floor while cc.db holds the disk under it -- incremental_vacuum after delete is the way out (CCCOMPACT1) |
| State dir + scratch | 5 GB state-dir cap, releases keep last five plus pinned (STATERETAIN1 `ompkit-1ra0d.62`, via CCCOMPACT1 deps) | `scripts/kitlib-tmp.sh` (`kitlib_tmp` owned dirs) + `scratch release --capability` (gate contract: never `rm -rf`, never `$VAR`-built redirects); reaper excludes regenerable builds (`ovnfs_reap.py:48-52`) | Chief's after-tick shell cleanup; census archival to `refs/chief-archive/` + `~/.local/share/omp-kit/ovnfs-archive/` | 2026-12-10: `~/.local/state/omp-kit` 44.5 GB, of which cc.db 27.75 GB + spool 3.7 GB (CCCOMPACT1 comment 2026-12-10T03:08Z); scratch hazard (redirect through `jq -r .data.dir` writing `./null`) named in the gate contract, not yet observed live | Build fabric as memoized queries over content-addressed records; invalidation only on hash-changed inputs (`:402`); malformed inputs bounded, never trusted (`:408`) | No single meter pages on state-dir size before the 5 GB cap work lands (STATERETAIN1 open) |
| Host load / CPU | Load under 2.5x cores (`~/.agents/AGENTS.md:115`; `LOAD_FACTOR = 2.5`, `src/bead-pipeline.ts` (lines 41)); host-fit cap `machineBounds().concurrency(2, 8)` (`:918`) | `admissionGates`: `admit:load` defers at `load1 >= 2.5 x ncpu (`:936-940`); `admit:concurrency` defers past `PIPELINE_MAX_AGENTS` (`:924-927`); `heavy` global slots default 2 (`src/heavy.ts:85,89`), per-lane slots default 1 (`src/commands.ts:659`), runtime budget SIGTERM then SIGKILL, exit 124 (`:661,667`) | None observed: no hand load-shedding rows in the 56-row census | 13 `BLOCKED:ROLE_TIMEOUT` + 1 `admit:load` ledger rows (pass 4 census); load-wave RED judged-nothing-as-pass class QUIETGATE1 `ompkit-pux2z` (open); `sbh`-style hang guard is a measured 15 s diagnostic, not a latency budget (`src/heavy.ts:171-174`) | Cancellation storms + fault injection under asupersync lab; seed-replay of every failure (`COMPREHENSIVE_PLAN...:149`); heartbeat parity makes timeout behavior reproducible to the tick (`:324`) | No backoff/CrashLoop on repeated lane failure (pass 3 gap (a)); a deferred-then-retried gate can read as one verdict (LANDVERDICT1 `ompkit-eqtl3`) |
| Lane concurrency | `lane-cap` = 2 (file read 2026-12-10); `LANE_CAP` env, default 5 | `lane-queue.sh:9` refuses to pop while `inflight.py` count `>= ${LANE_CAP:-5}`; `inflight.py:51-64` counts only non-terminal ledgers with a live `pipeline run\|resume --bead` driver in `ps` | Chief restarts lanes by hand with the env set (P2 rows) | 2026-12-10 05:08Z: lanes restarted without `LANE_CAP` fell back to 5; COLD/HOT2 restarted with `LANE_CAP=2` at 05:10Z; CAPCOUNT1 `ompkit-jagsg` (OPEN): the cap admits 3+ runners because counting starts at the first ledger write, and driverless BUILDING ledgers hold slots (ORPHANLEDGER1) | Structured concurrency: regions with obligations and `Cx` capability contexts (`COMPREHENSIVE_PLAN...:149`); every judgment under a typed budget from the caller's `Cx` (`:314`) | Env is not persisted anywhere: every restart re-risks the silent 5; counting starts at ledger write, not spawn |
| Provider spend / quota | `lane-routes.json:31-47`: credit month/day pace (`min_day`, `month_usd`, `balance_floor_usd`); subscription `subscription_max_used_pct: 90` | `route.py:108-125` (`credit_ok`: month cap hard, daily pace, balance floor; unreadable spend refuses); `route.py:244-245` (exit 3, no fallback past a spent credit); serve `applySpendGate` (`src/bead-pipeline.ts` (lines 5252-5259): over-line sets concurrency 0, `Unreadable usage starts nothing` at `:5369`); per-role token budgets refuse `BUDGET_EXHAUSTED` (`:1575-1578`); `PARKED:budget-exhausted` (`:4634`) | Joshua's caps are a spend decision by hand (section 1 rule 3); changing caps or re-enabling a paid family never happens in the line | 2026-12-04 ~05:25Z: Codex 7-day meter hit 100%, all 12 seats stopped; chief moved 6 beads by hand because break-glass lands never touch the tracker (`SKILL.md:61`) | `DeclarationEnvelope` carries requested resources; verdicts are `Accepted`/`Rejected`/`Inconclusive{resource_reason}`/`InternalFault` (`:312`); exhaustion is a typed `Inconclusive` with the consumption profile (`:314`) | By design: the line never raises its own cap (pass 4 PARKED:budget-exhausted row); subscription pacing (`subscription_paced`) is configured but the urgent-reserve path is UNVERIFIED live |
| Board / tracker capacity | Board reads: 500 threads/channel, 500 claims/page, fail-closed past 20 pages = 10,000 live claims (`board_client.py:30-31,284-294,327`) | `boardTransient` (`src/bead-pipeline.ts` (lines 910-912)): `BOARD_UNAVAILABLE` defers (`DEFERRED`, never BLOCKED) at admit (`:1115`), reserve (`:4071,4085`), land wait (`:3401`), killed-hold release (`:4379`); strict tracker workflow has no bypass flag (`:2579-2584`); reservation TTL 3600 s frees stale holds (pass 4) | Hand `release` under the right AGENT_NAME when a run's own earlier label holds it (P6 rows: `moa7v`, `cs3pm` reservation 99247) | 2026-12-10T02:10:56Z: `cs3pm` land refused by its own run's r1 Board reservation, hand-released (pass 1 P6) | Decoder gate: `UnvalidatedExpr` with bounded lengths; no integer accepted as two semantic kinds; constructors that could violate scoping are private (`:312`) | Tracker itself has no named capacity bound (UNVERIFIED: would verify with `br` docs/source for a claim/page ceiling); foreign-hold release is still hand (pass 1 P6 gap) |

Today's floor readings (2026-12-10, all read-only): `df -k /System/Volumes/Data`
(rc 0): 87% used, 134,599,340 1K-blocks available; `sbh check --need 10G --json`:
`free_pct` 13.66, `exit_code` 1 (`disk space below threshold`); `ovnfs ls --json`
(rc 0): 17 checkouts (vs 25 at the J-2026-12-10-02 census, 9 in that census file's
header -- see Corrections); `lane-cap` reads 2; `stat` on
`~/.local/state/omp-kit/cc/cc.db` (rc 0): 27,969,638,400 bytes (~28.0 GB).

### 6.2 The controllers that keep each bound with no chief

- **Disk floor: `heavy` + `disk-stage` + admit gate.** Measures: statvfs free
  bytes/pct at the caller's cwd (`src/disk-stage.ts` (lines 86-94)) plus the sbh
  verdict as recorded-not-governing advice (`src/bead-pipeline.ts` (lines 952-957)).
  Runs: at every `heavy` invocation and every role spawn (admit gates run
  before anything killable, `:1119`). Refuses: `DISK_HEAVY_REFUSED` (heavy)
  / `DISK_WAVE_REFUSED` (waves) at stop/critical stage, or `admit:disk` /
  `admit:disk-unreadable` (defer, retryable). Beads: HEAVYSTATFS1 `ompkit-kcoia`
  (in_review, host-disk class), EMPTYGREEN1-adjacent load-wave handling
  QUIETGATE1 `ompkit-pux2z` (open). Uncovered: non-`heavy` spawns bypass the
  stage gate; the AGENTS.md sentence is the only control there.
- **Checkout store: the reaper + OVNFSCAP1.** Measures: per-checkout idle time
  (last commit, non-build writes, status mtimes) against 72 h, byte totals with
  dry-run/reference-count discipline (`ovnfs_reap.py:21-26`). Runs: hourly
  snapshots-only service; full checkouts pass every 6 h. Refuses: exit 3 on a
  proven over-ceiling store without removal progress. Beads: OVNFSCAP1
  `ompkit-fvwfl` (BLOCKED, P0: cap at creation + removal at land),
  CONVEYORSAVE1 `ompkit-ogz60` (conveyor keeps on BLOCKED),
  LANDLEAK2 `ompkit-x84ie` (refused exact-parent lands leak checkouts).
  Uncovered: creation uncapped until OVNFSCAP1 lands; `touched`-rewrite blindness
  recurs on every daemon restart.
- **Ingest store: ccretain (not yet wired).** Measures: row counts in/out of the
  30-day horizon, freelist pages, auto_vacuum mode, statvfs headroom read
  immediately before VACUUM (CCCOMPACT1 contract). Runs: `--compact-full` once
  by operator decision; `--compact` daily incremental after conversion;
  `--check-compact` read-only gate. Refuses: `COMPACT_NO_HEADROOM` (exit 7)
  below `(free - 2 x live) >= max(5 GB, 14% of volume)`; budget aborts recorded,
  never retried silently. Beads: CCCOMPACT1 `ompkit-1ra0d.62.4` (OPEN, verified
  `br show --no-db` rc 0 with full contract + fixtures),
  CCMAINTWIRE1 `ompkit-fu5fd` (OPEN, P1: wire retention to schedule),
  STATERETAIN1 `ompkit-1ra0d.62` (parent: state dir under 5 GB).
  Uncovered: everything -- retention has never run; wiring is the gap.
- **Load and slots: admit gates + heavy queue.** Measures: `loadavg()[0]`
  vs `2.5 x ncpu`, free bytes vs 10 GiB, live-driver ledger count vs
  `PIPELINE_MAX_AGENTS` (host-fit default from `machineBounds`, basis recorded
  in the ledger at `:923`). Runs: every role spawn; every `heavy` call
  (global slots 2, per-lane 1, runtime budgets per label). Refuses:
  `admit:load` / `admit:concurrency` / `admit:disk` (all `defer: true`,
  auto-resumed by `defer-retry.sh` every 300 s, terminal past
  `PIPELINE_DEFER_MAX_TICKS=120`); heavy exit 75 (deferred) / 124 (budget) /
  69 (no observer). Beads: CAPCOUNT1 `ompkit-jagsg` (honest inflight counting),
  ORPHANLEDGER1 `ompkit-6riy6` (driverless ledgers stop holding slots).
  Uncovered: spawn-to-first-ledger-write window is uncounted; no backoff on
  chronic lane failure.
- **Spend: route.py + serve spend gate.** Measures: one `omp usage --json
  --provider` read per serve tick plus `spend.py` day/month aggregates from
  session files (incremental offsets in `spend-cache.json`); cheaper-inference
  balance with a 900 s cache (`route.py:90-105`). Runs: every role pick
  (`route.py` per role per run) and every serve tick (`applySpendGate`).
  Refuses: per-spec refusal with pacing reason; exit 3 with zero allowed
  candidates and no silent fallback; over-line sets serve concurrency 0 while
  a usage drop (reset) resumes full speed. Beads: none open on pacing itself
  (route.py is stopgap until serve owns it); PARKED:budget-exhausted is
  by-design hand. Uncovered: none filed -- the spend decision staying human is
  the design (section 1 rule 3), and Joshua's 2026-12-04 meter-outage handling
  is the measured precedent.
- **Board/tracker: transient-tolerant reservations.** Measures: live-claim pages
  (500/page, fail-closed past 20 pages), thread windows, reservation ownership.
  Runs: every reserve/release/reopen call. Refuses: transient Board failures
  defer with `keepHold: true` (the hold is never released unproven); ownership
  refusals and HTTP 4xx win over transient markers immediately (`:910-912`).
  Beads: CLAIMLABEL1 `ompkit-utf9q` (CLOSED: own-label self-release proven);
  RESUMEROUTE1 `ompkit-75qvk` (refused-model resume). Uncovered: foreign-hold
  release still needs a hand under the right AGENT_NAME; no tracker-side
  capacity bound is named anywhere found.

### 6.3 The borrowed principle

franken_lean's resource law is constitutional, not advisory: every resource hook
is *counted, never semantic* -- exhaustion is a verdict about a **run**, never
about a **term**, surfacing as `KernelInconclusive`, never acceptance or
rejection (`KERNEL_CONTRACT.md:18-20`, FL-INV-07). The mechanism is total: every
judgment runs under a typed budget from the caller's `Cx` (node count, depth,
weight, reduction steps, allocation) with cooperative cancellation checkpoints,
so exhaustion is a typed `Inconclusive` carrying its consumption profile --
never a hang, a host-stack overflow, or an OS kill
(`COMPREHENSIVE_PLAN_FOR_THE_DESIGN_OF_FRANKEN_LEAN.md:314`); the heartbeat
counter, stack probe and interruption check share one hook
(`KERNEL_CONTRACT.md:328-335`); `Inconclusive` and `InternalFault` mint nothing
and promote to nothing -- never accepted, rejected, cached as a verdict, or
published (`:714-720`); the state machine's non-answer edges are terminal and
mint-nothing (`:632-637`). The floor already speaks this dialect wherever it
matters: `admit:disk` / `admit:load` / `admit:concurrency` defer instead of
failing the bead; heavy exits 75 instead of running degraded; route.py exits 3
instead of picking a spent provider; `COMPACT_NO_HEADROOM` exits 7 with the db
untouched instead of vacuuming into ENOSPC; Board transients defer with the
hold kept instead of releasing unproven. The gaps in 6.1 are all the same shape
-- a bound enforced by prose, memory, or a hand instead of a typed refusal at
the point of use -- and each names the refusal that would close it.

### Corrections to earlier sections

1. The J-2026-12-10-02 record disagrees with itself on the census outcome:
   `SKILL.md:628-629` says the first pass went 151 -> 25 checkouts, while
   `checkout-census-20261210.md:1` says "After: 9 checkouts". Both are dated
   2026-12-10. Today's `ovnfs ls --json` counts 17. Reconciliation is
   UNVERIFIED (would verify by recounting `kept` vs `REMOVED` outcomes in the
   census file and re-reading the daemon list at one timestamp).
2. Pass 1 P9's "census-safe pass REMOVED redmain-528f" and pass 4's correction
   stand unchanged; this pass adds the mechanism note: the reaper's
   symlink/directory blind spot (removed checkouts whose only change is a
   symlink, per `SKILL.md:621-624`) is a recurring over-ceiling-misshape risk,
   owned by no open bead found (UNVERIFIED: would verify with
   `br search symlink reaper` on full text).

Three things checked and found correct: (1) the spend gate refuses before any
spend -- `route.py:244-245` exits 3 with reasons logged to `route-log.jsonl`
and no fallback past a spent credit, and serve starts nothing on unreadable
usage (`src/bead-pipeline.ts` (lines 5369)); (2) the lane cap counts only live work --
`inflight.py:51-64` requires a non-terminal ledger *and* a matching driver in
`ps`, so the 119 blocked + 11 deferred ledgers in chief-171 hold no slots
(the OVERLAPLIVE1 comment at `:36-44` is the same live-hold principle for
paths); (3) `Inconclusive`-shaped outcomes never satisfy a box on our floor
either -- verify's UNJUDGED/PENDING/ENVIRONMENT ladder (pass 5.2) matches
FL-INV-07's "never rendered as, cached as, or promoted"
(`KERNEL_CONTRACT.md:714-720`, `AGENTS.md:148`).

Late measurement (background `du`, timed out at 300 s, partial): `~/.local/state/omp-kit` weighed 49 GB (vs 44.5 GB in the 2026-12-10T03:08Z bead comment -- growth, not a correction); the ovnfs checkout `cfs-books-plan` weighed 30 GB, the largest single checkout weighed this pass. The `du` run never finished the checkout sweep, so per-checkout denominators beyond these two are UNVERIFIED (would verify with `ovnfs` daemon size accounting, not another full-tree `du`).

## 7. Admission: a bead is right before it is built

Scope: plan-space buildability gates (creation refusals, lint, replayability,
paths, control/planted, plan gate). Selection was pass 2, evidence pass 5, end
states pass 4. franken_lean paths are relative to the franken_lean repository
root; ours to this repository's root.

### 7.1 How franken_lean makes work right before it starts

- **Inventories before code.** `contracts/CONTRACT_INVENTORY_V1.txt:1-26` declares
  schema, extractor versions, hash framing, row order, and the publication rule
  (candidate file, atomic rename, explicit promotion, `:16-18`).
  `contracts/CONTRACT_HANDOFF.txt:1-27` binds definition, inventory, suite-lock
  and policy roots to digests across 17 rows in 4 domains;
  `contracts/PUBLIC_SURFACE_CONTRACT.md:1-48` joins 1010 rows and excludes
  host/PID/timing facts from semantic roots (`:45-48`). Work starts from a
  joined, hash-pinned inventory -- never from prose about the tree.
- **A capsule per work item before nomination.**
  `AGENT_FRONTIER_PROTOCOL.md:47-105` fixes the minimal schema every `in_progress`
  code bead must carry: bead, state, owner, lease timestamp, branch/commit/tree
  anchor with tracked blob hashes, frontier (artifact, pipeline, last proven,
  first failure, failure class, actual vs expected fingerprint), hypothesis with
  protected surfaces, last green with receipts, negative evidence with required
  differentiators, exact next command, and closure criteria with still-missing
  evidence. Section 12 (`:389-401`) lists twelve guards that fail locally and in
  CI -- unparseable capsule, anchor missing blob hashes, closure with non-empty
  still-missing, repeated hypothesis without a differentiator, overlapping
  leases, evidence pointing at a different tree -- read-only, typed, never
  mutating. Section 10.4 (`:334-351`) is the implemented read-only selection
  contract: exit 0 nominated, 2 refused, 3 none-survived; ownership is a hard
  filter, not a score; outputs carry `read_only: true, live_state_verified:
  false` and must never collapse to one green bit.
- **Wording policed against evidence.** Plan B8 (`COMPREHENSIVE_PLAN...:50` and
  `:538`) plus `README.md:42`, `AGENTS.md:76` require documentation CI to reject
  wording stronger than the claim matrix permits; `IMPLEMENTATION_STATUS.md:12-21`
  fixes the evidence vocabulary (landed / model-verified / artifact-bound /
  observed / target) so "a test exists" can never promote a row to verified.

### 7.2 The gates in order, and what each can see

1. **Plan-space convergence (advisory).** `plan-space-convergence`
   (`~/.claude/skills/plan-space-convergence/SKILL.md:1-41`): non-trivial beads
   (Tier 3, multi-file, audit/refactor/investigate, option docs) get a plan pass,
   a different-model review, file:line ground truth, and graded drafts before
   `br create`. The convergence scorer (`:67-76`) is report-only by design.
   `omp-kit planning score` is the same posture in-kit: it prints `FAIL (25)`
   with `Planning score is diagnostic only; it cannot admit a plan`
   (observed rc 1, 2026-12-10). Neither can refuse a bead.
2. **Creation refusals (`scripts/br_create_guard_core.py`, via
   `br-create-guard.py` + `br-create-lint.py`).** Refuse: empty title, bulk
   `--file` (`:143-151`); near-duplicate open titles (3 shared tokens, sim >=
   0.30, `:317-330`); P0-budget displacement, sweep paging (`:447-472`); any
   failing LINTGATE1 check (`LINT_REFUSED`, exit 4). Fail open: broken probe
   exits 3 (`br-create-lint.py:51-61`) and the write proceeds with a warning.
3. **Per-bead lint (`scripts/bead_lint.py`).** `GATE_CHECKS` (`:767-773`); the
   create/update paths add `r-verify-replayable` (`:282-330`), `p-prior-art`
   (`:1063-1094`), `p-pitfalls` (`:963-1061`), and release-goal checks
   (`:940-960`). Also runs at `--bead` and over stdin (`--admission-stdin`);
   there is **no** whole-tracker `--repo . --json` mode (prints usage, exit 2).
4. **Update path (`scripts/br-update-lint.py`).** Content edits re-run the
   subset; shrinking failure sets pass (repair admission); `--claim` /
   `--status in_review` refused (exit 4) unless verify can replay the
   acceptance; ACPHASE1 refuses in_review past cutover unless every
   [build]/[landed] item is ticked.
5. **Conveyor admission (`src/bead-pipeline.ts`, lines 2463-2485, `admissibility`)**
   over `parseAcceptanceBoxes` (`:2174-2198`) + `parseLiveBoxes`
   (`:2205-2221`), both in verify's grammar: any unreplayable box, zero
   boxes, live-without-command, missing `control:` role, missing `planted:`
   role, or boxes naming files the declared paths miss and the parent lacks
   (`newPaths`, ADMITDEFECT1, `:2480-2483`). First failure ends the run
   `BLOCKED:needs-spec` with zero role spawns (`:4308-4320`).
6. **Two read-only oracles.** `scripts/bead-oracle.py` (lines 1-40) decides three
   facts per open/in_review bead without running anything: NO_BOXES,
   NO_EXPECT, PATH_ABSENT (plus LANDED_UNKNOWN for in_review); exit 1 on any
   failure. `scripts/box-lint.ts --admission` (`:119-130 `notAdmissible`)
   runs the conveyor's own parser and refuses, per new box: no-command,
   unsupported-phase, arrow-before-command, command-not-followed-by-expected,
   unsourced-expectation (MINDS1-S1: a literal prints/contains box cites
   `; src <path>:<line>`, `:82-97`), host-load busy loops (`:99-117`), and
   the whole-acceptance not-admissible verdict.

### 7.3 Measured today (read-only, 2026-12-10)

- **Backlog lint over 926 open beads** (`br list --status open`, no flush):
  b-what-why-acc 331, d-negative-specimen 145, l-ac-phase 29,
  elapsed-time-mix 6, h-placeholders 2, p-pitfalls 1. `p-prior-art` is **not**
  in `lint_bead_failures` (`bead_lint.py:1116-1132` omits it); scored directly,
  545/926 open beads lack a GOAL/NATIVE/EXISTING/DECISION/BEST line. Backlog
  reports understate what creation would refuse.
- **Oracle census: 974 beads, 2433 boxes, 2 failing, both NO_EXPECT**
  (`bead-oracle.py --repo . --json`, rc 1): `ompkit-k6vl2` (open),
  `ompkit-x84ie` (in_review). Narrow by design -- blind to passing-at-parent
  controls and unjudgeable prose commands.
- **Box-lint admission sample: 60 open beads with a `paths:` line**
  (stdin to `bun scripts/box-lint.ts --admission`, rc 0): **25 refused** --
  command-not-followed-by-expected 28, not-admissible 5, unsupported-phase 2,
  unsourced-expectation 2, arrow-before-command 1. Creation never runs this parser.
- **538/926 open beads carry no `paths:` line.** Without declared paths the
  feed has nothing to disjoint on (pass 2 F5); `newPaths` still fires at admit,
  but only after the bead waited in `ready`.

### 7.4 Defect table: where each class is caught vs where it should be

Counts reuse pass 4's denominator (434 ledgers with a `state` field) unless a
fresh denominator is named.

| Defect class | How often | Caught today | Should be caught | Catching gate (existing `file:line` or GAP) | franken_lean analog |
|---|---|---|---|---|---|
| Unreplayable box (prose backticks, missing `-> expected`, bad phase) | 25/60 sampled paths-carrying beads refused; 2/974 oracle NO_EXPECT | admission (`BLOCKED:needs-spec`) | creation | EXISTS: `r-verify-replayable` in `lint_prospective` (`bead_lint.py:282-330`); specimen `qq3ug`: prose `` `AGENT_NAME` `` spans made `commandOf` take prose (conveyor comment 2026-12-10T05:08:29Z), fixed by hand 05:12Z, box-lint then 3/3 replayable | Capsule closure rule: closure with non-empty still-missing is refused (`AGENT_FRONTIER_PROTOCOL.md:393`); claim matrix freshness (`IMPLEMENTATION_STATUS.md:12-21`) |
| No control / no planted box | 19/434 `BLOCKED:needs-spec` (pass 4.1); live case `ompkit-1ra0d.62.2` refused for `no planted box`, zero roles spawned | admission | creation | GAP: `GATE_CHECKS` (`bead_lint.py:767-773`) has no control/planted check; `admissibility` (`src/bead-pipeline.ts` (lines 2471-2476)) is the only owner, and it runs at admit, not create | Hypothesis + protected surfaces are capsule-mandatory fields (`:71-78`); guard refuses promotion without them |
| Control that cannot fail (passes at parent) | 1 measured specimen + 5/434 `BLOCKED:proof-gates` (CONTROL 2, PLANTED 3) | build/review (red-green proof) + hand STOP | admission | EXISTS as intent: ADMITPLANT1 `ompkit-nm3sx` (OPEN, refuse cannot-fail at admit); specimen `ogz60`: box [a] grepped a live ledger (`-> rc 0`, true at every parent), driver refused attempt 2 `CONTROL_PASSES_AT_PARENT`, hand SIGTERM to the HOT2 run (bead comment 2026-12-10T01:27Z) | Negative evidence requires a differentiator (`:86-94`); guard: evidence claims pointing at a different tree fail (`:399`) |
| Control outside the repo | count UNVERIFIED (would verify by grepping control commands for non-repo paths) | build/review | creation | EXISTS as intent: CONTROLREPO1 `ompkit-e7l7w` (in_review, refuse at creation/admission); no landed code found | Same guard (`:399`); authority-states in the inventory (`CONTRACT_INVENTORY_V1.txt:15`) |
| Candidate escapes declared paths | 22/434 `BLOCKED:CANDIDATE_ESCAPES_PATHS` (pass 4.1) | build | creation (paths completeness) or admission | HALF: `newPaths` (`src/bead-pipeline.ts` (lines 2480-2483)) catches box-named-but-undeclared files at admit; GAP: nothing checks the `paths:` line covers the work surface, and 538/926 open beads have no `paths:` line at all | Anchor `tracked_blobs` + overlap map (docs/AGENT_HANDOFF.md (lines 27-29); protocol `:249-259` semantic-seam ownership) |
| Hostile-to-gate command shape (pysafe literal-argv) | 1 measured specimen (`wz6fu` builder result: `fixed mktime`, `pysafe justification added`, chief-171 `ompkit-wz6fu.builder.result.json`) | build/land gate, hand re-spec (P5 row 2026-12-10T02:29Z) | creation/admission | GAP: `bead_lint.py` has no pysafe rule (only a code comment at `:92`); the staged-pysafe gate (`check-staged-pysafe.sh`) fires two stations later | Policy-schema join refuses mismatched rows (`CONTRACT_INVENTORY_V1.txt:14` `policy-join exact-bijection`) |
| Missing WHAT/WHY/acceptance (b) | 331/926 open | creation (refused) | creation -- correct today | EXISTS: `check_b` (`bead_lint.py:119-143`) in `GATE_CHECKS`; backlog predates the gate | Capsule one-page order: acceptance + anchor first (`AGENT_FRONTIER_PROTOCOL.md:311-319`) |
| Missing negative specimen (d) | 145/926 open | creation (refused) | creation -- correct today | EXISTS: `check_d` (`:145-152`) in `GATE_CHECKS` | First-failure + failure-class are capsule-mandatory (`:62-70`) |
| Missing prior-art block (p) | 545/926 open | creation/claim only | creation -- half-correct | HALF: `priorart_failure` (`:1085-1094`, template `:1067-1071`) runs at create/claim but not in `lint_bead_failures`, so backlog reports hide it | Adopt-or-extend is the capsule's `frontier` + `hypothesis` (`:62-79`); look-before-you-build |
| Unbuildable-as-specified (3 rounds spent) | 23/434 `BLOCKED:rework-exhausted` (pass 4.1) | build (round 3) + hand split | plan space (split before dispatch) | GAP: rule lives in code (`src/bead-pipeline.ts` (lines 4505)) with no owning bead and no convergence check; `planning score` cannot admit or refuse | Decision plane: advance / split / defer / revert / close (`AGENT_FRONTIER_PROTOCOL.md:35`); convergence criteria before dispatch (skill `:41`) |

### 7.5 The `admissible at creation` contract

A lane must never receive a bead that fails any of these; each line names
whether creation, admission, or nobody enforces it today:

1. Non-empty title, not a near-duplicate -- CREATION (`br_create_guard_core.py:143-151,317-330`).
2. WHAT + WHY + one checkbox item -- CREATION (`check_b`).
3. One negative specimen -- CREATION (`check_d`).
4. No placeholders, no elapsed-time acceptance -- CREATION (`check_h`, elapsed-time-mix).
5. Every [build]/[landed] item phase-tagged (post-cutover) -- CREATION (`l-ac-phase`).
6. Every non-[v] box replayable, new boxes strictly -- CREATION for creates, else ADMISSION (`replayable_claim_refusal`, `admissibility`).
7. GOAL/NATIVE/EXISTING/DECISION/BEST lines -- CREATION/CLAIM only, invisible to backlog reports -- half-enforced.
8. Pitfalls section or `omp-kit-brief:` digest (build beads, post-2026-11-05) -- CREATION.
9. `control:` and `planted:` roles present -- ADMISSION ONLY; GAP at creation.
10. Control red at parent (ADMITPLANT1 `ompkit-nm3sx` OPEN); outside-repo controls refused (CONTROLREPO1 `ompkit-e7l7w` in_review) -- ADMISSION ONLY as intent; GAP at creation.
11. Judged outcomes only; literal expectations cite `; src <path>:<line>` -- ADMISSION ONLY; GAP at creation.
12. `paths:` cover every file the boxes create -- ADMISSION ONLY (`newPaths`); GAP at creation (538/926 declare none).

Owning open beads: ADMITPLANT1 `ompkit-nm3sx` (9, 10), CONTROLREPO1
`ompkit-e7l7w` (10, in_review), BOXLINTADMIT1 `ompkit-91owl` (6, 11, blocked),
GATEPREVIEW1 `ompkit-92dci` (gate timing, blocked), FEEDASSIGNED1
`ompkit-xh1js` (assignee half of the admit screen). Uncovered (named, not
filed per contract): control/planted presence at creation, paths completeness
at creation, pysafe command shape at creation/admission, rework-exhaustion
split at plan space, whole-tracker lint mode.

### 7.6 Why plan space is cheaper, in our own numbers

A spec defect caught at admit costs one `br list` plus a subprocess or two --
no model call, no checkout, no lane slot. `ompkit-1ra0d.62.2` (chief-171
needs-spec) shows the shape: all roles PENDING, `tokensTotal: null`, four
events, dead in one admit check. The same defect caught at build/review/land
costs role round-trips: specimen CLOSED run `ompkit-ruzff` (chief-171,
2026-12-10T04:21:45Z) burned **12,262,111 tokens** (builder 7,727,775 +
reviewer 3,114,826 + verifier 1,419,510), the land gate alone taking
`qualifyMs: 927271` (~15 min). Against pass 4's 434-attempt census, 19
needs-spec ends are the cheap kind (~0 tokens); the 22
`CANDIDATE_ESCAPES_PATHS` plus 23 `rework-exhausted` ends (45/434, 10.4%)
each paid at least one full builder round-trip -- a rework-exhausted bead paid
three -- before a planner re-spec and `--new-attempt` requeue, while holding
its paths and, on repeat classes, stopping its lane (pass 4.2). Per-role wall
time is UNVERIFIED (ledger events carry no timestamps -- FLOORMETRICS1
`ompkit-pb8jl`); tokens are the measured currency, and the ratio against a
null-token admit refusal is effectively infinite. That is the 25x plan-space
claim (plan-space-convergence `SKILL.md:3`) with our own receipts: every 7.5
item still ADMISSION ONLY or GAP is a defect class we discover with model
calls instead of string comparisons.

### Corrections to earlier sections

Two precision notes on earlier passes: (1) pass 1 P5 cites `bead-oracle.py` as
the admit half-owner, but the oracle decides only NO_BOXES/NO_EXPECT/PATH_ABSENT
(+ LANDED_UNKNOWN) -- control/planted presence and unjudgeable prose are its
blind spots (7.4 rows 2-3). (2) Pass 4's 19/434 needs-spec count stands (all
run dirs; chief-171 alone holds 15, recounted 2026-12-10).

Three things checked and found correct: (1) `br create` without a title or as
bulk `--file` is refused before any lint runs
(`br_create_guard_core.py:143-151`); (2) a claim or in_review move on an
unreplayable acceptance is refused (`replayable_claim_refusal`,
`bead_lint.py:303-321`) -- legacy text migrates at claim, exactly as
J-2026-10-29-22 specified; (3) `omp-kit planning score` cannot admit anything
(observed `Planning score is diagnostic only; it cannot admit a plan`,
rc 1) -- the plan gate stays advisory until a convergence check owns refusal.

## 8. The floor that runs itself: paths, controllers, and the order to build them

Scope: synthesis of passes 1-7. No new mechanism; every row points at the
section that proved it. Claim rule from the contract holds: file:line, section
reference, or bead id with status verified `br show <id> --no-db --json` in
omp-kit-companion on 2026-12-10; otherwise UNVERIFIED.

### 8.1 Path state machines -- no merge, no split

Sections 2-7 tested section 1's cut and kept it: each path has a distinct
trigger, a distinct owner, and a distinct non-answer. The only re-cut proposed
anywhere is inside P5 (plan-space split before dispatch, section 7.4 row 10),
which is a new gate, not a new path. A path counts hands-off only when every
column after `trigger` is shipped code. None of the nine is hands-off today.

| Path | Trigger | Controller (target code) | Liveness probe | Verdict oracle | Non-answer outcome | Next action on failure | Hand step today (section 1) | Controller status |
|---|---|---|---|---|---|---|---|---|
| P1 FEED | Lane empty, or lane skipped admissible beads | `pipeline serve --once` per tick: list, filter, order, screen, claim (section 2.2) | Tick ran; `--plan` prints the pick with numbers (SERVEPLAN1) | Per-bead `needs_spec` reason; countermeasure CLOSED read at release | Refuse-to-queue: unreadable usage, andon present, seat-held, port/direct-build | Page with the refusal class; file as serve gap | Append queue file after hand s8 screen | SERVEON1 `ompkit-fzkta` open, SERVELABEL1 `ompkit-5ff7m` open, SERVEPLAN1 `ompkit-oglsk` open, FEEDASSIGNED1 `ompkit-xh1js` open, CAPCOUNT1 `ompkit-jagsg` open |
| P2 RESTART | Dead driver, silent lane, deleted-checkout exec | launchd `pipeline-serve` as sole lane owner; reclaim + scoreboard in-tick (section 3.2) | Entrypoint resolves; heartbeat mtime < 30 min; claimed run has a live driver (LANESTALE1) | pid + process-start-time proof of death (ORPHANLEDGER1) | DEFERRED resumable (KILLEDRESUME1); terminal stays terminal | Reclaim dead-driver ledger next tick; page only on entrypoint refusal | `pipeline resume` / rebuild lane layer by hand | ORPHANLEDGER1 `ompkit-6riy6` open, KILLEDRESUME1 `ompkit-jlog8` open, RESUMEROUTE1 `ompkit-75qvk` open, LANESTALE1 `ompkit-wz6fu` in_progress |
| P3 STOP | Spec defect every rebuild re-hits (second writer, parent-true control) | GAP: none. Andon stops the lane, not the run (section 1 P3; `pipe-run-thr.sh:152`) | n/a (no controller) | GapGrill / second-writer evidence, by hand | Terminal BLOCKED:* + own-lane andon | Hand SIGTERM to the exact pid, archive attempt, park with comment | SIGTERM exact pid (never pattern-kill, rule 1) | GAP -- verified: `br search stop` names no doomed-run bead |
| P4 RESET | Orphan BUILDING ledger; poisoned DEFERRED wave before resume | `attempt-reset.py` (orphan only) + resume re-resolution (section 3.2.3) | ps-check refuses live drivers before archiving | Ledger state string; `MOVED:chief-*` stubs excluded from verdicts (section 4.1) | DEFERRED auto-retried by defer-retry every 300 s | Archive heads to `refs/chief-archive/`, requeue; bulk DEFERRED containment is hand triage | `attempt-reset.py <bead> <RD>` | RESUMEROUTE1 `ompkit-75qvk` open; bulk-DEFERRED retirement GAP (section 1 P4) |
| P5 RE-SPEC | Admit/refusal class: fragment, ESCAPES_PATHS, parent-true control, staged pysafe | `admissibility` + `bead_lint.py` + creation guards, moved to creation (section 7.2/7.5) | Lint exit codes at create/update/claim; oracle census over 974 beads (section 7.3) | `bead-oracle.py` + `box-lint --admission` per new box | BLOCKED:needs-spec, zero role spawns | Planner re-spec boxes/paths, archive attempt, requeue | `br update` paths/boxes/depends + archive + requeue | ADMITPLANT1 `ompkit-nm3sx` open, CONTROLREPO1 `ompkit-e7l7w` in_review, BOXLINTADMIT1 `ompkit-91owl` blocked, GATEPREVIEW1 `ompkit-92dci` blocked; PATHSEXTEND1 id UNVERIFIED, no bead found |
| P6 RELEASE | Run blocked by its own earlier label or a Board reservation | `releaseReservation` as the recorded holder; TTL 3600 s frees stale holds (section 6.2) | Claim/release events in ledger; "claim kept" on foreign holds (`src/bead-pipeline.ts` (lines 3806-3830)) | Reservation {paths, holder} record (`:176-181`) | DEFERRED:reservation retries; BLOCKED parks | Own-label: release-then-reserve in-tick; foreign-hold: hand release under holder name | `omp-kit release` under holding AGENT_NAME | CLAIMLABEL1 `ompkit-utf9q` CLOSED (own-label half shipped); foreign-hold release GAP |
| P7 ANDON | Any BLOCKED:*/PARKED:* end (except awaiting-install); repeat class | `andon.py` stop/release/status + kit-native `pipeline andon` (section 4.2) | `andon/<LANE>` file presence gates every start (`pipe-run-thr.sh:19-21`) | Countermeasure bead CLOSED **and** the installed release contains it (section 4.2) | DEFERRED never stops; awaiting-install never stops | First failure: own lane stops, countermeasure to lane front; repeat: ALL stops, cap drops one step | `andon.py release` with hand-typed cause/containment/countermeasure | FLOORANDON1 `ompkit-q99zz` open, LANEIDLEHOLD `ompkit-dzlys` open |
| P8 HAND-LAND | Approved in-flight hand candidate | None by design: break-glass stays a hand act with named approver (section 1 rules 2/8) | n/a | Non-author verify at the exact revision (AGENTS.md rule 2) | Refuse without approver + logged reason | Stay parked; never auto-land | `ovnfs land` / land-loop of reviewed sha | By design; kit path CONVEYORLAND1 `ompkit-301x4` open |
| P9 INFRA | Stopgap bug; route config or lane layer drift | Lane layer in git + caps + conveyor-save (sections 3.2.1, 6.2) | Serve-tick entrypoint check: refuse before pop (GAP, section 3.2) | n/a (infra, not verdicts) | Refuse-before-pop; CrashLoop backoff (GAP) | Rebuild from git, restart on the stable path | Stopgap edit + hand restart | LANEHOME1 `ompkit-gewk0` open, OVNFSCAP1 `ompkit-fvwfl` blocked, CONVEYORSAVE1 `ompkit-ogz60` in_progress |

### 8.2 Who presses the button

Target column contains no chief step. Person appears only where an
`~/.agents/AGENTS.md` hard stop or a money decision requires it, cited.

| Action | Today (evidence) | Target |
|---|---|---|
| Start a lane | Chief: hand-built lane layer + o2ctl services, rebuilt 2026-12-10T00:5xZ (s1 P2) | launchd `pipeline-serve` tick converges declared lanes (SERVEON1 `ompkit-fzkta` open) |
| Stop a lane | Chief: andon.py stop by hand (s1 P7, 4 rows) | `pipeline andon stop` file gate, self-released by tick (FLOORANDON1 `ompkit-q99zz` open) |
| Restart a lane | Chief: `pipeline resume` / full rebuild after pkill (s1 P2, 6 rows) | Tick reclaim by pid + start-time proof (ORPHANLEDGER1 `ompkit-6riy6` open) + stale scoreboard (LANESTALE1 `ompkit-wz6fu` in_progress) |
| Feed a bead | Chief: s8 screen + queue-file append (s1 P1, 6 rows) | Serve tick list/filter/order/screen/claim (SERVEON1, SERVELABEL1, SERVEPLAN1, FEEDASSIGNED1, all open) |
| Re-spec a bead | Chief: `br update` + archive + requeue (s1 P5, 26 rows) | Planner-seat agent re-spec, code-routed by admit refusal (ADMITPLANT1, CONTROLREPO1, BOXLINTADMIT1, GATEPREVIEW1); never the chief |
| Reset a failed attempt | Chief: `attempt-reset.py` (s1 P4, 2 rows) | Tick: signalled runs record resumable DEFERRED (KILLEDRESUME1 `ompkit-jlog8` open), resume re-resolves models (RESUMEROUTE1 `ompkit-75qvk` open) |
| Release a hold | Chief: release under holder AGENT_NAME (s1 P6, 4 rows) | Code release-then-reserve as recorded holder (CLAIMLABEL1 CLOSED ships the own-label half); foreign-hold GAP, section 8.4 row 6 |
| Release an andon | Chief: hand-typed cause/containment/countermeasure (s1 P7) | Tick self-release on countermeasure CLOSED + installed (FLOORANDON1); money/break-glass never self-release (s1 rules 3/8) |
| Reclaim disk | Chief: hand census + assisted reaper (J-2026-12-10-02) | Reaper + cap-at-creation + retention schedule (OVNFSCAP1 blocked, CCCOMPACT1 `ompkit-1ra0d.62.4` open, CCMAINTWIRE1 `ompkit-fu5fd` open, REAPCENSUS1 `ompkit-xzgc1` open) |
| Raise the cap | Joshua: spend decision by hand (s1 rule 3) | Joshua -- hard stop "money" (`~/.agents/AGENTS.md`), never the line |
| Change a model route | Chief: hand re-route on refusal (s4 PARKED:provider-refusal) | Code at resume (RESUMEROUTE1); re-enabling a paid family stays Joshua (money hard stop) |
| Land | Chief break-glass with approver (s1 P8, 2 rows) | Conveyor `omp-kit land --exact-parent` (CONVEYORLAND1 `ompkit-301x4` open); break-glass stays named-approver hand (AGENTS.md rule 2) |
| Release / install | Chief tracks `waits-install.txt` by hand (s4 PARKED:awaiting-install) | Installed-release signal resumes parked beads in-tick (s4.2); the install/enable act stays an operator act (SERVEON1) |
| Close | Code already: ledger CLOSED, never retried/resumed (s4.1) | Code; buckets harden in CLEANCLOSE1 `ompkit-26x5d` open |

### 8.3 The ordered bead list

Waves run in order; inside a wave, order is most hand steps unblocked first.
Two evidence-based adjustments to the mission's wave plan: (a) oracle
hardening (EMPTYGREEN1, VERDICTCOMPLETE1, LANDVERDICT1) moves up into wave 2,
because andon self-release reads CLOSED and section 5.5 measured a CLOSED-shaped
verdict over judged-nothing -- self-release on untrusted CLOSED replays the
incident; (b) by raw hand-row count wave 3 (admission, 26/56 rows, ~0 tokens vs
12.26M per CLOSED run, section 7.6) would lead -- if the objective is token
savings rather than autonomy, run wave 3 first. The order below optimizes for
autonomy: the loop must exist before it can be trusted, and be trusted before
it is fed perfect work.

- **Wave 0 -- install what landed, green main first.** Install SERVEON1's named
  prerequisites (listed in `ompkit-fzkta` description; statuses UNVERIFIED here,
  verify before install), then the separate enable act. Main CI must be green
  first: the fresh-gate contract job went red at `811ada2fc` and stayed red
  over 14 commits (section 5.5); installing the conveyor onto a red main
  teaches the line that red is normal. Already landed: CLAIMLABEL1 `ompkit-utf9q`
  CLOSED, HEAVYSTATFS1 `ompkit-kcoia` CLOSED (correction: sections 4/6 said
  in_review), NAMEKILL1 `ompkit-dlj7z` CLOSED.
- **Wave 1 -- the serve tick (unblocks P1's 6 feed rows + the P6 halves).**
  FEEDASSIGNED1 `ompkit-xh1js` open (assignee filter; without it serve feeds
  beads admission will refuse) -> SERVEPLAN1 `ompkit-oglsk` open (unlock order;
  serve starts `fl9ry` before `f5b7j` today, section 2.1) -> SERVELABEL1
  `ompkit-5ff7m` open (tracker as queue; retires five hand-edited queue files)
  -> CAPCOUNT1 `ompkit-jagsg` open (honest inflight; cap admits 3+ today) ->
  LANEHOME1 `ompkit-gewk0` open (lane layer in git; the 12-10 outage root cause)
  -> LANESTALE1 `ompkit-wz6fu` in_progress (liveness probe; 31 h silent lanes).
  SERVEON1 `ompkit-fzkta` open enables the tick once wave 0 is installed.
- **Wave 2 -- redelivery + andon self-release + oracle hardening (unblocks P2's
  6, P4's 2, P7's 4 rows).** ORPHANLEDGER1 `ompkit-6riy6` open ->
  KILLEDRESUME1 `ompkit-jlog8` open -> RESUMEROUTE1 `ompkit-75qvk` open ->
  LANEIDLEHOLD `ompkit-dzlys` open (REMOTE held a bead 3 h 42 m) ->
  FLOORANDON1 `ompkit-q99zz` open (self-release; adjacent FLOORANDON1a
  `ompkit-pyvf9` open, not named in sections 1-7) -> EMPTYGREEN1 `ompkit-dpw5t`
  in_review -> VERDICTCOMPLETE1 `ompkit-0xl1a` in_review -> LANDVERDICT1
  `ompkit-eqtl3` open. Oracle remainder (same wave, after the three):
  LANDTIPEVENTS1 `ompkit-r8opa` in_review, LOCKCODE1 `ompkit-v1mz8`
  in_review, GATECOUNT1 `ompkit-w0zwq` in_review, LANDCACHE1 `ompkit-spegq`
  in_review (correction: section 5.2 listed LANDCACHE1 as uncovered; the bead
  exists), QUIETGATE1 `ompkit-pux2z` open, SUITELEASE1 `ompkit-2tpol` open,
  ROLEDIAG1 `ompkit-2dqpi` open, FLOORMETRICS1 `ompkit-pb8jl` open.
- **Wave 3 -- admission at creation (unblocks P5's 26 rows, the largest class).**
  ADMITPLANT1 `ompkit-nm3sx` open -> CONTROLREPO1 `ompkit-e7l7w` in_review ->
  BOXLINTADMIT1 `ompkit-91owl` blocked -> GATEPREVIEW1 `ompkit-92dci` blocked
  (both blocked: unblock first). Review-bind gap narrowed by discovery:
  LANDREVIEWBIND1 `ompkit-1ra0d.218.3` in_review covers section 4.1's "no open
  bead named" for review-side rework.
- **Wave 4 -- resources (bounds the floor so the loop cannot eat the host).**
  OVNFSCAP1 `ompkit-fvwfl` blocked (unblock first; adjacent CLOSEOUT1
  `ompkit-fvwfl.1` open) -> LANDLEAK2 `ompkit-x84ie` in_review ->
  CONVEYORSAVE1 `ompkit-ogz60` in_progress -> CCCOMPACT1 `ompkit-1ra0d.62.4`
  open -> CCMAINTWIRE1 `ompkit-fu5fd` open -> STATERETAIN1 `ompkit-1ra0d.62`
  open -> REAPCENSUS1 `ompkit-xzgc1` open. SERVEMULTI1 `ompkit-t6pp2`
  deferred: explicitly not needed for one floor.

### 8.4 Gaps with no bead (de-duplicated; do not file)

1. P3 STOP controller: no code stops a doomed run and archives its attempt (s1; `br search stop` names no owner).
2. P4 bulk containment: retiring poisoned DEFERRED ledgers before a resume wave (s1, s3.2.3).
3. ESCAPES_PATHS repeat policy: `--new-attempt` once, then re-spec -- no bead (s4.1; search names no owner; `ompkit-3wi2w` checked: DCGCHECKOUT1, not this).
4. Rework-exhausted filing: rule lives at `src/bead-pipeline.ts` (lines 4505), no owning bead (s4.1, s7.4; `ompkit-5kon1` checked: WIPLIMIT1, not this).
5. Verify-* findings routing: verify-fail never rebuilds; findings-bead filing is hand (s4.1).
6. Foreign-hold release: a run held by another seat's reservation (s1 P6, s4.1, s6.2; `ompkit-162go` checked: REWORKCLAIM1, the specimen, not the fix).
7. Awaiting-install reader: no script reads `waits-install.txt` (s4.1; search names no owner).
8. Proof-gate owner: CONTROL/PLANTED misses go to GapGrill with no single bead (s4.1).
9. Admit checkout/load retry cap (s4.1).
10. CrashLoop backoff on repeated lane failure (s3.2; `br search backoff` names no lane owner).
11. Drain deadline + drained-bead disposition (s3.2; `ompkit-qb9sk` checked: VERDICTLEAK1, not this).
12. Serve-tick entrypoint readiness: refuse-before-pop in serve itself (s3.2).
13. Pause-label filter: Joshua-held/paused classes have no code reader (s2.3; FEEDASSIGNED1 covers assignee only).
14. Oracle version pins on reviewer/verifier rows (s5.2/5.3).
15. Per-tool digest on evidence rows (s5.2/5.3).
16. Plant at close and at release (s5.2/5.3; `br search "plant at close"` empty).
17. Non-`heavy` spawns bypass the disk stage gate (s6.2; AGENTS.md sentence is the only control).
18. Tracker-side capacity bound: no named limit on live claims/threads (s6.2).
19. Spawn-to-first-ledger-write window uncounted in the cap (s6.2; CAPCOUNT1 starts at first write).
20. Control/planted presence at creation (s7.5 item 9; ADMITPLANT1 owns admit only).
21. Paths completeness at creation; 538/926 open beads declare no `paths:` (s7.3, s7.5 item 12; search empty).
22. Pysafe command shape at creation/admission; only a code comment at `bead_lint.py:92` (s7.4).
23. Rework-exhaustion split at plan space; `planning score` cannot refuse (s7.2 item 1, s7.4).
24. Whole-tracker lint mode: no `--repo . --json` (`bead_lint.py` prints usage, exit 2, s7.2 item 3).
25. Prior-art invisible to backlog reports: `bead_lint.py:1116-1132` omits it, 545/926 lack the block (s7.3).
26. PATHSEXTEND1: section 1 P5 cites an id that `br search PATHSEXTEND` cannot find (UNVERIFIED).
27. Reaper symlink/directory blind spot as its own bead (s6 correction; `br search symlink reaper` UNVERIFIED).

### 8.5 Applying this to another project

omp-kit-specific: `br`/`bv`/`pipeline serve` argv, `lane-routes.json` model
pairs, `route.py` spend pacing, the 12-point creation contract's lint rule ids,
ovnfs checkouts, `sbh`/`heavy`, the bead id prefixes. Portable floor: the path
list itself (feed, restart, stop, reset, re-spec, release, andon, break-glass,
infra -- any agent fleet does all nine by hand first); the receipt row (oracle
id+version, input digests, command, rc, outcome, evidence level, ts,
bead+attempt -- section 5.4); the admission contract shape (unreplayable,
missing negative, missing control/planted, uncovered paths, cutover phase tags
-- section 7.5 items 6-12 are the portable kernel); the andon contract
(stop-own-lane, repeat-stops-all, self-release only on installed
countermeasure, section 4.2). Minimum for a new project: one ordered work
queue with an unlock sort, one supervisor that owns desired state plus a
three-check liveness probe (entrypoint, heartbeat, claimed-run-alive),
admission refusal before first spend, per-verdict receipts with a planted
negative per station, and a stop file the supervisor reads before every
start. That is the whole purchase; everything else is this repo's wiring.

### Corrections to earlier sections

1. HEAVYSTATFS1 `ompkit-kcoia` reads CLOSED (`br show --no-db --json`,
   2026-12-10), not in_review as sections 4.1/6.1 record.
2. LANDCACHE1 exists as `ompkit-spegq` (in_review, verified by title); section
   5.2's "largest gap ... until LANDCACHE1 lands" stands, but the owner was
   already filed.
3. Section 4.1's review-side "no open bead named" is narrowed: LANDREVIEWBIND1
   `ompkit-1ra0d.218.3` (in_review, verified by title) refuses publication of
   post-review bytes. Whether it covers MODEL_EQUALS/DIFF/LABEL classes is
   UNVERIFIED.
4. Adjacent beads found by search but not named in sections 1-7 (out of the
   ordered list per contract): LINEDOCTOR1 `ompkit-xe0m7` open (twelve conveyor
   leak classes), FLOORANDON1a `ompkit-pyvf9` open, CLOSEOUT1 `ompkit-fvwfl.1`
   open, ONCEREPLAY1 `ompkit-qg50n` open.

Three things checked and found correct: (1) all 42 bead ids named in sections 1-7
resolve and their statuses verify (deltas above are the only changes); (2) the
section 1 counts re-add to 56 (6+6+2+2+26+4+4+2+4); (3) FLOORANDON1 `ompkit-q99zz`
and ADMITPLANT1 `ompkit-nm3sx` titles confirm the section 1/4 claimant mapping
(`br show --no-db --json`, 2026-12-10).
