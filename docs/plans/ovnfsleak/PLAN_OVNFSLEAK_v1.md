# OVNFSLEAK1 — zero-leak ovnfs checkout lifecycle, preserve-then-reap, and immediate proof

**Revision 4; 2026-12-21.** Mission `ovnfsleak`. Source pin: `omp-kit-companion` main at
`0ba6ea7879d3b216848da355b066751e244123c8` (SOAK1). TARGET: check the fresh exact parent with `git merge-base --is-ancestor 0ba6ea7879d3b216848da355b066751e244123c8 "$PARENT"`. `omp-kit --version` and `ovnfs --version` on 2026-12-21 returned `0.2.225` and `v0.13.2`; S0 records candidate release versions separately.
Evidence snapshot: `evidence-20261221.json` (this directory).

## What it is

An enforced checkout lifecycle and a one-writer legacy drain: stamp and cap managed creation, settle terminal work, preserve unique data, reap overdue instances and expose an auditable census.

Measured 2026-12-21: 1,925 listed (1,921 reported by status), 227 snapshots, 1,846 bases, 285 layers; 1,631 dirty, 294 non-dirty (docs/plans/ovnfsleak/evidence-20261221.json:6-12). Companion 1,232, CFS 239, `.claude` 128, SLG 117, other sources 209 (docs/plans/ovnfsleak/evidence-20261221.json:16-28).
- 948 commit-bearing checkouts, 1,910 distinct stranded commits: 595 on open/in-progress/in-review beads, 733 on closed beads, 480 without a bead, 102 with unknown bead status (docs/plans/ovnfsleak/evidence-20261221.json:49-60). A closed bead alone does not prove retention eligibility.
- 946 missing touched times; 1,904 session-tagged checkout rows and 21 without a session. Transcript crosscheck: 929 unmatched session IDs against 317,590 index files; no transcript is not a dead owner (docs/plans/ovnfsleak/evidence-20261221.json:13-15,86-90).
- 173 verify export trees / 9,249 companion scratch entries; killed census at 126 s, rc 143, zero output (docs/plans/ovnfsleak/evidence-20261221.json:62-71).
- Existing zero-removal records cover the stalled reaper, not a measured service close rate or eligible-candidate denominator; elapsed service run UNVERIFIED. The evidence records two permission-parked removals and 275 unmeasured byte rows (ompkit-se3q1, ompkit-55qmn4, ompkit-hswx2; docs/plans/ovnfsleak/evidence-20261221.json:47).
- RoseSquirrel-w1 handoff, 2026-12-21: 14 live sessions indexed via process argv; compare cwd/fd, pid birth time and exact session too, without crawling transcripts. Disabled LaunchAgent (EINTR), `ovnfs prune` rc 1 on `queuedoc-verify`, scratch reaper rc 4 `SKIPPED-LOAD`. The prior Python entrypoint is absent at pin `a8a166a536065cf203157630ce75574505e9d053`; re-point the existing service, not that dead path (ompkit-se3q1).

**Target:** immediate preservation and cleanup, with verification on the installed release in companion, CFS and SLG. Exercise exactly five concurrent sessions per repository. Zero orphaned unlanded commits, zero lost commits, and no growth over the phase baseline. The proof checks the outcome; do not wait for proof to start removal.

## Who uses it

- **Seat / pod boss**: creates through the stamped verb (cap), relies on land/verify/pipeline/seat-end
  to retire them, reads census before/after.
- **Background lane**: its checkout carries a stamp; its EXIT trap calls `omp-kit checkout settle`;
  a crashed lane is settled by the reaper after TTL with commit preservation.
- **Chief / observer**: reads one census per hour (`orphaned_unlanded`, `total`, `growth`,
  `lost_commits`) and alarms on regression.
- **Release owner**: ships normally and reads the immediate 5-session proof receipt.

## End state

One installed reaper with scoped receipts, fewer legacy checkouts with original custody verified, and a released broker that rejects raw managed-state access. Exactly five overlapping sessions per proof repository demonstrate bounded cleanup, zero orphaned unlanded commits and zero lost commits.

## Constraints

Start cleanup as soon as ownership, custody and capacity checks admit it. No multi-hour wait or proof dependency. Protect live, kept and unresolved instances; serialize removal by instance and fresh touched time. Preserve TealPuma's exclusive shutdown scope and verify shipped assets from the kit release, not a source tree.

## 3. Root causes (measured)

1. **No lifecycle at creation.** Raw `ovnfs new`; no stamp, no cap; ovnfs records only a session UUID.
2. **No cleanup at exit.** Land removes only checkouts whose whole diff equals the published paths
   within a 2.5 s scan; re-anchor lanes, pipeline aborts, background subagents and killed verifies
   leave checkouts or export trees (173 verify dirs).
3. **Reaping is incomplete.** `ovnfs rm` without `--force` refuses unlanded commits (ompkit-pef0a). The pinned kit can classify a confirmed idle dirty orphan as eligible, but requires a verified nonempty patch on its apply path (`0ba6ea7879:src/checkout-reap.ts:107-109,296-299,433-439,503-515`). The previously disabled chief service targeted snapshots; an ENXIO run failed to finish (ompkit-se3q1, ompkit-55qmn4).
4. **No preservation discipline.** Nothing writes `refs/omp-kit/preserved/<name>` or a bundle before
   removal.
5. **No census or proof.** No verb reports orphans/growth; 1,925 accumulated invisibly.
   Enforcer: T1-T6 acceptance boxes in §7; negative test: the planted mutant in each matching T row fails when its mechanism is removed.

## 4. Design

### 4.1 Lifecycle states and invariants

`Active → Landed | HandedOff | Abandoned → Preserved → Removed`. Handoff changes the owner atomically; it is not disposal. `Keep` and `Quarantined` are explicit nondestructive outcomes. Failure or cancellation before a verified preservation receipt returns to retryable `Abandoned` with the checkout still present.

- **I1, commit custody (T3):** `git cherry` proposes candidates, not proof. Enumerate checkout-private refs, reflogs, detached heads and non-HEAD commits. Verify exact OID reachability from the authoritative tip or a create-if-absent `refs/omp-kit/preserved/<instance>` anchor (one per needed root), or restore a bundle and verify every captured OID and prerequisite (ompkit-pef0a). To retire a superseded copy without exact reachability, demonstrate bidirectional, byte-exact preimage/postimage content equivalence over the mapped change, including paths, modes, deletes and binary data; retain unverifiable copies. Use named bundle refs/ranges, not bare SHA arguments. Conflicting refs remain unchanged. `--force` is conditional on the complete receipt, not a retry strategy.
- **I2, owner and identity (T4):** keep rows with a live cwd/fd/argv, a fresh lease, a keep-list match, incomplete probing, missing touched time or unresolved owner. Match process birth time as well as PID; PID reuse is not liveness. Immediately before destructive dispatch, reacquire the per-instance lock, resolve the same owner/session and state generation, and compare fresh HEAD, touched time and a content fingerprint to the archived snapshot. A mismatch aborts; send `ovnfs rm <name> --if-id=<id> --if-touched=<time>` with both daemon predicates. Serialize managed create, settle, handoff and reap on that identity. If the backing driver cannot enforce freshness across the dispatch window for concurrent writes, hold the row rather than assume isolation.
- **I3, worktree custody (T3):** capture the immutable checkout base used by default `ovnfs diff`, not HEAD. Independently enumerate checkout-private untracked, ignored and local-only data via `git status --ignored --porcelain -z --untracked-files=all` plus a bounded filesystem manifest compared with base/HEAD; `ovnfs diff` and snapshots can omit that data (`skill://ovnfs:129-135`). Record base/HEAD trees, modes, tracked binary patch and byte/mode/type payload (including binary and symlinks). TARGET: capture the Git index independently of patches and commit roots, recording path bytes, mode, stage and OID from `git ls-files --stage -z`, index flags/state and referenced staged objects, including blobs not reachable from HEAD. Refuse unsupported index state. Restore to an isolated Git index with a separate object store, verify every locally owned referenced object and compare normalized entries and flags plus staged and worktree bytes. Treat tracked gitlinks as recorded index entries, not promises of local submodule objects; inventory submodule-local work separately or retain. Include the index and its captured object payload in I2 freshness; staged-only, unmerged or unreadable state without verified restore keeps the checkout. Exclude only policy-listed reproducible cache paths with a recorded reason; retain and flag rows whose inventory or restore cannot be verified. Restore into a separate base-tree fixture, compare byte-for-byte and verify all commit roots independently. An empty tracked patch with no private payload and an index matching HEAD takes the explicit empty-worktree branch (`src/checkout-reap.ts:296-299`); any private or staged payload takes the archive branch. Write preservation artifacts to same-volume temp files, fsync payloads, rename atomically and fsync the directory before acknowledging custody; publish the complete manifest last. Enforcer: T3 restore and crash specimens; negative test: omit staged-only content, an ignored-only file, byte-divergent whitespace change, non-HEAD commit or completed-manifest prerequisite and observe the corresponding custody refusal.
- **I4, bounded progress (T4/T8):** reserve bytes before any preserve/archive write; bound row I/O and the batch at 10 minutes, resumable by stable instance ID. Skip row-local ENXIO/vanished/permission errors; on deadline or capacity stop, record the last completed ID, pending IDs and refusal. Do not mark unfenced, failed or unmeasured rows done.
- **I5, observable closure (T5/T6):** fleet backlog threshold `orphaned_unlanded > 0` or `after.total - before.total > 0`. Proof cohort ceiling `total <= live + keep` after terminal settle and due reap. Count lost commits over deduplicated pre-mutation unlanded OIDs per source plus per-run sentinels: compare each against upstream-equivalent or verified reachable preserved OIDs; reject missing receipts or an empty expected denominator in the seeded proof. Quarantined commit-bearing candidates remain visible rather than disappearing from the orphan/loss rollup.

