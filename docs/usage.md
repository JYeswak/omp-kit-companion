---
status: current
---

# Usage

`$KIT` below is your installed release binary
(`$HOME/.local/opt/omp-kit/bin/omp-kit` after a default install). Every
fenced command is re-run by `bun test tests/cli/docs.test.ts`; unfenced
commands need local files or confirmation and are not checked.

## Look before changing

```sh verified rc=0 contains='"receipts":[]'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" audit --json
```

```sh verified rc=0 contains='"installed_rules"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" doctor --json
```

```sh verified rc=0 contains='"commands"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" capabilities --json
```

`audit` lists receipts, `doctor` diagnoses safely, `capabilities` prints
the exact command grammar (the same registry that drives `--help`).

## Verify backend foundations

`omp-kit backend init` scaffolds the 24 decisions. Set `--repo-dir` to the
immutable source export and `--service-url` to an optional HTTP(S) test
endpoint without credentials or a query. Implement the project verifiers
inside that export. `omp-kit backend check --prepare-approval` prints the
exact tree, decisions and reference digests without starting any verifier.

Use `omp-kit backend check --approval backend.approval.json` only from a
trusted runner that provisions the reviewer's Ed25519 public key outside
project control. See the [backend foundations skill](../skills/backend-foundations/SKILL.md)
for signing and isolation. `--write-evidence` selects a new file outside the
export; `--evidence` re-runs the checks against a prior file. The report
names failing foundation IDs and outcomes, not command lines or raw
subprocess output. `--selftest` exercises only Kit's synthetic fixtures.
A completed check still reports `data.overall: "NEEDS_JUDGE"` in JSON
when human judgment is outstanding. Signed execution approval does not
clear it; require `VERIFIED` to ship.

## Publish a kit site

`omp-kit site publish <dist> --project <pages-project> [--preview]` is the
only deploy path for a kit site. Run it from the site project root; `--project`
names the Cloudflare Pages project passed to `wrangler`, and `--preview`
deploys to the preview branch. It refuses before any `wrangler` call unless,
for the exact page being deployed (`dist/index.html`, or the single `.html`
file in `dist`):

1. **Story approved.** `frontend.foundations.json` carries a non-empty `story`
   block, and `frontend.approval.json` names its digest in `storyDigest`
   (`sha256:` over the canonical JSON of the block), with `decision: "approve"`
   and a non-empty `approver`.
2. **Direction picked.** `frontend.foundations.json` records
   `directions.rendered` with 2–4 unique direction ids and `directions.picked`
   naming one of them with the picking owner (`by`) and `reason`.
3. **Reviews pass.** `.omp-kit/site-reviews/receipts.json` has valid passing
   receipts for that page digest, and the truth, composition and accessibility
   passes all exist (a receipt covers a pass with its `pass` field or a cue
   starting with the pass name, for example `--cue truth`). Any `fail` or
   `HOLD` receipt refuses and names the review.
4. **Checks pass.** `site check` passes on the page and `frontend check
   --require-approval --approval frontend.approval.json` passes in the project.

The final result records the exact dist digest (sorted paths and contents) and
page digest, and only a green gate reaches `wrangler pages deploy`.

`omp-kit site score` reports counts and sizes, not quality: its output says
"floors met" and never "PASS".

## Named looks and the design close gate

A project may keep one decisions file per look (`<look>.frontend.foundations.json`).
`omp-kit frontend check` selects a sole look automatically, `--look NAME` checks
only that look, and `--all` checks every look in the current directory; receipts
are per look and bind the export commit, build digest, screenshot inventory and
criteria digest.

Closing a UI bead (label `ui` or `frontend`) requires a passing exact-export
`frontend check` receipt for every look plus an independent design record that
names `screenshot sha256:<digest>` of an image in that verified build (and
`look <name>` when several looks exist). `omp-kit verify` and the live-readback
path enforce the same gate, and `omp-kit preflight close BEAD --design-only
--reason "export <sha> ..."` reads that evidence without mutating the tracker.
An edit of a UI file without fresh passing receipts withholds a readiness claim
with `FRONTEND_CHECK_REQUIRED` (rule `kit-frontend-readiness`).

