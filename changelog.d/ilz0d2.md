- `omp-kit planning skills --plan PLAN.md --json` splits the plan into H2/H3
  sections, ranks installed skills per section with the same index `skills find`
  uses, adds always-on families by rule, and writes `skills.json` beside the
  plan with each chosen skill's author/source (including nested
  `metadata.author`/`metadata.source`) and must-have items (covering box or
  written reason).
- Rule-added families today: CLI adds `agent-ergonomics-and-intuitiveness-maximization-for-cli-tools`,
  `canonical-cli-scoping` and `shippable-cli-bar`; schema adds
  `schema-validator-duo` and `testing-schema-pinned-fixtures`; tests table adds
  `oracle-gates` and `fix-flaky-tests`; reproducible two-machine work adds
  `how-we-work`; installer adds `installer-workmanship`; language adds the
  matching `python-`/`typescript-`/`rust-best-practices`; frontend adds
  `frontend-foundations`; backend adds `backend-foundations`.
- Each family must-have item is one alternative group: a covering box satisfies
  the positive side, or a written reason satisfies the not-applicable side;
  every trait family is required (deleting a rule-added family fails), and
  `readSkillCorpus` parses description/author/source through the same YAML
  frontmatter path as the CLI.
- `omp-kit planning score` now fails a plan with a missing, malformed, stale
  (`plan_sha256`, section set or `corpus_fingerprint` disagreeing with the
  current plan/corpus), unknown-skill or uncovered `skills.json`
  (`SKILL_UNCOVERED` / `SKILL_ITEM_UNCOVERED`), and aggregates `plan_skills`
  into overall and fleet scores (build stage marks it `NOT_APPLICABLE`, like
  end-state metrics). Score and `omp-kit planning convert --dry-run` build the
  corpus from the same skill-find cache entries the CLI index uses (names,
  normalized descriptions, hidden exclusions, `INDEX_SCHEMA`) and fail closed
  with "cannot verify the installed corpus" when no usable cache/roots exist;
  unknown chosen skills and stale fingerprints fail there, and convert reports
  the findings without changing its overall verdict or exit code.
- Tests: planted/control/new-skill and validation cases run the real
  `planning skills` CLI and `planning score` aggregation path; stale hash,
  extra/missing section, unknown skill, both-set, empty-id, empty-plan and
  malformed-JSON refusals are covered.

- An unreadable plan text (for example a plan over the 1 MiB receipt cap) now reports `plan_skills` as
  UNKNOWN instead of omitting the metric. Omitting it removed its weight, so a plan with no `skills.json`
  could still score overall PASS. This mirrors `claim_citations`, which already reports the same state.

Bead: ompkit-ilz0d2
