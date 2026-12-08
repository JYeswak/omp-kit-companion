### Fixed

- The pre-review commit-format gate now requires the `Bead:` trailer to be the final message line, not merely somewhere in the closing paragraph: a signoff or any text after the trailer sends the candidate back to the builder before any reviewer spawns, matching the builder packet's "ends with the trailer line" contract. Covered by `tests/pipeline/review-ready.test.ts`, with a closing-paragraph regression test in `tests/pipeline/commit-format.test.ts`.
