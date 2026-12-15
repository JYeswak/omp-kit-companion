### Fixed

- `br update <id> --claim` compares the requesting actor to a bead's stored assignee case-insensitively, matching the existing release and owned-bead checks, so a seat stored under a different spelling of its own name is no longer refused its own dispatched bead. A claim by a genuinely different seat is still refused `unsafe_custody`.
