import { describe, expect, test } from "bun:test";
import { RELEASE_FILES } from "../../scripts/package-release.ts";

/**
 * AUTORELEASE1 slice 1 (ompkit-upgradeloop-qum98.19).
 *
 * The installed .191 release root carried release-preflight.sh, release-notes.sh and release-verdict.sh
 * but not autocut.sh, release-local.sh or release-train.sh, so the live service fetched its controller
 * from mutable origin/main. These assertions make the packaged set the place that fact lives: a member
 * dropped from `files` fails here instead of at a cut, when the runner reaches for a script the install
 * does not have.
 */
const CONTROL_CLOSURE = [
	"scripts/autocut.sh",
	"scripts/release-local.sh",
	"scripts/release-train.sh",
	"scripts/release-public-verify.py",
	"scripts/commit-preflight.sh",
	"scripts/release_reuse.py",
	"scripts/devid_release.py",
	"scripts/spawn-smoke.ts",
	"scripts/next-version-advance.sh",
	"scripts/stamp-release-line.sh",
] as const;

describe("AUTORELEASE1 packaged control closure", () => {
	test("every script the release runner executes is shipped", () => {
		const missing = CONTROL_CLOSURE.filter((path) => !RELEASE_FILES.includes(path));
		expect(missing, `not packaged: ${missing.join(", ")}`).toEqual([]);
	});

	test("the packaged list carries no duplicate path", () => {
		// A duplicate is silent: the manifest records one entry and a reader believes the set is covered.
		const seen = new Set<string>();
		const dupes: string[] = [];
		for (const path of RELEASE_FILES) {
			if (seen.has(path)) dupes.push(path);
			seen.add(path);
		}
		expect(dupes, `duplicated: ${dupes.join(", ")}`).toEqual([]);
	});

	test("the signer and the smoke test come from the same shipped root as the runner", () => {
		// These two are the ones a candidate commit could otherwise supply: a devid_release.py that prints
		// a green verdict, a spawn-smoke.ts that exits 0 without building. Shipping them beside
		// release-local.sh is what makes "trusted root" a real boundary rather than a naming convention.
		for (const required of ["scripts/devid_release.py", "scripts/spawn-smoke.ts", "scripts/release-local.sh"]) {
			expect(RELEASE_FILES).toContain(required);
		}
	});
});
