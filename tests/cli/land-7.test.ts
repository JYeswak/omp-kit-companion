// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { EXPECTED_SERVICE, LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, fixture, git, hunkSetup, landArgs, patchHold, registerPushCheck, remoteHead, repoRoot, responseCode } from "./private-index-land.helpers.ts";
import { createHash } from "node:crypto";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

/** Install the production shared-main pre-push member: a private-index candidate
 * push is refused, so only a publication from local main itself can pass. */
function installOnMainMember(work: string): void {
	writeFileSync(join(work, ".git", "hooks", "pre-push"),
		readFileSync(join(repoRoot, "scripts", "check-pushed-on-main.sh")), { mode: 0o755 });
}

test("LANDPATCH1 patch mode publishes the reconstructed commit from local main with the on-main member installed", () => {
	const setup = hunkSetup("shift");
	const { work, fakeBin, base, patch } = setup;
	installOnMainMember(work);
	const fresh = remoteHead(work);
	expect(fresh).not.toBe(base);
	// The shared checkout stays stale with unrelated staged and worktree bytes.
	writeFileSync(join(work, "peer.txt"), "staged peer bytes\n");
	git(work, ["add", "peer.txt"]);
	writeFileSync(join(work, "untouched.txt"), "unstaged worktree bytes\n");
	const stagedOid = git(work, ["rev-parse", ":peer.txt"]).trim();
	const statusBefore = git(work, ["status", "--porcelain"]);
	expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(base);
	const run = command(work, ["--patch", patch, "-m", "feat(land): selected hunks [test]", "--apply", "--yes"], patchHold(), {
		amDir: fakeBin,
		gitEnv: { OMP_LAND_CHECK_CONTENT_FILE: setup.checkContent, OMP_LAND_CHECK_ADDED_FILE: setup.checkAdded },
	});
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as {
		overall: string; commit: string; candidate_sha: string; pushed_sha: string; owner: string; paths: string[];
		base: string; localMain: string; check: { status: string; checked_sha: string; pushed_sha: string };
		convergence: { state: string; reason: string | null; applied: boolean; pushed: boolean; published_commits: number; remote_after: string };
	};
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.base).toBe(fresh);
	expect(data.commit).toBe(data.candidate_sha);
	expect(data.pushed_sha).toBe(data.commit);
	expect(data.check.status).toBe("PASS");
	expect(data.check.checked_sha).toBe(data.commit);
	expect(data.check.pushed_sha).toBe(data.commit);
	expect(data.convergence.pushed).toBe(true);
	expect(data.convergence.remote_after).toBe(data.commit);
	// Local main and origin main agree on the published reconstruction.
	expect(git(work, ["rev-parse", "refs/heads/main"]).trim()).toBe(data.commit);
	expect(data.localMain).toBe(data.commit);
	expect(remoteHead(work)).toBe(data.commit);
	expect(git(work, ["show", "-s", "--format=%P", data.commit]).trim()).toBe(fresh);
	expect(git(work, ["show", `${data.commit}:service.txt`])).toBe(EXPECTED_SERVICE);
	expect(git(work, ["show", `${data.commit}:feature/added.txt`])).toBe("caller added file\n");
	// Peer staged and uncommitted bytes on other paths survive exactly.
	expect(git(work, ["rev-parse", ":peer.txt"]).trim()).toBe(stagedOid);
	expect(readFileSync(join(work, "peer.txt"), "utf8")).toBe("staged peer bytes\n");
	expect(readFileSync(join(work, "untouched.txt"), "utf8")).toBe("unstaged worktree bytes\n");
	expect(readFileSync(join(work, "service.txt"), "utf8")).toBe(EXPECTED_SERVICE);
	expect(git(work, ["status", "--porcelain"])).toBe(statusBefore);
});

test("LANDPATCH1 a patch conflicting with a newer main commit is refused naming the path and nothing is pushed", () => {
	const setup = hunkSetup("conflict");
	const { work, fakeBin, base, patch } = setup;
	installOnMainMember(work);
	const originBefore = remoteHead(work);
	expect(originBefore).not.toBe(base);
	const refsBefore = git(work, ["for-each-ref", "refs/heads"]);
	const statusBefore = git(work, ["status", "--porcelain"]);
	const run = command(work, ["--patch", patch, "-m", "feat(land): conflicting selection [test]", "--apply", "--yes"], patchHold(), { amDir: fakeBin });
	expect(run.status).toBe(1);
	expect(responseCode(run.body)).toBe("PATCH_CONFLICT");
	const message = (run.body.errors as { message: string }[])[0]?.message ?? "";
	expect(message).toContain("service.txt");
	expect(remoteHead(work)).toBe(originBefore);
	expect(git(work, ["for-each-ref", "refs/heads"])).toBe(refsBefore);
	expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(base);
	expect(git(work, ["status", "--porcelain"])).toBe(statusBefore);
});

