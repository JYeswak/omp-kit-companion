#!/usr/bin/env node
// Generates skills/backend-foundations/references/foundations.md from the
// FOUNDATIONS table below. The .md is the gate's canonical inventory
// (check.mjs parses its checklist rows for B0-B23; init.mjs scaffolds the
// decisions file from it), so the table here is the single source and the
// .md must never be hand-edited: run with --check in CI/selftest to refuse
// drift. Node built-ins only.
// Usage: node build-reference.mjs [--out <file>] [--check] [--in <file>]
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

// id, name, one question, default, verifier, reference, layer, decides,
// checklist questions, verifies, plus an owner note where the plan (§0,
// 91-F7/91-F8) fixes something beyond the row: duplicate-pair owners
// (deploy B21, storage B4, events B11 pipeline / F22 page, freshness B5
// transport / F11 display, incident ladder B19 / modes B10, budget object
// B12 / measurement B13), the transit-crypto assumption in B2, sanitization
// in B0/B10, the memory/statelessness rule in B10, human review in B17, and
// the file-handling rule for the static server in B20.
const FOUNDATIONS = [
  { id: "B0", name: "Data contracts and schema evolution", question: "What crosses every boundary and how does it change?", deflt: "One schema file per boundary; additive changes only; consumers ignore unknown fields; version in the envelope; a breaking change means a new endpoint plus a migration bead.", verifier: "Contract drift check: regenerates copies and fails on diff, plus a golden contract test.", ref: "https://json-schema.org/ and https://cloudevents.io/", layer: "contract", decides: "what crosses every boundary and how it changes", questions: "Which schemas exist? Where is the single source? What is backward compatible? How do consumers handle unknown fields?", verifies: "drift check that regenerates copies and fails on diff; contract test against a golden file", note: "Sanitization lives here and in B10: producers emit only the schema fields, and consumers drop unknown fields before any other handling, so a new field can never become an injection path." },
  { id: "B1", name: "API shape and error model", question: "What do endpoints look like and how do failures read?", deflt: "Errors use RFC 9457 problem+json with a stable code from one registry; retryable is marked explicitly; pagination is bounded.", verifier: "Error-code registry check: every emitted code exists in the registry with doc, test, and emitter.", ref: "https://www.rfc-editor.org/rfc/rfc9457.html", layer: "contract", decides: "what endpoints look like and how failures read", questions: "Resource names? Pagination and filtering? Error code registry? Retryable versus fatal?", verifies: "every emitted code is in the registry with doc, test, and emitter" },
  { id: "B2", name: "Identity, authorization, tenant separation", question: "Who may see whose data?", deflt: "Deny by default; tenant id in every row and every query; remote only behind the access policy; the server binds loopback regardless.", verifier: "Authz test matrix: unauthenticated denied, cross-tenant read denied, planted cross-tenant query fails.", ref: "https://owasp.org/API-Security/", layer: "security", decides: "who may see whose data", questions: "Who authenticates? What roles? Is tenant in every query? What fails closed?", verifies: "unauthenticated and cross-tenant reads denied in test", note: "Transit-crypto assumption, stated once: TLS terminates at the access provider in front of every remote route, never in this service; the service itself binds loopback only, so there is no second TLS stack to misconfigure." },
  { id: "B3", name: "Secrets", question: "Where do secrets live and how do they rotate?", deflt: "Secrets only from the store; a named owner plus a rotation date each; none in repo, bundle, or logs; boot fails without them.", verifier: "Secret scan over repo plus logs; a planted token fails it; an expired credential fails health, not silence.", ref: "https://owasp.org/www-project-asvs/", layer: "security", decides: "where secrets live and how they rotate", questions: "Which secrets exist? Where stored? Who owns rotation? What is never in repo or logs?", verifies: "scan fails on a planted token; expiry trips a health failure" },
  { id: "B4", name: "Storage, retention, backup, restore drills", question: "Where does data live, how long, and how do we get it back?", deflt: "Measured bytes/day committed; 7-day raw plus 30-day rollup tiers enforced by a sweeper; automated backup; restore drilled quarterly with a dated runbook entry.", verifier: "Storage audit (store map plus size/retention check) plus a restore drill that replays from backup.", ref: "Google SRE workbook ch. 26 on data integrity (UNVERIFIED this session)", layer: "operations", decides: "where data lives, how long, and how we get it back", questions: "Store per data class? Bytes per day measured? Retention tiers? Backup method? Last restore drill date?", verifies: "sweeper enforced; backup automated; drill dated within 90 days", note: "Duplicate-pair owner for storage: this foundation owns the store, the tiers, and the drill. F27 (front end) only displays what this foundation keeps." },
  { id: "B5", name: "Real-time transport and back-pressure", question: "How does live data move and what sheds load first?", deflt: "Replay cursor plus poll fallback; a stated change-to-pixel budget; slow subscribers disconnected, never blocking the writer; drops counted as gap rows, never silent.", verifier: "Soak test: a slow consumer is disconnected, the writer stays under budget, and reconnect replays exactly.", ref: "https://html.spec.whatwg.org/multipage/server-sent-events.html", layer: "operations", decides: "how live data moves and what sheds load first", questions: "Push or poll per type? Latency budget change-to-pixel? Reconnect semantics? What drops under pressure, and where is it counted?", verifies: "writer unaffected by slow consumer; reconnect replays exactly the missed rows", note: "Duplicate-pair owner for freshness: this foundation owns the transport, the budget, and the drop counter. F11 (front end) only renders the staleness this foundation declares." },
  { id: "B6", name: "Idempotency and retries", question: "What happens safely twice?", deflt: "Every mutating call carries an idempotency key; bounded retries with jitter, then quarantine; poison rows counted, never reprocessed silently; zero-row success alerts, never passes.", verifier: "Double-delivery test: the same key twice produces one effect; zero rows trip the alert.", ref: "https://12factor.net/disposability", layer: "contract", decides: "what happens safely twice", questions: "Which operations are idempotent? Retry policy per call? Key or dedupe window? What marks poison input quarantined, not retried forever?", verifies: "double delivery has one effect; zero-row success alerts" },
  { id: "B7", name: "Time, ordering, clocks", question: "What does time mean in every row?", deflt: "UTC ISO-8601 plus epoch ms plus a monotonic id on every row; the id is the ordering key; duplicates ignored by id; late rows kept with their stamp, never rewritten.", verifier: "Ordering test: out-of-order delivery replays in id order; duplicates ignored.", ref: "https://cloudevents.io/ (time attribute)", layer: "contract", decides: "what time means in every row", questions: "UTC everywhere? Monotonic id plus wall stamp? Ordering key? How are late, duplicate, or out-of-order rows handled?", verifies: "replay orders by id; duplicates ignored" },
  { id: "B8", name: "Jobs and schedulers", question: "What runs on a timer and what proves it ran?", deflt: "Every job names cadence, owner, overlap policy, and a heartbeat row; overrun past 2x interval emits a gap row; zero-result success is an alert, not a pass; no job may overrun its cadence silently.", verifier: "Scheduler test: overlap handled, overrun emits a gap, missed run pages; a 2x overrun fails.", ref: "Google SRE book ch. 7 on automation (UNVERIFIED this session)", layer: "operations", decides: "what runs on a timer and what proves it ran", questions: "Job list with cadence and owner? Overlap policy? Overrun signal? What distinguishes ran-with-zero-results from never-ran?", verifies: "overrun emits a gap row; missed run pages" },
  { id: "B9", name: "Configuration", question: "What varies without a code change?", deflt: "Env vars plus one schema at boot; unknown or missing keys exit non-zero; no per-machine paths in shipped files.", verifier: "Boot-with-bad-config test: a bad port or an unknown key exits non-zero.", ref: "https://12factor.net/config", layer: "security", decides: "what varies without a code change", questions: "Config source? Schema validated at boot? Unknown keys reject? What differs per environment?", verifies: "bad config exits non-zero" },
  { id: "B10", name: "Resilience and failure modes", question: "What breaks, in what order, and what does the user see?", deflt: "Every external call has a timeout; pollers never kill the process; degraded shows named stale state, never blank; locks always have a read-only escape hatch.", verifier: "Chaos pass: kill each source, assert the page degrades with a named cause and recovers within one interval.", ref: "Google SRE book ch. 22 on handling overload (UNVERIFIED this session)", layer: "operations", decides: "what breaks, in what order, and what the user sees", questions: "Failure-mode table? Bulkheads? Timeouts on every external call? What fails closed? What does degraded show?", verifies: "all sources killable with named degraded state and recovery", note: "Sanitization (with B0) plus the memory/statelessness rule: no request handler keeps in-memory state that outlives the request except bounded queues; a restart loses nothing because the event log is the state. Duplicate-pair note: this foundation owns degraded modes; B19 owns the incident ladder that runs when a mode fires." },
  { id: "B11", name: "Observability: logs, metrics, traces", question: "What do we emit so we can reason after the fact?", deflt: "One event schema; UTC plus correlation id on every row; JSON logs; no sensitive fields; metrics named once in a registry.", verifier: "Schema check: every emitted row validates; a planted sensitive field fails the sample scan.", ref: "https://opentelemetry.io/", layer: "operations", decides: "what we emit so we can reason after the fact", questions: "Log schema? Metric names? Trace propagation? Correlation id? Sensitive fields excluded?", verifies: "every row validates; sample has no sensitive fields", note: "Duplicate-pair owner for events: this foundation owns the pipeline (schema, emission, the drop/gap counters). F22 (front end) owns only the page that reads the pipeline, and reads pipeline-absence assertions until the store exists." },
  { id: "B12", name: "Service-level objectives and error budgets", question: "What does up mean and when do we stop shipping features?", deflt: "An SLI per live path; a numeric SLO with a window; burn freezes feature work; burn visible on the dashboard itself.", verifier: "SLO computation from the event log over the window; a planted slowdown trips the burn alert.", ref: "Google SRE book ch. 4-5 (UNVERIFIED this session)", layer: "operations", decides: "what up means and when to stop shipping features", questions: "SLIs? SLO targets? Error budget? Who decides to freeze? Where is burn shown?", verifies: "SLI query runs; burn alert fires on planted slowdown", note: "Duplicate-pair note: this foundation owns the budget object (the numbers and the freeze rule). B13 owns measuring against it." },
  { id: "B13", name: "Performance and capacity", question: "How fast and how much?", deflt: "Budgets committed per path; load tested to 3x expected sources; bytes/day measured and capped by retention; growth capped by the sweeper, not by hope.", verifier: "Budget check against a committed baseline plus a 3x load run, both green.", ref: "Google SRE book ch. 28 on capacity (UNVERIFIED this session)", layer: "operations", decides: "how fast and how much", questions: "Budgets per path? Load tested to what multiple? Bytes/day measured? What caps growth?", verifies: "budgets committed; 3x load run green", note: "Duplicate-pair note: this foundation owns measurement against the budget (baselines, load runs). B12 owns the budget object itself." },
  { id: "B14", name: "Cost", question: "What does it spend and who notices?", deflt: "Unit cost stated; monthly estimate in the plan; a named budget owner; overrun pages the owner before it pages users.", verifier: "Monthly cost review by the budget owner (owner review).", ref: "https://developers.cloudflare.com/workers/platform/pricing/", layer: "operations", decides: "what it spends and who notices", questions: "Cost per 1k events? Monthly estimate? Budget owner? What pages on overrun?", verifies: "estimate recomputed from measured volume each month" },
  { id: "B15", name: "Security review and threat model", question: "What does an attacker get and what stops them?", deflt: "One threat-model page; an entry point per mitigation; one test per mitigation; review before any remote exposure.", verifier: "Threat-model review before any remote exposure (owner review).", ref: "https://owasp.org/www-project-asvs/", layer: "security", decides: "what an attacker gets and what stops them", questions: "Trust boundaries? Entry points? Abuse cases? Mitigation per threat with a test?", verifies: "every entry point has a mitigation plus a test" },
  { id: "B16", name: "Privacy and data handling", question: "Whose data is this and how long do we keep it?", deflt: "Data classes listed; minimum kept for the job; deletion on request within days; per-tenant separation from B2; no PII in logs.", verifier: "Data audit: classes listed, retention enforced, deletion path exercised, no PII in the log sample.", ref: "https://owasp.org/www-project-asvs/", layer: "security", decides: "whose data this is and how long we keep it", questions: "Data classes? PII present? Minimization rule? Deletion path? Per-tenant separation?", verifies: "classes listed; deletion path exercised" },
  { id: "B17", name: "Testing strategy", question: "What proof does each change carry?", deflt: "Red-first test per fix; oracle-sourced expectations; full suite at the gate; tamper-evident; held-out acceptance; automation drafts every check, a named human reviews and commits the result.", verifier: "The gate itself: a planted defect per test class fails before it counts.", ref: "Build-right coverage defect taxonomies D-T1 to D-T15", layer: "gates", decides: "what proof each change carries", questions: "Unit plus property plus fuzz plus differential plus mutation plus e2e? Oracle for expected values? Tamper evidence? Holdout cases?", verifies: "full stack green; every planted negative fails first", note: "Human review is named here, not assumed: automation may draft, but a named human reviews the proof and commits the verdict. No change ships on automation alone." },
  { id: "B18", name: "Documentation and runbooks", question: "What does the next person read at 3 a.m.?", deflt: "README plus data-source map plus runbook per alert plus dated decisions; every alert links its runbook; an owner per page.", verifier: "Docs-presence check in the gate; an alert without a runbook link fails.", ref: "Google SRE workbook ch. 11 on runbooks (UNVERIFIED this session)", layer: "gates", decides: "what the next person reads at 3 a.m.", questions: "README per service? Runbook per alert? Decision log? Who owns each page?", verifies: "every alert links its runbook" },
  { id: "B19", name: "Incident response", question: "Who does what when it breaks?", deflt: "P1-P4 ladder; named on-call; timeline in the event log itself; blameless review within 5 days feeds a rule or a test.", verifier: "Incident review filed within 5 days with an owning rule or test (owner review).", ref: "Google SRE book ch. 14-15 (UNVERIFIED this session)", layer: "operations", decides: "who does what when it breaks", questions: "Severity ladder? Who pages whom? Where is the timeline kept? Blameless review within days?", verifies: "drill pages, timeline kept, review filed in 5 days", note: "Duplicate-pair owner for the ladder: this foundation owns the severity ladder, the on-call, and the review. B10 owns the degraded modes the ladder runs against." },
  { id: "B20", name: "Build and release integrity", question: "What proves this artifact is the code?", deflt: "Checksums plus SBOM plus provenance per release; --version reports the commit; reproducible from the lockfile.", verifier: "Integrity check: the artifact reports its commit; SBOM present; provenance verified.", ref: "https://slsa.dev/", layer: "release", decides: "what this artifact is the code proves", questions: "Checksums? SBOM? Provenance? Version reports its commit? Reproducible?", verifies: "artifact reports commit; SBOM plus provenance present", note: "File-handling rule for the static server: it serves only the sealed build directory, with explicit content types, no directory listing, and no dotfiles; anything outside the sealed tree is a 404, never a fallback." },
  { id: "B21", name: "Deploy, rollback, migrations", question: "How does it ship and how do we undo it?", deflt: "A stated publish path; a named gate; rollback is the prior deploy, tested; migrations expand-contract with a tested reverse; a deploy log is kept.", verifier: "Deploy plus rollback drill on a staging target, both green.", ref: "Google SRE book ch. 8 (UNVERIFIED this session)", layer: "release", decides: "how it ships and how we undo it", questions: "Publish path? Gate? Who publishes? Rollback command tested? Migration reversible?", verifies: "rollback drill green on staging", note: "Duplicate-pair owner for deploy: this foundation owns the publish path, the gate, and the rollback drill. F26 (front end) only follows the path this foundation names." },
  { id: "B22", name: "Dependency and supply-chain integrity", question: "What third-party code do we trust and how do we know?", deflt: "Lockfiles with hashes; scans clean; new packages pass a release-age cooldown; licenses allowlisted; runtimes pinned and asserted.", verifier: "Lockfile scan plus admission check plus license check, all green.", ref: "https://slsa.dev/ and OpenSSF Scorecard", layer: "release", decides: "what third-party code we trust and how we know", questions: "Lockfiles? Scan before run? New-package admission? License allowlist? Runtime pinned?", verifies: "lockfiles hashed; scan clean; cooldown enforced" },
  { id: "B23", name: "Lifecycle and deprecation", question: "How do things end without stranding users?", deflt: "Versioned endpoints; 30-day notice on breaking change; old and new run side by side; a tombstone row in the log, never silent removal.", verifier: "Deprecation test: the old endpoint warns, then tombstones, never vanishes silently.", ref: "https://12factor.net/disposability", layer: "gates", decides: "how things end without stranding users", questions: "Support window? Deprecation notice period? Migration path? What is the tombstone?", verifies: "old endpoint warns then tombstones, never vanishes" },
];

