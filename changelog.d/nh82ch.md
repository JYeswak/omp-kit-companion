- `omp-kit site new <archetype>` now writes the two decisions the story gate reads before any page, not
  just the content scaffold: the `story` spine (one thesis and 3-7 beats, each carrying finding, evidence,
  turningPoint, cost and visual) and `frontend.foundations.json` with all 30 foundations decided at
  `default`, the verifier commands to implement, and the seeded `questionsNotAsked` pass. A scaffolded
  spine is blank on purpose, so `omp-kit frontend check` refuses it until it is written; the nine
  foundations the reference table marks as human judgment stay NEEDS_JUDGE, which the owner approves by
  the digests the check prints. New flags: `--foundations` (create or merge that file), `--beats` (3-7,
  default 3), `--story` (a written spine, or a whole decisions document, used instead of the scaffold),
  `--beat` (which beat a section answers) and `--replace-story`. A differing `--story` against an already
  written spine is refused, so a scaffold never overwrites the owner's story.
- Every section the scaffold writes now names its beat (`beat-1`) and anchors to it
  (`beat-1-claim`), so a page's sections and its story beats are the same names in the same order; the
  scaffold's `scaffold` block records the beat and the decisions file it binds to.
- `omp-kit site metrics` no longer counts a browser rule it could not measure as a failed page. The
  browser tier's UNVERIFIED rules were folded into `first_pass_yield`, so a clean cohort read 0% wherever
  Playwright was absent and the coverage gap hid inside the yield. The yield now counts only failing
  static rules plus hand edits, and the report carries `browser_unverified_sites` as coverage beside it.
