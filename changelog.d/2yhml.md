### Fixed

- **verify: a `planted:` witness that passes identically at the parent and the
  landed commit is refused `VACUOUS_WITNESS`.** Only `[build]` boxes starting
  with `planted:` are witnesses; `control:` boxes, unchanged-neighbour checks
  and `[landed]`/`[live]`/`[after]` boxes are never replayed at the parent. A
  witness that already runs against the parent (`scripts/plant-parent.sh`, a
  `.plant-parent.`/`.plant-absent.` copy path, or `PLANT_PARENT`) is judged
  from its bound receipt — the export replay's own rc and output — and only an
  observed assertion failure there discriminates; intent alone never does. Any
  other passing witness is replayed once against an export of the landed
  commit's first parent and must differ there. An unreadable parent, a setup
  error with no assertion, or an incomplete run is `UNJUDGED`: the close is
  blocked with no tracker act, never a pass. A bead with no planted witness is
  not refused by this gate.

Bead: ompkit-2yhml
