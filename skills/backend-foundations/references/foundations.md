# Back-end foundations

Every service we ship must decide these 24 things (B0-B23).
Each foundation is one row: what it decides, the question it must
answer, the default (used unless a project overrides it in writing),
how a program verifies it, the best-in-class reference, and the
architecture layer it lives in.

Duplicate-pair owners (one owner per pair, never two): deploy B21,
storage B4, events B11 (pipeline) / F22 (page), freshness B5
(transport) / F11 (display), incident ladder B19 / modes B10, budget
object B12 / measurement B13.

## Foundation checklist

| # | Foundation | One question it answers | Default | Verifier |
|---|---|---|---|---|
| B0 | Data contracts and schema evolution | What crosses every boundary and how does it change? | One schema file per boundary; additive changes only; consumers ignore unknown fields; version in the envelope; a breaking change means a new endpoint plus a migration bead. | Contract drift check: regenerates copies and fails on diff, plus a golden contract test. |
| B1 | API shape and error model | What do endpoints look like and how do failures read? | Errors use RFC 9457 problem+json with a stable code from one registry; retryable is marked explicitly; pagination is bounded. | Error-code registry check: every emitted code exists in the registry with doc, test, and emitter. |
| B2 | Identity, authorization, tenant separation | Who may see whose data? | Deny by default; tenant id in every row and every query; remote only behind the access policy; the server binds loopback regardless. | Authz test matrix: unauthenticated denied, cross-tenant read denied, planted cross-tenant query fails. |
| B3 | Secrets | Where do secrets live and how do they rotate? | Secrets only from the store; a named owner plus a rotation date each; none in repo, bundle, or logs; boot fails without them. | Secret scan over repo plus logs; a planted token fails it; an expired credential fails health, not silence. |
| B4 | Storage, retention, backup, restore drills | Where does data live, how long, and how do we get it back? | Measured bytes/day committed; 7-day raw plus 30-day rollup tiers enforced by a sweeper; automated backup; restore drilled quarterly with a dated runbook entry. | Storage audit (store map plus size/retention check) plus a restore drill that replays from backup. |
| B5 | Real-time transport and back-pressure | How does live data move and what sheds load first? | Replay cursor plus poll fallback; a stated change-to-pixel budget; slow subscribers disconnected, never blocking the writer; drops counted as gap rows, never silent. | Soak test: a slow consumer is disconnected, the writer stays under budget, and reconnect replays exactly. |
| B6 | Idempotency and retries | What happens safely twice? | Every mutating call carries an idempotency key; bounded retries with jitter, then quarantine; poison rows counted, never reprocessed silently; zero-row success alerts, never passes. | Double-delivery test: the same key twice produces one effect; zero rows trip the alert. |
| B7 | Time, ordering, clocks | What does time mean in every row? | UTC ISO-8601 plus epoch ms plus a monotonic id on every row; the id is the ordering key; duplicates ignored by id; late rows kept with their stamp, never rewritten. | Ordering test: out-of-order delivery replays in id order; duplicates ignored. |
| B8 | Jobs and schedulers | What runs on a timer and what proves it ran? | Every job names cadence, owner, overlap policy, and a heartbeat row; overrun past 2x interval emits a gap row; zero-result success is an alert, not a pass; no job may overrun its cadence silently. | Scheduler test: overlap handled, overrun emits a gap, missed run pages; a 2x overrun fails. |
| B9 | Configuration | What varies without a code change? | Env vars plus one schema at boot; unknown or missing keys exit non-zero; no per-machine paths in shipped files. | Boot-with-bad-config test: a bad port or an unknown key exits non-zero. |
| B10 | Resilience and failure modes | What breaks, in what order, and what does the user see? | Every external call has a timeout; pollers never kill the process; degraded shows named stale state, never blank; locks always have a read-only escape hatch. | Chaos pass: kill each source, assert the page degrades with a named cause and recovers within one interval. |
| B11 | Observability: logs, metrics, traces | What do we emit so we can reason after the fact? | One event schema; UTC plus correlation id on every row; JSON logs; no sensitive fields; metrics named once in a registry. | Schema check: every emitted row validates; a planted sensitive field fails the sample scan. |
| B12 | Service-level objectives and error budgets | What does up mean and when do we stop shipping features? | An SLI per live path; a numeric SLO with a window; burn freezes feature work; burn visible on the dashboard itself. | SLO computation from the event log over the window; a planted slowdown trips the burn alert. |
| B13 | Performance and capacity | How fast and how much? | Budgets committed per path; load tested to 3x expected sources; bytes/day measured and capped by retention; growth capped by the sweeper, not by hope. | Budget check against a committed baseline plus a 3x load run, both green. |
| B14 | Cost | What does it spend and who notices? | Unit cost stated; monthly estimate in the plan; a named budget owner; overrun pages the owner before it pages users. | Monthly cost review by the budget owner (owner review). |
| B15 | Security review and threat model | What does an attacker get and what stops them? | One threat-model page; an entry point per mitigation; one test per mitigation; review before any remote exposure. | Threat-model review before any remote exposure (owner review). |
| B16 | Privacy and data handling | Whose data is this and how long do we keep it? | Data classes listed; minimum kept for the job; deletion on request within days; per-tenant separation from B2; no PII in logs. | Data audit: classes listed, retention enforced, deletion path exercised, no PII in the log sample. |
| B17 | Testing strategy | What proof does each change carry? | Red-first test per fix; oracle-sourced expectations; full suite at the gate; tamper-evident; held-out acceptance; automation drafts every check, a named human reviews and commits the result. | The gate itself: a planted defect per test class fails before it counts. |
| B18 | Documentation and runbooks | What does the next person read at 3 a.m.? | README plus data-source map plus runbook per alert plus dated decisions; every alert links its runbook; an owner per page. | Docs-presence check in the gate; an alert without a runbook link fails. |
| B19 | Incident response | Who does what when it breaks? | P1-P4 ladder; named on-call; timeline in the event log itself; blameless review within 5 days feeds a rule or a test. | Incident review filed within 5 days with an owning rule or test (owner review). |
| B20 | Build and release integrity | What proves this artifact is the code? | Checksums plus SBOM plus provenance per release; --version reports the commit; reproducible from the lockfile. | Integrity check: the artifact reports its commit; SBOM present; provenance verified. |
| B21 | Deploy, rollback, migrations | How does it ship and how do we undo it? | A stated publish path; a named gate; rollback is the prior deploy, tested; migrations expand-contract with a tested reverse; a deploy log is kept. | Deploy plus rollback drill on a staging target, both green. |
| B22 | Dependency and supply-chain integrity | What third-party code do we trust and how do we know? | Lockfiles with hashes; scans clean; new packages pass a release-age cooldown; licenses allowlisted; runtimes pinned and asserted. | Lockfile scan plus admission check plus license check, all green. |
| B23 | Lifecycle and deprecation | How do things end without stranding users? | Versioned endpoints; 30-day notice on breaking change; old and new run side by side; a tombstone row in the log, never silent removal. | Deprecation test: the old endpoint warns, then tombstones, never vanishes silently. |

