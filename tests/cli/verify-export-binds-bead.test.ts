import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { verifyFixture, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, sh } from "./verify-fixture.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// The specifier is runtime-selected: the planted box sets VERIFY_MODULE to the parent commit's verify.ts.
const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

// VERIFYBIND1 (ompkit-hx1yq): `verify BEAD --export SHA` replayed whatever commit it was handed, so a verifier (or a caller with
// the wrong sha) could close one bead on another bead's commit. The tracker bead here is kit-1.
const BOX = "- [ ] [a] [build] `sh scripts/t.sh` -> 0 fail";

async function land(dir: string, args: string[]): Promise<string> {
	const git = (more: string[]) => sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", ...more], dir);
	await git(["commit", "--allow-empty", "-q", ...args]);
	await git(["push", "-q", "origin", "HEAD:main"]);
	return (await git(["rev-parse", "HEAD"])).trim();
}

async function dry(dir: string, sha: string) {
	const br = fakeBr(inReview(BOX));
	return await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
}

test("VERIFYBIND1: an export whose commit names another bead is refused before replay", async () => {
	const { dir } = await repo("bind-other", {}, true);
	const sha = await land(dir, ["-m", "land the other change [test]", "-m", "Bead: kit-2"]);
	const res = await dry(dir, sha);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
	expect(res.log).toContain("kit-2");
	// VERIFYCLOSEPATH1 (ompkit-bn21u): the refusal names both next actions, because a verification-only bead has no
	// commit to point at and "verify the commit that lands it" is otherwise a dead end.
	expect(res.log).toContain("Next action, one of two");
	// VERIFYCLOSEPATH2: the printed route must run as printed - the tick step comes first (preflight refuses an
	// unticked box) and br close carries the transition comment preflight requires.
	expect(res.log).toContain("br update kit-1 --actor Peer --json --check-acceptance <the box numbers>");
	expect(res.log).toContain("omp-kit preflight close kit-1 --actor Peer --json");
	expect(res.log).toContain("br close kit-1 --actor Peer --json --reason");
	expect(res.log).toContain("--transition-comment");
	expect(res.log).toContain("not a waiver of verification");
});

test("VERIFYBIND1 control: an export whose Bead trailer names this bead replays and passes", async () => {
	const { dir } = await repo("bind-own", {}, true);
	const sha = await land(dir, ["-m", "land this change [test]", "-m", "Bead: kit-1"]);
	const res = await dry(dir, sha);
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true]]);
});

test("VERIFYBIND1: the subject's (id) token binds, and an ancestor of the export in the same release binds", async () => {
	const { dir } = await repo("bind-subject", {}, true);
	await land(dir, ["-m", "fix the thing (kit-1) [test]"]);
	const sha = await land(dir, ["-m", "follow-on work [test]", "-m", "Bead: kit-3"]);
	const res = await dry(dir, sha);
	expect(res.code, res.log).toBe("DRY_RUN");
});

test("VERIFYBIND1: a longer id sharing the prefix does not bind", async () => {
	const { dir } = await repo("bind-prefix", {}, true);
	const sha = await land(dir, ["-m", "land the neighbour [test]", "-m", "Bead: kit-10"]);
	const res = await dry(dir, sha);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
});

test("VERIFYBIND1: a commit naming this bead before the previous release tag does not bind a later export", async () => {
	const { dir } = await repo("bind-tag", {}, true);
	await land(dir, ["-m", "earlier landing [test]", "-m", "Bead: kit-1"]);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "tag", "v1.0.0"], dir);
	const sha = await land(dir, ["-m", "unrelated later landing [test]", "-m", "Bead: kit-2"]);
	const res = await dry(dir, sha);
	expect(res.code, res.log).toBe("EXPORT_NOT_BEAD_COMMIT");
	expect(res.log).toContain("v1.0.0");
});
