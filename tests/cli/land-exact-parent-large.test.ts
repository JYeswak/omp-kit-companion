// LANDCLAUDEBIG1 (ompkit-c1juvo): exact-parent land on a large repository.
// [a] planted large-repo bound/real-error: a slow/failing checkout switch or status read is bounded,
// retried once with a raised deadline, reuses an already-at-candidate checkout, and refuses with the
// actual git rc/stderr or timeout instead of "exited 1 with no output".
// [b] ordinary exact-parent publish/merge control: a normal small repo publishes and converges cleanly.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import type { GitResult } from "../../src/land.ts";
import {
	LAND_CHECKOUT_DEADLINE_ENV, LAND_CHECKOUT_STATUS_DEADLINE_ENV,
	exactParentStatusDetail, exactParentSwitchDetail, landCheckoutDeadlineSeconds, landCheckoutStatusDeadlineMs,
	releaseExactParentCheckout, reusableExactParentCheckout, runExactParentStatusWithRetry, settleExactParentCheckout,
} from "../../src/land-large-repo.ts";
import type { ExactParentReleaseRunners } from "../../src/land.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { commandEnvironment, git, repoRoot, stringEnvironment } from "./private-index-land.helpers.ts";
import { exactParentSetup, type ExactParentSetup } from "./land-exact-parent.helpers.ts";

function gitResult(partial: Partial<GitResult> & { code: number }): GitResult {
	return { out: "", err: "", interrupted: false, timedOut: false, ...partial };
}

test("LANDCLAUDEBIG1 deadlines: env overrides are parsed and bounded", () => {
	expect(landCheckoutDeadlineSeconds({})).toBe(300);
	expect(landCheckoutDeadlineSeconds({ [LAND_CHECKOUT_DEADLINE_ENV]: "0" })).toBe(1);
	expect(landCheckoutDeadlineSeconds({ [LAND_CHECKOUT_DEADLINE_ENV]: "99999" })).toBe(7200);
	expect(landCheckoutDeadlineSeconds({ [LAND_CHECKOUT_DEADLINE_ENV]: "nope" })).toBe(300);
	expect(landCheckoutStatusDeadlineMs({ env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 1 })).toBe(30_000);
	expect(landCheckoutStatusDeadlineMs({ env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 9 })).toBe(120_000);
	expect(landCheckoutStatusDeadlineMs({ env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "99999" }, load: 4 })).toBe(7_200_000);
});

