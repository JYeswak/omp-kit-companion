// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { command, expectLandSchema, fixture, git, landArgs, remoteHead } from "./private-index-land.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(90) * 1000));

function tipEvents(work: string): Record<string, unknown>[] {
	const ledger = join(git(work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "land-tip-events.jsonl");
	expect(existsSync(ledger)).toBe(true);
	return readFileSync(ledger, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("[a] control: an unregistered push-check reports unverified post-push in text and land ledger, never a bare SKIP", () => {
	const { work, fakeBin } = fixture();
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const base = remoteHead(work);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as {
		overall: string; commit: string; pushed_sha: string; text?: string;
		check: Record<string, unknown> & { status: string; reason: string; checked_sha: string | null; post_push_verification?: string };
	};
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(remoteHead(work)).toBe(data.pushed_sha);
	expect(data.pushed_sha).not.toBe(base);
	expect(data.check.status).toBe("SKIP");
	expect(data.check.reason).toBe("unregistered");
	expect(data.check.checked_sha).toBeNull();
	expect(data.check.post_push_verification).toBe("unverified post-push");
	expect(String(data.text ?? "")).toContain("unverified post-push");
	const published = tipEvents(work).filter((row) => row.event === "PUBLISHED");
	expect(published.length).toBe(1);
	expect(published[0]).toMatchObject({
		candidate: data.pushed_sha,
		post_push_verification: "unverified post-push",
		post_push_check: { status: "SKIP", reason: "unregistered", checked_sha: null, pushed_sha: data.pushed_sha },
	});
	expect(JSON.stringify(published[0])).toContain("unverified post-push");
	const runsLedger = join(git(work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "push-check-runs.jsonl");
	expect(existsSync(runsLedger)).toBe(false);
});

test("LANDPUSHENV1 push-env: direct converge push merges explicit env over the inherited environment on both push paths", async () => {
	// plant-parent.sh swaps this variable to the parent copy of src/converge.ts; a static import cannot.
	const moduleUrl = process.env.CONVERGE_PUSH_ENV_MODULE ?? new URL("../../src/converge.ts", import.meta.url).href;
	const { convergeRepository } = await import(moduleUrl);
	const previousSentinel = process.env.PUSH_ENV_SENTINEL;
	const previousRepo = process.env.OMP_LAND_REPOSITORY;
	process.env.PUSH_ENV_SENTINEL = "inherited-sentinel";
	process.env.OMP_LAND_REPOSITORY = "inherited-must-be-overridden";
	try {
		for (const pushDeadlineS of [undefined, 30]) {
			const { work } = fixture();
			git(work, ["commit", "--allow-empty", "-m", "push-env candidate [test]"]);
			const head = git(work, ["rev-parse", "HEAD"]).trim();
			const hooks = join(dirname(work), `push-env-hooks-${pushDeadlineS ?? "none"}`);
			mkdirSync(hooks, { recursive: true });
			const observed = join(hooks, "hook-env.txt");
			const hook = join(hooks, "pre-push");
			writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' "$OMP_LAND_REPOSITORY" "$OMP_LAND_CANDIDATE_SHA" "$PUSH_ENV_SENTINEL" > ${JSON.stringify(observed)}\n`, { mode: 0o755 });
			chmodSync(hook, 0o755);
			git(work, ["config", "core.hooksPath", hooks]);
			const result = await convergeRepository({
				repo: work, apply: true, push: true, pushDeadlineS,
				pushEnv: { OMP_LAND_REPOSITORY: "explicit-repository", OMP_LAND_CANDIDATE_SHA: head },
			});
			expect(result.pushed, JSON.stringify(result)).toBe(true);
			expect(remoteHead(work)).toBe(head);
			expect(readFileSync(observed, "utf8").trim().split("\n")).toEqual(["explicit-repository", head, "inherited-sentinel"]);
		}
	} finally {
		if (previousSentinel === undefined) delete process.env.PUSH_ENV_SENTINEL; else process.env.PUSH_ENV_SENTINEL = previousSentinel;
		if (previousRepo === undefined) delete process.env.OMP_LAND_REPOSITORY; else process.env.OMP_LAND_REPOSITORY = previousRepo;
	}
});

test("LANDPUSHENV1 push-env: land passes the original repository and actual pushed candidate sha to the push hook", () => {
	const { work, fakeBin } = fixture();
	const hooks = join(work, ".git", "hooks");
	const observed = join(work, ".git", "land-push-env.txt");
	const hook = join(hooks, "pre-push");
	writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' "$OMP_LAND_REPOSITORY" "$OMP_LAND_CANDIDATE_SHA" > ${JSON.stringify(observed)}\n`, { mode: 0o755 });
	chmodSync(hook, 0o755);
	git(work, ["config", "core.hooksPath", hooks]);
	writeFileSync(join(work, "owned.txt"), "base owned\nowner change\n");
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("owned.txt"), hold, { amDir: fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; pushed_sha: string };
	expect(data.overall).toBe("PUSHED");
	const [recordedRepo, recordedSha] = readFileSync(observed, "utf8").trim().split("\n");
	expect([work, realpathSync(work)]).toContain(recordedRepo);
	expect(recordedRepo).not.toContain("exact-parent-");
	expect(recordedSha).toBe(data.pushed_sha);
});
