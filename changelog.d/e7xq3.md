### Fixed

- The kit-update post-install check now runs a postcheck profile (matcher proofs, manifest check, and the live scenario suite) instead of the full multi-minute test ladder; a failing live check still rolls the install back.
