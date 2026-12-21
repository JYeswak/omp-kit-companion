# SELFDRIVE1 prompt template contract

The sender is `omp-kit pipeline serve` (one could call it from the existing service; no new daemon). It asks `omp-kit next --role worker --agent <seat> --json` for a project/seat, renders this contract from the returned live facts, and writes one pending next-step envelope for the seat's kit extension `extensions/kit-selfdrive.ts`. The extension delivers **one** next action through OMP's native session API: `agent_end` + `pi.sendMessage({customType:"kit-selfdrive", content:prompt, display:true}, {deliverAs:"nextTurn", triggerTurn:true})` (the `extensions/kit-goal-keepalive.ts` seam plus idle trigger) or `ctx.sessionModes.set({mode:"loop", action:"enter", prompt, limit:1, condition})` followed by a separate prompt send where a bounded loop is selected; `sessionModes.set` alone submits nothing, and idle `sendMessage` without `triggerTurn:true` appends without starting a turn; it never calls `omp-kit send` and never writes a pane, input, or composer. The template is a contract, not a hand-written message: a **required** field not supplied by a trusted live producer is `UNKNOWN` and suppresses the send; an optional adapter may be `UNKNOWN` and is shown as a note.

## 1. Live facts that fill the prompt

`omp-kit next --role worker --agent <seat> --json` (extended by `selfdrive-next`) must return, and `selfdrive-dispatch` must pass through, these live facts:

| Field | Producer / source | Meaning in the prompt |
|---|---|---|
| `seat`, `repo`, `project` | `pipeline serve --selfdrive --seat <name>` (or `--actor`) and `.omp/plan.toml`; **one configured seat per pass, no roster enumeration** | who and where; never inferred from a roster count or private roster file |
| `plan_origin` | `adopted` only when a plan has in-scope rows with **converted evidence** (`external-ref <mission>:<slug>` or legacy-acceptance dry-run) and `.omp/adoption.json` is absent/present; `new`/plan-draft otherwise (a fresh plan with only a seeded row is not adopted); receipt from `omp-kit planning adopt` | adopted plans never enter plan-draft or require KICKOFF/Planning-Review; they emit `plan-adopt-config` when scope/land config or the decision file is missing, otherwise the one-time `plan-adopt` receipt action |
| `adoption` | `<repo>/.omp/adoption.json` (`schema`, plan sha, mission scopes, `legacy_acceptance`, `legacy_rows`, `land`) | one-time adoption receipt; invalid when plan sha/scope/land route changes |
| `mission_scope` | `.omp/plan.toml` `[plan] missions`/`scope_labels` (default `[name]`); matching tracker rows and counts | scopes that bound every action; out-of-mission, legacy-unadmitted and other-scope rows are excluded |
| `land_route` | `<repo>/.omp/plan.toml` `[land] ci_mode`, `land_route`, `decision_path`; repo-local decision file holds `decision_id` | `ci_mode="none"` / `exact-parent-no-ci` never emits `pipeline run`, a generic PR/publish command, or a normal-PR instruction; template source contains no private ids or machine-absolute home paths |
| `stage` | `selfdrive-next` detector from `loop/STAGES.md` 1–10 | exactly one stage, or `UNKNOWN` (suppresses send) |
| `stage_fact` | the file/tracker query/ledger fact that decided the stage, with path/command and timestamp (display only; timestamps are excluded from the digest) | evidence the seat and the sender can both inspect; no agent judgment |
| `plan_path`, `plan_sha256`, `plan_section` | plan file bytes + nearest section/anchor (or kickoff/next-plan path) | the exact plan location the action serves |
| `what_changed` | diff of the previous proven send's stored `fact_values` to the current stable fact values; first send says `initial` | what actually changed since the last prompt to this seat; not a retelling of the plan |
| `next_action` | `omp-kit next`: `{station, why, commands: [string], completion, required_facts, live_box}` — one action only | the single action to take, with its exact command and how completion is observed |
| `live_boxes` | `[live]` acceptance boxes of the chosen bead plus optional `.omp/live.toml` (`target_kind="device"|"simulator"`, `device_target` UUID/build/bundle or `simulator_name`/`simulator_udid`, required artifacts) and availability/owner-decision state; device probe `xcrun devicectl list devices`, simulator probe `xcrun simctl list devices --json` | `devicectl`/`simctl` rc 0 is presence only; completion needs required screenshot/ledger/non-author attestation and owner pick where named; missing target is `WAITING:device`/`WAITING:simulator`, pending owner pick is `WAITING:owner`; a simulator box uses the named simulator, never the physical iPad; no `live.toml` is required when box/target facts name the target |
| `applicable_skills` | `omp-kit next` existing skill-stations output | the skills that apply and why; `none` when empty |
| `facts_digest` | sha256 of canonical JSON of **stable required** facts only: `{stage, plan_origin, mission_scope, plan_sha256, plan_section, land_route, next_action, live_boxes, applicable_skills, stable required stage facts}` — timestamps, ages, optional-adapter values and volatile display fields excluded | dedupe key; changes only when required substrate state or action changes; optional `acks`/`changes`/`scratch`/`pulse`/`sitrep` UNKNOWN never churns the digest |
| `fact_values` | the canonical prior stable required fact values stored in the send ledger | lets the next pass compute concrete `what_changed` deltas |
| `input_freshness` | per fact: producer, `at`, max age, ok/stale, **required** (per stage/action) or **optional** | a stale/UNKNOWN **required** fact makes the pass RED and suppresses the send; optional UNKNOWN is a display note; `acks` (retired Agent Mail) is always optional |
| `worker_action_valid` | `selfdrive-next` validation against live bead readback and git facts | false or stale ladder `why`/counts suppress the action (`action_invalid`); requester-owned in-review beads and out-of-scope/legacy-unadmitted beads are excluded |
| `template_version` | hash of this contract / shipped template | which wording produced the measured outcome |

