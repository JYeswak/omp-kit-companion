# Rust nightly evidence pack

Every nightly Rust run produces one JSON evidence pack. A pack is accepted only
when every required receipt is present, PASS, and proved remotely (`Selected
worker: contabo-N` plus `Remote command finished: exit=0`); a missing receipt
never rounds up to green.

Schema (`validateNightlyEvidencePack` in `src/rust-lane.ts`):

```json
{
  "schema": 1,
  "run_id": "nightly-<date>",
  "revision": "<commit sha>",
  "gates": [
    {
      "gate": "G1",
      "status": "PASS",
      "command": "RCH_VISIBILITY=verbose rch exec -- cargo fmt --all -- --check",
      "rc": 0,
      "worker": "contabo-1",
      "remote_finished": true,
      "output_sha256": "<sha256>"
    }
  ],
  "hyperfine": {
    "status": "PASS",
    "command": "RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 -p pipeline-harness --test hyperfine-band",
    "baseline_ms": 100.0,
    "candidate_ms": 101.0,
    "band_pct": 5.0
  },
  "shards": [
    {
      "shard": "cargo-test-workspace",
      "status": "PASS",
      "rc": 0,
      "command": "RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 --workspace",
      "output_sha256": "<sha256>"
    }
  ]
}
```

- `gates` must carry exactly the G1-G11 gate receipts from `RUST_GATE_DEFINITIONS`
  (`G1 fmt`, `G2 clippy`, `G3 no-unsafe`, `G4 deps`, `G5 standalone`, `G6 unit`,
  `G7 lab`, `G8 conformance`, `G9 miri`, `G10 fuzz-smoke`, `G11 hyperfine`).
- `hyperfine` is the measured no-regression receipt and must be present and PASS.
- `shards` must carry at least one per-shard receipt; every shard must be PASS at
  rc 0. No verdict exists without complete evidence from every shard.
- Missing gates, hyperfine, or shards make the pack `complete: false` and name the
  missing item in `missing[]`; failed items are named in `failed[]`.
