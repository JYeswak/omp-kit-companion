### Fixed
- A bead pipeline role that exits with an error and no result now records its real cause as the failure reason: the role's own terminal error, or else the end of its error output with `fleet-guard:` banner lines removed. Before, the reason was the banner at the start of the output, so the attempt log named the wrong cause.
