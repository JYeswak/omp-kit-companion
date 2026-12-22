**VERDICT: OBJECTIONS — NOT READY.** The isolated conversion is CLEAN, but the plan has material admission, execution and preservation gaps.

### Critical

1. **§7, PLAN:187–189; KICKOFF.md:21–26.** G4 still requires a four-hour soak receipt, and the kickoff permits 4–5 sessions. Remove the four-hour requirement everywhere; require exactly five concurrent sessions with immediate proof and cleanup independent of proof completion.

2. **§11, PLAN:269,289,309,329,349,369.** All nine dependency edges lack `INPUT:` contracts. Admission reports `UNNECESSARY_DEPENDENCY` for edges without required artifacts (`src/planning-convert.ts:1867–1880`). Add producer/output inputs. Also fix ordering: exit-cleanup needs preservation; legacy-cruft needs census; leak-soak needs source-prevention. Remove the owner-cap control’s dependency on the downstream census (PLAN:239).

3. **§11, PLAN:232–234,252–254,272–274,292–294,312–314,332–334,372–380.** Declared paths cannot deliver seven items:
   - Owner-cap omits `src/commands.ts` and `scripts/ovnfs-shim.sh`.
   - Preserve, reaper and census omit their shared `tests/cli/checkout-reap.test.ts`; none of their named selectors exist at the pin.
   - Reaper omits the executor and actual service configuration; the chief script is absent from the pinned tree.
   - Exit-cleanup omits CLI registration, `src/bead-pipeline.ts`, and both new tests.
   - Census omits CLI registration and chief integration.
   - Source-prevention omits `src/fleet-guard/{seat-end,checkout-lifecycle}.ts` and its new test.
   - Legacy-cruft omits its new shell test.

   Declare exact write paths, coordinate shared files, justify atomic exceptions and assign external service changes explicitly. Missing new acceptance paths are detected by `src/bead-pipeline.ts:3079–3097`.

4. **§4.1–4.3, PLAN:69–83,103–107,131–136.** Removal is fenced only by touched time, yet **946 rows lack that value** (`evidence-20261221.json:15`). Existing removal omits the fence when absent (`src/checkout-reap.ts:488–493`). Require checkout-instance identity (`ovnfs rm --if-id`), fresh unchanged-content and owner checks, fail-closed unknowns, and planted name-reuse/missing-timestamp races. Verify restoration against the actual diff base, not an assumed HEAD; `ovnfs diff --help` says the default is the checkout base. Cover divergent HEAD, untracked/binary data and conflicting preserved refs.

5. **§7–8, PLAN:179–199.** No converter item owns the Lean model, Lake project, differential test or CI wiring. G1’s glob matches none of the declared implementation tests; G2 does not run `lake build` or the differential. Assign these paths and executable control/plant boxes, model handoff, failed preservation and liveness, and wire the actual gate commands.

### Major

6. **§11, PLAN:292–300,325–340.** No other item literally declares TealPuma’s reserved paths, but exit-cleanup also claims seat-end settlement. Make source-prevention the exclusive owner of all three reserved paths and have exit-cleanup expose its callable contract. Replace `setLabel` with the actual shutdown seam (`extensions/fleet-guard.ts:428,556–566`; `src/fleet-guard/seat-end.ts:63`). All eight parent path/symbol pairs exist, but this one tests a label rather than disposal.

7. **§4.2, §11, PLAN:92–100,121–126,345–361.** An eight-hour unexpired lease is defined as live, so the two-minute SIGKILL scenario cannot demonstrate reaping without an explicit lease-expiry mechanism. Use controlled time or a bounded test lease, a five-worker overlap barrier, and per-sentinel reachability checks. Add installed three-repository proof; the current control names only companion. Make the negative differ solely by its mutation and assert the specific orphan failure rather than accepting any rc 1.

8. **§6–7, §11, PLAN:157–185,259–260,279–280,299–300,319–320,339–340,379–380.** Generic T-row references do not prove all invariants. Add literal boundary specimens and causal negatives for cap 8/9, lease expiry, live/keep/unknown owners, failed archive verification, fresh write races, duplicate service, budget exhaustion, pipeline cancellation, census thresholds and batch 100/101. Specify the growth ceiling, lost-commit denominator and recovery for F5/F10. The existing archive explicitly rejects empty patches (`src/checkout-reap.ts:296–299`), so test the safe empty-worktree branch separately.

9. **§1, §10, PLAN:12–19,215–220; skills.json:3,35–36,90–91,544–545.** Research is explicitly pending; the required dated verified Lean/fuzz/mutation briefs are absent. Blanket §7 coverage does not supply CLI output, schema, fuzz or reproducibility boxes. Correct dirty count **1,632 → 1,631** (`evidence-20261221.json:11`), substantiate the unmatched-session measurement, replace machine-local citations with portable evidence and remove undefined `R5` (PLAN:312). Regenerate skills against revised bytes.

10. **§5–6, §10–11, PLAN:140–173,219–220,365–381.** Missing delivery-station map, measured close-rate baseline, rollback commands/tests, end-state visual, critical path and executable live-cleanup receipt. The legacy fixture alone cannot establish live drainage. Add explicit install, recovery, live execution/readback and successor ownership without introducing a soak gate. Record independent review only after objections are resolved.

### Evidence

Reviewed SHA-256 `e3da7d08ab4e55cb31b04f8d4fd33f54a69a61cd2f7648cf8814f165646ac060`, matching `skills.json`; checkout HEAD matches pin `a8a166a536065cf203157630ce75574505e9d053`.

```sh
cd /Users/josh/checkouts/ovnfsleak-plan &&
omp-kit planning convert --plan docs/plans/ovnfsleak/PLAN_OVNFSLEAK_v1.md \
  --mission ovnfsleak --dry-run \
  --db /Users/josh/Developer/omp-kit/var/agent-tmp/ovnfsleak-review.18755/db --json
```

**rc 0 · CLEAN · 8 parsed · 8 created · 9 including parent · 9 edges · 0 cycles · 0 lint findings.** Seven multi-product warnings; station pre-mortem `NOT_MEASURED`. Kickoff check rc 0/PASS. Scratch released (`deleted:true`).

Actual admission, future acceptance commands and live cleanup remain **UNVERIFIED**. No plan or live tracker edits.
