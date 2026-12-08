# Fixture: one live stopgap with a malformed bead suffix

| Script | Invoked by | What it does | Retiring bead | Status |
|---|---|---|---|---|
| `lane-queue.sh` | OMP queue-* lane services | Per-lane queue loop | `ompkit-fzkta` (SERVEON1) | live |
| `route.py` + `lane-routes.json` | pipe-run-thr.sh | Per-role model pick | `ompkit-fzkta!` (SERVEON1) | live |
| `andon.py` | pipe-run-thr.sh, resume-one.sh | Stop-the-line | `ompkit-q99zz` (FLOORANDON1) | live |
| `lane-old.sh` | nothing (superseded) | Old chain |  | retired |
