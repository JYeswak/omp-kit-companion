# Provenance — spec v1

What was measured, with what, and what is still unmeasured.

## Method

`scripts/site/extract.mjs` in `omp-kit-companion` is the single extractor. One implementation,
two drivers: today the harness browser evaluates `EXTRACT_SRC`; the CLI wraps the same function
with Playwright on the Linux workers.

Coverage is **asserted, not claimed**. The extractor emits:

- `coverage.elements_total` and `elements_recorded` — must be equal (each element contributes
  exactly one record);
- `coverage.sheets[]` with `accessible: true|false` — every unreachable stylesheet is named in
  `inaccessible_sheets`, so a cross-origin sheet cannot be silently skipped;
- `coverage.rules_walked` vs `rules_declared_toplevel`.

## Runs (2026-12-17, 1365×768, dpr 1)

| | frankenchemistry.com | frankentui.com |
|---|---|---|
| elements recorded / total | 4,336 / 4,336 | 3,807 / 3,807 |
| sheets accessible | 3 of 3 | 6 of 6 |
| rules walked (incl. media/imports) | 1,358 | 3,331 |
| inaccessible sheets | 0 | 0 |
| custom properties | 47 | 414 |
| distinct colours rendered | 228 | 113 |
| distinct (property, value) pairs | 1,073 | 692 |
| `@keyframes` | 7 | 10 |
| canvases / inline SVG / raster img | 1 / 148 / 0 | 0 / many / gallery only |
| live animations at rest | 0 | 116 |
| elements with a transition | 404 | 822 |
| document scrollWidth / viewport | 1365 / 1365 | 1355 / 1365 |

Raw output: `reference/franken/frankenchemistry.json`, `reference/franken/frankentui.json`.

## Four corrections the data forced

1. **`system-ui` is not the failure.** frankentui.com renders `ui-sans-serif, system-ui` for its
   own h1 and body and is still one of the best pages in the corpus. The failure is an
   *undeclared* face. The locked stance in `SKILL.md` was corrected accordingly, with this
   measurement as its source.
2. **Tables are not universal.** frankenchemistry renders zero tables; frankentui renders two
   comparison tables. `compare` is an optional archetype, not a required section.
3. **Sizes are fluid.** frankenchemistry's computed sizes are fractional (11.84, 13.76, 15.04px)
   because the scale is `clamp()`/`vw`-based. A spec must store the clamp formula, not the
   computed pixel at one viewport. `tokens.json` stores the formula with the measured pixel as
   evidence.
4. **Even the reference has minor element overflow.** frankenchemistry has 12 elements whose
   content exceeds their box by 6–31px at 1440 (plot labels). Our gate is document-level
   overflow at 200% text (R12), not per-element pixel variance; the extractor records the list
   so a regression can be told from a reference behaviour.

## What is still unmeasured

- **Interaction states** — hover, focus, active, disabled, and open/closed for every control.
  The extractor reads the resting DOM only.
- **Scroll behaviour** — sticky regions, scroll-linked animation, and reveal triggers are
  counted but not modelled.
- **Narrow viewports** — this run is 1365 only. 320/390/768 extraction is required before the
  layout contract is derived from data rather than from our own page.
- **Content truth** — the extractor proves structure and style; it cannot prove a sentence.

## Validation

`bun reference/spec/v1/validate.mjs` → `{"ok":true,"stats":{"tokens":45,"codes":32,
"archetypes":8,"instruments":8},"errors":[]}`. It refuses an unsourced token, a duplicate code,
an archetype with no required slots, an archetype naming an unknown refusal, and an instrument
missing its rest state, motion or accessible equivalent.
