# Contabo fleet budget (CONTABO1, ompkit-0ckbe.22)

The Contabo fleet is a shared allocation with explicit per-lane budgets and
refusal floors, not assumed free capacity. Four workers, 14 slots total
(contabo-1: 2; contabo-2/3/4: 4 each). The Rust port and the TS release lane
compete for the same slots with no reservation and no floor agreement; this
document is the agreement, and `scripts/check-contabo-budget.py` is the
pre-dispatch probe that enforces it.

Principle: budgets are evaluated at admission time, never as fixed GiB
figures. Free space drifts within a day (measured −4 GB fleet-wide
2026-12-09), so a floor is a rule plus a refusal band, and a refusal names the
worker and its free bytes while the other workers stay eligible. A capacity
refusal is never debugged as a compiler failure that was never allowed
to start. The daemon's own exec-time refusal remains binding; the probe is
advisory and never overrides it.

## Lanes

| lane | work | slot ceiling | disk floor | warning-state use | review by |
|---|---|---|---|---|---|
| rust-gate | port G1–G11 per-crate gates, `cargo -j 2` | 2 | rule=`rch-build-headroom` unit=`gb` value=`30.0` source=`rch daemon RCH-I001` | never: a warning worker may be selection-refused mid-build | 2027-02-01 |
| nightly-matrix | port nightly matrix across workers | 4 | rule=`rch-build-headroom` unit=`gb` value=`30.0` source=`rch daemon RCH-I001` | never; serialise while fewer than 2 slots are admissible | 2027-02-01 |
| ts-release | `scripts/full-suite-remote.py` shards | 14 | rule=`ts-suite-floor` unit=`gib` value=`3.0` source=`scripts/full-suite-remote.py MIN_FREE_KIB` | yes: the suite floor sits ~17 GB below the warning band; warning here is disk-only with circuits closed, and each shard is refused individually below the floor | 2027-02-01 |

rust-gate (2) + nightly-matrix (4) cap at 6 concurrent slots, so ts-release
keeps at least 8 whenever every lane runs. ts-release may use all 14 when the
other lanes are idle.

## Rules

| rule | unit | value | source file | applies to |
|---|---|---|---|---|
| `rch-build-headroom` | gb | 30.0 | rch daemon RCH-I001 refusal text (compiled-in default; absent from `$HOME/.config/rch/config.toml`) | rust-gate, nightly-matrix |
| `ts-suite-floor` | gib | 3.0 | `scripts/full-suite-remote.py` `MIN_FREE_KIB` | ts-release |
| `ts-suite-avail` | gib | 1.5 | `scripts/full-suite-remote.py` `MIN_AVAILABLE_KIB` | ts-release |
| `warning_avail_pct` | pct | 15.0 | `$HOME/.config/rch/config.toml` `[remediation.disk_pressure]` | advisory |
| `critical_avail_pct` | pct | 5.0 | `$HOME/.config/rch/config.toml` `[remediation.disk_pressure]` | advisory |
| `min_disk_free_gb` | gb | 5.0 | `$HOME/.config/rch/config.toml` `[admission]` | advisory |
| `min_free_gb` | gb | 10.0 | `$HOME/.config/rch/config.toml` `[selection]` | advisory |

Unit note: the probe compares daemon-reported free GB against the 30 figure
from RCH-I001. If the daemon counts GiB there, the comparison is lenient by
~7%; the daemon's exec-time refusal still binds.

## Two floors on the same fleet

A worker can be eligible for a TS shard and inadmissible for a Rust build in
the same second: the suite admits at 3 GiB, the Rust path at 30 GB (10x
apart). The probe prints both verdicts in the same worker row, so a refusal
is attributed to the floor that fired, never to one "healthy" verdict.

## Refusal taxonomy

The probe classifies every refusal as `disk` (below a floor rule), `slot`
(usable slots below the claim), `held` (admin-disabled, drained, or hooked),
or `unknown` (telemetry gap). Each names the lane to ask. A slot held by a
dead hook or a drain is reported `held`, never `disk`.

Drain-freeze: while a worker is in `rch` drain (binary upgrade, maintenance)
or admin-disabled, no lane dispatches to it; the usable-slots claim excludes
its slots until it is re-enabled and probes healthy. (`rch workers list` rows
carry no drain field and `full-suite-remote.py` reads that inventory without
a drain check: fencing both dispatch paths before mutating a host is recorded
work, not done here. No worker changes in this bead.)

## Live snapshot (measured 2026-12-31)

`rch workers list --json` + `rch status --json`, daemon 2.1.49, posture
`degraded`, admission open, 10 of 14 slots available:

| worker | slots | free GB | ratio | pressure |
|---|---|---|---|---|
| contabo-1 | 2 | 21.16 | 0.221 | warning (`disk_free_below_warning_gb`) |
| contabo-2 | 4 | 22.57 | 0.236 | warning (`disk_free_below_warning_gb`) |
| contabo-3 | 4 | 30.50 | 0.318 | healthy |
| contabo-4 | 4 | unknown | — | held: reserved for the asupersync lab (telemetry gap) |

Usable slots for a 14-slot claim: 4 (contabo-3 only). `rch gc` reclaims ~1 GB
against ~10 GB shortfalls (measured 2026-12-09): when the gap exceeds what gc
returns, the remedies are bigger volumes, moving non-build data off, lowering
the floor with evidence, or accepting a one-worker fleet — a capacity
decision, not a cleanup command. Reclaim path otherwise per plan §7.4 (drain,
`rch gc --workers <id>` preview, `--apply`, re-enable, probe healthy).

## Checker contract

`python3 scripts/check-contabo-budget.py` (live), `--workers` (per-worker
reason codes plus the lane that keeps using each warning worker and why),
`--root <fixture>` (hermetic replay), `--json` (machine-readable artifact:
lane, worker, rule name/unit/value/source, plus the daemon's
pressure/circuit/admission per worker). Exit 0 with a `0 fail` summary means
the evaluation completed and is self-consistent; REFUSE verdicts are correct
probe behavior, not checker failures. Exit 2 is a usage, fixture, or
live-probe error. Box [e]'s "exits 1" prose describes the probe's refusal
verdict on the planted fixture; the machine expectation (`0 fail`) governs,
so the checker reports the firing rule and stays green.
