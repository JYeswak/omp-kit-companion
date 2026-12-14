The published land schema now describes `exact_parent_rebase_successor`, the field `src/land.ts` emits on a
`LAND_EXACT_PARENT_REBASED_NEEDS_REVIEW` hold. Before this change a hold that lost `base` or carried a null
`candidate` validated clean, and `omp-kit schema --json` could not describe what the tool emits. The schema
declares `candidate`/`base`/`root_candidate` as strings and `parent`/`tree` as string-or-null, matching the nulls
`src/land.ts` writes when its fresh `rev-parse` fails.

`tests/cli/pr-ci-gate.test.ts` runs `expectLandSchema` on both LANDAUTHCOMPOSE1 branches and adds two planted
mutants (dropped `base`, null `candidate`) that must be named. With the schema entry removed and the test kept,
the dropped-`base` mutant passes, so the assertion cannot pass on the old schema.
