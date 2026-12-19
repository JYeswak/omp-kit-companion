import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { verifyFixture, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, sh } from "./verify-fixture.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// The specifier is runtime-selected: the planted box sets VERIFY_MODULE to the parent commit's verify.ts.
const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

// VERIFYSHALLOW1 (ompkit-t4l8s): the real canonical repository is shallow and its local main lags origin/main. `git clone --shared` of a
// shallow source ignores --shared and fetches only refs/heads, so an export sha that only origin/main reaches was missing (EXPORT_FAILED).

test("VERIFYSHALLOW1: a shallow source whose local main is behind origin/main exports a sha only origin/main reaches", async () => {
	const { dir: upstream } = await repo("shallow-upstream", { "marker.txt": "root-marker\n" }, true);
	const marker = join(upstream, "scripts", "marker.txt");
	writeFileSync(marker, "parent-marker\n");
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-am", "parent [test]"], upstream);
	// The source is a depth-1 clone: its history boundary sits at the parent commit.
	const source = join(upstream, "..", "shallow-source");
	await sh(["git", "clone", "-q", "--depth", "1", "--no-local", "--branch", "main", `file://${upstream}`, source], upstream);
	const localMain = (await sh(["git", "rev-parse", "main"], source)).trim();
	// The export commit lands upstream and reaches the source only as origin/main, never as its local main.
	writeFileSync(marker, "child-marker\n");
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-am", "child [test]"], upstream);
	const sha = (await sh(["git", "rev-parse", "HEAD"], upstream)).trim();
	await sh(["git", "fetch", "-q", "--depth", "2", "origin", "main"], source);
	expect((await sh(["git", "rev-parse", "--is-shallow-repository"], source)).trim()).toBe("true");
	expect((await sh(["git", "rev-parse", "refs/remotes/origin/main"], source)).trim()).toBe(sha);
	expect((await sh(["git", "rev-parse", "main"], source)).trim()).toBe(localMain);
	expect(localMain).not.toBe(sha);

	const br = fakeBr(inReview([
		"- [ ] [a] [build] the export is the sha: `git rev-parse HEAD` -> prints " + sha,
		"- [ ] [b] [build] a box reads the parent commit: `git show HEAD~1:scripts/marker.txt` -> prints parent-marker",
		"- [ ] [c] [build] origin/main resolves: `git rev-parse refs/remotes/origin/main` -> prints " + sha,
		"- [ ] [d] [build] the export has no remote: `test -z \"$(git remote)\" && echo no-remote` -> prints no-remote",
		"- [ ] [e] [build] the source's history boundary is kept: `git rev-parse --is-shallow-repository` -> prints true",
	].join("\n")));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: source, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true], ["c", true], ["d", true], ["e", true]]);
});

// With alternates, a source that lacks a blob (a partial clone) makes `git checkout` print `error: unable to read ...` yet exit 0. The
// incomplete tree must refuse as EXPORT_FAILED, never be judged: a `test ! -f` box would pass on the missing file.
test("VERIFYSHALLOW1: a blobless partial-clone source refuses the export instead of replaying an incomplete tree", async () => {
	const { dir: upstream, sha } = await repo("blobless-upstream", { "marker.txt": "present-marker\n" }, true);
	await sh(["git", "config", "uploadpack.allowFilter", "true"], upstream);
	await sh(["git", "config", "uploadpack.allowAnySHA1InWant", "true"], upstream);
	const source = join(upstream, "..", "blobless-source");
	await sh(["git", "clone", "-q", "--no-checkout", "--filter=blob:none", "--no-local", "--branch", "main", `file://${upstream}`, source], upstream);
	expect((await sh(["git", "rev-parse", "refs/remotes/origin/main"], source)).trim()).toBe(sha);
	const br = fakeBr(inReview("- [ ] [a] [build] the file is absent: `test ! -f scripts/marker.txt && echo absent` -> prints absent"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: source, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("EXPORT_FAILED");
	expect(res.log).toContain("export checkout is incomplete");
	expect(res.replays).toEqual([]);
});
