### Fixed
- The fresh-gate test fixture now copies `scripts/` and `.github/` trees with plain reads and writes (`copyTreeSync`), so it passes inside an `ovnfs` checkout, where Bun's recursive `cpSync` fails with ENOTSUP at the first nested subdirectory.
