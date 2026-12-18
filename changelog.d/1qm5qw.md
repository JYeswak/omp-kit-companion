### Added

- **`omp-kit site publish <dist> --project <pages-project> [--preview]` is the only deploy path for a kit site.**
  It refuses before any `wrangler` call unless, for the exact page digest, the owner-approved story digest matches
  the `story` block in `frontend.foundations.json`, the owner picked one of 2–4 rendered directions, every site
  review receipt for that digest is a valid pass (any fail or `HOLD` refuses and names the review) with truth,
  composition and accessibility passes present, and `site check` and `frontend check` pass. Only then does
  `wrangler pages deploy` run, recording the exact dist and page digests.
- **`omp-kit site score` says "floors met" and never "PASS".** The score measures counts and sizes, not quality.

Bead: ompkit-1qm5qw
