### Fixed
- `omp-kit scratch` no longer keeps finished background sessions' scratch alive just because their parent seat is still running. A new allocation can reuse that reservation once the child's session is confirmed ended and its scratch is unused. Active or unverified users, open files, holds, and untransferred evidence still block reclamation.
