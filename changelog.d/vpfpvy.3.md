### Fixed

- `omp-kit heavy` no longer consults host load when deciding admission: an occupied slot still defers with `RESOURCE_DEFERRED`, and a free slot still admits, at any load average.
- The load sample is still reported: a refused call prints the bounded `LOAD_DIAGNOSIS` summary and retains the private census, but the sample never stops another process.
- Per-job runtime budgets are unchanged: a job that exceeds its own `--max-runtime` is still stopped with `RUNTIME_BUDGET_EXCEEDED`; only the load-selected stop of other ledger rows is gone.
