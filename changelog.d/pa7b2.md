### Fixed
- **loop-close: generated acceptance boxes conform to the outcome grammar.** Since
  OUTCOMEGRAMMAR1 (7f2a5e7931), the loop-close lifecycle-gap and red-service [a]
  boxes ended their outcome with `-> rc 0: <prose>`, which `bead_lint.py` refuses
  as free prose after an rc outcome, so the real `br-create-lint.py` rejected
  every generated create (LOOPCLOSEFIX1 red on main, blocking fresh-gate pushes
  that select loop-close). The two templates now end the outcome at `;` (where
  `EXPECTED_CLAUSE` ends), and `loop-close.test.ts` loads its module through
  `LOOP_CLOSE_MODULE` so plant-parent can replay the parent module.

Bead: ompkit-pa7b2
