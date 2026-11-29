# omp-kit

<div align="center">

![Yuzu testing omp rule behavior](visual/hero.jpg)

[![CI](https://github.com/JYeswak/omp-kit-companion/actions/workflows/ci.yml/badge.svg)](https://github.com/JYeswak/omp-kit-companion/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Test OMP rules, preview every change, apply with receipts.**

</div>

<!-- kit-release:start -->
[Latest release](https://github.com/JYeswak/omp-kit-companion/releases/latest)
<!-- kit-release:end -->

A tested rule pack, 16 extensions, six skills, and a guarded CLI for an
existing OMP install.

Install the newest release with one command. It needs `curl`, `python3` (3.9 or
newer) and the GitHub CLI `gh` 2.69 or newer, installed but not logged in.
Everything it downloads is verified before anything is installed; see
[Installation](#installation).

```sh
curl -fsSL https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh | sh
```

## TL;DR

**The problem.** OMP's stream-triggered rules (TTSR) are regular expressions
that interrupt an agent mid-turn. A rule that never fires looks exactly like a
rule that works, and a rule that fires on harmless text burns turns. Hand-edited
profiles, rule copies under `~/.agents/rules`, and per-profile `ttsr.*`
settings drift apart, and nothing records who changed what.

**The solution.** omp-kit ships a rule pack where every rule has authored fire
and near-miss cases, and a CLI that runs those cases through OMP's own matcher.
Fleet guards, services and the update channel are opt-in.

### Why use omp-kit

| Need | What omp-kit does |
|---|---|
| Know a rule fires | `omp-kit test` runs every authored case through the installed OMP matcher (G1 registration, G2 payload, G3 prefixes); `--full` adds the isolated live stage (G4) |
| Change profiles safely | `apply rules\|policy\|extensions\|plugin\|mcp` print a plan; `--apply --yes` writes, records a receipt, and reads each changed key back |
| Reverse a change | `omp-kit undo RUN_ID --yes` restores one receipt and refuses if a file changed since |
| See what is broken | `omp-kit doctor --scope NAME` covers installed components and measured push latency |
| Keep agents in bounds | `fleet-guard`, `kit-save-guard`, `kit-flywheel-guard`, `kit-agent-mail-guard`, `kit-guard-optin`, `kit-callback` extensions |
| Stay current | `kit-update` and `tool-update` track published releases |
| Script it | Every command takes `--json` and returns one envelope; `omp-kit schema --json` describes it |

## Features

### Tested rule pack

`rules/` holds the pack. `cases/cases.tsv` has eight columns: `rule`, `expect`,
`source`, `tool`, `path`, `snippet`, `note`, `reference_facts`. The last is empty
or a JSON `{"tracked":{"relative/path":"content"}}` map.
Count them and split them by class:

```sh
ls rules/*.md | wc -l
bun scripts/rule-class.ts rules/*.md
```

The pack includes reminders and tripwires. `rs-unsafe-added-router` was retired in ompkit-gpx61.5; the pack no longer ships a router class.
Use `omp-kit doctor --scope rules` to check discovery.
Tripwires cover unverified completion, unevidenced closes, `--no-verify`,
secrets, config mutation, copied runtime facts, skips, and Actions polling.
Reminders cover pipe exits, silenced filter stderr, force pushes, pattern kills,
and embedded JS regex flags. Retirements: `retired/REASONS.tsv`.

```sh
omp-kit test --json                       # bundled pack, G1-G3
omp-kit test --full --json                # plus the isolated live stage
```

For installed live proofs in caller-owned scratch, set `OMP_KIT_CASE_CWD` to the
absolute caller workspace and `OMP_KIT_TEST_WORK_ROOT` to an existing directory
under that workspace's `var/agent-tmp/`. The directory and its regular, non-symlink
`.owner` marker must belong to the current user; the marker's multiline `repo=`
field must name that workspace. Runtime HOME, XDG, Bun and scenario data remain
inside private children of that root. An invalid supplied root is refused, never
silently redirected to system temporary storage.

`omp-kit test --integrations --profile claude --json` executes the packaged
profile matrix. A completed command is not a claim that every integration is
wired: inspect each matrix verdict and `realOmpIntegrity`, including reported
limitations, before using the result as profile evidence.

### Guarded apply, receipts, undo

Each `apply` subcommand plans by default. `--apply` requests the change and
`--yes` confirms it non-interactively.

```sh
omp-kit apply rules --plan --json
omp-kit audit --json                      # receipt chronology
omp-kit why RUN_ID --json                 # one run explained
omp-kit undo RUN_ID --yes                 # restore one verified receipt
```

`RUN_ID` is the `id` field of a receipt row in `omp-kit audit --json`.

Receipts live under the private state root (`$XDG_STATE_HOME/omp-kit`, else
`~/.local/state/omp-kit`, mode 0700). `undo` refuses while another receipt or
update is pending, refuses an already-undone receipt, and refuses when a
postimage changed after the apply.

### Doctor

Read-only findings: `OK|DEGRADED|DRIFT|UNVERIFIED|FAIL|NOT_RUN`; next steps in the [scope table](#doctor-scopes).

### Secrets scan

`doctor --scope secrets` hashes every readable Infisical value to SHA-256,
tokenizes files under your shell rc files, LaunchAgents, `~/.config`,
`~/.local/bin`, `~/.codex`, `~/.claude`, `~/.omp`, `~/.local/share` and the
tmux environment, and reports the file and the vault NAME of any match. Values
are never printed. The result is `UNVERIFIED`, never `PASS`, when Infisical is
unreachable or infisical-helpers `lib.sh` is missing (`files_scanned` 0).

```sh
omp-kit doctor --scope secrets --json
omp-kit doctor --scope secrets --staged   # staged blobs of the current repo
cp scripts/pre-commit-secret-scan.sh "$(git rev-parse --git-path hooks)/pre-commit"
```

The pre-commit hook blocks on exit 1 (a staged file holds a vault value). If
the scan cannot run (Infisical unreachable, exit 3, or `omp-kit` missing) it
prints a warning and lets the commit through. `OMP_KIT_BIN` overrides the
command it runs.

Separately, CodeQL and OpenSSF Scorecard report [advisory code scanning alerts](https://github.com/JYeswak/omp-kit-companion/security/code-scanning) for this repository; neither scan is required to merge. [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/JYeswak/omp-kit-companion/badge)](https://scorecard.dev/viewer/?uri=github.com/JYeswak/omp-kit-companion)

### Guard extensions

The repo is an OMP plugin. `package.json` declares 16 extensions; guards include:

| Extension | Hooks | Behavior |
|---|---|---|
| `kit-seat-identity.ts` | load | Sets unset `AGENT_NAME` from its pane identity |
| `kit-guard-optin.ts` | `tool_call` | Loads the guard from `KIT_GUARD_SRC` for repos with `.omp/kit-guard.json`; a missing guard blocks every tool call |
| `fleet-guard.ts` | `tool_call` | Always refuses in-place `plutil` and system-temp writes. Opt-in: home writes, source copies, branches/worktrees, writes without exclusive reservations, mail-guard bypasses and overlong reservations |
| `kit-save-guard.ts` | session and tool hooks | Opt-in only: tracks session writes, reprompts at most twice for unsaved work, then warns. Never commits, stashes or pushes |
| `kit-flywheel-guard.ts` | session and native tool hooks | Re-reads held work; refuses self-closes and stranded work; records causal model/provider and bounded native attempts |
| `kit-agent-mail-guard.ts` | `tool_call`, `tool_result` | Opt-in: refuses mail not sent as the seat, off-list subjects, untyped `ack_required`, long or secret bodies, bulk reads |
| `kit-composer-state.ts` | session and turn hooks | Opt-in: publishes draft presence, never text, for reloads and arms |
| `kit-inbox-wake.ts` | session start, poll | Wakes opted-in fleet seats on new Board mail by default; `FLEET_MAIL_BACKEND=am` opts out |
| `kit-callback.ts` | `agent_end` | Sends worker `DONE`/`BLOCKED` lines to the coordinator via `ntm send`; never blocks |
| `secret-output-guard.ts` | `tool_call`, `tool_execution_end` | Redacts secret-shaped output; preserves safe metadata byte-identical |

`omp-kit apply extensions` installs the defaults from `policy/extensions.json`
into the profiles you select:

<!-- default-extensions:start -->
- `adapter.ts`
- `observational-tool-result.ts`
<!-- default-extensions:end -->

`bun scripts/readme-check.ts` keeps this list equal to the policy.
Fleet integrations (external guards, CASS, EE, RCH, Jev/Clef and skill topology)
are opt-in: `omp-kit apply extensions --fleet --plan` selects
`policy/extensions-fleet.json` instead; `--apply --yes` installs it.
Existing profile entries are preserved; use their original receipt to undo them.

### Skills

`skills/` ships six OMP skills:

- **omp-kit-native:** fleet situations mapped to the native verb that handles
  them (waiting, verification, publishing, CI state, scratch, sends, doctor,
  receipts) instead of hand-rolled loops; file a bead for any missing verb.
- **omp-native:** prefer native OMP tooling: `omp ttsr list/test/scan`,
  plugin links, and read-only settings.
- **jeff-planning-enhanced:** the fleet planning protocol (plan, review,
  beads, polish), scored with `omp-kit planning score`.
- **fleet-restart:** native Tern daemon persistence and OMP session/goal
  lifecycle replace kit respawn loops. Preserve owner identity and pause
  intent; never resume a paused goal. Tern restart does not reload extensions
  inside OMP. The read-only
  `skills/fleet-restart/scripts/fleet_restart.py align --version X.Y.Z` checks profile links.
- **fleet-round:** `skills/fleet-round/scripts/fleet-round.ts` validates
  reports against br, git, tmux and Agent Mail. It names unobservable claims
  as UNKNOWN and escalates repeated project blockers at barriers.
- **frontend-foundations:** decide 30 foundations first; use `omp-kit frontend`
  to verify the build before shipping.

```sh
OMP_KIT_TERN_LIVE=1 bun test extensions/kit-goal-keepalive.test.ts -t NATIVESESSION1
bun test tests/cli/profile-align.test.ts
bun skills/fleet-round/scripts/fleet-round.ts check --config fleet.json --project app --focus app-e1,app-e2,app-e3
omp-kit planning score --json
```

### Fleet operations

```sh
omp-kit send SESSION PANE "message" --json   # proves delivery; needs a bead id or --no-bead-reason
omp-kit fleet flush-pending --json           # plan: queued bands, frozen turns
omp-kit scratch plan --json                  # reap report over scratch roots
omp-kit ci status --json                     # cached CI, never calls GitHub
omp-kit ci wait --repo OWNER/REPO --sha abc1234 --json # cache events; CI, since now, 3600 s
omp-kit heavy --label cli-tests -- bun test tests/cli   # load-admitted, nice 10
```

`send` proves delivery (tmux via `ntm`; `tern:<block>` natively, given `--window-key EP`), drops
undelivered messages into the state root and exits with the delivery status (`OK`, `PENDING_SUBMIT`,
`NOT_DELIVERED`, or `REPLACED_UNPROVEN`; `--ack-pending` clears that, or an attempt unlanded for an hour).
Fleet Watch is retired; its [config](docs/fleet-watch.md) remains for admission.

### Reviewed installed-template imports

The import gate uses host Node and global TypeScript to distinguish real imports
from inert examples. Genuine dangling imports and parser failures refuse.
Installed-layout templates require an explicit digest-bound project mapping, not
a directory exemption. Only an authorized operator activates reviewed data;
source support alone does not unfreeze historical commits.
See [commit import hooks](docs/commit-imports.md) for prerequisites, parser limits,
mapping fields, activation commands and read-only verification.

### Service jobs and kit updates

22 launchd/systemd jobs: `omp-watch`; every 60 s: `scratch-pressure`,
`load-watch`, `ci-poller`, `fleet-flush`, `imessage-bridge`; 300 s:
`kit-update`, `close-pass`; hourly: `claude-save`, [`am-retain`](docs/service-contract.md#agent-mail-retention),
`session-retain`, `cache-retain`, `autocut`; 6 h: `scratch-reaper`,
`fleet-lessons`, `tool-update`; daily: `cc-compress`, `skill-mine`, `imessage-brief`, `loop-close`; weekly: `gate-rationalize`; daemon: `cc`.
Install previews a diff first, keeps a backup, and retires installed definitions.

Configure `loop-close` with `loopClose.repo` in `fleet-watch.json` (or `LOOP_CLOSE_REPO`).
The job appends tracker notes without changing existing descriptions. New refusal
codes appear in its run receipt; it sends no notifications.

```sh
omp-kit service list --json
mkdir -p "$HOME/.local/bin" && cp "$HOME/.local/opt/omp-kit/bin/omp-kit" "$HOME/.local/bin/omp-kit" && chmod +x "$HOME/.local/bin/omp-kit"
omp-kit service install kit-update --dry-run --json
```

`service install` needs that stable launcher, else `LAUNCHER_UNAVAILABLE`.
`update` never infers "latest": download the release index and matching
archive side by side first (example in the table below). A missing file is
refused naming the path (`LOCAL_SOURCE_REQUIRED`). The `kit-update` service
follows new releases automatically; see
[Release and update flow](#how-it-works).

A `PARTIAL` update keeps its receipt-bound `undo` command even if interruption
prevents a full postcheck. `postcheck_detail` keeps the original cause and any
current stage; no report failures means an empty list, not a successful
postcheck. Private paths and credential shapes are redacted before truncation.

OMP source cache details (fetch, verify, disable) live in [docs/omp-source-cache.md](docs/omp-source-cache.md).

## Design philosophy

**Plan before apply.** Guarded writes require `--apply` and non-interactive `--yes`.
Append-only `lessons add` and `checkin` record their explicit invocation;
only the lead uses their `--commit --bead ID` option to append and publish from the canonical checkout.

**Receipts and undo.** Each mutation leaves a receipt; `undo` restores from it, refuses when a file changed since, and reports a failed restore as `PARTIAL_UNDO`.
Lesson records are append-only, not undo receipts. If the lead's lesson
publication fails after committing, the rows and local commit remain available for convergence.

**Fail closed.** Anything the CLI cannot observe is `UNVERIFIED` or `NOT_RUN`,
never `PASS`. A fresh HOME reports `UNVERIFIED` until rules are applied; an
unreachable vault makes the secrets scan `UNVERIFIED`; a stale CI cache is
`UNAVAILABLE`. Exit codes are fixed: 0 success, 1 finding, 2 usage or blocked,
3 unavailable, 4 retryable, 77 when a check could not run (`heavy`: 75 deferred, 69 no disk observer: `sbh` or `statfs`
unavailable).

**Native OMP first.** Rule tests run through OMP's matcher, settings go through
`omp config get/set`, and rules load through OMP's plugin loader. The
[native-OMP guide](docs/native-omp.md) teaches those primitives directly.

**Never installs OMP.** omp-kit reads your OMP setup and proposes changes. It
does not install OMP, models, providers, or profiles, and it never enables
policy or extensions by implication.

## Comparison

Moved to [docs/comparison.md](docs/comparison.md).

## Installation

Requirements: an existing OMP install with `omp` on PATH (for `status` and
`test`), plus Python 3.9 or newer, `curl` and the GitHub CLI (`gh` 2.69 or newer;
the Ubuntu 24.04 distro package is 2.45) for the installer. `gh` must be installed, not logged in: it only runs
`gh attestation verify` on a bundle the installer has already fetched, and the
installer reads the release tag and that bundle from the public GitHub API
anonymously (60 requests an hour; export `GH_TOKEN` only to raise that). Linux
builds need GNU libc. Installer and kit updates require a verifying Sigstore/SLSA
bundle: GitHub Actions issuer, `JYeswak/omp-kit-companion` release workflow and
the selected tag's authoritative source commit must match. Missing bundles,
verifier or online tag authority refuse as `KIT_ATTESTATION_*`; there is no
hash-only activation.
Tool list with install and verify commands: [docs/setup.md](docs/setup.md).

### 1. Latest release installer (recommended)

```sh
curl -fsSL https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh | sh
```

[`get.sh`](installer/get.sh) is short enough to read first. It resolves the newest
tag from github.com's `releases/latest` redirect, downloads that tag's `install.sh`
and `install.py` (never `main`'s), runs them and prints the `PATH` line to add. It
takes no arguments and writes nothing itself; what you trust beyond GitHub's TLS
is the `get.sh` on `main`. To pin a version or skip the pipe, follow the manual
recipe in [docs/setup.md](docs/setup.md#manual-install).

The online installer downloads only the archive for your platform and its bundle
from GitHub's attestation store. It checks archive SHA-256, manifest SHA-256,
every file hash, USTAR safety and provenance before writing
`PREFIX/releases/<version>/` and pointing `PREFIX/bin/omp-kit` at it. Offline
archives require an adjacent `<archive>.sigstore.json`; source-tag authority
still requires network access. The updater uses this same verifier before
extraction. It never installs OMP, Bun, models, profiles,
or shell startup edits, and it refuses plain HTTP indexes, relative prefixes,
and an existing release directory whose bytes differ.

### 2. Rules and extensions as an OMP plugin

```sh
omp plugin install "github:JYeswak/omp-kit-companion#v$KIT_VERSION"
omp plugin list
```

Fleet tool/save guards need the nearest repo's `.omp/fleet.json` with `{"enabled":true}`. See
[docs/usage.md](docs/usage.md) for rule ranking, and `omp-kit migrate --plan`
to move legacy copies onto plugin layering.

### 3. From source

```sh
git clone https://github.com/JYeswak/omp-kit-companion.git
cd omp-kit-companion
bun install --frozen-lockfile --ignore-scripts
bun src/cli.ts --help
omp plugin link "$PWD" && omp plugin list
```

A source checkout reports `kit` and `manifest` as `FAIL` because it is not a
verified release (see [Limitations](#limitations)). Contributor checks are in
[AGENTS.md](AGENTS.md).

## How it works

### Release and update flow

Autocut selects an untagged `main` commit only after GitHub CI succeeds on that
exact SHA and the local full suite records a main-role PASS on its exact tree.
`scripts/release-local.sh` builds, signs and tags the release; the GitHub
attestation job verifies the draft's assets and publishes it. Red or unreadable
CI blocks the cut. The `kit-update` service (`OMP_KIT_UPDATE_POLL=github`)
checks every 300 s, applies a newer release under a receipt and relinks the
plugin. An unsuccessful postcheck prevents clean activation.

The manual cut and rehearsal are documented in
[docs/release-procedure.md](docs/release-procedure.md).

### What a check proves

`status` reports installed files, project shadowing and the effective profile,
including which evidence it could not observe. Matcher proof classes are listed
in [Why use omp-kit](#why-use-omp-kit).

## Quick start

1. Install the kit (above) and confirm OMP is on PATH: `omp --version`.
2. Inspect what is present. Nothing here writes:

```sh verified rc=0 contains='"ok":true'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" status --json
```

3. Prove the shipped rules match as intended on your OMP:

```sh verified rc=0 contains='"status":"PASS"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" test --json
```

4. Preview the rule install:

```sh verified rc=0 contains='"action":"PLAN"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" apply rules --plan --json
```

5. Apply it, then confirm the receipt:

```sh
"$KIT" apply rules --apply --yes
"$KIT" audit --json
```

`apply rules` writes only `~/.agents/rules/`; `audit` lists each file; `overall`
may stay `UNVERIFIED`. On `RULE_COLLISION` nothing changed: run
`"$KIT" migrate --plan`, move edited copies to the overlay, replan.

6. Link the plugin into your profile, then check it:

```sh
"$KIT" apply plugin --apply --yes
"$KIT" doctor --scope plugin_release --json
```

Without this link, `doctor` stays `DEGRADED`; its `recommended_action` names the command.

## Command reference

JSON (`--json`): `ok`, `tool_version`, `data`, `meta`, `warnings`, `commands`,
`errors`. `omp-kit help COMMAND` shows grammar.

Workers record lessons and check-ins without `--commit`. The publication option is
for the lead: `--commit` needs a clean `.omp/lessons.jsonl` on shared `main`,
runs normal commit/push hooks, and never adopts peers' staged or uncommitted
rows. Without `--done`, check-ins require complete native activity coverage and
refuse unavailable sources, never invent zero activity. Use repeatable `--done`
for explicit reports.

Source work uses an isolated checkout: `ovnfs new --name <name> --rev origin/main`
from the canonical repo, then edit and commit inside it. Hand the candidate to
the lead, who runs `omp-kit land --checkout <name> --bead <id> --review auto --message "<msg> [test]" --apply --yes`.
Land takes reservations at integration, not as worker isolation. The lead's
publication and recovery adapters below do not replace the worker checkout route.

| Command | Usage | What it does | Example |
|---|---|---|---|
| `omp-kit full-suite verdict` | `list [TREE] [--repo PATH] \| get TREE [--repo PATH]` | Show tree, judge identity, verdict and integrity, including invalid records | `omp-kit full-suite verdict list --json` |
| `omp-kit status` | `status` | Kit and OMP presence; runtime `effective_rules` is `NOT_RUN` (use `doctor --scope rules --json`); changes nothing | `omp-kit status --json` |
| `omp-kit lessons` | `lessons add --class CLASS --what TEXT --evidence TEXT [--kind KIND] [--project PATH] [--commit --bead ID]` | Append an evidence-backed lesson; `--commit` is for lead publication | `omp-kit lessons add --class MISSING_EDGE --what w --evidence e` |
| `omp-kit fleet-lessons` | `fleet-lessons [--project PATH]... [--json]` | Read current lesson advice, preserved history and unresolved references without intake or service effects | `omp-kit fleet-lessons --project . --json` |
| `omp-kit mine` | `mine --since DATE --until DATE [--project P\|--all] [--json]` | Read-only UTC-window mining of transcripts, tracker, git, hooks and command-center; ranked cited candidates; unbound events quarantined; unmeasured minutes null | `omp-kit mine --since 2026-10-01 --until 2026-11-01 --all --json` |
| `omp-kit milestone` | `milestone pin\|unpin SESSION BEAD... --reason TEXT`; `milestone date SESSION DATE --reason TEXT`; `milestone show SESSION`; `milestone launch SESSION [--set KEY=VALUE]` | Launch READY iff 4 resolve | `omp-kit milestone launch cfsios --json` |
| `omp-kit tools` | `verify NAME ...`; `update ovnfs [--plan\|--apply]` | Pinned hashes; update verifies and swaps with rollback | `omp-kit tools update ovnfs --apply --json` |
| `omp-kit checkin` | `checkin [--done TEXT]... [--blocked TEXT]... [--next TEXT]... [--project PATH] [--commit --bead ID]` | Record verified own activity or explicit items; refuses unavailable coverage; `--commit` is for lead publication | `omp-kit checkin --done br-123 --next 'Verify the consumer' --json` |
| `omp-kit project` | `project add REPO --session NAME [--workers N] [--profile P] [--plan\|--apply] [--undo RECEIPT]`; `project status SESSION\|--all [--json]`; `project goal SESSION --set TEXT\|--from-file FILE\|--pause\|--drop [--apply]` | Exact IDs for every session; UNKNOWN exits nonzero, not fleet health. | `omp-kit project status --all --json` |
| `omp-kit test` | `test [--full] [--record] [--rules DIR --cases FILE] [--integrations] [--mcp] [--metamorphic] [--mutants] [--repeat N]` | Matcher conformance, external packs, live fixtures, per-profile integration and MCP proofs, mutation and flake checks | `omp-kit test --json` |
| `omp-kit frontend` | `frontend check [FLAGS]` | Run all project verifiers and seal build-bound evidence | `omp-kit frontend check` |
| `omp-kit doctor` | `doctor [--scope NAME] [--project PATH] [--profile NAME] [--staged] [--deep --yes]` | Read-only diagnosis of one scope (table below) | `omp-kit doctor --scope lsp --json` |
| `omp-kit health` | `health` | Strict monitoring status | `omp-kit health --json` |
| `omp-kit apply` | `apply rules\|policy\|extensions\|plugin\|mcp [--plan\|--apply]` | Plan/apply a kit component with a receipt | `omp-kit apply rules --plan --json` |
| `omp-kit activation` | `activation opt-out --item ITEM --reason TEXT [--by NAME]` | Record a safeguard opt-out with a reason | `omp-kit activation opt-out --item service:kit-update --reason 'no launchd' --json` |
| `omp-kit repair` | `repair --scope rules\|policy\|extensions\|state\|github [--plan\|--apply --yes]` | Reversible repair of one scope | `omp-kit repair --scope rules --plan --json` |
| `omp-kit migrate` | `migrate [--plan\|--apply --yes]` | Move legacy `~/.agents/rules` copies to plugin layering; edited copies kept and flagged | `omp-kit migrate --plan --json` |
| `omp-kit undo` | `undo RUN_ID [--yes]` | Restore one verified receipt | `omp-kit undo RUN_ID --yes` |
| `omp-kit audit` | `audit` | Receipt chronology | `omp-kit audit --json` |
| `omp-kit why` | `why RUN_ID` | Explain one recorded run | `omp-kit why RUN_ID --json` |
| `omp-kit explain` | `explain [--seat S] [--last N]` | Bounded gate-event history and current gate-contract forms from known fleet roots or the current repository; other repo paths are skipped; DCG is not read without a verified seat join | `omp-kit explain --seat RoseSquirrel --json` |
| `omp-kit update` | `update [--plan\|--apply] --version X.Y.Z --index PATH --archive PATH` or `update --reconcile RECEIPT --yes [--prefix PATH]` | Guarded update from a local index + archive; never infers latest (`LOCAL_SOURCE_REQUIRED` names missing files) | `omp-kit help update` |
| `omp-kit review` | `review rules\|reduce` | Compare two rule versions on witness unions or minimize a reproduced false fire | `omp-kit review rules --incumbent-rules /old/rules --incumbent-cases /old/cases.tsv --candidate-rules /new/rules --candidate-cases /new/cases.tsv --json` |
| `omp-kit corpus` | `corpus --sessions ABS_DIR [--out ABS_FILE] [--plan]` | Per-rule fire rates over transcripts; never uploads; `--sessions` must exist (fresh HOMEs have none) | `omp-kit corpus --sessions /absolute/sessions --json` |
| `omp-kit skill-mine` | `skill-mine [--apply] \| status \| coverage --backlog PATH` | Mine 4 sources; prove rules held | `omp-kit skill-mine --json` |
| `omp-kit lsp` | `lsp setup --plan [--project PATH] [--file PATH]` | Readiness only; full needs a source-backed OMP | `omp-kit lsp setup --plan --json` |
| `omp-kit memory` | `memory audit --store-root PATH --yes` | Separately consented audit of a Mnemopi store | `omp-kit memory audit --store-root /private/isolated/mnemopi --yes --json` |
| `omp-kit planning` | `planning score\|convert` | Score planning evidence; convert a plan into native beads (dry run or `--apply`) | `omp-kit planning score --fleet --json` |
| `omp-kit mission` | `mission validate\|anchor [--project PATH]` | Check `.omp/mission.toml` fields and hashes; `anchor` compares live-doc Mission with the record | `omp-kit mission anchor --json` |
| `omp-kit preflight` | `preflight commit\|claim\|in-review\|close [BEAD]` | Every finding an act faces, with fix, at once; changes nothing | `omp-kit preflight close x` |
| `omp-kit verify` | `verify BEAD --export SHA` | Non-author close: replay each box's command on the export, judge by named outcome, tick, gate, close. Active work must complete its author's `in_review` handoff before replay; open-bead verification remains supported | `omp-kit verify x` |
| `omp-kit verify migration-count` | `verify migration-count --tracker PATH [--tracker PATH ...] [--json]` | Count active acceptance boxes that need an explicit outcome for the strict verifier cutover. Reads trackers without syncing or executing boxes; unreadable trackers produce no count. | `omp-kit verify migration-count --tracker ~/Developer/omp-kit --json` |
| `omp-kit slice-verify` | `slice-verify --overlay PATH [--test FILE...]` | Base-vs-overlay verdict | `omp-kit slice-verify --overlay src/next.ts --test tests/cli/next.test.ts` |
| `omp-kit drain` | `drain close-queue\|stale-claims (--db PATH \| --project DIR) [--repo DIR] [--json]` | Report landed-but-open beads and orphaned claims; reclaim only with no live holder; UNKNOWN never reclaimed | `omp-kit drain stale-claims --project .` |
| `omp-kit load` | `load watch` | Write one load census sample to the state root | `omp-kit load watch --json` |
| `omp-kit heavy` | `heavy [--label LABEL] [--lane NAME] [--no-wait] [--max-runtime S] -- COMMAND [ARG ...]` | Run one load/disk-admitted command at nice 10; exit 75 deferred, 124 over budget, 69 observer-unavailable | `omp-kit heavy --label cli-tests -- bun test tests/cli` |
| `omp-kit next` | `next --role worker\|director [--repo PATH] [--agent NAME] [--full-facts]` | Read-only next action and applicable skills; fact summaries by default, complete payloads only with --full-facts | `omp-kit next --role worker --json` |
| `omp-kit grader next` | `grader next [--repo PATH] [--agent NAME]` | Select one prioritized grader action (`OMP_KIT_GRADE_WAVE` = `grade_wave.py` path); unavailable sources read UNKNOWN, never empty | `OMP_KIT_GRADE_WAVE=/path/to/grade_wave.py omp-kit grader next --repo . --json` |
| `omp-kit rch` | `rch lease --slots N --plan -- COMMAND` | Native remote-build plan; needs native `rch` on PATH with a parseable `status --json` (else `rch_status_unavailable`; no binary at all is `RCH_UNAVAILABLE`) | `omp-kit rch lease --slots 2 --plan -- cargo test --locked -j 2` |
| `omp-kit converge` | `converge --repo PATH [--apply] [--push] [--no-fetch] [--ours PATH]... [--theirs PATH]...` | Report shared-main convergence; only the lead uses `--apply` or `--push` for publication recovery. Preserves peer work, refuses owner conflicts, never force-pushes | `omp-kit converge --repo . --json` |
| `omp-kit land` | `land --paths PATH...\|land --patch FILE\|land --exact-parent SHA\|land --checkout NAME --bead ID --review auto -m MSG --apply --yes` | Lead integrates a committed checkout via [push check](docs/land.md); review auto: acceptance replay, independent-session review, integration reservations, land | `omp-kit help land` |
| `omp-kit push-check` | `push-check --commit SHA [--repo PATH]` | Record a commit's `.omp/push-check` verdict | `omp-kit help push-check` |
| `omp-kit ovnfs-land` | `ovnfs-land --repo PATH --checkout PATH --base SHA --apply --yes` | Serialize a committed worker checkout into main | `omp-kit help ovnfs-land` |
| `omp-kit save` | `save -m MSG -- PATH...` | Lead-only recovery adapter for already-present, authorized integration paths; not a worker save or handoff | `omp-kit help save` |
| `omp-kit service` | `service list\|install\|uninstall\|status\|doctor\|logs\|run` | Manage the kit's launchd/systemd jobs; reads foreign jobs, never rewrites them | `omp-kit service list --json` |
| `omp-kit send` | `send SESSION PANE MESSAGE [--no-bead-reason TEXT] [--drop-dir PATH]` | Tags agent text; bare slash commands; refuses forgeries | `omp-kit send s %1 "status" --json` |
| `omp-kit brief` | `brief --repo PATH [--paths PATH...]` | Gate contract/digest; landed-line deletion candidates require author review | `omp-kit brief --repo . --json` |
| `omp-kit sha` | `sha SHA [--repo PATH]...` | Which fleet repos hold a commit; exit 0 found, 1 absent everywhere | `omp-kit sha dd82fb4e --json` |
| `omp-kit custody` | `custody check --repo PATH [--agent NAME] [--reserve [--ttl SECONDS] [--reason TEXT]] PATH` | Answer whether one repo-relative path may be edited, from git and reservations | `omp-kit custody check --repo /path/to/repo --json doc/README.md` |
| `omp-kit beads` | `beads migrate [--apply --yes]` | Lossless non-author repair | `omp-kit beads migrate --actor Reviewer` |
| `omp-kit intake` | `intake --from joshua --text TEXT --seat SEAT [--kind rule\|work]` | Record one request, resolve the receiving seat's role, print DO or ROUTE | `omp-kit intake --from joshua --text 'fix this test' --seat chief --json` |
| `omp-kit value` | `value [--project PATH]` | Measure the project's declared user-value metric against its target | `omp-kit value --project . --json` |
| `omp-kit imessage` | `imessage poll\|send TEXT\|notify-blocked\|brief` | Poll Joshua's handle into the lead seat (others dropped by hash); reply, push once per key, brief | `omp-kit imessage poll --json` |
| `omp-kit fleet` | `fleet flush-pending\|respawn [--apply --yes] [--panes SESSION:W.P,...]` | Idle panes with queued input and frozen turns; panes whose omp predates the latest relink (`--apply` respawns named idle panes; busy, frozen, dirty, holding and sessionless panes never touched) | `omp-kit fleet flush-pending --json` |
| `omp-kit scratch` | `scratch plan\|release DIR\|index-lock --repo DIR [--apply --yes]` | Release, quarantine and delete scratch (idle 72 h to quarantine, 7-day expiry); index-lock reports HELD pid/command and >30 min orphan helpers (`--reap --yes` renames; `--apply` refused) | `omp-kit scratch plan --json` |
| `omp-kit checkouts` | `checkouts plan\|reap [--idle-days N] [--apply --yes]` | Idle ovnfs checkouts: `reap` archives the diff, then removes | `omp-kit checkouts plan --json` |
| `omp-kit reserve` | `reserve GLOB... --reason BEAD`, `release GLOB...\|--all`, `reservations [--check-staged]` | Board file reservations, one leased task per glob; `omp-kit release` frees, `omp-kit reservations` lists and audits | `omp-kit reserve 'src/mod/**' --reason ID --json` |
| `omp-kit tern` | `tern catalog\|doctor\|ctl\|script\|native\|api\|sdk\|coverage\|surface\|render` | [Native SDK/control integration](docs/tern-integration.md): context-bound Luau, drift, wire codecs; explicit targets | `omp-kit tern catalog --filter cx.agents` |
| `omp-kit tern-ref` | `tern-ref build\|query\|validate\|drift [--root DIR]` | Version-pinned local Tern Plugin SDK reference, with blind-label eval and drift re-index | `omp-kit tern-ref query --query 'restyle without rebuild'` |
| `omp-kit infra` | `infra pin\|check\|promote\|undo\|upgrade-plan\|upgrade-verify` | Pin, test, promote toolchain; gate machine upgrades | `omp-kit infra pin --json` |
| `omp-kit ci` | `ci status\|wait --repo OWNER/REPO --sha SHA [--workflow NAME] [--since ISO8601] [--timeout-s N]` | Cached CI status per repo (`UNAVAILABLE` past 180 s); wait exits 0 success, 1 failure, 3 timeout | `omp-kit ci status --json` |
| `omp-kit examples` | `examples [memory-off\|mnemopi-manual\|model-roles\|mcp\|omp-watch\|skill-set --from-history DAYS]` | Read-only profile recipes; never activates a profile | `omp-kit examples skill-set --from-history 7 --json` |
| `omp-kit quickstart` | `quickstart` | Safe first commands and their limits | `omp-kit quickstart` |
| `omp-kit help` | `help [TOPIC]` | Grammar for a command | `omp-kit help update` |
| `omp-kit completion` | `completion bash\|zsh\|fish` | Shell completion | `omp-kit completion zsh` |
| `omp-kit capabilities` | `capabilities [--command NAME]...` | Runnable commands; narrow to names or quoted command paths (repeatable or comma-separated) | `omp-kit capabilities --json --command land` |
| `omp-kit schema` | `schema` | Envelope, command data, exit codes and grammar | `omp-kit schema --json` |
| `omp-kit robot-docs` | `robot-docs guide` | Automation guidance from the live grammar | `omp-kit robot-docs guide` |

`verify` provisions the exact export's locked dependencies, including literal npm
`--prefix`/`-C` targets. A declared Yarn `packageManager` uses Corepack; make it
available on the verifier's runtime PATH (Node 25 and later do not bundle it).
Replays carry the explicit verifier actor. Environment-only failures leave the
target tracker unchanged; actual assertion failures still become `REWORK`.

### Subcommands

| Subcommand | What it does | Example |
|---|---|---|
| `apply policy` | Per-profile TTSR keys via native `omp config set`, with profile backup and read-back; `--profiles NAMES\|all`, `--include-default`. The apply writes a reversal receipt; `undo` restores the values | `omp-kit apply policy --plan --json` |
| `apply extensions` | Install portable defaults into selected profiles; `--fleet` selects the external-tool fleet integrations instead | `omp-kit apply extensions --plan --profiles all --json` |
| `apply plugin` | Link the kit plugin package into profiles (`--store` is the kit root holding `package.json`, `rules/`, `extensions/`); bare form plans the default profile, else `--profiles all --include-default` | `omp-kit apply plugin --plan --profiles all --include-default --json` |
| `apply mcp` | Import MCP servers from claude, cursor, codex, project, or a JSON `mcpServers` file into profiles' `mcp.json`. A fresh HOME has no source (`SOURCE_UNAVAILABLE`): seed the file in the example, then `--from` it | `echo '{"mcpServers":{"x":{"command":"true"}}}' > "$HOME/.cache/mcp.json" && omp-kit apply mcp --from "$HOME/.cache/mcp.json" --servers all --profiles all --plan --json` |
| `activation opt-out` | Record an opt-out with a reason; empty reasons are refused and nothing is written | `omp-kit activation opt-out --item service:kit-update --reason 'no launchd' --json` |
| `repair --scope rules` / `policy` / `extensions` | Reversible repair (`github` unsupported: `UNSUPPORTED_REPAIR_SCOPE`) | `omp-kit repair --scope policy --plan --json` |
| `repair --scope state` | Restore the private state root to mode 0700, nothing else | `omp-kit repair --scope state --plan --json` |
| `service list` / `status [JOB\|--all]` | Known jobs with installed and loaded state. `loaded` true with `installed` false means the label runs from another install | `omp-kit service status --all --json` |
| `service install JOB` | Render, diff, back up, bootstrap, verify; `--replace` takes over a label loaded from another plist; needs `$HOME/.local/bin/omp-kit` first, else `LAUNCHER_UNAVAILABLE` | `omp-kit service install omp-watch --dry-run --json` |
| `service uninstall JOB` | Bootout and move the plist to backup; `--purge-logs` deletes logs | `omp-kit service uninstall omp-watch --apply --yes --json` |
| `service doctor [JOB\|--all]` | Read-only checks; `--fix --apply --yes` reinstalls drifted jobs and rotates logs | `omp-kit service doctor --all --json` |
| `service logs JOB` | Print out or err logs (`--errors`, `-n N`) | `omp-kit service logs omp-watch -n 50` |
| `service run JOB` | Run one job now and write a receipt | `omp-kit service run omp-watch --json` |
| `imessage poll` | Deliver new handle messages; others dropped by hash; no redelivery on restart | `omp-kit imessage poll --json` |
| `infra pin` | Pinned toolchain versions and drift (`--file PATH`) | `omp-kit infra pin --json` |
| `infra check` | Run the ladder with a candidate binary first on PATH: `PASS`, `FAIL`, `INCONCLUSIVE`; refuses above 1.5x cores unless `--wait` or `--force` | `omp-kit infra check --tool bun --candidate X.Y.Z --binary /abs/bun --json` |
| `infra promote` | Certify a checked candidate into the pin file (`--human --apply --yes`) | `omp-kit infra promote --tool bun --candidate X.Y.Z --binary /abs/bun --human --apply --yes` |
| `infra undo` | Restore the pin file from a promote backup | `omp-kit infra undo --receipt PATH --apply --yes` |
| `scratch plan` / `release DIR` / `apply` | Finish tasks; legacy: `--legacy-owner --reason TEXT --yes` | `omp-kit scratch release DIR --bin throwaway --now --json` |
| `examples memory-off` / `mnemopi-manual` / `model-roles` / `mcp` / `omp-watch` / `skill-set` | Versioned, unverified recipes for manual use; `omp-watch` renders the service file without installing it | `omp-kit examples omp-watch --json` |
| `planning convert` | Fenced Markdown plan to native beads: dry-run uses a fresh isolated DB; `--apply` needs `--tracker-root DIR --actor ACTOR --yes`; needs native `br` on PATH (else `BR_UNAVAILABLE`) | `omp-kit planning convert --plan PLAN.md --mission M --dry-run --db var/agent-tmp/plan-run --json` |
| `review reduce` | Minimize a public-synthetic false fire without weakening its benign context | `omp-kit review reduce --rules /abs/rules --fixture /abs/fixture.json --json` |

### Doctor scopes

| Scope | What it reports | Example |
|---|---|---|
| `--scope kit` | Rules, manifest and packaged planning skill (missing = drift; unscoped checks existing `~/.agents/skills/jeff-planning-enhanced` only) | |
| `--scope omp` | OMP launcher identity and its source package | |
| `--scope rules` | Installed, effective, project, and retired rules against the manifest | |
| `--scope policy` | Per-profile TTSR keys through native `omp config get` | |
| `--scope settings` | Per-key TTSR status for the selected profiles | |
| `--scope extensions` | Extension listing and imports that would fail to load | |
| `--scope router` | Router skill tooling presence | |
| `--scope profile` | On-disk settings, with the limits of what they prove | |
| `--scope lsp` | Config layers; `--deep --yes` waits for initialized TypeScript diagnostics (private fixture) | `omp-kit doctor --scope lsp --file src/cli.ts` |
| `--scope project-loading` | Startup inputs a project would load | `omp-kit doctor --scope project-loading --project PATH` |
| `--scope work` / `--scope model` | Git; weekly model rates/tokens, UNKNOWN (source-only; no live/causal proof) | `omp-kit doctor --scope work` |
| `--scope sessions` | Running OMP sessions: `CURRENT`, `STALE`, or `UNVERIFIED` against the install | |
| `--scope load` | Load average and memory pressure: `OK` or `CONTENDED` | |
| `--scope memory` | Memory configuration readiness for a profile | `omp-kit doctor --scope memory --profile NAME` |
| `--scope mcp` | MCP readiness for a named profile or `--profile default`; `--sources` lists servers in other harness configs | `omp-kit doctor --scope mcp --profile NAME` |
| `--scope context` | Context inventory for a profile and project | `omp-kit doctor --scope context --profile NAME` |
| `--scope browsers` | Browser processes and leftover automation clones | |
| `--scope services` | launchd jobs: running, idle, failing, path mismatch; `--services FILE` checks a required-jobs list | |
| `--scope regex-tools` | Regex engineering tools on PATH | |
| `--scope mail_backend` | Board answers as `BOARD_PROFILE` or, if unset or empty, `AGENT_NAME`; explicit `FLEET_MAIL_BACKEND=am` skips the Board check | |
| `--scope test-scope` | Runner scratch exclusions; `OMP_KIT_FLEET_WATCH_CONFIG` selects input | `omp-kit doctor --scope test-scope --json` |
| `--scope gates` | Python `br` admission on owned fixtures; no live writes | |
| `--scope dicklesworthstone` | Installed agent tools (`ntm`, `am`, `caam`, ...) behind their latest release | |
| `--scope beads` | Acceptance criteria kept in their dedicated field | `omp-kit doctor --scope beads --project PATH` |
| `--scope reservations` | Exclusive Agent Mail holds past the age limit | `omp-kit doctor --scope reservations --project PATH` |
| `--scope identity` | Pane identities that are missing, shared, or stale | `omp-kit doctor --scope identity --project PATH` |
| `--scope flywheel` | Fleet practice grades from git and the tracker (`BEADS_DB`) | `omp-kit doctor --scope flywheel --project PATH` |
| `--scope fleet` | Live panes and Agent Mail: `DIRECTOR_DOING_WORK`, `COMMUNICATION_PURGATORY`, frozen turns, stale steering | |
| `--scope ownership` | Records with no live or tracked owner | |
| `--scope derived` | Literal facts in config files that a probe should replace | `omp-kit doctor --scope derived --project PATH` |
| `--scope layout` | Deviations from the standard repo layout | `omp-kit doctor --scope layout --project PATH` |
| `--scope public-files` | Missing standard public files | `omp-kit doctor --scope public-files --project PATH` |
| `--scope github` | Read-only GitHub capability probes | |
| `--scope secrets` | Files holding an Infisical value, by file and vault name; `--staged` for the pre-commit hook | `omp-kit doctor --scope secrets --staged` |
| `--scope stale-worktree` | Worktree paths that remove lines landed in HEAD, with the blamed commit and bead | `omp-kit doctor --scope stale-worktree --project PATH` |
| `--scope plugin_release` | Linked vs latest published plugin version, per profile | |
| `--scope mission` | Repos building through rch and whether their gate calls the kit lease | |
| `--scope hooks` | Stale hook members per fleet repo | |
| `--scope push-latency` | Repo median/max pre-push span and five slowest members from gate-events/current + `.1` (32 MiB/file); excludes transport and untimed rows; incomplete input is `PARTIAL` | `omp-kit doctor --scope push-latency --json` |
| `--scope rch` | Worker gc roots and health | |
| `--scope land` | Land guard identity: pane identity and reservations qualified against the publication parent | `omp-kit doctor --scope land --project PATH` |
| `--scope activation` | ON, OFF-WITH-REASON, or OFF-NO-REASON for rule packs, extensions, profile links, kit services, and hook members; OFF-NO-REASON exits nonzero | |
| `--scope release` | Exact origin/main cut readiness, including hosted CI for that commit; no suites or signing | `omp-kit doctor --scope release --project PATH` |
| `--scope access` | Opens `~/Desktop`, `~/Documents` and each network or removable mount with the kit's own binary under a 5 s deadline; a blocked open is `TCC_CONSENT_PENDING` (an unanswered macOS permission prompt, which hangs every new omp start), a refused one `DENIED` | `omp-kit doctor --scope access --json` |
`doctor` also takes rules-calibration flags (`--corpus-report`, `--labels`,
`--seed`, `--sample-size`, `--noisy-lower-bound`) for reading an F2 corpus
report without writing.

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
| `.omp/infra-pins.toml` | Toolchain pins for `infra` | kit copy, `--file` overrides |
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

See [docs/fleet-watch.md](docs/fleet-watch.md) for `fleet-watch.json`:
coordinator routes and operator settings. `project status` reads `mail-wake.jsonl` in the kit state root.

Turn on automatic updates (the environment is captured into the job file):

```sh
OMP_KIT_UPDATE_ENABLED=1 OMP_KIT_UPDATE_POLL=github OMP_KIT_UPDATE_REPO=JYeswak/omp-kit-companion \
  omp-kit service install kit-update --apply --yes
```

Warning: `service install --apply` reaches the real per-user launchd domain
whatever `HOME` is; never use a scratch `HOME`.

## Removal

Undo in reverse: `omp-kit undo RUN_ID --yes`, then
`omp-kit service uninstall JOB --apply --yes` bootouts each job and moves its
plist to backup (`--purge-logs` deletes logs). A policy apply id is also its
`receipt_id`; undo restores the TTSR values. Remove the
plugin (step 2): `omp plugin uninstall omp-kit-companion`. Then `rm -rf
"$HOME/.local/opt/omp-kit"` and the `$HOME/.local/bin/omp-kit` copy if
present. Receipts stay under the state root (`$XDG_STATE_HOME/omp-kit`, else
`~/.local/state/omp-kit`) unless removed too. `~/.cache/gh/.sigstore` is gh's.

## Troubleshooting

Moved to [docs/troubleshooting.md](docs/troubleshooting.md).

## Limitations

- **Source checkouts:** running `bun src/cli.ts` reports `kit` and `manifest`
  as `FAIL` and the version as `unreleased`; only an installed release can be
  verified.
- **Case gate versus live blocking:** `omp-kit test` proves registration,
  whole-payload matches and prefix behavior. Only the isolated live stage
  (`--full`) checks that a rule blocks. Stored TTSR values do not prove that a
  running OMP session loaded or enforced the policy.
- **Shadowing:** project-local rules can shadow installed global rules.
- **No sandbox:** passing rules prove the tested pack on the tested OMP, not
  your effective profile, and extensions do not isolate anything.
- **Platforms:** releases ship `darwin-arm64-none`, `linux-arm64-gnu` and
  `linux-x64-gnu`. Intel macOS (`darwin-x64-none`) is a CI probe only; the
  installer maps it but no archive is published.
- **Homebrew:** `packaging/homebrew/omp-kit.rb` is pinned to an old release
  and the tap is not published, so it is not an install path.
- **kit-callback config path:** the extension reads
  `~/.config/omp-kit/fleet-watch.json` directly and ignores
  `OMP_KIT_FLEET_WATCH_CONFIG`.
- **`update` is manual-input only:** it needs an exact version plus local index
  and archive; only the `kit-update` poll follows new releases, and it needs
  `gh`.
- **Several doctor scopes need context:** `mcp`, `memory` and `context` need
  `--profile`; `reservations` and `fleet` need `AGENT_MAIL_STORAGE_ROOT`; and
  `flywheel` needs a tracker database.

What was tried and did not work is in [NEGATIVE_EVIDENCE.md](NEGATIVE_EVIDENCE.md);
what is planned is in [ROADMAP.md](ROADMAP.md).

## FAQ

Moved to [docs/faq.md](docs/faq.md).

## About Contributions

Bug reports and focused proposals go through GitHub issues. A pull request is a proposal, not a merge commitment; the maintainer may independently implement a change after review. Never post session logs, local paths, credentials, or private transcripts. Workflow: `CONTRIBUTING.md`; sensitive reports: `SECURITY.md`.

Maintained by [JYeswak](https://github.com/JYeswak).

## License

MIT. See [LICENSE](LICENSE).

<!-- verified-ttsr-docs:start -->
Minimum supported OMP: 18.4.2.
Last verified against OMP 18.4.9 on 2026-10-01 by `bun test
tests/cli/docs.test.ts`. Refresh with `sh scripts/docs-footer.sh`; the
OMP certification workflow re-runs the same check against each new OMP
release before it becomes the certified version.
<!-- verified-ttsr-docs:end -->
