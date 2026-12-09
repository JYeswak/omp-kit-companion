### Added
- `scripts/bead-oracle.py` decides, for every open and in_review bead, whether its acceptance can be machine-verified at all: a box with no `-> expected` result, acceptance with no box, an `in_review` bead whose own text names no commit that is an ancestor of the target revision. It prints one line and a JSON report, exits 1 while any bead fails, and runs the whole tracker in about 7 s. (ompkit-apirm)
- A cited path that does not exist yet is reported as `path_noted` and never counted as a failure: a build bead correctly names the artifact it will create. (ompkit-apirm)