---

## B0 — Data contracts and schema evolution

- **Decides:** what crosses every boundary and how it changes.
- **Questions:** Which schemas exist? Where is the single source? What is backward compatible? How do consumers handle unknown fields?
- **Default:** One schema file per boundary; additive changes only; consumers ignore unknown fields; version in the envelope; a breaking change means a new endpoint plus a migration bead.
- **Verifies:** drift check that regenerates copies and fails on diff; contract test against a golden file.
- **Reference:** https://json-schema.org/ and https://cloudevents.io/
- **Layer:** contract.
- **Owner note:** Sanitization lives here and in B10: producers emit only the schema fields, and consumers drop unknown fields before any other handling, so a new field can never become an injection path.

---

## B1 — API shape and error model

- **Decides:** what endpoints look like and how failures read.
- **Questions:** Resource names? Pagination and filtering? Error code registry? Retryable versus fatal?
- **Default:** Errors use RFC 9457 problem+json with a stable code from one registry; retryable is marked explicitly; pagination is bounded.
- **Verifies:** every emitted code is in the registry with doc, test, and emitter.
- **Reference:** https://www.rfc-editor.org/rfc/rfc9457.html
- **Layer:** contract.

---

## B2 — Identity, authorization, tenant separation

- **Decides:** who may see whose data.
- **Questions:** Who authenticates? What roles? Is tenant in every query? What fails closed?
- **Default:** Deny by default; tenant id in every row and every query; remote only behind the access policy; the server binds loopback regardless.
- **Verifies:** unauthenticated and cross-tenant reads denied in test.
- **Reference:** https://owasp.org/API-Security/
- **Layer:** security.
- **Owner note:** Transit-crypto assumption, stated once: TLS terminates at the access provider in front of every remote route, never in this service; the service itself binds loopback only, so there is no second TLS stack to misconfigure.

