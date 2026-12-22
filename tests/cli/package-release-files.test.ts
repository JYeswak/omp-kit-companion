import { expect, test } from "bun:test";
import { PACKAGE_FILES } from "../../scripts/package-release.ts";

test("package archive carries acceptance_shape.py required by the br create guard", () => {
	expect(PACKAGE_FILES).toContain("scripts/acceptance_shape.py");
});

test("package archive carries regexploit-gate.py required by the fresh gate", () => {
	expect(PACKAGE_FILES).toContain("scripts/regexploit-gate.py");
});
