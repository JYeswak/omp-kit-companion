// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, git, remoteHead } from "./private-index-land.helpers.ts";
import { exactParentSetup } from "./land-exact-parent.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

function reviewedWithDirSymlink(work: string, dir: string, target: string, link: string, body: string): string {
	git(work, ["switch", "-q", "reviewed"]);
	mkdirSync(join(work, dir, target), { recursive: true });
	writeFileSync(join(work, dir, target, body), "symlinked body\n");
	symlinkSync(target, join(work, dir, link));
	git(work, ["add", "--", `${dir}/${target}/${body}`, `${dir}/${link}`]);
	git(work, ["commit", "-q", "--amend", "--no-edit"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	return reviewed;
}

test("exact-symlink candidate with a tracked symlink to a directory lands", () => {
	const setup = exactParentSetup(null, null, "#!/bin/bash\nset -eu\nexit 0\n");
	const reviewed = reviewedWithDirSymlink(setup.work, ".", "linked", "linkdir", "body.txt");
	const holds = [
		...setup.hold,
		{ agent: "DarkFern", path: "linked/body.txt", exclusive: true, remaining_seconds: 3600 },
		{ agent: "DarkFern", path: "linkdir", exclusive: true, remaining_seconds: 3600 },
	];
	const run = command(setup.work, ["--exact-parent", reviewed, "--apply", "--yes"], holds,
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as { overall: string; pushed_sha: string; check: { status: string } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(reviewed);
	expect(data.check.status).toBe("PASS");
	expect(remoteHead(setup.work)).toBe(reviewed);
});

test("dir-symlink candidate with a nested symlink to a directory lands", () => {
	const setup = exactParentSetup(null, null, "#!/bin/bash\nset -eu\nexit 0\n");
	const reviewed = reviewedWithDirSymlink(setup.work, "nested", "real", "link", "inner.txt");
	const holds = [
		...setup.hold,
		{ agent: "DarkFern", path: "nested/real/inner.txt", exclusive: true, remaining_seconds: 3600 },
		{ agent: "DarkFern", path: "nested/link", exclusive: true, remaining_seconds: 3600 },
	];
	const run = command(setup.work, ["--exact-parent", reviewed, "--apply", "--yes"], holds,
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as { overall: string; pushed_sha: string; check: { status: string } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(reviewed);
	expect(data.check.status).toBe("PASS");
	expect(remoteHead(setup.work)).toBe(reviewed);
});
