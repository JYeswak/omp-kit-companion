---
status: current
---

## Architecture

```
  rules/*.md  cases/cases.tsv  extensions/*.ts  skills/*  policy/*.json
        │                                │
        ▼                                ▼
  ┌──────────────────────┐      ┌───────────────────────────┐
  │ plugin package       │      │ omp-kit CLI (bun-compiled)│
  │ package.json "omp"   │      │ status/test/doctor/apply  │
  └──────────┬───────────┘      └──────┬─────────────┬──────┘
             │ omp plugin install/link │ native omp  │ receipts, logs,
             ▼                         ▼ config/ttsr ▼ census, send-drop
  ┌──────────────────────────────────────┐   ┌──────────────────────────┐
  │ OMP profiles: rules, ttsr.* policy,  │   │ state root               │
  │ extensions, mcp.json                 │   │ $XDG_STATE_HOME/omp-kit  │
  └──────────────────────────────────────┘   └──────────────────────────┘
                                                 ▲
  service jobs (launchd/systemd): omp-watch, kit-update,
  scratch-reaper, ci-poller, load-watch, fleet-lessons, claude-save, fleet-flush

  green main + changelog.d ──► release train ──► tag vX.Y.Z ──► release.yml
      ──► GitHub release (index + archives) ──► kit-update poll ──► update + relink plugin
```

## Configuration

| Name | Purpose | Default |
|---|---|---|
| `XDG_STATE_HOME` | State root for receipts, census, logs; must be absolute | `~/.local/state` → `omp-kit/` |
| `$XDG_CONFIG_HOME/omp-kit/ttsr-profiles.json` | Profiles `apply policy` manages | absent: every named profile |
| `~/.config/omp-kit/fleet-watch.json`, `OMP_KIT_FLEET_WATCH_CONFIG` | Coordinator/admission routes and job settings | none |
| `$XDG_CONFIG_HOME/omp-kit/load.json` | `heavy` slots, maximum wait, disk observer (`sbh` strict, `statfs` OS-only, `auto` default) and optional floor percent | 2 slots, auto observer, bytes-need only |
| `config/planning-score.toml`, `<repo>/.omp/planning-score.toml` | Planning score tuning and fleet list | kit defaults |
| `<repo>/.omp/plan.toml`, `OMP_KIT_PLAN_CONFIG` | Repo plan: path, review dir | none: missions from `plan(<m>):` commits only |
| `config/lessons.toml` | fleet-lessons job | kit defaults |
| `config/beads-policy.template.yaml` | Strict `.beads/policy.yaml` template, copied by hand | n/a |
| `scripts/test-role.json` | Exact test-role toolchain pins for `infra pin` and release qualification | kit copy, `--file` overrides inspection only |
| `.omp/mission.toml` | Mission record for `mission validate` | n/a |
| `.omp/kit-guard.json` | Per-repo opt-in for `kit-guard-optin` | absent: off |
| `.omp/fleet.json` | Shared fleet tool/save opt-in: `{"enabled":true}` | absent or false: off |
| `.omp/fleet-guard.json` | Branch-rule opt-out within an opted-in fleet repo | absent: branch rule on |
| `.omp/hot-paths` | Paths whose reservation TTL is capped | none |
| `KIT_GUARD_SRC` | Guard source for `kit-guard-optin` | unset: opted-in repos block all tool calls |
| `OMP_KIT_UPDATE_ENABLED`, `_POLL`, `_REPO`, `_INDEX`, `_ARCHIVE`, `_VERSION`, `_SOURCE_TAG` | kit-update job, read at `service install` | disabled |
| `OMP_KIT_OMP_SRC_CACHE`, `OMP_KIT_OMP_SRC_FETCH` | OMP source cache root, fetch switch | `~/.local/opt/omp-kit/omp-src`, fetch on |
| `OMP_KIT_SECRET_SCAN_ROOTS`, `_REPOS`, `_TMUX_ENV`, `_UNREACHABLE`, `OMP_KIT_SECRET_DIGESTS_FILE` | Secrets scan inputs | built-in roots |
| `OMP_KIT_WORK_ROOTS`, `OMP_KIT_WORK_STALE_EDIT_MINUTES` | `doctor --scope work` | `~/Developer` |
| `OMP_KIT_CI_REPOS`, `OMP_KIT_GITHUB_API` | ci-poller repos and API | this repo, api.github.com |
| `OMP_KIT_SCRATCH_ROOTS` | Scratch roots | `TMPDIR` and `/tmp` scan |
| `OMP_KIT_BEAD_PREFIXES` | Bead id prefixes `send` recognizes | tracker prefixes |
| `OMP_KIT_SERVICES_DIRS` | Extra job directories for `doctor --scope services` | none |
| `OMP_KIT_ATTEST_OWNER`, `GH_BIN` | Installer attestation owner and `gh` binary | `JYeswak`, `gh` |
| `OMP_KIT_BIN` | Command the pre-commit hook runs | `omp-kit` |
| `TMUX_TMPDIR` | tmux socket directory for tmux-based operations | none |
| `AGENT_MAIL_STORAGE_ROOT` | Agent Mail store for reservations and fleet scopes | unset: `UNVERIFIED` |
| `BEADS_DB` | Tracker database for `doctor --scope flywheel` | `<project>/.beads/beads.db` |

Example files:

```jsonc
// ttsr-profiles.json: unique names; bad lists fail closed: PROFILE_LIST_UNVERIFIED.
["default", "work"]
```

```jsonc
// load.json: slots/lane_slots 1..64; max_wait_s seconds; disk_floor_pct 0..50.
// disk_observer: sbh|statfs|auto (default); runtime: flag > runtime_budget_s.<label> > label table.
{ "slots": 2, "max_wait_s": 600, "disk_observer": "auto" }
```

