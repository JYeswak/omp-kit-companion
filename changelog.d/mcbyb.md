### Fixed
- **pre-push: the fresh gate refuses a candidate only for an affected test the candidate turned
  red.** A suite already red on `main` was selected as affected for every candidate whose import
  graph reached it, so the push died for a cause the candidate did not create (RELEASE_ROLE_DRIFT:
  `tests/cli/release-verdict-reuse.test.sh` fails 4 pass / 10 fail identically on the unmodified tip,
  because `br` is not on the qualification `PATH`). Each failing affected test is now re-run on an
  exact export of the base commit (`scripts/base-red.ts`): a suite red there is reported as
  `BASE_RED <path>` and does not refuse the push; a suite the candidate turned red is
  `TURNED_RED` and refuses; a base the gate could not export or run is `BASE_UNKNOWN` and refuses.
  The ledger row names the excused tests (`base_red.named` / `base_red.unknown`), so a reader can
  tell "nothing failed" from "the failure predates the candidate".

Bead: ompkit-mcbyb