### 4.2 Components

**A. Creation and authority (`OVNFS-OWNER1`).** TARGET: `omp-kit checkout new --bead ID --purpose build|repro|reanchor|land|review|verify [--source DIR] [--rev SHA] [--name NAME] [--lease 8h]`. Allocate the instance under the managed owner lock; count active checkout instances under stable enrolled seat identity (including its sessions; not PID or optional environment). Admit slot 8, refuse slot 9 with `CHECKOUT_CAP`, oldest instance and a settle command. Persist schema-1 stamp with instance ID, source/base, seat/session, pid/birth time, bead, purpose, creation/expiry and expected end; reconcile failed stamp/creation under the same lock. Lint/UX replacement for DCGCHECKOUT1: pre-tool fleet-guard/DCG refusal and `scripts/ovnfs-shim.sh` message with the stamped command (ompkit-3wi2w). Neither a shim nor an environment flag is the authority boundary.

**Managed creation boundary (T1/T6).** Route managed-state creation through one broker under a dedicated OS principal. Give managed agents per-seat broker credentials and read/write access to their checkout trees, not access to the backing state, privileged broker socket, or alternate daemon launch in the managed workspace. Bind the seat to the enrolled principal/capability at the broker; a shell cannot supply a different seat ID. Fleet-guard handles early feedback; the broker and OS ACL/enrollment enforce cap and stamps beyond the shell. Release owner and Tern/Studio operator co-own the deployment boundary: provision broker account and workspace/daemon ACL, remove previous shared-user access, validate installed profiles and record positive/negative identity readbacks before claiming managed enforcement. Default external unmanaged stores are outside this contract; a workspace with direct managed-daemon access is unenrolled and cannot count as production proof. T1 tests a stock shell without kit environment plus the absolute ovnfs executable (`/opt/homebrew/bin/ovnfs new` where installed, otherwise the pinned resolved binary), with no ninth instance and a working broker creation under the same principal. Enforcer: daemon-state ACL and broker admission; negative test: plant direct managed-socket access and require the ninth-instance assertion to fail.

**B. Exit cleanup (`OVNFS-EXITCLEAN1`, `OVNFS-GUARD1`).** TARGET: callable `settleCheckout` + `omp-kit checkout settle <name> --result landed|abandoned|handoff`. Verify sweeps stale `verify.<pid>.*` exports after PID/birth-time check and cleans own export in `finally`; land and pipeline run terminal settlement on success, block, error, cancel and timeout, then read back the specific instance. A claimed checkout with a respawn intent or a different session remains in custody. TealPuma alone owns shutdown registration, end-seat integration and lifecycle adapter, using `extensions/fleet-guard.ts:428,556-566` and `src/fleet-guard/seat-end.ts:63`. Use the callable contract, not a second implementation.

**Managed client cutover (T2).** Exit-cleanup owns migration of the pipeline (create at `0ba6ea7879:src/bead-pipeline.ts:1707,2552,3732,4257,4942`, plus recovery `1520`, scoped list/snapshot/readback `1412,1427,1486,1570` and disposal `1557,3813,4295`), land exact-parent creation and custody (`0ba6ea7879:src/land.ts:3351-3360,3989`), checkout list/diff and removal (`0ba6ea7879:src/ovnfs-checkouts.ts:240,401,480-483,645-659`) and seat-job cancellation (`0ba6ea7879:src/seat-job.ts:115-135`). Route managed create/list/diff/seal/reopen/disposal through the owner-cap broker client or settlement adapter, including replacement/recovery cleanups; process-local reads of the mounted worktree need no daemon privilege. Preserve/reaper own their privileged diff/remove backend (`0ba6ea7879:src/checkout-reap.ts:259,491`); census/chief and ops read through scoped broker inventory. Source-prevention retains exclusive TealPuma shutdown/guard scope. At the build parent inventory each remaining raw client (including scripts and scratch tooling); prove any exception is read-only over mounted trees or explicitly outside the managed store. Record owner and route for each occurrence; refuse cutover for unclassified managed calls. No name-only removal/retry or ID-only cancellation in managed state: re-resolve I2 and carry both predicates through settle. Enforcer: T2 client inventory, restricted principal readback and two-predicate release; negative test: raw helper or ID-only cancellation fails the matched cutover control.

T2 runs pipeline creation/reopening/sealing/readback and terminal cancel/timeout, seat-job cancellation racing a same-name replacement, and land of a fully published checkout on fresh main, under an enrolled fixture principal without raw daemon access; compare pre/post instance and custody receipts. Definition: clean checkout means no private tracked/untracked/ignored or staged-index payload after I3 exclusions and exact commit reachability from fresh main. Delete the original WIP branch after exact ancestry on fresh main via old-OID comparison, not patch equivalence; a divergent or moved branch remains. Land/close settles a clean owned instance the same turn and retains or archives dirty work before removal. G1 and deployed S0 staging exercise those controls before removing previous shared access in the production store. S0 uses staged restricted principals so passing those checks does not depend on opening the production ACL first.

**C. Overdue cleanup (`OVNFS-PRESERVE1`, `OVNFS-REAPER1`).** TARGET: one executor via installed `omp-kit checkouts reap --apply --yes --batch-size 100`; re-point existing `ai.zeststream.ovnfs-reaper` to checkout scope and serialize with the legacy drain. Use bounded lstat/allocated-size metadata; distinguish unknown sizes from zero. Proposed persistence location:

`$XDG_STATE_HOME/omp-kit/ovnfs-reap.json`

Fallback root `$HOME/.local/state`. Receipt fields: schema version, run/release/instance IDs, candidates/removed, keep/refusal reason, preserved OIDs, archive bytes, cursor, duration, scan scope and installed service count. Emit exit 3 and alarm on deadline or budget refusal; retain partial progress. Do not disable general scratch reaping. Enforcer: T3/T4 receipt and service checks; negative test: inject one vanished row and a duplicate service separately.

**D. Census (`OVNFS-CENSUS1`).** TARGET: `omp-kit checkouts census [--source DIR] [--write] [--json]`, shared classification and one process index, finite parallel object checks, UTC snapshot with version + scope, owner/age buckets, unmeasured count, growth, live/keep/quarantine, stranded and lost OIDs, and actual allocated byte totals for refs, bundles and archives (ompkit-hswx2). Emit one JSON verdict on refusal as well as success; exit 1 on the I5 threshold and distinguish unknown baseline/inventory from zero. TARGET consumers: doctor `--scope checkouts` and chief; readers do not mutate custody.

**E. Immediate proof (`OVNFS-SOAK1`).** Amend `ompkit-0yvlh3` and extend the landed harness at `0ba6ea7879` (`scripts/ovnfs-leak-soak.py` and `tests/cli/ovnfs-leak-soak.test.sh:14-29`); do not create a second harness. Prove overlap of exactly five distinct sessions with a start barrier and arrival/departure receipts: land, abandon, SIGKILL, long-active, handoff. Exercise create/work/save/land/close across those roles. Capture one expected sentinel OID and private byte/mode manifest per role; prove exact destination/reachability and no unarchived unique bytes. At final teardown settle the held and handed-off role under their terminal owners and prove no proof-session checkouts remain. Use a monotonic fixture clock (`leaseUntil−1`, `leaseUntil`) and short installed sandbox leases within the two-minute replay bound without a production lease override. Compare matched control and mutant at the post-due-reap, pre-teardown census: suppress only the dead sentinel's removal after durable preservation. The primary verdict is `ORPHANED_UNLANDED` naming that instance: its commits are absent from main even though reachable through the custody artifact. Report `orphaned_unlanded=+1`, `total=+1` and `growth=+1` relative to control from the same frozen baseline, with unchanged live/keep and reachability. Freeze a zero-orphan baseline containing the known held row (the long-active role bound into the barrier); terminal control reaches that baseline and the cohort ceiling, so the mutant fails both correlated count checks. Keep overlap, liveness, timing, per-OID custody and final teardown (no remaining fixture instances, all OIDs still reachable) unchanged. Other failures or additional residual IDs invalidate the plant. Enforcer: T6 compares all counts, assertions and IDs and replays the existing shell contract in `--qualify` mode; reject missing ovnfs, mount setup failure, any `SKIP`, missing control or plant receipt, malformed JSON, or absent five-worker observations. An optional skip is available only outside qualification. Negative test: suppress that fenced removal and observe the primary verdict and exact correlated deltas; separately hide ovnfs and omit each receipt, requiring explicit refusal without a false pass.

### 4.3 Legacy cleanup and preservation storage

Phase 0: pin keep patterns (docs/plans/ovnfsleak/evidence-20261221.json:73-84); save before-census and lock the sweep to one process. Measure retained archive/bundle allocation plus source Git reachable-object union pinned exclusively by preservation refs (one object counted once per physical store), separately from shared pre-existing objects. Sample `df -Pk` at each physical source store and `archiveRoot`, capture measured allocatable bytes and current `sbh` emergency floors. Freeze per-volume floor as `max(sbh floor, 10 GiB)` and incremental ceiling as `floor((observed avail − floor)/2)` capped at `100 GiB` per volume; include reservations and actual mutable allocations in admission (unknown measurement or nonpositive headroom refuses). Book against capacity before Phase 1 and recheck under lock before each write. Receipt includes observed avail, retained bytes, configured/frozen limits, allocations and refusal codes. No reduction of floors to finish the sweep.

