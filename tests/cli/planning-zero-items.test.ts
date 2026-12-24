// ompkit-9esala: a plan that parses to zero items and zero unparseable blocks
// (a whole legacy-shaped plan with no fenced ```text block) is REFUSED with
// a typed NO_PLAN_ITEMS finding, never an empty FINDINGS conversion.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
// plant-parent.sh points PLANNING_CONVERT_MODULE at the parent copy; a static import cannot.
const mod = await import(process.env.PLANNING_CONVERT_MODULE ?? "../../src/planning-convert.ts") as typeof import("../../src/planning-convert.ts");

const LEGACY_PLAN = [
	"```json",
	'{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-zero-items fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}',
	"```",
	"",
	"# Legacy plan",
	"",
	"### first-item — A legacy heading",
	"WHAT: Do the thing.",
	"WHY: Because it matters.",
	"ACCEPTANCE:",
	"- [ ] [a] [build] The thing works.",
	"",
	"### second-item — Another legacy heading",
	"WHAT: Do the other thing.",
	"WHY: Because it matters too.",
	"ACCEPTANCE:",
	"- [ ] [a] [build] The other thing works.",
	"",
].join("\n");

test("zero items from a legacy-shaped plan is REFUSED with NO_PLAN_ITEMS", () => {
	const dir = ownedTmp("planning-zero-items").path;
	const plan = join(dir, "plan.md");
	writeFileSync(plan, LEGACY_PLAN);
	const result = mod.runPlanningConvert({ planPath: plan, mission: "core8", cwd: dir, dbDir: join(dir, "db") });
	const data = result.data as { overall: unknown; items_parsed: unknown; unparseable_blocks: unknown; item_findings: { code: string; message: string }[] };
	expect(result.code).not.toBe(0);
	expect(data.overall).toBe("REFUSED");
	expect(data.items_parsed).toBe(0);
	expect(data.unparseable_blocks).toEqual([]);
	const finding = data.item_findings.find((entry) => entry.code === "NO_PLAN_ITEMS");
	expect(finding).toBeDefined();
	expect(finding!.message).toMatch(/fenced/);
	expect(finding!.message).toMatch(/```text/);
});
