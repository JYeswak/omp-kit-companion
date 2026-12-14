### Fixed

- The release preflight still refused a same-day stable release after Joshua retired that cadence
  (J-2026-12-14-03), so every hourly autocut tick from 03:38 to 09:43 on 2026-12-14 returned `WAIT` with
  `RELEASE_CADENCE_WAIT` while main already carried version 0.2.200 and a stored main-role PASS. The one
  throttle is gone: `release_preflight_cadence` no longer refuses on `TODAY`, `scripts/release-local.sh` and
  `scripts/autocut.sh` reach their cut, and a caller that passes `--hotfix-decision J-YYYY-MM-DD-NN` still gets
  that decision recorded as `RELEASE_CADENCE_HOTFIX`. Every other gate is unchanged, so an unqualified cut is
  still refused by the exact-tree PASS, hosted CI, signing, provenance, verify and install-smoke checks; the
  hosted clock is still read so an unreadable or future `published_at` stays a hard error rather than a silent
  waiver.
