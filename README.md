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

A tested rule pack, 18 extensions, seven skills, and a guarded CLI for an
existing OMP install.

Install the newest release with `curl`, Python 3.9+, Git and GitHub CLI 2.69+
(installed, not logged in). The first rule check also needs `omp` and `bun`
on PATH; if Bun is missing, [install it](https://bun.sh/docs/installation) and
check `bun --version` in a new shell. See [Installation](#installation).

```sh
sh -c 'command -v curl >/dev/null 2>&1 || { echo "install: curl is required" >&2; exit 127; }; bootstrap=$(curl -fsSL --proto "=https" --proto-redir "=https" --connect-timeout 10 --max-time 30 --max-filesize 1048576 https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh) && test -n "$bootstrap" && printf "%s\n" "$bootstrap" | sh'
```

## TL;DR

OMP's stream-triggered rules (TTSR) interrupt an agent mid-turn. Without tests,
silent rules and false fires go unnoticed. omp-kit runs authored fire and
near-miss cases through OMP's matcher and reports drift in rules and profiles.
Fleet guards, services and the update channel are opt-in.

### Why use omp-kit

| Need | What omp-kit does |
|---|---|
| Know a rule fires | `omp-kit test` runs every authored case through the installed OMP matcher (G1 registration, G2 payload, G3 prefixes); `--full` adds the isolated live stage (G4) |
| Change profiles safely | `apply rules\|policy\|extensions\|plugin\|mcp` print a plan; `--apply --yes` writes and reads each changed key back |
| Reverse a change | `omp-kit undo RUN_ID --yes` restores one receipt; refuses if a file changed since |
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

Use `omp-kit doctor --scope rules` to check discovery.
Tripwires cover unverified completion, unevidenced closes, `--no-verify`,
secrets, config mutation, copied runtime facts, skips, and Actions polling.
Reminders cover pipe exits, silenced filter stderr, force pushes, pattern kills,
and embedded JS regex flags.

```sh
omp-kit test --json                       # bundled pack, G1-G3
omp-kit test --full --json                # plus the isolated live stage
```

For installed live proofs, set `OMP_KIT_CASE_CWD` to the absolute workspace
and `OMP_KIT_TEST_WORK_ROOT` to a directory under its `var/agent-tmp/`. The
directory and regular `.owner` marker must be yours, and `repo=` must name the
workspace. Runtime state stays inside that root; an invalid root is refused.

`omp-kit test --integrations --profile claude --json` runs the packaged matrix.
Inspect its verdicts, `realOmpIntegrity` and limitations before claiming
profile coverage.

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

`doctor --scope secrets` hashes readable Infisical values and reports only
locations and vault names. It checks shell/config files, LaunchAgents and tmux.
An unreachable vault or missing infisical-helpers `lib.sh` means `UNVERIFIED`
with `files_scanned` 0, not `PASS`.

```sh
omp-kit doctor --scope secrets --json
omp-kit doctor --scope secrets --staged   # staged blobs of the current repo
cp scripts/pre-commit-secret-scan.sh "$(git rev-parse --git-path hooks)/pre-commit"
```

The pre-commit hook blocks on a staged match (exit 1), warns if unavailable
(exit 3 or no `omp-kit`) and honors `OMP_KIT_BIN`.

CodeQL and OpenSSF Scorecard alerts are [advisory](https://github.com/JYeswak/omp-kit-companion/security/code-scanning); neither is required to merge.

### Guard extensions

The repo is an OMP plugin. `package.json` declares 18 extensions; guards include:

| Extension | Hooks | Behavior |
|---|---|---|
| `kit-seat-identity.ts` | load | Sets unset `AGENT_NAME` from its pane identity |
| `kit-guard-optin.ts` | `tool_call` | Loads the guard from `KIT_GUARD_SRC` for repos with `.omp/kit-guard.json`; a missing guard blocks every tool call |
| `fleet-guard.ts` | `tool_call` | Always refuses in-place `plutil` and system-temp writes. Opt-in: home writes, source copies, branches/worktrees, writes without exclusive reservations, mail-guard bypasses and overlong reservations |
| `kit-save-guard.ts` | session and tool hooks | Opt-in only: tracks session writes, reprompts at most twice for unsaved work, then warns. Never commits, stashes or pushes |
| `kit-flywheel-guard.ts` | session and native tool hooks | Re-reads held work; refuses self-closes and stranded work |
| `kit-agent-mail-guard.ts` | `tool_call`, `tool_result` | Opt-in: refuses mail not sent as the seat, off-list subjects, untyped `ack_required`, long or secret bodies, bulk reads |
| `kit-composer-state.ts` | session and turn hooks | TUI only: emptiness, SHA-256 and code-point count, never text. `OMP_KIT_COMPOSER_STATE=off` disables; `=on` enables without a registry. |
| `kit-inbox-wake.ts` | session start, poll | Wakes opted-in fleet seats on new Board mail by default |
| `kit-callback.ts` | `agent_end` | Sends terminal callbacks via `kit-seat` |
| `secret-output-guard.ts` | `tool_call`, `tool_execution_end` | Redacts secret-shaped output; preserves safe metadata |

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
An installed extension whose bytes are the file an installed kit release shipped
is refreshed to this release; the receipt keeps the old bytes for `omp-kit undo`.
A copy that matches no release (a hand edit) is left alone, and a symbolic link at
the destination is skipped by name; the plan's `extensions` list shows each file's
state (`absent`, `current`, `refresh`, `unmanaged`, `symlink`) with both digests.

The `ee-ambient-session-start.ts` extension adds optional OMP hooks that recall matching `ee` memories on session start, incoming agent messages, first edits and errors, show each memory at most once, and offer a one-time reminder to record whether a shown memory helped. `EE_AMBIENT_CONTEXT=off` disables the hooks; per-hook switches are `EE_AMBIENT_HOOK_AGENT_MESSAGE=off`, `EE_AMBIENT_HOOK_FIRST_EDIT=off`, `EE_AMBIENT_HOOK_AFTER_ERROR=off` and `EE_AMBIENT_HOOK_WRITE_REMINDER=off`, and the agent-message recall interval is `EE_AMBIENT_HOOK_AGENT_INTERVAL_MS` (default 60 s, minimum 15 s).

### Skills

`skills/` ships seven OMP skills:

- **omp-kit-native:** use kit verbs for fleet work; report missing verbs.
- **omp-native:** `omp ttsr list/test/scan`, plugin links and read-only settings.
- **jeff-planning-enhanced:** plan, review, beads and `omp-kit planning score`.
- **fleet-restart:** use Tern's native session lifecycle. Restart doesn't reload
  OMP extensions or resume paused goals. Check links read-only with
  `skills/fleet-restart/scripts/fleet_restart.py align --version X.Y.Z`.
- **fleet-round:** `skills/fleet-round/scripts/fleet-round.ts` checks evidence;
  unobservable claims stay UNKNOWN.
- **backend-foundations:** decide 24 backend foundations, then verify them
  with signed owner approval using `omp-kit backend`.
- **frontend-foundations:** decide the 30 foundations, then run `omp-kit frontend`.

```sh
OMP_KIT_TERN_LIVE=1 bun test extensions/kit-goal-keepalive.test.ts -t NATIVESESSION1
bun test tests/cli/profile-align.test.ts
bun skills/fleet-round/scripts/fleet-round.ts check --config fleet.json --project app --focus app-e1,app-e2,app-e3
omp-kit planning score --json
```

`planning score` is diagnostic. Use `planning convert --admit` to check the
landed graph, and the [planning protocol](skills/jeff-planning-enhanced/SKILL.md#native-admission)
to bind an approved receipt to goal dispatch.

### Fleet operations

```sh
omp-kit send SESSION PANE "message" --json   # proves delivery; needs a bead id or --no-bead-reason
omp-kit goal-swap SESSION PANE "objective" --json # drop, confirm, set; prove new id
omp-kit fleet liveset --json                  # read-only: desired vs. observed seats
omp-kit fleet flush-pending --json           # plan: queued bands, frozen turns
```

`fleet liveset` compares local running seats with the operator-owned
`~/.config/omp-kit/fleet-liveset.v1.json`. Start with `enforcement: "report-only"`:

```text
{
  "schema_version": 1,
  "enforcement": "report-only",
  "rows": [
    { "agent": "ReviewSeat", "project": "/home/operator/projects/example", "live": true, "reason": "Review duty", "decision_id": "ops-42" }
  ]
}
```

Use the exact, case-sensitive agent name or `seat` address (`tern:<block-id>`,
`tmux:<session>:<window>.<pane>`, or local `conveyor:<lane>`) and an absolute
project path. `live: false` records an explicit sleep decision. The optional
`"wake": "operator-only"` counts a live seat without authorizing
automated wakes. Unlisted targets are not authorized in enforce mode.
Missing, unwanted or unknown seats and incomplete reads exit 1. The check
never starts or stops seats.

After reviewing the report, set `enforcement` to `"enforce"` to turn
would-refuse notices into wake refusals. A missing or unparseable file cannot
select enforcement. Fleet flush remains disabled until enforcement is on.

`send` verifies delivery through `ntm` or `tern:<block>` with `--window-key EP`.
Undelivered messages are retained: `PENDING_SUBMIT`, `NOT_DELIVERED`,
`REPLACED_UNPROVEN`; `--ack-pending` clears a hold.

### Reviewed installed-template imports

The import gate uses Node and TypeScript to reject dangling imports and parser
failures. Installed templates need a reviewed digest-bound mapping, not an
exemption. See [commit import hooks](docs/commit-imports.md) for activation and verification.

### Service jobs and kit updates

Launchd/systemd: `omp-watch`; every 60 s: `scratch-pressure`,
`load-watch`, `ci-poller`, `fleet-flush`, `imessage-bridge`; 300 s:
`kit-update`, `close-pass`; hourly: `claude-save`, [`am-retain`](docs/service-contract.md#agent-mail-retention),
`session-retain`, `cache-retain`, `autocut`, `rch-reclaim-schedule`; 6 h: `scratch-reaper`,
`fleet-lessons`, `tool-update`; daily: `cc-compress`, `cc-retain`, `skill-mine`, `imessage-brief`, `loop-close`; weekly: `gate-rationalize`; daemon: `cc`.
Install previews diffs, keeps backups, and retires definitions.

Configure `loop-close` with `loopClose.repo` in `fleet-watch.json` (or `LOOP_CLOSE_REPO`).
The job appends tracker notes without changing existing descriptions. New refusal
codes appear in its run receipt; it sends no notifications.

`loop-close` reports quiet refusal codes in `quietCodes`, with a finding if the
ledger was unavailable or truncated. Inactivity is diagnostic only: the job
does not file or update retirement tickets.

```sh
omp-kit service list --json
mkdir -p "$HOME/.local/bin" && cp "$HOME/.local/opt/omp-kit/bin/omp-kit" "$HOME/.local/bin/omp-kit" && chmod +x "$HOME/.local/bin/omp-kit"
omp-kit service install kit-update --dry-run --json
```

`service install` refuses `LAUNCHER_UNAVAILABLE` without the stable launcher.
Manual `update` needs the matching local index and archive (`LOCAL_SOURCE_REQUIRED`);
`kit-update` follows releases. A `PARTIAL` update keeps receipt-bound `undo` and
`postcheck_detail`; an empty report does not establish success.

OMP source cache details (fetch, verify, disable) live in [docs/omp-source-cache.md](docs/omp-source-cache.md).

## Design philosophy

**Plan before apply.** `--apply --yes` authorizes a change. Only the lead uses
`lessons add` or `checkin` with `--commit --bead ID` to publish append-only rows.

**Receipts and undo.** `undo` refuses changed files and reports `PARTIAL_UNDO`
if recovery is incomplete. Lesson rows are not undo receipts.

**Fail closed.** Missing evidence is `UNVERIFIED`, `NOT_RUN` or `UNAVAILABLE`,
not `PASS`. Exit codes: 0 success, 1 finding, 2 usage or blocked, 3 unavailable,
4 retryable, 77 not run (`heavy`: 75 deferred, 69 no `sbh` or `statfs`).

**Native OMP first.** Use OMP's matcher, `omp config get/set` and plugin loader.
See [native-OMP guide](docs/native-omp.md). The kit does not install OMP, models,
providers or profiles, or implicitly enable policy or extensions.

## Comparison

Moved to [docs/comparison.md](docs/comparison.md).

## Installation

- **To install:** `curl`, Python 3.9+, Git and GitHub CLI (`gh` 2.69+; the
  Ubuntu 24.04 distro package is too old). Check `curl --version`,
  `python3 --version`, `git --version` and `gh --version`. `gh` must be
  installed, not logged in. Linux builds need GNU libc.
- **For your first rule check:** an existing OMP (`omp --version`) and Bun
  (`bun --version`) on PATH. If Bun is missing, [install Bun](https://bun.sh/docs/installation),
  open a new shell (or add `$HOME/.bun/bin` to PATH) and check `bun --version`
  before running the example. The installer does not install either runtime.

Installer and kit updates require verified Sigstore/SLSA provenance from the
GitHub Actions issuer and this repository's release workflow, for the
selected tag's exact source commit. There is no hash-only activation.
Tool list with install and verify commands: [docs/setup.md](docs/setup.md).

### 1. Latest release installer (recommended)

```sh
sh -c 'command -v curl >/dev/null 2>&1 || { echo "install: curl is required" >&2; exit 127; }; bootstrap=$(curl -fsSL --proto "=https" --proto-redir "=https" --connect-timeout 10 --max-time 30 --max-filesize 1048576 https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh) && test -n "$bootstrap" && printf "%s\n" "$bootstrap" | sh'
```

[`get.sh`](installer/get.sh) runs only after a full download and fetches the
selected tag's installer, not `main`'s. See
[manual install](docs/setup.md#manual-install) to pin or inspect it.

Attached `.sigstore.json` bundles use an anonymous `git ls-remote` tag lookup.
Only a missing attachment permits legacy REST; invalid signatures never do.
Offline archives still need a sibling bundle and online tag authority.
Archive, manifest, USTAR and provenance checks precede launcher changes.

#### First rule check

See one unsafe sample fire and one safe sample stay quiet. This only tests
the two example inputs; it does not close a bead or change your OMP profile.
From a writable directory, run this block after installing. It uses the
active launcher's exact tag, not `main` or a second lookup of `latest`.

```sh
(
  set -eu
  export PATH="$HOME/.local/opt/omp-kit/bin:$PATH"
  command -v omp >/dev/null 2>&1 || { echo "first check: put omp on PATH" >&2; exit 127; }
  command -v bun >/dev/null 2>&1 || { echo "first check: install Bun and put bun on PATH (https://bun.sh/docs/installation)" >&2; exit 127; }
  version=$(omp-kit --version)
  tag="v${version#omp-kit }"
  case "$tag" in
    v[0-9]*.[0-9]*.[0-9]*) ;;
    *) echo "first check: use a published omp-kit release, not a source build" >&2; exit 2 ;;
  esac
  case "${tag#v}" in *[!0-9.]*|*..*|*.*.*.*|*.) echo "first check: invalid release tag" >&2; exit 2 ;; esac
  base="https://raw.githubusercontent.com/JYeswak/omp-kit-companion/$tag/examples/first-check"
  handout=$(mktemp -d "$PWD/omp-kit-first-check.XXXXXXXX")
  cd "$handout"
  mkdir rules
  for file in rules/kit-close-needs-evidence.md cases.tsv; do
    curl -q -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 30 --max-filesize 65536 \
      -o "$file" "$base/$file" || { echo "first check: cannot fetch $file at $tag; check your network or upgrade if this tag predates the example" >&2; exit 2; }
  done
  python3 -c 'import hashlib, sys
for path, expected in zip(sys.argv[1::2], sys.argv[2::2]):
    with open(path, "rb") as source:
        observed = hashlib.sha256(source.read(65537)).hexdigest()
    if observed != expected:
        sys.exit("first check: invalid handout bytes for " + path + "; fetch the exact release again")' \
    rules/kit-close-needs-evidence.md e13e350b04e5befc21635cc09695f9279ba1bd2d0fc25911ef3e02c4b2ee1fa0 \
    cases.tsv b77f2105c967c732effd6bf78050dab2a3a3566e3dc999cc7a6a7e350c5db76f
  printf 'Verified %s handout in %s\n' "$tag" "$PWD"
  omp-kit test --rules "$PWD/rules" --cases "$PWD/cases.tsv" --json
)
```

Expect exit `0`, `EXTERNAL_G1_G3`, and exactly two observations: line 2 is
`fire` (the guard caught a close without evidence) and line 3 is `quiet`
(a close with evidence did not trip the guard, even while streaming).
When OMP ships without source, the first run can fetch its exact source
package; follow [source-cache setup](docs/omp-source-cache.md) if that step
is unavailable, then rerun the block.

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

Autocut needs green GitHub CI and a main-role full-suite PASS for the exact SHA.
`scripts/release-local.sh` builds and signs; GitHub verifies the draft before
publication. `kit-update` (`OMP_KIT_UPDATE_POLL=github`) polls every 300 s and
relinks only after a successful postcheck. See [docs/release-procedure.md](docs/release-procedure.md).

### What a check proves

`status` reports installed files, project shadowing and the effective profile,
including which evidence it could not observe.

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

Workers record lessons and check-ins without `--commit`. Lead-only `--commit`
needs a clean `.omp/lessons.jsonl` on shared `main`, runs normal hooks and
never adopts peer edits. Check-ins refuse incomplete native activity coverage
unless you provide an explicit report with repeatable `--done`.

From the canonical repo, use `ovnfs new --name <name> --rev origin/main`.
Edit and commit there; the lead reserves paths at integration and runs
`omp-kit land --checkout <name> --bead <id> --review auto --message "<msg> [test]" --apply --yes`.

On a macOS agent login, `omp-kit browser ensure --launch --json` starts or
reuses the shared Chrome on `127.0.0.1:9225`, using `Profile 2` in
`~/.local/state/omp-kit/chrome-jfp`. Without `--launch` it only checks.
A recognized Chromium browser requesting remote debugging makes both paths refuse
before discovery; the command never stops a browser or emits a WebSocket URL.
CDP tools use `data.endpoint` and close only owned tabs, never the browser.
`--expect-endpoint URL` additionally rejects a different client setting.

Configure the named agent-only OMP profile with `browser.cdpUrl` set to
`http://127.0.0.1:9225` and `browser.relay` off. Export `PI_BROWSER_RELAY=0`
in the seat environment before running
`omp-kit browser ensure --omp-profile NAME --launch --json` from its project.
Set `OMP_KIT_AGENT_CHROME=1` on `project add --apply` to run that same check
before creating seats. Use OMP's
default `browser.open` without `app`. **Raw OMP eval overrides** such as
`app: "own"`, `app: "chromium"`, or an executable go around kit admission;
the kit does not block those or other programs that launch browsers directly.

| Command | Usage | What it does | Example |
|---|---|---|---|
| `omp-kit full-suite verdict` | `list [TREE] [--repo PATH] \| get TREE [--repo PATH]` | Show tree, judge identity, verdict and integrity, including invalid records | `omp-kit full-suite verdict list --json` |
| `omp-kit status` | `status` | Kit and OMP presence; runtime `effective_rules` is `NOT_RUN` (use `doctor --scope rules --json`); no changes | `omp-kit status --json` |
| `omp-kit lessons` | `lessons add --class CLASS --what TEXT --evidence TEXT [--kind KIND] [--project PATH] [--commit --bead ID]` | Append an evidence-backed lesson; `--commit` is lead publication | `omp-kit lessons add --class MISSING_EDGE --what w --evidence e` |
| `omp-kit fleet-lessons` | `fleet-lessons [--project PATH]... [--json]` | Read-only lesson advice, history and unresolved references | `omp-kit fleet-lessons --project . --json` |
| `omp-kit mine` | `mine --since DATE --until DATE [--project P\|--all\|--patterns] [--json]` | Read-only UTC-window mining. `--patterns --project <repo>` runs `policy/failure-patterns.jsonl` P20 registry: 0 quiet, 1 findings, 5 no receipt | `omp-kit mine --since 2026-10-01 --until 2026-11-01 --all --json` |
| `omp-kit milestone` | `milestone pin\|unpin SESSION BEAD... --reason TEXT`; `milestone date SESSION DATE --reason TEXT`; `milestone show SESSION`; `milestone launch SESSION [--set KEY=VALUE]` | Launch READY iff 4 resolve | `omp-kit milestone launch cfsios --json` |
| `omp-kit tools` | `verify NAME ...`; `update ovnfs [--plan\|--apply]` | Pinned hashes; update verifies and swaps with rollback | `omp-kit tools update ovnfs --apply --json` |
| `omp-kit checkin` | `checkin [--done TEXT]... [--blocked TEXT]... [--next TEXT]... [--project PATH] [--commit --bead ID]` | Record verified activity or explicit items; refuses unavailable coverage; `--commit` publishes as lead | `omp-kit checkin --done br-123 --next 'Verify the consumer' --json` |
| `omp-kit project` | `project add REPO --session NAME [--workers N] [--profile P] [--plan\|--apply] [--undo RECEIPT]`; `project status SESSION\|--all [--json]`; `project goal SESSION --set TEXT\|--from-file FILE\|--pause\|--drop [--apply]` | `.` or absolute; standalone writes `.omp/fleet.json` + receipt. Status keeps UNKNOWN, live seat goal; goal rechecks digest. | `omp-kit project status --all --json` |
| `omp-kit test` | `test [--full] [--record] [--rules DIR --cases FILE] [--integrations] [--mcp] [--metamorphic] [--mutants] [--repeat N]` | Matcher conformance, external packs, live fixtures, per-profile integration, MCP proofs, mutation and flake checks | `omp-kit test --json` |
| `omp-kit frontend` | `frontend check [FLAGS]` | Run all project verifiers and seal build-bound evidence | `omp-kit frontend check` |
| `omp-kit backend` | `backend init [FLAGS]`; `backend check [--prepare-approval\|--approval PATH\|--selftest] [FLAGS]` | Scaffold 24 decisions; authenticate approval before running verifiers and seal repository-bound evidence | `omp-kit backend check --prepare-approval` |
| `omp-kit browser` | `browser ensure [--launch] [--expect-endpoint URL] [--omp-profile NAME]` | macOS: validate the one agent Chrome/CDP and optional native seat settings; `--launch` permits startup | `omp-kit browser ensure --omp-profile agent --json` |
| `omp-kit doctor` | `doctor [--scope NAME] [--project PATH] [--profile NAME] [--staged] [--deep --yes]` | Read-only diagnosis of one scope (below) | `omp-kit doctor --scope lsp --json` |
| `omp-kit health` | `health` | Monitoring status | `omp-kit health --json` |
| `omp-kit apply` | `apply rules\|policy\|extensions\|plugin\|mcp [--plan\|--apply]` | Plan/apply a kit component with a receipt | `omp-kit apply rules --plan --json` |
| `omp-kit activation` | `activation opt-out --item ITEM --reason TEXT [--by NAME]` | Record a safeguard opt-out with a reason | `omp-kit activation opt-out --item service:kit-update --reason 'no launchd' --json` |
| `omp-kit repair` | `repair --scope rules\|policy\|extensions\|state\|github\|skills\|repo-index [--plan\|--apply --yes]` | Reversible repair of one scope | `omp-kit repair --scope rules --plan --json` |
| `omp-kit migrate` | `migrate [--plan\|--apply --yes]` | Move legacy `~/.agents/rules` copies to plugin layering; edited copies kept and flagged | `omp-kit migrate --plan --json` |
| `omp-kit undo` | `undo RUN_ID [--yes]` | Restore a verified receipt | `omp-kit undo RUN_ID --yes` |
| `omp-kit audit` | `audit` | Receipt chronology | `omp-kit audit --json` |
| `omp-kit why` | `why RUN_ID` | Explain a recorded run | `omp-kit why RUN_ID --json` |
| `omp-kit explain` | `explain [--seat S] [--last N]` | Gate-event history and gate-contract forms from fleet roots or the current repository; other repo paths are skipped; DCG is not read without a verified seat join | `omp-kit explain --seat RoseSquirrel --json` |
| `omp-kit update` | `update --plan\|--apply` or `update --reconcile RECEIPT --yes` | Retry a held version with `--apply --retry-held V --version V` and its certified `--index` and `--archive`. | `omp-kit update status --json` |
| `omp-kit review` | `review rules\|reduce` | Compare rule versions on witness unions or minimize a reproduced false fire | `omp-kit review rules --incumbent-rules /old/rules --incumbent-cases /old/cases.tsv --candidate-rules /new/rules --candidate-cases /new/cases.tsv --json` |
| `omp-kit corpus` | `corpus --sessions ABS_DIR [--out ABS_FILE] [--plan]` | Per-rule fire rates over transcripts; never uploads; `--sessions` must exist (fresh HOMEs have none) | `omp-kit corpus --sessions /abs/sessions --json` |
| `omp-kit skill-mine` | `skill-mine [--apply] \| status \| coverage --backlog PATH` | Mine 4 sources; prove rules held | `omp-kit skill-mine --json` |
| `omp-kit skills` | `skills find Q... [--bm25] [--sections] \| skills index \| skills manual [--profile NAME] \| skills canary-report` | Find skills or exact sections, build their corpus, apply or undo a smaller catalog, report canaries; mark stale fallback. | `omp-kit skills find isolated checkout --sections --json` |
| `omp-kit lsp` | `lsp setup --plan [--project PATH] [--file PATH]` | Readiness only; full needs source-backed OMP | `omp-kit lsp setup --plan --json` |
| `omp-kit memory` | `memory audit --store-root PATH --yes` | Consented audit of a Mnemopi store | `omp-kit memory audit --store-root /private/isolated/mnemopi --yes --json` |
| `omp-kit planning` | `planning score\|skills\|convert\|adopt\|round\|kickoff\|prompt\|reviews` | Planning diagnostics and skills. | `omp-kit planning score --fleet --json` |
| `omp-kit mission` | `mission validate\|anchor [--project PATH]` | Check `.omp/mission.toml`; `anchor` compares live Mission with the record | `omp-kit mission anchor --json` |
| `omp-kit preflight` | `preflight commit\|claim\|in-review\|close [BEAD]` | Every finding an act faces, with fix, at once; changes nothing | `omp-kit preflight close x` |
| `omp-kit verify` | `verify BEAD --export SHA` · `verify --record COMMAND [--expect-text TEXT]` | Non-author close after exact-export acceptance replay. Active beads require `in_review`; open beads are supported. An unavailable attempt ledger records `NOT_RECORDED` and its reason. `--record` proposes a box without changing the tracker; `--expect-text` requires the claimed output. | `omp-kit verify x` |
| `omp-kit verify migration-count` | `verify migration-count --tracker PATH [--tracker PATH ...] [--json]` | Count active acceptance boxes needing an explicit outcome. Reads trackers without syncing or executing them; unreadable trackers count nothing. | `omp-kit verify migration-count --tracker ~/Developer/omp-kit --json` |
| `omp-kit verify ledger` | `verify ledger rebind --reason volume-migration` | Rebind from Time Machine originals, or use `--new-epoch` to archive the old pages and mark earlier coverage unknown. | `omp-kit verify ledger rebind --help` |
| `omp-kit slice-verify` | `slice-verify --overlay PATH [--test FILE...]` | Base-vs-overlay verdict | `omp-kit slice-verify --overlay src/next.ts --test tests/cli/next.test.ts` |
| `omp-kit drain` | `drain close-queue\|stale-claims (--db PATH \| --project DIR) [--repo DIR] [--json]` | Report landed-but-open beads and orphaned claims; reclaim only with no live holder; UNKNOWN never reclaimed | `omp-kit drain stale-claims --project .` |
| `omp-kit load` | `load watch` | Load census sample to the state root | `omp-kit load watch --json` |
| `omp-kit heavy` | `heavy [--label LABEL] [--lane NAME] [--no-wait] [--max-runtime S] -- COMMAND [ARG ...]` | Load/disk-admitted command at nice 10 (75 deferred, 124 over budget, 69 unobserved) | `omp-kit heavy --label cli-tests -- bun test tests/cli` |
| `omp-kit disk-admit` | `disk-admit --bytes N` | Large-byte admission: exit 10 under floor+burst, 1 unjudged | `omp-kit disk-admit --bytes 3221225472` |
| `omp-kit writewatch` | `writewatch census\|coverage` | Native census/coverage; incomplete coverage is typed, never green | `omp-kit writewatch coverage --json` |
| `omp-kit graph hygiene` | `graph hygiene [--repo PATH] [--repair --yes] [--actor NAME]` | Report loose beads, stale assignments and unclaimable bv picks per goal; `--repair --yes` releases only stale assignments | `omp-kit graph hygiene --repo . --json` |
| `omp-kit next` | `next --role worker\|director [--repo PATH] [--agent NAME] [--full-facts]` | Read-only stage, scoped action, or why it is blocked | `omp-kit next --role worker --agent Seat --json` |
| `omp-kit grader next` | `grader next [--repo PATH] [--agent NAME]` | Select one prioritized grader action; unavailable sources read UNKNOWN, never empty | `OMP_KIT_GRADE_WAVE=/path/to/grade_wave.py omp-kit grader next --repo . --json` |
| `omp-kit rch`, `omp-kit repro` | `rch lease --slots N --plan -- CMD`; `repro check --artifact CMD --hosts H1,H2` | `rch` plan (`status --json`); `repro` = two-host byte-identical build | `omp-kit repro check --artifact 'bun build' --hosts A,B --json` |
| `omp-kit converge` | `converge --repo PATH [--apply [--yes]] [--push] [--no-fetch] [--ours PATH]... [--theirs PATH]...` | Report shared-main convergence; lead-only writes (`--apply --yes` confirms apply). Preserves peer work, refuses owner conflicts, never force-pushes | `omp-kit converge --repo . --json` |
| `omp-kit land` | `land --paths PATH...\|land --patch FILE\|land --exact-parent SHA [--queue --approved-diff HASH]\|land --checkout NAME --bead ID --review auto -m MSG --apply --yes` | [Push check](docs/land.md) protects publication; `--queue` waits behind live pre-FIFO holders and clears dead ones | `omp-kit help land` |
| `omp-kit pipeline` | `pipeline run --bead ID --repo PATH --parent SHA --result-dir DIR\|check --bead ID [--repo PATH] [--parent SHA] [--paths PATH...] [--result-dir DIR]\|serve --once --repo PATH --result-dir DIR\|cancel --bead ID --result-dir DIR --reason TEXT\|stats --result-root DIR` | Third dispatch: checked split or `oversize-justified`; stats: capped beads; check is read-only | `omp-kit pipeline serve --repo . --result-dir var/pipeline --once --json` |
| `omp-kit push-check` | `push-check --commit SHA [--repo PATH]` | Record a commit's `.omp/push-check` verdict | `omp-kit help push-check` |
| `omp-kit pr` | `pr open --bead ID [--reviewer NAME] [--base BRANCH] [--slug SUFFIX] [--repo PATH]` | Push exact HEAD to `wip/<agent>/<bead-slug>`, open its pull request for hosted CI before land (J-2026-12-11-34), set the bead `in_review` | `omp-kit pr open --bead ompkit-y6j5k.2 --json` |
| `omp-kit shipsignal` | `shipsignal [--json]` | Read-only: oldest reviewed-unshipped change/pod; journal-bound kit bytes/seat or UNKNOWN | `omp-kit shipsignal --json` |
| `omp-kit ovnfs-land` | `ovnfs-land --repo PATH --checkout PATH --base SHA --apply --yes` | Serialize a committed worker checkout into main | `omp-kit help ovnfs-land` |
| `omp-kit save` | `save -m MSG -- PATH...` | Lead-only recovery adapter for present, authorized integration paths; not a worker save or handoff | `omp-kit help save` |
| `omp-kit service` | `service list\|install\|uninstall\|status\|doctor\|logs\|run` | Manage kit launchd/systemd jobs; reads foreign jobs, never rewrites them | `omp-kit service list --json` |
| `omp-kit send` | `send SESSION PANE MESSAGE [--no-bead-reason TEXT] [--drop-dir PATH]` | Sends agent text through the addressed seat's kit-seat request/receipt channel; refuses shell and no-record panes NO_SEAT, slash controls, and forgeries | `omp-kit send s %1 "status" --json` |
| `omp-kit goal-swap` | `goal-swap SESSION PANE OBJECTIVE [--cwd PATH] [--tern-session NAME] [--window-key EP]` | Swaps a Tern seat's goal: drop, confirm in the bound pane, set, prove fresh id + exact objective from the journal | `omp-kit goal-swap omp-test tern:4117 "queue" --json` |
| `omp-kit state` | `state hold PATH\|landed SHA\|tip [--repo PATH]` | Answer a state question by running its probe and printing the command and raw result: commit ancestry, path holders and remaining seconds, a fetched remote tip; unknown is never free or unchanged | `omp-kit help state` |
| `omp-kit brief` | `brief --repo PATH [--paths PATH...]` \| `brief frontier` \| `brief build` | Gate contract, frontier or ops brief | `omp-kit brief frontier` |
| `omp-kit sha` | `sha SHA [--repo PATH]...` | Which fleet repos hold a commit; exit 0 found, 1 absent | `omp-kit sha dd82fb4e --json` |
| `omp-kit custody` | `custody check --repo PATH [--agent NAME] [--reserve [--ttl SECONDS] [--reason TEXT]] PATH` | Whether one repo-relative path may be edited, from git and reservations | `omp-kit custody check --repo /path/to/repo --json doc/README.md` |
| `omp-kit beads` | `beads migrate [--apply --yes]` | Lossless non-author repair | `omp-kit beads migrate --actor Reviewer` |
| `omp-kit intake` | `intake --from joshua --text TEXT --seat SEAT [--kind rule\|work]` | Record one request, resolve the seat's role, print DO or ROUTE | `omp-kit intake --from joshua --text 'fix this test' --seat chief --json` |
| `omp-kit value` | `value [--project PATH]` | Measure the project's declared user-value metric against target | `omp-kit value --project . --json` |
| `omp-kit imessage` | `imessage poll\|send TEXT\|notify-blocked\|brief` | Poll Joshua's handle into the lead seat (others dropped by hash) | `omp-kit imessage poll --json` |
| `omp-kit fleet` | `fleet liveset\|flush-pending\|respawn` | Compare seats, inspect queued input and frozen turns, or plan respawning stale panes | `omp-kit fleet liveset --json` |
| `omp-kit scratch` | `scratch plan\|release DIR\|index-lock --repo DIR [--apply --yes]` | Preview, release, quarantine or delete scratch; index-lock reports HELD pid and orphan helpers | `omp-kit scratch plan --json` |
| `omp-kit checkouts` | `checkouts plan\|reap\|reaper\|census [--source DIR] [--write] [--sizes] [--timeout-ms N]` | Reaper and census | `omp-kit checkouts census --json` |
| `omp-kit checkout` | `checkout new --bead ID --purpose P [--source DIR] [--rev SHA] [--name NAME] [--lease 8h]` | Stamped per-seat checkout; ninth refuses `CHECKOUT_CAP` | `omp-kit help checkout new` |
| `omp-kit worktree` | `worktree resync --repo PATH --reason BEAD` | Restore safe paths to HEAD; keep unique edits | `omp-kit worktree resync -h` |
| `omp-kit hooks` | `hooks where [--repo PATH]` | Which git hooks run, and from where | `omp-kit hooks where --json` |
| `omp-kit reserve` | `reserve GLOB... --reason BEAD`, `release GLOB...\|--all [--reason BEAD]`, `reservations [--check-staged] [--stale N]` | `omp-kit release --reason BEAD`; `omp-kit reservations` | `omp-kit reserve 'src/mod/**' --reason ID --json` |
| `omp-kit tern` | `tern catalog\|doctor\|ctl\|script\|native\|api\|sdk\|coverage\|surface\|render` | [Native SDK/control integration](docs/tern-integration.md): context-bound Luau, drift, wire codecs; explicit targets | `omp-kit tern catalog --filter cx.agents` |
| `omp-kit infra` | `infra pin\|check\|promote\|undo\|upgrade-plan\|upgrade-verify` | Pin, test, promote toolchain; gate upgrades | `omp-kit infra pin --json` |
| `omp-kit ci` | `ci status\|wait --repo OWNER/REPO --sha SHA [--workflow NAME] [--since ISO8601] [--timeout-s N]` | Cached CI status (`UNAVAILABLE` past 180 s); wait exits 0 success, 1 failure, 3 timeout | `omp-kit ci status --json` |
| `omp-kit tick`, `omp-kit loop` | `tick run\|report\|prove\|selftest`, `loop --check-prompts\|--contract` | Chief tick and learning loop from the installed kit | `omp-kit tick run --json` |
| `omp-kit examples` | `examples [memory-off\|mnemopi-manual\|model-roles\|mcp\|omp-watch\|skill-set --from-history DAYS]` | Read-only profile recipes; never activates | `omp-kit examples skill-set --from-history 7 --json` |
| `omp-kit quickstart` | `quickstart` | Safe first commands and limits | `omp-kit quickstart` |
| `omp-kit help` | `help [TOPIC]` | Grammar for a command | `omp-kit help update` |
| `omp-kit completion` | `completion bash\|zsh\|fish` | Shell completion | `omp-kit completion zsh` |
| `omp-kit capabilities` | `capabilities [--command NAME]...` | Runnable commands; narrow by name or quoted path | `omp-kit capabilities --json --command land` |
| `omp-kit schema` | `schema` | Envelope, command data, exit codes, grammar | `omp-kit schema --json` |
| `omp-kit robot-docs` | `robot-docs guide` | Automation guidance from live grammar | `omp-kit robot-docs guide` |

`verify` provisions the export's locked dependencies, including literal npm
`--prefix`/`-C` targets. For a declared Yarn `packageManager`, put Corepack on
the verifier's PATH (not bundled in Node 25+). Replays use the verifier actor.
A load failure traced to a declared dependency outside the export reports
`ENVIRONMENT` and leaves the tracker unchanged; assertion failures still become
`REWORK`.

### Subcommands

| Subcommand | What it does | Example |
|---|---|---|
| `apply policy` | Per-profile TTSR keys via native `omp config set`, with profile backup and read-back; `--profiles NAMES\|all`, `--include-default`. The apply writes a reversal receipt; `undo` restores the values | `omp-kit apply policy --plan --json` |
| `apply extensions` | Install portable defaults into selected profiles; `--fleet` selects the external-tool fleet integrations instead | `omp-kit apply extensions --plan --profiles all --json` |
| `apply plugin` | Link the kit plugin package into profiles (`--store` is the kit root holding `package.json`, `rules/`, `extensions/`); bare form plans the default profile, else `--profiles all --include-default` | `omp-kit apply plugin --plan --profiles all --include-default --json` |
| `apply mcp` | Import MCP servers from claude, cursor, codex, project or a JSON `mcpServers` file into profiles' `mcp.json`. A fresh HOME has no source (`SOURCE_UNAVAILABLE`): seed the file in the example, then `--from` it | `echo '{"mcpServers":{"x":{"command":"true"}}}' > "$HOME/.cache/mcp.json" && omp-kit apply mcp --from "$HOME/.cache/mcp.json" --servers all --profiles all --plan --json` |
| `activation opt-out` | Record an opt-out with a reason; empty reasons are refused and nothing is written | `omp-kit activation opt-out --item service:kit-update --reason 'no launchd' --json` |
| `repair --scope rules` / `policy` / `extensions` / `skills` / `repo-index` | Reversible repair (`skills` saves the local `jeff-planning-enhanced` SKILL.md under `<state>/backups/<receipt id>/` first; `omp-kit undo RUN_ID` restores it; `github` unsupported: `UNSUPPORTED_REPAIR_SCOPE`; `repo-index`: foreign index/remote) | `omp-kit repair --scope policy --plan --json` |
| `repair --scope state` | Restore the private state root to mode 0700, nothing else | `omp-kit repair --scope state --plan --json` |
| `service list` / `status [JOB\|--all]` | Known jobs with installed and loaded state. `loaded` true with `installed` false means the label runs from another install | `omp-kit service status --all --json` |
| `service install JOB` | Render, diff, back up, bootstrap, verify; `--replace` takes over a label loaded from another plist; needs `$HOME/.local/bin/omp-kit` first, else `LAUNCHER_UNAVAILABLE` | `omp-kit service install omp-watch --dry-run --json` |
| `service uninstall JOB` | Bootout and move the plist to backup; `--purge-logs` deletes logs | `omp-kit service uninstall omp-watch --apply --yes --json` |
| `service doctor [JOB\|--all]` | Read-only checks; `--fix --apply --yes` reinstalls drifted jobs and rotates logs | `omp-kit service doctor --all --json` |
| `service logs JOB` | Print out or err logs (`--errors`, `-n N`) | `omp-kit service logs omp-watch -n 50` |
| `service run JOB` | Run one job now and write a receipt | `omp-kit service run omp-watch --json` |
| `imessage poll` | Deliver new handle messages; others dropped by hash; no redelivery on restart | `omp-kit imessage poll --json` |
| `infra pin` | Pinned toolchain versions and drift (`--file PATH`) | `omp-kit infra pin --json` |
| `infra check` | Run the ladder with a candidate binary first on PATH: `PASS`, `FAIL`; records `load1`/`ncpu` and never refuses or waits on load | `omp-kit infra check --tool bun --candidate X.Y.Z --binary /abs/bun --json` |
| `infra promote` | Certify a checked candidate into the pin file (`--human --apply --yes`) | `omp-kit infra promote --tool bun --candidate X.Y.Z --binary /abs/bun --human --apply --yes` |
| `infra undo` | Restore the pin file from a promote backup | `omp-kit infra undo --receipt PATH --apply --yes` |
| `scratch new` / `plan` / `release DIR` / `apply` | Reap a finished session's scratch while its parent seat runs; it leaves the seat cap only when nothing keeps it. Legacy: `--legacy-owner --reason TEXT --yes`. | `omp-kit scratch release DIR --bin throwaway --now --json` |
| `examples memory-off` / `mnemopi-manual` / `model-roles` / `mcp` / `omp-watch` / `skill-set` | Versioned, unverified recipes for manual use; `omp-watch` renders the service file without installing it | `omp-kit examples omp-watch --json` |
| `planning convert` | Rehearse, write, or admit bead plans; refuses unresolved unknowns and `BLOCKS_PLAN` rows. | `omp-kit planning convert --admit --plan PLAN.md --mission M --tracker-root DIR --json` |
| `planning prompt` | Print one pinned prompt (blend, refine, polish) after its sha256 check; `--out FILE` never overwrites. | `omp-kit planning prompt refine --plan PLAN.md --json` |
| `planning kickoff check` | Check a kickoff document (template: `skills/jeff-planning-enhanced/references/KICKOFF_template.md`) has content under What it is, Who uses it, End state and Constraints. Presence only; exits 1 on gaps. | `omp-kit planning kickoff check --file KICKOFF.md --json` |
| `planning reviews` | Check findings have evidenced dispositions, criticals are verified elsewhere, and the reviews table matches; `--table` prints it; `--seal-rounds DIR` checks the seal. | `omp-kit planning reviews --plan PLAN.md --findings FINDINGS.jsonl --dispositions DISPOSITIONS.jsonl --json` |
| `planning round` | Fresh round; `--planted-menu PATH` seals that menu in the round row first. | `omp-kit planning round --plan P --mission M --reviewer-model R --out D` |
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
| `--scope checkouts` | Checkout orphans, lost commits, growth and bytes | `omp-kit doctor --scope checkouts --json` |
| `--scope gates` | Python `br` admission on owned fixtures; no live writes | |
| `--scope dicklesworthstone` | Installed agent tools (`ntm`, `br`, `caam`, ...) behind their latest release | |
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
| `--scope push-latency` | Repo median/max pre-push span and five slowest members from gate-events; excludes transport and untimed rows; incomplete input is `PARTIAL` | `omp-kit doctor --scope push-latency --json` |
| `--scope rch` | Worker gc roots and health | |
| `--scope land` | Land guard identity: pane identity and reservations qualified against the publication parent | `omp-kit doctor --scope land --project PATH` |
| `--scope activation` | ON, OFF-WITH-REASON or OFF-NO-REASON for rule packs, extensions, links, services and hooks; OFF-NO-REASON exits nonzero | |
| `--scope release` | Exact origin/main cut readiness, including hosted CI for that commit; no suites or signing | `omp-kit doctor --scope release --project PATH` |
| `--scope release_skew` | Installed release vs `origin/main`: FAIL past 24 h of unreleased commits; unreadable refs are UNVERIFIED, never OK | |
| `--scope access` | Opens Desktop, Documents and mounts under a 5 s deadline; a blocked TCC prompt is `TCC_CONSENT_PENDING`, a refusal `DENIED` | |
`doctor` also takes rules-calibration flags (`--corpus-report`, `--labels`,
`--seed`, `--sample-size`, `--noisy-lower-bound`) for reading an F2 corpus
report without writing.

## Architecture

[Architecture diagram](docs/architecture-and-configuration.md#architecture).

## Configuration

[Configuration reference and examples](docs/architecture-and-configuration.md#configuration).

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
plist to backup (`--purge-logs` deletes logs). Undo restores the TTSR values. Remove the
plugin (step 2): `omp plugin uninstall omp-kit-companion`. Then `rm -rf
"$HOME/.local/opt/omp-kit"` and the `$HOME/.local/bin/omp-kit` copy if
present. Receipts stay under the state root (`$XDG_STATE_HOME/omp-kit`, else
`~/.local/state/omp-kit`) unless removed too.

## Troubleshooting

Moved to [docs/troubleshooting.md](docs/troubleshooting.md).

## Limitations

- **Source checkouts:** `bun src/cli.ts` reports `kit` and `manifest` as `FAIL`
  and the version as `unreleased`; only an installed release verifies.
- **Case gate versus live blocking:** `omp-kit test` proves registration,
  whole-payload matches and prefixes. Only the isolated live stage (`--full`)
  checks that a rule blocks; stored TTSR values do not prove a running session
  loaded or enforced it.
- **Shadowing:** project-local rules can shadow global rules.
- **No sandbox:** passing rules prove the tested pack on the tested OMP, not
  your effective profile, and extensions do not isolate anything.
- **Platforms:** releases ship `darwin-arm64-none`, `linux-arm64-gnu` and
  `linux-x64-gnu`. Intel macOS (`darwin-x64-none`) is a CI probe only; the
  installer maps it but publishes no archive.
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

Tried and failed: [NEGATIVE_EVIDENCE.md](NEGATIVE_EVIDENCE.md); planned: [ROADMAP.md](ROADMAP.md).

## FAQ

Moved to [docs/faq.md](docs/faq.md).

## About Contributions

Bug reports and focused proposals go through GitHub issues. A pull request is a proposal, not a merge commitment. Never post session logs, local paths, credentials or private transcripts. Workflow: `CONTRIBUTING.md`; sensitive reports: `SECURITY.md`.

Maintained by [JYeswak](https://github.com/JYeswak).

## Credits

**Jeffrey Emanuel** ([Dicklesworthstone](https://github.com/Dicklesworthstone)) wrote the tools and skills; **JSM** is his paid service at <https://jeffreys-skills.md>. `bun` (Oven), `git` and
`curl` run the kit; authors: [docs/credits.md](docs/credits.md).

## License

MIT. See [LICENSE](LICENSE).

<!-- verified-ttsr-docs:start -->
Minimum supported OMP: 18.4.2.
Last verified against OMP 18.4.9 on 2026-10-01 by `bun test
tests/cli/docs.test.ts`. Refresh with `sh scripts/docs-footer.sh`; the
OMP certification workflow re-runs the same check against each new OMP
release before it becomes the certified version.
<!-- verified-ttsr-docs:end -->
