### Added

- **review: an approval binds the acceptance and the change, so `land` closes its own bead
  (AUTHORVERIFY1, `ompkit-az30ri`).** `omp-kit review approve <bead> --export <sha>` records the
  reviewer, the acceptance digest and the change identity in the kit state dir; `omp-kit verify`
  recomputes both at the close and refuses `ACCEPTANCE_CHANGED_SINCE_APPROVAL`,
  `APPROVAL_BY_AUTHOR`, `APPROVAL_BINDS_OTHER_DIFF` (a tree-identical re-parent is admitted) and
  `GATE_APPROVAL_REQUIRED` for test, oracle, gate or authority changes. An author-run close of a bead
  with no record fails closed with the reviewer's exact command as its remedy; a non-author close keeps
  its legacy path, and a stale record refuses every actor.
- **land closes its own bead.** After `land` publishes, the kit runs verify at the published sha and
  closes the bead its `Bead:` trailer names, reporting `published but not closed: <code>` when verify
  refuses; `[v]` judgement boxes and `[live]`/`[after]` readbacks still require a non-author.
