---
status: current
---

# Ship a bead: from idea to used

Consumer: every coding agent and `omp-kit quickstart`. Gate: `tests/cli/ship-doc.test.ts` runs every `verified` block, the end-to-end walk test runs every `walk` block in order in both isolation modes, and `scripts/readme-check.ts` pins the README link. Observed defect: an agent had eleven candidate docs and guessed at every step. Retirement: when `omp-kit quickstart --situation` plus `omp-kit beads stage` carry every step on their own.

Read this top to bottom once. Then do one step at a time. Every step has the same five lines: **Run**, **Robot** (the machine mode), **Done looks like**, **Doctor** (read-only diagnosis) and **If it refuses** (the repair). If a command refuses, its `remediation` field says what to do; do that, then retry once. Do not guess. If you must guess, stop and file a bead named `GUESS: <step>`.

**The route is the conveyor.** Code moves every bead from state to state: `pipeline-serve` claims it, spawns a fresh builder, reviewer and verifier (one job each, then they exit), lands it, verifies it and closes it. You file and polish beads and read the funnel; you do not move a bead's status by hand. Steps 5 to 10 below are those stations' own commands: you run them yourself only in the **interim** lane (a project whose conveyor does not exist yet) or the **break-glass** lane (the pipeline cannot land its own repair); both are named in "The route" below, and both are counted.

## How the blocks in this doc are marked

