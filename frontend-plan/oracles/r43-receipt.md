# Oracle: session-bound reviewer receipts (frozen 2026-12-21)

- Pages carry no renderer identity: no rendered-by meta, no seat name,
  no session string in page bytes. Byte parity holds across machines
  because the bytes name nothing about their maker: the R43 fix binds
  authorship in receipts, never in page bytes.
- A render receipt binds the author session to the page digest; a review
  receipt binds a reviewer session to the same digest. Digest and page
  lookups both run through `bun scripts/site/review.mjs show` with an
  explicit `--level 1` quorum of three distinct sessions.
- Observed 2026-12-21 from the repo root, all exit codes named:
  - digest lookup over the control set exits 0 with three passing seats
    (`frontend-plan/fixtures/r43-session-control/receipts.json`: one render
    receipt plus three review receipts from fable-1, astra-1, joshua-1 on
    three distinct sessions against page digest
    b02de6ffb916aece94b35f7168cc75852e4a5cf0e96f4f67ff61054a4c2df5c7,
    queried by its first twelve hex digits b02de6ffb916);
  - digest lookup over a store whose prefix matches two full digests exits 1
    with R43_AMBIGUOUS_DIGEST and no counting (established 2026-12-21 in
    scripts/site/review.mjs; replayed by frontend-plan/replay/r43.mjs
    --m mixed-digest, which exits 0; the same probe against the parent
    module exits 1 with the prefix aggregated);
  - page-bound show of the identity-free page against the tampered binding
    exits 1 with ok false (render receipt digest zeros, reviews still bind
    the true page digest);
  - page-bound show against the mutation set exits 1: the joshua-1 receipt
    shares the author session, and lookup mode compares no sessions yet, so
    the run is refused as identity-free (valid 0 of 4) rather than with a
    named code;
  - `record` of a review against the identity-free page exits 1 with
    R43_REVIEW_RECEIPT_MISSING_OR_STALE (the page names no rendered-by seat,
    so no non-author receipt can be established);
  - `record-render` is not a subcommand and exits 2 with SITE_ARGS usage.
- Recorded gap the wave-1 bead closes, evidence split from target: digest
  lookup over the mutation set exits 0 with 3 passing seats (reviewer
  sessions go uncompared, so the same-author session counts toward
  quorum); page-bound show of the identity-free page against the same set
  exits 1 with valid 0 and no named code. The bead adds the session
  comparison to digest and page lookup: a reviewer session matching the author session is refused, quorum falls below three, and the run exits
  1 with R43_SAME_SESSION. Digest lookup over the tampered store exits 0
  with ok true and passing 3 (the reviews bind the digest but no render
  receipt in the store does); the bead adds the render-binding check to
  digest lookup with the R43_MISSING_BINDING refusal, checked before the
  session comparison. The remaining gaps are review recording on
  identity-free pages and author render-receipt production. The tampered
  refusal and the control-set digest quorum keep passing unchanged.
- The mutation set carries exactly one same-author-session review receipt
  (joshua-1 on the author session); the control set carries three reviews
  on three sessions distinct from the author session.
- Addendum (2026-12-21 revision; observations above unchanged): the wave-1
  bead lands the lookup behaviors the acceptance pins. Page lookups derive
  the author session from the render receipt in the same store, so pages
  stay identity-free and the author session is never a page byte. A
  reviewer session matching the author session is refused with the named
  code R43_SAME_SESSION in digest and page lookup: quorum falls below
  three and the run exits 1. A store whose render receipt digest matches no
  page digest is refused with the distinct named code R43_TAMPERED_BINDING
  in page lookup and exits 1. Digest lookup refuses a queried digest that
  no render receipt in the same store binds with the distinct named code
  R43_MISSING_BINDING and exits 1 (tamper needs page bytes, so the
  page-tampering code stays page-only). Successor wave (not wave-1; pairs with the B04-gated story wave): `record-render <page> --dir <store>` writes (upserts
  by digest) the author render receipt from AGENT_NAME plus the harness
  session and exits 0 with author_session; `record` of a review on an
  identity-free page binds through the store's render receipt instead of
  page meta (same-session review records are refused with
  R43_SAME_SESSION) and exits 0 with ok.
