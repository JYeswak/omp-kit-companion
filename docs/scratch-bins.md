---
status: current
---

# Scratch bins

Every scratch directory has an owner and, when its work ends, a destination. The destination is a *bin*. The kit stops treating the reaper as the way scratch gets cleaned up: the owner disposes of its own directory, and a reap is an emergency whose report names what failed to bin it.

## The four bins

| Bin | Where the content goes | Reference needed |
|---|---|---|
| `throwaway` | Deleted. Nothing in it is worth keeping. | none |
| `evidence` | Committed under the owner's repository (for example `docs/evidence/`) or written on a bead, then the directory goes. | `file:PATH` tracked by git in the owner's repo, or `bead:ID` that `br show` finds |
| `promote` | Committed to the repository that owns it: anything that is run again or instructs an agent. | same as `evidence` |
| `hold` | Kept, for a named bead, until an expiry no later than 14 days after the directory was made. | `bead=` and `expires=` in the owner record |

There is no `archive` bin: an off-machine copy is an open-ended hold under another name. Durability comes from the push.

## Declaring the bin when the directory is made

`.owner` accepts four optional keys, `bin`, `purpose`, `bead` and `expires`. A record without `bin` is *unbinned*: it still parses and is counted, never refused.

```
pid=84331
label=probe
repo=/Users/me/Developer/project
created=2026-10-18T17:32:44Z
bin=hold
purpose=cc7b-probe
bead=ompkit-fp72.120.16.11.1
expires=2026-10-25
```

- `purpose` is one token, at most 40 characters.
- `bead` is a bead id.
- `expires` is a date or a UTC date-time (`2026-10-25`, `2026-10-25T10:00:00Z`) and is allowed only on a hold.
- A hold needs both `bead` and `expires`, and `expires` must fall after `created` and no later than 14 days after it. A record that breaks any of this is malformed, which the reaper treats as unowned.

A hold outlives its dead owner until it expires, and shows as `LIVE held-by-bead` in `omp-kit scratch plan`. Once it expires it shows as `SKIP hold-expired-unbinned`, is flagged, and is never reaped: only a renewal on the bead can extend it.

## Scratch roots

`scratch new`, `release`, `use`, `unuse` and `plan` share the same root set. By default it includes existing `~/Developer/*/var/agent-tmp` roots, roots for repositories named by the fleet-watch configuration, registered repository roots, the fleet-test root, and `omp-*` directories under `TMPDIR` or `/tmp`. `OMP_KIT_SCRATCH_ROOTS` replaces that default set; it is a path-delimited list, not an additive root.

A registered root is a git repository's own `var/agent-tmp` (PRINTDIRCAP1). Suppose `scratch new` runs from the top of a git repository that already holds `var/agent-tmp` and whose root the default set does not name, such as `~/.claude`. It records that root under `$XDG_STATE_HOME/omp-kit/scratch-roots` (default `~/.local/state/omp-kit/scratch-roots`). From then on, release and the reaper find the root from any working directory. A repository opts in by holding `var/agent-tmp`; one without it is refused. Only the repository the caller runs inside is recorded. A recorded root whose repository, `var` or `var/agent-tmp` is gone or has become a symlink no longer counts. Nothing is recorded while `OMP_KIT_SCRATCH_ROOTS` is set.

`scratch new` creates a task directory only when its `<repo>/var/agent-tmp` root is discoverable by `scratch release`. If it is not, the command returns `SCRATCH_NEW_REFUSED` with `scratch-root-unrecognized` and the root to add to the complete `OMP_KIT_SCRATCH_ROOTS` list. It creates no task directory or `.owner`, and removes any empty `var/agent-tmp` or `var` it made for the refused root. If recording the root fails, it returns `scratch-root-register-failed` and creates nothing. Use the same root configuration for creation and later release, or run from a registered root. `scratch plan --json` reports the active roots and their sources.

### Setting TMPDIR

Set TMPDIR fail-closed and keep the release capability (PRINTDIRCAP1). Capture `--json` in a variable, then read each field with `jq -e`, so a refusal fails the assignment instead of becoming the path `null`; a refused create prints its JSON reason on stderr. Keep each assignment apart from the export, because `export`'s own status is 0. Keep `CAP` unexported and unprinted:

```
S=$(omp-kit scratch new --label X --json) || { printf '%s\n' "$S" >&2; exit 1; }; TMPDIR=$(printf '%s' "$S" | jq -er .data.dir) || exit 1; CAP=$(printf '%s' "$S" | jq -er .data.capability) || exit 1; export TMPDIR
# ... work under $TMPDIR ...
omp-kit scratch release "$TMPDIR" --capability "$CAP" --bin throwaway --now
```

Another session without that capability is refused `caller-not-owner`. Never pipe `--json` through `jq -r .data.dir`: a refusal becomes the path `null`.

`omp-kit scratch new --label X --print-dir` follows mktemp's contract (SCRATCHNULL1): it prints only the absolute owned dir and exits 0, or prints nothing on stdout, the reason on stderr, and exits nonzero. It prints no release capability, so only the creating seat incarnation (AGENT_NAME plus its held omp session lease) can release the dir. A dir made with it outside a seat can be released by nobody and waits for the reaper. `--print-dir` and `--json` are exclusive.

## Exporting a commit

`omp-kit scratch new --label probe --export COMMIT --json` keeps ownership metadata
in `data.dir` and extracts the commit into `data.exportDir`, a new `src/` child.
Use `data.dir` for TMPDIR and release; build and test in `data.exportDir`.
An archive's `.owner` is ordinary source content inside that child, never the
managed root's owner record. An existing export child is refused, not overwritten.
Export failures still return the owned root and its capability for cleanup.

For manual extraction, create a child below the owned root and target that child,
not the root. Same-user tools such as raw `tar -x` can overwrite a root `.owner`;
the CLI cannot prevent arbitrary external filesystem writes.


## Disposing of a directory

```
omp-kit scratch release DIR --bin throwaway --now
omp-kit scratch release DIR --bin evidence --ref file:docs/evidence/receipts/run.outputs.txt --now
omp-kit scratch release DIR --bin promote  --ref file:scripts/probe.ts --now
omp-kit scratch release DIR --bin evidence --ref file:docs/evidence/retained-run --now
```

The release is the owner's act. The caller must hold one of these:

- the seat that holds the recorded session (agent and omp session id), from the incarnation that made the dir while that incarnation lives (see "One seat, several incarnations" below);
- the capability that `scratch new` returned for the directory;
- the owner process itself, or a child of it.

The release marker records the bin and the reference next to the owner text, device and inode it already pins.

For evidence and promote, `file:PATH` must point to a complete materialized copy
in the owner's repository, committed and pushed. One regular file is enough
only if it is the entire scratch payload; otherwise retain the complete tree.
Owner, release and user records are not part of the payload. The verifier
compares bytes, relative paths, symlink text and Git executable mode. Links
must resolve inside the verified copy. A copy in another ovnfs checkout
is not retained. Git tracking metadata corroborates the local publication
record but does not replace the actual retained bytes or query the remote.
Both immediate retirement and the reaper recheck the copy. Missing or
incomplete data leaves the source intact.

`--now` retires the directory in the same turn, which is how a finished task disposes of its scratch (SCRATCHRETIRE1): a throwaway at once, evidence and promote only after their reference has been verified. It rechecks what the reaper's final delete checks: the same device and inode, the unchanged owner text, the owner inside the scratch root, and no open file. When any recheck fails, the directory and its marker stay, the command exits `SCRATCH_RELEASE_HELD` with the reason (`now-held-open-fds`, `now-held-lsof-unavailable`, `now-held-owner-changed`, ...), and the directory remains yours to retire: clear the cause and run the same release with `--now` again. The reaper is only a backstop. Without `--now` the release only marks the directory.

A directory released earlier is retired by a later `--bin X --now` from its owner (RELNOW2, ompkit-fp72.120.16.216):

- Released earlier with the same bin and reference: it is retired.
- Released earlier without a bin: the marker takes the bin (and its verified reference), then the directory is retired through the same rechecks.
- If the recorded evidence or promote reference no longer proves retention, the owner can provide a complete verified `file:PATH` under the same bin. Valid or uncheckable existing references and conflicting bins remain held.
- The directory no longer exists: the release is refused `directory-gone`.