## Per-front-end records

A project with several front ends keeps one record trio per front end:
`frontend.foundations.json`, `frontend.evidence.json` and
`frontend.approval.json` in each front end's directory (the repo root for a
single front end). The conveyor, land and verify resolve each changed
front-end path to the nearest ancestor directory carrying a record, and judge
that change against that record alone; `buildDir` in the record is relative
to its directory. A changed front-end path with no record in its own directory
or an ancestor is refused naming its own missing `frontend.foundations.json`,
never judged by another front end's record. A repo whose only record is at the
root keeps the previous behavior.

## First-verification evidence

`omp-kit verify BEAD --export SHA` records original author claim/model,
verifier model, exact export and outcome under
`model_ledger.verification` in `omp-kit doctor --scope work --json`.
The first durable begin wins across retries; corrections append lineage
without rewriting it. Dry runs allocate no attempts.

`omp-kit verify BEAD --export SHA --self-replay` is the assignee's own
replay before handover (SELFREPLAY1). It runs every box on the exact
published export and prints each box's verdict and output, exits 1 when a
box fails, and closes nothing, ticks nothing, needs no lesson and allocates
no attempt, so it never counts as the non-author verification. Anyone but
the assignee is refused `AUTHOR_REQUIRED`; it does not combine with
`--dry-run` or `--live-readback`.

It leaves one receipt per bead at `<kit state>/self-replay/BEAD.json`
(bead, export sha, a sha256 of the parsed box letters, phases and bodies, actor,
time, and per box its index, phase, command, verdict and output sha256), pass
or fail (SELFREPLAYGATE1). It exits non-zero when the receipt cannot be
written. Ticking boxes after the replay does not invalidate the receipt;
editing a box does. The flywheel guard refuses
`br update BEAD --status in_review` unless that receipt exists, is by the
bead's assignee, matches the bead's current boxes, and every [build]/[landed]
box is PASS; [live]/[after]/[v] boxes and beads with no boxes are exempt. It
also refuses an id it cannot resolve or a missing id, a bead it cannot read
(retry), an acceptance rewrite in the same call (edit acceptance, self-replay,
then move), and a transition comment that names a commit other than the
receipt's export: only the `DONE <repo>@<sha>` subject binds, and a DONE ref
that is not a sha (`@HEAD`, a branch) is refused (name the exact sha you
replayed); other hashes in the comment are ignored. The refusal names
`omp-kit verify BEAD --export SHA --self-replay` with the receipt's own sha once
one exists (and `--tracker REPO` when the tracker is not the current
directory); the guard only reads the receipt and never runs a replay.

Unjudged/incomplete attempts and missing, expired or pre-recorder history
cannot count as judged PASS/FAIL. `counts` covers all scoped attempts;
`first_attempts` is the separate first-result cohort. Storage retains bounded
28-day pages. Source evidence is not an installed-upgrade or staffing-efficacy
claim.

## Apply one thing at a time

Rules, policy, and the project-loading guard are separate opt-ins. Preview
each plan, then request only that change with confirmation:

```sh verified rc=0 contains='"action":"PLAN"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" apply extensions --plan --json
```

`"$KIT" apply rules --plan --json` previews exactly which rules will be installed (see the
README try). `apply policy --plan` needs a profile selection and refuses
without one. Applying needs `--apply` plus interactive confirmation or
`--yes`; `--robot --json` returns the envelope without prompting but never
authorizes a write. `undo RUN_ID --yes` restores one verified receipt;
`why RUN_ID` explains it.

`apply extensions` refreshes an installed extension whose bytes are the file an
installed kit release shipped (its `release-manifest.json` records the digest);
the receipt keeps the old bytes for `undo`. A copy that matches no release (a
hand edit) is left alone, and a symbolic link at a destination is skipped by
name. `--only NAME[,NAME]` restricts the plan and apply to those extensions of
the selected policy, in policy order, and refuses unknown names with
`INVALID_EXTENSION_SELECTION`; only the selected extensions are added to
profiles. An extension the release's plugin manifest already loads in every
seat is skipped as `SKIPPED_PLUGIN_LOADED` and reported with state `plugin`.
The plan's `extensions` list gives each file's state (`absent`, `current`,
`refresh`, `unmanaged`, `symlink`, `plugin`) with the installed and release
digests.

