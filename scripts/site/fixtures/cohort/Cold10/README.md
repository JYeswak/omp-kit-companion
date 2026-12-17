# Cold10 — ten timed cold-start runs (2026-12-17)

Each `agentN/` is one fresh subagent that had never seen this project. It received only
`content.json`, ran the release's render verb and then its check verb, and stopped.

The clock was taken by the harness around the whole agent run, not reported by the agent, so
`report.json` carries `"source": "harness"`. Measured seconds: 18, 19, 19, 20, 21, 21, 21, 23, 23, 32.

`review.json` in each directory is a non-author read (a different subagent) answering one question:
did the page contain a design decision the spec did not make? All ten answered no, with the evidence
that a fresh render is byte-identical and the page uses only the template, instruments and tokens.

Reading the five numbers from this cohort together with the older self-reported one gives 20 sites,
decisions_open 0, hand_fixes_per_site 0, first_pass_yield 1, time_to_first_green_minutes 0.53,
decision_findings_per_site 0, with time_coverage measured 10 and self-reported 10.

The ten older sites (ColdStartA/B/D) carry a self-reported ten minutes each; they are listed under
`time_coverage.self_reported_values` and never feed the aggregate.
