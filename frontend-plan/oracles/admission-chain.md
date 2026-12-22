# Oracle: admission chain (frozen 2026-12-21)

Installed entry point: bun admit.mjs <slug> [--capture <file>] in the
visual-library checkout (admit.mjs:1-43).

- Exit 0 admitted and writes specimens/<slug>.json; exit 1 refused with
  a named refusal list; exit 2 usage.
- --capture is judge-only: it judges a capture kept elsewhere (a tampered
  copy for the refusal test), prints admitted/slug/capture/stamp/refusals
  and exits 0/1; it never writes a specimen.
- Gates, each named in refusals: SOURCE_LINE (port names a file inside its
  clone and a line whose text contains the symbol); RANKED (the id has a
  row in specimens.jsonl or augmented.jsonl for a frontier row); PARITY
  (port renders the capture to zero mismatches); PLANTED_NEGATIVE
  (`bun oracle/parity.mjs <slug> --plant` exits 1 with at least one
  mismatch); CONTRACT (rest_state, reduced_motion, a11y_equivalent and
  caption.source non-empty); AUGMENT (a frontier row with an
  augment.capture-spec carries the stage-2 slot capture and provenance).
- parity.mjs: <slug> [--augment] [--plant]; --plant changes one slot value
  (AUGMENT.plant for augmented rows, PLANT otherwise) and must fail on a
  drawn value.
- Frontier two-stage rule (PLAN_LIBRARY W3): the original ports under a
  reuse-allowing licence with author credit; the augmentation writes only
  slots the original exposes, recaptured under the augmented values.
- Admission is preset-independent: no chunk edge consumes preset output.

Chunk contract (chunk-<site>-<NN> beads, 77 total, ≤20 rows each):

- The chunk list frontend-plan/batches/chunk-<site>-<NN>.txt is the
  complete input, file order, one site per bead, disjoint across chunks.
- The bead runs the entry point per listed slug in $VISUAL_LIBRARY at the
  pinned commit 69264b007a57eeb5e709ab952c4bb9131fb1297f, or at a
  re-pinned commit recorded per the pin rule below, and writes one JSONL
  receipt line per admitted slug ({slug, commit, verdict}) to
  frontend-plan/receipts/chunk-<site>-<NN>.jsonl.
- A receipt line carrying the _tampered_ marker fails the bead's
  tamper check; the planted fixture
  frontend-plan/fixtures/defective-receipt.jsonl carries exactly that
  marker and must fail the same check.
- Pin rule: the bead records the library tree sha it ran at in every
  receipt line; a re-pin needs a Board-thread reason and the same
  archive-export counter read as the baseline.
- Gated chunks (any slug with webgpu, webgl, three, raster, png,
  glsl-fragment or opengl-3.3-core media) depend on raster-oracle and
  admit gated rows only on pinned raster capture; the per-chunk gated
  flag rides in the chunk inventory the audit bead publishes.
