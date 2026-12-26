import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import type * as OperatorSnapshot from "../../src/operator-snapshot.ts";
import type * as FullTestRunner from "../../src/full-test-runner.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// POSTCHECKWORKTREE1 (ompkit-x9msas.116). Both modules are runtime-selected so scripts/plant-parent.sh can point this
// file at the parent's copy (OPERATOR_SNAPSHOT_MODULE / FULL_TEST_RUNNER); a static import cannot express that.
const snap: typeof OperatorSnapshot = await import(process.env.OPERATOR_SNAPSHOT_MODULE ?? "../../src/operator-snapshot.ts");
const runner: typeof FullTestRunner = await import(process.env.FULL_TEST_RUNNER ?? "../../src/full-test-runner.ts");
afterAll(cleanupAllOwnedTmp);

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) { chmodSync(root, 0o700); rmSync(root, { recursive: true, force: true }); }
});

const darwinTest = process.platform === "darwin" ? test : test.skip;
// The live-writer attribution stops at 5,000 paths (MAX_LIVE_WRITER_CANDIDATES); one 13,000-file scratch export
// inside a research repository under the state root went past it on the Studio (0.2.230 update, receipt c667ebaa).
const OUTSIDE_WRITES = 5_200;

function operatorHome() {
	const home = ownedTmp("postcheck-worktree", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	roots.push(home);
	const stateRoot = join(home, ".local", "state", "omp-kit");
	const repo = join(stateRoot, "research", "notes");
	mkdirSync(join(repo, ".git"), { recursive: true });
	writeFileSync(join(repo, "README.md"), "notes\n");
	writeFileSync(join(stateRoot, "kit-state.json"), "{}\n");
	return { home, stateRoot, repo, paths: snap.operatorWatchedPaths(home, stateRoot, []) };
}

const options = { trackRetainedReceipts: true, trackIsolatedState: true, opaqueWorkTrees: true };

function judge(home: string, stateRoot: string, paths: string[], fence: OperatorSnapshot.WriteFence | null, write: () => void) {
	const before = snap.snapshotWatched(paths, options);
	write();
	const after = snap.snapshotWatched(paths, options);
	return snap.compareWatched(before, after, home, undefined,
		runner.liveWriterAttribution(before, after, { stateRoot, fence }), fence);
}

darwinTest("POSTCHECKWORKTREE1: another program writing thousands of files in a git work tree under the state root does not fail the postcheck", () => {
	const { home, stateRoot, repo, paths } = operatorHome();
	const fence = runner.postcheckWriteFence(stateRoot);
	expect(fence).not.toBeNull();
	const result = judge(home, stateRoot, paths, fence, () => {
		const scratch = join(repo, "var", "agent-tmp", "export.1");
		mkdirSync(scratch, { recursive: true });
		for (let i = 0; i < OUTSIDE_WRITES; i++) writeFileSync(join(scratch, `f${i}.md`), `${i}\n`);
	});
	expect(result.changed_paths, JSON.stringify(result.changed_paths.slice(0, 3))).toEqual([]);
	expect(result.incomplete_paths).toEqual([]);
	expect(result.live_state_paths).toContain("~/.local/state/omp-kit/research/notes");
}, fixtureDeadlineS(60) * 1000);

darwinTest("POSTCHECKWORKTREE1: the isolated test cannot write into that work tree, and kit state beside it stays watched", () => {
	const { home, stateRoot, repo, paths } = operatorHome();
	const fence = runner.postcheckWriteFence(stateRoot)!;
	const sandboxed = (cmd: string, ...args: string[]) => runSync(
		[fence.executable, "-p", fence.profile, "/bin/sh", "-c", cmd, "postcheck", ...args], { deadline_s: fixtureDeadlineS() });
	// A candidate's write into the nested repository is refused, so it never lands unseen.
	const planted = sandboxed('printf x > "$1"', join(repo, "planted.md"));
	expect(planted.rc).not.toBe(0);
	expect(new TextDecoder().decode(planted.stderr)).toContain("Operation not permitted");
	expect(existsSync(join(repo, "planted.md"))).toBe(false);
	expect(sandboxed('printf x >> "$1"', join(repo, "README.md")).rc).not.toBe(0);
	// The same opaque recording without a proven fence counts the work tree as unread.
	for (const unproven of [null, runner.kitProducerFence(stateRoot), runner.postcheckWriteFence(join(home, "other-state"))]) {
		expect(judge(home, stateRoot, paths, unproven, () => {}).incomplete_paths).toContain("~/.local/state/omp-kit/research/notes");
	}
	// Outside a work tree nothing changes: with no fence a change to kit state is still an operator-file failure.
	const plain = judge(home, stateRoot, paths, null, () => writeFileSync(join(stateRoot, "kit-state.json"), '{"x":1}\n'));
	expect(plain.changed_paths).toEqual(["~/.local/state/omp-kit/kit-state.json"]);
}, fixtureDeadlineS(30) * 1000);