Phase 1: publish a manifest capturing commit OIDs and base/worktree facts keyed by instance, then preserve reachable objects and archive nonempty data for eligible instances. Never convert missing timestamps or unresolved owners into a candidate; route to owner attestation/reconstruction or retain as quarantined. Enforcer: T3/T4/T8 inventory-to-admission checks; negative test: a missing timestamp and a post-capture write both prevent remove even after receipt creation.

Phase 2: conditional reap in batches of at most 100, ON_MAIN first then confirmed dead owners with ≥72 hours of idle time. Re-census every batch, and interrupt on custody mismatch, growth, full budget or failure to make progress with eligible candidates. Phase 3: repair the two permission rows via owner-approved path/identity repair and reclassify; use daemon GC for verified unreachable snapshots and unreferenced bases after checking unique snapshot custody; keep ambiguous snapshots or rows in a named exception register with an owner and replay command. Phase 4: retire duplicate checkout schedules and procedures; hand future owner/cap issues to the replacement DCG/authority layer, not a second reaper (ompkit-3wi2w).

**Retention/retirement:** a preserved ref qualifies when all captured roots satisfy I1 against fresh origin/main, or the originating bead is closed and accepted with an exact-SHA receipt for the artifact and retained work. In the latter case export and verify a self-contained offsite bundle before changing the local ref. Dirty and ignored/local-only archives need an accepted recovery/disposition receipt independently. Compare-and-delete each ref with its recorded old OID after the retention window (30 days after eligibility, or later under a keep/legal hold), then use normal Git GC; archived data beyond the local window needs verified offsite retrieval or documented owner-approved expiry. Census counts local retained bytes after retirement; a planted expired-but-unaccepted bead cannot free custody, and the eligible specimen verifies fallback retrieval and no increase in exclusive objects. Capacity refusal blocks new destructive action for the affected volume, not already-admitted work elsewhere.

## 5. Verbs and delivery stations

TARGET verbs below extend the pinned commands rather than introducing a second lifecycle. Apply actions take an explicit source, manifest/receipt directory and instance IDs; review commands default to no mutation.

| Station → input → handoff | Owner | Operator verb / readback |
|---|---|---|
| S0 enroll → release + guarded managed store → one broker, one owner policy | Release owner + Tern/Studio ops | `omp-kit update --apply --yes --version "$RELEASE" --index "$INDEX" --archive "$ARCHIVE"`; invoke versioned broker provision/enroll/cutover and reaper installer from that artifact (below); `omp-kit doctor --scope checkouts --json` for installed client, ACL and service readback |
| S1 allocate → enrolled seat + request → instance stamp or named refusal | owner-cap | `omp-kit checkout new --bead ID --purpose build --json`; cap refusal names the oldest instance and settle argv |
| S2 settle → exact instance + terminal event → retained custody or remove receipt | exit-cleanup; TealPuma for shutdown | `omp-kit land --exact-parent "$CANDIDATE" --apply --yes --json` for approved publication; `omp-kit verify ID`; `omp-kit checkout settle NAME --result abandoned --json` |
| S3 preserve → immutable diff base and commit manifest → verified restore receipt; reap → fresh identity + custody → removal readback | preserve and reaper; Studio ops for installed job | `omp-kit checkouts reap --apply --yes --batch-size 100 --json`; `ovnfs ls --json`; `omp-kit checkouts restore --receipt "$RECEIPT" --target "$RECOVERY_DIR" --json` |
| S4 observe → scoped inventory and custody history → counts, byte census and actionable reasons | census/chief | `omp-kit checkouts census --source "$REPO" --write --json`; `omp-kit doctor --scope checkouts --json` |
| S5 drain → before-census + budget + keep → per-batch and final Studio receipt | legacy-cruft + Studio ops | `python3 scripts/ovnfs-legacy-cleanup.py --apply --source "$REPO" --archive-root "$ARCHIVE_ROOT" --receipt-dir "$RECEIPTS" --batch-size 100`; rerun with `--resume "$RECEIPTS/index.json"` |
| S6 observe release → installed release + exactly five enrolled sessions → per-repo proof and incident on named assertion | proof owner + non-author verifier | `python3 scripts/ovnfs-leak-soak.py --installed --workers 5 --minutes 2 --repos companion,cfs,slg --receipt-dir "$PROOF"` |
| S7 retention → eligible manifest + disposition → verified restore or retirement of obsolete custody | preserve owner + chief | `omp-kit checkouts reap --retire-preserved --apply --yes --json`; `omp-kit checkouts restore --receipt "$RECEIPT" --target "$RECOVERY_DIR" --json` on failed readback |

**Critical path.** Preserve primitive + owner cap → exit settlement → TealPuma shutdown. In parallel, preserve + owner cap → reaper; exit + reaper → census → legacy tool and G1 legacy controls. Model/CI depends on source-prevention and legacy-cruft (which brings census and reaper): activate G1 after all producer build controls land; do not wait for legacy live acceptance to activate CI. Release installs after G1/G2 and T2 staged broker readback. S5 live drain and S6 installed proof then proceed independently; launch S5 on the first ownership/custody/budget-ready batch without any proof receipt. Definition: independent means no proof-to-remove dependency at any lifecycle station.

**Installed assets and S0 broker cutover (TARGET).** Reaper-service owns the release-package manifest and installer-reference closure (`0ba6ea7879:scripts/package-release.ts:27-83,512-524`, `0ba6ea7879:src/release-assets.ts:1-14`). Ship both installers, both plist templates, and the broker/reaper runtime resolution in the same signed kit artifact. Standalone control extracts that exact published payload on a host with no checkout on PATH or fallback source reads; test missing payload/template as a named installation refusal. Resolve `ASSETS` to the installed release asset root printed by the installer. In order: `"$ASSETS/scripts/install-ovnfs-broker.sh" provision --workspace "$WORKSPACE" --rollback "$ROLLBACK"`; `"$ASSETS/scripts/install-ovnfs-broker.sh" enroll --workspace "$WORKSPACE" --seat-map "$SEAT_MAP" --rollback "$ROLLBACK"`; exercise T1/T2 staged readback (including actual restricted pipeline/cancel/land); `"$ASSETS/scripts/install-ovnfs-broker.sh" cutover --workspace "$WORKSPACE" --preflight "$CUTOVER_RECEIPT" --rollback "$ROLLBACK"`; `"$ASSETS/scripts/install-ovnfs-reaper.sh" apply --workspace "$WORKSPACE" --rollback "$ROLLBACK"`; then installed doctor. `SEAT_MAP` supplies stable enrolled principals, not printed credentials. Capture release digest, loaded label and UID, exact resolved asset paths, enrolled positive/foreign negative readbacks and pre/post ACLs; failed staging keeps the production ACL unchanged.

For broker rollback pause intake, drain in-flight calls and disable checkout reaping; `"$ASSETS/scripts/install-ovnfs-broker.sh" rollback --workspace "$WORKSPACE" --rollback "$ROLLBACK"` unloads the new broker, revokes newly minted credentials and restores captured ownership/ACLs and prior broker binding. If prior ACL restoration would expose custody, keep managed writes paused with the scoped operator recovery path. Restore the saved kit/authorized service only after readback; retain all custody receipts across the rollback. Enforcer: T1/T2/T4 staged route, packaged install and ACL/credential rollback controls; negative test: missing asset or a raw disposal route prevents cutover; failed bootstrap leaves custody recoverable.

**Rollback and recovery.** Studio ops records the previously installed release/index/archive, LaunchAgent payload, launchd label and custody manifest in the rollback bundle before switching. In the operator shell set `REAPER=ai.zeststream.ovnfs-reaper`, `SVC=gui/$(id -u)`, and `PLIST=$HOME/Library/LaunchAgents/$REAPER.plist`. Boot out the labeled job with `launchctl bootout "$SVC/$REAPER"`; set the replacement plist from the versioned service template with its installed absolute executable path, then `launchctl bootstrap "$SVC" "$PLIST"` and `launchctl print "$SVC/$REAPER"`. On duplicate writer, inconsistent custody, guard regression or false deletion, boot out the new service before rollback; `omp-kit update --apply --yes --version "$PREVIOUS_RELEASE" --index "$PREVIOUS_INDEX" --archive "$PREVIOUS_ARCHIVE"`. Restore the saved plist; bootstrap it if its recorded scope was nondestructive, otherwise keep checkout reaping paused. Restore into a new isolated target and verify manifest digest, modes and OIDs before re-enrollment. Enforcer: T4 one-job and rollback readback; negative test: a second service or failed bootstrap exercises paused rollback without changing custody. T8 exercises resume and restoration after rollback.

**End state, viewed from the operator terminal (target, not observed):**
`5 overlapping sessions → 5 recorded outcomes → owned active/keep rows + zero orphaned unlanded → reachable=expected; lost=0`
`before stock → serialized batches (≤100) → lower stock; kept and quarantined IDs named; allocated bytes under ceiling`
`1 installed reaper → bounded run/receipt → chief shows removals, refusals and exact next action`

## Station pre-mortem

Delivery route: hosted
Expected close rate: 16.00% -> 40.00%

Measured baseline: latest 100 terminal attempts in companion `var/pipeline` (2026-12-22 sample) close 16 attempts (16.00%).

