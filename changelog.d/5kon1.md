### Changed

- **A seat may hold up to 5 in-progress beads, one per background lane; the 6th claim is refused naming the five.**
  The per-seat WIP limit moves from 3 to 5 (project policy `wip_limit:`, `OMP_KIT_WIP_LIMIT`, default 5),
  and rework counts toward it. The claim admission and the flywheel guard's native claim check share one
  reader, so the two paths cannot disagree.
- **Path reservations are bead-scoped.**
  A same-seat overlap naming a different bead is refused; re-reserving the same bead renews the hold in
  place; `release --reason BEAD` completes only that bead's holds; refusals and checks name the covering
  bead. The land path keeps the legacy same-holder borrow. Holds written before bead labels keep the
  legacy semantics.

Bead: ompkit-5kon1