function render() {
  const out = [];
  out.push("# Back-end foundations");
  out.push("");
  out.push("Every service we ship must decide these 24 things (B0-B23).");
  out.push("Each foundation is one row: what it decides, the question it must");
  out.push("answer, the default (used unless a project overrides it in writing),");
  out.push("how a program verifies it, the best-in-class reference, and the");
  out.push("architecture layer it lives in.");
  out.push("");
  out.push("Duplicate-pair owners (one owner per pair, never two): deploy B21,");
  out.push("storage B4, events B11 (pipeline) / F22 (page), freshness B5");
  out.push("(transport) / F11 (display), incident ladder B19 / modes B10, budget");
  out.push("object B12 / measurement B13.");
  out.push("");
  out.push("## Foundation checklist");
  out.push("");
  out.push("| # | Foundation | One question it answers | Default | Verifier |");
  out.push("|---|---|---|---|---|");
  for (const f of FOUNDATIONS) {
    out.push("| " + f.id + " | " + f.name + " | " + f.question + " | " + f.deflt + " | " + f.verifier + " |");
  }
  out.push("");
  for (const f of FOUNDATIONS) {
    out.push("---");
    out.push("");
    out.push("## " + f.id + " — " + f.name);
    out.push("");
    out.push("- **Decides:** " + f.decides + ".");
    out.push("- **Questions:** " + f.questions);
    out.push("- **Default:** " + f.deflt);
    out.push("- **Verifies:** " + f.verifies + ".");
    out.push("- **Reference:** " + f.ref);
    out.push("- **Layer:** " + f.layer + ".");
    if (f.note) {
      out.push("- **Owner note:** " + f.note);
    }
    out.push("");
  }
  return out.join("\n");
}

const wantCheck = args.includes("--check");
const inPath = resolve(process.cwd(), opt("--in", join(here, "../references/foundations.md")));
const outPath = resolve(process.cwd(), opt("--out", join(here, "../references/foundations.md")));
const rendered = render();
if (wantCheck) {
  let current;
  try {
    current = readFileSync(inPath, "utf8");
  } catch {
    console.error("cannot read " + inPath);
    process.exit(1);
  }
  if (current !== rendered) {
    const a = current.split("\n");
    const b = rendered.split("\n");
    let line = 0;
    while (line < a.length && line < b.length && a[line] === b[line]) line++;
    console.error("reference drift: " + inPath + " differs from the checks' own source at line " + (line + 1));
    console.error("regenerate with: node scripts/build-reference.mjs");
    process.exit(1);
  }
  console.log("reference in sync: " + FOUNDATIONS.length + " foundations");
  process.exit(0);
}
writeFileSync(outPath, rendered);
console.log("wrote " + outPath + " (" + FOUNDATIONS.length + " foundations)");
