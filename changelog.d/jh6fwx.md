### Added
- **Credit is a gate: every tool, skill and method a page recommends names its author, and Jeffrey
  Emanuel's work names him and his paid skill service.** The story data carries one `install` item per
  recommended tool — `{command_or_path, author, source_url, license}` with license
  `"open-source <SPDX id>"`, `"paid"` or `"ours"` — and a skill from his JSM library (`jsm list --json`
  `is_jeffreys: true`, snapshotted in `skills/frontend-foundations/reference/credits/jsm-skills.json`)
  also carries `paid_service_url: "https://jeffreys-skills.md"`. `site render` refuses a story that
  breaks the contract and emits the credits section itself (framing sentence plus one credited line per
  item); it refuses content that hand-writes `id="credits"`. `site check --story lessons.json` re-proves
  the same rules on the data and the page without needing a page positional, and `frontend check` runs them on `install` in
  `frontend.foundations.json`. New refusal codes: `CREDIT_MISSING`, `CREDIT_LICENSE_INVALID`,
  `CREDIT_PAID_SERVICE_MISSING`, `CREDIT_SECTION_RESERVED`, `CREDIT_NO_SECTION`,
  `CREDIT_PAGE_OMITS_AUTHOR`. The planted negatives for all six run in `omp-kit site selftest`.
- **README and `docs/credits.md` name the authors.** README gains a `## Credits` section and
  `docs/credits.md` lists every tool `docs/setup.md` tells a reader to install, with its author, use and
  source; a test greps the install commands in both documents against those lists so a new tool cannot
  arrive uncredited.
- **`config/credits/derived.json` records every kit file derived from Jeffrey Emanuel's published
  skills**, with source, license and redistribution status. `skills/jeff-planning-enhanced` now carries a
  credit header, its frontmatter no longer claims `license: MIT`, and its source and paid service are
  named; the redistribution question stays open as an owner decision rather than silently assumed. The
  two reference-site measurement records carry a root `credit` object.

Bead: ompkit-jh6fwx
