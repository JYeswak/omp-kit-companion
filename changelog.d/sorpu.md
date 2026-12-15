### Fixed

- `writewatch census` now runs from an installed release. The subcommand shipped in every release while the producer-class registry it reads did not: `scripts/writewatch.py:552` resolves the registry beside itself and `:774` makes it the default for every `census`, but `scripts/package-release.ts` listed the script and not the registry. On the installed 0.2.202 that was `writewatch census 24 --json` -> rc 1, `[Errno 2] No such file or directory: .../scripts/writewatch-producers.json`. The checkout was unaffected (rc 4, `OVER_BUDGET`), so the code worked and only the artifact was incomplete.

That mattered past one verb: every operational step is supposed to run through the project's own installed CLI, and no schedule could consume the storage budget verdict from the CLI a seat actually runs while the artifact could not start the subcommand.

`tests/cli/package-release.test.ts` now asserts the artifact works rather than that a filename is listed. The registry must be present and byte-identical to the archived tree, and the staged `census` must classify a recorded event into its named class - not merely exit 0, since a registry with an empty class list loads cleanly and reports OK over an empty window.
