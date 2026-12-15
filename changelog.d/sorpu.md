### Fixed

- `writewatch census` now runs from an installed release. The subcommand shipped in every release while the producer-class registry it reads did not: `scripts/writewatch.py:552` resolves `DEFAULT_REGISTRY = Path(__file__).resolve().parent / "writewatch-producers.json"` and `:774` makes it the default for every `census`, but `scripts/package-release.ts` listed `scripts/writewatch.py` and not the registry. On the installed 0.2.202 that was `python3 -B <release>/scripts/writewatch.py census 24 --json` -> rc 1, `[Errno 2] No such file or directory: .../scripts/writewatch-producers.json`. The checkout was unaffected (rc 4, `state OVER_BUDGET`), so the code worked and only the artifact was incomplete.

This mattered past one verb: J-2026-12-14-17 requires operational work to run through the project's own installed CLI, so no schedule could consume the budget verdict from the CLI a seat actually runs, and the tick's installed-release-bound census box was unreachable.

`tests/cli/package-release.test.ts` now asserts the artifact runs rather than that a filename is listed: the registry must be present and byte-identical to the archived tree, and the staged `writewatch.py census 1 --json` must exit 0 with `state: "OK"` against an isolated state dir.