A release without `--bin` cannot take `--now` and cannot replace a declared evidence, promote or hold bin.

### One seat, several incarnations

The lead's background `task` agents run inside the lead's omp process. They share its agent name, its session leases and its process ancestry, so the seat alone cannot tell them apart (SCRATCHSIBLING1, ompkit-fp72.120.16.214). omp gives every tool shell its own session id as `PI_SESSION_ID`; eval kernels get only `PI_SESSION_FILE`, whose header carries the id. That session's lease in `~/.omp/run/session-owners/<id>.lock` is held while the agent runs.

- `scratch new` records the creator's own session as `creator_session`. When the lead's main session made the dir, it equals `session`.
- `scratch mine` and `scratch gate` list such a dir only to its creator. The seat's main session also sees it once the creator's lease is no longer held by the seat's process, so a finished agent's leftovers stay owed.
- A caller whose environment is not the calling agent's names that agent with `scratch mine|gate --session ID`; the guard extensions do this from the seat's omp process. The flag overrides `PI_SESSION_ID` for attribution only, a malformed id is refused `SCRATCH_SESSION_INVALID`, and release never reads it.
- A seat release of a dir made by another incarnation whose lease is held, or cannot be proven free, is refused with `SCRATCH_RELEASE_SIBLING_LIVE`. The creator releases it, or the creator's `--capability` does.
- Once the creator's lease is free, the seat releases the dir as before.
- A dir with no `creator_session` keeps plain seat authority unchanged. Such a dir was made before the key existed, or by a caller whose environment named no session.
- `.users` registrations and the open-file rechecks apply exactly as before.

### The release capability

`omp-kit scratch new --label X --json` returns `data.capability`. This is a random 256-bit token (64 hex characters). The kit returns it once, in that result (text mode prints the same fields), and never writes the token to disk. `.owner` keeps only its sha256, as `capability_sha256`.

Pass the token to a release from any later process:

```
omp-kit scratch release DIR --bin throwaway --now --capability TOKEN
OMP_KIT_SCRATCH_CAPABILITY=TOKEN omp-kit scratch release DIR --bin throwaway --now
```

- The flag wins over the environment variable.
- The token authorizes the release whatever the caller's seat or pid. This covers a dir made by a short-lived `scratch new` subprocess from an eval kernel or tool shell with no `AGENT_NAME`, whose recorded pid is gone by release time.
- The comparison is constant-time over the digests.
- A wrong or missing token, with no seat match, is refused with `SCRATCH_RELEASE_REFUSED: caller-not-owner`. The detail says whether no token was presented or the token did not match, and the remediation names `--capability`.
- A dir whose record has no `capability_sha256` (made before the capability existed) is released exactly as before.

### An owner marker clobbered by extraction

An empty `.owner` is diagnosed by `scratch plan --json` and by release refusal
details as a possible archive-extraction clobber. Once its stored capability hash
is gone, the token alone cannot authenticate the directory; the kit does not
invent replacement ownership. For a finished directory, use the existing
operator-confirmed recovery:

```sh
omp-kit scratch release DIR --legacy-owner --reason 'archive extraction clobbered .owner' --yes
omp-kit scratch plan --json
omp-kit scratch apply --apply --yes --json
```

Do not add `--now` or `--bin`: a legacy release records the original owner bytes
and pins the directory's device and inode, then the reaper quarantines it after
the unchanged-owner and open-file rechecks. An open or unprovable user remains
protected. Direct future extraction into a child directory.


### Registered users

A process can work in a dir (its `TMPDIR`, its item and result files) and still hold no file open at the moment someone releases it. The `lsof` check cannot see such a process. Register it instead:

```
omp-kit scratch use DIR [--pid PID]
omp-kit scratch unuse DIR [--pid PID]
```

