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

For a configured fleet project, `project add` keeps writing this entry and the
created pane ids, alongside the roster and repo opt-in, and proves initial goal
delivery. With no turn-on configuration it onboards a standalone project: it
writes only the repo opt-in (`.omp/fleet.json`) and its receipt, leaving this
file and the roster untouched. It does not install a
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

`seats[].goal` reports the seat's live kit-seat record
(`<seat state dir>/records/<sha256(realpath(session file))[:16]>.json`; the seat
state dir is `KIT_SEAT_STATE_DIR` or `~/.local/state/omp-kit/seat`): `status` is
`active`, `paused` or `none`, `updated_at` is the record's timestamp (null when
none), and `path` names the record file read or searched. A seat with no record
reports `status: "none"` with the searched path, never silence and never active.
Each session `goal` summarizes its seats and the `--all` output carries the `goal`
counts and `everySeatActive`.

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
`imessage` object: `handle`, `seat` and `pane`, with `OMP_KIT_IMESSAGE_HANDLE`
(`_SEAT`, `_PANE`) overrides. Use `pane: "tern:<id>"` for a lead seat with
`kit-seat` loaded. The optional absolute `cwd` (`OMP_KIT_IMESSAGE_CWD`)
restricts delivery to that working directory. The bridge no longer uses
`project` or `OMP_KIT_IMESSAGE_PROJECT` to resolve an identity.

The bridge submits one request to the seat's inbox and waits for its receipt;
it never types into the composer. A missing, stale or wrong-directory seat
record returns `NO_SEAT`, and tmux targets still return `TMUX_SEND_DISABLED`.
The cursor advances as each request is published. A refused message remains
eligible for retry, but the next poll does not resubmit earlier messages
from the batch. A published request with unproved delivery is recorded as
`QUEUED` with its request ID, not as delivered.
An enforced fleet liveset can identify the target by pane address or by the
agent name published for that native session. If the project has an agent
rule and the seat's identity is not current, the bridge refuses without
consuming the message. A pane-only policy does not require an agent name.

A first poll with no cursor starts at the current newest row and delivers
nothing. Later polls relay new arrivals oldest-first. In self-chat mode the
received echo (same text within 2 s, opposite `is_from_me`) is suppressed,
and the reply-loop guard covers both copies of a reply.