| Work item | Station | Proof |
|---|---|---|
| checkout-owner-cap | build | G1 owner-cap control/plant boxes in tests/cli/checkout-owners.test.ts pass at candidate and fail on cap/stamp mutants |
| checkout-owner-cap | review | fresh other-lab review at exact candidate commit with recorded approval classes |
| checkout-owner-cap | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| checkout-owner-cap | CI | hosted ci.yml affected gate green on the exact PR head |
| checkout-owner-cap | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| checkout-owner-cap | verify | fresh non-author omp-kit verify --export replays boxes at the landed SHA |
| checkout-owner-cap | close | omp-kit verify closes the bead only after every box passes |
| preserve-then-reap | build | T3/T4 custody-first boxes in tests/cli/checkout-reap.test.ts pass and mutants fail |
| preserve-then-reap | review | fresh other-lab review of exact preservation and restoration diff |
| preserve-then-reap | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| preserve-then-reap | CI | hosted ci.yml affected gate green on the exact PR head |
| preserve-then-reap | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| preserve-then-reap | verify | fresh non-author omp-kit verify --export replays preservation boxes |
| preserve-then-reap | close | omp-kit verify closes the bead only after every box passes |
| reaper-service | build | T4/T8 reaper service boxes pass and scope/ENXIO/budget mutants fail |
| reaper-service | review | fresh other-lab review of exact reaper executor and packaging diff |
| reaper-service | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| reaper-service | CI | hosted ci.yml affected gate green on the exact PR head |
| reaper-service | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| reaper-service | verify | fresh non-author omp-kit verify --export replays reaper boxes |
| reaper-service | close | omp-kit verify closes the bead only after every box passes |
| exit-cleanup | build | T2/T8 exit settlement boxes pass and cleanup-omission mutants fail |
| exit-cleanup | review | fresh other-lab review of exact settlement and land/verify cleanup diff |
| exit-cleanup | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| exit-cleanup | CI | hosted ci.yml affected gate green on the exact PR head |
| exit-cleanup | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| exit-cleanup | verify | fresh non-author omp-kit verify --export replays exit-cleanup boxes |
| exit-cleanup | close | omp-kit verify closes the bead only after every box passes |
| checkout-census | build | T5/T8 census and byte-guard boxes pass and threshold mutants fail |
| checkout-census | review | fresh other-lab review of exact census script and consumer diff |
| checkout-census | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| checkout-census | CI | hosted ci.yml affected gate green on the exact PR head |
| checkout-census | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| checkout-census | verify | fresh non-author omp-kit verify --export replays census boxes |
| checkout-census | close | omp-kit verify closes the bead only after every box passes |
| source-prevention | build | T1/T2/T11 fleet-guard lifecycle boxes pass and bypass mutants fail |
| source-prevention | review | fresh other-lab review of exact fleet-guard shutdown seam diff |
| source-prevention | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| source-prevention | CI | hosted ci.yml affected gate green on the exact PR head |
| source-prevention | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| source-prevention | verify | fresh non-author omp-kit verify --export replays source-prevention boxes |
| source-prevention | close | omp-kit verify closes the bead only after every box passes |
| lifecycle-model | build | T7 Lean lake build plus differential test boxes pass and model mutants fail |
| lifecycle-model | review | fresh other-lab review of exact Lean model and CI wiring diff |
| lifecycle-model | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| lifecycle-model | CI | hosted ci.yml affected gate green on the exact PR head |
| lifecycle-model | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| lifecycle-model | verify | fresh non-author omp-kit verify --export replays Lean differential boxes |
| lifecycle-model | close | omp-kit verify closes the bead only after every box passes |
| leak-soak | build | T6/T10 SOAK1 integration and receipt-auditor boxes pass and planted leaks fail |
| leak-soak | review | fresh other-lab review of exact harness and ledger integration diff |
| leak-soak | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| leak-soak | CI | hosted ci.yml affected gate green on the exact PR head |
| leak-soak | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| leak-soak | verify | fresh non-author omp-kit verify --export replays SOAK1 boxes |
| leak-soak | close | omp-kit verify closes the bead only after every box passes |
| legacy-cruft | build | T8 legacy custody-first cleanup boxes pass and skip-preserve/live-owner mutants fail |
| legacy-cruft | review | fresh other-lab review of exact cleanup script and fixture diff |
| legacy-cruft | push/PR | author branch and PR carry the exact reviewed commit to hosted CI |
| legacy-cruft | CI | hosted ci.yml affected gate green on the exact PR head |
| legacy-cruft | land | omp-kit land --exact-parent --apply --yes publishes the exact patch-id |
| legacy-cruft | verify | fresh non-author omp-kit verify --export replays legacy cleanup boxes |
| legacy-cruft | close | omp-kit verify closes the bead only after every box passes |

| Station | Failure class | Evidence | Mitigation | Residual | Indicator | Owner | Revisit |
|---|---|---|---|---|---|---|---|
| land | BLOCKED:plan-gate | 20/100 latest companion conveyor terminal attempts (2026-12-22 sample) | - | plan gate refuses before build while plan artifacts lag | count of BLOCKED:plan-gate per 100 terminal attempts | FoggyTower | 2026-12-29 |
| review | BLOCKED:needs-spec | 15/100 latest companion conveyor terminal attempts (2026-12-22 sample) | - | bead acceptance or spec missing at admit | count of BLOCKED:needs-spec per 100 terminal attempts | FoggyTower | 2026-12-29 |
| build | CANCELLED:operator | 13/100 latest companion conveyor terminal attempts (2026-12-22 sample) | - | operator cancels in-flight attempts | count of CANCELLED:operator per 100 terminal attempts | FoggyTower | 2026-12-29 |

## 6. Failure table

| ID | Failure / baseline | Prevent / detect | Recovery and owner | Test |
|---|---|---|---|---|
| F1 | 1,925 list rows; raw create bypass (docs/plans/ovnfsleak/evidence-20261221.json:6) | Broker admission and station S4 | Reconcile unknown ownership; drain eligible stock, owner-cap/ops | T1 |
| F2 | 948 checkouts, 1,910 commits (docs/plans/ovnfsleak/evidence-20261221.json:51-52) | Verified custody and per-OID denominator | Restore bundle or ref into isolated repo, preserve | T3/T6 |
| F3 | 929 unmatched session IDs, liveness inconclusive (docs/plans/ovnfsleak/evidence-20261221.json:88) | Own-session settle; expiry + fresh process probes | Keep unresolved rows, recheck with owner/process evidence, TealPuma/reaper | T2/T4/T6 |
| F4 | 173 verify exports (docs/plans/ovnfsleak/evidence-20261221.json:63) | `finally` and PID birth-time startup sweep | Sweep abandoned export only, exit-cleanup | T2 |
| F5 | Non-force removal refuses divergent HEAD (ompkit-pef0a) | Full receipt and conditional force | Re-resolve exact OIDs and bundle prerequisites; retry same instance with verified custody, preserve | T3 |
| F6 | Two permission-parked removals (docs/plans/ovnfsleak/evidence-20261221.json:47) | Row-level error receipt | Repair the permission with owning operator; resume same ID, ops | T4/T8 |
| F7 | ENXIO stopped entire scan (ompkit-55qmn4) | Isolate row error | Resume with cursor; never consume successful rows again, reaper | T4 |
| F8 | Disabled job and snapshot scope (ompkit-se3q1) | Check loaded label, argv and scope | Boot out/restore one service, ops | T4 |
| F9 | Zero-removal records; elapsed service run UNVERIFIED (ompkit-se3q1; ompkit-55qmn4) | One index + candidate sizing + deadline | Resume cursor; measure eligible count and terminal bytes, reaper | T4 |
| F10 | 275 unmeasured sizes (ompkit-hswx2) | Bounded allocated-size probe; bytes unknown explicit | Re-probe a bounded sub-batch on backing volume; hold over-budget writes until measured/reclaimed, census/ops | T4/T5/T8 |
| F11 | Prospective removal of live/keep/unknown row | Owner/lease/keep/freshness checks | Retain and reclassify; quarantine if evidence incomplete, reaper | T4 |
| F12 | Prospective cancellation leaves pipeline checkout | Terminal settle + instance readback | Re-adopt or abandon through callable contract, exit-cleanup | T2 |
| F13 | Prospective name reuse/fresh write | Fresh fingerprint + ID and touched fences | Hold, preserve from new snapshot on next pass, reaper | T4 |
| F14 | Prospective preserved-ref conflict/failed archive | CAS refs + restore oracle | Leave existing ref; verify alternate bundle and restore, preserve | T3 |
| F15 | Prospective archive budget exhaustion/unbounded retained bytes | Capacity gate and retention eligibility | Verified offsite supersession or retain and stop, preserve/ops | T3/T8 |
| F16 | Prospective second checkout job or old service surviving cutover | Single writer lock and job readback | Boot out duplicate, restore previous nondestructive service, ops | T4 |

## Tests

Every named selector corresponds to a converter acceptance box. Each plant alters one transition or condition and observes the named assertion at the same consumer; no generic process failure, missing test, or setup error proves a kill. The 2026-12-21 technique pair cited in §10 governs T3/T7/T9 and the mutation gate.

