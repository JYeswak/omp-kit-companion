// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