The `ee-ambient-session-start.ts` extension adds optional OMP hooks that recall matching `ee` memories on session start, incoming agent messages, first edits and errors, show each memory at most once, and offer a one-time reminder to record whether a shown memory helped. `EE_AMBIENT_CONTEXT=off` disables the hooks; per-hook switches are `EE_AMBIENT_HOOK_AGENT_MESSAGE=off`, `EE_AMBIENT_HOOK_FIRST_EDIT=off`, `EE_AMBIENT_HOOK_AFTER_ERROR=off` and `EE_AMBIENT_HOOK_WRITE_REMINDER=off`, and the agent-message recall interval is `EE_AMBIENT_HOOK_AGENT_INTERVAL_MS` (default 60 s, minimum 15 s).

Legacy `~/.agents/rules` copies from before the plugin route move with
`migrate --plan`: each file is listed with its plugin equivalent and byte
diff. Copies identical to the installed plugin are removed on
`migrate --apply --yes` (backed up first, verified through `ttsr list`,
undoable); edited copies stay in place flagged for overlay, unknown files
are never touched. Without an installed plugin, apply refuses. Edited rows
carry the unified diff and the proposed native destination
(`.omp/agent/rules/<name>.md`, which outranks the plugin); rules nothing
serves are flagged unlisted.

## Bring MCP servers over from other harnesses

List the MCP servers configured for Claude, Cursor, Codex or the project
`.mcp.json`, and which OMP profiles (enumerated at run time, default
included) already have each. Env and header values are shown as names
only; nothing is started or written:

```sh verified rc=0 contains='"mcp_sources"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" doctor --scope mcp --sources --json
```

Import with `apply mcp`. On a terminal, omitting `--servers` and
`--profiles` walks you through source, servers and profiles, shows the
per-profile diff and asks once. Without a terminal the selection must be
explicit, and the command refuses naming the flags:

```sh verified rc=2 contains_err='MCP_SELECTION_REQUIRED'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" apply mcp --from claude
```

A worked example, importing three math servers into every profile:

    "$KIT" apply mcp --from claude --servers mathlas,z3-prover,wolfram-alpha \
      --profiles all --startup-timeout-ms mathlas=180000 --plan
    "$KIT" apply mcp --from claude --servers mathlas,z3-prover,wolfram-alpha \
      --profiles all --startup-timeout-ms mathlas=180000 --apply --yes
    "$KIT" test --mcp --profiles all --servers mathlas,z3-prover,wolfram-alpha \
      --call 'z3-prover:list_variables:{}' --expect 'z3-prover:.' \
      --call 'wolfram-alpha:wolfram_llm:{"query":"integrate x^2 from 0 to 3"}' \
      --expect 'wolfram-alpha:\b9\b' \
      --call 'mathlas:verify_numeric:{"value":"1.6449340668482264","closed_form":"pi**2/6"}' \
      --expect 'mathlas:"verified": ?true'
    "$KIT" undo RUN_ID --yes

What gets written: OMP's own `mcp.json` schema, validated against the
installed OMP `src/config/mcp-schema.json` before any write. OMP's native
`/mcp add` cannot carry env, cwd or timeout, so the kit writes the file
itself, inserting new entries without moving a byte of the existing ones,
with one receipt for every touched profile (`undo` restores them
byte-for-byte). A server name already present is never overwritten; a
differing one is reported as a conflict.

- Env values become references: `"KEY": "KEY"` (or the variable named by a
  `${VAR}` source value). OMP resolves an env value that names a set
  variable; when the variable is unset it passes the name itself through,
  so the plan marks those `UNSET NOW`. `--env-literal NAMES` copies chosen
  non-secret values verbatim after a secret scan.
