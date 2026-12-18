- A verification box that expects zero failures (`0 fail`, `prints 0 fail`, `failures=0`) is now satisfied by a
  successful silent run (empty output, `rc 0`) as well as by the literal summary. A checker whose success output
  is silence (a pass/fail linter) used to be unverifiable: the conveyor refused a correct candidate with
  `summary 0 fail: not found`. Non-empty output must still match the literal expectation, a non-zero count still
  requires its literal summary, and a failed exit still fails.
