// Affected-test source dependencies: src/land.ts src/land-precheck.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, git, hunkSetup, patchHold, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";
import { HOOK_MARKER, LAND_RUN_FLOOR_MS, expectPublished, landPatch } from "./land-deadline.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

function conflictingCanonicalSetup() {
	const setup = exactParentSetup();
	const gateLog = join(scratch, `gate-precheck-${globalThis.fixtureNumber++}.log`);
	writeExactParentGate(setup.work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`, gateLog);
	// Canonical main adds its own reviewed.txt, so merging the reviewed candidate conflicts on that path.
	writeFileSync(join(setup.work, "reviewed.txt"), "canonical checkout divergence\n");
	git(setup.work, ["add", "--", "reviewed.txt"]);
	git(setup.work, ["commit", "-m", "feat(canonical): conflicting local main commit [test]"]);
	return { setup, gateLog };
}

test("refuses before the gate when the canonical catch-up conflicts", () => {
	const { setup, gateLog } = conflictingCanonicalSetup();
	const result = exactParentRun(setup, setup.reviewed);
	expect(existsSync(gateLog), "PLANT_PRECHECK=off must let the planted conflict reach the fresh gate").toBe(false);
	expect(result.status, JSON.stringify(result.body)).toBe(1);
	expect(responseCode(result.body)).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});

test("precheck refusal reports the canonical conflicts", () => {
	const { setup, gateLog } = conflictingCanonicalSetup();
	const result = exactParentRun(setup, setup.reviewed);
	expect(responseCode(result.body)).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	const data = result.body.data as {
		canonical_catch_up?: { state: string; conflicts: string[] };
		checkout_divergence?: { ahead: number; behind: number; dirty_paths: string[] };
		precheck_elapsed_ms?: number;
		timing_ms?: { attempts: Record<string, number>[] };
	};
	expect(data.canonical_catch_up).toEqual({ state: "MERGED", conflicts: ["reviewed.txt"] });
	expect(data.checkout_divergence).toEqual({ ahead: 3, behind: 0, dirty_paths: [] });
	const message = String((result.body.errors as { message?: string }[])[0]?.message);
	expect(message).toContain("reviewed.txt");
	expect(message).toContain("3 ahead and 0 behind origin/main");
	expect(message).toContain("the fresh gate did not run");
	expect(typeof data.precheck_elapsed_ms).toBe("number");
	expect(data.precheck_elapsed_ms!).toBeGreaterThanOrEqual(0);
	const attempt = data.timing_ms?.attempts[0];
	expect(attempt?.preflight).toBeGreaterThanOrEqual(0);
	expect(attempt).not.toHaveProperty("admission");
	expect(attempt).not.toHaveProperty("parent_export");
	expect(existsSync(gateLog)).toBe(false);
});

test("land --message-file publishes the file's message and refuses empty or oversize files", () => {
	const setup = hunkSetup("none");
	const messageFile = join(setup.work, ".git", "test-land-message");
	const args = ["--patch", setup.patch, "--message-file", messageFile, "--apply", "--yes"];
	const options = { amDir: setup.fakeBin, gitEnv: {
		OMP_LAND_CHECK_CONTENT_FILE: setup.checkContent,
		OMP_LAND_CHECK_ADDED_FILE: setup.checkAdded,
	} };
	for (const text of ["", " \n", "m".repeat(65537)]) {
		writeFileSync(messageFile, text);
		const rejected = command(setup.work, args, patchHold(), options);
		expect(responseCode(rejected.body), JSON.stringify(rejected.body)).toBe("LAND_MESSAGE_REQUIRED");
		expect(remoteHead(setup.work)).toBe(setup.base);
	}
	const subject = "fix(land): load the commit message from a file [test]";
	const body = "This body came from the file.";
	writeFileSync(messageFile, [subject, "", body, ""].join("\n"));
	expectPublished(setup, command(setup.work, args, patchHold(), options));
	expect(git(setup.work, ["show", "-s", "--format=%B", remoteHead(setup.work)])).toContain([subject, "", body].join("\n"));
});

for (const hookSeconds of [3, 0]) {
	test(`LANDGITDEADLINE1 pre-commit sleeping ${hookSeconds} s ${hookSeconds ? "reports the commit deadline" : "publishes within the commit deadline"}`, () => {
		const setup = hunkSetup("none");
		const hook = join(setup.work, ".git", "hooks", "pre-commit");
		writeFileSync(hook, `#!/bin/sh\nsleep ${hookSeconds}\n`);
		chmodSync(hook, 0o755);
		const result = command(setup.work, ["--patch", setup.patch, "--message", "feat(land): commit deadline [test]", "--apply", "--yes"], patchHold(), {
			amDir: setup.fakeBin,
			timeoutMs: LAND_RUN_FLOOR_MS,
			gitEnv: {
				OMP_LAND_CHECK_CONTENT_FILE: setup.checkContent,
				OMP_LAND_CHECK_ADDED_FILE: setup.checkAdded,
				OMP_KIT_LAND_COMMIT_DEADLINE_S: "1",
			},
		});
		if (hookSeconds === 0) {
			expectPublished(setup, result);
			return;
		}
		expect(result.status, JSON.stringify(result.body)).toBe(77);
		expect(responseCode(result.body)).toBe("LAND_COMMIT_TIMEOUT");
		const error = (result.body.errors as { message: string; remediation: string }[])[0]!;
		expect(error.message).toContain("1 s");
		expect(error.message).toContain("commit hooks may still be running");
		expect(error.remediation).toContain("git log -1");
		expect(error.remediation).toContain("reflog");
		expect(error.remediation).toContain("OMP_KIT_LAND_COMMIT_DEADLINE_S");
		expect(remoteHead(setup.work)).toBe(setup.base);
	});
}

test("LANDPUSH1 a pre-push hook slower than the general git bound still publishes within an overridden push deadline", () => {
	const { setup, run } = landPatch(Math.min(7200, Math.ceil(fixtureDeadlineS(20))));
	expectPublished(setup, run(3));
});

test("LANDPUSH1 a pre-push hook past the push deadline reports LAND_PUBLICATION_UNVERIFIED naming the deadline and the hook log", () => {
	// Under load git can take seconds to reach the hook, so the deadline scales (6..24 s) and the hook,
	// which kitlib reaps at the deadline, sleeps well past it.
	const deadlineS = Math.ceil(fixtureDeadlineS(6));
	const { setup, run } = landPatch(deadlineS);
	const result = run(deadlineS * 3);
	expect(result.status, JSON.stringify(result.body)).toBe(77);
	expect(responseCode(result.body)).toBe("LAND_PUBLICATION_UNVERIFIED");
	const message = String((result.body.errors as { message?: string }[])[0]?.message);
	expect(message).toContain(`pre-push hook was still running after ${deadlineS} s`);
	expect(message).toContain("OMP_KIT_LAND_PUSH_DEADLINE_S");
	const log = /hook log: (\S+\.log);/.exec(message)?.[1];
	expect(log, message).toBeDefined();
	expect(log!.startsWith(join(git(setup.work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "land-push"))).toBe(true);
	expect(existsSync(log!)).toBe(true);
	expect(readFileSync(log!, "utf8")).toContain(HOOK_MARKER);
	expect(git(setup.work, ["ls-remote", "origin", "refs/heads/main"]).split("\t")[0]).toBe(setup.base);
});
