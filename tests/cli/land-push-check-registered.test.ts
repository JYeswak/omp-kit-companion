// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { command, expectLandSchema, fixture, git, landArgs, registerPushCheck, remoteHead } from "./private-index-land.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(90) * 1000));

test("[b] control: a registered push-check runs against the pushed sha and its verdict carries checked_sha", () => {
	const { work, fakeBin } = fixture();
	const checkBody = "#!/bin/bash\nset -eu\nprintf '%s' \"$OMP_LAND_CANDIDATE_SHA\" > \"$OMP_LAND_REPOSITORY/.git/push-check-seen-sha\"\nexit 0\n";
	const expectedSha256 = createHash("sha256").update(checkBody).digest("hex");
	registerPushCheck(work, checkBody);
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as {
		overall: string; commit: string; pushed_sha: string;
		check: Record<string, unknown> & { status: string; checked_sha: string | null; pushed_sha: string | null; post_push_verification?: string };
	};
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(remoteHead(work)).toBe(data.pushed_sha);
	expect(data.check.status).toBe("PASS");
	expect(data.check.checked_sha).toBe(data.pushed_sha);
	expect(data.check.pushed_sha).toBe(data.pushed_sha);
	expect(data.check.post_push_verification).toBe("verified");
	const seen = readFileSync(join(work, ".git", "push-check-seen-sha"), "utf8");
	expect(seen).toBe(data.pushed_sha);
	const runsLedger = join(git(work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "push-check-runs.jsonl");
	expect(existsSync(runsLedger)).toBe(true);
	const rows = readFileSync(runsLedger, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
	expect(rows.length).toBe(1);
	expect(rows[0]).toMatchObject({ version: 1, commit: data.pushed_sha, check_sha256: expectedSha256, rc: 0 });
});
