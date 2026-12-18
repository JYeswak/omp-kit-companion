### Added
- **`omp-kit site render` dispatches spec-v2 catalogue visuals from the hero and instrument_section slots.**
  `checkInstrumentSlot` sends a named id (or `id@version`) that is a spec-v2 catalogue item (hero_flow,
  figure_flow, diagram_set, canvas_scene, plate) through `scripts/site/visuals.mjs` and emits the full
  `<figure>` with `data-visual`, `data-instrument`, the data digest, the `inst-fallback` accessible
  equivalent and the canvas/script layer; spec-v1 instrument ids keep their own contract path. A live
  canvas is named (`role="img" aria-label`) instead of `aria-hidden`, so R41 does not read an informative
  exhibit as hidden. `omp-kit site new hero` now scaffolds focal `hero_flow@1` with a hero_flow instrument
  (two frames, eight labelled items, three controls) instead of the supported, unadvertised `state_machine@2`.

Bead: ompkit-wkbp6d
