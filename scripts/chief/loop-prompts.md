# Chief loop cutover — TICKLOOPNATIVE1 (ompkit-ey4i2.9)

Service/cadence and role-prompt consumers call the installed verbs. Nothing below
names a private skill checkout; the retired script paths are the migration source only.

## Old → new

| Retired invocation | Installed verb |
|---|---|
| `python3 <skill>/scripts/ceo_tick.py run [--dry-run] [--json]` | `omp-kit tick run [--dry-run] [--json] [--state DIR]` |
| `python3 <skill>/scripts/ceo_tick.py report [--post]` | `omp-kit tick report [--post] [--state DIR]` (`--post` writes the report file for the service) |
| `python3 <skill>/scripts/ceo_tick.py prove` | `omp-kit tick prove` |
| `python3 <skill>/scripts/ceo_tick.py selftest` | `omp-kit tick selftest [--state DIR]` |
| `python3 <skill>/scripts/learning_loop.py --contract` | `omp-kit loop --contract` |
| `python3 <skill>/scripts/learning_loop.py --check-prompts` | `omp-kit loop --check-prompts --prompt-dir DIR` |
| `python3 <skill>/scripts/learning_loop.py --check` / `--write` | `omp-kit loop --check [--ref PATH]` / `omp-kit loop --write [--ref PATH]` |
| `python3 <skill>/scripts/learning_loop.py --prompt` | `omp-kit loop --prompt` |

## Service

`scripts/chief/tick-timer.sh` runs `omp-kit tick run` then
`omp-kit loop --check-prompts` single-flight every tick; the launchd template
`scripts/chief/ai.zeststream.chief-tick.plist` renders its `@...@` placeholders at
install time and runs the timer every 600 s. State resolution order:
`--state` flag, `CEO_STATE_DIR`, `CHIEF_STATE_DIR/ceo`, then the chief state dir.

## Role prompts

Every role's newest loop prompt (`director`, `worker`, `builder`, `lead-chief`,
`peer-chief`) carries the pointer printed by `omp-kit loop --prompt`. Newest prompts
pass `--check-prompts` when they contain the installed marker
(`omp-kit loop --contract`); the retired script marker still passes during migration.
A newest prompt may instead carry one `inherit: <basename>` line naming a same-directory
file that carries the marker — the check follows exactly one such hop and refuses
hops that escape the prompt directory.

## Thresholds

`omp-kit tick` ships the incumbent thresholds compiled in; pass `--rules PATH` with a
JSON object of signal rules to override them without rebuilding.
