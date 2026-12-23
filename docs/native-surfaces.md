---
status: current
---

# Native surfaces inventory (NATIVEMODES1 ompkit-df90aq)

Every kit path that types text into a seat pane or composer, mapped to its
native omp surface with an ADOPT, EXTEND or BUILD verdict and the reason.
Native references are omp 0.2.220 era (`ctx.sessionModes` with `getState()`
and `set()` for plan, vibe, goal and loop; RPC `goal create|resume|pause|drop`;
`/plan-review` overlay; `/review`, `/advisor`, `/handoff`, `/btw`,
`/autoresearch`).

## 1. Goal arming — EXTEND

Today: `director-loop-objective@vNN` / `peer-chief-loop-objective@vNN`
templates are delivered by typing into the seat's pane (chief pane arming run
2026-12-18: FoggyTower `AMBIGUOUS` then `REFUSED_COMPOSER_DRAFT`,
CrimsonHorizon `NOT_DELIVERED`, FoggyValley `REFUSED_PULL_SOURCE`,
AmberHeron `REFUSED_NO_SUCH_PROMPT`, plus one SkillGrowth seat left dead in a
bare shell after a garbled replay).

Native: `sessionModes.set({ mode: "goal", action: "enter" | "resume",
objective, tokenBudget })`, returning a typed result (`ok`, `changed`,
`state`, or the refusal code `busy` / `conflict` / `disabled` /
`invalid_request`). Goal mode continues itself: each terminal `agent_end`
queues a hidden goal-continuation turn while the goal stays active.

Verdict: EXTEND. Keep the kit's prompt templates, objectives and refusal
checks; replace only the delivery transport with `armSeatGoal` in
`extensions/kit-session-modes.ts`, which calls `sessionModes.set()` and
records the typed result. A seat with a draft in its composer is armed
without touching the draft. Pane replay stays only as a labelled fallback
for a seat with no live omp session (the bare-shell case, where the fix is
a respawn per SEATDOWN1).

## 2. Idle nudge — ADOPT

Today: `extensions/kit-goal-keepalive.ts` (IDLEWAKE1 heartbeat,
GOALPARK1 continuation) wakes an idle active-goal seat with a queued
follow-up when a turn ends with no tool use.

Native: goal mode's own continuation (`goal.continuationModes`) already
re-prompts after each turn until the goal pauses, drops, or its limit is
reached; loop mode (`{ mode: "loop", action: "enter", prompt, limit,
condition }`) repeats a prompt after each turn until a `condition` command
or `limit` stops it.

Verdict: ADOPT. The keepalive's heartbeat text and exactly-once latch stay
as the seat-side guard, but the wake travels on the native continuation /
loop surface rather than a hand-rolled timer where the native surface
covers it. No new transport is built for this path.

## 3. Parked-seat wake — ADOPT

Today: `extensions/kit-inbox-wake.ts` / `kit-mail-wake.ts` wake a parked
seat on Board or inbox mail with a queued follow-up.

Native: a parked seat is a goal in `pause`; `sessionModes.set({ mode:
"goal", action: "resume" })` (or RPC `goal resume`) restarts it, and loop
mode's `condition` command can watch for the arrival the wake polls for.

Verdict: ADOPT. Keep the kit's cursor, dedupe and routing policy; deliver
the wake through goal `resume` / loop `condition` instead of typing the
wake line into the pane. Mail polling stays kit-owned until a native mail
event source exists.

## 4. Self-restart resume — EXTEND

Today: the fleet self-restart helper plus the RESTARTIDLE1 wake hold resume
a seat after a restart from its stored cursor, re-arming only previously
active goals (NATIVESESSION1 snapshot intent).

Native: `sessionModes.getState()` reports the live mode, and goal `resume`
re-arms a held goal id; RPC sessions opt into continuation with
`goal.continuationModes` containing `"rpc"`.

Verdict: EXTEND. Keep the kit's snapshot-intent and hold logic; swap the
re-arm step onto `getState()` + goal `resume` so the resumed goal is a
native mode fact, not a replayed keystroke. The sentinel and hold files
stay until a native restart event replaces them.

## 5. Upgrade notice — ADOPT

Today: `extensions/kit-upgrade-notice.ts` (AUTOUPGRADE1, UPGRADENOTES1,
NOTICEGATESLICE1) tells a seat a newer installed release exists and how to
restart into it.

Native: the notice is content, not transport — goal continuation and loop
already give the seat a next turn to read it on; no mode change carries
version information itself.

Verdict: ADOPT. Keep the notice body, changelog bullets and profile-path
logic exactly as they are; deliver through the existing native turn
(continuation / loop follow-up) instead of building a mode for it.

## Decision log

- EXTEND goal arming and self-restart resume: kit policy stays, transport
  moves to `sessionModes`.
- ADOPT idle nudge, parked-seat wake and upgrade notice onto goal
  continuation, loop, resume and the existing follow-up turn.
- BUILD nothing in this bead: no new native surface is proposed. The one
  BUILD-shaped gap (a native mail event to retire inbox polling) is noted
  here and left for a future bead with its own measurements.