| What | Why | How | Gate | Kill evidence |
|---|---|---|---|---|
| T1 — Stamped creation and broker authority | Prevent ninth checkout and unstamped/raw creation | Isolated authority fixture admits slot 8, refuses slot 9 with `CHECKOUT_CAP`, admits one of two concurrent 7→8 requests, and rejects a stock shell and absolute binary against managed state | G1 | Lock omission, direct managed-state access or missing stamp fails the matching cap/stamp assertion |
| T2 — Terminal lifecycle across managed clients | Prevent leaks and changed-owner disposal after pipeline, verify, land or shutdown | Run §4.2 T2 restricted-client controls, verify SIGKILL/startup sweep, land/close same turn with safe WIP retirement, handoff/respawn retention, and session shutdown. Compare exact instance and both daemon fences on cancellation | G1; S0 staged readback | Omit cleanup/fence, supply stale cancellation or leave a raw client: exact residual checkout/export, wrong removal or refused restricted route |
| T3 — Durable custody and restore | Prevent loss of unique work or premature removal on crash | Diverged checkout base/HEAD; occupied ref; named-range bundle; byte/mode restore of binary and ignored-only data; a staged blob then byte-for-byte worktree restore to base (empty base/worktree patch, unique index OID); remote whitespace-equivalent-but-byte-divergent change; separate non-HEAD commit/ref/reflog root; empty worktree still requires reachable commits. Exercise 30-day eligibility versus unaccepted alternatives and offsite retrieval. Replay representative crash states in §8 | G1/G2 | Wrong base, missed OID, ignored-only/staged-only/whitespace loss, ref clobber, failed verification, partial manifest, or false supersession retains the instance and flags the assertion |
| T4 — Conditional reaping and packaged service | Avoid racing an owner or operating multiple reapers | ID reuse, same-time content change, missing touch, live cwd/fd/argv, keep, unknown, reused PID, exact lease/deadline edges and ENXIO→next row. Install and bootstrap both services from packaged payload outside a checkout, stage ACLs, and exercise rollback with custody intact | G1/G4 | Omit fence, error isolation, deadline or duplicate guard; remove packaged asset or plant failed bootstrap; assert retained row, stable cursor, named refusal and restore/revocation |
| T5 — Census and growth/loss verdict | Prevent false zero reports | Compare growth 0/+1, orphan 0/1, loss 0/2 vs 1/2 with duplicate OID, unknown vs measured zero bytes and missing/stale baseline | G1 | Clamp orphan count, omit OID, use stale census or coerce unknown; assert exact rc/verdict/denominator |
| T6 — Immediate five-session proof | Measure overlap, custody and retirement without a wait-to-remove gate | Five distinct barrier participants and five OID dispositions; control terminal/reap census per §4.2 E; run the existing shell proof in qualifying mode and require both schema-valid, five-worker receipts; installed proof in companion, CFS and SLG | G3/G4 | Suppress one dead sentinel removal post-preserve; primary `ORPHANED_UNLANDED`, total/growth/orphans each +1 vs control, unchanged live/keep/reachability and safe teardown; absent ovnfs, SKIP and missing receipt each refuse qualification |
| T7 — Lean and differential lifecycle | Detect divergence between the proved transitions and production | Kernel checks with zero `sorry`/`admit`; run 10,000 seeded model/production operation traces, comparing each step, decision and per-branch coverage; include handoff, stale instance, failed custody and double reap | G2 | Seed implementation mutant omitting preserve-before-remove; changed remove or handoff decision fails the same trace oracle |
| T8 — Legacy capacity and restart | Prevent overshoot and backlog dawdling while repair remains possible | Batch 100+1 and exact 100; floor/ceiling at byte boundaries, unmeasured bytes, no duplicate IDs on resume, restore after rollback; replay live custody and byte receipts | G1/G4 | Skip preserve, dispatch 101st, omit floor or reprocess row; assert named custody/batch/capacity failure |
| T9 — Decoder fuzz, crash states and adequacy | Detect malformed inputs and protocol/order defects untested by happy paths | Seed 11, 29, 47, 83 with 256 cases each per JSON/argv boundary; emit 1,024 cases per boundary, failures and exec/s. Replay persistence/crash vectors and named plants from §8; surface a mutant per changed lifecycle line with equivalence filtering | G2 | Skip-preserve, early-unlink, remove-without-cap, double-stamp, stale-census, double-reap, crash-mid-archive, wrong-owner lock and partial-manifest write each reach a named failing assertion |
| T10 — Byte-exact released payload | Detect host-derived package drift | Build at the same SHA on Studio and Contabo with the pinned inputs via `omp-kit repro check --artifact "$REPRO_ARTIFACT" --hosts studio,contabo-3 --commit "$RELEASE_SHA" --json`; release producer at `scripts/release-local.sh:1216-1217` | G4 | Plant host metadata in one artifact and require `REPRO_MISMATCH` |
| T11 — Versioned CLI/receipt envelopes | Prevent unparseable stdout or unsafe next action | Pin valid/invalid schemas and exit fixtures for cap/help/owner/budget/malformed/duplicate IDs; verify emitted argv, JSON stdout and diagnostic stderr | G1 | Change one field/type or contaminate JSON output; refuse the fixture |

### Gate ladder

| Gate | Replay and budget |
|---|---|
| G1 | `bun test tests/cli/checkout-owners.test.ts tests/cli/checkout-reap.test.ts tests/cli/checkout-settle.test.ts tests/cli/verify-scratch-cleanup.test.ts tests/cli/checkout-lifecycle.test.ts`; `sh tests/cli/ovnfs-shim.test.sh`; `sh tests/cli/ovnfs-legacy-cleanup.test.sh`. Target ≤90 s on hosted CI; test deadlines via fixture-process helpers. |
| G2 | `lake -d docs/plans/ovnfsleak/lean build`; from repo root `bun test tests/cli/ovnfsleak-model.test.ts`; model parity, T9 boundaries, crash states and mutation corpus on hosted CI (also daily). Target ≤120 s warm on pinned Lean toolchain; no Lean at runtime. |
| G3 | `sh tests/cli/ovnfs-leak-soak.test.sh --qualify` runs the T6 control and paired plant, rejects skips and requires both five-worker receipts; `python3 tests/cli/ovnfs-leak-soak.test.py` covers the parser/receipt selftest. At most 120 s per replay; fixture clock permits expiry without wall-clock waits. |
| G4 | Installed three-repo command at S6, T10 shipped-byte witness and §10 live sweep audit. ≤120 s per proof replay, six minutes for three serial proofs. Live sweep batches independently at ≤10 minutes each; no proof or soak delay at S5. |
| G5 | `omp-kit doctor --scope checkouts --json`, chief consumes same scoped snapshot after every hourly run; alarm on positive orphan/growth, zero observed loss tolerance, duplicate job, unavailable census or exceeded capacity. |

## 8. Formal invariants (Lean 4)

TARGET: use the verified 2026-12-21 technique pair (§10). Pin Lean in Lake and emit deterministic JSONL decisions from the compiled model. States: `Absent → Created → Stamped → Capped → Live`, then `Preserved → Removing → Removed`; retention and failed preservation leave custody intact, and controlled handoff updates ownership without removal. Model create, stamp, cap admission, activate/hand off, preserve, remove, reconcile/crash recovery, reap and census; events carry owner, lease tick, previous and observed instance/touched/content, verified artifact state and CAS outcome.

Prove `live_requires_stamp_and_cap`, `remove_requires_durable_preservation`, `no_double_reap`, `active_or_unknown_not_removed`, `stale_instance_not_removed`, `handoff_preserves_custody`, `failed_preservation_keeps_checkout` and `supersede_preserves_reachability`; removal of an instance with no unique work uses an explicit durable verified-empty/reachability receipt. External reachability, owner observation, durability and CAS are inputs, not proved properties of the daemon. T3/T4 exercise those operations. Inspect the named theorem axioms (reject `sorryAx`, including indirect dependencies) and reject `sorry`/`admit` tokens in proof code. T7 compares decisions and state after each of 10,000 fixed-seed varied-length traces against the shipped TypeScript transition surface; seed a preserve-before-remove omission and require a genuine divergence. Report step/branch counts and replay the shortest failing prefix, not a second production runtime.

**Crash boundary oracle (T3/T9).** Capture ordered write/fsync/rename/unlink traces; enumerate persistence-equivalent states at each durability boundary for stamp-before-preserve, preserve-before-remove, cap-before-reap and archive-write-before-unlink, rather than sample random kills alone. Reopen from each state under a fresh process: acknowledged stamps survive, published patch/bundle bytes and prerequisites restore, rerunning removal is idempotent, and partial archives remain invisible as complete. Feed each observed state and broker verdict to G2; exercise real temp-file, fsync, atomic rename and final-manifest ordering in an isolated fixture.

**Mutation adequacy (T9).** Independently plant the nine named faults in T9 using the existing G1/G2 consumers. Surface one applicable mutant per changed lifecycle line (guards, state/census writes and durability operations); record source line, plant, matched failing assertion or reviewer-approved semantic-equivalence/no-applied-operator explanation. Equivalent mutants do not inflate the denominator; non-equivalent surviving mutants and harness/setup failures fail G2. No claim that a sampled mutation score proves the safety invariant.

## 9. Competing approaches

- Keep daemon GC for unreachable layers and bases, not checkout TTL: daemon prune does not establish commit or worktree custody (ompkit-55qmn4).
- Manual bulk cleanup risks concurrent mutation and loses attribution across repeated names. Compare-and-remove and per-instance evidence replace name-based cleanup.
- One re-pointed service beats keeping a dead snapshot-scope runner or adding a competing service (ompkit-se3q1). The latter options fail the T4 one-writer specimen.
- A shim alone cannot enforce creation admission; a blanket creation block starves valid seats. Managed-state authority plus early guard feedback retains both enforcement and the normal workflow (ompkit-3wi2w).

## 10. As-of research, live receipt and successor

**Research, 2026-12-21.** Researcher and different-lab verifier receipts under `$HOME/.local/state/omp-kit/research/omp-kit/`: `2026-12-21-FoggyTower-ovnfsleak.json` (SHA-256 `269c842d7f5153e0f10f0757de17fcc05075cd3e79cc9749ea3e81cb4c63f98c`) and `2026-12-21-FoggyTower-ovnfsleak-verifier.json` (SHA-256 `5d6f3a103eaa8cd2ea36609c34c54784d2f4f595c4dd17c8b73cd6b75be78006`), 4/4 verified, three rejected dispositions retained. Claude Code exit cleanup/locks/stale-lock sweep → T2; wt-backup refs, force refusal and merge-tree → T3; Git worktree prune/clean/locking/porcelain → T4; CrashMonkey bounded crash-consistency fuzzing → T6/T9. Scope: precedent, not evidence that planned code passes.

