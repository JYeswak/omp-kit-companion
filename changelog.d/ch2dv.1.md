### Fixed

- The pane `br` shim no longer calls the retired Agent Mail CLI. Pane identity is still the
  `AGENT_NAME` binding the shim already required, and tracker-path custody is now read from the
  Board through the kit's own `reservations --path` verb (`BR_SHIM_TRACKER_RESERVED` and the
  restricted DB-only export lease are unchanged). A write on a machine without Agent Mail no
  longer refuses every tracker mutation.
- Installs and updates pin `agent-bin/br` to the active release. Undo restores the prior link
  only when the recorded targets still match. Seat startup no longer rewrites the link, and
  doctor rejects even byte-identical shim targets outside the active release.
