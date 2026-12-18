import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Runtime-selected on purpose: the planted-parent box points
// PLANNING_SKILL_PATH at the parent commit's copy, where the commands
// and bar section are absent, so the same test fails there by assertion.
const skillPath =
  process.env.PLANNING_SKILL_PATH ??
  join(resolve(import.meta.dir, "../.."), "skills", "jeff-planning-enhanced", "SKILL.md");
const skill = readFileSync(skillPath, "utf8");

test("planning skill names the commands and the stamped bar", () => {
  for (const cmd of [
    "omp-kit planning score",
    "omp-kit planning convert",
    "omp-kit planning round",
    "omp-kit planning kickoff",
    "omp-kit planning prompt",
    "omp-kit planning reviews",
  ])
    expect(skill).toContain(cmd);
  for (const phrase of [
    "Planning commands",
    "The planning bar",
    "pinned revision",
    "fresh read-only agent",
    "enforcer",
    "negative test",
    "two-way coverage matrix",
    "undispositioned unknowns",
    "blocks the plan",
    "station pre-mortem",
    "falsifier",
    "rollback",
    "one product file",
    "End state",
    "present tense",
    "planted-defect",
    "seal itself is checkable",
    "successor trigger",
    "hash-frozen",
    "beads_over_one_product_file",
    "expand-contract",
    "REVIEW_OBJECTIONS_OPEN",
  ])
    expect(skill).toContain(phrase);
});

test("planning skill ports 3b and 3c", () => {
  for (const phrase of [
    "J-2026-12-18-46",
    "rust-best-practices",
    "typescript-best-practices",
    "python-best-practices",
    "schema-validator-duo",
    "testing-schema-pinned-fixtures",
    "agent-ergonomics-and-intuitiveness-maximization-for-cli-tools",
    "canonical-cli-scoping",
    "shippable-cli-bar",
    "installer-workmanship",
    "frontend-foundations",
    "backend-foundations",
    "PLANSKILLS1",
    "PLANVERSION1",
    "J-2026-12-18-50",
    "## Tests",
    "tdd",
    "testing-conformance-harnesses",
    "testing-golden-artifacts",
    "testing-metamorphic",
    "testing-fuzzing",
    "testing-real-service-e2e-no-mocks",
    "oracle-gates",
    "Kill evidence",
    "fixed plan battery",
  ])
    expect(skill).toContain(phrase);
});
