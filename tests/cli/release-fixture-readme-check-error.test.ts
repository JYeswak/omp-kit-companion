// Affected-test source dependencies: tests/cli/release-fixture.ts
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { copyImportedScripts } from "./release-fixture.ts";

afterAll(cleanupAllOwnedTmp);

test("missing readme-check hook checker error names its fixture-root target", () => {
	const tmp = ownedTmp("release-fixture-readme-check-error");
	try {
		mkdirSync(join(tmp.path, "src"), { recursive: true });
		mkdirSync(join(tmp.path, "scripts"), { recursive: true });
		writeFileSync(join(tmp.path, "src", "uses.ts"), 'import { missing } from "../scripts/readme-check.ts";\n');
		expect(() => copyImportedScripts(tmp.path, join(tmp.path, "repo"))).toThrow("expected at scripts/readme-check.ts under fixture root");
	} finally {
		tmp.cleanup();
	}
});
