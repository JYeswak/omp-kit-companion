---
status: current
---

# next

```sh
omp-kit next --role worker --repo PATH --agent NAME --json
omp-kit next --role director --repo PATH --json
omp-kit next --role worker --repo PATH --json --full-facts
```

Read-only guidance, not an executor. `--role` is required (`worker` or `director`); repository defaults to the working directory and agent to `AGENT_NAME`. Never claims, sends, acknowledges, reclaims or closes work. Recommended commands are strings for inspection; none runs automatically.

Worker order: broken blocks DAG / blocked without an open blocks fix; held in-progress work; another seat's review; own rework; BV-ranked native-ready pick; top blocked research. Publish, pending acknowledgements and scratch inspection follow. One candidate per station keeps the human view short. A claim recommendation first asks for fresh native readiness and bead inspection; it is not claim authorization.

When no station is actionable, the ready adapter is `KNOWN` with an empty list and no claimable admitted rows remain, the next action is `sweep` (`NEXT sweep:`): a read-only cleanup recommendation with `omp-kit doctor --scope work --json`, the mode-aware sweep (`omp-kit checkouts plan --json` in the default/`ovnfs` mode; `omp-kit reservations --json` and `omp-kit drain stale-claims --project . --json` in `shared` mode, read from `OMP_KIT_ISOLATION` by `isolationMode(env)`), `omp-kit planning score --repo . --json`, `omp-kit doctor --scope dicklesworthstone --json`, `omp-kit tools update ovnfs --plan --json` (V28: `ovnfs` is the only tool the updater manages) and `omp-kit doctor --scope isolation --json`. An `UNKNOWN` ready queue is not empty and never becomes `sweep`.

Director consumes producer fields for blocked-without-fix, stale in-progress, idle workers with ready supply, and review count/oldest age. Stale work still requires checking for a live holder before reclaiming. The hourly REPORT obligation is labeled with UNKNOWN last-delivery evidence; it does not assert that a report was delivered or missed.

JSON uses the standard envelope. On exit 0 `data` carries `actions` (at most one), `facts`, `adapters`, `applicable_skills` and the typed stage fields; envelope `commands` equals `next_action.commands`. On exit 3 (incomplete or truncated producer read) `data` carries `overall: "UNKNOWN"`, `stage: "UNKNOWN"`, the named `stage_fact` and adapters, `facts`, and `adapters`; `actions` is omitted, `next_action` is `null`, and `commands` is empty. Each action contains `station`, a source-bearing `why`, and shell-quoted command strings. Human output puts NEXT first, then one line per remaining action and applicable skill.

Facts carry `status`, `source`, and `value`. By default, each known value is a summary: `count`, up to ten `ids`, and `ids_omitted`; the tracker, full patches and adapter payloads are not copied into the answer. Sources and failure reasons are bounded in this view. UNKNOWN means `value: null` plus a reason, never an empty healthy queue. Pass `--full-facts` explicitly to return complete observation values and sources for debugging or a consumer that needs the original adapter payload. Both views select the same `next_action` with the same `{station, why, commands}` shape, actions, and applicable skills. Adapter summaries carry status/source and failure reason. Missing tools, nonzero exits, truncated output, timeouts, and unsupported JSON shapes are UNKNOWN. An incomplete or truncated producer read stops the answer: exit 3 names the UNKNOWN source/reason and emits no action claim, while a complete empty queue keeps its established exit 0 outcome. Stock checkouts get git inspection/publish guidance without fleet prerequisites. Exit 0 means answered, not healthy; exit 2 means invalid role; exit 3 means an incomplete or truncated producer read stopped the answer with an explicit UNKNOWN reason and no action claim.

Subprocesses have 10-second deadlines, closed stdin, bounded capture and process-group cleanup. The blocked-detail adapter performs at most two bounded reads (20 seconds total); other adapters run concurrently. Change collection performs four concurrent bounded git reads. Native br calls disable automatic import/export; BV reads the JSONL export, never the live database.

## Applicable skills

`config/skill-stations.toml` is the canonical station map. Each `applicable_skills` entry is `{skill, station, mandatory, trigger, why}`. These are review recommendations, not proof that a skill was applied or its artifact verified; this consumer does not refuse a land.

The `changes` adapter reads `git diff --name-only -z HEAD` and the corresponding full-context patch in `--repo`, plus names and patches from `origin/main...HEAD` for unpushed commits. It includes staged and unstaged tracked changes; untracked files are outside `git diff HEAD`. External diff/textconv helpers are disabled. An unavailable baseline, failed read, truncation or timeout makes the change set UNKNOWN, not an examined empty set.

Decidable matches include mission/ADR/domain/build-contract/prose/skill paths, added default migration-path candidates, literal JS/TS regex changes, and changed `package.json` bin strings/maps. Bin declarations nominate mandatory agent-ergonomics review without certifying operator-facing CLI classification or reachability. The regex adapter validates complete supported JS/TS hunks with Bun's native transpiler, then recognizes literals in unambiguous expression-start contexts (including assignment, arguments and return) while skipping strings/comments; templates, JSX, ambiguous slash contexts, partial hunks, constructors, dynamic patterns and other languages remain UNKNOWN rather than guessed negatives. Prose-only paths yield no mandatory matches.

Log-, timing-, intent-, manifest- and trace-dependent detectors remain UNKNOWN. Mandatory UNKNOWN rows appear in envelope warnings and are not exemptions; they are not inserted into the matched `applicable_skills` array. Read the warnings and `facts.changes` status before interpreting an empty array; use `--full-facts` when the complete patch is needed.

Validation rejects empty detectors, duplicate `(station, trigger)` keys, mandatory rows without rule citations, invalid station/skill names and malformed map structure. Every referenced skill is checked for `~/.claude/skills/<skill>/SKILL.md` at runtime. Missing/unreadable skills are reported as `MISSING_SKILL` warnings and never make `next` fatal or remove an otherwise applicable recommendation. The checked-in draft's inventory count/digest are provenance, not a live inventory.

## Adapter limits

The current fleet-pulse producer creates scratch/cache state, and sitrep writes history even with `--json`. `next` detects those optional scripts but refuses to execute them: UNKNOWN with the reason. Director snapshot injection is supported through the exported `Adapters` interface; live director metrics require genuinely read-only producers. No duplicated fleet metric implementation is used.

The installed `am acks pending` emits a table, not JSON. Its adapter reports UNKNOWN for that unsupported shape; it never substitutes an inbox fetch that marks messages read. A compatible JSON-emitting adapter supplies pending acknowledgement rows. Scratch-plan timeouts likewise remain UNKNOWN; plan entries are inspection candidates, not disposal permission.

Implementation/test seams: `next(options, adapters)`, `realNextAdapters()`, bounded `command(...)`, and `formatNext(data)`. The registry and CLI dispatch are integrated separately by the lead.
