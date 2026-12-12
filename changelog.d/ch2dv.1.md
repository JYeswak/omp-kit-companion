### Fixed

- The pane `br` shim no longer calls the retired Agent Mail CLI. Pane identity is still the
  `AGENT_NAME` binding the shim already required, and tracker-path custody is now read from the
  Board through the kit's own `reservations --path` verb (`BR_SHIM_TRACKER_RESERVED` and the
  restricted DB-only export lease are unchanged). A write on a machine without Agent Mail no
  longer refuses every tracker mutation.
- `scripts/install-agent-bin.sh` installs `agent-bin/br` from an installed release (it refuses a
  development checkout), the archive installer runs it after placing the release, and `doctor`
  now refuses any link whose resolved target is not that release's `scripts/br-shim.sh`, even when
  the bytes match.
