### Fixed

- `fleet-guard` now refuses `write`/`edit` tool calls targeting tracked files in a canonical checkout, naming `ovnfs new --name <n>` as the isolated-checkout fix before write ownership can auto-reserve the path; private ovnfs-style checkouts and `var/agent-tmp/` owned scratch remain allowed. The control test replays an actual write tool call against a tracked canonical file and both allowed paths.
