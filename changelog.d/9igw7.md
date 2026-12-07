### Fixed
- The update and extensions test fixtures now copy source trees with plain reads and writes, so they pass inside an `ovnfs` checkout, where Bun's recursive `cpSync` to a local disk fails with ENOTSUP. The N+2 update journey also pins the real OMP package's own launcher, so it no longer depends on a host wrapper that needs the real `HOME`.