**Technique-specific pair, 2026-12-21.** In the same research directory: `2026-12-21-FoggyTower-ovnfsleak-techniques.json` (SHA-256 `0eb5d23f705fc9d4b9a1563fe0574acdaeeea048aba3febb66aa2d0b24d1d6db`) and `2026-12-21-FoggyTower-ovnfsleak-techniques-verifier.json` (SHA-256 `e4a3d6702e9e3ee0af8d3a8c2bc89ee90b24297659532370a6f398e32aff0da1`). Different-lab readback: 5/5 findings, 3/3 rejected-source reasons and 4/4 skill changes verified. Check for changed evidence each review round and after seven days.

| Verified finding | Plan disposition |
|---|---|
| Lean + differential random testing (`arXiv:2407.01688`) | Adopt state machine, named kernel proof and 10,000 trace comparisons with a seeded omission (T7, §8, lifecycle-model) |
| Representative persistence-state enumeration (`arXiv:2503.01390`) | Adopt write/fsync-boundary enumeration and reopen/restore checks rather than sample random kills alone (T3/T9, §8, preserve/model) |
| Rust typestate (`arXiv:2406.09649`) | Adapt ordering to a single broker, Lean state model and TypeScript/Python checks; reject a Rust port or compile-time-typestate claim for these clients |
| Plant currently uncaught defects (`arXiv:2501.12862`) | Adopt the nine-fault lifecycle corpus and explicit consumer assertions (T9, §8) |
| Mutation coupling with one surfaced mutant per changed line (`arXiv:2103.07189`) | Adopt changed-line surfacing and equivalent-mutant filtering as adequacy evidence, not a formal safety proof (T9, §8) |

Rejected sources stay rejected: SnapCC DOI `10.1145/3718738` was inaccessible (403); `arXiv:2401.04374` and `arXiv:2311.13478` did not match the hypothesized testing topics. The four verified skill proposals route to their owners via the research receipt; this plan adopts their techniques, not a claim that any skill shipped.

**Live sweep receipt (S5, T8).** TARGET: run the §5 S4 before command for each inventoried legacy source, then invoke S5 with the installed release and authorized Studio operator. Per batch: `ovnfs ls --json`, `omp-kit checkouts census --source "$REPO" --write --json` (ompkit-hswx2), and S5 with `--audit-receipts "$RECEIPTS"` for non-mutating assertion replay. Persist release SHA, source/volume IDs, timestamped before/after snapshots, batch index/cursor and durations, held/refused IDs, kept/graduated counts, archive/bundle/ref allocated/peak bytes, excluded unknowns/reasons, preservation verification per instance, supersession decisions and exact expected/reachable OID sets. Success: same release, ≥1 eligible removal on a live nonempty cohort, 100 cap, final eligible count 0, no lost OIDs or protected removals, growth ≤0 and retained bytes within ceiling. Distinguish an empty eligible cohort from a completed drain. A partial sweep names the blocking predicates and next action; no proof-to-remove gate.

**Live [d] readback.** TARGET: attach scoped before/after `ovnfs ls --json` receipts, §10 bytes/ceiling and single-reaper receipts, and rerun receipts showing the two permission-parked IDs reclassified and their blocker cleared (docs/plans/ovnfsleak/evidence-20261221.json:47). TARGET: exercise an ordinary approved clean candidate with `omp-kit land --exact-parent "$CANDIDATE" --apply --yes --json` on freshly read main (`0ba6ea7879:src/land.ts:3421-3435,4270-4275`); capture the publication JSON, read main back for the resulting SHA and its parent, and capture exact checkout-instance disappearance and WIP ref retirement readbacks. Definition: fast means elapsed verified-push to clean checkout removal readback ≤2.5 s, the prior scan bound as a target, not end-to-end Git/network speed. Record end-to-end elapsed separately. No synthetic push to production and no claim from an unresolved blocker.

**Successor.** After the mission queue drains, the hour job and chief own alarms and retention. Re-open/route one PLAN-MISS against this plan for a new positive orphan or stale-custody event, deduped by reason and instance generation; replay the applicable T row. Chief assigns current ops ownership on duplicate job, pressure or unresolved owner; continue unaffected work and resume changed rows after evidence refresh. Feed the newly observed station failure into the plan's failure table and to lifecycle guidance; retire the prior procedure after one-job and recovery readback.

**Review log.** See [R1/GapGrill, R2 and R3 dispositions](REVIEW_r1_astra_dispositions.md). Bind a fresh non-author review of R4 against the exact bytes before admission. Conversion and kickoff lint do not establish sign-off.

## 11. Converter items

**Existing umbrella reconciliation (TARGET; plan revision does not write the tracker).** `br show ompkit-0yvlh3 --json` on 2026-12-21 read `in_review` and the original four boxes. Preserve that ID and its audit history. The §11 `leak-soak` `ACCEPTANCE:` block is the exact replacement text, including the build/live tags and commands (no second copy). Old [a] Inventory and cleanup is carried to its T8 build boxes and legacy-cruft; [b] Forced cleanup and WIP retirement stays in its T1/T2 build boxes and exit-cleanup/source-prevention; [c] changes from a multi-hour run to immediate five-concurrent-session proof in its T6 build/live boxes; [d] Live fleet cleanup and installed land readback stay in its T8/T2 live boxes, plus the one packaged reaper, store bytes/ceiling and T10 proof. No cleanup waits on [c].

After non-author plan review and before admission, the authorized existing-record owner snapshots `br show ompkit-0yvlh3 --json` (description, acceptance, receipts, comments/audit references, status and `updated_at`). Store the old description and criteria in a separate immutable revision receipt; cross-link it and Joshua's immediate-proof decision in the transition comment, not in the active build description or criteria. Obtain the current claimant/review owner's explicit rework handoff and status authority. Reconcile the active description, acceptance and build eligibility together: `br --actor '<authorized actor name>' update ompkit-0yvlh3 --if-unchanged "$UPDATED_AT" --description-file "$RECONCILED_DESC" --acceptance "$RECONCILED_LEAK_SOAK_ACCEPTANCE" --status open --assignee "" --transition-comment "$APPROVED_REWORK_COMMENT" --json`. Use the converter's emitted description from the isolated dry run for the same fence, with verbatim `paths:` and scoped `plant-parent:` declarations and no superseded acceptance. Use the exact LF-separated acceptance lines between `ACCEPTANCE:` and `NO-CLAIM:` (no trailing LF). If native policy or concurrent movement refuses the guarded transition, hold admission and re-read with the record owner; no forced bypass.

TARGET: rehearse the guarded update against a verified isolated snapshot of the actual existing native record and graph, not the fresh synthetic ID from dry-run. Run the skill's read-only conveyor harness (`skill://jeff-planning-enhanced:125-149`) on that exact mirrored ID: `readBeadFields`, `judgeItem`, `acceptanceUncoveredAtParent` and `admissibility`; require four owned paths, scoped plant-parent coverage, replayable boxes, no uncovered paths, and `ok=true`. Check actual status `open` and dependency eligibility at the eventual queue handoff. Neither the rehearsal nor dry-run launches the pipeline. Enforcer: native admission and conveyor checker; negative test: acceptance-only replay refuses `no plant-parent line`, and retaining old [c] refuses `STALE_ACCEPTANCE`.

TARGET: bind a signed review with original evidence via the native `Planning-Review:` record (`skill://jeff-planning-enhanced:149-158`); require no open objections and freeze reviewed plan bytes. Definition: independent review means its recorded reviewer is from a different lab and is neither the author nor the actual admitting seat. TARGET: rehearse on the same mirror, then the authorized ACTOR uses `omp-kit planning convert --plan "$PLAN" --mission ovnfsleak --apply --tracker-root "$TRACKER_ROOT" --actor "$ACTOR" --yes --amend-acceptance` on the approved tracker. TARGET: read back same ID, exact description and acceptance, then run `omp-kit planning convert --plan "$PLAN" --mission ovnfsleak --admit --tracker-root "$TRACKER_ROOT" --actor "$ADMITTER" --json` first on the mirror and then on the live tracker. `ADMITTER` is the actual admitting seat, distinct from both the recorded author and reviewer (`0ba6ea7879:src/planning-convert.ts:2122-2129`). Require PASS with the expected review evidence and graph bind, with no appended acceptance or duplicate issue. Enforcer: native identity, guarded state transition, conveyor and admission checks; negative test: the old [c] box, missing plant-parent or recorded reviewer acting as admitter refuses.

Shared paths: reserve command registration and README in order owner-cap → reaper/exit-cleanup (one reservation at a time) → census. For the shared checkout-reap test and executor, reserve in order preserve → reaper → census (disjoint named test blocks); no concurrent edits to their shared file. Source-prevention exclusively reserves the three TealPuma production paths and its test. Atomic exceptions: command registration/help with implementation, service executor with install/rollback template, and model with CI and differential, because a partial land exposes an incomplete interface. The ops/Tern configuration in §5 is a named external deploy handoff. Changelog names below are pre-allocation path slots: substitute `changelog.d/<allocated-ID-without-ompkit-prefix>.md` when reserving; existing `ompkit-0yvlh3` maps to `changelog.d/0yvlh3.md`. Record the exact resolved paths on the work item before edits.

