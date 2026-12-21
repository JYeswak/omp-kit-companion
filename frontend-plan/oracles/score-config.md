# Oracle: frontend score configuration (frozen 2026-12-21)

- The repo score reads the plan of record at .omp/plan.toml (mission
  `plan`, path ROADMAP.md); that file is never replaced.
- Scored missions also come from .omp/planning-score.toml [missions.*];
  the visuals mission entry lives at .omp/planning-score.toml:2.
- The frontend entry to land:
  [missions.frontend] with plan = "FRONTEND_PLAN.md".
- The score-config bead validates the entry against a frontend-scoped
  config it writes beside the plan (frontend-plan/score-config.toml):
  mission name `frontend`, plan path FRONTEND_PLAN.md, never ROADMAP.md.
- Score command: `omp-kit planning score --repo . --json` from the repo
  root; --record binds the verdict to the plan and tracker revisions.
- A score verdict never grants launch admission by itself.
- Planted checks: the entry must not point at ROADMAP.md (that would
  score the comprehensive plan under the frontend name); the planted
  fixture frontend-plan/fixtures/defective-planconfig.toml points at
  ROADMAP.md and must fail the plan-path check.
