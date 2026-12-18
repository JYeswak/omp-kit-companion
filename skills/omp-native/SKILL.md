---
name: omp-native
description: Use native OMP tooling before reaching for anything else: test stream rules, link rule plugins, read settings read-only.
---

# Native OMP in session

Prefer what OMP already ships. These three blocks run anywhere OMP is
installed and are re-checked by `scripts/plugin-lifecycle.sh`:

```sh verified rc=0 contains="omp/"
omp --version
```

```sh verified rc=0 contains="TTSR rules"
omp ttsr list
```

```sh verified rc=0 contains="ts-no-any"
omp ttsr test --source tool --tool edit --path src/foo.ts 'const x: any = 1' --json
```

`list` shows builtin, project, and plugin rules with their source.
`test --rule FILE` isolates one rule file and skips project loading;
`--source` is `text`, `thinking`, or `tool`. A quiet `--json` probe exits
0 with `"triggered":[]`; the human-readable form of an isolated quiet
probe exits 1, so use `--json` when scripts branch on the result.

Rules ship as OMP plugins: any npm package with an `omp` field whose
`rules/` directory holds markdown rules. Link one locally and its rules
firing show `"sourceProvider": "omp-plugins"`:

```sh
omp plugin link /path/to/package && omp plugin list
omp ttsr test --source tool --tool bash 'echo DEMO_CANARY_FIRE' --json
```

(The second command needs a rule matching the marker; the lifecycle
script proves the round trip with a demo package.) Native
`~/.omp/agent/rules` shadows a same-name plugin rule, and disabling a
plugin reactivates a same-name legacy copy under `~/.agents/rules`.

Settings are read-only here: `omp config list --json` shows every key,
`omp config get KEY --json` reads one. `set` and `reset` change the
profile and get no example.

## Session modes instead of pane typing (NATIVEMODES1 ompkit-df90aq)

Drive a seat through omp's own mode APIs; never type goal text into a
Tern pane or a composer. The Extension API `ctx.sessionModes` (interactive
TUI sessions) exposes `getState()` and `set()` for plan, vibe, goal and
loop modes, with typed refusals (`busy`, `conflict`, `disabled`,
`invalid_request`) instead of keystroke replay:

- Plan: read-only drafting surface with the `/plan-review` overlay
  (`openPlanReview()`, `getPendingPlanReview()`, `resolvePlanReview()`).
  Use it as the human review surface where it fits; `omp-kit planning`
  keeps what native lacks (multi-lab rounds, bead conversion, verdict
  binding).
- Goal: `sessionModes.set({ mode: "goal", action: "enter", objective,
  tokenBudget })` starts a goal, `action: "resume"` re-arms a held one,
  `pause` / `drop` end it. The kit transport is `armSeatGoal` in
  `extensions/kit-session-modes.ts`, which records the typed result (`ok`,
  `changed`, `state`, or the refusal code) without touching a held draft.
  RPC sessions use `goal create|resume|pause|drop` with
  `goal.continuationModes` containing `"rpc"`. A seat with no live session
  reports `disabled`: respawn it (SEATDOWN1), never replay keystrokes.
- Loop: `sessionModes.set({ mode: "loop", action: "enter", prompt, limit,
  condition })` repeats a prompt after each turn until a `condition`
  command or `limit` stops it. Prefer it (or goal continuation) for idle
  nudges and parked-seat wakes; see `docs/native-surfaces.md` for the
  per-path ADOPT / EXTEND map.

## Shared Chrome for fleet browser work (J-2026-11-28-16)

On macOS, run `omp-kit browser ensure --omp-profile NAME --launch --json`
from the agent seat's project with `PI_BROWSER_RELAY=0` exported in its
environment. It checks native settings and reuses or starts shared Chrome.
The named profile needs `browser.cdpUrl=http://127.0.0.1:9225` and relay off. Call
`browser.open` without `app`. Direct overrides (`app: "own"`, `"chromium"`,
or an executable) bypass the kit; never use them as fallback. CDP clients
use `data.endpoint`; close only owned tabs, never the shared browser.