test("LANDPATCH1 a mid-materialization failure restores every patch path byte-identical", () => {
	const setup = hunkSetup("none");
	const { work, fakeBin, base, patch } = setup;
	// Paths land in diff order, so feature/added.txt materializes first: link
	// it (dangling, so only an lstat/readlink snapshot can bring it back) and
	// block service.txt with a non-empty directory so materialization throws
	// midway, after the first path was already written.
	const linkName = join(work, "feature", "added.txt");
	mkdirSync(join(work, "feature"), { recursive: true });
	symlinkSync("nowhere-target.txt", linkName);
	const blockedDir = join(work, "service.txt");
	rmSync(blockedDir);
	mkdirSync(blockedDir, { recursive: true });
	writeFileSync(join(blockedDir, "kept.txt"), "caller keeps this\n");
	const refsBefore = git(work, ["for-each-ref", "refs/heads"]);
	const run = command(work, ["--patch", patch, "-m", "feat(land): blocked materialization [test]", "--apply", "--yes"], patchHold(), { amDir: fakeBin });
	expect(run.status).toBe(77);
	expect(responseCode(run.body)).toBe("LAND_CONSTRUCTION_UNVERIFIED");
	const message = (run.body.errors as { message: string }[])[0]?.message ?? "";
	expect(message).toContain("service.txt");
	expectLandSchema(run.body.data);
	expect(run.body.data).toMatchObject({ overall: "UNRUN", commit: null });
	// The written path came back as the exact same dangling link (not a file,
	// not absent), the blocker dir is intact, and no reconstructed bytes
	// stranded anywhere.
	expect(lstatSync(linkName).isSymbolicLink()).toBe(true);
	expect(readlinkSync(linkName)).toBe("nowhere-target.txt");
	expect(lstatSync(blockedDir).isDirectory()).toBe(true);
	expect(readFileSync(join(blockedDir, "kept.txt"), "utf8")).toBe("caller keeps this\n");
	expect(remoteHead(work)).toBe(base);
	expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(base);
	expect(git(work, ["for-each-ref", "refs/heads"])).toBe(refsBefore);
});

test("HANDOFFPUSHCHECK1 land with a GREEN push-check appends the ledger row for the landed commit; SKIP land appends none", () => {
	const checkBody = "#!/bin/bash\nset -eu\nexit 0\n";
	const expectedSha256 = createHash("sha256").update(checkBody).digest("hex");
	const green = fixture();
	registerPushCheck(green.work, checkBody);
	writeFileSync(join(green.work, "owned.txt"), "base owned\nowner change\n");
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(green.work, landArgs("owned.txt"), hold, { amDir: green.fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; commit: string; candidate_sha: string; pushed_sha: string;
		check: { status: string; sha256: string; checked_sha: string } };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.check.status).toBe("PASS");
	expect(data.pushed_sha).toBe(data.commit);
	const ledger = join(git(green.work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "push-check-runs.jsonl");
	expect(existsSync(ledger)).toBe(true);
	const rows = readFileSync(ledger, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	expect(rows.length).toBe(1);
	const tree = git(green.work, ["rev-parse", "--verify", `${data.commit}^{tree}`]).trim();
	expect(rows[0]).toMatchObject({ version: 1, commit: data.commit, tree, check_sha256: expectedSha256, rc: 0 });
	expect(typeof rows[0].at).toBe("string");
	const skipped = fixture();
	writeFileSync(join(skipped.work, "owned.txt"), "base owned\nowner change\n");
	const skipRun = command(skipped.work, landArgs("owned.txt"), hold, { amDir: skipped.fakeBin });
	expect(skipRun.status, JSON.stringify(skipRun.body)).toBe(0);
	const skipData = skipRun.body.data as { overall: string; check: { status: string } };
	expect(skipData.overall).toBe("PUSHED");
	expect(skipData.check.status).toBe("SKIP");
	const skipLedger = join(git(skipped.work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "push-check-runs.jsonl");
	expect(existsSync(skipLedger)).toBe(false);
});

test("HANDOFFPUSHCHECK1 the push-check runs with its own owned TMPDIR, removed when the check ends", () => {
	// The check records the TMPDIR it saw only when it is a push-check-tmp dir that exists, else fails the land.
	const checkBody = "#!/bin/bash\nset -eu\ncase \"$TMPDIR\" in */push-check-tmp.*) ;; *) exit 3 ;; esac\ntest -d \"$TMPDIR\"\nprintf '%s' \"$TMPDIR\" > \"$OMP_LAND_REPOSITORY/.git/push-check-tmpdir\"\nexit 0\n";
	const f = fixture();
	registerPushCheck(f.work, checkBody);
	writeFileSync(join(f.work, "owned.txt"), "base owned\nowner change\n");
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(f.work, landArgs("owned.txt"), hold, { amDir: f.fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; check: { status: string } };
	expect(data.check.status).toBe("PASS");
	expect(data.overall).toBe("PUSHED");
	const seen = readFileSync(join(f.work, ".git", "push-check-tmpdir"), "utf8");
	expect(seen).toContain("push-check-tmp.");
	expect(existsSync(seen)).toBe(false);
});
