# Oracle: render smoke pin (frozen 2026-12-21)

- The committed render verb renders the committed content fixture to a
  full page and refuses content it cannot fill with a named code.
- Observed 2026-12-21 from the repo root, exit codes named:
  `scripts/site/fixtures/content.btp.json` renders with exit 0, spec v1,
  20033 bytes to `frontend-plan/fixtures/smoke-good.html` (byte-identical
  to the committed page on re-render); `scripts/site/check.mjs` over the
  rendered page exits 0 with passed 33 of total 33;
  `frontend-plan/fixtures/content-empty.json` refuses with exit 3 and code
  R22_SECTION_NO_ARTIFACT.
- The refusal writes no output bytes: the verb leaves the output path
  untouched, so `frontend-plan/fixtures/smoke-empty.html` is a committed
  empty placeholder that replays at 0 bytes after every refusal run.
- The smoke receipt `frontend-plan/receipts/render-smoke.json` pins the
  executed behavior: render exit 0, refusal exit 3 with the named code,
  checker 33 of 33, render bytes and spec. The jq consistency predicate
  in the acceptance replays exit 0 over it and exit 1 over the committed
  corrupted receipt `frontend-plan/fixtures/corrupt-smoke-receipt.json`.
- Addendum (2026-12-21 revision; observations above unchanged): the wave-1
  bead rewrites the receipt with one added marker field,
  `pinned_by: render-smoke`, beside the seven executed values. The
  extended jq predicate in the acceptance requires all eight fields,
  including the named refusal code, so the pre-bead receipt (seven fields)
  fails the predicate and the bead's rewrite passes it.
