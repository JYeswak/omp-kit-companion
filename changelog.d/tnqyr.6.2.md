### Fixed

- **`omp-kit project add` mints seat names natively, with no Agent Mail call.** Names are deterministic and unique against the existing roster and the Board's actors, a requested `--model` pin is still written to the roster entry, roster names are reused on resume, and undo no longer calls Agent Mail (`ompkit-tnqyr.6.2`).
- Keep `src/project-add.ts` and `tests/cli/project-add.test.ts` at their parent module-size ceilings by moving the native mint helpers and NOAMADD1 cases into dedicated files.