- A likely literal credential anywhere in the rendered entry (args, URL,
  headers, a literal env value) refuses the whole plan.
- `--startup-timeout-ms N|NAME=N` writes OMP's per-server `timeout`, which
  bounds the connect handshake as well as every request (OMP's default is
  30000 ms; a cold `uvx` start that downloads torch needs more).
- `--override NAME=ABS_JSON` replaces one source entry with a corrected
  server entry, without editing the source config; the override path and
  hash go into the receipt.

Edit mode changes servers already in the profiles, reading no source, with
the same plan, receipt and `undo`. Only the named bytes change:

- `--env-command SERVER:KEY='!CMD'` (repeatable) rewrites one env value of
  an existing entry to an OMP command value. OMP runs a value starting with
  `!` through `/bin/sh` in the session cwd and caches its stdout, so a
  secret can stay in a store such as the macOS keychain and no file holds
  it. The command text is secret-scanned; a value without `!` is refused.
- `--enable NAMES` removes servers from a profile's `disabledServers` list.

For example, reading the Wolfram key from the login keychain in every
profile and re-enabling sympy-mcp in one:

    security add-generic-password -s WOLFRAM_APP_ID -a "$USER" -w   # prompts
    "$KIT" apply mcp --profiles all \
      --env-command 'wolfram-alpha:WOLFRAM_APP_ID=!security find-generic-password -s WOLFRAM_APP_ID -w' --plan
    "$KIT" apply mcp --profiles claude --enable sympy-mcp --apply --yes

`test --mcp` starts a fresh `omp --mode rpc` per profile against a private
mirror of that profile's agent config (OMP needs a model to make a call,
and `--profile` would need the mock model written into the real profile).
Before the session it checks each selected server's env: an upper-case
env-name reference that is unset in the environment OMP runs with and in
the dotenv files OMP loads (`~/.env`, `~/.omp/.env`, the profile's
`agent/.env`) is `ENV_UNSET`; a `!command` that fails or prints nothing
is `COMMAND_FAILED` (its output is never shown). OMP connects the servers
with its own strict stdio client, from a decoy cwd; `/mcp test` reports
each server's tools; a scripted mock model makes each `--call` through
OMP's tool bridge. A call is `CALLABLE` only when its text has no
error shape (`AUTH_ERROR`, `HTTP 4xx/5xx`, `Unauthorized`, `Forbidden`)
and matches its `--expect SERVER:REGEX`; error text is `CALL_FAILED` even
when the server set `isError` false, and an answer with no `--expect` is
`UNVERIFIED_RESULT`. Other states: `ZERO_TOOLS`, `START_TIMEOUT`,
`START_FAILED`, `NOT_CALLED` (tools listed, no `--call`) and
`NOT_CONFIGURED`. Anything but `CALLABLE` exits 1. A receipt lands under
the state root in `mcp-tests/`. `CALLABLE` means the server answered one
call through OMP and the answer matched the pattern, not that it is right.

## Keep up with OMP

Updaters install new OMP versions unattended. Record a passing test so
later runs can tell drift from breakage:

```sh verified rc=0 contains='"recorded":true'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" test --record --json
```

```sh verified rc=0 contains="omp_drift"
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" status --json
```

`status` then reports an `omp_drift` finding: OK on the recorded OMP,
DEGRADED once OMP changes or the last recorded test failed. Plain `test`
stays read-only and records nothing. For hands-off re-testing, render the
watcher and install it yourself:

```sh verified rc=0 contains="dry_run"
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
mkdir -p "$HOME/.local/bin" && cp "$KIT" "$HOME/.local/bin/omp-kit" && chmod +x "$HOME/.local/bin/omp-kit"
"$KIT" service install omp-watch --dry-run --json
```

It watches OMP's `package.json` and re-runs `test --record` on change,
notifying on failure exactly as the retired example did. The dry run
renders the plist, the diff and the install plan without changing
anything; add `--apply --yes` to install it for real. Install refuses a
label already loaded from a different plist unless `--replace` is given.

## Scratch lifecycle

