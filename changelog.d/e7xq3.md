### Fixed

- The kit-update post-install check now runs a postcheck profile (matcher proofs, manifest check, and the live scenario suite) instead of the full multi-minute test ladder; a failing live check still rolls the install back.
- Kit updates no longer fail their install check when the live skillpick service rewrites its corpus state mid-check. Those paths are now denied to the isolated test like the other live-producer namespaces, so a change there is attributed to the live service instead of reported as an operator-file failure. The legacy `skillpick/query-log.jsonl` log path gets the same treatment as one exact file, never the whole `skillpick/` directory, so a change to a sibling file still fails. Without the fence, or for any other path, the failure still stands.
