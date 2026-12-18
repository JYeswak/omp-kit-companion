import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const DEFAULT_PLAN = join(REPO_ROOT, "docs/plans/2026-12-05-flywheel-alignment.md");

function target(): string {
	return process.env.PLANS_DOC_FILE ?? DEFAULT_PLAN;
}

test("plans-doc: the converged flywheel-alignment plan is in the repo with substance", () => {
	const file = target();
	const markdown = readFileSync(file, "utf8");
	const lines = markdown.split("\n").length;
	// The converged blend is 2,975 lines; a stub or truncated copy must fail.
	expect(lines).toBeGreaterThanOrEqual(2500);
	expect(markdown).toContain("Plan (blend, lead arbiter)");
	// The blend runs to its closing section; a truncated copy ends mid-sheet
	// (plan-muse's input was cut mid sheet 14, V30) and never reaches this.
	expect(markdown).toContain("Verification note");
	expect(markdown.split("\n").slice(-30).join("\n")).toContain("Verification note");
});