`omp-kit scratch plan` previews recognized scratch roots and sessions without
changing them. `omp-kit scratch apply --apply` reaps eligible dead-owner
directories, quarantines unowned scratch idle for 72 hours or owner-released
scratch, expires quarantine after seven days, and stops identified abandoned
harness-server processes. A task owner can run `omp-kit scratch release DIR`
from the owner process or one of its descendants to attest that a direct
child of a scratch root is finished. The release does not immediately move
the directory; the next scratch-reaper run quarantines it only when no open
file descriptors remain. Released quarantine is retained for seven days,
then expires. Unreleased live sessions stay in place. Existing four-field
`.owner` markers from the fleet guard are recognized conservatively: a
currently live PID is kept because that format has no process-start identity.

Preview the service schedule with
`omp-kit service install scratch-reaper --dry-run`; on macOS this manages a
per-user LaunchAgent and on Linux systemd units. Install or update it with
`omp-kit service install scratch-reaper --apply --yes`. The LaunchAgent runs
at load and every six hours; the systemd timer starts at boot and repeats
every six hours.
`omp-kit service run scratch-reaper` applies those actions and records the run
receipt. Directory cleanup is limited to recognized scratch roots, not
unrelated cache directories; eligible abandoned harness-server processes are
also stopped.

A process started by launchd or systemd can be unable to open anything on a
network volume or an external disk that a shell can read (the kit's ovnfs
checkouts mount is such a volume on macOS). Before it touches any scratch
root, the scheduled run lists the network mounts and the mounts under
`/Volumes`, probes each with its own binary for 8 seconds, never discovers or
scans a root under one that does not answer, skips the checkout inventory,
and names each such mount in `blockedMounts` of its result. Scratch on a
blocked mount is reclaimed only by `omp-kit scratch apply --apply` run from
a shell.

## Register a project

`omp-kit project add REPO --session NAME --plan` previews registration and
`--apply --yes` writes it. `REPO` must be `.` (resolved from the current
directory) or an absolute canonical path with no symlinks or `..` segments; a
declared plan that scores `FAIL` refuses `PLAN_GATE_RED`.

A managed fleet needs a turn-on script configured by an absolute canonical
`OMP_KIT_RESPAWN_SEAT` path or a `respawnSeat` key in
`~/.config/omp-kit/fleet-watch.json`. In that mode `project add` mints the
director and `--workers N` seats, updates the fleet roster and fleet-watch
sessions, starts the seats, and delivers the first goal.

Without either setting, `project add` runs standalone instead of refusing: it
writes only the repository opt-in `.omp/fleet.json` and a receipt, mints no
seats (`agents: []`, census `0/0`), and skips the roster and fleet-watch stores.
`project add REPO --session NAME --undo RECEIPT --yes` removes the opt-in.

## Update the kit, not OMP

`update --plan` and `update --apply` resolve and verify the newest published
release through GitHub CLI (`gh`), checking its exact tag, release index and
platform archive digest; `--apply` still requires explicit `--yes` consent and
verifies the release attestation before activation. To use explicit local
artifacts instead (the local-triple opt-out), pass all three of `--version`,
`--index` and `--archive` with absolute index and archive paths; supplying only
some of the three refuses `LOCAL_SOURCE_REQUIRED`:

```sh
"$KIT" update --plan --json
"$KIT" update --apply --yes --json
"$KIT" update --plan --version "$KIT_VERSION" \
  --index "$KIT_INDEX_LOCAL" --archive "$KIT_ARCHIVE" --json
```

Manual `update --apply` and the service `kit-update` job activate the selected
kit release, then rerun the matcher and live post-checks against current OMP
before relinking every covered profile, including default. The plugin apply
writes a separate receipt listing each profile's before/after link; undo it
with `omp-kit undo <plugin-receipt> --yes`. `doctor` fails and names profiles
whose plugin link differs from the installed release. OMP updates belong to
your existing OMP install method. A v0.1.x kit cannot self-update on a real
HOME; reinstall with the installer instead.

