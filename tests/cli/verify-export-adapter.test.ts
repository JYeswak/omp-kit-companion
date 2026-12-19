import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { verifyFixture, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, sh } from "./verify-fixture.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// The specifier is runtime-selected: the planted box sets VERIFY_MODULE to the parent commit's verify.ts.
const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
// The export's scratch root is GRADE_WAVE_SCRATCH when set (src/verify.ts), else the canonical repository's var/agent-tmp. Replayed inside
// `omp-kit verify` (or a grade wave) the variable names the OUTER run's scratch, so the inner verifyBead would put its export there, not
// under the fixture repo these tests expect. The fixture suite is installed first (it still places its own scratch under the caller's
// root); then the variable is dropped for the inner verifies and restored afterwards, so the result is the same inside and outside a replay.
let callerScratch: string | undefined;
beforeAll(() => {
	installFixtureIdentity();
	callerScratch = process.env.GRADE_WAVE_SCRATCH;
	delete process.env.GRADE_WAVE_SCRATCH;
});
afterAll(() => {
	if (callerScratch === undefined) delete process.env.GRADE_WAVE_SCRATCH; else process.env.GRADE_WAVE_SCRATCH = callerScratch;
	restoreFixtureIdentity();
});

// VERIFYGITLESS1 (ompkit-uxtod): verify's export used to be a history-less `git archive`. A box that reads the parent
// (`git show HEAD~1:<file>`, every pipeline planted box) or runs a script through the runtime adapter's source-checkout
// fallback (scripts/runtime-adapter.sh: `[ -e "$ROOT/.git" ] || die ...`) could not be replayed there.

/** The real adapter's own guard line, in a stand-in that keeps its ROOT derivation: the fixture needs no packaged bun. */
function adapterStandIn(): string {
	const real = readFileSync(join(import.meta.dir, "..", "..", "scripts", "runtime-adapter.sh"), "utf8").split("\n");
	const guard = real.find(line => line.startsWith('[ -e "$ROOT/.git" ]'));
	expect(guard).toBeDefined();
	const head = real.slice(0, real.findIndex(line => line.startsWith("die()")) + 4);
	return `${head.join("\n")}\n${guard}\necho adapter-fallback-ok\n`;
}

/** A published repo whose HEAD commit rewrites scripts/marker.txt, so HEAD~1 holds different bytes than HEAD. */
async function twoCommitRepo(name: string): Promise<{ dir: string; sha: string }> {
	const { dir } = await repo(name, { "marker.txt": "parent-marker\n", "adapter-probe.sh": adapterStandIn() }, true);
	writeFileSync(join(dir, "scripts", "marker.txt"), "child-marker\n");
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-am", "child [test]"], dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], dir);
	return { dir, sha: (await sh(["git", "rev-parse", "HEAD"], dir)).trim() };
}

const BOXES = [
	"- [ ] [a] [build] a box reads the parent commit: `git show HEAD~1:scripts/marker.txt` -> prints parent-marker",
	"- [ ] [b] [build] the export is its own git checkout: `test \"$(git rev-parse --show-toplevel)\" = \"$(pwd -P)\" && echo toplevel-ok` -> prints toplevel-ok",
	"- [ ] [c] [build] the checkout is detached at the sha: `git symbolic-ref -q HEAD || echo detached` -> prints detached",
	"- [ ] [d] [build] the runtime adapter's source-checkout fallback is reachable: `sh scripts/adapter-probe.sh` -> prints adapter-fallback-ok",
].join("\n");

test("VERIFYGITLESS1: verify's replay sees HEAD~1 and the adapter's source-checkout fallback in a detached clone of its own", async () => {
	const { dir, sha } = await twoCommitRepo("export-adapter");
	const br = fakeBr(inReview(BOXES));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true], ["c", true], ["d", true]]);
	expect(res.log).toContain(`exported ${sha} to `);
});

/** A git toplevel to name as an ovnfs source (the export scratch goes under its var/agent-tmp). */
async function sourceRepo(dir: string, name: string): Promise<string> {
	const path = join(dir, "..", name);
	mkdirSync(path, { recursive: true });
	await sh(["git", "init", "-q", path], dir);
	return realpathSync(path);
}

const PARENT_BOX = "- [ ] [a] [build] a box reads the parent commit: `git show HEAD~1:scripts/marker.txt` -> prints parent-marker";

test("VERIFYGITLESS1: a repo that names an ovnfs source puts the export under that canonical repository's var/agent-tmp", async () => {
	const { dir, sha } = await twoCommitRepo("export-canonical");
	const canonical = await sourceRepo(dir, "canonical-source");
	await sh(["git", "config", "--local", "ovnfs.source", canonical], dir);
	const br = fakeBr(inReview(PARENT_BOX));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => r.pass)).toEqual([true]);
	expect(res.log).toContain(`${canonical}/var/agent-tmp/`);
	expect(res.log).not.toContain(`${dir}/var/agent-tmp/`);
});

test("VERIFYGITLESS1: a global ovnfs.source, and a local one that is not a git toplevel, are ignored", async () => {
	const { dir, sha } = await twoCommitRepo("export-ignored-source");
	const globalSource = await sourceRepo(dir, "global-source");
	const global = join(dir, "..", "global-gitconfig");
	writeFileSync(global, `[ovnfs]\n\tsource = ${globalSource}\n`);
	const br = fakeBr(inReview(PARENT_BOX));
	const viaGlobal = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: { ...br.env, GIT_CONFIG_GLOBAL: global }, trackerRepo: br.trackerRepo, dryRun: true });
	expect(viaGlobal.code, viaGlobal.log).toBe("DRY_RUN");
	expect(viaGlobal.log).toContain(`${dir}/var/agent-tmp/`);
	expect(viaGlobal.log).not.toContain(globalSource);

	// Inside the repo's own tree but not its toplevel, and a plain directory: neither is a canonical repository.
	const notTop = join(dir, "scripts");
	const plain = join(dir, "..", "plain-dir");
	mkdirSync(plain, { recursive: true });
	for (const bad of [notTop, plain, "relative/path"]) {
		await sh(["git", "config", "--local", "ovnfs.source", bad], dir);
		const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
		expect(res.code, res.log).toBe("DRY_RUN");
		expect(res.log).toContain(`${dir}/var/agent-tmp/`);
	}
});

test("VERIFYGITLESS1: the export has no remote, so a box's push fails and neither the source nor its remote gains a ref; origin/main stays readable", async () => {
	const { dir, sha } = await twoCommitRepo("export-push");
	const remote = (await sh(["git", "remote", "get-url", "origin"], dir)).trim();
	const refs = async () => [await sh(["git", "for-each-ref"], dir), await sh(["git", "--git-dir", remote, "for-each-ref"], dir)];
	const before = await refs();
	const originMain = (await sh(["git", "rev-parse", "refs/remotes/origin/main"], dir)).trim();
	const br = fakeBr(inReview([
		"- [ ] [a] [build] a push to origin fails in the export: `git push origin HEAD:refs/heads/x || echo push-refused` -> prints push-refused",
		"- [ ] [b] [build] the export has no remote: `test -z \"$(git remote)\" && echo no-remote` -> prints no-remote",
		`- [ ] [c] [build] origin/main is still readable: \`git rev-parse refs/remotes/origin/main\` -> prints ${originMain}`,
	].join("\n")));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true], ["c", true]]);
	expect(await refs()).toEqual(before);
	expect(before[1]).not.toContain("refs/heads/x");
});
