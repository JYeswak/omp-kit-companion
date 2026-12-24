### Added
- Plan conversion now requires a machine-readable runtime contract (`omp.runtime-contract.v1`) with a language and reason, explicit async yes/no with asupersync, and allowed other languages with path and reason; a missing block, missing language, or non-Rust language without a Joshua decision id in the ledger is refused.
- One shared file-extension table and path matcher checks new product files at conveyor admission and land, refusing disallowed languages with the exact fix line; existing repositories with no block receive a transition warning.
- A real c2612a-closet plan fixture is now refused at plan conversion as the red test for the runtime contract gate.