To keep the whole fleet on its current release (for example while seats cannot restart), write
`~/.local/state/omp-kit/upgrade-hold.json` as `{"reason": "...", "by": "<agent>", "until": "<ISO time>"}`. While it holds,
the `kit-update` job polls, downloads and installs nothing (it still finishes a half-done update), and `kit-upgrade-notice`
sends no notice and consumes no per-seat marker, so each seat is told once when the hold ends. A hold always ends: at
`until` or 14 days after the file was written, whichever is first, and a file that cannot be read as a hold (bad JSON, a
missing field) holds only one day from its mtime and is reported as `UPGRADE_HOLD_INVALID`. Release it by deleting the file.
A manual `update --apply` ignores it.

## For rule authors

Selected-pack testing, paired rule review, and false-fire reduction use
the existing OMP matcher and the seven-column TSV format in
`cases/cases.tsv`. Start from the built-in help in each command; the
native-OMP guide shows the matcher primitives they rest on.

## Rules as a native OMP plugin

The repo itself is an OMP plugin: `package.json` carries the `omp`
manifest, `rules/` is discovered automatically, and the declared extension
entry points are `extensions/kit-guard-optin.ts` and
`extensions/kit-save-guard.ts` (session-end save guard: one read-only
warning line for unsaved repo work at shutdown).
Link a checkout instead of copying rules by hand:

```sh verified rc=0 contains="omp-kit-companion"
omp plugin link "$WT" && omp plugin list
```

### Profile-wide package rollout

Run `KIT_SOURCE/src/cli.ts` from the checkout containing this implementation;
use the installed package release root as `--store`. It must contain
`package.json`, `rules/`, and `extensions/` (not a nested `plugin/` directory).
Capture the complete runtime budget output, including its `JSON_REPORT=` line,
even when the script exits nonzero:

```sh
KIT_SOURCE=/absolute/omp-kit-companion
KIT_RELEASE=/absolute/kit-release-root
REPORT=/absolute/regex-budget.out
if bun "$KIT_SOURCE/scripts/regex-budget.ts" > "$REPORT" 2>&1; then budget_rc=0; else budget_rc=$?; fi
printf 'regex_budget_exit=%s\n' "$budget_rc"

bun "$KIT_SOURCE/src/cli.ts" apply plugin --plan --store "$KIT_RELEASE" \
  --regex-budget-report "$REPORT" --profiles all --include-default --json
bun "$KIT_SOURCE/src/cli.ts" apply plugin --apply --yes --store "$KIT_RELEASE" \
  --regex-budget-report "$REPORT" --profiles all --include-default --json
```

The test ladder runs the script through `scripts/regex-budget-ladder.ts`: when
the OMP source is older than 19.1 and the only findings are timing ones, the
wrapper adds `REGEX-BUDGET-LEGACY-TIMING: ADVISORY` and exits 0. The script's
own output and exit code are unchanged, and timing on OMP 19.1 and later still fails.

The receipt binds the selected RX2 exclusions to the report hash and stores a
private copy of the report. Exclusions are added only to named profiles, unioned
with their existing `ttsr.disabledRules`; the default profile's policy is never changed.

The report records host load averages; stream timings are raw and are not
load-normalized. The report also measures a write/edit stream in addition to
the bash stream, so path-scoped rules (tool:write/edit) get a real budget
instead of a vacuous pass; both streams share the 500 ms ceiling.

Run `bun "$KIT_SOURCE/src/cli.ts" undo RECEIPT_ID --yes` to restore each
verified profile's previous plugin package, lock file, and named-profile policy.
Undo refuses if a postimage changed.


```sh verified rc=0 contains="omp-plugins"
omp ttsr list --json
```

Observed with OMP/18.5.1 and `omp-kit-companion@0.2.3` in an isolated
HOME, with `ttsr test` run from that HOME. It reports the winning
`triggered[].sourceProvider`:

| Isolated HOME state | Observed `sourceProvider` |
| --- | --- |
| Plugin enabled; no same-name copies | `omp-plugins` |
| Plugin enabled; same-name legacy copy under `~/.agents/rules` | `omp-plugins` |
| Plugin enabled; legacy copy plus same-name `~/.omp/agent/rules` overlay | `native` |
| Plugin disabled; native overlay still present | `native` |
| Plugin disabled; overlay moved away, legacy copy remains | `agents` |

