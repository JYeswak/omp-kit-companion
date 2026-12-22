# Oracle: publish gate (frozen 2026-12-21)

- B05 names the release owners: the BTP owner and the Cloudflare
  custodian, Joshua where an exact protected effect needs it.
- Generation and ordinary testing from owned inputs continue without B05;
  release and deploy wait for it.
- Installed publish verb: `omp-kit site publish <dist> --project
  <pages-project> [--preview]`; refuses unless the owner-approved story,
  picked direction, passing truth/composition/accessibility reviews, and
  site and frontend checks hold for the exact page bytes.
- Refusal codes (probed 2026-12-21): missing dist exits 2; a page whose
  receipts fail level 1 never reaches publish.
- Review receipts aggregate per page digest from the receipts store
  (default .omp-kit/site-reviews/receipts.json, or the --dir the render
  receipt names); level 1 needs 3 distinct passing seats, zero failing.
- Control pair (must pass): frontend-plan/fixtures/publish-control-page.html
  with frontend-plan/fixtures/publish-control-receipts/receipts.json
  (3 passing seats) shows level 1 with exit 0.
- Mutation pair (must fail): frontend-plan/fixtures/publish-mutation-page.html
  with frontend-plan/fixtures/publish-mutation-receipts/receipts.json
  (single author-session self-review) shows level 1 with exit 1.
- The release receipt names both route digests plus both approvals (2
  digest lines). The planted fixture
  frontend-plan/fixtures/defective-publish-receipts.json names one
  digest and must fail the two-digest check.
- Private preview is loopback serve only; any public bytes without B05
  receipts fail the hold check.
