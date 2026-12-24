// Coverage: src/planning-convert.ts (PLANWIDTH1 ompkit-msg1ym)
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";

// plant-parent seam: the module path is runtime-selected so the planted run
// loads the parent copy via PLANNING_CONVERT_MODULE (dynamic import required).
const mod = await import(process.env.PLANNING_CONVERT_MODULE ?? "../../src/planning-convert.ts");
type WidthModule = {
  productFileWidthReport: (source: string) => Array<{ slug: string; line: number; product_files: string[] }>;
  runPlanningConvert: (options: { planPath: string; mission: string; cwd?: string; dbDir: string }) => { code: number; data: { beads_over_one_product_file: Array<{ slug: string; line: number; product_files: string[] }>; text?: string; overall: string } };
};
// The module shape is stable across parent and candidate; the tests below
// assert its presence (planted run fails by assertion, never on import).
const widthMod: WidthModule = mod as unknown as WidthModule;

const RUNTIME_BLOCK = [
  "```json",
  '{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-width fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}',
  "```",
  "",
].join("\n");

function widthPlan(): string {
  return [RUNTIME_BLOCK, ...[
    "```text",
    "### wide-bead — Touch two product files",
    "type: task priority: 1",
    "labels: plan:width1, mission:width1, test:planning-convert",
    "depends-on: (none)",
    "existing: (new)",
    "discovered-from: planning-width-test",
    "WHAT: (a) Update `src/a.ts` and ./src/b.ts to share one helper; ignore tests/width-helper.test.ts, changelog.d/width-note.md and ROADMAP.md.",
    "WHY: Both product files must change atomically.",
    "ACCEPTANCE:",
    "- [a] wide-bead contributes its positive acceptance criterion.",
    "- [a] Planted negative: wide-bead is not applied twice.",
    "NO-CLAIM: This fixture does not certify unrelated tracker state.",
    "```",
    "",
    "```text",
    "### narrow-bead — Touch one product file",
    "type: task priority: 1",
    "labels: plan:width1, mission:width1, test:planning-convert",
    "depends-on: (none)",
    "existing: (new)",
    "discovered-from: planning-width-test",
    "WHAT: (a) Update src/c.ts only, covered by tests/narrow-bead.test.ts and noted in changelog.d/narrow.md.",
    "WHY: A single product file stays a single bead.",
    "ACCEPTANCE:",
    "- [a] narrow-bead contributes its positive acceptance criterion.",
    "- [a] Planted negative: narrow-bead is not applied twice.",
    "NO-CLAIM: This fixture does not certify unrelated tracker state.",
    "```",
    "",
    "```text",
    "### wide-epic — Epic mentioning two files stays out of the report",
    "type: epic priority: 1",
    "labels: plan:width1, mission:width1, test:planning-convert",
    "depends-on: (none)",
    "existing: (new)",
    "discovered-from: planning-width-test",
    "WHAT: (a) Mentions src/d.ts and src/e.ts but epics never count as executable beads.",
    "WHY: Epic scope is not bead width.",
    "## Success Criteria",
    "The epic retains this section verbatim.",
    "ACCEPTANCE:",
    "- [a] wide-epic contributes its positive acceptance criterion.",
    "- [a] Planted negative: wide-epic is not applied twice.",
    "NO-CLAIM: This fixture does not certify unrelated tracker state.",
    "```",
  ]].join("\n");
}

test("over one product file: pure helper names only the wide executable bead", () => {
  expect(typeof widthMod.productFileWidthReport).toBe("function");
  const report = widthMod.productFileWidthReport(widthPlan());
  expect(report).toHaveLength(1);
  expect(report[0]!.slug).toBe("wide-bead");
  expect(report[0]!.product_files).toEqual(["src/a.ts", "src/b.ts"]);
});

test("over one product file: dry-run JSON and text both list the wide bead and exit 0", () => {
  const repoRoot = resolve(import.meta.dir, "../..");
  const scratch = join(repoRoot, "var", "agent-tmp", "planning-width-" + process.pid);
  mkdirSync(scratch, { recursive: true });
  const planPath = join(scratch, "width.md");
  writeFileSync(planPath, widthPlan());
  const dbDir = join(scratch, "width-db");
  const result = widthMod.runPlanningConvert({ planPath, mission: "width1", cwd: repoRoot, dbDir });
  expect(result.code).toBe(0);
  expect(result.data.overall).toBe("CLEAN");
  expect(result.data.beads_over_one_product_file).toHaveLength(1);
  expect(result.data.beads_over_one_product_file[0]!.slug).toBe("wide-bead");
  expect(result.data.beads_over_one_product_file[0]!.product_files).toEqual(["src/a.ts", "src/b.ts"]);
  expect(result.data.beads_over_one_product_file.some((entry) => entry.slug === "narrow-bead")).toBe(false);
  expect(result.data.beads_over_one_product_file.some((entry) => entry.slug === "wide-epic")).toBe(false);
  const text = result.data.text ?? "";
  expect(text).toContain("Beads over one product file:");
  expect(text).toContain("wide-bead");
  expect(text).toContain("src/a.ts, src/b.ts");
}, fixtureDeadlineS(120) * 1000);
