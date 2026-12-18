### Changed
- **`omp-kit site score` judges the hero as an object the reader can operate, not as ink.**
  `summarize` now computes `hero_is_live_object` from the extractor's own records: the largest visual by
  area must be an informative svg/canvas (not hidden, not `role="presentation"`) with live state (canvas
  context, js, SMIL or a CSS animation; a hover transition does not count), at least one control (the
  extractor's control count inside the visual's figure/section, or a button/input/select/textarea
  overlapping the visual box on both axes - a header nav link in its vertical band is not a control),
  and a complete accessible equivalent (table/details/data link/list). The extractor now records a
  `controls` count per svg/canvas and `left`/`role` on each interactive, and separates `motion.animation`
  from a transition-only `motion.css`. `scoreExtracts`
  adds that floor axis and drops `svg_median_primitives` as a pass condition, so a bigger static chart or
  a decorative animation cannot move the score. Measured negatives: today's BTP-shaped static hero and a
  large decorative static SVG fail; a FrankenChemistry-shaped live canvas hero passes.

Bead: ompkit-vnhh82
