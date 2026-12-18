### Fixed

- `omp-kit site visual render` now renders the four advertised instrument items (`compare_bars`, `ledger`, `xy_plot`, `console`) through the spec-v1 instrument renderer, and every standalone figure carries the version the v2 catalogue declares (`compare_bars@2`, diagrams at `@1`). Before, the verb refused every instrument with `R34_VISUAL_NOT_IN_CATALOG`, so a page could not take its hero instrument from the catalogue as the visuals plan requires.