The earlier `omp-plugins` result for the final row came from running `ttsr test`
with the repository as its working directory: it resolved
`~/.omp/plugins/node_modules/omp-kit-companion/rules/bash-pipe-exit.md`
despite the isolated HOME's disabled plugin state. Running from the isolated
HOME reports the legacy provider as expected. `scripts/plugin-lifecycle.sh`
also runs its steps from the isolated HOME and exercises these precedence
rows, the live block, disabled-plugin fallback, and uninstall.
`apply rules`/`apply extensions` stay until the cutover is independently
verified.

## Measure prompt listing cost

`doctor --scope context` reports what a profile lists into the prompt,
measured with OMP's own loaders: listed skills (name plus description,
honouring `hide`), context files, rules, and tool counts with the native
knobs in effect. Inline descriptor bytes stay UNVERIFIED without a live
session. Nothing is written to the inspected HOME:

```sh verified rc=0 contains='"component":"context"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" doctor --scope context --json
```

Add `--profile NAME` for a named profile, `--project PATH` to select the
session cwd. After pruning with OMP's native skill knobs, check that the
capabilities you need still resolve:

```sh verified rc=0 contains='"overall":"PASS"'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
printf '{"schema_version":1,"tools":["bash"]}' > "$HOME/caps.json"
"$KIT" test --capabilities "$HOME/caps.json" --json
```

The file declares `skills`, `tools`, `rules`, and `lsp` arrays
(`schema_version` 1). Each entry resolves to `RESOLVED`,
`HIDDEN_BUT_READABLE`, or `MISSING`; any `MISSING` exits 1. A smaller
listing that resolves every declared capability does not prove equal
task success; that comparison belongs to dedicated benchmark tooling.


## Monitor macOS services

`doctor --scope services` inventories launchd jobs without loading,
unloading, or writing anything: one row per installed plist plus every
loaded non-Apple job with no plist. Classes are `RUNNING`, `IDLE_OK`,
`FAILING`, `NOT_LOADED`, `BROKEN`, `LOADED_NO_PLIST`, and `UNVERIFIED`
(system-domain state without elevated privileges). Duplicate detection
keys on the script a wrapper actually runs, so two jobs sharing one
script are reported together even when both go through `/bin/sh`.
Only OMP-related jobs (the omp token as a standalone path/label
segment, plus `oh-my-pi`, `uca`, `localbench`, `sbh`, `omp-kit`,
`kit-guard`) can turn the verdict; everything else is listed for
context but never flagged.

```
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" doctor --scope services --json
```

Add `--services FILE` to validate a declared file of required jobs:

```json
{"schema_version": 1, "jobs": [
  {"label": "com.omp-kit.omp-watch", "name": "omp-watch"},
  {"label": "dev.localbench.omp-update", "name": "localbench omp-update",
   "healthy_exit": [0, 1], "log_file": "~/.localbench/omp-watch/refresh.log",
   "require_log_line_if_exit_1": "STALE"}
]}
```

A job's exit code is not universally failure: `localbench omp-update`
exits 1 when STALE work is queued, by design, and its refresh log then
carries a `STALE` line. `healthy_exit` lists the acceptable codes and
`require_log_line_if_exit_N` demands a line in the log (absolute or
`~/` path, last megabyte) when the job exits N. Missing jobs report
`MISSING`; an unreadable declared file refuses with
`INVALID_SERVICES_FILE`.

## Derive a skill set from usage

`examples skill-set` reads a profile's session transcripts (read-only)
and lists every skill actually read plus the skills named explicitly in
prompts. Usage is grouped by session working directory, and each
project's set is resolved through that project's own loader: the global
recipe holds only user-scope skills, while project-scoped skills appear
under per-project recipes (`project_recipes`, one entry per session
directory). Skills used in a directory that resolves nowhere are listed
under `unresolved_projects` and belong to no recipe. It renders, never
applies, a pruned-profile recipe: the candidate `includeSkills` list
with listing bytes before and after (both measured through OMP's
loader), and the capability check result:

