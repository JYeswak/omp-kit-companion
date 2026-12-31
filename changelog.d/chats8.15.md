### Added

- Scoped canonical-issue identity (`src/planlink-identity.ts`): bind one effect repo plus its configured mission to the approved plan blob, canonical file/slug, and native tracker issue independent of caller-supplied `external_ref`. Unknown slugs, multiple or stale candidates, and foreign refs refuse instead of minting authority.