`what_changed` is computed from the send ledger and live state, never from the previous prompt text. It must name concrete deltas (for example `+1 round file`, `bead <bead-id> moved in_review -> closed`, `stage plan-draft -> in-review`, `plan sha256 changed`, `adoption receipt added`, `land_route recorded`). No same-text fallback.

## 2. Prompt skeleton (shipped with the code, not an ad hoc string)

```text
[OMP-KIT NEXT] seat=<seat> project=<project>
stage=<stage>  plan_origin=<plan_origin>  plan=<plan_path>@<plan_sha256>  digest=<facts_digest>  template=<template_version>
Plan section: <plan_section>
Mission scope: <mission_scope>
Land route: <land_route ci_mode/land_route/decision_path + decision_id from the repo-local file>
What changed since your last prompt: <what_changed>
Input facts: <required stage_fact summary; required=fresh>  Optional: <optional UNKNOWN notes or none>
Live boxes: <device_target/availability/required artifacts/owner-decision state or none>
Skills: <applicable_skills or "none">

Next action (<station>): <why>
Command(s):
<commands, one per line; route-appropriate only>
Done when: <completion observation>

Do this one action; do not start a second action or ask the owner which bead to start.
If a command fails or the plan is missing a needed decision, record the failure on the bead/plan and stop.
```

Rules for rendering:
- One action, one primary command list; no menu, no competing plan.
- No secrets, private decision ids hardcoded in the template, machine-absolute home paths, or client data in the prompt; the public template uses repo-relative paths and env names only. A repo's own `decision_id` is read live from its repo-local `decision_path` and rendered as a fact, never baked into the shipped template.
- Length bound: **non-command prompt body ≤ 1,500 characters / 20 lines**; the `Command(s)` block is carried verbatim and never truncated. If the body is over, compress in order: shorten `stage_fact` to path/command, truncate `what_changed` detail to 300 chars, render `applicable_skills` as names only; if still over, log `TEMPLATE_OVER_BOUND` and split the action at plan time. A long command never suppresses a real stage.
- If `stage`, any required fact, or a required producer is `UNKNOWN`/stale, **do not render or send**; write `SELFDRIVE_INPUT_EXPIRED` with source, age and max age. Optional `acks`/`changes`/`scratch`/`pulse`/`sitrep` UNKNOWN values do not block or suppress.
- **Adopted plans:** when `plan_origin=adopted` and the adoption receipt is absent: if `[plan] missions/scope_labels`, `[land]` or the repo-local `decision_path` file is missing, the one action is `plan-adopt-config` (`omp-kit planning adopt --write-config --missions ... --scope-labels ... --ci-mode ... --land-route ... --decision-path ... --decision-id ...`; values from live/owner facts, no private id in template); otherwise the one action is `plan-adopt` (`omp-kit planning adopt`). Never send `plan-draft`, demand KICKOFF/`Planning-Review` for an adopted plan, or treat a fresh plan with only a seeded in-scope row as adopted. After the receipt, the detector uses converted/admit stages.
- **Mission scope and worker actions:** every action is filtered to `mission_scope`; out-of-scope beads, legacy rows without replayable acceptance, unadmitted beads, and in-review beads assigned to the requester are never offered. `selfdrive-next` binds `--agent <seat>`/`--actor <seat>` where required and suppresses a ladder action whose `why`/counts contradict live facts.
- **Land route:** for `ci_mode="none"`/`land_route="exact-parent-no-ci"`, `next_action` carries the repo-local decision path and the route-appropriate non-author-review → `omp-kit land --exact-parent <sha> --allow-absent-pr-ci <decision_id> --apply --yes` → `omp-kit verify <bead> --export <sha>` handoff, or marks `conveyor_available:false`; never emit `omp-kit pipeline run`, a generic PR step, or a generic `publish` action.
- **Live boxes:** determine `target_kind` (`device` or `simulator`) from the box/`live.toml`; carry the physical UUID/build/bundle for a device or `simulator_name`/`simulator_udid` for a simulator and probe availability with `devicectl`/`simctl` respectively. Never mark a live box done from `rc 0` alone; require the artifact (screenshot, ledger readback, non-author attestation) and owner pick named by the box. A simulator box never requires the physical iPad. If the target is unavailable or an owner pick is pending, emit `WAITING:device`/`WAITING:simulator`/`WAITING:owner` and no impossible action; `WAITING:*` never escalates after 45 minutes.
- **Optional vs required:** the required-fact set is per stage/action; optional adapter UNKNOWN values are displayed as notes only. `building` does not require `acks`, `changes`, `scratch`, `pulse` or `sitrep`.

