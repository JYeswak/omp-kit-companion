### Fixed

- **Scratch reaper no longer follows symlinks into blocked mounts (REAPSYMLINK1).** Root discovery,
  quarantine dir discovery and candidate enumeration check `lstat`-based symlink guards (new
  `src/scratch-symlink-guards.ts`) and blocked-mount prefixes before any `stat`/`realpath`/`readdir`
  on a path, so a launchd worker can no longer block in `openat` on a mount the probes marked
  blocked. Real directories scan identically; a symlinked scratch entry still reports
  `session-is-symlink SKIP`.

Bead: ompkit-jfh5rv
