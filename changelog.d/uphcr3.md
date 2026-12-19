### Added

- **Story gap status is derived from the tracker at render; a gap with no bead is refused by the check.**
  `omp-kit site render` reads `story.gaps` from the page content — each gap is `{ text, bead }` — and resolves
  every bead through the local tracker (`br show <id> --json`, no network): `open` renders as `planned`,
  `in_progress` as `being built` with its assignee, and `closed` as `shipped in <release> on <date>` with the
  closing verifier, emitted as stable `data-gap-status` / `data-gap-bead` / `data-gap-release` / `data-gap-date`
  tokens, never hand-typed. A gap the tracker cannot resolve renders as `unproven`.
  `omp-kit site check` adds three rules: `R48_GAP_WITHOUT_BEAD` refuses a gap with no bead id,
  `R49_GAP_STATUS_UNDECLARED` refuses a status word outside planned/being built/shipped, and
  `R50_GAP_STATUS_DRIFT` refuses a rendered status, release, date, verifier or label that disagrees with the
  bead record (or a bead the tracker cannot resolve).

Bead: ompkit-uphcr3
