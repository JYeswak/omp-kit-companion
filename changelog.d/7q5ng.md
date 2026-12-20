### Fixed

- **fleet-guard: refusal instructions point at Board reserve.** `WRITE_OWN_NO_IDENTITY`
  now tells callers to set `AGENT_NAME` to their Board seat identity and reserve with
  `omp-kit reserve <path> --reason <bead> --project <repo>`; the `WRITE_OWN_UNRESERVED`
  and `BYPASS_ENV` refusals give the same Board-native reserve command instead of the
  retired Agent Mail `am file_reservations reserve` and MCP `file_reservation_paths`
  instructions. Guard checks, refusal codes, reservations, and hazard controls are
  unchanged.

Bead: ompkit-7q5ng
