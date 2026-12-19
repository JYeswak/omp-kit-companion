### Added

- **Plan register checker enforces typed dispositions for every plan unknown.**
  `scripts/check-plan-register.py` proves each of the 20 consolidated questions and every
  open shape (stale-epoch refusal, quiescence bar, tick/event ordering) in
  `docs/rust-port/REQUIREMENTS.md` carries a stable id and exactly one disposition, that
  each disposition resolves (`--resolve`) to a live bead, a named gate, or a recorded
  assumption with a falsifier, and that `docs/rust-port/ROUND-LOG.md` names each review
  round's model, verdict, and disposition (`--rounds`). A fixture row with a TBD cell or
  an unresolved bead id is refused naming the row.

Bead: ompkit-0ckbe.16
