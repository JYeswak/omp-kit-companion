import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { selectAffected } from "../../scripts/affected-tests.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// SAME-SUBJECT SUITE (ompkit-huwrf): a composite src module selects every test under its named suite
// directory even when the tests have no import, naming, or spawned-script edge to it.
test("src/bead-pipeline.ts selects every tests/pipeline suite sibling with no static edge", () => {
	const tmp = ownedTmp("affected-suite-rule");
	try {
		mkdirSync(join(tmp.path, "src"), { recursive: true });
		mkdirSync(join(tmp.path, "tests", "pipeline"), { recursive: true });
		writeFileSync(join(tmp.path, "src", "bead-pipeline.ts"), "export const x = 1;\n");
		writeFileSync(join(tmp.path, "tests", "pipeline", "ambient-env.test.ts"), "export {};\n");
		writeFileSync(join(tmp.path, "tests", "pipeline", "andon.test.ts"), "export {};\n");
		writeFileSync(join(tmp.path, "tests", "pipeline", "other.ts"), "export {};\n");
		writeFileSync(join(tmp.path, "tests", "unrelated.test.ts"), "export {};\n");
		const selection = selectAffected(tmp.path, ["src/bead-pipeline.ts"]);
		expect(selection.tests).toEqual(["tests/pipeline/ambient-env.test.ts", "tests/pipeline/andon.test.ts"]);
		mkdirSync(join(tmp.path, "tests", "cli"), { recursive: true });
		writeFileSync(join(tmp.path, "src", "foo-cli.ts"), "export const y = 1;\n");
		writeFileSync(join(tmp.path, "tests", "cli", "cli-only.test.ts"), "export {};\n");
		expect(selectAffected(tmp.path, ["src/foo-cli.ts"]).tests).toEqual([]);
	} finally {
		rmSync(tmp.path, { recursive: true, force: true });
	}
});

// A changed test file always selects itself (gate invocation with --changed-file).
test("a changed test file selects itself", () => {
	const tmp = ownedTmp("affected-changed-test");
	try {
		mkdirSync(join(tmp.path, "tests", "cli"), { recursive: true });
		writeFileSync(join(tmp.path, "tests", "cli", "changed.test.ts"), "export {};\n");
		expect(selectAffected(tmp.path, ["tests/cli/changed.test.ts"]).tests).toEqual(["tests/cli/changed.test.ts"]);
	} finally {
		rmSync(tmp.path, { recursive: true, force: true });
	}
});
