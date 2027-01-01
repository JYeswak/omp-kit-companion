// Affected-test source dependencies: src/land.ts src/land-precheck.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convergePublishedTip, preflightCatchUp } from "../../src/converge.ts";
import { canonicalCatchUpPrecheck } from "../../src/land-precheck.ts";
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

/** Hash the shared canonical folder's user-visible bytes plus HEAD/main/index; .git object/ref noise from land's own fetch is excluded. */
function canonicalFingerprint(repo: string): string {
	const hash = createHash("sha256");
	const walk = (dir: string, rel: string): void => {
		for (const name of readdirSync(dir).sort()) {
			if (name === ".git") continue;
			const abs = join(dir, name), path = rel === "" ? name : `${rel}/${name}`, st = lstatSync(abs);
			if (st.isDirectory()) walk(abs, path);
			else if (st.isSymbolicLink()) hash.update(`L\0${path}\0${readlinkSync(abs)}\0`);
			else if (st.isFile()) hash.update(`F\0${path}\0`).update(readFileSync(abs)).update("\0");
		}
	};
	walk(repo, "");
	hash.update(`H\0${git(repo, ["rev-parse", "HEAD"])}\0${git(repo, ["rev-parse", "refs/heads/main"])}\0`);
	hash.update(readFileSync(join(repo, ".git", "index")));
	return hash.digest("hex");
}

/** Local main conflicts with origin/main on shared.txt; candidate touches either an unrelated path or adds local-only.txt. */
function baseConflictSetup(touches: "unrelated" | "new-conflict" = "unrelated") {
	const setup = exactParentSetup();
	const originBase = setup.base;
	writeFileSync(join(setup.work, "shared.txt"), "canonical local\n");
	writeFileSync(join(setup.work, "local-only.txt"), "canonical local only\n");
	git(setup.work, ["add", "--", "shared.txt", "local-only.txt"]);
	git(setup.work, ["commit", "-m", "feat(canonical): local changes conflicting with origin [test]"]);
	const localMain = git(setup.work, ["rev-parse", "main"]).trim();
	git(setup.work, ["switch", "-q", "-c", "origin-advance", originBase]);
	writeFileSync(join(setup.work, "shared.txt"), "origin main\n");
	git(setup.work, ["add", "--", "shared.txt"]);
	git(setup.work, ["commit", "-m", "feat(origin): conflicting advance [test]"]);
	git(setup.work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	const freshBase = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "-c", "candidate", freshBase]);
	writeFileSync(join(setup.work, "candidate.txt"), "candidate work\n");
	if (touches === "new-conflict") writeFileSync(join(setup.work, "local-only.txt"), "candidate local only\n");
	git(setup.work, ["add", "--", ...(touches === "new-conflict" ? ["candidate.txt", "local-only.txt"] : ["candidate.txt"])]);
	git(setup.work, ["commit", "-m", `feat(candidate): ${touches === "new-conflict" ? "added conflict" : "unrelated change"} [test]`]);
	const candidate = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	return { setup, originBase, freshBase, localMain, candidate };
}

const precheckInput = { owner: "test-owner", paths: [], check: {}, phases: {} };

