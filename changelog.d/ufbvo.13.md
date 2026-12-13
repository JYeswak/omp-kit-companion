### Fixed
- Preflight test exports preserve staged version changes and original Git provenance, including when the initial commit is empty. Only the boolean `export-subst` attribute expands markers; `export-subst=set` stays literal, as in `git archive`.