## 3. Never the same stale message — enforced and measured

- **Key:** `(repo, seat)` in the send ledger (`selfdrive-sends.jsonl`, beside the pipeline result dir, mode 0600). Each record stores `sent_at`, `section`, `stage`, `facts_digest`, `plan_sha256`, `template_version`, `fact_values` (stable required facts for the next delta), `delivery_kind` (`agent_end-nextTurn` or `sessionModes-loop`), `proof_kind` (`native-next-turn` or `session-modes-loop` or `unproven`), `native_refusal` (typed code or null), `send_result`, `expected_observation`, `acted_at`, `outcome`.
- **Rule:** before sending, compare current `facts_digest` with the latest **proven-delivered** record for `(repo, seat)`. If equal: **suppress** (`STALE_SUPPRESSED`), do not publish a pending envelope, and do not rewrite the prompt. `NATIVE_REFUSED:<code>`, `DELIVERY_UNPROVEN` and `SELFDRIVE_INPUT_EXPIRED` do not consume the digest: once the condition clears, the next pass gets one fresh attempt for that digest. `WAITING:device`/`WAITING:owner` also do not consume the digest and do not escalate.
- **Escalation exception:** if the seat has produced no new substrate change 45 minutes (`STALL_ESCALATE_MIN`) after the last proven delivery, deliver exactly one escalation through the same configured seat's native `agent_end`/loop path (`--escalation-target <seat>` if explicitly configured; never infer a director pane or roster). The escalation is exempt from normal equality suppression and has its own digest `sha256(canonical JSON of {escalation:true, stalled_digest, stage, plan_sha256, blocked_fact, last_proven_sent_at})`, recorded as `escalation: true`, `escalation_sent_at`; one per stalled digest. An optional owner-action bead is a tracker issue of `type: task`, labels `mission:<m>, selfdrive-escalation`, created by the existing tracker ingest; a bare Board post is not delivery and does not count. Live-box `WAITING:*` is excluded from this escalation.
- **Measurement:** `duplicate_sends = 0` for any delivered prompt where the previous digest for the same `(repo, seat)` is equal; the sender logs every suppression and escalation. A duplicate send is a test failure and a RED metric.
- **Bound:** one attempt per fresh digest per seat; no resend of an unproven send as if it were delivered — an unproven send is recorded `DELIVERY_UNPROVEN` and handled under §4.

## 4. Delivery is proven, not assumed