| Fence | Meaning | Who runs it |
|---|---|---|
| ```` ```sh verified rc=N contains="X" ```` | Read-only. Runs with an isolated HOME and the staged kit. | CI, `tests/cli/ship-doc.test.ts` |
| ```` ```sh walk step=N mode=any\|ovnfs\|shared rc=N contains="X" ```` | Mutating. Runs in order in a throwaway fixture repo with its own tracker. `mode=` selects the isolation bundle it belongs to; `step=` is the walk order (not the step headings below; prose that says "step 0a", "step 2c" or "step 11e" means the block whose fence says `step=0a`, `step=2c` or `step=11e`); `contains` is optional; `lane=conveyor` (optional, only with `mode=ovnfs`) marks a block that only the conveyor legs run, in place of the other block of the same step number. | CI, the end-to-end walk test (twice: `OMP_KIT_ISOLATION=ovnfs` and `=shared`) |
| ```` ```text file path=$DIR/NAME ```` | The content of a file the step needs. The walk replaces each variable this doc defines (`$REPO`, `$SEAT`, `$DIR`, `$BEAD` and the others under "Variables" below) in the path and in the body with its value and touches no other `$` expression (the `"${1:-docs/hello.md}"` in `tests/hello.sh` is the script's own); when you copy the block, replace each `$VAR` yourself (a commit message must end `Bead: <the real id>`, never the text `$BEAD`). The walk writes it before the next block, creating a missing parent directory (a fresh `git init` has no `.git/info` when the machine's git template lacks one); you copy it with your editor tool, and make the directory first. A file whose own content has a fenced block inside (a plan) is shown in a four-backtick fence. | CI, the same walk |
| ```` ```sh planned bead=KEY ```` | The command or one of its flags does not exist yet; the bead that creates it is `KEY`. | CI fails when the first command and every flag already resolve in `capabilities --json` ("convert this block"), and when `KEY` is not a row of `docs/planning/plan-beads.tsv` |
| ```` ```text ```` | Sample output. Not run. | nobody |

**Quoting in `br create` and `br update` lines.** The kit's guard, loaded in every omp session, refuses a `br create` or `br update` before it runs when a lint-read flag value (`--title`, `--description-file`, `--acceptance-criteria`, `-l` and `--deps` on `br create`; the content flags plus `--status` and `--actor` on `br update`) is one the shell would expand: `BEAD_LINT_UNEVALUABLE`. So those lines write such a value as a single-quoted placeholder, `'<DIR>'`, `'<SEAT>'`: you type the real value in its place (a single-quoted literal; an apostrophe inside it is `'\''`), and the walk replaces `<NAME>` with the value of `$NAME`. One spelling only: `'<SEAT>'` in any `br` line means the literal `$SEAT` holds from step 0a, never a second name. A positional `"$BEAD"` is not a lint-read value for `br create` and a plain `br update` and stays a variable there, but the guard reads the id of a `--claim` and of a `--status in_review` exactly as written and refuses a variable, so those two lines type `'<BEAD>'` as a single-quoted literal the same way.

Variables (set once, in this order; every later step uses them and none is guessed): `$REPO` (the project root), `$SEAT` (your seat name, a literal: step 0a reads it once from `printenv AGENT_NAME`; it is not called `$AGENT` because the harness exports `AGENT=1`; and you type that literal where a `br` line shows `'<SEAT>'`; a background agent types the agent id its task names, never the `AGENT_NAME` it finds, which may be unset or its parent seat's own: ompkit-xnnsj), `$DIR` (an owned scratch dir for this walk only, made in step 0b: never a ledger dir and never a remote's home, because releasing it quarantines everything under it), `$CAP` (its release capability), `$BEAD` (the bead id, set by step 1's block: `BEAD="$(br create ... --json | jq -er .id)"`, one object), `$WORK` (the directory you edit in: `$CK` in `ovnfs` mode, `$REPO` in `shared` mode; set in step 5), `$CK` (your checkout path, ovnfs mode only, from step 5), `$LEDGERS` (a durable directory for pipeline ledgers: not `$DIR`, and for a real project not under `var/agent-tmp/`; step 0c creates it under the kit state root, `${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/pipeline/<project-slug>` (the slug is the directory name plus the first 8 hex of `git hash-object` over its path, so two projects both named `app` never share a ledger directory), the place TAKEOVER1's default will point to; `PIPELINE_RESULT_DIR` is the same value as an environment variable, and every `--result-dir` in this doc is `$LEDGERS`), `$DB` (the tracker database, set by step 0a's block from `br info --json`'s `database_path`; every `--db` below means this value, never a guess), `$SHA` (the landed commit: `.data.pushed_sha` of `land --json`) and, for a by-hand close (step 10 only), `$LEAD` (a registered seat that is **not** you: `jq -er .chiefs.lead "$HOME/.config/omp-kit/fleet-roster.json"` prints the lead and `.chiefs.peers` lists the others, empty today; if the only name there is yours, nobody else is registered: use the pipeline lane or ask the lead, and never type a seat you made up. `verify --actor` accepts a seat that is absent from the roster: a real close (not `--dry-run`) with `--actor fixture-lead --verifier-label fixture-verifier --verifier-parent fixture-lead --verifier-session fixture-session --family fixture` returned rc 0 and the bead read `closed`, `close_reason` `verified by fixture-verifier (family: fixture) on export <sha>: [a] ... -> rc 0, expected 0; [b] ... -> rc 1, expected 1`, so the walk's fixture identities close for real; `verify` cannot tell a seat from a string, which is why a real project never types an identity it made up. `verify` refuses the author as recorder or as verifier parent), `$VERIFIER`, `$SESSION` and `$FAMILY` (the label, session id and model provider string, for example `anthropic`, of a second agent you actually start for this one replay, such as a background task agent: copy them from that task, never type them, because a label you invent passes `verify`'s shape check and is still a self-close; LABS1 pins the `$FAMILY` vocabulary later) and `$CHILD` (the LIVEREADBACK child id, steps 11 to 13: `beads stage` prints it as the `used` evidence `child:<id>`). There is no `$HASH`: no agent types a diff hash (the by-hand review and land take `--review auto`, and the pipeline driver passes the hash internally). If you cannot start a second agent, use the pipeline lane (it runs its own independent verifier) or ask the lead to run step 10.
A directory that is not a git repository yet is a project the kit has never seen: make or `cd` into the project's own directory first (the block uses the current directory, and a reader in `$HOME` would `git init` there), then run this block (a repository that already has a tracker skips it), then read "A project the kit has never seen" below. The `.gitignore` keeps owned scratch (`var/agent-tmp/`) and `intake.jsonl` out of every `git status`, and the repository's own `.git/info/exclude` keeps the tracker (`.beads/`) out of it, as the kit's own repositories do: `.beads/` in the root `.gitignore` made `br doctor` exit 1 (`WARN gitignore.beads_inner: Root .gitignore excludes .beads/.gitignore`: rc 1 with that `.gitignore`, rc 0 and no `.beads` line in `git status --porcelain` with the exclude file, and an ovnfs checkout of either carries `.beads` and reads clean), and the repair table's tracker row starts from `br doctor`. Write `.git/info/exclude` with your editor tool: the destructive-command guard refuses a shell write into `.git/` (`dcg test` prints `BLOCKED`) and a fresh `git init` has no `.git/info` directory (the walk creates the missing parent directory of a `file` path); the `mkdir` registers `var/agent-tmp` as a scratch root (without it `omp-kit scratch new` refuses `scratch-root-unrecognized`):
```sh walk step=0 mode=any rc=0 contains="Initialized"
REPO="$PWD"; git -C "$REPO" init -q -b main && cd "$REPO" && br init && mkdir -p var/agent-tmp
```
```text file path=$REPO/.gitignore
var/
intake.jsonl
```
```text file path=$REPO/.git/info/exclude
.beads/
```
The tracker needs one more file that `br init` does not write. The conveyor records its reviewer verdict with `br gate report`, and a tracker with no `.beads/policy.yaml` refuses every gate report (`workflow does not require gate 'min_reviewers' for transition 'in_review -> closed'`), so a project without the policy ends `BLOCKED:reviewer-gate` after a whole build and review. Copy the kit's strict policy once, into your own project: `cp -- "$HOME/.local/opt/omp-kit/releases/<VERSION>/config/beads-policy.template.yaml" .beads/policy.yaml`, where `<VERSION>` is the second word `omp-kit --version` prints (the template ships in the release and is copied by hand); it stays untracked with the rest of `.beads/`, as in the kit's own repositories. `omp-kit pipeline check` names a missing policy once PIPECHECK1 lands (its boxes [g] and [h]); until then this line is the only check. The walk's fixture tracker gets the same file from the staged kit (DOCWALK1).
```sh walk step=0a mode=any rc=0 contains="DB="
REPO="$(git rev-parse --show-toplevel)" || { echo 'not inside a git repository: cd into the project directory first (each bash call starts in the session directory, not where your last call ended); a directory with no .git yet needs the init block above' >&2; exit 1; }
# FIRST decide who you are: a seat reads its own name on the next line; a background task agent replaces that line with SEAT=<the agent id your task names>, a literal (it inherits its parent seat's AGENT_NAME, so the value printed here is not yours)
SEAT="$(printenv AGENT_NAME)" || { echo 'AGENT_NAME is unset: you are a background agent, not a seat. Type the agent id your task names as SEAT=<id>, a literal, and read "What reserve and land need" below' >&2; exit 1; }
cd "$REPO" || exit 1   # the next line runs br, which finds its tracker from the directory you stand in
DB="$(br info --json | jq -er .database_path)" || { echo 'no tracker database: run the init block above first' >&2; exit 1; }
echo "REPO=$REPO SEAT=$SEAT DB=$DB"
```
Make the scratch directory next, in its own block. If `scratch new` is refused (`seat-budget-exceeded`, below) the block prints the refusal and stops without touching anything else: take the handed-directory route in the paragraph that follows, then run the last block.
```sh walk step=0b mode=any rc=0 contains="DIR="
cd "$REPO" || exit 1   # scratch new registers the directory under the repository you stand in
S="$(omp-kit scratch new --label "ship-$SEAT" --json)" || { rc=$?; D="$(printf '%s' "$S" | jq -r '.data.dir // empty' 2>/dev/null)"; if [ -n "$D" ]; then omp-kit scratch release "$D" >/dev/null 2>&1 || true; fi; printf 'omp-kit scratch new failed (rc=%s): take the handed-directory route below, then run the next block\n' "$rc" >&2; exit "$rc"; }
DIR="$(printf '%s' "$S" | jq -er .data.dir)"; CAP="$(printf '%s' "$S" | jq -er .data.capability)"
echo "DIR=$DIR"
```
```sh walk step=0c mode=any rc=0 contains="LEDGERS="
SLUG="$(basename "$REPO")-$(printf '%s' "$REPO" | git hash-object --stdin | cut -c1-8)"
LEDGERS="${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/pipeline/$SLUG"; mkdir -p "$LEDGERS"
echo "LEDGERS=$LEDGERS"
```
The scratch block makes both `$DIR` and `$CAP` in one call (a second `scratch new` would make a second directory); `$LEDGERS` is outside `$DIR` on purpose, for a real project. The doc's example project is a throwaway: give it `LEDGERS="$DIR/ledgers"` (edit the right-hand side of the `LEDGERS=` line in the last block before its `mkdir`) and its ledgers are released with `$DIR`, because a fixture ledger left under the kit state root (`~/.local/state/omp-kit/pipeline/`) is read as a real result by every `*/*.json` walk of that root and by `pipeline digest --result-dir` (the walk left `proj-ovnfs-<hash>/<bead>.json`, `BLOCKED:replay-checkout`, there). The walk (DOCWALK1) runs with `XDG_STATE_HOME` inside its scratch, so its ledgers already go with it. `.data.capability` is printed once: keep it in the shell, never export it, print it or write it to a file, and release with `omp-kit scratch release "$DIR" --capability "$CAP" --bin throwaway --now` when you are done (without `--bin` the directory stays owed and the guard reminds you at every hand-off); if it holds anything you want to keep, copy it into the repository first and use `--bin evidence` instead. Write files into `$DIR` with your editor tool or a script; a shell redirect to a variable-built path is refused by the destructive-command guard (dcg). Never write to `/tmp`. If `scratch new` is refused `seat-budget-exceeded` (the byte budget belongs to the seat, and a background agent runs under its parent seat's name, so it shares the budget with everything that seat owns), you cannot make `$DIR`: do not release a directory you did not make and do not work in `/tmp` or `$HOME`. Either use the scratch directory your task or your parent seat hands you as `$DIR` (a directory the task names for your files, under `var/agent-tmp/`, counts, even with no capability; if the directory came with a release capability, make `$DIR` a subdirectory of it, for example `<handed dir>/ship`, and release the handed directory once at the end of your whole task, not in step 16; if it came without one, skip the scratch release in step 16 and say so in your hand-off: its owner releases it), or stop with `NOT_DONE: scratch budget` and name the refusal. `omp-kit scratch mine --json` lists the caller's own scratch directories and may list none while the seat is full: the reservations belong to other incarnations of the seat (finished background agents), so there is nothing of yours to release, and the refusal does not name the holders yet (SCRATCHRESERVE1). A directory whose release capability was lost is released only by the seat itself: `scratch release` with no capability refuses `caller-not-owner` unless `AGENT_NAME` is the seat's own name; a task agent never types its parent's name to get past that, it hands the directory to the seat (SCRATCHRESERVE1 adds the route).

**Shell rules.** (1) Each bash call of an omp session starts in the session directory, not where your last call ended, so a block either passes the project (`--project "$REPO"`, `ovnfs new "$REPO"`, `git -C "$WORK"`) or starts with `cd "$REPO" || exit 1`; every `br` line (`create`, `lint`, `dep`, `show`, `update`, `info`) starts with `cd '/abs/path' &&` (the literal directory, rule 2), follows a `cd "$REPO" || exit 1` line of its own block (step 0a's `git rev-parse --show-toplevel` only fails outside a repository, it does not move you there, so that block's `br info` line follows its own `cd`), or carries `--db '/abs/path/.beads/beads.db'`, because `br` finds its tracker from the working directory, and from a session directory it finds `~/.beads`, the home tracker, and `br create` writes there without a refusal; `land --paths`, `reserve` and `release` have no project flag either and act on the directory you stand in, so their blocks start with `cd "$REPO" || exit 1`; `pipeline run|serve|resume --repo` is not such a flag until PIPEBRCWD1 lands: its tracker calls use the directory you stand in, so that block starts with the `cd`. (2) Never put `cd "$VAR"` and a `br` line in one command: the guard reads the `br` line in the directory text it parsed, finds a literal `$REPO` and refuses (step 5); a `cd` before `br` types the literal path, or the two are separate calls. (3) Non-exported variables usually survive between calls, but a harness may reset them: the blocks that build a path from `$DIR`, `$REPO`, `$SEAT`, `$REMOTE` or `$WORK` stop with `... is empty: run step ... first` when a variable was reset (an empty `$REPO` would otherwise make `git -C "$REPO"` act on the repository you stand in, and an empty `$DIR` would write to `/`); re-set the values from the echo lines of step 0a (`REPO`, `SEAT`, `DB`), step 0b (`DIR`) and step 0c (`LEDGERS`) (never run the `scratch new` block again, it would make a second directory) and set the rest again; write nothing secret to a file, never `$CAP`: a reset therefore loses `$CAP`, and the directory is then left to the scratch reaper (step 16 names the answer, `SCRATCH_RELEASE_HELD`), so say so in your hand-off. **Shell rules, continued.** (4) Never `export` `XDG_STATE_HOME`, `HOME`, `TMPDIR`, `OVNFS_STATE` or `OVNFS_MOUNT` in a bash call to make a walk hermetic: the bash tool keeps exports between calls, and the next kit command that scans ovnfs then started a second `ovnfs serve` over the machine's live ovnfs mount, so every checkout on the machine was unreadable until someone restarted the real daemon (2026-12-05, `ompkit-1h7or` OVNFSSINGLE1; the kit side is that bead's fix and does not excuse the export). To keep `$LEDGERS` out of the real state root for a throwaway walk, set the variable on the one command (`XDG_STATE_HOME=... omp-kit ...` does not persist) or pass `--result-dir`; a real project writes to the real root, which is what it should do. (5) A fixture under `var/agent-tmp/` refuses a bash call with `EXPORT_INDEX_REFUSED ... inside scratch, which does not exist yet` (the directory does exist, and no command ran) when that one call starts with a literal `cd` into the scratch tree and then runs `git -C "$VAR" add` (or `restore --staged` or another index-changing verb) with `VAR` assigned in the same call: `cd <fixture> && R=$PWD; git -C "$R" add -- .` is refused because the guard reads `$R` as a relative directory. Assign the variable in an earlier call, or type the absolute path after `-C`, and the same line runs. ompkit-dnwu7 makes the refusal name its true cause (shell-expanded repository options); it does not make the line pass. A real project's root is outside scratch, so its lines run as written.

Where each command runs: in `ovnfs` mode you build and test inside `$CK` and leave the change staged there, uncommitted (the pipeline's builder commits there, you do not; the path `ovnfs new` prints as its last line), and `land`, `scratch release`, `reserve`, `release`, `drain`, `pipeline serve|digest|resume` and `beads stage` run in `$REPO` (kevpv: land and scratch fail from an NFS checkout). In `shared` mode everything runs in `$REPO`.

`reserve` and `land` (and a `pipeline run`, which reserves the bead's owned paths at admission and releases them at the end) write to the live Board: each hold is one task in the channel `res/<project path slug>`, built from the project's path, so a throwaway under `var/agent-tmp/` makes a long channel name of its own that no other project reuses. That channel is permanent: a first post makes it, the Board has no verb that deletes one, and it keeps the thread of every hold (dozens of channels from earlier throwaways are listed, with 1 to 20 threads each). Release each glob by name and say so in your hand-off; with a source checkout, point a throwaway at the fake Board below instead, until ompkit-pp9o2 gives every scratch project one bounded channel. To run them against a fake Board instead, set the two variables on the one command and never export them: `BOARD_URL=http://127.0.0.1:PORT/api/board FLEET_BOARD_RES_STATE=/literal/dir omp-kit reserve ...` (the kit's own tests start one from `tests/cli/lib/fake-board-server.ts`, which only a source checkout has; the walk uses it, DOCWALK1 box [i]). What `reserve` and `land` need from the environment: `AGENT_NAME` set to your Board seat name (`reserve` refuses `AGENT_NAME_REQUIRED`) and, for `land` only, a live pane identity: `TMUX_PANE`, `TERN_PANE`, a Herdr pane or, when none of those is set, the session file of an omp session that runs in one live Tern pane (`PI_SESSION_FILE`; `land` resolves it to that pane). So an empty `printenv TMUX_PANE` does not mean you have no pane, and a `pipeline run` started in such a session lands and closes. `land` refuses `OWNER_UNKNOWN: A live pane identity is required` only when none of the four resolves (a process outside any pane, a container, a service). A fixture sets any non-empty `TMUX_PANE`; a real run never forges one. A background task agent is not a seat, whatever its environment says: it may have neither, or it may inherit its parent seat's `AGENT_NAME` and pane, and the guard and `verify` then treat it as that seat, the author. Whether you are a seat is decided by your task text and never by the environment: if the task names an agent id, that is `$SEAT`, and you never claim, land, verify or `release --all` under an inherited name (`ompkit-xnnsj`, SUBAGENTIDENT1, fixes the kit side). A background task agent therefore does not land by hand: it files and polishes beads, builds, and hands the landing to the seat that started it. A `pipeline run` it starts is different, because the run lands with the environment it inherits: from its parent seat's pane, under the name its `--actor` gives (the driver runs `land` with `AGENT_NAME` set to that name), which is accepted while the seat that started the run is the author of record for its background agents; with no pane identity the land is refused `OWNER_UNKNOWN` (planned: LANDOWNER1 refuses such a run before it builds). The kit side of "its own identity" is ompkit-xnnsj (SUBAGENTIDENT1). The always-on service has no pane either, which is why it needs LANDSERVICE1.

## Start here: which of three situations are you in?

| You are | First command (read-only) | Then |
|---|---|---|
| **Building alone** (one agent or a few, one repo, Joshua rarely online) | `omp-kit quickstart --situation alone` | Steps 0 to 14 in order. Two or three labs draft the plan, one lead blends, four or five polish rounds at a minimum, a fresh reader after every step. |
| **A team with a system in production** | `omp-kit quickstart --situation team` | Freeze today's outputs as golden artifacts first (a `golden` directory beside each test), pull one lever at a time under that harness, split work by functional area, pass requests between teams as GitHub issues, pool session history with `omp-kit mine --since DATE --until DATE --project <path>`. Steps 5 to 14 of this doc apply unchanged. |
| **An expert in something else** (you know the domain, not the tooling) | `omp-kit quickstart --situation expert` | Write the problem at ten times the ambition you would have dared (step 1, the `BEST:` line), start with one subscription, use what you build, report what breaks (`omp-kit lessons add --kind GAP`). |

Until `quickstart --situation` ships (new: QUICKSTART1) run `omp-kit quickstart` and read the first block; every other step below already works.

## Isolation: pick the mode once per project

A project runs in one of two modes, chosen by Joshua per project (J-2026-12-04-32) and stored in `.omp/isolation.toml`. Every step below says what differs.

| | `ovnfs` | `shared` |
|---|---|---|
| Your workspace | a private checkout from `ovnfs new` | the project's own tree, under a path reservation |
| Use it when | many agents, a slow gate, or a repo whose beads touch overlapping files | a small repo, few agents, beads whose `paths:` do not overlap, and the Board reachable (`omp-kit reserve` takes one Board task per path glob) |
| You land by | exact parent (`land --checkout`), re-parented if main moved | reserved paths (`land --paths` or `save`), review hash re-checked |
| If you crash | your claim is taken over; your checkout is archived | your claim is taken over in the same tree; your edits are kept under the hold |
| Never | edit the canonical tree directly | edit a path you have not reserved; `git stash` |

```sh planned bead=ISOCFG1
omp-kit isolation show --project "$REPO" --json
```
If it prints `UNSET`, ask Joshua once with a recommendation (the `isolation set` line in step 0). Until `isolation show` ships (new: ISOCFG1), read `.omp/isolation.toml` if present; if absent the project is in `ovnfs` mode for pipeline work. No command makes a project `shared` before ISOCFG1, and the one file that gives `shared` mode its write guard, a committed `.omp/fleet.json` containing `{"enabled": true}`, is itself a write to the canonical tree (a reservation and a land): a project is `shared` today only because the lead says so in your task, and creating that file is the lead's (the doc's shared leg, run for real, never needed it, because a fixture under owned scratch is exempt from the guard).

## The route: the conveyor, and the two lanes that are not it

The conveyor is the route. Pick the row that is true for your project and bead:

| If | You are | Do |
|---|---|---|
| The project's conveyor runs: the one machine-wide `pipeline-serve` job is loaded **and serves this project** (both checks are in the paragraph under the table; planned: SERVEON1) and the bead is admissible (`omp-kit pipeline check --bead "$BEAD"` says `ok: true`, planned: PIPECHECK1; until then `br lint`) | any agent | **File and polish the bead (step 1), then stop.** `pipeline-serve` picks it up, claims it, builds, reviews, proves, lands, verifies and closes it through fresh one-shot sessions. You do not claim it, move its status or run steps 5 to 10. Read its progress with `omp-kit beads stage "$BEAD"` (planned: STAGEVERB1). A `BLOCKED:*` or `PARKED:*` whose code names a decision is yours to answer (repair table); a `DEFERRED:*` is a wait, not a failure. |
| The conveyor does not run yet (before SERVEON1) or does not serve this project (the check under this table), `ovnfs` mode, the bead has no `[live]` box and is admissible | a seat or the lead (a background task agent files and polishes the bead; a `pipeline run` it starts lands from the pane it inherits, as its parent seat, and is refused `OWNER_UNKNOWN` when it has none: see "What `reserve` and `land` need" above) | **One command, the same stations:** `cd "$REPO"` first, and stop if it fails (until PIPEBRCWD1 lands the run's `br` calls use the directory you stand in, not `--repo`: from another directory it ends `BLOCKED:BEAD_UNREADABLE` with exit 0 and no ledger), then `omp-kit pipeline run --bead "$BEAD" --repo "$REPO" --result-dir "$LEDGERS" --actor "$SEAT" --timeout-s 3600 --builder-model anthropic/claude-sonnet-5-5 --reviewer-model muse-code/muse-spark-1.3 --verifier-model anthropic/claude-sonnet-5-5 --require-distinct-review-model --json` (the three model ids are examples that exist today: the reviewer's provider must differ from the builder's and `omp models` lists the rest; run `omp models find <id>` for each id first (it exits 0 either way; `No models matching "<id>"` means the id does not exist): an id that does not exist ends the run `BLOCKED:ROLE_FAILED` whose detail is the first 240 characters of the role's startup banner (`fleet-guard: Agent Mail ... unavailable`, `Still starting after 10s`), never `Model "<id>" not found`, which comes after the cut (planned: ROLEFAILDETAIL1, ompkit-4vq44) (`--require-distinct-review-model` refuses only an identical model id: it does not compare providers, which LABS1 adds); add `--board-channel CHANNEL` with the project's Board channel (`vb channels list <project-prefix>` lists them; a project the kit has never seen has none: say so in your hand-off and the lead makes one with `vb channels create <channel>`, which leaves an existing channel as it is), or a `BLOCKED:*` posts nowhere, `blocker Board post skipped: no board channel`; it exists today: `--parent` defaults to `origin/main` and `--paths` to the bead's `paths:` line (the usage line of `omp-kit pipeline run --help` shows both as required; they are not: the run reserved `./docs/bye.md ./tests/bye.sh` from the bead's own line); role models default from `config/model-labs.toml` once LABS1 lands; until then each role takes `--builder-model`, `--reviewer-model` or `--verifier-model` as `PROVIDER/ID` (the provider prefix is the lab; `omp models` prints each provider as a heading, `muse-code (12)`, and its ids as the rows under it: `muse-code/muse-spark-1.3`), else `PIPELINE_<ROLE>_MODEL` or `PIPELINE_MODEL`, else the `default_model` of your seat's profile (`~/.omp/profiles/$SEAT/agent/config.yml`), else the run refuses `MODEL_REQUIRED`; give the reviewer a provider other than the builder's, because nothing enforces it before LABS1; the 600 s default timeout overruns a builder). It claims, builds, reviews, proves, lands and verifies through independent one-shot sessions, so there is no step 10 to improvise. It exits 0 for a `BLOCKED:*` outcome as well as for success, so read the result, not the exit code: `jq -er .data.state` must print `CLOSED`, and anything else (`BLOCKED:*`, `PARKED:*`, `LANDING`) names a row of the repair table. Steps 5 to 10 are what it does: read them to understand a `BLOCKED:*`, do not repeat them. Until TESTPATH1 lands the real pipeline refuses any bead whose product is not under `src`, `rules`, `scripts`, `extensions` or `installer` (`CONTROL_PASSES_AT_PARENT`, or `NO_TEST_PATH` when it names no test file), and a release older than 0.2.169 (`omp-kit --version` says which you have) cannot close an ovnfs bead: it ends `BLOCKED:replay-checkout`, or `BLOCKED:BLOCKED:reviewer-gate` (match on the `BLOCKED:` prefix). 0.2.169, a hotfix cut from eacca401, carries both fixes (ompkit-fj9n3, ompkit-nypar) and closed a `src/` example bead from a fresh repository in about four minutes; it does not carry ompkit-ben9m's fix (landed as 34589781), so a run that ends `BLOCKED` after the move to `in_review` leaves the bead `in_review` under the builder's label until the first cut after it is installed (the lead returns it). The route's own docs-layout example is refused `CONTROL_PASSES_AT_PARENT` on the first build, because the overlay copies `docs/` and `tests/` onto the parent as "non-product" (TESTPATH1 fixes the cause); a rework builder can get past it by writing a test that reads a committed git object instead of the file (`git cat-file -e HEAD:./docs/hello.md`), and one run did: reviewer APPROVE, `CLOSED` after one rework, with a page and a test that are not the bead's FIX. The outcome is not deterministic: read the ledger, not this sentence. A bead whose product is under `src/` and whose `paths:` lists `changelog.d/*` ran to `CLOSED` in a fresh project (a throwaway repository with its own tracker and the strict policy, from source at the commit that carries both fixes above, and again from the installed 0.2.169): one build, reviewer APPROVE, driver replay green, landed, verifier PASS, closed, in about four minutes, and the builder wrote the release note itself. So a stranger's first real bead is a `src/` one: use the example under step 1. A bead whose product is under `src`, `rules`, `scripts`, `extensions` or `installer` also lists its release note in `paths:` (step 1). If `pipeline run` ends `BLOCKED:*`, tell the lead and do not move the bead by hand. A run is in its land station while its ledger reads `LANDING`: run no hand `omp-kit land` in the same repository then (both take the repository's converge lock; see Break-glass). A `CLOSED` run removes all four of its checkouts (`build-1`, `parent-1`, `replay-1` and `verify-1`: its last events read `removed checkout ...`). A run that ends `BLOCKED:*` or `PARKED:*` after the builder produced a candidate keeps the builder's checkout (`w1-<bead>-build-N`, under the ovnfs mount) because it holds the only copy of it (a run whose builder never wrote one, such as `BLOCKED:ROLE_FAILED` at the first spawn, removes it), and its bead reads `open` with no assignee while the ledger stays terminal: leave it for the lead (`ovnfs rm` is theirs: it refuses a checkout holding a commit no branch reaches, `ovnfs apply NAME --branch B` keeps that commit and `--force` discards it). After a rework round the bead also stays `in_progress` under the first builder label (the ledger event reads `claim kept: ... is assigned to <seat>-builder-<bead>, not held by <seat>-builder-<bead>-r1`, CLAIMFOLLOW1) and `omp-kit drain stale-claims --db "$DB" --json` lists it: that is the lead's to release, not a reason to start the run again. Read why with `omp-kit pipeline digest --result-dir "$LEDGERS" --json` and the ledger's `events[]`; the bead's own comment names the code. Until BUILDERWS1 lands a builder can also write and commit in `$REPO` itself (once in two builds): after a run read the check under step 16's "Done looks like" and leave what it shows to the lead. |
| `shared` mode before ISOPIPE1b, unless your task says the lead has allowed the conveyor for this project (it is withheld from a `shared` project, not missing), a `[live]` box before ompkit-mrkqq, or a bead that is not `ok: true` | a **seat in a registered pane** (a background agent builds and hands the landing to the seat that started it) | **Interim lane:** steps 5 to 10 by hand, except that in `shared` mode you stop after step 6 until LANDREVIEW1 lands: `land --paths` makes no review, and a change needs a non-author review of its exact diff before its author lands it (`~/.agents/AGENTS.md` rule 2, with rules 1 and 5), so you leave the diff uncommitted under your hold and tell the lead. It ends when the missing lane lands, and `land` counts it as break-glass with the project's `mode` and the bead's labels recorded, so the interim share reads apart from real repairs. |
| The pipeline cannot land its own repair | the lead or a seat it names | **Break-glass** (next section). |

Is this project served? Two reads, both must hold. `pipeline-serve` is one machine-wide job whose one configured `serve --once` argv names one repository, so a loaded job says nothing about yours:
```text
omp-kit service status pipeline-serve --json | jq -e '.data.status[0].loaded == true'
jq -e --arg r "$REPO" '.pipelineServe.argv | index("--repo") as $i | $i != null and .[$i+1] == $r' "$HOME/.config/omp-kit/fleet-watch.json"
```
The first prints `true` when the job is loaded; the second exits 0 only when the configured argv's `--repo` is `$REPO` (rc 1 when it names another repository or the key is absent, which it is today: SERVEON1 writes it, and until then this part is UNVERIFIED against a real entry; the filter itself was run against sample files). On a machine where `fleet-watch.json` does not exist at all (a fresh one) `jq` prints `Could not open file` and exits 2: that is the same answer, not served, and not a broken check. Until SERVEMULTI1 (7.2) lands, only the kit's own project can be served: every other project takes the next row.

**Running `pipeline run` from an agent session.** A run is three model sessions in a row: 2.5 to 6 minutes for the example, up to `--timeout-s` per session for a real bead. Do not run it in a foreground call: the harness kills the call at its own limit (300 s by default in omp's bash tool), which leaves a ledger that is not terminal, a claim, a held path and a live child. Start it as a background job (omp's bash tool: `async` with a `timeout` longer than the run, or `0` for none) and send its output to a literal file path (`> /abs/path/run.out 2>&1`; a redirect to a `$VAR` path is refused by the destructive-command guard, `core.filesystem:redirect-truncate-dynamic-path`); do not poll, the job's end is announced. Then read the state from the ledger, not the exit code (it is 0 for every `BLOCKED:*`; the ledger's `landed <sha> (exact parent <sha>)` names the commit passed to `land --exact-parent` in its second place, after the flag, not that commit's parent, and the two shas are equal whenever the candidate was published as it stood): `jq -r .state "$LEDGERS/$BEAD.json"` is `CLOSED` or a `BLOCKED:*` or `PARKED:*` code the repair table names, and `jq -r '.events[-4:][]' "$LEDGERS/$BEAD.json"` says why. If the job was killed before a terminal state, `omp-kit pipeline resume --bead "$BEAD" --repo "$REPO" --result-dir "$LEDGERS" --actor "$SEAT" --json` continues it, except for a kill inside the proof station (the red-green check at the parent), which can leave a checkout the ledger does not name: then the resume ends `BLOCKED:parent-checkout` (`exists: checkout w1-<bead>-parent-1 already exists`; seen on 0.2.169 with a run killed at 120 s; planned: RESUMECKOUT1), the claim is released, the bead reads `open` again and the candidate's only copy sits in the kept `w1-<bead>-build-1` checkout. Tell the lead and leave both checkouts; do not start the run again (a terminal ledger answers "ledger already terminal") and do not `ovnfs rm` either checkout.

## Break-glass: landing outside the conveyor

Break-glass is the exception, it is counted, and its target is zero per week. It is allowed only when the pipeline cannot land the change itself: (1) a repair to the pipeline, `land`, `verify` or the tracker policy while the conveyor is down because of the very defect being repaired (ompkit-fj9n3 (landed f5f11799) and ompkit-nypar (landed eacca401) were this case: the conveyor closed no bead until the first landed and ended `BLOCKED:reviewer-gate` until the second, and a `pipeline run` from source at the commit carrying both reached `CLOSED`; the installed release is 0.2.169, a hotfix cut from eacca401 (`omp-kit --version` prints which release you have), which carries those two but not ompkit-ben9m's claim-release fix (landed 34589781 as a descendant of eacca401), so a run from the installed release that ends `BLOCKED` after `in_review` still strands its bead until a later cut carries it, and the lead's hand return of that bead counts as break-glass too. CLAIMFOLLOW1 and BUILDERREWORK1 are ordinary beads the conveyor lands, not this case); (2) the interim cases in the table above; (3) GATEAPPROVE1 itself, which is HIGH by its own list and lands before the second-review mechanism exists (the lead records the second reviewer as a `Decision:` comment on the bead); every other HIGH bead waits for it in the conveyor. Break-glass changes who lands and where, never whether a non-author reviews the exact diff first. Nothing else is break-glass: a slow or busy conveyor is a wait (`DEFERRED:*`), not a reason to go around it. **Never land by hand while a run is landing.** A hand `omp-kit land` and the conveyor's land station take the same lock, the repository's converge lock: `land` waits up to 600 s for it and then refuses (`LAND_PUBLICATION_REFUSED`, `CONVERGE_BUSY`), and a conveyor run that meets this today ends `BLOCKED:land-1` with its bead left `in_review` (one run did, while a hand land of another bead held the lock; the cause is inferred from the timing, because the 240-character detail cut the code; planned: ADMITDEFER1 makes it a `DEFERRED:*`). Before a hand land read `omp-kit pipeline digest --result-dir "$LEDGERS" --json` and wait while a bead's state is `LANDING`. Day one will not be zero, because the pipeline cannot land its own repairs while it is broken.

What it must record is recorded by code, not by you: `omp-kit land` of a commit with a `Bead:` trailer (or given `--bead ID`, which makes `land` insert it) moves the bead to `in_review` itself under `.beads/policy.yaml` (`open -> in_progress -> in_review`, the second move with a comment that names the landed sha and the review binding) and appends a `break_glass` record (bead, sha, actor, at, mode, labels). You never run `br update --status` for it. If `land` did not move the bead, that is a bug: file a bead named `LANDSTATUS: <what happened>`; do not move it by hand.
```text
omp-kit pipeline digest --result-dir "$LEDGERS" --json
```
Read `break_glass` and each bead's `hand_tracker_writes` (a status change by anyone who is not the `conveyor` seat or one of a ledger's role labels; both fields exist from release 0.2.170: LANDSTATUS1). A bead landed outside the pipeline is verified by the same verifier station once the conveyor adopts it at its next drain point: it must be `in_review` and its landed commit on `origin/main` must carry the `Bead:` trailer, both of which `land` makes (planned: EVENTWAKE1). Until then a registered seat that is not the author runs step 10 itself and **must pass `--verifier-label`, `--verifier-parent` and `--verifier-session`**, and `--expect-prover` with the same label (planned: VERIFYIDENT1), which turns an omission into a refusal: leaving them out records the calling seat as the verifier. Before you close, read hosted CI at the landed sha with `gh run list --commit "$SHA" --workflow CI --json status,conclusion` (a project with no GitHub remote or no push workflow, such as the example's bare `origin.git`, has no hosted CI: the check is not applicable there (`gh run list` there exits 1 `failed to determine base repo: none of the git remotes ... point to a known GitHub host`: that is the answer, not a broken `gh`), CICLOSE1b records `NOT_APPLICABLE`; say `no hosted CI` in the close comment and go on) and close only when `status` is `completed` and `conclusion` is `success`: `queued`, `in_progress` or no run yet means wait, and a failure means do not close. The conveyor does this for you and refuses to close around it (planned: CICLOSE1b; its portable floor, CICLOSE1a, runs the affected tests under a CI-like environment first).

## Know what you are spending (30 seconds)

Labor is cheap. Six things are not: attention (there is one Joshua), context (windows are finite), coordination (many agents, one repo), truth (right, or only looks right), capacity (cores, disk, quota), ambition. Every step below names the one it spends. The loop at every scale is: diverge cheaply, judge with a fresh or rival mind, prove against ground truth, deposit what stays. If you finish a step and cannot say what it left behind for the next attempt, the step is not done.

## Who you are

- **Seat or background agent (worker):** on the conveyor you file and polish beads, answer the judgment refusals the digest names, and never move a bead's status; on the interim and break-glass lanes you claim, build code first, and never close your own bead; a background agent may have no pane (then `land` refuses it) or inherit its parent seat's (then a `pipeline run` it starts lands as that seat, which the seat accepts as the author of record), so on the by-hand lanes it builds and the seat that started it lands. Inside the plan and the beads use your judgment: do what you think is best within their constraints (sheet 24); never narrow scope, and if you cannot finish, report `NOT_DONE` (the instruction lives here, read on demand, and checks enforce it).
- **Lead:** you own the plan and the beads and you are the final arbiter between plans. You do not close either.
- **Pipeline role (builder, reviewer, verifier, spec-fixer):** a one-shot session the driver spawns at its station over a 4,096-byte packet; it does one job and exits. You read only the packet and the commands it names.
- **Joshua:** states purpose, tastes, aims one spot check, and answers decisions. He does not move beads either. Never ask him what a tool can answer.

## Step 0: Orient

Run:
```sh verified rc=0 contains="Run omp-kit status --json"
omp-kit quickstart
```
`quickstart --situation` is not available yet, so the next block is shown as text and nothing runs it:
```text
omp-kit quickstart --situation alone --json
```
```sh planned bead=ISOCFG1
omp-kit isolation show --project "$REPO" --json
```
Robot: add `--json` to every `omp-kit` command; the envelope is `{ok, tool_version, data, meta: {schema_version, verification}, warnings, commands, errors[]}`, and every error carries `remediation`. Some commands print progress lines on stderr before the one JSON line: read stdout only.
Done looks like: `omp-kit doctor --scope kit --json` has no finding that names your project or your own files (it is machine-wide: it read DEGRADED on every project because `~/.agents/skills/jeff-planning-enhanced/SKILL.md` differs from the kit's copy, `component: planning_skill`, `status: DRIFT`; that is the lead's and you do not clear it). **Never run a doctor's `recommended_action` that overwrites a file you did not write** (that one is a `cp` over a skill that carries local changes; the repair path saves local changes into the companion first, `repair --scope skills`, REPAIRSKILLS1); `isolation show` prints `mode` as `ovnfs` or `shared` (not `UNSET`).
Doctor: `omp-kit doctor --scope kit --json`. Repair: `omp-kit repair --scope rules --plan` (scopes: rules, policy, extensions, state, github), then `--apply`, then `omp-kit undo RUN_ID` (the id is in the `--apply` output) if wrong.
If it refuses: a directory that is not a git repository means a new project; do the next section. `UNKNOWN_COMMAND` on `isolation show` means the toggle has not landed (new: ISOCFG1): follow the Isolation section above (`.omp/isolation.toml` if present, else `ovnfs`).

### A project the kit has never seen

If you did not run the init block above, run it now. Then record the purpose where agents already read it: the first lines of `AGENTS.md` (Appendix A) say what the project is for, who uses it, and quote Joshua's own words approving it. If he has not approved it, write `Approved by: PENDING` there, ask the one decision (see "Decisions you may not make alone") and stop: do not file beads for a project with no approved purpose. (The doc's own example project is a fixture and is exempt from this gate: a walk never records an approval, and the gate is for real projects.) (`.omp/mission.toml` is not a step: `omp-kit mission validate` checks a record that needs `not_in_mission`, `product_paths`, `pillar_ids`, `[cadence]`, `[blast_radius]` and one sha256-pinned `[[pillar]]` check, and no station reads it.)
The isolation steps below, and steps 5 to 10, read `origin/main` (`ovnfs new --rev origin/main`, `land`, `verify --export`). A repo that already has an `origin` skips this; a local-only project creates a bare remote and pushes `main` once, three separate commands so the walk runs exactly what the doc shows. The remote below lives in `$DIR` and is **fixture only**: `$DIR` is owned scratch and is quarantined when released:
```sh walk step=2a mode=any rc=0
REMOTE="${DIR:?DIR is empty: run the scratch block (step 0b) first}/origin.git"   # FIXTURE ONLY
git init --bare -q "$REMOTE"
```
```sh walk step=2b mode=any rc=0
git -C "${REPO:?REPO is empty: run step 0a first}" remote add origin "${REMOTE:?REMOTE is empty: run step 2a first}"
```
```sh walk step=2c mode=any rc=0
: "${REPO:?REPO is empty: run step 0a first}" "${SEAT:?SEAT is empty: run step 0a first}"
git -C "$REPO" add .gitignore && git -C "$REPO" -c user.name="$SEAT" -c user.email="$SEAT@seat.invalid" commit -q -m 'chore: init [test]' && git -C "$REPO" push -q -u origin main
```
The commit carries its identity on the command line: the walk runs with `HOME` inside owned scratch (DOCWALK1 Tests), so no global `user.name` or `user.email` exists there, and a fresh agent's machine, container or hosted runner may have none either (git then refuses `Author identity unknown` where it cannot guess one). A project that already has an identity configured can drop the two `-c` flags. Never set a global identity to satisfy this line.
For a real project never put `$REMOTE` under `$DIR` or `var/agent-tmp/`: releasing scratch would take the only copy of `main` with it. Use a directory outside every scratch tree (for example `$HOME/remotes/<project>.git`) or, if the project should live on GitHub, ask Joshua (creating a public repository is public work, a hard stop in `~/.agents/AGENTS.md`), and write the remote's path in `AGENTS.md`. The tracker stays out of git, as in the kit's own repositories (`git ls-files .beads` is empty there): tracking it makes every `br` write a ` M .beads/issues.jsonl` and keeps a `shared`-mode tree permanently dirty, which `isolation set --apply` and CANONSYNC1 then refuse or report. DOCWALK1 logs `git status --porcelain` after step 2c and after the first `br create`; both must be empty.
Choose the isolation mode once (Joshua's decision per project, J-2026-12-04-32): `ovnfs` = one checkout per agent, land by exact parent; `shared` = one working tree, expiring exclusive path reservations, reserved-path commits. If Joshua has not chosen, ask once with a recommendation: `ovnfs` for a repo with many agents or a slow gate, `shared` for a small repo with few agents and path-disjoint work.
```sh planned bead=ISOCFG1
omp-kit isolation set --mode shared --project "$REPO" --apply --yes --json
```
Fleet registration (`omp-kit project add`) mints and starts seats and spends quota: it is Joshua's or the lead's decision and never part of shipping a bead. `shared` mode needs only the write guard, which a repository opts into with a committed `.omp/fleet.json` containing `{"enabled": true}` (`isolation set --mode shared --apply` writes it beside `.omp/isolation.toml`; without it `src/fleet-guard/write-own.ts` judges nothing and shared mode has no write ownership). `isolation set --apply` is itself a write to the repo: it refuses a dirty canonical tree and lands `.omp/isolation.toml` through the target mode's own route, so run it before you edit anything.

## Step 1: Capture the idea as a bead

Run (only for a genuine message from Joshua, verbatim, never paraphrased; it records the request and prints `DO`, or `ROUTE <bead> -> <seat>`):
```text
# FIXTURE TEXT: not a real message from Joshua; never copy this block into a real project
omp-kit intake --from joshua --text 'Joshua: ship the thing' --seat "$SEAT" --repo "$REPO" --json
```
This block is `text`, not `planned`, on purpose: the command and every flag already resolve, so a `planned` marker would fail `ship-doc.test.ts`; INTAKEJSON1 turns it into a `walk` block in its own commit. Until it lands the verb creates the bead and then exits 1 `bead created but the id was unreadable`: find the bead with `br list --json | jq -r '.issues[] | select(.title == "<the text you passed>") | .id'` (the output is an object with an `issues` array) and do not run it again (a second run creates a second bead); then polish that bead in place, not a new one: write its description to `$DIR/bead.md` in the shape below and run `br --actor '<SEAT>' update '<ID>' --description-file '<DIR>/bead.md' --acceptance-criteria '<boxes>'` (single-quoted literals: rc 0 and `br lint '<ID>'` clean; it prints a warning that the acceptance text changed, which is the point); it also leaves `intake.jsonl` in the repository root, which `.gitignore` carries. The bead it creates has acceptance `TBD: ...` and is not admissible: polish it as just described before anything else, because `omp-kit next` ranks it ahead of yours.
Run (your own idea, and the walk's path): write `$DIR/bead.md` with the five lines first, then WHAT, WHY, FIX, Pitfalls and `paths:`, and keep the acceptance boxes out of it: they are a separate field (below). This is a complete minimal bead; keep its shape and replace its content (it is the step agents fail: only 1.4% of ready beads are admissible, sheet 10):
```text file path=$DIR/bead.md
GOAL: ship one tiny change end to end to prove the lane works, with exactly one new file.
NATIVE: none: searched `omp-kit --help`, `rg -n hello docs/`, the installed skills (nothing does this).
EXISTING: none: docs/ has no hello page (`rg -n hello docs/` returned nothing).
DECISION: BUILD one markdown file because no existing page covers it and nothing else is needed.
BEST: the same single file, since a bigger answer would add nothing the acceptance can prove today.

WHAT: add docs/hello.md containing the word hello, and tests/hello.sh that checks the file it is given (docs/hello.md when none is given).
WHY: the walk of docs/ship.md needs one real, tiny, reviewable change to carry through every step.
FIX: create docs/hello.md with the single line `hello` and tests/hello.sh holding `grep -q hello "${1:-docs/hello.md}"`, so the test can be run on a file that does not say hello.
Pitfalls: touch no other file; the commit carries a `Bead:` trailer; the driver refuses a change with no file under tests/ and a file `paths:` does not list, so the test is listed; docs/ is not a shipped path, so no changelog fragment is needed.
paths: docs/hello.md tests/hello.sh
```
The boxes are the bead's own `acceptance_criteria` field, not part of the description: the pipeline, `land --review auto` and the tracker policy read the field. Create the bead with the description file and the boxes as single-quoted literals: type the real path of `$DIR` where the block shows `<DIR>` (the guard refuses anything the shell expands; an apostrophe inside a literal is `'\''`):
```sh walk step=4 mode=any rc=0 contains="BEAD="
cd '<REPO>' && BEAD="$(br create --title 'Example: add a hello page' --description-file '<DIR>/bead.md' --acceptance-criteria '- [ ] [a] [build] control: the test passes once the page exists: `sh ./tests/hello.sh` -> rc 0
- [ ] [b] [build] planted: the test fails on a file that does not say hello: `sh ./tests/hello.sh /dev/null` -> rc 1' -t task -p 2 --json | jq -er .id)" && echo "BEAD=$BEAD"
```
`$BEAD` is the id the block printed (`br create --json` prints one object: the capture form passes the guard). **A box command holds no single quote:** a planted box such as ``sh -c '\''printf goodbye | grep -q hello'\''`` puts an escaped quote inside the `$(...)`, and the destructive-command guard refuses the whole block in an agent session before it runs (`heredoc.posix:substitution-unverified`; `dcg test` on the block prints `BLOCKED`, and `ALLOWED` once the quote is gone; a double-quoted `sh -c "..."` in its place is refused too, `Source: legacy pattern`), so the first mutating step fails before any tool runs. A box that needs a quote goes into a script under `tests/` and the box runs the script. With the field set, `br lint "$BEAD"` exits 0; without it `br lint` exits 1 (`Missing: ## Acceptance Criteria`) and `acceptance_criteria` is null. That `omp-kit pipeline check --bead "$BEAD"` accepts the example is UNVERIFIED until PIPECHECK1 lands: the walk runs it, so the doc's example is proven by the walk (DOCWALK1), not by this prose.
**A bead whose product is under `src/`, `rules/`, `scripts/`, `extensions/` or `installer/` lists `changelog.d/*` in its `paths:` line.** The pipeline refuses a commit that touches those roots without a release note, `changelog.d/<the text after the last hyphen of the bead id>.md` (for `proj-ovnfs-yyi`, `changelog.d/yyi.md`), in every repository, and it refuses a candidate that touches a path `paths:` does not list (`CANDIDATE_ESCAPES_PATHS`). The note's name needs the id that `br create` assigns, so a `paths:` line written before the id exists cannot name it. An owned path ending in `*` owns everything under its prefix, so `changelog.d/*` owns the note. A bead that leaves it out ends `BLOCKED:CANDIDATE_ESCAPES_PATHS` after a whole build and one wasted rework: the first builder is refused for the missing note, the second for adding it. Until FRAGOWN1 lands the pipeline asks every repository for the note, including one with no `changelog.d/`. After it lands this line stays harmless: an owned path no file touches refuses nothing, so leave it. The example bead is under `docs/` and needs none of this.
**The conveyor lane's example is the same bead one directory over** (until TESTPATH1 lands the `docs/` example above is refused on the first build; a `src/` product is not). Write `$DIR/bead-src.md` with the five lines first, then WHAT, WHY, FIX, Pitfalls and `paths:`:
```text file path=$DIR/bead-src.md
GOAL: ship one tiny change under src/ end to end to prove the conveyor lane works, with exactly one new product file.
NATIVE: none: searched `omp-kit --help`, `rg -n hello src/`, the installed skills (nothing does this).
EXISTING: none: src/ has no hello file (`rg -n hello src/` returned nothing).
DECISION: BUILD one text file because no existing file covers it and nothing else is needed.
BEST: the same single file, since a bigger answer would add nothing the acceptance can prove today.

WHAT: add src/hello.txt containing the word hello, tests/hello-src.sh that checks the file it is given (src/hello.txt when none is given) and the release note.
WHY: the walk of docs/ship.md needs one real, tiny, reviewable change under a product root to carry through the conveyor.
FIX: create src/hello.txt with the single line `hello` and tests/hello-src.sh holding `grep -q hello "${1:-src/hello.txt}"`, so the test can be run on a file that does not say hello; write the release note under changelog.d/ named by the text after the last hyphen of the bead id.
Pitfalls: touch no other file; the commit carries a `Bead:` trailer; the driver refuses a change with no file under tests/ and a file `paths:` does not list, so the test and the note are listed.
paths: src/hello.txt tests/hello-src.sh changelog.d/*
```
Create it instead of the previous block's bead (one or the other; the walk's `--leg pipeline-run` and `--leg serve-once` use this one):
```sh walk step=4b mode=ovnfs lane=conveyor rc=0 contains="BEAD="
cd '<REPO>' && BEAD="$(br create --title 'Example: add a hello file under src' --description-file '<DIR>/bead-src.md' --acceptance-criteria '- [ ] [a] [build] control: the test passes once the file exists: `sh ./tests/hello-src.sh` -> rc 0
- [ ] [b] [build] planted: the test fails on a file that does not say hello: `sh ./tests/hello-src.sh /dev/null` -> rc 1' -t task -p 2 --json | jq -er .id)" && echo "BEAD=$BEAD"
```

Acceptance boxes use one spelling (the `omp-kit verify` grammar; `[a]` single letters; the box's command is its **first backticked span** and must be followed by `->` or `expect:`, so the prose before it carries no backticks and no `->`, or `br create` refuses the box):
```text
- [ ] [a] [build] control: <what passes>: `<command>` -> rc 0
- [ ] [b] [build] planted: <the same check fails against the broken or previous code>: `<command>` -> rc 1
- [ ] [c] [live] control: <what is true on the installed release>: `<command>` -> rc 0
```
A `planted:` box is one of two shapes. **New thing:** run the bead's own test on a known-bad input, which needs no helper: `sh ./tests/hello.sh /dev/null` -> rc 1 (the test takes the file it checks as an optional argument). A planted box that pipes a string through `grep` proves `grep`, not the bead: an earlier reviewer of the example said so ("it never runs `./tests/hello.sh` against a page that lacks hello, so it can't catch a test script that always passes"), and a test that is just `true` still passes that box and fails this one (it exits 0 against `/dev/null`). **Change to an existing file:** run your test against the parent's copy with the helper: in omp-kit it is `sh scripts/plant-parent.sh FILE ENVVAR -- CMD`; in any other repo get it once with `omp-kit robot-docs plant-parent > scripts/plant-parent.sh` and commit it in your first bead's `paths:` (planned: PLANTHELPER1, DOCSHIPKG1; until they land, spell the box out as `ompkit-mrkqq` [b] does), then write the box as `sh scripts/plant-parent.sh FILE ENVVAR -- CMD` -> rc 1, where `CMD` loads the module with `await import(process.env.ENVVAR ?? "./x.ts")`. The helper exits 3 when history is unreadable, so a shallow clone fails the box instead of passing it.
A `[live]` box is how "installed and used" becomes checkable. Put one on every bead whose done means a user can use it.
Robot: `--json`. Done looks like: `cd '<REPO>' && br lint "$BEAD"` is clean and `omp-kit preflight claim "$BEAD" --actor "$SEAT" --project "$REPO" --json` lists no refusal (without `--project` it reads the tracker of the directory you stand in, the home tracker from a session directory, and answers `UNJUDGED`). It may list `PRIOR_NEGATIVE` (a refuted attempt, with its retry condition): read it before you build. After every `br create` and `br update` the session's guard also prints a `PRIOR ART ...` line, and when the shell's session directory is not the project it ends `prior art unavailable: tracker unreadable (<session dir>/.beads/issues.jsonl)`: that line reads the session directory, not the project, and is not a refusal.
Doctor: `omp-kit doctor --scope beads --project "$REPO" --json`.
If it refuses: the finding names the missing line or box. Fix the bead; do not weaken the box.

## Step 2: Plan (lead only; skip for a one-file change)

Spends context and attention (Joshua approves the kickoff, nothing else). Write `KICKOFF.md` with six headings, each with a non-empty body: **What it is** (the purpose, in Joshua's words), **Who uses it**, **End state**, **Constraints**, **Donor projects**, **Leave open** (what the plan must decide). The kit's checker reads four of the six (what, who, end state, constraints); presence only, never sharpness. State the purpose; leave algorithms and architecture open.
```text file path=$DIR/KICKOFF.md
## What it is
<one sentence: what this change is>
## Who uses it
<who runs or reads the result>
## End state
<what is true when it is used>
## Constraints
<what the change must not do>
## Donor projects
<what to copy from, or (none)>
## Leave open
<what the plan must decide>
```
Run the check (your own idea, and the walk's path; walk order 4c because the step-4 blocks above precede this section and walk steps run in document order):
```sh walk step=4c mode=any rc=0 contains="PASS"
omp-kit planning kickoff check --file "$DIR/KICKOFF.md" --json
```
Diverge: one blind plan per lab, from the kickoff only. Judge: the lead blends and then runs fresh rounds.
```sh planned bead=PLANBLIND1
omp-kit planning blind --kickoff KICKOFF.md --models anthropic/claude-sonnet-5-5,muse-code/MODEL --out docs/planning/competing --json   # MODEL: an id from `omp models`; one provider per lab
```
```sh planned bead=PLANPROMPTS1
omp-kit planning prompt blend --out "$DIR/blend.txt"
```
```sh planned bead=PLANROUND1
omp-kit planning round --plan PLAN_core.md --mission core --reviewer-model anthropic/claude-sonnet-5-5 --out docs/planning/rounds --json
```
```sh planned bead=PLANCLOSE1
omp-kit planning round --close 3 --out docs/planning/rounds --json
```
Prove:
```sh verified rc=0 contains="Report planning diagnostics"
omp-kit planning --help
```
```sh planned bead=PLANPROV1
omp-kit planning blend-check --before docs/planning/competing/lead.md --after PLAN_core.md
```
Each round is a fresh conversation over the plan and the README only (never earlier rounds); the lead integrates the findings. Findings that need a decision go through `planning reviews check`:
```sh planned bead=PLANREVIEWS1
omp-kit planning reviews check --findings docs/planning/reviews/findings.jsonl --dispositions docs/planning/reviews/dispositions.jsonl --json
```
Done looks like: `omp-kit planning score --repo . --json` has `plan_present` PASS and `plan_last_diff` <= 0.05, and `planning round --close N` prints `STOP` (two consecutive rounds changed under 5% of lines or only wording; new: PLANCLOSE1). Stop when edits are trivial or the plan starts to look like code; about 5 rounds for a simple plan, usually 8 to 10. The count is a diagnostic, not readiness; the stop rule is.
Doctor: `omp-kit planning score --repo . --json` (UNKNOWN, rc 3, means there is no plan yet).
If it refuses: `PLAN_SINGLE_LAB` is an advisory: say which labs were unavailable in the admission record; do not fake a lab.

## Step 3: Turn the plan into beads (lead only)

A plan is a Markdown file of ```` ```text ```` blocks, one bead each. The header line is `### <slug> — <title>` with an em dash; the labels must include `mission:<mission>`; the fields are `type` and `priority`, `labels`, `depends-on`, `existing` (`(new)` for a bead to create: any other value is read as the id of a bead that already exists, and `--apply` then skips the item and still prints `CLEAN`), `discovered-from`, `WHAT`, `WHY`, `ACCEPTANCE`, `NO-CLAIM` and, for `--admit`, `OUTPUT` (one identifier per bead) and `ORACLE` (a file in the plan's directory); the plan also carries one bare `Planning-Review:` JSON line outside any fence, whose `evidence` names a file of the fresh reader's findings in the same directory; each WHAT letter needs a positive box and a planted box. The converter finds the planted box by the words `planted negative`, so until CONVERT5LINE1 makes it read the house word alone, a plan's negative box starts `planted: planted negative:` (the pipeline needs the leading `planted:`). A plan's boxes carry the WHAT letter, so one WHAT's positive and planted boxes both read `[a]` here, unlike the bead's own boxes at step 1 (relabelling the planted box `[b]` makes `planning convert` answer `FINDINGS`, rc 1). The walk's plan, in a four-backtick fence because it contains fences:
````text file path=$DIR/PLAN_core.md
# Plan: core

```text
### hello-page — Add a hello page
type: task priority: 2
labels: docs, mission:core
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) add docs/hello.md containing the word hello and tests/hello.sh that checks it.
WHY: the walk needs one tiny reviewable change.
ACCEPTANCE:
- [ ] [a] [build] control: the test passes once the page exists: `sh ./tests/hello.sh` -> rc 0
- [ ] [a] [build] planted: planted negative: the test fails on a file that does not say hello: `sh ./tests/hello.sh /dev/null` -> rc 1
OUTPUT: hello-doc
ORACLE: oracle.md
NO-CLAIM: does not prove anyone reads the page.
```

Planning-Review: {"reviewer": "fixture-reviewer", "evidence": "review.md", "elapsed_minutes": 1, "budget_minutes": 5, "open_objections": [], "marginal_value": "low", "delivery": {"kind": "independent"}}
````
```text file path=$DIR/oracle.md
the oracle: docs/hello.md says hello
```
```text file path=$DIR/review.md
fresh reader found nothing   # FIXTURE ONLY: a real plan names the findings of a real fresh reader
```
```sh walk step=5 mode=any rc=0 contains="CLEAN"
RUN="plan-run-$(date +%s)-$$"; mkdir -p "${DIR:?DIR is empty: run the scratch block (step 0b) first}/$RUN"
omp-kit planning convert --plan "$DIR/PLAN_core.md" --mission core --dry-run --db "$DIR/$RUN" --json
```
Each dry-run needs a directory that has never been used: `--db` refuses a reused one (`--db directory is not fresh`, rc 1, and the reason is only in `data.text`), so every re-run after you fix the plan gets a new name. Read `data.text` for the refusal.
Then write the beads and read the native graph. In your project `--tracker-root` is `"$REPO"`. The walk points both commands at a second, throwaway tracker so the example does not file a second bead in the project; make it in two calls (the guard refuses `br --db "$VAR"`, and shell rule (2) forbids `cd "$VAR"` in front of `br`, so the `cd` types the real path of `$DIR`):
```sh walk step=5a mode=any rc=0
git init -q -b main "${DIR:?DIR is empty: run the scratch block (step 0b) first}/apply-tracker"
```
```sh walk step=5b mode=any rc=0 contains="Initialized"
cd '<DIR>/apply-tracker' && br init
```
`--apply` exits 0 and prints `CLEAN` even when it wrote nothing (`beads_created` is 0 and `foreign_targets` names the skipped item), so the check reads the count and fails closed:
```sh walk step=5c mode=any rc=0
OUT="$(omp-kit planning convert --plan "$DIR/PLAN_core.md" --mission core --apply --tracker-root "$DIR/apply-tracker" --actor "$SEAT" --yes --json)" || exit 1
printf '%s' "$OUT" | jq -er '.data.beads_created | select(. == 1)'
```
`--admit` is read-only; it reads the beads `--apply` wrote, so it runs after it:
```sh walk step=5d mode=any rc=0 contains="CLEAN"
omp-kit planning convert --plan "$DIR/PLAN_core.md" --mission core --admit --tracker-root "$DIR/apply-tracker" --json
```
Polish the beads in place, fresh each round (`omp-kit planning round --beads EPIC`, prompt 3; new: PLANCLOSE1); never regenerate and never edit a bead by hand once polished. Every bead must be a ticket one agent can finish alone: context, rationale, `paths:`, replayable acceptance, blocked-by, blocks.
```sh planned bead=PIPECHECK1
omp-kit pipeline check --bead "$BEAD" --json
```
```sh walk step=6 mode=any rc=0 contains="[]"
cd '<REPO>' && br dep cycles --blocking-only --json
```
Done looks like: every bead you intend for the pipeline lane returns `ok: true` from `pipeline check` (until PIPECHECK1 lands the command does not exist: `pipeline check` answers `UNKNOWN_SUBCOMMAND` on the installed release, and the read is `cd '<REPO>' && br lint "$BEAD"`, step 1's Done line); there are no dependency cycles; `omp-kit doctor --scope beads --project "$REPO" --json` is OK (a bead `intake` made and nobody polished reads `bead_breadth: UNVERIFIED`; polish it, step 1). Order is by what unblocks the most: `bv --robot-plan | jq '.plan.summary'`. Never run bare `bv` (it opens a UI).
If it refuses: `ACCEPTANCE_NOT_REPLAYABLE` names the box; `BOX_NOT_REPLAYABLE` from `planning convert` names the box and its corrected shape (planned: CONVERT5LINE1); `PRIORART_MISSING` names the line. `UNKNOWN_SUBCOMMAND` on `pipeline check` is the unlanded bead, not a broken install: use `br lint` (above) until PIPECHECK1 lands.

## Step 4: Pick the next bead

```sh walk step=7 mode=any rc=0 contains="next_action"
omp-kit next --role worker --repo "$REPO" --json
```
To see what the pipeline lane would pick, without starting anything (it ranks by `bv --robot-plan`):
```sh planned bead=SERVEPLAN1
omp-kit pipeline serve --repo "$REPO" --plan --json
```
Read `source`, `candidates[]`, `deferred[]` and `needs_spec[]`. `omp-kit pipeline serve` without `--plan`, with or without `--once`, runs real builder, reviewer and verifier sessions and lands: only the `pipeline-serve` service runs it (before SERVEON1 the seat that owns the lane runs `serve --once`). Its ledgers go to the project's default ledger dir (new: TAKEOVER1); until that lands, set `PIPELINE_RESULT_DIR="$LEDGERS"` (or pass `--result-dir "$LEDGERS"`), a durable directory that is **not** `$DIR`, because releasing `$DIR` deletes every ledger in it.
Done looks like: `jq -er .data.next_action.station` names a station and `data.next_action.commands` names one bead. `sweep` means the queue is dry: run the sweep (step 15), do not invent work. Before you claim the bead it names, read `omp-kit pipeline digest --result-dir "$LEDGERS" --json`: since release 0.2.169 a run that ends `BLOCKED:*` or `PARKED:*` before its move to `in_review` returns its bead to `open` with no assignee (ompkit-aw36a), so `next`, `br ready` and `preflight claim` offer it while its ledger stays terminal; a bead the digest lists as `BLOCKED:*` or `PARKED:*` is the lead's, never yours to claim, and a second `pipeline run` on it answers `ledger already terminal` (planned: NEWATTEMPT1, ompkit-13mx3, moves the bead to `blocked` so `next` and `br ready` stop offering it, and `pipeline run --new-attempt` is then the one command that re-runs it).
If `phase` is `planning`, stop and plan (step 2). (`phase` is new, PHASEFACT1: until it lands `next` prints no `phase`, so treat a project as planning only when it has a `PLAN_<mission>.md` you have not admitted, and go to step 2; a project with no plan file takes the fast path.) If `serve` prints a `deferred` row with reason `load`, `disk` or `concurrency`, the machine is over its line: wait for the next tick; do not retry by hand and do not start the work outside the pipeline to dodge the line (new: ADMITDEFER1; today such a refusal is written as a permanent `BLOCKED:admit:*`, and nothing re-runs it: `pipeline resume` continues only a ledger that is not terminal and answers "ledger already terminal" for a `BLOCKED:*` one, so the lead reopens it once PIPEREOPEN1 lands `pipeline resume --reopen`; `--result-dir` goes away when TAKEOVER1 lands the default; a deferred bead keeps a non-terminal `DEFERRED:*` ledger and retries itself).

## Step 5: Claim and take your workspace

**Who runs this:** the driver's admit station (it claims as the builder label and takes the workspace). You run it yourself only on the interim or break-glass lane.

```sh walk step=8 mode=any rc=0 contains="in_progress"
cd '<REPO>' && br --actor '<SEAT>' update '<BEAD>' --claim --json
```
Type your seat name where the block shows `<SEAT>` and the bead id where it shows `<BEAD>`, both as single-quoted literals: the guard refuses `--actor "$SEAT"` and `--actor "$AGENT_NAME"` alike (`BEAD_LINT_UNEVALUABLE`), and it refuses `"$BEAD"` here too (`CLAIM_REFUSED ... br show $BEAD ... Issue not found: $BEAD`: the claim guard reads the id as written). Run this line in its own call. It starts with the literal project directory (`cd '/abs/path' && br ...`: a bash call starts in the session directory, not in the project), never `cd "$REPO" && br ...`. If the guard says `... already holds active <other bead>`, you hold another claim: land or release that one first (a seat holds one implementation claim at a time); do not claim around it.
- **ovnfs mode**
```sh walk step=9 mode=ovnfs rc=0 contains="$BEAD"
OUT="$(ovnfs new "$REPO" --name "$BEAD" --rev origin/main)" || exit 1
CK="$(printf '%s\n' "$OUT" | tail -1)"; WORK="$CK"; cd "$CK" && echo "$CK"
```
`ovnfs new` prints the checkout path last on stdout (`ovnfs help`: "stdout carries only the result, printed last"); take the last line as the pipeline does. It takes the folder to check out as its argument, so it works from any directory (`--rev` needs a git repository). Checkout names are unique across folders, so the project-prefixed bead id is the name, and a collision is `ovnfs new` refusing, never a second checkout. Work only inside `$CK`. On the pipeline lane the driver reserved your declared paths at admission; by hand, `land --checkout --review auto` reserves at integration, and `land --exact-parent` needs you to `omp-kit reserve` first.
- **shared mode** (work in `$REPO` itself; the first write auto-reserves for 3,600 s, and you can reserve up front):
```sh walk step=10 mode=shared rc=0 contains="granted"
WORK="$REPO"; cd "$WORK" && omp-kit reserve docs/hello.md tests/hello.sh --reason "$BEAD" --json
```
Renew before it expires; never hold paths you are not editing. If a path is held by someone else, the refusal names the holder: work on another bead.
Type your bead's own `paths:` where the shared block above shows `./docs/hello.md ./tests/hello.sh`, the walk's example paths: the line starts the bead's description (`br show '<BEAD>' --json | jq -r '.[0].description'`: `br show --json` is an array and has no `paths` key; FILERUN1's template puts `paths:` at column 0). Reserve each path you will edit and nothing else; a `reserve` of a path no open bead declares is a guess, so stop and re-read the bead. `reserve` writes one task per glob to the live Board (channel `res/<project path slug>`), so if you stop, fail or abandon the bead before step 9, release each glob by name, `omp-kit release ./docs/hello.md --json`. Never `omp-kit release --all` from a background task agent: until `ompkit-xnnsj` lands it holds the seat's name and releases every hold the seat has (it released ten of the lead's on 2026-12-05). DOCWALK1's shared leg traps its exit and releases the globs it reserved, and its Board is the harness's fake, never the live one (DOCWALK1 box [i]).
Done looks like: the claim printed `"status":"in_progress"` with your name as `assignee` (the walk's `contains`); shared: `omp-kit reservations --json` lists a hold on each path you reserved; its `holder` is the `AGENT_NAME` your process runs under, which for a task agent is its parent seat's name (`holder` shows the parent seat's name, not the task agent's), so match by path and never by your `$SEAT`; `release` by the same globs returned `released: 2` and left none. Run `omp-kit preflight claim "$BEAD" --actor "$SEAT" --project "$REPO" --json` before the claim, as step 1 does: after it the same command answers `NOT_OPEN` and `SEAT_BUSY` (rc 1), which is correct and not a failed claim.
Doctor: `omp-kit doctor --scope work --fleet --stranded-only --json`; `omp-kit isolation check --json` (new: ISOCFG1).
If it refuses: a dead seat's claim is taken over by `omp-kit drain stale-claims --db "$DB" --json` (`$DB` from the variables above; new takeover: TAKEOVER1).

## Step 6: Build (code first)

**Who runs this:** the builder role, a fresh one-shot session over the packet. You build by hand only on the interim or break-glass lane.

Write the code and the tests the acceptance names. Read `NEGATIVE_EVIDENCE.md` for your levers (`rg -i '<lever words>' NEGATIVE_EVIDENCE.md`; a project with none has nothing to read, and you create the file at your first dead end with the entry shape in step 14). Run only your own boxes and `omp-kit preflight commit`; today the preflight runs your affected tests on this host, and moving that to one central run after review is planned (new: HEAVYLIGHT1, HEAVYCENTRAL1).
For the walk's example bead, create the one file it names and then the commit message (both with your editor tool; the walk writes them from these blocks), and stage the paths you own (a pathspec, never `git add -A`: the write guard refuses a bare stage) because the preflight judges the staged index:
```text file path=$WORK/docs/hello.md
hello
```
```text file path=$WORK/tests/hello.sh
grep -q hello "${1:-docs/hello.md}"
```
```text file path=$DIR/msg.txt
docs: add hello page [test]

Bead: $BEAD
```
```sh walk step=10a mode=any rc=0
git -C "${WORK:?WORK is empty: take your workspace first (step 5)}" add -- docs/hello.md tests/hello.sh
```
```sh walk step=11 mode=any rc=0 contains="commit: ok"
omp-kit preflight commit --message "$DIR/msg.txt" --project "$WORK" --json
```
`land --paths` refuses an already-staged owned path (`STAGED_OWNED_PATH_REFUSED`), so in shared mode unstage right after the preflight, which judged the staged index; ovnfs leaves the change staged in `$CK` and does not unstage it:
```sh walk step=11a mode=shared rc=0
git -C "${WORK:?WORK is empty: take your workspace first (step 5)}" restore --staged -- docs/hello.md tests/hello.sh
```
Make exactly one commit on the parent only on the pipeline lane (the builder commits in its own checkout). By hand, in either mode, **leave the change uncommitted**: in ovnfs mode staged in `$CK`, in shared mode unstaged under your hold. `land --checkout` reads the checkout's `git status`, so a change committed inside `$CK` is refused "the checkout holds no landable change" for every bead, and `land` makes the commit itself from `--message`; you write the message now. Until LANDNEWFILE1 lands the by-hand ovnfs land also refuses a bead that adds or deletes a file, and the walk's example adds two, so its step 9 ovnfs block waits for that bead. The subject ends `[test]`; the message ends with the trailer `Bead: $BEAD` (the pipeline publishes exactly this commit; the by-hand `land` copies your files and writes its own commit from `--message`, so step 9 repeats the trailer there); a change under `src/`, `rules/`, `scripts/`, `extensions/` or `installer/` carries `changelog.d/<the text after the last hyphen of the bead id>.md`, listed in the bead's `paths:` (step 1). A test or golden edit carries `Test-Change: <path>: <original assertion> -> <why>` (new: TESTCHANGE1). After the fix, ask: can this bug happen again anywhere else? Make it so this bug can never happen again: run the bead's `rhymes:` command (an `ast-grep` or `rg` pattern for analogous code), look for any other instance of an analogous bug that rhymes, fix or file each, and report every hit in the result's `findings`.
- **ovnfs:** do not commit inside `$CK` (see above); `$DIR/msg.txt` is the message you pass to `--message` at step 9.
- **shared:** do not commit yet and do not run `omp-kit save`: it commits and publishes in one step, so it would land unreviewed. Leave the diff on your reserved paths uncommitted: the review binds to `git diff --full-index --binary -- <reserved paths>`, and `land --paths` makes the commit with your message at step 9.
Done looks like: the control box is green and the planted box is red; if a check cannot pass, report `NOT_DONE` with findings; that is worth more than a false done (new: BUILDERV2).
Doctor: `omp-kit doctor --scope extensions --json` (guards loaded in your checkout); `dcg test '<command>'` explains why a command was blocked.
If it refuses: the preflight prints every finding at once with its fix; fix all, retry once.

## Step 7: Review (a different lab, an empty context)

**Who runs this:** the reviewer station (and, for a HIGH-risk bead, a second reviewer of a different lab in the same run, GATEAPPROVE1).

The pipeline spawns the reviewer (a fresh session of another lab, one job, then it exits); **on the interim or break-glass lane only**, by hand `ovnfs` mode uses `omp-kit land --checkout "$BEAD" --bead "$BEAD" --review auto ...` (the same command as step 9: it reviews and lands in one act) and `shared` mode uses `omp-kit land --paths PATH... --bead "$BEAD" --review auto ...` (planned: LANDREVIEW1): each hashes the exact diff, runs one `omp -p` review of those bytes, posts the `Review:` comment and only then commits. **Today `--review auto` has no model flag and reviews in your own seat**: it is an independent session of your own lab, not another lab, so on this route the doc cannot promise a rival review; LANDREVIEW1 adds `--reviewer-model PROVIDER/ID` (pick a provider other than yours; `omp models` lists them), and until it lands the by-hand close in step 10, run by a seat that is not the author, is the independent check. The reviewer reads the diff, runs the replay, lists UBS findings (new: UBSREV1) and returns APPROVE or REWORK bound to the diff hash. At most two reworks; the third is `BLOCKED:rework-exhausted` and files a bead. In `shared` mode before LANDREVIEW1 there is no by-hand review to run and so no by-hand land: see the shared bullet of step 9.
Done looks like: APPROVE bound to the sha256 of the full-index diff (you never type the hash: `--review auto` takes it, and the pipeline driver passes it internally). In the pipeline the land publishes exactly the one reviewed candidate commit, so a different commit cannot ride on the approval; if the reviewer reports a different hash from the one the driver bound, the review is refused `REVIEW_DIFF_MISMATCH`. In shared mode there is no commit before land, so `land --paths ... --review auto` hashes the reserved-path diff, reviews those bytes and commits them in one process (new: LANDREVIEW1); `--review-sha H` (new: ISOLAND1) is the form the pipeline driver uses when the review ran earlier, and it refuses `REVIEW_DIFF_MISMATCH` if the reserved-path bytes changed. Either route leaves one bead comment `Review: <verdict> diff:<sha256> lab:<lab> label:<label> round:<n>` (new: ISOLAND1 for the `--checkout` and `--review-sha` forms, LANDREVIEW1 for `--paths ... --review auto`). Recording the reviewer's lab is not optional (LANDREVIEW1 box [c] records `lab:<provider>`).
If it refuses: a provider outage on a role respawns once on the next model of the same role; it never substitutes the same lab as a "rival" (new: ompkit-9oqve, LABS1).

## Step 8: Prove (the driver, not you)

The driver replays every box at the candidate and runs the control at the parent with only the candidate's test paths overlaid (it must be red there). It does not run the affected tests: they run in your `preflight commit` and again in the fresh gate inside `land` where the repository has one (`scripts/fresh-gate.sh`; a failing affected test refuses the land), and one central run through rch after review is planned (new: HEAVYCENTRAL1).
```sh verified rc=0 contains="Run every check an act will face"
omp-kit preflight --help
```
Done looks like: each replay rc equals the box's stated rc. By hand there is no separate prove command: `land --checkout ... --review auto` replays the boxes in the checkout before it reviews and `land --paths ... --review auto` does the same over the working tree once LANDREVIEW1 lands; until then run each box of the bead yourself from the checked-out tree and paste `cmd -> rc` into the bead as a comment before step 9. Doctor: `omp-kit rch lease --help`; `rch status`; `uptime` (the driver refuses to spawn at load >= 2.5 x cores).

## Step 9: Land

**Who runs this:** the driver's land station (`landStation`, `land --exact-parent`). You land by hand only on the interim or break-glass lane; then `land` moves the tracker to `in_review` and counts the use (from release 0.2.170: LANDSTATUS1).

- **ovnfs:**
```sh walk step=11c mode=ovnfs rc=0 contains="pushed_sha"
cd "$REPO" || exit 1   # land runs in the canonical repo, never from $CK (kevpv)
OUT="$(omp-kit land --checkout "$BEAD" --bead "$BEAD" --review auto --message "docs: add hello page [test]

Bead: $BEAD" --apply --yes --json)" || exit 1
SHA="$(printf '%s' "$OUT" | jq -er .data.pushed_sha)"; echo "pushed_sha=$SHA"
```
On `EXACT_PARENT_NOT_TIP` the driver re-parents the candidate onto the new tip, replays the boxes and lands the reviewed diff; a conflict returns REWORK (new: ompkit-f5b7j; today it stops `BLOCKED:parent-moved`). `land --json` prints the landed commit as `.data.pushed_sha`; that is `$SHA`.
Today this by-hand route refuses a change committed inside the checkout and hands the reviewer an empty diff for a bead that adds or deletes a file (fixed by LANDNEWFILE1); after a refusal it also leaves `land-review-<bead>.md` untracked in `$CK`: leave it where it is (LANDNEWFILE1 box [c] stops `land` counting it; a `mv` of it to a `$VAR` path, to `/tmp` or to your home directory is refused by the destructive-command guard, `mv-dynamic-path` and `mv-sensitive-source-root-home`, while a literal destination under owned scratch is allowed). Do not run the block above today to see the refusal: it comes after a real model review of an empty diff (81 s, rc 1, `COMMIT_GATE_REFUSED`; the reviewer's `FIX` told the author to commit both files, which is advice this same route then refuses). Do not work around it by landing the files another way: use the pipeline lane, or tell the lead, who lands it break-glass and files `LANDREVIEW: <what happened>`. The one by-hand form that lands a committed candidate is `omp-kit land --exact-parent SHA --apply --yes`; it needs the candidate fetched into `$REPO` first (`git -C "$REPO" fetch "$CK" SHA`) and a prior `omp-kit reserve PATH... --reason "$BEAD"` (`LAND_EXACT_PARENT_UNKNOWN`, `RESERVATION_REQUIRED`), and it makes no review, so it is a **fixture-only** form like the unreviewed shared land. Observed: rc 0 at every command, in this order: commit inside `$CK` with `git commit -F`, `git -C "$REPO" fetch --no-tags "$CK" SHA`, `omp-kit reserve` of the two paths, `omp-kit land --exact-parent SHA --apply --yes --json` (it published exactly that commit, `origin/main` and local `main` converged, no review was made and the bead stayed `in_progress`), `omp-kit release` of the two paths by glob. It is not a walk block: a real project never takes it (the pipeline lane, or the lead), and LANDNEWFILE1 makes the reviewed `--checkout` form land a new file.
- **shared:** the form that exists today is `omp-kit land --paths PATH... --message MSG --apply --yes` (`omp-kit save -m MSG -- PATH...` is the same land with one-line output). **It is unreviewed: it publishes with no review of any kind** (rc 0, pushed, no `Review-*` trailer), and `--review auto` is refused with `--paths` until LANDREVIEW1 lands. Every code change needs a non-author review of the exact diff before its author lands it (`~/.agents/AGENTS.md` rule 2, with rules 1 and 5), so this form is **not an allowed route for a real project before LANDREVIEW1**: that is decided by the existing rule and is not a question for Joshua. A `shared` project therefore stops after step 6, leaves the diff uncommitted on its reserved paths and tells the lead; LANDREVIEW1 is ranked right after ISOLAND1 in Wave 1 so the wait is short, and it replaces this block with the bound form below (box [g]). The block runs in the walk's throwaway fixture only, which proves the doc's commands and publishes nothing real. The walk runs today's form in the fixture:
```sh walk step=11d mode=shared rc=0 contains="pushed_sha"
# Fixture only until LANDREVIEW1 lands: a real shared project stops after step 6, so run this block solely in the walk's throwaway repo
cd "$REPO" || exit 1   # land --paths has no project flag: it lands in the directory you stand in
OUT="$(omp-kit land --paths docs/hello.md --paths tests/hello.sh --message "docs: add hello page [test]

Bead: $BEAD" --apply --yes --json)" || exit 1
SHA="$(printf '%s' "$OUT" | jq -er .data.pushed_sha)"; echo "pushed_sha=$SHA"
```
The commit message is `--message` in both routes: `land` copies your files and writes its own commit, so the message you wrote for `git commit` in step 6 does not travel. `$BEAD` inside the double quotes is the id from step 1, so the published message ends `Bead: <id>`; without that trailer `beads stage` reads `landed` as `UNKNOWN`, and `land` neither moves the bead nor counts the land (planned: LANDSTATUS1b inserts it from `--bead` on the `--checkout` route, ISOLAND1 on `--paths`).
The bound form, which hashes the reserved-path diff, reviews those bytes and commits exactly them (refusing on a mismatch), is new:
```sh planned bead=LANDREVIEW1
cd "$REPO" || exit 1
omp-kit land --paths docs/hello.md --paths tests/hello.sh --message "docs: add hello page [test]

Bead: $BEAD" --bead "$BEAD" --review auto --apply --yes --json
```
Release your holds when it succeeds, each glob by name: `omp-kit release PATH... --json` (this releases *reservations*; it does not cut a release; `--all` releases every hold the seat has, which from a background task agent includes the lead's until `ompkit-xnnsj` lands). `$SHA` is again `.data.pushed_sha` of the land JSON.
Done looks like: land rc 0 and the sha is on `origin/main`. The red-main andon (new: ompkit-yc5bt) refuses lands while main is red; wait or fix main.
Doctor: `omp-kit doctor --scope stale-worktree --json`. If the canonical checkout is behind or dirty: `omp-kit isolation check --json` (new: CANONSYNC1).

## Step 10: Verify and close (someone who did not build it)

**Who runs this:** the verifier station: a fresh verifier role of its own label replays, and the driver closes as the seat with the three `--verifier-*` flags and `--family` (the flag ships, the pipeline passing it is new: CLOSEPOINTER1). You run it by hand only on the break-glass lane, or when a seat verifies a bead that landed outside the pipeline before EVENTWAKE1 lands.

A by-hand `land` publishes the commit. Up to release 0.2.169 it leaves the bead `in_progress`; from 0.2.170 it moves a bead named by the commit's `Bead:` trailer to `in_review` itself and counts the use as break-glass (LANDSTATUS1). Either way do not move the bead by hand: `verify` admits a bead left `in_progress` or `blocked` when `$SHA` is already on `origin/main` (the tracker's audit log then reads `in_progress -> open -> closed`), replays every box itself and ticks the boxes, so there is no hand-over to type: no `--self-replay` call, no `--check-acceptance` tick and no `br update --status in_review`. It works in both modes: after `land` there is a published commit, and `$SHA` is that export. `verify` still refuses a sha that is not on `origin/main` (`NOT_IN_REVIEW`) and the bead's assignee as recorder (`NON_AUTHOR_REQUIRED`). Pass the sha of the commit whose message ends `Bead: <this bead>`: today nothing checks that the export names the bead, so a wrong sha closes a bead on another bead's commit (planned: VERIFYBIND1, ompkit-hx1yq).
The walk's four verify identities come from this block and from nowhere else: the harness exports only `AGENT_NAME` and `TMUX_PANE` (DOCWALK1 box [a]) and the variables paragraph sets none of them. By hand, `LEAD` is the registered seat that verifies (never you) and the other three are your second agent's own, as the prose below says; the walk uses fixture literals.
```sh walk step=11e mode=any rc=0 contains="LEAD="
LEAD="fixture-lead"; VERIFIER="fixture-verifier"; SESSION="fixture-session"; FAMILY="fixture"; [ "$LEAD" != "$SEAT" ] || exit 1; echo "LEAD=$LEAD"   # FIXTURE ONLY: never copy these four literals into a real project
```
```sh walk step=12 mode=any rc=0 contains="DRY_RUN"
omp-kit verify "$BEAD" --export "$SHA" --project "$REPO" --actor "$LEAD" --verifier-label "$VERIFIER" --verifier-parent "$LEAD" --verifier-session "$SESSION" --family "$FAMILY" --dry-run --json   # $LEAD must not be $SEAT: the block above asserts it
```
Then the same command without `--dry-run` is the real close. A registered seat that is not you (`$LEAD`) records it with `--actor`; a background task agent that seat started passes the three `--verifier-*` flags (its label, `$LEAD` as parent seat, its own session id) and the replay is recorded under its label; with no background agent, `$LEAD` runs the same command without the `--verifier-*` flags. `--actor` or `--verifier-parent` equal to the author is refused (`NON_AUTHOR_REQUIRED`, `PARENT_IS_AUTHOR`), and `verify` cannot tell a real second agent from a string, so never type a label you made up. Alone? Use the pipeline lane above, or ask the lead to run this step. The verifier exports the exact commit, replays every box once, judges each by its stated outcome, ticks it, and closes. An unrun check is `UNJUDGED` or `PENDING`, never green. A `[live]` box it cannot run moves word for word to a LIVEREADBACK child; the parent reads `CLOSED_BUILD` until that child closes (new: LIVECLOSE1). If you are the lead and also the author, this command refuses `NON_AUTHOR_REQUIRED` whatever you pass (`refused: <you> is the assignee`): there is no second seat to close with, so the bead is not yours to verify. Use the pipeline lane, or ask a registered seat that did not claim the bead.
Rules, one line each: the worker never closes; a close cites `cmd -> result; sha` and an attempt id; a deferred check is debt, not done; a close waits for CI (hosted CI at the landed sha and the CI-like portable run are green, or a later green healed it): `omp-kit verify` answers `PENDING ci:<state>` until then (planned: CICLOSE1a for the portable floor, CICLOSE1b for hosted CI).
Doctor: `omp-kit drain close-queue --db "$DB" --repo "$REPO" --json` lists landed-but-open beads.
If it refuses: `LABEL_IS_AUTHOR` means pick another verifier label; `PARENT_IS_AUTHOR` or `NON_AUTHOR_REQUIRED` means a seat other than you must run this step; `PENDING` names the unmet prerequisite; `PENDING ci:<state>` means CI at the landed sha has not finished or is red: wait, and never close around it.

## Steps 11 to 13: Release, install, used

You do not cut the release or install it; you read their state.
```sh planned bead=STAGEVERB1
omp-kit beads stage "$BEAD" --json
```
Done looks like: `released` has a tag, `installed` has a manifest version >= it, `used` is `DONE` with a verify attempt.
In a project other than omp-kit the kit has no install root to read, so `installed` and `used` read `NOT_APPLICABLE: no release probe` (honest, never green) until you declare how to tell that a release is live: one file, `.omp/release-probe.toml`, whose `installed_cmd` is one command that prints a version or a timestamp and exits 0 when the release is live and 1 when it is not (it runs through the kit's bounded runner, so give it a short deadline; planned: STAGECORE1b). `used` still needs a `[live]` box on the bead (step 1): the command that proves a user-visible result on the live release, which `omp-kit verify CHILD --live-readback` replays after the install. A sample, not run by the walk:
```text
installed_cmd = "sh -c 'echo 0.0.1'"
```
The conveyor runs the live read-back itself once the install lands (the wake, planned: EVENTWAKE1b); the one command you may run by hand is the live read-back, and only when `beads stage` shows `used: PENDING`, an open LIVEREADBACK child exists and the release is installed (not run by CI: it needs an installed release and a live child). It exists today; the pipeline's automatic replay on `resume`, parked as `PARKED:awaiting-install`, is new: ompkit-mrkqq.
```text
omp-kit verify "$CHILD" --live-readback --json
```
Never cut a release by hand: the release train does it, and anything public needs Joshua's go.
If any stage prints `UNKNOWN`, that is an unread or unrecorded record (`why` says which), not a pass. Doctor: `omp-kit doctor --scope kit --json`.

## Step 14: Deposit

Nothing to type for a pipeline run: the driver derives a NEGATIVE lesson from every `BLOCKED:*`, `PARKED:*` and rework round. For a dead end you hit by hand:
```sh planned bead=DEPOSIT1
omp-kit lessons add --kind NEGATIVE --class OTHER:my_lever --what 'refuted: X' --evidence 'cmd -> rc 1; sha' --retry-when 'when Y changes' --bead "$BEAD" --commit
```
A perf, detector, rule or lane lever also gets an entry in `NEGATIVE_EVIDENCE.md`: `## NE-<n> (YYYY-MM-DD) <claim>` with Hypothesis, Minimal repro, Expected signal, Result, Verdict, Retry-condition, Evidence. Create the file with that first entry if the project has none; `PRIOR_NEGATIVE` (new: PRIORNEG1) reads the project's own file.

## Step 15: Sweep when the queue is dry (and weekly)

```sh walk step=13 mode=any rc=3 contains="UNKNOWN"
omp-kit planning score --repo "$REPO" --json
```
Exit 3 with `UNKNOWN` is the right answer for a project with no plan yet; it is not a failure of the sweep. Then `omp-kit doctor --scope work --fleet --stranded-only --json`; ovnfs: `omp-kit checkouts plan --json` (read-only: it lists the checkouts idle for 7 days by default with an empty diff, on the whole machine, so an empty list is a normal answer), then `omp-kit checkouts reap --apply --yes` only when your task or the lead names the sweep (it archives and removes every eligible checkout on the machine, not just yours); a sweeping agent that was not told to reap lists the eligible ones in its hand-off; shared: `omp-kit reservations --json` and `omp-kit drain stale-claims --db "$DB" --json`. Read the skill `existing-plan-reality-check` (judgment): compare README, plan and beads to the code and file each real gap as a bead with the five lines. Never stash, never `rm -rf`, never delete what you did not create: use the verbs above, which archive first.

## Step 16: Leave nothing behind

**Who runs this:** you, after the verifier closes or when you stop. The conveyor releases its own holds and checkouts; the by-hand lanes and a task agent's walk leave theirs for you. These calls are samples the walk does not run: DOCWALK1's exit trap releases the fixture's holds by name, and releasing `$DIR` would take the walk's own evidence with it.
```text
omp-kit release PATH... --json
omp-kit reservations --json
ovnfs rm "$BEAD"
omp-kit scratch release "$DIR" --capability "$CAP" --bin throwaway --now
```
In this order: (1) release each path hold you took, by glob, then `omp-kit reservations --json` must list none of yours (never `release --all` from a task agent); (1b) on the interim and hand lanes, give back a claim you took and will not finish: read the revision with `cd '/abs/path' && br show '<BEAD>' --json | jq -er '.[0].updated_at'`, then `cd '/abs/path' && br --actor '<SEAT>' update '<BEAD>' --status open --assignee '' --if-unchanged '<that value>'` (single-quoted literals, shell rule 2; without `--if-unchanged` the guard prints `RELEASE_NOTICE` and lets it through; this is a counted hand tracker write, so say it in your hand-off; on the conveyor you hold no claim, and a bead the conveyor holds is never yours to release); (2) (`ovnfs` mode only; in `shared` mode you made no checkout, so skip this) remove your own landed checkout, `ovnfs rm "$BEAD"`, but look first: `ovnfs diff "$BEAD"` must list nothing you did not land, because the by-hand lane leaves its change uncommitted in `$CK` and `ovnfs rm` discards whatever was not landed, with no refusal and no `--force` (when your land was refused, leave the checkout for the lead and name it in your hand-off); `land --checkout` removes a fully landed checkout unless you passed `--keep-checkout`, and a `land --exact-parent` removes only its own temporary checkout `exact-parent-<sha12>`, never yours; the kept checkout of a `BLOCKED` run is the lead's, not yours; (3) release scratch, innermost first, with the capability you kept (a `$DIR` handed to you without one is its owner's to release); if the answer is `SCRATCH_RELEASE_HELD`, do not retry in a loop: it is left to the reaper and you say so in your hand-off; (4) a real project's `$LEDGERS` lives under the kit state root on purpose (it survives scratch): leave it and name it in the hand-off; a run, `CLOSED` or `BLOCKED`, may also leave scratch directories of its own under `var/agent-tmp/` of the project (an earlier `CLOSED` run left `msg.<pid>`; a `CLOSED` run from 0.2.169 left `<label>-review.<pid>` holding only `.owner` and `.omp-kit-release`: already released, the reaper removes it), each with an `.owner` file that names the dead driver's pid: they are not your `$DIR`, so leave them for the scratch reaper and name them too (whether the reaper clears them is unverified); the example's lives in `$DIR` and goes with it. `omp-kit land` without `--apply` is refused `LAND_APPLY_REQUIRED`: there is no land preview to run first.
Robot: `--json`. Done looks like: in `ovnfs` mode after a `pipeline run`, `git -C "$REPO" rev-list --count origin/main..main` prints `0` (more means a commit sits on your local `main` that the run never published; if you did not make it, a role wrote in the canonical repository, which BUILDERWS1 refuses once it lands: leave it, name it in your hand-off, never reset it yourself); `reservations --json` lists none of your holds, `ovnfs ls --json | jq -e --arg r "$REPO" '[.checkouts[]|select(.source==$r)]|length==0'` exits 0, or exits 1 with only the checkout you left for the lead after a refused land, named in your hand-off (a bare `ovnfs ls` prints every checkout on the machine, over 300 of them, and `ovnfs ls "$REPO"` also prints the checkouts of any repository that contains `$REPO`), and the hand-off names what you left (the `$LEDGERS` directory, any `SCRATCH_RELEASE_HELD` directory). Doctor: `omp-kit doctor --scope work --fleet --stranded-only --json` (it scans the whole fleet and takes about 30 s). If it refuses: read the refusal, never `rm -rf`, never delete what you did not create (the verbs above archive first).

## The fast path (a one-file change)

Skip steps 2 and 3 (plan, convert). Everything else is the same: a bead with the five lines and a control and a planted box (step 1), claim (step 5), build (step 6), review (step 7), land (step 9), verify and close (step 10). A change you cannot state as a bead with a planted box is not a one-file change.

## Repair table (diagnose first, then repair; every doctor is read-only)

| Part | Diagnose | Repair |
|---|---|---|
| kit | `omp-kit doctor --scope kit --json` | `omp-kit repair --scope rules\|policy\|extensions\|state\|github --plan` then `--apply`; `omp-kit undo` |
| tracker | `br doctor`; `omp-kit doctor --scope beads --project "$REPO" --json` | `br doctor --repair` |
| beads read by graph | `bv --robot-plan` (never bare `bv`) | `bv --robot-help` |
| sessions | `omp-kit doctor --scope sessions --json` | no verb repairs sessions today: tell the lead |
| guard | `dcg doctor`; `dcg test '<cmd>'` | `dcg doctor` |
| capacity | `uptime`; `sbh check --need 10G`; `rch status --json`; `omp usage --json` | `sbh doctor --service`; `rch doctor` |
| isolation | `omp-kit isolation check --json` (new: ISOCFG1) | `omp-kit isolation set ... --plan` |
| the conveyor | `omp-kit service status pipeline-serve --json` (`data.status[0].loaded`); `omp-kit service logs pipeline-serve --errors`; `omp-kit pipeline digest --result-dir "$LEDGERS" --json` (`break_glass`, `hand_tracker_writes`, deferred ticks) | `omp-kit service doctor pipeline-serve`; `omp-kit service run pipeline-serve` runs one pass now; disable it only on SERVEON1's rollback condition, with `omp-kit service uninstall pipeline-serve --apply --yes`, and tell Joshua at once |
| a bead stuck `BLOCKED:*` (its tracker status reads `open` and unassigned when the run ended before `in_review`, so `br ready` still lists it until NEWATTEMPT1, ompkit-13mx3) | `omp-kit pipeline digest --result-dir "$LEDGERS" --json` (`PIPELINE_RESULT_DIR` or the project default once TAKEOVER1 lands; UNKNOWN on an unreadable dir, new: DIGESTUNKNOWN1) | no verb re-runs a terminal `BLOCKED:*` ledger today: tell the lead; `omp-kit pipeline run --bead "$BEAD" --new-attempt` (planned: NEWATTEMPT1, ompkit-13mx3) archives the terminal ledger and the kept checkout, reopens the bead and starts the next attempt; `omp-kit pipeline resume --bead "$BEAD" --result-dir "$LEDGERS" --reopen` (planned: PIPEREOPEN1) re-admits it, and plain `resume` continues only a ledger that is not terminal; a transient `admit:*`, `land-reservation` or `land-red-main` clears by itself once ADMITDEFER1 lands (it becomes `DEFERRED:*`); `BLOCKED:verify-fail` or `BLOCKED:replay-fail` on a planted box is routed to a spec-fixer when the box cannot discriminate at the export (planned: SPECFIX1), otherwise it files a fix-forward bead; `BLOCKED:ci-red` files a fix-forward bead (ompkit-q6ldn is the model) and never closes around it (planned: CICLOSE1a, CICLOSE1b); `BLOCKED:ci-missing` or `BLOCKED:ci-stuck` means the hosted run never appeared or never finished for the landed commit: fix the workflow, file the bead the blocker names (planned: CICLOSE1b); a `BLOCKED:reservation` whose text names `BOARD_UNAVAILABLE` or `BOARD_INVENTORY_INCOMPLETE` is the Board failing, not another holder: the approved candidate is kept in the builder's checkout, so tell the lead and leave the checkout (planned: ADMITDEFER1 turns it into a `DEFERRED:*` that retries); a bead left `in_review` under a builder label by a `BLOCKED:*` that followed the move to `in_review` refuses the next run's claim (`admit:claim`): the lead returns it (planned: ompkit-ben9m makes the driver do it); a release from before ompkit-nypar's fix spells the reviewer-gate state `BLOCKED:BLOCKED:reviewer-gate`, so match on the `BLOCKED:` prefix; a `BLOCKED:parent-checkout` that follows a `pipeline resume` of a killed run means the ledger lost a checkout the run had made (`exists: checkout ... already exists`): the claim is already released and the candidate is in the kept builder checkout, so tell the lead and leave both (planned: RESUMECKOUT1); a `BLOCKED:parent-checkout` on a first run is a different cause (`ovnfs` refused the parent revision): read its detail; a `BLOCKED:land-<rc>` is a land refusal that is not a red main, a reservation conflict or a moved parent, and its detail is the first 240 characters of the raw JSON, which for a refusal before the push check started is the check object, so the code can be missing (one seen: a run started with no pane identity read `"check":{..."reason":"not_started"...` and no code; it was `OWNER_UNKNOWN`): first check that the shell that started the run held a pane identity (`TMUX_PANE`, `TERN_PANE` or the Herdr variables), then tell the lead (planned: LANDOWNER1 refuses such a run before it builds and puts the code first). A second cause, read once on 0.2.169, is a failing affected test: in a repository that has `scripts/fresh-gate.sh`, `land` runs it and refuses `LAND_PUBLICATION_REFUSED ... did not pass scripts/fresh-gate.sh: FRESH-GATE: RED`, which the 240 characters cut; it is the builder's defect, not the land's, so tell the lead (a hand land of the same candidate is refused by the same gate; planned: LANDREWORK1, ompkit-j3k0d, sends it back to the builder as rework with the failing test named, counted against the rework budget, and records the whole refusal). A third cause is another land holding the repository's converge lock for longer than `land` waits for it (600 s): `land` then refuses `LAND_PUBLICATION_REFUSED` naming `CONVERGE_BUSY`, which the 240 characters can cut too (one run on 0.2.169 ended this way, the cause inferred from the timing), so ask whether a hand land ran while the run was in `LANDING`, and tell the lead (planned: ADMITDEFER1 turns it into a `DEFERRED:*` that retries only the land) |
| a claim or hand-over refused by the guard | read the refusal: `CLAIM_REFUSED` names the class (`tool_read_failure`: the id or directory was a variable, retype it as a literal; `unsafe_custody`: another seat holds the bead, or you hold another active one); `SELFREPLAYGATE1` or `AC_UNTICKED_BUILD_LANDED`: you ran a bare `br update --status in_review` or tick by hand; do not move the bead, step 10 says what verify admits | a literal id and directory (step 5); land or release your other bead; never `--force`, never reassign by hand |
| held paths of a dead seat | `omp-kit reservations --json`; `omp-kit drain stale-claims --db "$DB" --json` | `omp-kit release --stale-holder LABEL` (new: ISOCLEAN1) |
| stack | `omp-kit doctor --scope dicklesworthstone --json` | install per `docs/setup.md`; never switch an install source without Joshua |
| docs | `bun test tests/cli/ship-doc.test.ts` | convert any `planned` block whose bead closed |

## Decisions you may not make alone

Stop and ask Joshua once: create one task in the `decisions` channel with the exact effect, your recommendation and the default (`vb tasks create decisions "<effect; recommendation; default>"`), block it for his approval (`vb tasks block <id> <reason>`, `--kind awaiting_approval`) and carry on with unrelated work; workers never use the `ask` tool. Ask for: anything public (releases, replies on public issues), money or clients, deleting what you did not create, switching an install source, adding a runtime dependency (`Dependency-Approved: J-YYYY-MM-DD-NN`), changing a gate, a test pin or an authority rule (needs a separate non-author approval, GATEAPPROVE1), and flipping a project's isolation mode. The conveyor itself is decided: turning a project's `pipeline-serve` on needs his recorded go; turning it off is allowed only on SERVEON1's rollback condition and is reported to him at once.

## Appendix A: AGENTS.md template for a new project (five lines)

```text
# AGENTS.md
Purpose and users: <two sentences>.   Phase: planning | building (derived by `omp-kit next` once PHASEFACT1 lands; until then delete this half-line and treat a project as planning only when it has a `PLAN_<mission>.md` that is not admitted).
Approved by: <Joshua's own words and the date, or PENDING: then file no beads>.
Hard constraints: <list>.   Isolation: see .omp/isolation.toml (ovnfs | shared).
Where the plan lives: PLAN_<mission>.md.   Tracker: br (beads).   Method: `omp-kit quickstart`.
```
The template stays this short on purpose: every session in the project reads `AGENTS.md` before it does any work, so it carries facts and a pointer, and no instruction. The rules an agent follows (use your judgment inside the plan, never close your own bead, never narrow scope, never move a bead's status by hand) are in "Who you are" above, read on demand, and the tools enforce them: `verify` refuses a self-close, `land` moves the bead, DESCOPE1 refuses a dropped box. The method line names the command and not `docs/ship.md`, which a stranger's repository does not contain: `omp-kit quickstart` exists today and names the ship doc once QUICKSTART1 lands, and `omp-kit robot-docs ship` (new: DOCSHIPKG1) prints it from any directory. The text audit agrees with the size (ompkit-lutir: a full-text condition used about twice the tokens of a domain-only one for the same score, and the repo `AGENTS.md` is being shrunk), so the template does not grow.

## Appendix B: The three scored numbers (and the one count that must reach zero)

Releases installed per 24 h (0 or 1: a stable release is cut at most once per UTC day, so read it as "current or not"): `omp-kit beads stage --all --since 1d --funnel`. Disk free >= 14%: `sbh check`. Independently verified closes per day: `omp-kit pipeline stats --result-root "$LEDGERS" --json` (`--result-root` takes the ledger directory itself, the same value as `--result-dir` elsewhere: over a parent directory it reads "no role attempts"; counts verifier PASS only; author closes do not count; new producer: STAGEBRIEF1). The number to watch is `used`, not `closed`. The count that must reach zero is break-glass lands per week: `omp-kit pipeline digest --result-dir "$LEDGERS" --json` (`break_glass`; from release 0.2.170: LANDSTATUS1).