test("GATEPREORDER2 inherited canonical catch-up conflict is advisory, lands and is reported", () => {
	const { setup, freshBase, localMain, candidate } = baseConflictSetup("unrelated");
	const before = canonicalFingerprint(setup.work);
	expect(canonicalCatchUpPrecheck(setup.work, candidate, freshBase, precheckInput)).toBeNull();
	expect(canonicalFingerprint(setup.work)).toBe(before);
	const result = exactParentRun(setup, candidate);
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	const data = result.body.data as { overall: string; pushed_sha: string; canonical_catch_up?: { state: string; conflicts: string[] } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(candidate);
	expect(remoteHead(setup.work)).toBe(candidate);
	expect(data.canonical_catch_up).toEqual({ state: "MERGED", conflicts: ["shared.txt"] });
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(localMain);
	expect(canonicalFingerprint(setup.work)).toBe(before);
});

test("GATEPREORDER2 a candidate-added canonical conflict still refuses before the gate", () => {
	const { setup, freshBase, candidate } = baseConflictSetup("new-conflict");
	const before = canonicalFingerprint(setup.work);
	const direct = canonicalCatchUpPrecheck(setup.work, candidate, freshBase, precheckInput);
	expect(direct?.code, JSON.stringify(direct)).toBe(1);
	expect(direct?.errors?.[0]?.code).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	const directData = direct?.data as { canonical_catch_up?: { conflicts: string[] } };
	expect(directData.canonical_catch_up?.conflicts).toEqual(["local-only.txt", "shared.txt"]);
	expect(String(direct?.errors?.[0]?.message)).toContain("local-only.txt");
	expect(canonicalFingerprint(setup.work)).toBe(before);
	const result = exactParentRun(setup, candidate);
	expect(result.status, JSON.stringify(result.body)).toBe(1);
	expect(responseCode(result.body)).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	const errors = result.body.errors as readonly { message?: string }[] | undefined;
	const message = String(errors?.[0]?.message);
	expect(message).toContain("local-only.txt");
	expect(message).toContain("existing base conflict(s) are advisory");
	expect(remoteHead(setup.work)).toBe(freshBase);
	expectUnpublished(setup, candidate);
	expect(canonicalFingerprint(setup.work)).toBe(before);
});

test("GATEPREORDER2 no canonical conflict precheck still leaves the shared folder byte-identical and land unchanged", () => {
	const setup = exactParentSetup();
	const before = canonicalFingerprint(setup.work);
	expect(canonicalCatchUpPrecheck(setup.work, setup.reviewed, setup.base, precheckInput)).toBeNull();
	expect(canonicalFingerprint(setup.work)).toBe(before);
	const result = exactParentRun(setup, setup.reviewed);
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	const data = result.body.data as { overall: string; pushed_sha: string; canonical_catch_up?: { conflicts: string[] } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(setup.reviewed);
	expect(data.canonical_catch_up?.conflicts).toEqual([]);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
});

test("LANDIDENT1 identical shared-checkout bytes publish untouched and differing bytes refuse by name untouched", async () => {
	const identical = baseConflictSetup("new-conflict");
	const sharedA = join(identical.setup.work, "local-only.txt");
	writeFileSync(sharedA, "candidate local only\n");
	const planted = lstatSync(sharedA);
	const beforeA = canonicalFingerprint(identical.setup.work);
	expect(canonicalCatchUpPrecheck(identical.setup.work, identical.candidate, identical.freshBase, precheckInput)).toBeNull();
	expect(canonicalFingerprint(identical.setup.work)).toBe(beforeA);
	const published = exactParentRun(identical.setup, identical.candidate);
	expect(published.status, JSON.stringify(published.body)).toBe(0);
	const data = published.body.data as { overall: string; pushed_sha: string; canonical_catch_up?: { state: string; conflicts: string[]; untouched?: string[] } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(identical.candidate);
	expect(remoteHead(identical.setup.work)).toBe(identical.candidate);
	expect(readFileSync(sharedA, "utf8")).toBe("candidate local only\n");
	expect(lstatSync(sharedA).ino).toBe(planted.ino);
	expect(lstatSync(sharedA).mtimeMs).toBe(planted.mtimeMs);
	expect(data.canonical_catch_up).toEqual({ state: "MERGED", conflicts: ["shared.txt"], untouched: ["local-only.txt"] });
	expect(canonicalFingerprint(identical.setup.work)).toBe(beforeA);

	const differing = baseConflictSetup("new-conflict");
	const sharedB = join(differing.setup.work, "local-only.txt");
	writeFileSync(sharedB, "different uncommitted bytes\n");
	const plantedB = lstatSync(sharedB);
	const beforeB = canonicalFingerprint(differing.setup.work);
	const direct = canonicalCatchUpPrecheck(differing.setup.work, differing.candidate, differing.freshBase, precheckInput);
	expect(direct?.code, JSON.stringify(direct)).toBe(1);
	expect(direct?.errors?.[0]?.code).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	expect(String(direct?.errors?.[0]?.message)).toContain("local-only.txt");
	const refused = exactParentRun(differing.setup, differing.candidate);
	expect(refused.status, JSON.stringify(refused.body)).toBe(1);
	expect(responseCode(refused.body)).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	const errors = refused.body.errors as readonly { message?: string }[] | undefined;
	expect(String(errors?.[0]?.message)).toContain("local-only.txt");
	expect(remoteHead(differing.setup.work)).toBe(differing.freshBase);
	expectUnpublished(differing.setup, differing.candidate);
	expect(readFileSync(sharedB, "utf8")).toBe("different uncommitted bytes\n");
	expect(lstatSync(sharedB).ino).toBe(plantedB.ino);
	expect(lstatSync(sharedB).mtimeMs).toBe(plantedB.mtimeMs);
	expect(canonicalFingerprint(differing.setup.work)).toBe(beforeB);

	const cleanIdentical = exactParentSetup();
	const reviewedPath = join(cleanIdentical.work, "reviewed.txt");
	writeFileSync(reviewedPath, "reviewed bytes\n");
	const cleanStat = lstatSync(reviewedPath);
	expect(canonicalCatchUpPrecheck(cleanIdentical.work, cleanIdentical.reviewed, cleanIdentical.base, precheckInput)).toBeNull();
	const caught = await convergePublishedTip({ repo: cleanIdentical.work, sha: cleanIdentical.reviewed, lockWaitMs: 0 });
	expect(caught.state).toBe("MERGED");
	expect(caught.applied).toBe(true);
	expect(caught.worktree_written).toBe(0);
	expect(caught.worktree_untouched).toEqual(["reviewed.txt"]);
	expect(caught.conflicts).toEqual([]);
	expect(readFileSync(reviewedPath, "utf8")).toBe("reviewed bytes\n");
	expect(lstatSync(reviewedPath).ino).toBe(cleanStat.ino);
	expect(git(cleanIdentical.work, ["merge-base", "--is-ancestor", cleanIdentical.reviewed, "main"]).trim()).toBe("");
	expect(git(cleanIdentical.work, ["status", "--porcelain", "--", "reviewed.txt"])).toBe("");

	const cleanDiffering = exactParentSetup();
	const differingPath = join(cleanDiffering.work, "reviewed.txt");
	writeFileSync(differingPath, "different shared bytes\n");
	const differingStat = lstatSync(differingPath);
	const refusedClean = await convergePublishedTip({ repo: cleanDiffering.work, sha: cleanDiffering.reviewed, lockWaitMs: 0 });
	expect(refusedClean.state).toBe("REFUSED");
	expect(refusedClean.applied).toBe(false);
	expect(refusedClean.reason).toBe("OVERLAP");
	expect(refusedClean.conflicts).toEqual([{ path: "reviewed.txt", kind: "DIRTY_OVERLAP" }]);
	expect(readFileSync(differingPath, "utf8")).toBe("different shared bytes\n");
	expect(lstatSync(differingPath).ino).toBe(differingStat.ino);
	expect(git(cleanDiffering.work, ["rev-parse", "refs/heads/main"]).trim()).toBe(cleanDiffering.held[1]);

	const modeSetup = exactParentSetup();
	git(modeSetup.work, ["switch", "-q", "-c", "mode-candidate", modeSetup.base]);
	symlinkSync("same-bytes", join(modeSetup.work, "mode.txt"));
	git(modeSetup.work, ["add", "--", "mode.txt"]);
	git(modeSetup.work, ["commit", "-q", "-m", "feat(candidate): symlink mode [test]"]);
	const modeCandidate = git(modeSetup.work, ["rev-parse", "HEAD"]).trim();
	git(modeSetup.work, ["switch", "-q", "main"]);
	writeFileSync(join(modeSetup.work, "mode.txt"), "old-bytes");
	git(modeSetup.work, ["add", "--", "mode.txt"]);
	git(modeSetup.work, ["commit", "-q", "-m", "feat(canonical): regular file [test]"]);
	// Uncommitted regular bytes equal the symlink target bytes: same blob OID, different file kind.
	writeFileSync(join(modeSetup.work, "mode.txt"), "same-bytes");
	const modePre = preflightCatchUp(modeSetup.work, modeCandidate);
	expect(modePre.state).toBe("MERGED");
	expect(modePre.conflicts).toEqual(["mode.txt"]);
	expect(modePre.untouched).toBeUndefined();
	const modePrecheck = canonicalCatchUpPrecheck(modeSetup.work, modeCandidate, modeSetup.base, precheckInput);
	expect(modePrecheck?.errors?.[0]?.code).toBe("LAND_CANONICAL_MERGE_CONFLICT");
	expect(String(modePrecheck?.errors?.[0]?.message)).toContain("mode.txt");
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
