---
status: current
---

# Fleet routing configuration

Fleet Watch's scheduled service and seat nudging are retired. Native goal
continuation and Agent Mail wakes handle continuation; registering a project
does not start a monitor. `service install fleet-watch` is no longer supported.

## Configuration retained for admission

`~/.config/omp-kit/fleet-watch.json` (or `OMP_KIT_FLEET_WATCH_CONFIG`) remains
operator data. Do not remove it: bead-creation admission resolves each repo's
`coordinatorSession` and `coordinatorPane` from `sessions[]`.

```json
{
  "sessions": [
    {
      "session": "feature-workers",
      "coordinatorSession": "feature-workers",
      "coordinatorPane": "tern:123",
      "repo": "<absolute-repository-path>",
      "workerPanes": ["tern:124"]
    }
  ]
}
```

`project add` keeps writing this entry and the created pane ids, alongside the
roster and repo opt-in, and proves initial goal delivery. It does not install a
watcher. Other consumers use this file's `skillMine`, `ccCompress`, `ccRetain`,
`gateRationalize` and `respawnSeat` settings. Existing
milestone, pause, mission and registered-tracker metadata remains readable.
There is no pull/preassignment or queued-steering submission path in Fleet Watch.

## Command Center retention

To enable the daily `cc-retain` job, configure `ccRetain` with a working directory and argv.
Use absolute paths for your Python executable and the repository that owns the retention script:

```json
{
  "ccRetain": {
    "cwd": "/path/to/tracker-repo",
    "argv": ["/usr/bin/python3", "-B", "/path/to/tracker-repo/scripts/cc/ccretain.py", "--apply", "--compact"]
  }
}
```

Install it with `omp-kit service install cc-retain --apply --yes`. The job refuses to render
without `ccRetain`. Keep `--compact-full` out of this argv: full compaction is a separate
operator action, not part of the daily job.

## Seat wake health

`omp-kit project status SESSION --json` reports the last wake outcome and its
`ts` timestamp for each resolved seat agent name, under `seats[].wake`.
The ledger is `mail-wake.jsonl` in the resolved kit state root
(`$XDG_STATE_HOME/omp-kit`, default `~/.local/state/omp-kit`). A seat with no
record has `outcome: "no wake recorded"` and `at: null`. A wake receipt is not
proof that a seat completed work; live seat identity, goal and activity remain
separate status fields.

## Retained, unscheduled maintenance code

The internal `runFleetWatchOnce` entrypoint remains for the git index-lock
reaping and its test, not as an installable job. ompkit-1ra0d.123 DEADTICK1
deleted the tick's busy-tracker recovery, quarantine retention and
stranded-work audit routing: they were called only from that tick and
nothing schedules them. These functions are not a replacement polling
service. Reaping keeps its existing liveness and admission gates.
Stranded-work visibility remains on demand via `omp-kit doctor --scope work`
(`--stranded-only`); native tracker recovery remains via `br doctor`.

## iMessage bridge routing

`omp-kit imessage poll` relays Joshua's handle into the lead seat from the
`imessage`object: `handle`, `seat` and `pane`, with `OMP_KIT_IMESSAGE_HANDLE`
(_SEAT`, `_PANE`) overrides. Two optional keys route a Tern seat: `cwd` is
the seat's working directory for the native seat write and `project` is its
Agent Mail project for `resolve-pane` (overrides `OMP_KIT_IMESSAGE_CWD`,
`OMP_KIT_IMESSAGE_PROJECT`; both must be absolute paths). A
`pane: "tern:<id>"` delivers through the native seat write (`tern send
<block> paste` + `keys Enter`, proven from the seat session file) with
`project` as the identity project; any other pane is refused with zero
sends (the tmux send is retired). A first poll with no
cursor file starts at the current newest row and delivers nothing: only rows
arriving after the bridge starts reach the seat. History arrives
newest-first; rows before the cursor are the new arrivals and deliver
oldest-first. A dispatched native steer whose proof is still pending at the
seat's next turn boundary (`PROOF_TIMEOUT` / `GOAL_NOT_ADOPTED`) is recorded
as `QUEUED` and advances the cursor, so the next tick never re-steers it;
any other failure keeps the cursor for retry. In self-chat mode each typed
message delivers once: the received echo (same text within 2 s, opposite
is_from_me) is suppressed, and the reply-loop guard covers both copies of a
reply.
