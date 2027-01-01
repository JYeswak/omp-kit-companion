// Affected-test source dependencies: src/land.ts, src/land-check-receipt.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { command, expectLandSchema, fixture, git, landArgs, registerPushCheck, remoteHead } from "./private-index-land.helpers.ts";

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

test("BOXRECEIPT1-control: land writes exact push-check receipt before push and passes OMP_LAND_CHECK_RECEIPT", () => {
	const { work, fakeBin } = fixture();
	mkdirSync(join(work, "scripts"), { recursive: true });
	mkdirSync(join(work, ".githooks"), { recursive: true });
	const runnerText = "#!/usr/bin/env node\nprocess.exit(0);\n";
	const baselineText = JSON.stringify({
		version: 1,
		suites: [{ id: "lead", prefixes: ["apps/lead"], cwd: ".", command: ["true"], runner: "command", baseline: { status: "pass" } }],
	}, null, 2) + "\n";
	writeFileSync(join(work, "scripts", "scoped-pre-push-check.mjs"), runnerText);
	writeFileSync(join(work, ".githooks", "scoped-pre-push-baseline.json"), baselineText);
	git(work, ["add", "--", "scripts/scoped-pre-push-check.mjs", ".githooks/scoped-pre-push-baseline.json"]);
	git(work, ["commit", "-m", "add scoped pre-push fixture [test]"]);
	git(work, ["push", "origin", "HEAD:refs/heads/main"]);
	const checkSha = registerPushCheck(work, "#!/bin/sh\nexit 0\n");
	const hooks = join(work, ".git", "hooks");
	const observedPath = join(work, ".git", "land-receipt-path.txt");
	const observedReceipt = join(work, ".git", "land-receipt-copy.json");
	const hook = join(hooks, "pre-push");
	writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' "$OMP_LAND_CHECK_RECEIPT" > ${JSON.stringify(observedPath)}\nif [ -n "$OMP_LAND_CHECK_RECEIPT" ] && [ -f "$OMP_LAND_CHECK_RECEIPT" ]; then cp "$OMP_LAND_CHECK_RECEIPT" ${JSON.stringify(observedReceipt)}; else : > ${JSON.stringify(observedReceipt)}; fi\n`, { mode: 0o755 });
	chmodSync(hook, 0o755);
	git(work, ["config", "core.hooksPath", hooks]);
	mkdirSync(join(work, "apps", "lead"), { recursive: true });
	writeFileSync(join(work, "apps", "lead", "lead.ts"), "export const lead = 1;\n");
	const hold = [{ agent: "DarkFern", path: "apps/lead/lead.ts", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, landArgs("apps/lead/lead.ts"), hold, { amDir: fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; pushed_sha: string };
	expect(data.overall).toBe("PUSHED");
	const receiptPath = join(git(work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "push-check-receipt.json");
	expect(readFileSync(observedPath, "utf8").trim()).toBe(receiptPath);
	const receipt = JSON.parse(readFileSync(observedReceipt, "utf8")) as Record<string, unknown>;
	expect(receipt.version).toBe(1);
	expect(receipt.commit).toBe(data.pushed_sha);
	expect(receipt.tree).toBe(git(work, ["rev-parse", "--verify", `${data.pushed_sha}^{tree}`]).trim());
	const changed = git(work, ["diff", "--name-only", "--diff-filter=ACDMRTUXB", `${data.pushed_sha}^1`, data.pushed_sha]).trim().split("\n").sort();
	expect(receipt.changed_paths).toEqual(changed);
	expect(receipt.check_sha256).toBe(checkSha);
	expect(receipt.runner_sha256).toBe(createHash("sha256").update(runnerText).digest("hex"));
	expect(receipt.baseline_sha256).toBe(createHash("sha256").update(baselineText).digest("hex"));
	expect(receipt.suites).toEqual(["lead"]);
	expect(receipt.rc).toBe(0);
	expect(receipt.source).toBe("omp-kit-land");
	expect(receipt.mode).toBe("patch");
	expect(typeof receipt.tool_version).toBe("string");
});

test("BOXRECEIPT1-planted: land module exports the push-check receipt writer and env name", async () => {
	const moduleUrl = process.env.LAND_CHECK_RECEIPT_MODULE ?? new URL("../../src/land-check-receipt.ts", import.meta.url).href;
	const land = await import(moduleUrl);
	expect(typeof land.writeLandCheckReceipt).toBe("function");
	expect(typeof land.landCheckReceiptPath).toBe("function");
	expect(land.LAND_CHECK_RECEIPT_ENV).toBe("OMP_LAND_CHECK_RECEIPT");
});
