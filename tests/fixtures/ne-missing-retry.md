# Negative evidence fixture

A ledger whose only entry carries six of the seven fields: it has no Retry-condition, so
`scripts/check-negative-evidence.sh` must refuse it.

## NE-13 (2026-12-06) — planted entry with no Retry-condition
- Hypothesis: a refuted claim can be recorded without saying when it may be retried.
- Minimal repro / experiment: run the ledger check over this file.
- Expected signal (if hypothesis true): the check exits 0.
- Result (measured, inline): the check exits 1 and names `Retry-condition:` as missing.
- Verdict: REFUTED
- Evidence: ompkit-1vuzx; this fixture.
