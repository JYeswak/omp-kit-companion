### Fixed

- An activation that measured no live canary wrote no `canary` key at all, so a host could not say why its
  first-running-canary timestamp was missing. Measured on this Studio on 2026-12-14: `kit-update-job-8c8c1304-*`
  was `status UPDATED`, `activeVersion 0.2.198`, `launcher null` with **no `canary` key**, and
  `kit-update-job-fc0a5cc6-*` was the same shape for 0.2.197; no `canary/` directory exists under the state root,
  so `writeCanaryPass` had never run here. "Not due" and "silently skipped" were the same bytes.
- Every activation receipt now carries an explicit verdict: `PASS`, `FAILED` with the reason, or `NOT_MEASURED`
  with the reason it could not be measured (`no omp launcher`, `no active version`). The upgrade notice names
  which one it is, so a host that measured nothing is never reported as passing.
- `receiptCanaryVerdict(receipt)` reads a written receipt's verdict and returns `null` when it carries none — a
  record written before this change — which means unknown, never a pass. `isCanaryPass(verdict)` is true only for
  `PASS`, so `NOT_MEASURED`, `FAILED` and an unreadable verdict can never count as a running canary.
- A run whose apply returns no active version cannot resolve a release store, so it takes the relink-failure path
  and carries no canary key at all: there is no activation to observe, and `NOT_MEASURED` would be the wrong fact.
- 5 new tests in `tests/cli/kit-update-job.test.ts` (5 pass, 0 fail, 24 assertions; the whole canary group is 8
  pass, 0 fail, 32 assertions) and the CANARYPASS1 no-launcher test moved to the new contract. The new tests fail
  on the unchanged tree (`Export named 'isCanaryPass' not found`, rc 1). Planted mutant — a missing launcher
  returns `PASS` — fails box [a] at rc 1 with 4 pass; reverted, rc 0 again. The file runs 38 pass, 3 fail, and all
  three failures are 5-second timeouts under host load: each passes in isolation (rc 0, 1 pass, 0 fail), and the
  same timeout class reproduced on an unmodified pre-change checkout (`KITUPDATEOMP1-once`, 5004 ms). Bead:
  ompkit-o6nsk.
