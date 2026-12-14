- A commit published on any freshly fetched remote branch now counts as published, not only one
  reachable from `origin/main`. The only push BRANCHGUARD1 permits is a `wip/<agent>/<slug>`
  branch, so the old main-only ancestry test refused every candidate the kit lets a seat publish
  and the self-replay receipt could never be written before land. A commit on no remote branch
  still refuses, and a failed fetch still fails closed as UNKNOWN.
