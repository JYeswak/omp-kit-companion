### Added
- **Story before pixels: `frontend-foundations` starts with the page's story and the gate refuses a decisions file without one.**
  `SKILL.md` workflow opens at step 0 (Joshua, 2026-12-18, J-2026-12-18-27): write `story` in
  `frontend.foundations.json` before any foundation, token or render — one `thesis`, 3-7 ordered `beats`,
  each with `finding`, `evidence`, `turningPoint`, `cost` and `visual`. `references/foundations.md` carries
  the owner question bank Q13 (what should the reader believe after ten seconds, which finding proves it,
  and what did it cost to learn). `check.mjs` refuses a decisions file whose `story` block is missing, has
  a blank thesis, fewer or more than 3-7 beats, or a beat without `evidence` and `visual`, naming the
  field and Q13; the selftest fixture gains a complete story spine and two story negatives. `init.mjs`
  now merges into an existing `frontend.foundations.json` (keeping its `story` and choices) instead
  of refusing, so step 0's story survives step 1.

Bead: ompkit-l4x8rk