- Delivery counts only when the seat's kit extension reports a **typed native receipt**, not `overall:"OK"`, rc 0, or an untyped `sendMessage` call. The extension records `delivery_kind` (`agent_end-nextTurn` or `sessionModes-loop`), `proof_kind` (`native-turn-started` or `session-modes-loop` or `unproven`), and a delivery-evidence digest; `agent_end` + `pi.sendMessage(..., {deliverAs:"nextTurn", triggerTurn:true})` follows the `extensions/kit-goal-keepalive.ts` seam plus the required idle trigger, and `ctx.sessionModes.set({mode:"loop", action:"enter", prompt, limit:1, condition})` returns typed `ok/changed/state` or a refusal (`busy`/`conflict`/`disabled`/`invalid_request`) but submits no prompt, so a separate prompt send follows and proof requires observed `turn_start`/`agent_start` or transcript match. Plain `status:"OK"`, rc 0, and an API `ok` without turn start are never delivery proof.
- `pipeline serve` writes the pending envelope; there is no `omp-kit send` invocation, no `--no-bead-reason` requirement, and no pane or composer write. The extension records `delivery_kind`, `proof_kind`, native refusal code (if any), evidence digest and `fact_values`; if proof is absent: mark `DELIVERY_UNPROVEN`, do not mark the digest delivered, do not count the seat as prompted, retry at most once after a bounded interval (15 min) and then escalate; never claim a delivery worked because a tool exited 0.
- A delivery to a seat with an active goal must not create a second competing action; use the native mode/agent_end surface and never write the composer.

## 5. A person's draft is protected

- **No pane or composer write:** SELFDRIVE never calls `omp-kit send`, `sendUserMessage`, pane input/paste, `SIGINT`, or a composer read/write. OMP's native `agent_end`/`sessionModes` surface does not target the composer, so a draft-bearing composer is untouched by construction; tests assert the draft is byte-identical and no pane/composer API was called.
- **Native refusal:** a typed refusal (`busy`/`conflict`/`disabled`/`invalid_request`) is recorded as `NATIVE_REFUSED:<code>` and `DELIVERY_UNPROVEN`; it does not consume the digest; when the native state clears, the next pass re-arms exactly one attempt. No SIGINT, kill, overwrite or clear.
- `DRAFTGUARD1` remains a named deferred residual for other pane senders only; SELFDRIVE ships no composer probe and no pane sender.

## 6. Learning loop: did the seat act?

- Every sent action carries `expected_observation`: a substrate predicate with a bounded check window — for example `bead <id> status leaves open/in_progress within 30 min`, `new file <reviews>/round*<n>* within 45 min`, `ledger state advances within 15 min`, `artifact exists with required fields within 15 min`.
- On each later `pipeline serve` pass (or a bounded timer owned by the same pass), evaluate the predicate from the tracker/ledger/files, never from the seat's reply:
  - `acted` / `advanced`: record `acted_at`, `outcome`, elapsed minutes and the new stage;
  - `waiting`: device/owner decision pending (`WAITING:device`/`WAITING:owner`) — record, suppress the same digest, no `no_action`, no escalation; re-arm when the device returns or the owner records the pick;
  - `no_action`: the deadline passed with no substrate change; record `no_action`, suppress the same digest and escalate per §3; increment `prompt_ineffective` for `(stage, template_version)`.
- Feed back: `selfdrive-dispatch` returns counts in the `omp-kit pipeline serve --once --json` result and they are computable from `selfdrive-sends.jsonl` (sent, delivered, proven, suppressed, unproven, native-refused, waiting, action_invalid, acted_within_15m/45m, no_action, by stage and template_version); no new `next metrics` verb is required. A stage/seat where `no_action` recurs is a planning/template finding (amend the action or template; file the lesson/deposit via `DEPOSIT1` `ompkit-0k17f`; retire a prompt rule that changes no outcome). The learning ledger is the send ledger; no second collector.
- Baseline: 0 effective sends in 25 days (`parked-wakes.json` last 2026-11-23). Success is a cumulative count of proven fresh prompts that produce an `acted`/`advanced` substrate change, and zero duplicate sends.

## 7. Adopted-plan, mission-scope, land-route and live-box fixtures

`selfdrive-next`, `selfdrive-adopt` and `selfdrive-dispatch` ship fixtures for: (a) adopted plan with converted mission rows and no KICKOFF/Planning-Review → deterministic `plan-adopt` (or `plan-adopt-config` when `[plan] missions/scope_labels`, `[land]` or the repo-local decision file is missing), never UNKNOWN/no-send and never for a fresh plan with only a seeded non-converted row; (b) `ci_mode="none"` CFS repo → no generic PR/publish/pipeline-land command; (c) live-box missing device/simulator or rc 0 without screenshot/ledger → not done, `WAITING:device`/`WAITING:simulator`, no escalation churn, and a named simulator box is satisfied by `xcrun simctl` target without the physical iPad; (d) required action with optional `acks`/`changes`/`scratch` UNKNOWN → still sends; (e) out-of-mission/legacy-unadmitted beads → not selected; (f) requester-owned in-review bead → not offered as grade action; plus the existing stage matrix, digest, proof, draft and outcome fixtures. Template source carries no private decision ids; the repo-local decision file supplies `decision_id`.
