TESTTIER1: one measured tier table (scripts/test-tiers.json, regenerated from a main-role verdict record) and a gate
that respects it: tier0 and every changed file run locally, an untouched tier2 file is named and queued for the
release batch instead of slowing every push, and scripts/test-tiers.ts check refuses a declared file with no tier so
none can be silently unrun (ompkit-88zln).

The README keeps no new paragraph: the file sits at the corpus p75 size budget (54810 of 54872 bytes), so the
table's contract lives in the script header and this note instead.

Rework (#185981): the tier filter now runs before `files`/`focused_selection` are captured, so a queued tier2 file is
never counted as selected or ran and never reaches `FRESH_GATE_PASSED_OUT`; `tests/cli/test-tiers.test.ts` drives the
real `run_affected_tests` with a fixture tier table and fails on the pre-fix ordering (FILES=2, heavy in SEL, measured).

Timeout fix (#186105): tests/cli/test-tiers.test.ts declares setDefaultTimeout(fixtureDeadlineS(30) * 1000) so the run_affected_tests integration case no longer inherits bun's 5 s default; measured 52.9 s at load 1.76 factor vs ~3.2 s runtime.