---

## B3 — Secrets

- **Decides:** where secrets live and how they rotate.
- **Questions:** Which secrets exist? Where stored? Who owns rotation? What is never in repo or logs?
- **Default:** Secrets only from the store; a named owner plus a rotation date each; none in repo, bundle, or logs; boot fails without them.
- **Verifies:** scan fails on a planted token; expiry trips a health failure.
- **Reference:** https://owasp.org/www-project-asvs/
- **Layer:** security.

---

## B4 — Storage, retention, backup, restore drills

- **Decides:** where data lives, how long, and how we get it back.
- **Questions:** Store per data class? Bytes per day measured? Retention tiers? Backup method? Last restore drill date?
- **Default:** Measured bytes/day committed; 7-day raw plus 30-day rollup tiers enforced by a sweeper; automated backup; restore drilled quarterly with a dated runbook entry.
- **Verifies:** sweeper enforced; backup automated; drill dated within 90 days.
- **Reference:** Google SRE workbook ch. 26 on data integrity (UNVERIFIED this session)
- **Layer:** operations.
- **Owner note:** Duplicate-pair owner for storage: this foundation owns the store, the tiers, and the drill. F27 (front end) only displays what this foundation keeps.

---

## B5 — Real-time transport and back-pressure

- **Decides:** how live data moves and what sheds load first.
- **Questions:** Push or poll per type? Latency budget change-to-pixel? Reconnect semantics? What drops under pressure, and where is it counted?
- **Default:** Replay cursor plus poll fallback; a stated change-to-pixel budget; slow subscribers disconnected, never blocking the writer; drops counted as gap rows, never silent.
- **Verifies:** writer unaffected by slow consumer; reconnect replays exactly the missed rows.
- **Reference:** https://html.spec.whatwg.org/multipage/server-sent-events.html
- **Layer:** operations.
- **Owner note:** Duplicate-pair owner for freshness: this foundation owns the transport, the budget, and the drop counter. F11 (front end) only renders the staleness this foundation declares.

---

## B6 — Idempotency and retries

- **Decides:** what happens safely twice.
- **Questions:** Which operations are idempotent? Retry policy per call? Key or dedupe window? What marks poison input quarantined, not retried forever?
- **Default:** Every mutating call carries an idempotency key; bounded retries with jitter, then quarantine; poison rows counted, never reprocessed silently; zero-row success alerts, never passes.
- **Verifies:** double delivery has one effect; zero-row success alerts.
- **Reference:** https://12factor.net/disposability
- **Layer:** contract.

---

## B7 — Time, ordering, clocks

- **Decides:** what time means in every row.
- **Questions:** UTC everywhere? Monotonic id plus wall stamp? Ordering key? How are late, duplicate, or out-of-order rows handled?
- **Default:** UTC ISO-8601 plus epoch ms plus a monotonic id on every row; the id is the ordering key; duplicates ignored by id; late rows kept with their stamp, never rewritten.
- **Verifies:** replay orders by id; duplicates ignored.
- **Reference:** https://cloudevents.io/ (time attribute)
- **Layer:** contract.

---

## B8 — Jobs and schedulers

- **Decides:** what runs on a timer and what proves it ran.
- **Questions:** Job list with cadence and owner? Overlap policy? Overrun signal? What distinguishes ran-with-zero-results from never-ran?
- **Default:** Every job names cadence, owner, overlap policy, and a heartbeat row; overrun past 2x interval emits a gap row; zero-result success is an alert, not a pass; no job may overrun its cadence silently.
- **Verifies:** overrun emits a gap row; missed run pages.
- **Reference:** Google SRE book ch. 7 on automation (UNVERIFIED this session)
- **Layer:** operations.

---

## B9 — Configuration

