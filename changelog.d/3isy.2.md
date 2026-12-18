POSTCHECKQUEUE1 (ompkit-3isy.2): the hand-fed lane queues are live state during a kit-update postcheck.
`~/.local/state/omp-kit/triage/queue-HOT.txt`, `queue-HOT2.txt`, `queue-COLD.txt`, `queue-COLD2.txt` and
`queue-REMOTE.txt` are written by the chief (append) and `lane-queue.sh` (pop) while the lane layer is live
(docs/conveyor-stopgaps.md, docs/factory-floor-map.md P1). A postcheck taken during a cut flagged one of them
as a protected operator change and ended PARTIAL. `operator-snapshot.ts` now carries
`LANE_QUEUE_PRODUCERS`: an explicit mapping of those five exact state-root paths to their declared producers
(`chief`, `lane-queue.sh`), and only those exact paths anchor at themselves as live state. `triage/` as a
directory, an unregistered sibling (`queue-UNKNOWN.txt`), a nested path, a suffix look-alike
(`queue-HOT.txt.bak`) and a top-level look-alike stay watched and still fail the postcheck.

Limit stated, not implied: a queue file is a plain bead-id list, so the kit cannot verify which process wrote
it. The exemption is exact-path plus declared producer; a write by an unknown producer to one of the five
registered paths is indistinguishable from its producer and is not caught by the postcheck. Retiring the
hand-fed queues is SERVEON1 (ompkit-fzkta).
