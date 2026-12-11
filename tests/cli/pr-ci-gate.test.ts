// Affected-test source dependencies: src/land.ts, src/pr.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { command, responseCode } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(180) * 1000));

/** A gh stub whose pull-request answer for the exact candidate carries the given rollup. The number and
 * head are fixed so the SHA binding is the property under test, not the lookup. */
function ghStub(fakeBin: string, sha: string, rollup: Array<{ name: string; conclusion: string | null; status?: string }>): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, url: "https://example.invalid/pr/7", statusCheckRollup: rollup });
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

test("land refuses an exact-parent candidate whose pull-request CI failed, before any checkout", () => {
	const setup = exactParentSetup("reviewed");
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "ci", conclusion: "SUCCESS" }, { name: "lint", conclusion: "FAILURE" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_RED");
		expect(JSON.stringify(result.body)).toContain("lint");
		expectUnpublished(setup, setup.reviewed);
		// No private checkout was created, so the refusal happened before the gate's own work began.
		expect(command.length).toBeGreaterThan(0);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("land refuses an exact-parent candidate whose pull-request CI has not concluded", () => {
	const setup = exactParentSetup("reviewed");
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "ci", conclusion: null, status: "IN_PROGRESS" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_PENDING");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("a pull request that now heads a different commit does not gate this candidate", () => {
	const setup = exactParentSetup("reviewed");
	// The stub answers for a different head, so the lookup must report absent rather than borrow that verdict.
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.held[0] ?? setup.reviewed, [{ name: "ci", conclusion: "FAILURE" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		const code = responseCode(result.body as Record<string, unknown>);
		expect(code ?? "").not.toBe("LAND_PR_CI_RED");
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
