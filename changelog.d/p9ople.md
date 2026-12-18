### Fixed

- `site render`: instrument-class catalogue figures (`compare_bars@2`, `state_machine@2`, `timeline_rail@2`, `console@2`, `meter@2`, `xy_plot@2`, `ledger@2`, `diff@2`) used in a `claim.figure` or `gallery` now render through the instrument renderer. Extracting an `<svg>` from the instrument html dropped its `.inst` stylesheet scope (the chart drew unstyled) and emptied the four instruments that are not SVG.
- `site render`: a canvas in a figure is sized by CSS like the rest svg (`figure canvas{max-width:100%;height:auto}`); at 390 px the 640 px canvas made the page 656 px wide. Diagram figures carry `.fig-diagram` and are hidden below 40rem, where the readable `.inst-fallback` list is shown instead of a 1320-unit drawing shrunk to a 3.5 px-labelled strip.
- `renderDiagram`'s accessible equivalent names the node labels, not their ids (`New session`, not `n2`), and drops the `(pending)` state word that reached readers on small screens.
- `R41_ROLE_ARIA_MISMATCH` judges the visual elements of a figure rather than the whole block: a decorative `aria-hidden` drawing beside the named visual does not make an informative figure hidden.
- `contrast_pair` keeps its delta label inside the viewBox (it was drawn below the bottom edge and clipped), and `timeline_rail` gives its list an `aria-label`.
- The extractor accepts any `.inst-fallback` element as the accessible equivalent: the meter's fallback is a `<p>` (one sentence), the rest are lists, and matching only `ul/ol` scored it missing.
- Declared `R_DENSITY_UNDER_FLOOR` in `refusals.json`: the visual renderer already returned the code, but without a declaration `render.mjs` threw `undeclared refusal` and crashed instead of refusing an under-dense item (found on a three-node `sequence_rail`).
