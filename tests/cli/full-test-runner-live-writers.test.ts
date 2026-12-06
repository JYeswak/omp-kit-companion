import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { compareWatched, operatorWatchedPaths, operatorWriteFence, snapshotWatched } from "../../src/operator-snapshot.ts";
import type { WatchedPaths, WriteFence } from "../../src/operator-snapshot.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type * as FullTestRunner from "../../src/full-test-runner.ts";

// KITPRODUCER1 (ompkit-rub5t). FULL_TEST_RUNNER lets scripts/plant-parent.sh point this file at the parent's runner,
// so the specifier is runtime-selected and a static import cannot express it.
const runner: typeof FullTestRunner = await import(process.env.FULL_TEST_RUNNER ?? "../../src/full-test-runner.ts");
afterAll(cleanupAllOwnedTmp);

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) { chmodSync(root, 0o700); rmSync(root, { recursive: true, force: true }); }
});

const darwinTest = process.platform === "darwin" ? test : test.skip;
const LEDGER = "pipeline/chief-169/ompkit-6q8hq.json";
const REGISTRY = "scratch-roots/0123456789abcdef";

function operatorHome() {
	const home = ownedTmp("full-test-live-writers", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	roots.push(home);
	const stateRoot = join(home, ".local", "state", "omp-kit");
	mkdirSync(join(stateRoot, "pipeline", "chief-169"), { recursive: true });
	mkdirSync(join(stateRoot, "scratch-roots"), { recursive: true });
	writeFileSync(join(stateRoot, LEDGER), '{"state":"building"}\n');
	writeFileSync(join(stateRoot, REGISTRY), "[]\n");
	return { home, stateRoot, paths: operatorWatchedPaths(home, stateRoot, []) };
}

/** What the conveyor and the scratch registry do: write a temp file, then rename it over the target. */
function renameWrite(path: string, text: string): void {
	writeFileSync(`${path}.tmp`, text);
	renameSync(`${path}.tmp`, path);
}

function judge(home: string, stateRoot: string, paths: WatchedPaths, fence: WriteFence | null, write: () => void) {
	const before = snapshotWatched(paths);
	write();
	const after = snapshotWatched(paths);
	return compareWatched(before, after, home, undefined, runner.liveWriterAttribution(before, after, { stateRoot, fence }));
}

darwinTest("live producer: conveyor ledgers and the scratch registry rewritten by rename during the run are skipped, not operator-file failures", () => {
	const { home, stateRoot, paths } = operatorHome();
	const fence = runner.kitProducerFence(stateRoot);
	expect(fence).not.toBeNull();
	const result = judge(home, stateRoot, paths, fence, () => {
		renameWrite(join(stateRoot, LEDGER), '{"state":"landed"}\n');
		renameWrite(join(stateRoot, "pipeline", "chief-169", "ompkit-7x3fr.builder.result.json"), "{}\n");
		renameWrite(join(stateRoot, REGISTRY), '["/scratch/a"]\n');
	});
	expect(result.changed_paths, JSON.stringify(result)).toEqual([]);
	expect(result.skipped_live_writer_paths?.map(skip => skip.path)).toEqual([
		"~/.local/state/omp-kit/pipeline/chief-169/ompkit-6q8hq.json",
		"~/.local/state/omp-kit/pipeline/chief-169/ompkit-7x3fr.builder.result.json",
		"~/.local/state/omp-kit/scratch-roots/0123456789abcdef",
	]);
});

darwinTest("live producer: a change beside the namespaces is still an operator-file failure", () => {
	const { home, stateRoot, paths } = operatorHome();
	const fence = runner.kitProducerFence(stateRoot);
	const result = judge(home, stateRoot, paths, fence, () => {
		renameWrite(join(stateRoot, LEDGER), '{"state":"landed"}\n');
		writeFileSync(join(stateRoot, "pipeline.bak"), "{}\n");
		writeFileSync(join(stateRoot, "scratch-roots-extra.json"), "{}\n");
	});
	expect(result.changed_paths).toEqual(["~/.local/state/omp-kit/pipeline.bak", "~/.local/state/omp-kit/scratch-roots-extra.json"]);
});

test("test write: without the producer fence (plain operator fence, no fence, or another state root) a pipeline or registry change fails", () => {
	const { home, stateRoot, paths } = operatorHome();
	const write = () => {
		renameWrite(join(stateRoot, LEDGER), '{"state":"test wrote this"}\n');
		renameWrite(join(stateRoot, REGISTRY), '["/test"]\n');
	};
	const expected = ["~/.local/state/omp-kit/pipeline/chief-169/ompkit-6q8hq.json", "~/.local/state/omp-kit/scratch-roots/0123456789abcdef"];
	const plain = operatorWriteFence(stateRoot);
	const other = runner.kitProducerFence(join(home, "other-state"), "darwin", process.execPath);
	for (const fence of [plain, null, other]) {
		const before = snapshotWatched(paths);
		write();
		const after = snapshotWatched(paths);
		const result = compareWatched(before, after, home, undefined, runner.liveWriterAttribution(before, after, { stateRoot, fence }));
		expect(result.changed_paths, JSON.stringify(fence?.profile)).toEqual(expected);
		renameWrite(join(stateRoot, LEDGER), '{"state":"building"}\n');
		renameWrite(join(stateRoot, REGISTRY), "[]\n");
	}
	expect(runner.kitProducerFence(stateRoot, "linux")).toBeNull();
	expect(runner.kitProducerFence(stateRoot, "darwin", join(home, "no-such-sandbox-exec"))).toBeNull();
});

darwinTest("test write: an isolated-test process cannot write, rename or create under the pipeline or scratch-roots namespaces", () => {
	const { stateRoot } = operatorHome();
	const fence = runner.kitProducerFence(stateRoot)!;
	const sandboxed = (script: string, ...args: string[]) =>
		runSync([fence.executable, "-p", fence.profile, "/bin/sh", "-c", script, "probe", ...args], { deadline_s: fixtureDeadlineS(30) }).rc;
	const ledger = join(stateRoot, LEDGER);
	const registry = join(stateRoot, REGISTRY);
	expect(sandboxed('printf x >> "$1"', ledger)).not.toBe(0);
	expect(sandboxed('printf x > "$1.tmp" && mv "$1.tmp" "$1"', ledger)).not.toBe(0);
	expect(sandboxed('printf x > "$1"', registry)).not.toBe(0);
	expect(sandboxed('mkdir -p "$1"', join(stateRoot, "pipeline", "chief-170"))).not.toBe(0);
	expect(sandboxed('mkdir -p "$1"', join(stateRoot, "pipeline-new", "chief-1"))).toBe(0);
	expect(existsSync(join(stateRoot, "pipeline", "chief-170"))).toBe(false);
	// The rest of the state root stays writable to the test: only the producers' namespaces are fenced.
	expect(sandboxed('printf x > "$1"', join(stateRoot, "unrelated.json"))).toBe(0);
	// The run's recorded profile is the one that was enforced.
	expect(fence.profile).toContain(`(subpath ${JSON.stringify(join(stateRoot, "pipeline"))})`);
});
