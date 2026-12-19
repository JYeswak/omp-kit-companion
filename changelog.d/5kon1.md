### Changed

- **A seat may hold up to 5 in-progress beads, one per background lane; the 6th claim is refused naming the five.**
  The per-seat WIP limit moves from 3 to 5 (project policy `wip_limit:`, `OMP_KIT_WIP_LIMIT`, default 5),
  and rework counts toward it. The claim admission and the flywheel guard's native claim check share one
  reader, so the two paths cannot disagree.
- **WIPLIMIT1 tests live in one file; over-cap suites shrink.**
  `tests/cli/wip-limit.test.ts` consolidates the claim, bead-scoped and guard
  cases; `src/fleet-guard/bead-holds.ts` carries the bead helpers out of the
  over-cap `board-reservations.ts`. The flywheel guard, git and commands
  modules do not grow.
- **Guard contract tests match the new limit.**
  `DRAIN1` in the flywheel guard suite now proves claims within the limit pass,
  the (limit+1)th names every held bead, and re-claims pass.
- **Over-cap source modules do not grow (MODULESIZE1).**
  The bead-label surface lands at zero net lines: the conflicts helper moves to
  `bead-holds.ts`, folds absorb the new checks, and `board-reservations.ts`, the
  flywheel guard, `git.ts`, `commands.ts` and the recheck tests end at or below
  their parent sizes.
- **Path reservations are bead-scoped.**
  A same-seat overlap naming a different bead is refused; re-reserving the same bead renews the hold in
  place; `release --reason BEAD` completes only that bead's holds; refusals and checks name the covering
  bead. The land path keeps the legacy same-holder borrow. Holds written before bead labels keep the
  legacy semantics.

Bead: ompkit-5kon1
