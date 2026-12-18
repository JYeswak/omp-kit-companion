### Added

- **Planning kickoff refuses a plan with no `## Tests` table or a row missing
  why/how/gate/kill evidence (`TESTS_TABLE_MISSING` /
  `TESTS_ROW_INCOMPLETE`).** `src/planning-tests.ts` adds a pure
  `parseTestsTable`/`checkTestsTable` pair (one row per behaviour with columns
  what, why, how, gate, kill evidence); `checkKickoff`/`runPlanningKickoff`
  accept `{ requireTestsTable: true }` and fold the Tests verdict into
  `overall`, `data.tests` and errors without changing the default gate.

Bead: ompkit-i1p0zd.1