- **Decides:** what varies without a code change.
- **Questions:** Config source? Schema validated at boot? Unknown keys reject? What differs per environment?
- **Default:** Env vars plus one schema at boot; unknown or missing keys exit non-zero; no per-machine paths in shipped files.
- **Verifies:** bad config exits non-zero.
- **Reference:** https://12factor.net/config
- **Layer:** security.

---

## B10 — Resilience and failure modes

- **Decides:** what breaks, in what order, and what the user sees.
- **Questions:** Failure-mode table? Bulkheads? Timeouts on every external call? What fails closed? What does degraded show?
- **Default:** Every external call has a timeout; pollers never kill the process; degraded shows named stale state, never blank; locks always have a read-only escape hatch.
- **Verifies:** all sources killable with named degraded state and recovery.
- **Reference:** Google SRE book ch. 22 on handling overload (UNVERIFIED this session)
- **Layer:** operations.
- **Owner note:** Sanitization (with B0) plus the memory/statelessness rule: no request handler keeps in-memory state that outlives the request except bounded queues; a restart loses nothing because the event log is the state. Duplicate-pair note: this foundation owns degraded modes; B19 owns the incident ladder that runs when a mode fires.

---

## B11 — Observability: logs, metrics, traces

- **Decides:** what we emit so we can reason after the fact.
- **Questions:** Log schema? Metric names? Trace propagation? Correlation id? Sensitive fields excluded?
- **Default:** One event schema; UTC plus correlation id on every row; JSON logs; no sensitive fields; metrics named once in a registry.
- **Verifies:** every row validates; sample has no sensitive fields.
- **Reference:** https://opentelemetry.io/
- **Layer:** operations.
- **Owner note:** Duplicate-pair owner for events: this foundation owns the pipeline (schema, emission, the drop/gap counters). F22 (front end) owns only the page that reads the pipeline, and reads pipeline-absence assertions until the store exists.

---

## B12 — Service-level objectives and error budgets

- **Decides:** what up means and when to stop shipping features.
- **Questions:** SLIs? SLO targets? Error budget? Who decides to freeze? Where is burn shown?
- **Default:** An SLI per live path; a numeric SLO with a window; burn freezes feature work; burn visible on the dashboard itself.
- **Verifies:** SLI query runs; burn alert fires on planted slowdown.
- **Reference:** Google SRE book ch. 4-5 (UNVERIFIED this session)
- **Layer:** operations.
- **Owner note:** Duplicate-pair note: this foundation owns the budget object (the numbers and the freeze rule). B13 owns measuring against it.

---

## B13 — Performance and capacity

- **Decides:** how fast and how much.
- **Questions:** Budgets per path? Load tested to what multiple? Bytes/day measured? What caps growth?
- **Default:** Budgets committed per path; load tested to 3x expected sources; bytes/day measured and capped by retention; growth capped by the sweeper, not by hope.
- **Verifies:** budgets committed; 3x load run green.
- **Reference:** Google SRE book ch. 28 on capacity (UNVERIFIED this session)
- **Layer:** operations.
- **Owner note:** Duplicate-pair note: this foundation owns measurement against the budget (baselines, load runs). B12 owns the budget object itself.

---

## B14 — Cost

- **Decides:** what it spends and who notices.
- **Questions:** Cost per 1k events? Monthly estimate? Budget owner? What pages on overrun?
- **Default:** Unit cost stated; monthly estimate in the plan; a named budget owner; overrun pages the owner before it pages users.
- **Verifies:** estimate recomputed from measured volume each month.
- **Reference:** https://developers.cloudflare.com/workers/platform/pricing/
- **Layer:** operations.

---

## B15 — Security review and threat model

- **Decides:** what an attacker gets and what stops them.
- **Questions:** Trust boundaries? Entry points? Abuse cases? Mitigation per threat with a test?
- **Default:** One threat-model page; an entry point per mitigation; one test per mitigation; review before any remote exposure.
- **Verifies:** every entry point has a mitigation plus a test.
- **Reference:** https://owasp.org/www-project-asvs/
- **Layer:** security.

---

## B16 — Privacy and data handling

- **Decides:** whose data this is and how long we keep it.
- **Questions:** Data classes? PII present? Minimization rule? Deletion path? Per-tenant separation?
- **Default:** Data classes listed; minimum kept for the job; deletion on request within days; per-tenant separation from B2; no PII in logs.
- **Verifies:** classes listed; deletion path exercised.
- **Reference:** https://owasp.org/www-project-asvs/
- **Layer:** security.

