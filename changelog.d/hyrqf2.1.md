### Fixed
- **site render carries no host identity, byte-identical across seats.**
  Removed the `<meta name="rendered-by">` tag (it embedded `AGENT_NAME`)
  from `scripts/site/render.mjs`, so `renderSite(content)` returns
  identical bytes regardless of `AGENT_NAME`, `HOSTNAME`, `USER`, `HOME`,
  `TZ` or locale. `tests/cli/site-render.test.ts` (`REPROXM1-render`)
  renders the same content under two different host-identity
  environments (plus one fully unset) and asserts byte-identical output
  with no `rendered-by` marker and neither seat name; the test reads the
  module through `SITE_RENDER_MODULE` so `plant-parent.sh` can replay it
  against the parent renderer, where it fails by assertion.