```sh verified rc=0 contains='"candidate_skills":[]'
KIT="${KIT:-$HOME/.local/opt/omp-kit/bin/omp-kit}"
"$KIT" examples skill-set --from-history 7 --json
```

Add `--profile NAME` to measure another profile. Copy the recipe into a
NEW named profile by hand, then benchmark real tasks (localbench
Experiment C) before adopting the pruned set: passing the check does
not prove equal task success.

## Measure rule fire rates on your own sessions

`corpus --sessions ABS_DIR` replays local OMP session transcripts through
the kit's own matcher and reports per-rule fire counts with Wilson 95%
intervals. Rules with zero fires show the rule-of-three upper bound
instead of a bare zero. Nothing is uploaded and command text stays out
of the JSON; add `--out ABS_FILE` to keep the report. `corpus --plan`
prints the session schema fields read before reading anything, and an
unknown schema version refuses with no partial counts. A fire rate is
not precision: precision needs human labels.

## Mine sessions, mail and Git for skill candidates

`skill-mine [--since 21d] [--source cass|mail|git]... [--wall-budget-s S]`
reads CASS sessions, Agent Mail and Git history read-only and proposes
candidates; `--apply` writes them to the sink. Each source has its own share
of the wall budget (Git keeps at least 40%), so a slow session export cannot
starve Git. `--source` runs a subset; repeat it or separate values with
commas; values are case-sensitive. `skill-mine status` shows the last run.

## Convert a plan into native beads

`planning convert --apply --tracker-root DIR --actor ACTOR --yes` writes only the
selected native tracker. `ACTOR` is the actual writer supplied explicitly for
native audit attribution, **not** verified pane identity; native policy refusals
remain failures. Every native invocation passes `--no-auto-import --no-auto-flush`:
apply never exports JSONL, commits tracker changes, or writes a foreign tracker.
An authorized export/publication is a separate owner operation. `--mission M`
scopes parent epic identity, `M:<slug>` contributions and source references; each
block must label that mission. Optional `parent: EXISTING_LOCAL_ID` on a new block
creates its parent-child link in the same native create after checking the parent
is present, nonterminal and has no open native `blocks` prerequisite. Open
parent-child rollups alone are not code prerequisites; a closed blocker is satisfied.
Without an explicit parent, new blocks use the selected mission epic.
An amendment's explicit parent must match its historical parent, never move it.
Amendments preserve existing acceptance, external refs, parents and dependencies;
reapplying the same contributions adds nothing. Dry-run materializes all items
under an isolated mission epic and retains declared live parent IDs as metadata;
it does not certify those IDs exist in an apply tracker.

## Admit work only through the plan gate

`planning score --repo PATH --record` writes `.omp/plan-verdict.json`: the
planning-score verdict bound to the plan bytes, the tracker graph bytes and
the scorer identity that judged them. Without `--record` scoring stays
read-only; `--fleet` refuses `--record`. When a repository has a
`.omp/plan.toml`, `omp-kit pipeline run` evaluates this gate at fresh
admission before any claim, path reservation or role spawn: the verdict must
be a fresh PASS (`SCORE_FAIL` names every failing metric), the bead's
`external_ref` must be `<mission>:<slug>` of a parsed plan slice, and
`.omp/plan-reviews.jsonl` must record a review of that slice at the current
plan revision whose reviewer is neither the plan's recorded author nor the
admitting actor (DS-2); reviewer, author and admitting actor compare as base
seats after stripping pod, pane, lab and wave suffixes, so `RoseSquirrel-w1`
is the same seat as `RoseSquirrel`. Anything missing, stale or self-reviewed ends
`BLOCKED:plan-gate` naming the reasons; `PIPELINE_PLAN_GATE=shadow` records
the would-be refusal and admits. Repositories without `.omp/plan.toml` are
not configured and admit as before; running builds are never blocked
retroactively. `planning convert --admit --actor NAME` applies the same
DS-2 identity check to the inline `Planning-Review` record.
