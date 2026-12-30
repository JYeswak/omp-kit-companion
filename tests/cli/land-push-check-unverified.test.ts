// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { exactParentRun, exactParentSetup } from "./land-exact-parent.helpers.ts";
import { expectLandSchema, git, remoteHead } from "./private-index-land.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(90) * 1000));

test("[c] planted: a land fixture with no hook and null checked_sha exits with unverified wording and writes no bare SKIP", () => {
	const setup = exactParentSetup(null, null);
	expect(existsSync(join(setup.work, ".omp", "push-check"))).toBe(false);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as {
		overall: string; pushed_sha: string; text?: string;
		check: Record<string, unknown> & { status: string; reason: string; checked_sha: string | null; post_push_verification?: string };
	};
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(data.pushed_sha);
	expect(data.check.status).toBe("SKIP");
	expect(data.check.reason).toBe("unregistered");
	expect(data.check.checked_sha).toBeNull();
	expect(data.check.post_push_verification).toBe("unverified post-push");
	expect(String(data.text ?? "")).toContain("unverified post-push");
	const gitDir = git(setup.work, ["rev-parse", "--absolute-git-dir"]).trim();
	const runsLedger = join(gitDir, "omp-kit", "push-check-runs.jsonl");
	expect(existsSync(runsLedger)).toBe(false);
	const ledger = join(gitDir, "omp-kit", "land-tip-events.jsonl");
	expect(existsSync(ledger)).toBe(true);
	const published = readFileSync(ledger, "utf8").trim().split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((row) => row.event === "PUBLISHED");
	expect(published.length).toBe(1);
	expect(published[0]).toMatchObject({
		candidate: data.pushed_sha,
		post_push_verification: "unverified post-push",
		post_push_check: { status: "SKIP", reason: "unregistered", checked_sha: null, pushed_sha: data.pushed_sha },
	});
	expect(JSON.stringify(published[0])).toContain("unverified post-push");
});
