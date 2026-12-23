---
status: current
---

# Conveyor role diagnostics and token budgets

`omp-kit pipeline run` accepts one explicit token cap per role:

- `--builder-max-tokens N` overrides `PIPELINE_BUILDER_MAX_TOKENS`.
- `--reviewer-max-tokens N` overrides `PIPELINE_REVIEWER_MAX_TOKENS`.
- `--verifier-max-tokens N` overrides `PIPELINE_VERIFIER_MAX_TOKENS`.

Roles run with no token cap by default. A flag or environment value must be a positive
integer; a zero, negative or non-numeric value is refused as `INVALID_BUDGET` rather
than silently becoming unbounded.

When a role process fails, its ledger record keeps the spawned `argv` and the tail of
the child's `stderr`. A provider refusal, role failure, timeout, missing result or
budget park names the failed model and the `--<role>-model` flag to change it. When no
Board channel is set, the detail also names `--board-channel` and
`PIPELINE_BOARD_CHANNEL`; a budget park names `--<role>-max-tokens` and the matching
`PIPELINE_<ROLE>_MAX_TOKENS` variable.

When a role is given a comma-separated model list, a provider refusal or unavailable
error with no result advances to the next model in the list. A role that wrote a
result (including REWORK or FAIL), a timeout, and a clean exit never fall back.
