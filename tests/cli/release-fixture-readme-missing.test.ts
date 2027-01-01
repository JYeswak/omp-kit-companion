// Affected-test source dependencies: tests/cli/release-fixture.ts
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { copyImportedScripts } from "./release-fixture.ts";

afterAll(cleanupAllOwnedTmp);

test("readme-check imported by src but missing fails copyImportedScripts", () => {
	const tmp = ownedTmp("release-fixture-readme-missing");
	try {
		mkdirSync(join(tmp.path, "src"), { recursive: true });
		mkdirSync(join(tmp.path, "scripts"), { recursive: true });
		writeFileSync(join(tmp.path, "src", "uses.ts"), 'import { missing } from "../scripts/readme-check.ts";\n');
		expect(() => copyImportedScripts(tmp.path, join(tmp.path, "repo"))).toThrow("readme-check hook checker");
	} finally {
		tmp.cleanup();
	}
});
