# Oracle: preset contract (frozen 2026-12-21)

Source of truth for the preset-contract bead.

- Decision J-2026-12-18-56: each reference becomes one kit preset; BTP
  renders once per ranked preset at 390 and 1440 for the pick.
- Four grammars in A-D order (btp-hero/v3/refs/references.json:4): hero
  as instrument, computed values with receipts, the pushable wheel,
  terminal type scale.
- Four preset specs exist (btp-hero/v3/presets/): asupersync, flywheel,
  frankentui, frankenchemistry, plus brand-tokens, index, select.
- derive_presets.py refuses output carrying the reference's words, asset
  URLs, colours or font names; --check derives in memory and exits 1 on
  any difference (derive_presets.py:5,19,205-209).
- Installed render verb (src/site.ts:71-84): `omp-kit site render
  <content.json> <out.html>` only, no --ref flag today (`--ref`
  unregistered, exit 2); `site directions` is unregistered (exit 2).
  J-2026-12-18-56 mandates the `site render --ref <slug>` contract
  (one direction per ranked preset at 390 and 1440); the preset bead
  lands it over derived preset JSON, and the positional call shape
  keeps working with the flag absent.
- The positional call shape keeps working: the existing fixture call
  replays unchanged.
- Typography is measured reference metrics (pairs/big in
  derive_presets.py) with brand families substituted; a reference family
  in branded output fails the rights gate. The planted fixture
  frontend-plan/fixtures/defective-preset.json names a reference family
  and must fail that gate.
