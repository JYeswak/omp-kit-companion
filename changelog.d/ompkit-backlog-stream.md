### Fixed
- **skill-mine coverage reads a rule backlog of any size instead of refusing everything past 8 MiB.**
  `loadCoverageBacklog` read the whole file under an 8 MiB whole-file cap; the chief's append-only backlog
  passed that bound (8,390,134 bytes, 7,824 rows, measured 2026-12-17) and every run then refused with
  `INVALID_BACKLOG: backlog exceeds 8388608 bytes`, so no seat could measure rule coverage and `ompkit-nmke9`'s
  live readback box could not pass. The reader now streams the log in 1 MiB chunks (a `StringDecoder` keeps
  multi-byte characters intact across chunk boundaries) and bounds one record rather than the file:
  `COVERAGE_BACKLOG_LINE_BYTES_CAP` (1 MiB per line, refused with the line number and the path) plus a 1 GiB
  total sanity ceiling. Every existing refusal is unchanged: absent path, unreadable file, invalid JSON and a
  non-object row keep their messages, and a missing rule still exits 1 naming it.

Bead: ompkit-backlog-stream-0ym68