test("LANDCLAUDEBIG1 reuse: an existing exact-parent checkout at the candidate is reused", () => {
	const fixture = ownedTmp("land-large-reuse").path;
	const candidate = "a".repeat(40);
	const other = "b".repeat(40);
	const calls: string[][] = [];
	const git = (cwd: string, args: string[], _timeoutMs: number): GitResult => {
		calls.push([cwd, ...args]);
		return gitResult({ code: 0, out: `${candidate}\n` });
	};
	const rows = [{ name: "exact-parent-aaaaaaaaaaaa", path: fixture, source: "/repo" }];
	expect(reusableExactParentCheckout({ rows, repo: "/repo", name: "exact-parent-aaaaaaaaaaaa", candidate, git, env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" } }))
		.toEqual({ path: fixture });
	expect(calls).toEqual([[fixture, "rev-parse", "--verify", "HEAD^{commit}"]]);
	const mismatch = reusableExactParentCheckout({
		rows, repo: "/repo", name: "exact-parent-aaaaaaaaaaaa", candidate,
		git: () => gitResult({ code: 0, out: `${other}\n` }),
	});
	expect(mismatch).not.toBeNull();
	expect(mismatch !== null && "refusal" in mismatch ? mismatch.refusal : "").toContain(`HEAD is ${other}`);
	const foreign = reusableExactParentCheckout({ rows, repo: "/other", name: "exact-parent-aaaaaaaaaaaa", candidate, git });
	expect(foreign !== null && "refusal" in foreign ? foreign.refusal : "").toContain("belongs to /repo");
	const missing = reusableExactParentCheckout({
		rows: [{ name: "exact-parent-aaaaaaaaaaaa", path: join(fixture, "absent"), source: "/repo" }],
		repo: "/repo", name: "exact-parent-aaaaaaaaaaaa", candidate, git,
	});
	expect(missing !== null && "refusal" in missing ? missing.refusal : "").toContain("is missing");
	expect(reusableExactParentCheckout({ rows: [], repo: "/repo", name: "exact-parent-aaaaaaaaaaaa", candidate, git })).toBeNull();
});

test("LANDCLAUDEBIG1 [a] planted large-repo bound/real-error: a failed status read retries once with a doubled bounded deadline and keeps rc/stderr", () => {
	const deadlines: number[] = [];
	let calls = 0;
	const recovered = runExactParentStatusWithRetry((timeoutMs) => {
		deadlines.push(timeoutMs);
		calls += 1;
		return calls === 1 ? { rc: 1, err: "fatal: slow tree" } : { rc: 0, out: "" };
	}, { env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 1 });
	expect(recovered.attempts).toBe(2);
	expect(recovered.result.rc).toBe(0);
	expect(deadlines).toEqual([30_000, 60_000]);

	const failedDeadlines: number[] = [];
	const failed = runExactParentStatusWithRetry((timeoutMs) => {
		failedDeadlines.push(timeoutMs);
		return { rc: 1, err: "fatal: index lock held" };
	}, { env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 1 });
	expect(failed.attempts).toBe(2);
	expect(failedDeadlines).toEqual([30_000, 60_000]);
	expect(exactParentStatusDetail(failed.result, failed.deadlineMs, failed.attempts))
		.toBe("git status exited 1: fatal: index lock held (2 attempts)");
	const empty = exactParentStatusDetail({ rc: 1 }, 60_000, 2);
	expect(empty).toBe("git status exited 1 with empty stderr after 60 s (2 attempts)");
	expect(empty).not.toContain("with no output");
	expect(exactParentStatusDetail({ rc: 1, timedOut: true }, 60_000, 2)).toBe("git status timed out after 60 s (2 attempts)");
});

test("LANDCLAUDEBIG1 settle: a switch exit 1 is accepted when refs/heads/main already equals the candidate", () => {
	const candidate = "c".repeat(40);
	let switches = 0;
	const switched = gitResult({ code: 1, err: "", subcommand: "switch" });
	const main = gitResult({ code: 0, out: `${candidate}\n`, subcommand: "rev-parse" });
	const settled = settleExactParentCheckout({
		checkout: "/checkout", candidate, inheritedOk: true,
		switchCheckout: () => { switches += 1; return switched; },
		git: () => main,
		env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 1,
	});
	expect(settled.ok).toBe(true);
	expect(switches).toBe(1);
});

test("LANDCLAUDEBIG1 [a] planted large-repo bound/real-error: a failing switch retries once with the raised bounded deadline and reports actual stderr", () => {
	const candidate = "d".repeat(40);
	const deadlines: number[] = [];
	const failedSwitch = { code: 1, out: "", err: "fatal: cannot switch", interrupted: false, timedOut: false, subcommand: "switch", deadlineMs: 0 };
	const settled = settleExactParentCheckout({
		checkout: "/checkout", candidate, inheritedOk: true,
		switchCheckout: (_checkout, _candidate, timeoutMs) => { deadlines.push(timeoutMs); return { ...failedSwitch, deadlineMs: timeoutMs }; },
		git: (_cwd, _args, timeoutMs) => gitResult({ code: 128, err: "fatal: not a git repository", subcommand: "rev-parse", deadlineMs: timeoutMs }),
		env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 1,
	});
	expect(settled.ok).toBe(false);
	expect(deadlines).toEqual([30_000, 60_000]);
	if (!settled.ok) {
		expect(settled.detail).toBe("git switch exited 1: fatal: cannot switch (2 attempts)");
		expect(settled.remediation).toContain("git's own message");
	}
	const timedOut = settleExactParentCheckout({
		checkout: "/checkout", candidate, inheritedOk: true,
		switchCheckout: (_checkout, _candidate, timeoutMs) => gitResult({ code: 1, interrupted: true, timedOut: true, subcommand: "switch", deadlineMs: timeoutMs }),
		git: (_cwd, _args, timeoutMs) => gitResult({ code: 0, out: "", subcommand: "rev-parse", deadlineMs: timeoutMs }),
		env: { [LAND_CHECKOUT_STATUS_DEADLINE_ENV]: "30" }, load: 1,
	});
	expect(timedOut.ok).toBe(false);
	if (!timedOut.ok) expect(timedOut.detail).toBe("git switch timed out after 60 s (2 attempts)");
	const locked = settleExactParentCheckout({
		checkout: "/checkout", candidate, inheritedOk: false, inheritedLock: "refs/heads/main.lock",
		switchCheckout: () => { throw new Error("must not run"); },
		git: () => { throw new Error("must not run"); },
	});
	expect(locked.ok).toBe(false);
	if (!locked.ok) expect(locked.detail).toContain("refs/heads/main.lock");
	expect(exactParentSwitchDetail(gitResult({ code: 1, subcommand: "rev-parse" }), 60_000, 2))
		.toBe("git rev-parse exited 1 with empty stderr after 60 s (2 attempts)");
});

test("LANDCLAUDEBIG1 release: a status failure retries once and names the actual rc and stderr", async () => {
	const candidate = "e".repeat(40);
	const name = `exact-parent-${candidate.slice(0, 12)}`;
	const statusCalls: number[] = [];
	const runners: ExactParentReleaseRunners = {
		git: (_cwd, args, timeoutMs) => {
			if (args[0] === "for-each-ref") return { rc: 0, out: "refs/heads/main\n" };
			if (args[0] === "rev-parse") return { rc: 0, out: `${candidate}\n` };
			statusCalls.push(timeoutMs ?? 0);
			return { rc: 1, out: "", err: "fatal: status read failed", interrupted: false };
		},
		ovnfs: async () => ({ rc: 0, out: "" }),
	};
	const kept = await releaseExactParentCheckout({ repo: "/repo", candidate, name, checkout: "/checkout", runners, load: 1 });
	expect(kept.removed).toBe(false);
	expect(statusCalls.length).toBe(2);
	expect(kept.reason).toContain("git status exited 1: fatal: status read failed (2 attempts)");
	expect(kept.reason).not.toContain("with no output");

	let calls = 0;
	const recovered: ExactParentReleaseRunners = {
		git: (_cwd, args) => {
			if (args[0] === "for-each-ref") return { rc: 0, out: "refs/heads/main\n" };
			if (args[0] === "rev-parse") return { rc: 0, out: `${candidate}\n` };
			calls += 1;
			return calls === 1 ? { rc: 1, out: "", err: "fatal: status busy" } : { rc: 0, out: "" };
		},
		ovnfs: async (args) => ({ rc: 0, out: args[0] === "snap" ? "snap-1\n" : "" }),
	};
	const removed = await releaseExactParentCheckout({ repo: "/repo", candidate, name, checkout: "/checkout", runners: recovered, load: 1 });
	expect(calls).toBe(2);
	expect(removed).toEqual({ removed: true, reason: null, snapshot: null });
}, fixtureDeadlineS() * 1000);

const OVERLAY_DIRS = ["src", "extensions", "config", "installer", "scripts", "skills"] as const;

/** An ovnfs checkout view does not support fs.cpSync's recursive copy, so the tree goes through cp(1). */
function copyTree(from: string, to: string): void {
	const run = runSync(["cp", "-R", from, to], { cwd: repoRoot, env: stringEnvironment(process.env), deadline_s: fixtureDeadlineS(60), max_output_bytes: 1 << 20 });
	if (run.rc !== 0) throw new Error(`cp -R ${from} failed (${String(run.rc)}): ${new TextDecoder().decode(run.stderr)}`);
}

function landOverlayCli(): string {
	const root = ownedTmp("land-large-control", { root: join(repoRoot, "var", "agent-tmp") }).path;
	for (const dir of OVERLAY_DIRS) copyTree(join(repoRoot, dir), join(root, dir));
	copyTree(join(repoRoot, "package.json"), join(root, "package.json"));
	writeFileSync(join(root, "src", "land.ts"), readFileSync(process.env.LANDLEAK_MODULE ?? join(repoRoot, "src", "land.ts")));
	return join(root, "src", "cli.ts");
}

function landThroughOverlay(setup: ExactParentSetup, cli: string) {
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	const run = runFixture(["bun", cli, "land", "--exact-parent", setup.reviewed, "--apply", "--yes", "--json"], {
		cwd: setup.work, env: stringEnvironment(env), floor_s: 120, label: "overlay land",
	});
	const stdout = new TextDecoder().decode(run.stdout);
	const stderr = new TextDecoder().decode(run.stderr);
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(stdout) as Record<string, unknown>;
	} catch {
		throw new Error(`overlay land emitted invalid JSON (status ${String(run.rc)}): ${stdout}\n${stderr}`);
	}
	return { status: run.rc === null || run.rc < 0 ? 1 : run.rc, body, data: body.data as { overall?: string; canonical_catch_up?: { state?: string } }, stderr };
}

test("LANDCLAUDEBIG1 [b] ordinary exact-parent publish/merge control", () => {
	const setup = exactParentSetup();
	const run = landThroughOverlay(setup, landOverlayCli());
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(run.data.overall).toBe("PUSHED");
	expect(git(setup.bare, ["rev-parse", "refs/heads/main"]).trim()).toBe(setup.reviewed);
	expect(run.data.canonical_catch_up?.state).toBe("MERGED");
	expect(existsSync(join(setup.copyRoot, `exact-parent-${setup.reviewed.slice(0, 12)}`))).toBe(false);
}, fixtureDeadlineS(120) * 1000);
