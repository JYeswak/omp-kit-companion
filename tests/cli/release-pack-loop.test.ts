import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RELEASE_DATA_FILES } from "../../src/release-assets.ts";
import { RELEASE_DIRECTORIES } from "../../scripts/package-release.ts";

const ROOT = resolve(import.meta.dir, "../..");

test("release pack includes the selfdrive loop references", () => {
	expect(RELEASE_DATA_FILES).toContain("loop/STAGES.md");
	expect(RELEASE_DATA_FILES).toContain("loop/TEMPLATE.md");
	expect(RELEASE_DIRECTORIES).toContain("loop");
	for (const file of ["loop/STAGES.md", "loop/TEMPLATE.md"]) {
		expect(readFileSync(join(ROOT, file), "utf8").length).toBeGreaterThan(0);
	}
});
