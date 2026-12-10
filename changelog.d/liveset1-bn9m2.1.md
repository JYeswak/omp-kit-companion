### Fixed
- The `fleet liveset` CLI fixture now owns its tmux response with a fixture-local no-server shim, so a long host socket path no longer fails the report-only control; named plants still prove an unrecognized tmux error and a required-but-unavailable tmux seat fail closed with `LIVESET_SNAPSHOT_INCOMPLETE`. (ompkit-liveset1-bn9m2.1)