- `use` records the process's incarnation (pid and process start, read by kitlib `incarnationSync`) in `DIR/.users`. Without `--pid`, the user is the process that ran `omp-kit`, which is its parent: normally the shell or runner that keeps working in the dir. A runner that launches a separate worker passes the worker's pid.
- `unuse` removes every record of that pid.
- Both rewrite `.users` under a kitlib private lock with an atomic replace. Each rewrite also prunes records that probe dead, reused or zombie.
- `use` and `unuse` refuse a dir that is not directly inside a scratch root (`outside-scratch-root`).
- Every deleter and mover (`release --now`, `apply`'s quarantine moves and deletes, quarantine expiry) holds that same lock across its user check and its delete or move. A `use` therefore lands either before (the deleter sees the user and keeps the dir) or after (the dir is gone and `use` refuses). A deleter that finds the lock held keeps the dir: `release --now` reports `now-held-users-lock-busy`, `apply` skips with `users-lock-busy`.
- `.users` is not content: it is left out of the transfer digest and of the byte-identical-copy set, like `.owner` and the release marker.
- While any record probes `live`, `release --now` refuses with `USER_LIVE`. The refusal names the pid, its start and its state, and says that the user must finish or run `scratch unuse`. Nothing is marked or deleted.
- `scratch apply` keeps such a dir as `LIVE user-live`, whether it was released or not. It rechecks the users again before every quarantine move, and quarantine expiry rechecks them before every delete.
- A record that probes `unknown` blocks too, because unknown never means dead. A `.users` file that is unreadable or malformed also blocks, with state `unknown`.
- Records that probe dead, reused (same pid, different start) or zombie don't block.
- Registration is liveness evidence only. It grants no authority: who may release stays the seat, the capability and the owning process.

## A reap is a gap report

`omp-kit scratch apply` (and the scheduled scratch-reaper) is the emergency path. Every dir it reaps or quarantines that its owner did not bin becomes one row, returned as `gapReport` and written to the reap log as a `gap` event:

| Field | Meaning |
|---|---|
| `agent`, `session`, `label` | Who made the dir and what it was called (the name before quarantine). |
| `role` | `chief` when the agent is the chief seat in the fleet-watch seat map; otherwise `UNKNOWN`. Never guessed from the name. |
| `bin` | The bin the owner record named, or `unbinned`. |
| `class` | `never-released` (a seat owner died without releasing), `pid-keyed-owner-never-released` (no agent or session in the owner record), `released-unbinned` (released without `--bin`), `unowned`, `mismatched-owner`. |
| `guard` | The bead whose guard should stop that class, or `NO GUARD: file one` when none exists. |

A dir the owner released into a bin is not a gap. The report also counts gaps per agent and per class, so the next reap names what to fix first. `omp-kit scratch apply --apply --yes --json` prints it as `data.gapReport`.

## What a session still owes

`omp-kit scratch mine` lists the caller's own scratch dirs: those whose owner record names the caller's agent and a session it holds, or whose pid is the caller's exact pid. A live process_start-matching owner is in-use and never owed; pid 1 and ancestor/sibling owners are nobody's. Each row has a state (`unreleased`, `released`, `held`, `hold-expired`) and its bin. `overall` is `FINDINGS` while any dir is owed, otherwise `OK`; the exit code is 0 either way. A dir is owed when it is `unreleased` or its hold has `hold-expired`, except the session's own dir (label `omp`, `bin=throwaway`), which its session releases at the end. Dirs of other owners and unowned dirs never appear. It reads the caller's session leases once per listing, so it runs in seconds over thousands of owner files.

`omp-kit scratch mine --at review|close|session-end` also appends one `flag` row to the reap log (`~/.local/state/omp-kit/scratch-reap-log.jsonl`) when something is owed: the disposal point and each owed dir with its state and bin. Without `--at` it is a pure read.

## The flag at in_review and close

When a session runs `br update ID --status in_review` or `br close ID`, the kit-flywheel-guard extension runs `omp-kit scratch mine --at review` (or `--at close`) and, if dirs are owed, adds a `SCRATCH_OWED` note to that command's context naming up to five of them and the release command. It is advice only: nothing is blocked, and a missing omp-kit, a failed or timed-out run, or an unparseable answer yields no note. It becomes a refusal only after the reap log shows a week of flags with no dir the caller did not own.

## The save refusal at session end

`kit-save-guard` reads `omp-kit scratch mine --json` at `session_stop` and blocks the end while the session holds an undisposed dir, naming up to five labels and the release command; binning a dir restarts the retry budget with the new demand. A missing or failing `omp-kit`, a timeout, or an unparseable answer never blocks: only a positive owed reading demands disposal. Over-budget alone does not block.

## Filing the gaps to their beads

`omp-kit scratch apply` prints `gapFileCommands`: the exact `br comments add` lines that file each guarded gap class to its owning bead. With `--file-gaps` (and `--db PATH`, else `br` auto-discovers or uses `BEADS_DB`) it runs them: one comment per bead listing the dirs no earlier run filed (cut at 15 with a count), then a `gap_filed` row in the reap log so the next run files only the delta. A failed `br` call is reported in `data.gapFiled` and retried next run; classes with no guard are never auto-filed. Without `--file-gaps` nothing is filed.

## The byte budget

Creation declares a byte budget (`budget=<bytes>` in `.owner`, via `createScratch`): absent means unbounded, and zero, negative or non-integer budgets are refused before anything is created. `scratch mine` reports each own dir's live bytes, budget and `overBudget`, with a count; the reap gap report marks reclaimed dirs past their budget. Over-budget is a flag, never a reap reason: the dir is still binned, held or reaped only by the ordinary rules.

### Refusing a write at the writer

`omp-kit scratch budget [--dir DIR] [--bytes N] [--json]` answers one write before it happens, so a single writer is stopped instead of the whole fleet halting when the volume reaches the disk floor.

It measures the reservation's actual bytes in 512-byte blocks (a hard link counts once), refuses `SCRATCH_WRITE_BUDGET_EXCEEDED` when `consumed + requested` would cross that reservation's own budget, then refuses `SCRATCH_POOL_BUDGET_EXCEEDED` when the same write would take the shared physical pool below its floor. The pool is keyed by the APFS container UUID from `diskutil apfs list -plist`, joined through the volume device that `df -P` reports, so two siblings in one container contend for one allowance while a writer on another container is unaffected; a non-APFS filesystem is keyed by its device, never by a path. Admitted bytes are recorded as short-lived grants (120 s) under the private budget lock, so two concurrent admissions cannot both spend the same headroom, and the grant expires so a crashed writer cannot block a pool.

An unreadable tree, an unidentifiable pool, or a reservation the ledger does not name is refused (`SCRATCH_WRITE_BUDGET_UNKNOWN`, `SCRATCH_POOL_BUDGET_UNKNOWN`, `SCRATCH_BUDGET_UNKNOWN_RESERVATION`) rather than admitted blind. Without `--bytes` the verb lists every unreleased reservation with its measured bytes, budget, ratio and over-budget flag. It never releases, quarantines or writes anything except its own grant record.

## The session's own dir

Every omp session in a fleet repo makes `var/agent-tmp/omp.<pid>` and its `.owner` names `bin=throwaway`. When the session that recorded that dir (the agent and omp session id of its first tool call) ends, the fleet-guard extension releases the dir into the throwaway bin; the reaper then deletes it. A subagent's end, or a seat that never recorded an agent and session, releases nothing. A respawn is not an end. The respawn-intent marker is built and owned by `respawn_seat.py` (~/.claude 4bf70a30, the only contract): before the old omp is signalled it writes `respawn-intent.<oldpid>.json` next to handoffs.jsonl (`${XDG_STATE_HOME:-~/.local/state}/omp-kit-orchestration/`), atomically (temp plus rename), shaped `{"pid", "start" (ps lstart of the old pid), "agent", "session", "block", "at" (UTC ISO), "ttl_s": 900, "kind": "respawn"}`; it is removed in a finally once rehome_scratch is done and on every failed or aborted apply path, and dry runs write nothing. The extension skips disposal only when pid and start both match the exiting process and the marker is younger than `ttl_s`. No marker, a stale marker, or a start mismatch (a reused pid) means dispose.

## Scope of what exists today

The owner keys (with byte budget, the release capability's `capability_sha256` and the creating incarnation's `creator_session`), the hold rule, `scratch release --bin/--ref/--capability`, the reap gap report (printed by `scratch apply`),
