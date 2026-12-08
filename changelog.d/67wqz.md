### Fixed
- `tests/cli/storage-root-gate.test.sh` treats a retired Agent Mail (`AGENT_MAIL_RETIRED` from `am guard install`) as a skip for the hook-chain replay instead of a failure, keeping the touch-free storage-root gate proof green.
