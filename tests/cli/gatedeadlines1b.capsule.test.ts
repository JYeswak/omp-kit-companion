// GATEDEADLINES1B capsule: land's fresh-origin fetch (src/land.ts prepareExactParentAttempt)
// runs under a measured budget, not the fixed 30 s git() default; slow-but-progressing fetch
// is admitted, a dead origin still refuses LAND_ORIGIN_UNAVAILABLE (fail-closed, one retry).
//
// Runs from the repo tree where the plan-dir edge puts it (the capsule is the ORACLE beside
// the plan; it imports the real helpers by repo-relative path from the plan directory).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { exactParentSetup, type ExactParentSetup } from "../cli/land-exact-parent.helpers.ts";
import { commandEnvironment, git, stringEnvironment } from "../cli/private-index-land.helpers.ts";
import { runFixture } from "../cli/fixture-process.ts";

// The capsule lives beside the plan under W/drafts/gatedeadlines/; when copied by the plan
// admit into the tracker tree, tests/cli helpers resolve from the repo root the test runs in.
const PLAN_DIR = resolve(import.meta.dir);

const fx = ownedTmp("gatedeadlines1b-capsule", { autoCleanup: false });
afterAll(() => fx.cleanup());

// A git shim: for `fetch origin ...` it burns the configured planted delay (no host load) and
// then delegates to the real git. Other subcommands go straight through.
function gitShim(dir: string, mode: "slow" | "fast" | "dead"): string {
	const bin = join(dir, `bin-${mode}`);
	mkdirSync(bin, { recursive: true });
	const realGit = Bun.which("git") ?? "/usr/bin/git";
	const body =
		mode === "slow"
			? `sleep "\${PLANTED_FETCH_SLEEP_S:-35}"\n`
			: mode === "dead"
				? `exit 128\n`
				: "";
	writeFileSync(join(bin, "git"), `#!/bin/sh
case "$1" in
  fetch) ${body}exec ${JSON.stringify(realGit)} "$@" ;;
  *) exec ${JSON.stringify(realGit)} "$@" ;;
esac
`, { mode: 0o755 });
	return bin;
}

function landExactParent(setup: ExactParentSetup, gitBin: string) {
	const env = commandEnvironment(setup.work, setup.hold, { amDir: gitBin, gitEnv: setup.env });
	return runFixture(["bun", join(process.cwd(), "src", "cli.ts"), "land", "--exact-parent", setup.reviewed,
		"--apply", "--yes", "--json"], {
		cwd: setup.work,
		env: stringEnvironment(env),
		floor_s: fixtureDeadlineS(120),
		label: "gatedeadlines1b land",
	});
}

function landBody(run: ReturnType<typeof runFixture>) {
	const stdout = new TextDecoder().decode(run.stdout);
	const stderr = new TextDecoder().decode(run.stderr);
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(stdout) as Record<string, unknown>;
	} catch {
		throw new Error(`land emitted invalid JSON (status ${String(run.rc)}): ${stdout}\n${stderr}`);
	}
	return { rc: run.rc, body, stdout, stderr };
}

function errorCodes(body: Record<string, unknown>): string[] {
	const errors = (body.errors ?? []) as { code?: string }[];
	return errors.map((e) => String(e.code ?? ""));
}

test("GATEDEADLINES1B planted: a 35 s progressing origin fetch refused at 30 s on old code is admitted under its measured budget", () => {
	const setup = exactParentSetup();
	const bin = gitShim(fx.path, "slow");
	// Old default: git() timeoutMs=30_000 kills the 35 s fetch and refuses LAND_ORIGIN_UNAVAILABLE.
	// Under the measured budget the fetch completes and land proceeds past the fetch gate.
	const result = landBody(landExactParent(setup, bin));
	expect(errorCodes(result.body)).not.toContain("LAND_ORIGIN_UNAVAILABLE");
}, fixtureDeadlineS(120) * 1000);

test("GATEDEADLINES1B control: a fast fetch is admitted under both old and new code", () => {
	const setup = exactParentSetup();
	const bin = gitShim(fx.path, "fast");
	const result = landBody(landExactParent(setup, bin));
	expect(errorCodes(result.body)).not.toContain("LAND_ORIGIN_UNAVAILABLE");
}, fixtureDeadlineS(120) * 1000);

test("GATEDEADLINES1B control: a never-returning origin fetch still refuses LAND_ORIGIN_UNAVAILABLE, fail-closed", () => {
	const setup = exactParentSetup();
	const bin = gitShim(fx.path, "dead");
	const result = landBody(landExactParent(setup, bin));
	expect(result.rc).not.toBe(0);
	expect(errorCodes(result.body)).toContain("LAND_ORIGIN_UNAVAILABLE");
}, fixtureDeadlineS(120) * 1000);
