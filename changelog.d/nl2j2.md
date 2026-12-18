### Fixed

- The visual extractor reads a canvas's rest state from its fallback text (via `textContent`; a canvas's children are never laid out, so `innerText` was always empty) or from a static `<svg>` in the same figure (the scene renderer emits its rest drawing beside the canvas). Every canvas scene scored `rest_state` false before this.
