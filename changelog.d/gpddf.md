### Added

- `omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR` runs one fresh review round: copies the plan and the repo README into a fresh scratch, spawns one reviewer session with the pinned refine prompt, extracts the reviewer text from the `omp -p --mode json` event stream and counts bulleted or numbered list items as findings, reruns once with the overshoot sentence when under 25, and appends the round row to `rounds.jsonl`.