```text
### checkout-owner-cap — OVNFS-OWNER1: stamp and enforce per-seat creation
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Stamped create CLI, receipt identity ledger, serialized cap at the managed broker, shell shim feedback and OS authority/enrollment handoff. Covers F1 and replaces the guard purpose of ompkit-3wi2w.
paths: src/checkout-owners.ts src/checkout-broker.ts src/checkout-owner-stamp.schema.json src/cli.ts src/commands.ts scripts/ovnfs-shim.sh scripts/install-ovnfs-broker.sh packaging/macos/ai.zeststream.ovnfs-broker.plist tests/cli/checkout-owners.test.ts tests/cli/ovnfs-shim.test.sh README.md changelog.d/ovnfsleak-owner-cap.md
plant-parent: src/cli.ts checkoutsCommand [a]
WHY: 1,925 checkouts accumulated in the measured stock without a creation cap (docs/plans/ovnfsleak/evidence-20261221.json:6).
OUTPUT: owner-stamp-and-cap
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T1 stamped slot 8, slot 9 refusal without census, concurrent admission, absolute binary and stock shell refusals; T11 typed CLI and stamp boundary: `bun test tests/cli/checkout-owners.test.ts -t '^owner-cap control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T1 grant raw managed-state access or omit the cap lock one at a time and catch the ninth-instance/stamp assertion: `bun test tests/cli/checkout-owners.test.ts -t '^owner-cap plants$'` -> rc 0
NO-CLAIM: No external unmanaged store cap or legacy removal.
```

```text
### preserve-then-reap — OVNFS-PRESERVE1: verified custody before conditionally removing
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Verified preservation, base-tree restore, conditional remove and retirement registry; frozen byte budget admission, exclusive object byte measurement and offsite verification. Covers F2, F5, F14 and F15 (ompkit-pef0a).
paths: src/checkout-reap.ts src/checkout-preservation.ts src/checkout-reap-schema.ts src/checkout-reap.schema.json tests/cli/checkout-reap.test.ts changelog.d/ovnfsleak-preserve.md
plant-parent: src/checkout-reap.ts applyCheckoutReap [a]
WHY: Pre-mutation custody for 948 checkouts and 1,910 commits (docs/plans/ovnfsleak/evidence-20261221.json:51-52).
OUTPUT: verified-custody-and-restore
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T3 checkout-base binary and ignored/private-byte restore, staged-only blob/index restore with a base-identical working file, non-HEAD roots, whitespace-divergent supersession refusal, ref conflict and alternate bundle, empty-worktree receipt, atomic archive and offsite fallback: `bun test tests/cli/checkout-reap.test.ts -t '^preserve-then-reap control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T3 missed staged-only, ignored-only or non-HEAD work, failed verification, wrong base, ref clobber, partial manifest or whitespace-only supersession false positive with named custody assertions: `bun test tests/cli/checkout-reap.test.ts -t '^preserve-then-reap plants$'` -> rc 0
NO-CLAIM: No bulk or installed removal.
```

```text
### reaper-service — OVNFS-REAPER1: replace the one checkout reaper
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: checkout-owner-cap, preserve-then-reap
existing: (new)
discovered-from: (none)
WHAT: (a) Bounded executor, cursor and receipt; package broker and reaper install assets and roll back the installation; consume owner stamps and preservation receipts. Assign Studio ops one installed reaper label, replace obsolete checkout scope and keep scratch jobs. Covers F6–F11, F13, F16 (ompkit-se3q1, ompkit-55qmn4).
paths: src/checkout-reap.ts src/checkout-reap-service.ts src/cli.ts src/commands.ts scripts/install-ovnfs-reaper.sh packaging/macos/ai.zeststream.ovnfs-reaper.plist scripts/package-release.ts src/release-assets.ts tests/cli/checkout-reap.test.ts README.md changelog.d/ovnfsleak-reaper.md
plant-parent: src/checkout-reap.ts applyCheckoutReap [a]
WHY: Disabled scope and zero removals at the prior deadline (ompkit-se3q1, ompkit-55qmn4).
OUTPUT: bounded-executor-and-one-job
INPUT: checkout-owner-cap/owner-stamp-and-cap, preserve-then-reap/verified-custody-and-restore
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T4 lease/identity/fingerprint fences, row isolation and cursor; closed release payload and broker/reaper install outside the checkout, staged ACL/enrollment and rollback; T11 schema-pinned receipts: `bun test tests/cli/checkout-reap.test.ts -t '^reaper-service control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T4 missing asset, failed bootstrap, duplicate service, name reuse, changed bytes or owner, and individual budget/error-isolation mutations with matching refusal and preserved custody: `bun test tests/cli/checkout-reap.test.ts -t '^reaper-service plants$'` -> rc 0
NO-CLAIM: Does not drain legacy backlog or alter scratch-reaper policy.
```

```text
### exit-cleanup — OVNFS-EXITCLEAN1: callable settlement and terminal cleanup
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: checkout-owner-cap, preserve-then-reap
existing: (new)
discovered-from: (none)
WHAT: (a) Settle CLI and callable contract consumed by shutdown; §4.2 broker migration for land, pipeline, checkout reads/seals/disposal and seat-job cancellation; verify scratch cleanup; same-turn retirement and WIP ancestry checks. Covers F3, F4, F12 (ompkit-i4126).
paths: src/checkout-settle.ts src/verify.ts src/land.ts src/ovnfs-land.ts src/ovnfs-checkouts.ts src/bead-pipeline.ts src/seat-job.ts src/cli.ts src/commands.ts tests/cli/checkout-settle.test.ts tests/cli/verify-scratch-cleanup.test.ts README.md changelog.d/ovnfsleak-exit-cleanup.md
plant-parent: src/verify.ts verifyBead [a]
WHY: 173 measured verify exports and interrupted lifecycle events (docs/plans/ovnfsleak/evidence-20261221.json:63).
OUTPUT: settle-api-and-exit-receipts
INPUT: checkout-owner-cap/owner-stamp-and-cap, preserve-then-reap/verified-custody-and-restore
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T2 restricted-client pipeline create/read/seal/reopen/cancel and timeout, fenced seat-job cancellation, same-turn land on fresh main, WIP ancestry and CAS, verify SIGKILL and sweep, dirty custody and handoff: `bun test tests/cli/checkout-settle.test.ts tests/cli/verify-scratch-cleanup.test.ts -t '^(exit-cleanup|verify-scratch) control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T2 raw managed route, ID-only cancellation, dirty or divergent WIP disposal, missing terminal cleanup or dead-PID sweep and exact route/custody/instance assertion: `bun test tests/cli/checkout-settle.test.ts tests/cli/verify-scratch-cleanup.test.ts -t '^(exit-cleanup|verify-scratch) plants$'` -> rc 0
NO-CLAIM: No seat-end integration, reservation, or change to verify verdicts.
```

```text
### checkout-census — OVNFS-CENSUS1: census, growth/loss guard and consumer readback
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: checkout-owner-cap, reaper-service, exit-cleanup
existing: (new)
discovered-from: (none)
WHAT: (a) Scoped census with numeric thresholds, owner/touched/size unknowns, de-duplicated lost OIDs, byte census and chief/doctor integration; consume service and terminal custody receipts. Covers F1, F3, F10, F15 (ompkit-hswx2).
paths: src/checkout-census.ts src/checkout-census.schema.json src/cli.ts src/commands.ts src/diagnostics.ts src/tick-loop.ts scripts/chief/tick-timer.sh tests/cli/checkout-reap.test.ts README.md changelog.d/ovnfsleak-census.md
plant-parent: src/cli.ts checkoutsCommand [a]
WHY: 275 unmeasured rows and missing orphan/growth indicator (ompkit-hswx2).
OUTPUT: scoped-census-and-byte-guard
INPUT: checkout-owner-cap/owner-stamp-and-cap, reaper-service/bounded-executor-and-one-job, exit-cleanup/settle-api-and-exit-receipts
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T5 growth 0/+1, loss 0/2 vs 1/2, unknown bytes vs zero, one orphan threshold and chief/doctor readback; T11 published schema and CLI refusal next action: `bun test tests/cli/checkout-reap.test.ts -t '^checkout-census control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T5 clamp orphan count to zero, coerce unknown bytes or omit expected OID; assert exact exit/verdict/denominator: `bun test tests/cli/checkout-reap.test.ts -t '^checkout-census plants$'` -> rc 0
NO-CLAIM: Census does not mutate checkout custody.
```

```text
### source-prevention — OVNFS-GUARD1: TealPuma session shutdown and creation handoff
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: checkout-owner-cap, exit-cleanup
existing: (new)
discovered-from: (none)
WHAT: (a) TealPuma owns registration at the real session_shutdown seam and routes end-seat to the exported settlement contract, checks session and respawn ownership, and routes managed creation to owner-cap. Covers F1, F3 (extensions/fleet-guard.ts:428,556-566; src/fleet-guard/seat-end.ts:63).
paths: extensions/fleet-guard.ts src/fleet-guard/seat-end.ts src/fleet-guard/checkout-lifecycle.ts tests/cli/checkout-lifecycle.test.ts changelog.d/ovnfsleak-source-prevention.md
plant-parent: extensions/fleet-guard.ts fleetGuard [a]
WHY: Dispose at actual session end, not at a label update.
OUTPUT: shutdown-and-guard-adapter
INPUT: checkout-owner-cap/owner-stamp-and-cap, exit-cleanup/settle-api-and-exit-receipts
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T2 exact shutdown settlement, unlanded preservation, foreign owner and active respawn kept; T1 stamped admission via guard: `bun test tests/cli/checkout-lifecycle.test.ts -t '^source-prevention control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T2 omit shutdown settlement or preserve before disposal; observe named leaked instance or missing custody with other cases unchanged: `bun test tests/cli/checkout-lifecycle.test.ts -t '^source-prevention plants$'` -> rc 0
NO-CLAIM: No legacy drain or independent primitive.
```

