# Oracle: denominator and baseline (frozen 2026-12-21)

Pinned library commit 69264b007a57eeb5e709ab952c4bb9131fb1297f.

- library/specimens.jsonl: 755 rows, 755 distinct IDs, 15 Jeff sites.
- library/augmented.jsonl: 480 rows, 478 distinct IDs, 17 frontier sites.
- Union: 1,235 candidate rows, 1,233 distinct IDs, 32 sites.
- Duplicate frontier IDs (2): aug/physics-notebook/orbital-mechanics/kepler,
  aug/physics-notebook/orbital-mechanics/gravity. Audit drops the second
  occurrence and keeps the first.
- Study-only rows (12): particle-playground 8 (no licence; CERN Open Data
  code undeclared) and llm-transparency-tool 4 (CC-BY-NC-4.0). PLAN_LIBRARY
  W3 design: permissive licences only (MIT, Apache-2.0, BSD, CC-BY); never
  NC or no licence; particle-playground and llm-transparency-tool are
  study-only.
- Counter: /Volumes/ZestWork/visual-library/count_library.mjs (not
  scripts/); admitted means every admission field holds.
- Baseline: 290 admitted on clean archive export of the pinned commit (27
  stale); 317 admitted in the working tree.
- Specimen files: 317 files hold 306 distinct IDs (11 file-level dupes,
  including ConfigurationPlot twice); the counter dedupes by ID.
- Per-site pinned counts: classic-patents 242; franken-sim 93;
  annus-mirabilis 92; asupersync 63; mcp-agent-mail 57; frankensqlite 45;
  agent-flywheel 61; frankentui 23; jeffrey-emanuel 19; jeffreysprompts 16;
  franken-chemistry 13; brennerbot 10; eidetic-engine 9; franken-markdown 6;
  franken-ocr 6; realethersim 128; matterviz 110; physics-notebook 69;
  bn-lab-simulations 40; physics-lab 21; tensorium 18;
  transformer-explainer 18; distill-communicating 12; distill-figure 12;
  transformer-debugger 11; llm-atlas 8; particle-playground 8;
  llm-neuron-atlas 7; bertviz 7; modellens 5; llm-transparency-tool 4;
  glassbox 2.
- Raster-oracle-gated rows (per-chunk flags ride in the chunk inventory
  the audit bead publishes; gated chunks depend on raster-oracle):
  classic-patents 5 raster; franken-sim 6 webgl; annus-mirabilis 4
  raster; mcp-agent-mail 12 raster plus frankensqlite 1 raster;
  frankentui 3 raster; jeffrey-emanuel 2 webgl; jeffreysprompts 12 png;
  franken-chemistry 4 webgl; agent-flywheel 1 canvas-WebGL; plus
  webgpu, three, glsl-fragment and opengl rows across frontier sites.
