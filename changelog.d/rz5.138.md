### Fixed

- `omp-kit land`'s canonical catch-up after a verified publication no longer fetches: it binds local main to the exact hosted commit it already proved, merging from local objects only, taking the converge lock without waiting, and keeping the ref compare-and-swap and index/worktree safety. A busy lock or a moved ref is a typed deferral (`CONVERGE_BUSY`, `LOCAL_REF_MOVED`) reported beside the published result, and peer-staged bytes on a candidate path are never overwritten. One live land spent 143.341 s here after 0.598 s of hosted verification; this path makes it local-only.
