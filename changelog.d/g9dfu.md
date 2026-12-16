### Added

- `kitlib` now has one shared, probeable tool catalog: `scripts/kitlib-tools.tsv` with TypeScript (`catalogReport`) and Python (`catalog_report`) readers plus `omp-kit tools catalog --profile ... --json`. It reports available, missing and unknown tools with versions, skills and install hints, can search name/job/skill/profile with `--query` and list uncatalogued PATH executables with `--discover`, and refuses duplicate or malformed rows instead of dropping them.
- The catalog refuses a retired tool name (`RETIRED_TOOL`) instead of recommending a dead surface; `cass` is removed in favor of `omp archive`.
- The catalog now names the installed FrankenSuite CLIs: `fw`, `ft`, `fmd`, `focr`, `ftts`, `fsqlite` and `frankenmermaid`.
- The catalog now names the core CLIs every agent uses: `git`, `gh`, `bun`, `uv`, `cargo`, `rustc`, `tmux` and `fzf`.
