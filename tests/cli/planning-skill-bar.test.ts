import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function skillText(): string {
	const override = process.env.PLANNING_SKILL_PATH;
	const path = override ?? resolve(import.meta.dir, "../../skills/jeff-planning-enhanced/SKILL.md");
	return readFileSync(path, "utf8");
}

test("planning skill names every planning command and the stamped bar", () => {
	const text = skillText();

	// Planning commands section names all six kit verbs with runnable form.
	expect(text).toContain("Planning commands");
	for (const cmd of [
		"omp-kit planning score",
		"omp-kit planning convert",
		"omp-kit planning round",
		"omp-kit planning kickoff",
		"omp-kit planning prompt",
		"omp-kit planning reviews",
	]) {
		expect(text).toContain(cmd);
	}
	// The two verbs the parent revision omits must be named as commands, not prose.
	expect(text).toContain("`omp-kit planning round");
	expect(text).toContain("`omp-kit planning reviews");

	// Stamped bar: 9 consensus rows + Joshua rows J2-J6, J1 merged into row 8.
	expect(text).toContain("Stamped planning bar");
	expect(text).toContain("BAR.md");
	expect(text).toContain("9 consensus");
	expect(text).toContain("J1 merged into row 8");
	for (const row of ["J2", "J3", "J4", "J5", "J6"]) {
		expect(text).toContain(row);
	}
	// Substance, not one added line: the consensus table carries all nine rows.
	for (const n of ["| 1 |", "| 5 |", "| 8 |", "| 9 |"]) {
		expect(text).toContain(n);
	}

	// One-product-file rule rides with the standard.
	expect(text).toContain("one product file per bead");
	expect(text).toContain("J-2026-12-18-25");
	expect(text).toContain("beads_over_one_product_file");

	// The interim wording is gone: the bar is stamped, not pending.
	expect(text).not.toContain("interim rule until Joshua stamps");
});
