### Changed
- **`omp-kit site score` judges the hero as an object the reader can operate, not as ink.**
  `summarize` now computes `hero_is_live_object` from the extractor's own records: the largest visual by
  area must be an informative svg/canvas (not hidden, not `role="presentation"`) with live state (canvas
  context or js/css/smil motion), at least one control (the record's control count, or an interactive
  inside its box), and a complete accessible equivalent (table/details/data link/list). `scoreExtracts`
  adds that floor axis and drops `svg_median_primitives` as a pass condition, so a bigger static chart or
  a decorative animation cannot move the score. Measured negatives: today's BTP-shaped static hero and a
  large decorative static SVG fail; a FrankenChemistry-shaped live canvas hero passes.

Bead: ompkit-vnhh82
