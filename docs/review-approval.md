---
status: current
---

# Review approval: binding the acceptance to the change

`omp-kit review approve` records the reviewer's approval in the kit state dir, bound to the bead's
acceptance digest and the export's change identity. `omp-kit verify` recomputes both at the close
(AUTHORVERIFY1, `ompkit-az30ri`).

```
omp-kit review approve BEAD --export SHA [--project PATH] [--actor NAME] [--approve-classes LIST]
```

- `--export SHA` — the reviewed commit; a full object name that `git` can read in `--project`.
- `--project PATH` — the tracker and repository the export resolves in (default: current directory).
- `--actor NAME` — the reviewer's seat; must differ from the bead's assignee (an author never
  approves their own change: `APPROVAL_BY_AUTHOR`).
- `--approve-classes LIST` — comma-separated classes the reviewer approved: `test`, `oracle`, `gate`,
  `authority`. Every class the export's changed paths detect must be listed (`GATE_APPROVAL_REQUIRED`
  otherwise); naming an undetected class is refused so the record never over-claims.

Each approval lands twice: once under the per-export file (`<state>/approval/<bead>.<export-sha>.json`)
and once under the legacy per-ticket file (`<state>/approval/<bead>.json`), which always holds the
latest. Two approvals on one ticket stay valid side by side instead of the second deleting the first.
Every record carries the export sha, its tree sha, the sha256 of `git diff-tree --root -p <export>`
(the same bytes `land --approved-diff` names), the acceptance digest over the parsed boxes, the
approved classes, the reviewer and the time. Text mode prints the `--approved-diff <patch_sha256>`
value for the land step. Verify's close, the non-author replay route and any other approval reader
take the exact-export record first and fall back to the legacy latest, so records written before the
per-export file existed keep binding; a DONE line naming one full sha routes to that export's exact
record, anything else reads the latest.

## What verify refuses at the close

No close is admitted without a record: `--actor` and a verifier label are strings any caller can
type, so the record is the boundary and the caller's name never decides a refusal.

| Refusal | When |
|---|---|
| `APPROVAL_MISSING` | there is no approval record for the bead, or it is unreadable; the remedy names this command |
| `APPROVAL_BY_AUTHOR` | the record names the bead's assignee as its reviewer |
| `ACCEPTANCE_CHANGED_SINCE_APPROVAL` | the boxes differ from the approved digest; ticking a checkbox never changes it, editing one box does; untagged checklist lines are not boxes and are not part of the digest |
| `APPROVAL_BINDS_OTHER_DIFF` | the export's tree and patch digest both differ from the approved change (a tree-identical re-parent is admitted) |
| `GATE_APPROVAL_REQUIRED` | the export changes a test, oracle, gate or authority file the record does not cover |

Classes are detected from repo-relative changed paths. `test`: `tests/` and `*.test.*`/`*.spec.*`.
`oracle`: `scripts/` oracle, golden, fixture, replay, plant-parent, ratchet and baseline files.
`gate`: gate scripts and the close-gate code itself — `src/preflight.ts`, `src/verify.ts`,
`src/land.ts`, `src/land-close.ts`, `src/approval-binding.ts`,
`src/approval-command.ts`, `src/self-replay-receipt.ts`, `src/cli.ts`, `src/commands.ts`.
`authority`: `extensions/`, `rules/`, `.omp/`, `.github/workflows/`, `.beads/`.

`[v]` judgement boxes and `[live]`/`[after]` readbacks still require a non-author, and a background
verifier's own label is the closer's identity (a label equal to the assignee refuses `LABEL_IS_AUTHOR`).

## Closing after land

After `land` publishes an exact commit, the kit runs verify at that published sha and closes the bead
the commit's `Bead:` trailer names; a refused close reports `published but not closed: <code>` and
leaves the bead where verify left it. The repo is the canonical source named by an ovnfs checkout's
`ovnfs.source`, not the checkout. A pipeline land (`OMP_KIT_PIPELINE_LAND=1`) moves its own bead and
is skipped.
