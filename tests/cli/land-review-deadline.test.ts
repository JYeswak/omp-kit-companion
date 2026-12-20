// Affected-test source dependencies: src/land.ts
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const repo = join(import.meta.dir, "../..");

function runReviewer(timeout: string | undefined, command: string) {
	const scratch = ownedTmp("land-review-deadline-test");
	try {
		writeFileSync(join(scratch.path, "omp"), `#!/bin/sh\n${command}\n`, { mode: 0o700 });
		const run = runFixture([process.execPath, "--no-env-file", "-e", `
			// plant-parent.sh selects the parent module at runtime.
			const { defaultLandReviewDeps } = await import(process.env.LAND_MODULE_PATH ?? "./src/land.ts");
			console.log(JSON.stringify(defaultLandReviewDeps.runReviewer("Review this fixture")));
		`], {
			cwd: repo,
			env: {
				PATH: `${scratch.path}:/usr/bin:/bin`,
				TMPDIR: scratch.path,
				LAND_MODULE_PATH: process.env.LAND_MODULE_PATH ?? join(repo, "src/land.ts"),
				OMP_KIT_LAND_REVIEW_TIMEOUT_S: timeout,
			},
		});
		expect(run.rc, new TextDecoder().decode(run.stderr)).toBe(0);
		return JSON.parse(new TextDecoder().decode(run.stdout));
	} finally {
		scratch.cleanup();
	}
}

const acceptReview = "printf 'VERDICT: LAND\\n'";

test("review deadline control uses the default and honors a longer configured deadline", () => {
	for (const [timeout, expected] of [[undefined, 300], ["600", 600], ["0", 300], ["1.5", 300]] as const) {
		expect(runReviewer(timeout, acceptReview)).toEqual({
			ok: true,
			text: "VERDICT: LAND\n",
			summary: `independent omp -p (rc 0, deadline ${expected}s)`,
		});
	}
}, fixtureDeadlineS(12) * 1000);

test("review deadline planted refuses a slow reviewer naming the configured 1 s and elapsed time", () => {
	// exec keeps this a single process; on the old 300 s limit it exits normally.
	const result = runReviewer("1", "exec sleep 2");
	expect(result.ok).toBe(false);
	expect(result.finding).toContain("configured 1 s deadline");
	expect(result.finding).toMatch(/elapsed \d+\.\d{2} s/);
}, fixtureDeadlineS(10) * 1000);

test("review auto directs clean committed checkouts to the exact-parent route", () => {
	const scratch = ownedTmp("land-review-clean-test");
	try {
		const checkout = join(scratch.path, "checkout");
		mkdirSync(checkout);
		const env = { PATH: "/usr/bin:/bin", GIT_CEILING_DIRECTORIES: scratch.path, HOME: scratch.path };
		const gitOptions = { cwd: checkout, env };
		expect(runFixture(["git", "init", "-q"], gitOptions).rc).toBe(0);
		expect(runFixture(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
			"commit", "--quiet", "--allow-empty", "-m", "candidate"], gitOptions).rc).toBe(0);

		const run = runFixture([process.execPath, "--no-env-file", "-e", `
			import { defaultLandReviewDeps, landReviewAutoCommand } from "./src/land.ts";
			const flags = new Map([["--review", "auto"], ["--checkout", "fixture"],
				["--bead", "TEST-1"], ["--message", "fixture [test]"]]);
			console.log(JSON.stringify(await landReviewAutoCommand(process.env.CHECKOUT, { flags },
				{ ...defaultLandReviewDeps, checkoutDir: () => process.env.CHECKOUT })));
		`], {
			cwd: repo, env: { ...env, CHECKOUT: checkout, TMPDIR: scratch.path, AGENT_NAME: "Fixture", TMUX_PANE: "%1" },
		});
		expect(run.rc, new TextDecoder().decode(run.stderr)).toBe(0);
		const result = JSON.parse(new TextDecoder().decode(run.stdout));
		expect(result.code).toBe(1);
		expect(result.errors[0].code).toBe("COMMIT_GATE_REFUSED");
		expect(result.data.review.findings[0]).toContain("does not review committed candidates");
		expect(result.data.review.findings[0]).toContain("land --exact-parent");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);