---

## B17 — Testing strategy

- **Decides:** what proof each change carries.
- **Questions:** Unit plus property plus fuzz plus differential plus mutation plus e2e? Oracle for expected values? Tamper evidence? Holdout cases?
- **Default:** Red-first test per fix; oracle-sourced expectations; full suite at the gate; tamper-evident; held-out acceptance; automation drafts every check, a named human reviews and commits the result.
- **Verifies:** full stack green; every planted negative fails first.
- **Reference:** Build-right coverage defect taxonomies D-T1 to D-T15
- **Layer:** gates.
- **Owner note:** Human review is named here, not assumed: automation may draft, but a named human reviews the proof and commits the verdict. No change ships on automation alone.

---

## B18 — Documentation and runbooks

- **Decides:** what the next person reads at 3 a.m..
- **Questions:** README per service? Runbook per alert? Decision log? Who owns each page?
- **Default:** README plus data-source map plus runbook per alert plus dated decisions; every alert links its runbook; an owner per page.
- **Verifies:** every alert links its runbook.
- **Reference:** Google SRE workbook ch. 11 on runbooks (UNVERIFIED this session)
- **Layer:** gates.

---

## B19 — Incident response

- **Decides:** who does what when it breaks.
- **Questions:** Severity ladder? Who pages whom? Where is the timeline kept? Blameless review within days?
- **Default:** P1-P4 ladder; named on-call; timeline in the event log itself; blameless review within 5 days feeds a rule or a test.
- **Verifies:** drill pages, timeline kept, review filed in 5 days.
- **Reference:** Google SRE book ch. 14-15 (UNVERIFIED this session)
- **Layer:** operations.
- **Owner note:** Duplicate-pair owner for the ladder: this foundation owns the severity ladder, the on-call, and the review. B10 owns the degraded modes the ladder runs against.

---

## B20 — Build and release integrity

- **Decides:** what this artifact is the code proves.
- **Questions:** Checksums? SBOM? Provenance? Version reports its commit? Reproducible?
- **Default:** Checksums plus SBOM plus provenance per release; --version reports the commit; reproducible from the lockfile.
- **Verifies:** artifact reports commit; SBOM plus provenance present.
- **Reference:** https://slsa.dev/
- **Layer:** release.
- **Owner note:** File-handling rule for the static server: it serves only the sealed build directory, with explicit content types, no directory listing, and no dotfiles; anything outside the sealed tree is a 404, never a fallback.

---

## B21 — Deploy, rollback, migrations

- **Decides:** how it ships and how we undo it.
- **Questions:** Publish path? Gate? Who publishes? Rollback command tested? Migration reversible?
- **Default:** A stated publish path; a named gate; rollback is the prior deploy, tested; migrations expand-contract with a tested reverse; a deploy log is kept.
- **Verifies:** rollback drill green on staging.
- **Reference:** Google SRE book ch. 8 (UNVERIFIED this session)
- **Layer:** release.
- **Owner note:** Duplicate-pair owner for deploy: this foundation owns the publish path, the gate, and the rollback drill. F26 (front end) only follows the path this foundation names.

---

## B22 — Dependency and supply-chain integrity

- **Decides:** what third-party code we trust and how we know.
- **Questions:** Lockfiles? Scan before run? New-package admission? License allowlist? Runtime pinned?
- **Default:** Lockfiles with hashes; scans clean; new packages pass a release-age cooldown; licenses allowlisted; runtimes pinned and asserted.
- **Verifies:** lockfiles hashed; scan clean; cooldown enforced.
- **Reference:** https://slsa.dev/ and OpenSSF Scorecard
- **Layer:** release.

---

## B23 — Lifecycle and deprecation

- **Decides:** how things end without stranding users.
- **Questions:** Support window? Deprecation notice period? Migration path? What is the tombstone?
- **Default:** Versioned endpoints; 30-day notice on breaking change; old and new run side by side; a tombstone row in the log, never silent removal.
- **Verifies:** old endpoint warns then tombstones, never vanishes.
- **Reference:** https://12factor.net/disposability
- **Layer:** gates.
