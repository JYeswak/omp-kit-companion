### Fixed
- **land: patch mode inserts `Authored-On` inside the message's trailer block instead of appending a
  new paragraph after it.** A candidate message whose trailers (`Bead:`, `Deploy-Step:`, ...) were its
  last paragraph landed with `Authored-On:` as a separate final paragraph, so
  `git interpret-trailers --parse` no longer saw the original trailers and the commit gate refused
  `DEPLOY_STEP_MISSING` on a message that carried one. Patch mode now uses the same `insertLandTrailers`
  placement as the checkout-provenance path; a message with no trailer block still gets the trailer
  appended as its own paragraph with the body unchanged.

Bead: ompkit-m3ibh
