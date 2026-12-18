- **planning score checks the finished end state and its visual.** `planning score` now reads the
  configured plan file text in `scoreMission` (only when the plan exists inside the repo, bounded like
  other reads) and scores two diagnostics-only metrics: `plan_end_state` passes when the plan carries a
  markdown `End state` section with a non-empty present-tense body (future-tense markers such as
  `will`, `shall` or `going to` fail it), and `plan_end_state_visual` passes when that section carries
  an end-state visual (a markdown image, a fenced `mermaid`/`svg` block, or a link to an `.svg`,
  `.png`, `.jpg`, `.jpeg` or `.webp` diagram asset). Absent or unreadable plan text reports UNKNOWN,
  never PASS or FAIL; both metrics cite Jeffrey Emanuel's reference plan
  `frankensqlite/docs/planning/COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md` in evidence. Snapshots
  that predate the new `planText` field keep the prior metric set, and configs without the new
  targets/weights still validate. New end-state scoring and shared pure helpers live in
  `src/planning-end-state.ts` so `src/planning-score.ts` stays at its parent line count.

Bead: ompkit-wiwghk
