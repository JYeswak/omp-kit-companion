feat: frontend foundations measure copy against a budget

- Check open words per page and section, sentence and paragraph length, repeated sentences, banned phrases, and forbidden punctuation with `copy-check.mjs` as the F18 verifier. Folded copy must meet the same style rules without counting toward open words.
- Start with the example budget for general and technical readers. Pass the previous report with `--baseline` to reject growth or a missing page.
- Run `omp-kit frontend check --selftest --copy-only` to replay the 17 copy-budget fixtures, including folded copy, baseline checks, and symlink execution.
