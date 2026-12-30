# Portable Lean wave 1

This package pins the exact toolchain in `lean-toolchain`, has no Lake
dependencies, and uses a preprovisioned `ELAN_HOME`. A missing exact toolchain
is refused instead of downloaded during replay. Stock installs never need Lean.

From the repository root:

```sh
bun run --cwd formal/lean wave1:check --family bootstrap --mode model
bun run --cwd formal/lean wave1:check --mode registry-control
bun run --cwd formal/lean wave1:check --mode audit-plant --plant sorry --json
bun run --cwd formal/lean wave1:check --mode audit-plant --plant native-decide --json
bun run --cwd formal/lean wave1:check --mode audit-plant --plant local-axiom --json
```

`model` builds the core `OmpKit` library, audits every registered declaration's
transitive axioms (allowing only `propext`, `Classical.choice`, and
`Quot.sound`), compares the family oracle `--emit` output byte-for-byte with
`tests/fixtures/lean/<family>.json`, and replays the bank through the oracle
with exact echoed family, input, order, and row count.

`registry-control` adds a temporary fixture family with only its own files,
proves it builds, audits, emits, and answers without editing shared package
files, verifies protocol refusals for zero/malformed/missing/extra rows, and
checks invalid registry entries refuse.

`audit-plant` compiles each fixture plant separately, keeps the unmodified
bootstrap control clean, and requires the exact transitive axiom (`sorryAx`,
the generated `native_decide` native axiom, or `plantedLocalAxiom`).

The separate `Challenge` library is explicitly selected with
`lake build Challenge` and is never imported by production Proof, Oracle, or
Audit. The only registry is `formal/lean/comparator/*.json`.
