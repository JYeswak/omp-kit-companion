### Fixed

- The release package now ships `scripts/site/scenes/` (the five scene modules, `render.mjs` and `client.iife.js`): 0.2.218 included `visuals.mjs` without them, so `site visual render scene_*` and `site selftest` failed from the installed binary with `Cannot find module './scenes/render.mjs'`. The packaging test now walks `visuals.mjs` into the scenes directory and the client bundle it reads.
