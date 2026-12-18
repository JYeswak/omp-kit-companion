### Added
- **planning convert dry-run reports beads over one product file.**
  The convert report now carries `beads_over_one_product_file` (one `{slug,
  line, product_files}` entry per executable non-epic plan item naming more
  than one product file in its WHAT, WHY, NO-CLAIM or ACCEPTANCE text) and the
  human text gains a `Beads over one product file:` section, so plans split
  before conversion. Tests and `changelog.d`/`ROADMAP.md` bookkeeping never
  count; overall and exit code are unchanged. Pure helper
  `productFileWidthReport` backs the report.
