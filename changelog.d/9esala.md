### Fixed
- **Planning convert refuses a plan that yields zero items and zero unparseable blocks.**
  A whole legacy-shaped plan (plain `###` headings with WHAT/WHY/ACCEPTANCE but no fenced
  ` ```text ` block) used to convert to nothing with an empty FINDINGS report. `runPlanningConvert`
  now reports a typed `NO_PLAN_ITEMS` item finding naming that executable items must sit inside a
  fenced ` ```text ` block and marks the report `overall: REFUSED` (nonzero exit), in both
  dry-run and apply paths.

Bead: ompkit-9esala
