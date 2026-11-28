### Fixed
- When an acknowledged or silent Git push is followed by a stale `origin/main` observation, `omp-kit land` checks the exact remote ref once more without another push. If publication still cannot be proven, it reports an unverified result instead of telling the operator the push failed.