```text
### lifecycle-model — OVNFS-LEAN1: executable custody model and CI differential
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: preserve-then-reap, source-prevention, legacy-cruft
existing: (new)
discovered-from: (none)
WHAT: (a) Lean 4 model, named theorems and JSON vectors; production transition and persistence-state differential, boundary fuzz and mutation adequacy; activate G1/G2 after legacy/census/reaper and earlier control producers land. Covers I1–I4 and model handoff.
paths: docs/plans/ovnfsleak/lean/lean-toolchain docs/plans/ovnfsleak/lean/lakefile.toml docs/plans/ovnfsleak/lean/OvnfsLifecycle.lean docs/plans/ovnfsleak/lean/Main.lean docs/plans/ovnfsleak/lean/vector.schema.json tests/cli/ovnfsleak-model.test.ts .github/workflows/ci.yml
plant-parent: src/checkout-reap.ts judgeCheckoutRow [a]
WHY: Machine-check removal invariants and disagreement with decisions on released code.
OUTPUT: model-vectors-and-ci-proof
INPUT: preserve-then-reap/verified-custody-and-restore, source-prevention/shutdown-and-guard-adapter, legacy-cruft/legacy-drain-and-fixture
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T7 kernel checks and compiled vector producer: `lake -d docs/plans/ovnfsleak/lean build` -> rc 0
- [ ] [a] [build] control: T7 zero sorry or admit, named theorem axiom checks and 10,000 operation traces; T9 boundary fuzz, four ordered crash boundaries and mutation filter; T11 pinned vector schema: `bun test tests/cli/ovnfsleak-model.test.ts -t '^lifecycle-model control$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: T7 preservation-before-removal omission; T9 nine named defects and changed-line mutant report with surviving non-equivalent mutant refusal; G1 missing legacy fixture refusal: `bun test tests/cli/ovnfsleak-model.test.ts -t '^lifecycle-model plants$'` -> rc 0
NO-CLAIM: Lean is a CI dependency, not a runtime dependency.
```

```text
### leak-soak — OVNFS-SOAK1: immediate five-session proof on the installed release
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: checkout-owner-cap, exit-cleanup, reaper-service, checkout-census, source-prevention, lifecycle-model, legacy-cruft
existing: ompkit-0yvlh3
discovered-from: (none)
WHAT: (a) Inventory/cleanup evidence. (b) Forced cleanup and WIP retirement evidence. (c) Immediate five-session proof on the SOAK1 harness. (d) Live fleet cleanup, packaged install and fast clean land receipts. Definition: independent means proof outcome is not consumed by removal.
paths: scripts/ovnfs-leak-soak.py tests/cli/ovnfs-leak-soak.test.sh tests/cli/ovnfs-leak-soak.test.py changelog.d/0yvlh3.md
plant-parent: scripts/ovnfs-leak-soak.py main [a]
plant-parent: scripts/ovnfs-leak-soak.py main [b]
plant-parent: scripts/ovnfs-leak-soak.py main [c]
plant-parent: scripts/ovnfs-leak-soak.py main [d]
WHY: End-of-run totals alone cannot establish overlap, expiry, or per-commit custody.
OUTPUT: immediate-five-session-receipts
INPUT: checkout-owner-cap/owner-stamp-and-cap, exit-cleanup/settle-api-and-exit-receipts, reaper-service/bounded-executor-and-one-job, checkout-census/scoped-census-and-byte-guard, source-prevention/shutdown-and-guard-adapter, lifecycle-model/model-vectors-and-ci-proof, legacy-cruft/legacy-drain-and-fixture
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [c] [build] control: T6 non-skippable SOAK1 shell contract, mandatory control and plant receipts, five-worker overlap, lease expiry, cohort ceiling and five reachable sentinel OIDs: `sh tests/cli/ovnfs-leak-soak.test.sh --qualify` -> rc 0
- [ ] [a] [build] control: New SOAK1 inventory auditor consuming T8 before/after and custody receipts: named instance/source and age, dirty/index status, owner/session liveness, proof path, manifest plus patch/bundle or explicit abandonment reason, exact counts and live untouched: `python3 tests/cli/ovnfs-leak-soak.test.py --inventory-audit` -> rc 0
- [ ] [a] [build] planted: Planted negative: SOAK1 inventory join omits a dirty instance's preservation proof or treats a live ID as eligible; auditor detects missing receipt coverage or protected removal: `python3 tests/cli/ovnfs-leak-soak.test.py --inventory-audit --plants` -> rc 0
- [ ] [b] [build] control: SOAK1 forced-exit auditor joins T1/T2 terminal receipts to exact checkout/owner/turn and original WIP ref: same-turn land/close, main ancestry and WIP disappearance, per-seat cap/session exit, clean disposal or dirty preservation and second seat unchanged: `python3 tests/cli/ovnfs-leak-soak.test.py --forced-cleanup-audit` -> rc 0
- [ ] [b] [build] planted: Planted negative: SOAK1 forced-exit auditor drops exact instance/turn or WIP ancestry match; reject cross-seat or wrong-turn removal and divergent ref receipt: `python3 tests/cli/ovnfs-leak-soak.test.py --forced-cleanup-audit --plants` -> rc 0
- [ ] [c] [build] planted: Planted negative: T6 suppressed dead sentinel removal gives primary ORPHANED_UNLANDED plus exact correlated deltas; missing ovnfs or receipt and SKIP reject the SOAK1 qualifier: `python3 tests/cli/ovnfs-leak-soak.test.py --qualifying-proof --plants` -> rc 0
- [ ] [c] [build] control: T6 Python parser and receipt contract plus fixed-bound proof selftest: `python3 tests/cli/ovnfs-leak-soak.test.py` -> rc 0
- [ ] [c] [live] control: T6 Immediate installed three-repository proof, exactly five overlapping sessions per repo, bounded disposal, per-OID custody and zero unarchived unique bytes: `python3 scripts/ovnfs-leak-soak.py --audit-installed --workers 5 --repos companion,cfs,slg` -> rc 0
- [ ] [d] [build] control: New SOAK1 live auditor matching T2/T4/T8/T10 publication JSON to exact parent/tip and instance/WIP removal, retirement elapsed time, installed package and one reaper, custody and allocated-byte ceiling: `python3 tests/cli/ovnfs-leak-soak.test.py --live-audit-contract` -> rc 0
- [ ] [d] [build] planted: Planted negative: SOAK1 live auditor accepts plan-only land, wrong parent, source-path install or excess retained bytes; detect matching receipt refusal for each weakened match: `python3 tests/cli/ovnfs-leak-soak.test.py --live-audit-contract --plants` -> rc 0
- [ ] [d] [live] control: T2/T4/T8 Live fleet cleanup counts and bytes/ceiling, permission blockers cleared, installed package and single reaper receipts, fast clean land on current main: `python3 scripts/ovnfs-leak-soak.py --audit-live-cleanup` -> rc 0
- [ ] [d] [live] control: T10 cross-host artifact receipt for exact release SHA and host-metadata mutation refusal: `python3 scripts/ovnfs-leak-soak.py --audit-release-repro` -> rc 0
NO-CLAIM: No removal gate or duplicate harness; §5 generates the installed receipts. Producer G1 controls stay on their items as regressions. The first control overlays the changed shell test onto the exact parent, invokes the Python entrypoint with pre-existing `--workers`, `--minutes`, `--repos` and `--plant-no-reaper` arguments in both trees, and obtains both completed receipts. It rejects the parent's missing per-session overlap/OID readback or two-orphan plant, not a CLI argument/import/startup failure. A missing daemon/mount invalidates parent-red proof; qualify on a host with the isolated daemon preflight green. The four plants run the new SOAK1 comparison or receipt auditor and discriminate a named consumer assertion from unsupported flags, skips and generic nonzero exits.
```

```text
### legacy-cruft — OVNFS-CRUFT1: preserve and drain eligible legacy instances
type: task
priority: 0
labels: mission:ovnfsleak
depends-on: preserve-then-reap, reaper-service, checkout-census
existing: (new)
discovered-from: (none)
WHAT: (a) Before census and measured capacity, preflight manifest, custody-first batches and resumption, permission-row handoff, retirement and after census under explicit held-row disposition. Covers F2 and F6, F10, F15.
paths: scripts/ovnfs-legacy-cleanup.py tests/cli/ovnfs-legacy-cleanup.test.sh changelog.d/ovnfsleak-legacy.md
plant-parent: src/checkout-reap.ts archiveCheckout [a]
WHY: Backlog drain requires per-instance custody and physical storage evidence, not just a successful fixture.
OUTPUT: legacy-drain-and-fixture
INPUT: preserve-then-reap/verified-custody-and-restore, reaper-service/bounded-executor-and-one-job, checkout-census/scoped-census-and-byte-guard
ORACLE: evidence-20261221.json
ACCEPTANCE:
- [ ] [a] [build] control: T8 corrupt/clean/dirty inventory, per-ID proof path and disposition, 100/101 split, exact before/after census, floor and reserve boundaries, live/keep/unknown unchanged, resume and restore after rollback: `sh tests/cli/ovnfs-legacy-cleanup.test.sh` -> rc 0
- [ ] [a] [build] planted: Planted negative: T8 skip preserve, admit live owner, dispatch 101st or bypass headroom independently and assert matching custody/owner/batch/capacity failure: `sh tests/cli/ovnfs-legacy-cleanup.test.sh --plants` -> rc 0
NO-CLAIM: Build/fixture item supplies G1 before release. Its live receipt is audited in existing umbrella leak-soak [d], not a prerequisite for model/CI or runtime drain.
```

Planning-Review: {"reviewer":"ReviewOvnfsLeakR4b","author":"FoggyTower","evidence":"REVIEW_r4_muse.md","elapsed_minutes":3,"budget_minutes":5,"open_objections":[],"marginal_value":"high — independent fresh review of R4 against the 7 R3 objections; gates re-run, not taken on author claim.","delivery":{"kind":"independent"}}
Definition: independent means the reviewer's normalized seat differs from the plan author's seat and the admitting seat.
