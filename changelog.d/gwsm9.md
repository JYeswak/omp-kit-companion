### Fixed
- Bind the `board-reservations` fake Board to `127.0.0.1` so ephemeral test ports can no longer be shadowed by long-lived loopback listeners, ending the BOARDLIVE-S4 reservation flakes.
