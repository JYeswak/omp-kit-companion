// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, git, remoteHead, responseCode } from "./private-index-land.helpers.ts";
import { exactParentSetup } from "./land-exact-parent.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

const GITLINK_HOLD = { agent: "DarkFern", path: "vendor/pinned", exclusive: true, remaining_seconds: 3600 };

/** The setup's reviewed commit, amended to track a sanctioned gitlink while keeping its parent on origin/main. */
function reviewedWithGitlink(work: string, base: string): string {
	git(work, ["switch", "-q", "reviewed"]);
	git(work, ["update-index", "--add", "--cacheinfo", "160000", base, "vendor/pinned"]);
	git(work, ["commit", "-q", "--amend", "--no-edit"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	return reviewed;
}

test("GITLINK1 a reviewed commit with a gitlink lands on exact-parent", () => {
	const setup = exactParentSetup(null, null, "#!/bin/bash\nset -eu\nexit 0\n");
	const reviewed = reviewedWithGitlink(setup.work, setup.base);
	const run = command(setup.work, ["--exact-parent", reviewed, "--apply", "--yes"], [...setup.hold, GITLINK_HOLD],
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as { overall: string; pushed_sha: string; check: { status: string } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(reviewed);
	expect(data.check.status).toBe("PASS");
	expect(remoteHead(setup.work)).toBe(reviewed);
});

test("GITLINK1 a reviewed commit with a gitlink and a failing push-check still refuses", () => {
	const setup = exactParentSetup(null, null, "#!/bin/bash\nset -eu\nexit 1\n");
	const reviewed = reviewedWithGitlink(setup.work, setup.base);
	const before = remoteHead(setup.work);
	const run = command(setup.work, ["--exact-parent", reviewed, "--apply", "--yes"], [...setup.hold, GITLINK_HOLD],
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(run.status, JSON.stringify(run.body)).toBe(1);
	expect(responseCode(run.body)).toBe("LAND_CHECK_FAILED");
	const data = run.body.data as { overall: string; check: { status: string } };
	expect(data.overall).toBe("REFUSED");
	expect(data.check.status).toBe("FAIL");
	expect(remoteHead(setup.work)).toBe(before);
});
