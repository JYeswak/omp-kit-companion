import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { compareWatched, liveWriterPaths, operatorWatchedPaths, operatorWriteFence, snapshotWatched } from "../../src/operator-snapshot.ts";
import type { WatchedPaths, WriteFence } from "../../src/operator-snapshot.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { retainStateLedgers } from "../../src/ledger-retain.ts";
import * as services from "../../src/service.ts";
import { acquireRunLock } from "../../src/service-run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixtureLauncherTableBin } from "./launcher-table-fixture.ts";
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

darwinTest("POSTCHECKAGENT1 attributes native state writes only behind the real operator-state fence", () => {
	const { home, stateRoot, paths } = operatorHome();
	const retirement = join(stateRoot, "scratch-retirement");
	const intent = join(retirement, "a".repeat(64));
	const linked = join(stateRoot, "linked.json");
	const linkedProducer = join(stateRoot, "scratch-roots", "producer-hardlink.json");
	const alias = join(home, "outside-hard-link");
	const neighbor = join(home, ".agents", "rules", "outside-state.md");
	mkdirSync(join(neighbor, ".."), { recursive: true });
	writeFileSync(linked, "before\n");
	linkSync(linked, alias);
	linkSync(linked, linkedProducer); // Previously attributed by the legacy namespace rule.
	// The immutable parent has only the narrow producer fence; exercise its actual policy.
	const fence = (runner.postcheckWriteFence?.(stateRoot) ?? runner.kitProducerFence(stateRoot))!;
	const sandboxed = (cmd: string, ...args: string[]) => runSync(
		[fence.executable, "-p", fence.profile, "/bin/sh", "-c", cmd, "postcheck", ...args],
		{ deadline_s: fixtureDeadlineS() },
	);
	const before = snapshotWatched(paths, { trackIsolatedState: true });
	const mkdir = sandboxed('mkdir "$1"', retirement);
	expect(mkdir.rc).not.toBe(0);
	expect(new TextDecoder().decode(mkdir.stderr)).toContain("Operation not permitted");
	expect(existsSync(retirement)).toBe(false);
	mkdirSync(retirement);
	renameWrite(intent, "outside retirement intent");
	expect(sandboxed('printf x >> "$1"', intent).rc).not.toBe(0);
	expect(sandboxed('mv "$1" "$2"', stateRoot, join(stateRoot, "../moved-state")).rc).not.toBe(0);
	expect(sandboxed('ln "$1" "$2"', intent, join(home, "sandbox-link")).rc).not.toBe(0);
	// Existing hard links prove that a pathname fence alone cannot authenticate the write.
	expect(sandboxed('printf x >> "$1"', alias).rc).toBe(0);
	expect(sandboxed('printf x > "$1"', neighbor).rc).toBe(0);
	symlinkSync(neighbor, join(stateRoot, "state-alias"));
	const after = snapshotWatched(paths, { trackIsolatedState: true });
	const compare = (applied: WriteFence | null) => compareWatched(before, after, home, undefined,
		runner.liveWriterAttribution(before, after, { stateRoot, fence: applied }));
	const observed = compare(fence);
	expect(observed.changed_paths).toEqual([
		"~/.agents/rules/outside-state.md",
		"~/.local/state/omp-kit/linked.json",
		"~/.local/state/omp-kit/scratch-roots/producer-hardlink.json",
		"~/.local/state/omp-kit/state-alias",
	]);
	expect(observed.skipped_live_writer_paths?.map(row => row.path)).toEqual([
		"~/.local/state/omp-kit/scratch-retirement",
		`~/.local/state/omp-kit/scratch-retirement/${"a".repeat(64)}`,
	]);
	const wrong = runner.postcheckWriteFence(join(home, "other-state"));
	for (const invalid of [null, wrong, runner.kitProducerFence(stateRoot)]) {
		expect(compare(invalid).changed_paths).toContain("~/.local/state/omp-kit/scratch-retirement");
	}
}, fixtureDeadlineS(30) * 1000);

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

darwinTest("GATECHURN2: a gate-work tree past 5,000 changed paths and its tracked symlink are producer churn; an independently fenced state-root holder still attributes; a hard link inside it and a symlink outside the namespaces still fail", async () => {
	const { home, stateRoot, paths } = operatorHome();
	const fence = runner.postcheckWriteFence?.(stateRoot) ?? null;
	expect(fence).not.toBeNull();
	if (fence === null) return;
	// OPERATOR_SNAPSHOT lets scripts/plant-parent.sh run this row against the parent module, where attribution
	// stops after 5,000 earlier gate-work entries and loses the independent state-root holder.
	const planted = process.env.OPERATOR_SNAPSHOT;
	// A static import cannot serve the planted-negative box: scripts/plant-parent.sh swaps the module path at run time.
	const snapshotModule = planted === undefined ? undefined : await import(planted);
	const snapshot = {
		snapshotWatched: snapshotModule?.snapshotWatched ?? snapshotWatched,
		compareWatched: snapshotModule?.compareWatched ?? compareWatched,
		liveWriterPaths: snapshotModule?.liveWriterPaths ?? liveWriterPaths,
	};
	// UPDATEGATECHURN1 (ompkit-upgradeloop-qum98.21) fenced gate-work, but the 0.2.219 install postcheck (2026-12-18)
	// still failed: a pre-push gate staged a whole tree there (2,537 entries per tree, two trees = ~5,074 changed
	// paths), attribution silently stopped at MAX_LIVE_PRODUCER_PATHS = 5,000, and the three tracked symlinks under
	// tests/fixtures/package-manifest-inputs/scripts were marked unsafe and refused. This tree alone passes the old cap.
	mkdirSync(join(home, ".agents", "rules"), { recursive: true });
	const before = snapshot.snapshotWatched(paths, { trackIsolatedState: true });
	const tree = join(stateRoot, "gate-work", "pre-push-gate.4242", "tree");
	const scripts = join(tree, "tests", "fixtures", "package-manifest-inputs", "scripts");
	mkdirSync(scripts, { recursive: true });
	symlinkSync("../../../build-manifest.sh", join(scripts, "build-manifest.sh"));
	for (let index = 0; index < 5_040; index++) writeFileSync(join(tree, `case-${String(index).padStart(4, "0")}.txt`), "x");
	try {
		// A hard link inside the fenced namespace can write outside it, so its own entry stays an ambiguity failure.
		const outside = join(home, ".agents", "rules", "outside-target.txt");
		writeFileSync(outside, "outside\n");
		linkSync(outside, join(tree, "hard-link.txt"));
		// A symlink outside every covered namespace is not producer churn either.
		symlinkSync(outside, join(stateRoot, "state-alias"));
		// A top-level watched holder written after the gate-work churn is still independently fenced and attributed.
		const holder = join(stateRoot, "independent-land.holder.json");
		writeFileSync(holder, '{"pid":1,"token":"live"}\n');
		const after = snapshot.snapshotWatched(paths, { trackIsolatedState: true });
		const live = snapshot.liveWriterPaths(before, after, { stateRoot, fence });
		expect(live.has(holder), "POSTCHECK_CAP_LOST_independent-land.holder.json").toBe(true);
		const result = snapshot.compareWatched(before, after, home, undefined, runner.liveWriterAttribution(before, after, { stateRoot, fence }));
		expect(result.changed_paths).toEqual([
			"~/.agents/rules/outside-target.txt",
			"~/.local/state/omp-kit/gate-work/pre-push-gate.4242/tree/hard-link.txt",
			"~/.local/state/omp-kit/state-alias",
		]);
	} finally {
		// The 5,000-entry tree outlives the afterEach hook timeout on slow volumes; remove it inside the test bound.
		rmSync(tree, { recursive: true, force: true });
	}
}, fixtureDeadlineS(60) * 1000);

// POSTCHECKCUTTER1 (ompkit-r3d55h): the release cutter's machine-wide lease dir (ONECUTTER1 scripts/release-local.sh)
// is a kit producer namespace: the postcheck fence attributes its writes instead of failing the install.
darwinTest("release-cutter: the lease dir written during the isolated test is skipped under the postcheck fence; planted negative: the plain operator fence still fails it", () => {
	const planter = (stateRoot: string) => () => {
		mkdirSync(join(stateRoot, "release-cutter.lock"), { recursive: true });
		writeFileSync(join(stateRoot, "release-cutter.lock", "owner"), '{"pid":1,"agent":"cut"}\n');
		writeFileSync(join(stateRoot, "release-cutter.lock.bak"), "{}\n");
	};
	const fenced = operatorHome();
	const fence = runner.postcheckWriteFence?.(fenced.stateRoot) ?? runner.kitProducerFence(fenced.stateRoot);
	expect(fence).not.toBeNull();
	const under = judge(fenced.home, fenced.stateRoot, fenced.paths, fence, planter(fenced.stateRoot));
	expect(under.changed_paths).toEqual(["~/.local/state/omp-kit/release-cutter.lock.bak"]);
	expect(under.skipped_live_writer_paths?.map(skip => skip.path)).toEqual([
		"~/.local/state/omp-kit/release-cutter.lock",
		"~/.local/state/omp-kit/release-cutter.lock/owner",
	]);
	const plain = operatorHome();
	const planted = judge(plain.home, plain.stateRoot, plain.paths, operatorWriteFence(plain.stateRoot), planter(plain.stateRoot));
	expect(planted.changed_paths).toContain("~/.local/state/omp-kit/release-cutter.lock/owner");
	expect(planted.changed_paths).toContain("~/.local/state/omp-kit/release-cutter.lock.bak");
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

const GATE_WORK_TREE = "gate-work/pre-push-gate-base.57131.DeU5Pa/tree";
const GATE_MANIFEST = `${GATE_WORK_TREE}/tests/fixtures/package-manifest-inputs/scripts/build-manifest.sh`;
const GATE_OWNER = `${GATE_WORK_TREE}/var/agent-tmp/fresh-gate.64678.rNCtRA/.owner`;

// UPDATEGATECHURN1 (ompkit-upgradeloop-qum98.21): the 0.2.217 install (kit-update-job-02aa6ee4, receipt f29f21f0)
// rolled back with 20 isolated-test failures, all under ~/.local/state/omp-kit/gate-work/pre-push-gate-base.57131.*,
// written by a live pre-push gate while the postcheck ran. gate-work joins the fenced kit-producer namespaces.
darwinTest("GATECHURN1 live: gate-work tree churn under the producer fence is skipped, look-alike and unfenced changes fail", () => {
	const { home, stateRoot, paths } = operatorHome();
	mkdirSync(join(stateRoot, GATE_WORK_TREE, "tests/fixtures/package-manifest-inputs/scripts"), { recursive: true });
	mkdirSync(join(stateRoot, GATE_WORK_TREE, "var/agent-tmp/fresh-gate.64678.rNCtRA"), { recursive: true });
	writeFileSync(join(stateRoot, GATE_MANIFEST), "before\n");
	writeFileSync(join(stateRoot, GATE_OWNER), "pid=64678\n");
	const fence = runner.kitProducerFence(stateRoot);
	expect(fence).not.toBeNull();
	const result = judge(home, stateRoot, paths, fence, () => {
		renameWrite(join(stateRoot, GATE_MANIFEST), "after\n");
		writeFileSync(join(stateRoot, GATE_OWNER), "pid=64678\nprocess_start=x\n");
		mkdirSync(join(stateRoot, "gate-work/pre-push-gate.57132.NEW001/tree"), { recursive: true });
		writeFileSync(join(stateRoot, "gate-work/pre-push-gate.57132.NEW001/tree/f"), "live\n");
		writeFileSync(join(stateRoot, "gate-work.json"), "{}\n");
	});
	expect(result.changed_paths, JSON.stringify(result)).toEqual(["~/.local/state/omp-kit/gate-work.json"]);
	const skipped = result.skipped_live_writer_paths ?? [];
	expect(skipped.map(row => row.path)).toContain(`~/.local/state/omp-kit/${GATE_MANIFEST}`);
	expect(skipped.map(row => row.path)).toContain(`~/.local/state/omp-kit/${GATE_OWNER}`);
	expect(skipped.every(row => row.evidence.namespace === join(stateRoot, "gate-work"))).toBe(true);
	// Without the producer fence for this state root, the same gate-work change stays an operator-file failure.
	const plain = operatorWriteFence(stateRoot);
	const other = runner.kitProducerFence(join(home, "other-state"), "darwin", process.execPath);
	for (const [index, unfenced] of [plain, null, other].entries()) {
		const before = snapshotWatched(paths);
		renameWrite(join(stateRoot, GATE_MANIFEST), `unfenced-${index}\n`);
		const after = snapshotWatched(paths);
		const checked = compareWatched(before, after, home, undefined, runner.liveWriterAttribution(before, after, { stateRoot, fence: unfenced }));
		expect(checked.changed_paths).toContain(`~/.local/state/omp-kit/${GATE_MANIFEST}`);
	}
});

darwinTest("GATECHURN1 planted: an isolated-test process cannot write gate-work and an unfenced gate-work change stays an operator-file failure", () => {
	const { stateRoot } = operatorHome();
	mkdirSync(join(stateRoot, "gate-work/pre-push-gate-base.99999.PLANTED"), { recursive: true });
	const fence = runner.kitProducerFence(stateRoot)!;
	const sandboxed = (script: string, ...args: string[]) =>
		runSync([fence.executable, "-p", fence.profile, "/bin/sh", "-c", script, "probe", ...args], { deadline_s: fixtureDeadlineS(30) }).rc;
	const planted = join(stateRoot, "gate-work/pre-push-gate-base.99999.PLANTED/tree");
	expect(sandboxed('mkdir -p "$1"', planted)).not.toBe(0);
	expect(existsSync(planted)).toBe(false);
	expect(sandboxed('printf x > "$1"', join(stateRoot, "gate-work", "planted.json"))).not.toBe(0);
	expect(existsSync(join(stateRoot, "gate-work", "planted.json"))).toBe(false);
	// The fence names gate-work as a subpath for this state root and leaves a look-alike sibling writable.
	expect(fence.profile).toContain(`(subpath ${JSON.stringify(join(stateRoot, "gate-work"))})`);
	expect(sandboxed('printf x > "$1"', join(stateRoot, "gate-work.json"))).toBe(0);
});

const SKILLPICK_HOMES = "skillpick-v2/corpus-homes.json";
const SKILLPICK_V2_REPORT = "skillpick-v2/corpus-report.json";
const SKILLPICK_REJECTED = "skillpick-v2/corpus.jsonl.rejected";
// Stock 0.2.180 retry receipt (kit-update-job-953f6c58): the rest of the exact v2 change set.
const SKILLPICK_V2_REST = [
	"skillpick-v2/corpus.jsonl",
	"skillpick-v2/manifest.json",
	"skillpick-v2/query-log.jsonl",
	"skillpick-v2/section-embeddings.f32",
	"skillpick-v2/section-embeddings.json",
	"skillpick-v2/skillpick.sqlite",
	"skillpick-v2/vocab.json",
] as const;
const SKILLPICK_V2_EXACT = [SKILLPICK_HOMES, SKILLPICK_V2_REPORT, SKILLPICK_REJECTED, ...SKILLPICK_V2_REST] as const;

darwinTest("live service: skillpick-v2 exact changed paths rewritten or appended during the run are skipped, not an operator-file failure", () => {
	const { home, stateRoot, paths } = operatorHome();
	mkdirSync(join(stateRoot, "skillpick-v2"), { recursive: true });
	for (const file of SKILLPICK_V2_EXACT) writeFileSync(join(stateRoot, file), "before\n");
	const fence = runner.kitProducerFence(stateRoot);
	expect(fence).not.toBeNull();
	const result = judge(home, stateRoot, paths, fence, () => {
		renameWrite(join(stateRoot, SKILLPICK_HOMES), '{"homes":"after"}\n');
		renameWrite(join(stateRoot, SKILLPICK_V2_REPORT), '{"report":"after"}\n');
		renameWrite(join(stateRoot, "skillpick-v2/manifest.json"), '{"manifest":"after"}\n');
		renameWrite(join(stateRoot, "skillpick-v2/section-embeddings.json"), '{"embeddings":"after"}\n');
		renameWrite(join(stateRoot, "skillpick-v2/section-embeddings.f32"), "f32-after\n");
		renameWrite(join(stateRoot, "skillpick-v2/skillpick.sqlite"), "sqlite-after\n");
		renameWrite(join(stateRoot, "skillpick-v2/vocab.json"), '{"vocab":"after"}\n');
		writeFileSync(join(stateRoot, SKILLPICK_REJECTED), '{"rejected":"during"}\n', { flag: "a" });
		writeFileSync(join(stateRoot, "skillpick-v2/corpus.jsonl"), '{"appended":"during"}\n', { flag: "a" });
		writeFileSync(join(stateRoot, "skillpick-v2/query-log.jsonl"), '{"q":"during"}\n', { flag: "a" });
	});
	expect(result.changed_paths, JSON.stringify(result)).toEqual([]);
	expect(result.skipped_live_writer_paths?.map(skip => skip.path).sort()).toEqual([
		"~/.local/state/omp-kit/skillpick-v2/corpus-homes.json",
		"~/.local/state/omp-kit/skillpick-v2/corpus-report.json",
		"~/.local/state/omp-kit/skillpick-v2/corpus.jsonl",
		"~/.local/state/omp-kit/skillpick-v2/corpus.jsonl.rejected",
		"~/.local/state/omp-kit/skillpick-v2/manifest.json",
		"~/.local/state/omp-kit/skillpick-v2/query-log.jsonl",
		"~/.local/state/omp-kit/skillpick-v2/section-embeddings.f32",
		"~/.local/state/omp-kit/skillpick-v2/section-embeddings.json",
		"~/.local/state/omp-kit/skillpick-v2/skillpick.sqlite",
		"~/.local/state/omp-kit/skillpick-v2/vocab.json",
	]);
	expect(result.skipped_live_writer_paths?.map(skip => skip.evidence.namespace)).toEqual(
		SKILLPICK_V2_EXACT.map(() => join(stateRoot, "skillpick-v2")),
	);
});

darwinTest("live service: skillpick-v2 directory creation during the run is skipped, not an operator-file failure", () => {
	const { home, stateRoot, paths } = operatorHome();
	const fence = runner.kitProducerFence(stateRoot);
	expect(fence).not.toBeNull();
	const result = judge(home, stateRoot, paths, fence, () => {
		mkdirSync(join(stateRoot, "skillpick-v2"), { recursive: true });
		renameWrite(join(stateRoot, SKILLPICK_HOMES), '{"homes":"live"}\n');
	});
	expect(result.changed_paths, JSON.stringify(result)).toEqual([]);
	expect(result.skipped_live_writer_paths?.map(skip => skip.path).sort()).toEqual([
		"~/.local/state/omp-kit/skillpick-v2",
		"~/.local/state/omp-kit/skillpick-v2/corpus-homes.json",
	]);
});

darwinTest("live service: a skillpick-v2 change beside the run's fence is still an operator-file failure", () => {
	const { home, stateRoot, paths } = operatorHome();
	mkdirSync(join(stateRoot, "skillpick-v2"), { recursive: true });
	writeFileSync(join(stateRoot, SKILLPICK_HOMES), '{"homes":"before"}\n');
	const fence = runner.kitProducerFence(stateRoot);
	const result = judge(home, stateRoot, paths, fence, () => {
		writeFileSync(join(stateRoot, "skillpick-v2-extra.json"), "{}\n");
	});
	expect(result.changed_paths).toEqual(["~/.local/state/omp-kit/skillpick-v2-extra.json"]);
});

test("test write: without the extended fence (plain operator fence, no fence, or another state root) a skillpick change fails", () => {
	const { home, stateRoot, paths } = operatorHome();
	mkdirSync(join(stateRoot, "skillpick-v2"), { recursive: true });
	writeFileSync(join(stateRoot, SKILLPICK_HOMES), '{"homes":"before"}\n');
	const write = () => {
		renameWrite(join(stateRoot, SKILLPICK_HOMES), '{"homes":"test wrote this"}\n');
	};
	const expected = ["~/.local/state/omp-kit/skillpick-v2/corpus-homes.json"];
	const plain = operatorWriteFence(stateRoot);
	const other = runner.kitProducerFence(join(home, "other-state"), "darwin", process.execPath);
	for (const fence of [plain, null, other]) {
		const before = snapshotWatched(paths);
		write();
		const after = snapshotWatched(paths);
		const result = compareWatched(before, after, home, undefined, runner.liveWriterAttribution(before, after, { stateRoot, fence }));
		expect(result.changed_paths, JSON.stringify(fence?.profile)).toEqual(expected);
		renameWrite(join(stateRoot, SKILLPICK_HOMES), '{"homes":"before"}\n');
	}
});

darwinTest("test write: an isolated-test process cannot write, rename or create under the skillpick-v2 namespace", () => {
	const { stateRoot } = operatorHome();
	mkdirSync(join(stateRoot, "skillpick-v2"), { recursive: true });
	writeFileSync(join(stateRoot, SKILLPICK_HOMES), '{"homes":"before"}\n');
	for (const file of SKILLPICK_V2_REST) writeFileSync(join(stateRoot, file), "before\n");
	const fence = runner.kitProducerFence(stateRoot)!;
	const sandboxed = (script: string, ...args: string[]) =>
		runSync([fence.executable, "-p", fence.profile, "/bin/sh", "-c", script, "probe", ...args], { deadline_s: fixtureDeadlineS(30) }).rc;
	// Each exact changed path the release wrote: the isolated process can neither append nor replace it.
	for (const file of SKILLPICK_V2_EXACT) {
		const target = join(stateRoot, file);
		expect(sandboxed('printf x >> "$1"', target), file).not.toBe(0);
		expect(sandboxed('printf x > "$1.tmp" && mv "$1.tmp" "$1"', target), file).not.toBe(0);
	}
	expect(sandboxed('mkdir -p "$1"', join(stateRoot, "skillpick-v2", "next"))).not.toBe(0);
	// The rest of the state root stays writable to the test: only the fenced namespaces are denied.
	expect(sandboxed('printf x > "$1"', join(stateRoot, "unrelated.json"))).toBe(0);
	// The run's recorded profile is the one that was enforced.
	expect(fence.profile).toContain(`(subpath ${JSON.stringify(join(stateRoot, "skillpick-v2"))})`);
});

const LEGACY_QUERY_LOG = "skillpick/query-log.jsonl";
const LEGACY_SIBLING = "skillpick/config.json";

function legacyLogHome() {
	const { home, stateRoot, paths } = operatorHome();
	mkdirSync(join(stateRoot, "skillpick"), { recursive: true });
	writeFileSync(join(stateRoot, LEGACY_QUERY_LOG), '{"q":"before"}\n');
	return { home, stateRoot, paths };
}

darwinTest("live service: legacy skillpick/query-log.jsonl appended or replaced during the run is skipped, not an operator-file failure", () => {
	const { home, stateRoot, paths } = legacyLogHome();
	const fence = runner.kitProducerFence(stateRoot);
	expect(fence).not.toBeNull();
	const appended = judge(home, stateRoot, paths, fence, () => {
		writeFileSync(join(stateRoot, LEGACY_QUERY_LOG), '{"q":"during"}\n', { flag: "a" });
	});
	expect(appended.changed_paths, JSON.stringify(appended)).toEqual([]);
	expect(appended.skipped_live_writer_paths?.map(skip => skip.path)).toEqual([
		"~/.local/state/omp-kit/skillpick/query-log.jsonl",
	]);
	expect(appended.skipped_live_writer_paths?.map(skip => skip.evidence.namespace)).toEqual([
		join(stateRoot, LEGACY_QUERY_LOG),
	]);
	const replaced = judge(home, stateRoot, paths, fence, () => {
		renameWrite(join(stateRoot, LEGACY_QUERY_LOG), '{"q":"after"}\n');
	});
	expect(replaced.changed_paths, JSON.stringify(replaced)).toEqual([]);
	expect(replaced.skipped_live_writer_paths?.map(skip => skip.path)).toEqual([
		"~/.local/state/omp-kit/skillpick/query-log.jsonl",
	]);
});

darwinTest("live service: a sibling beside the legacy query log is still an operator-file failure", () => {
	const { home, stateRoot, paths } = legacyLogHome();
	const fence = runner.kitProducerFence(stateRoot);
	const result = judge(home, stateRoot, paths, fence, () => {
		writeFileSync(join(stateRoot, LEGACY_SIBLING), "{}\n");
	});
	expect(result.changed_paths).toEqual(["~/.local/state/omp-kit/skillpick/config.json"]);
});

test("test write: without the extended fence (plain operator fence, no fence, or another state root) a legacy query-log change fails", () => {
	const { home, stateRoot, paths } = legacyLogHome();
	const write = () => {
		renameWrite(join(stateRoot, LEGACY_QUERY_LOG), '{"q":"test wrote this"}\n');
	};
	const expected = ["~/.local/state/omp-kit/skillpick/query-log.jsonl"];
	const plain = operatorWriteFence(stateRoot);
	const other = runner.kitProducerFence(join(home, "other-state"), "darwin", process.execPath);
	for (const fence of [plain, null, other]) {
		const before = snapshotWatched(paths);
		write();
		const after = snapshotWatched(paths);
		const result = compareWatched(before, after, home, undefined, runner.liveWriterAttribution(before, after, { stateRoot, fence }));
		expect(result.changed_paths, JSON.stringify(fence?.profile)).toEqual(expected);
		renameWrite(join(stateRoot, LEGACY_QUERY_LOG), '{"q":"before"}\n');
	}
});

darwinTest("test write: an isolated-test process cannot append, replace or create the legacy query log", () => {
	const { stateRoot } = legacyLogHome();
	const fence = runner.kitProducerFence(stateRoot)!;
	const sandboxed = (script: string, ...args: string[]) =>
		runSync([fence.executable, "-p", fence.profile, "/bin/sh", "-c", script, "probe", ...args], { deadline_s: fixtureDeadlineS(30) }).rc;
	const log = join(stateRoot, LEGACY_QUERY_LOG);
	expect(sandboxed('printf x >> "$1"', log)).not.toBe(0);
	expect(sandboxed('printf x > "$1.tmp" && mv "$1.tmp" "$1"', log)).not.toBe(0);
	rmSync(log);
	expect(sandboxed('printf x > "$1"', log)).not.toBe(0);
	// The sibling beside the exact deny stays writable: only the log file itself is denied.
	expect(sandboxed('printf x > "$1"', join(stateRoot, LEGACY_SIBLING))).toBe(0);
	// The run's recorded profile is the one that was enforced.
	expect(fence.profile).toContain(`(literal ${JSON.stringify(join(stateRoot, LEGACY_QUERY_LOG))})`);
});

const RETAINED_RECEIPTS = ["k57dcbhd", "pde7i0n8", "qhzs5za8", "u5vcpbrp"].map(id => `claude-save-${id}.json`);
const RETAINED_ARCHIVES = RETAINED_RECEIPTS.map(name => `${name}.gz`);

darwinTest("ledger retention: only exact new fenced gzip archives are attributed, not adjacent operator writes", async () => {
	const { home, stateRoot, paths } = operatorHome();
	const fence = runner.kitProducerFence(stateRoot)!;
	const existing = "claude-save-existing.json.gz";
	const nested = `nested/${RETAINED_ARCHIVES[0]}`;
	const linked = "claude-save-linked.json.gz";
	const fake = "claude-save-fake.json.gz";
	const plain = "claude-save-current.json";
	const lookalike = `${RETAINED_ARCHIVES[0]}.tmp`;
	mkdirSync(join(stateRoot, "nested"));
	writeFileSync(join(stateRoot, existing), "old", { mode: 0o600 });
	for (const name of RETAINED_RECEIPTS) {
		const path = join(stateRoot, name);
		writeFileSync(path, '{"historical":true}\n', { mode: 0o600 });
		utimesSync(path, 1, 1);
	}
	const before = snapshotWatched(paths);
	const report = await retainStateLedgers(stateRoot, { maxAgeMs: 1000 });
	expect(report.receiptsArchived.map(row => row.archive)).toEqual(RETAINED_ARCHIVES);
	expect(report.errors).toEqual([]);
	writeFileSync(join(stateRoot, existing), "changed existing archive");
	for (const name of [nested, plain, lookalike]) writeFileSync(join(stateRoot, name), "operator bytes", { mode: 0o600 });
	symlinkSync(join(stateRoot, RETAINED_ARCHIVES[0]!), join(stateRoot, fake));
	linkSync(join(stateRoot, plain), join(stateRoot, linked));
	const after = snapshotWatched(paths);
	const compare = (actual: WriteFence | null) => compareWatched(before, after, home, undefined,
		runner.liveWriterAttribution(before, after, { stateRoot, fence: actual }));
	const result = compare(fence);
	const displayed = (name: string) => `~/.local/state/omp-kit/${name}`;
	expect(result.skipped_live_writer_paths?.map(row => row.path)).toEqual(RETAINED_ARCHIVES.map(displayed));
	expect(result.changed_paths).toEqual([...RETAINED_RECEIPTS, existing, nested, linked, fake, plain, lookalike].map(displayed).sort());
	for (const absent of [null, operatorWriteFence(stateRoot), runner.kitProducerFence(join(home, "another-state"))]) {
		const unfenced = compare(absent);
		expect(unfenced.skipped_live_writer_paths ?? []).toEqual([]);
		expect(unfenced.changed_paths).toEqual([...result.changed_paths, ...RETAINED_ARCHIVES.map(displayed)].sort());
	}
});

test("WRITESET1 retention reports exact before and after bytes for the archive inode it created", async () => {
	const { stateRoot } = operatorHome();
	const path = join(stateRoot, RETAINED_RECEIPTS[0]!);
	const bytes = '{"archive":"source"}\n';
	writeFileSync(path, bytes, { mode: 0o600 });
	utimesSync(path, 1, 1);
	const before = statSync(path);
	const report = await retainStateLedgers(stateRoot, { maxAgeMs: 1000 });
	const after = statSync(`${path}.gz`);
	const sourceDigest = createHash("sha256").update(bytes).digest("hex");
	const archiveDigest = createHash("sha256").update(readFileSync(`${path}.gz`)).digest("hex");
	expect(existsSync(path)).toBe(false);
	expect(report.receiptsArchived).toEqual([expect.objectContaining({
		receipt: RETAINED_RECEIPTS[0],
		archive: RETAINED_ARCHIVES[0],
		before: { dev: before.dev, ino: before.ino, sha256: sourceDigest },
		after: { dev: after.dev, ino: after.ino, sha256: archiveDigest },
	})]);
});

test("WRITESET1 snapshot pins only direct hashed retention names with stable root identity", () => {
	const { stateRoot, paths } = operatorHome();
	const source = join(stateRoot, RETAINED_RECEIPTS[0]!);
	const archive = `${source}.gz`;
	const large = join(stateRoot, RETAINED_RECEIPTS[1]!);
	const nested = join(stateRoot, "nested", RETAINED_RECEIPTS[2]!);
	mkdirSync(join(stateRoot, "nested"));
	for (const file of [source, archive, large, nested]) writeFileSync(file, "bytes", { mode: 0o600 });
	truncateSync(large, 1_048_577);
	const root = statSync(stateRoot);
	const snapshot = snapshotWatched(paths, { trackRetainedReceipts: true });
	expect(snapshot.retainedReceipts?.identity).toBe(`${root.dev}:${root.ino}`);
	expect([...snapshot.retainedReceipts!.files.keys()].sort()).toEqual([source, archive]);
	for (const path of [source, archive]) {
		const stat = statSync(path);
		expect(snapshot.retainedReceipts?.files.get(path)).toBe(`1:${stat.dev}:${stat.ino}:${stat.mode}`);
	}
	expect(snapshot.entries.get(large)).toStartWith("file:600:meta:");
	expect(snapshot.entries.has(nested)).toBe(true);
	expect(snapshotWatched(paths).retainedReceipts).toBeUndefined();
});

darwinTest("WRITESET1 only credits the exact named archive and source, not lookalike writes inside the same window", () => {
	const { home, stateRoot, paths } = operatorHome();
	chmodSync(stateRoot, 0o700);
	const source = join(stateRoot, RETAINED_RECEIPTS[0]!);
	const archive = `${source}.gz`;
	const foreign = join(stateRoot, RETAINED_ARCHIVES[1]!);
	const bin = join(home, "fixture-bin");
	const scratchRoot = join(home, "scratch");
	mkdirSync(bin);
	mkdirSync(scratchRoot);
	const cli = join(import.meta.dir, "../../src/cli.ts");
	mkdirSync(join(home, ".local", "bin"), { recursive: true });
	writeFileSync(join(home, ".local", "bin", "omp-kit"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`, { mode: 0o700 });
	// Only the synthetic HOME participates; never list the operator's ovnfs checkouts.
	writeFileSync(join(bin, "ovnfs"), "#!/bin/sh\nexit 3\n", { mode: 0o700 });
	writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
	writeFileSync(source, "genuine old receipt", { mode: 0o600 });
	utimesSync(source, 1, 1);
	const before = snapshotWatched(paths, { trackRetainedReceipts: true });
	const ownedPaths = operatorWatchedPaths(home, stateRoot, [{ path: stateRoot, names: name => name === RETAINED_RECEIPTS[0] }]);
	const beforeOwned = snapshotWatched(ownedPaths, { trackRetainedReceipts: true });
	expect(beforeOwned.entries.has(source)).toBe(false);
	const invoke = (load: string) => runSync([process.execPath, cli, "service", "run", "scratch-reaper", "--json"], {
		cwd: home, deadline_s: fixtureDeadlineS(20),
		env: {
			HOME: home, XDG_STATE_HOME: join(home, ".local", "state"), TMPDIR: home, OMP_KIT_SCRATCH_ROOTS: scratchRoot,
			OMP_KIT_TEST_LABEL_NAMESPACE: `com.omp-kit.test.writeset${process.pid}`, OMP_KIT_LOAD_OVERRIDE: load,
			PATH: `${fixtureLauncherTableBin()}:${bin}:${process.env.PATH ?? ""}`,
		},
	});
	// A keeper blocked by a real live owner never starts its child and cannot
	// authorize retention, even if there has not been a successful run yet.
	const jobs = join(stateRoot, "jobs");
	mkdirSync(jobs, { mode: 0o700 });
	const owner = acquireRunLock(jobs, "scratch-reaper");
	if (owner.status !== "ACQUIRED") throw new Error("could not acquire the isolated scratch-reaper lock");
	try {
		const skipped = invoke("1000/1");
		const diagnostic = new TextDecoder().decode(skipped.stdout);
		expect(skipped.rc, diagnostic).toBe(4);
		expect(JSON.parse(diagnostic).data.receipt.status).toBe("SKIPPED-OVERLAP");
		expect(readFileSync(source, "utf8")).toBe("genuine old receipt");
		expect(existsSync(archive)).toBe(false);
		expect(services.readScratchRetentionProof(stateRoot, 0, Date.now())).toBeNull();
	} finally {
		owner.lock.release();
	}
	const startMs = Date.now();
	const run = invoke("1000/1");
	expect(run.rc, new TextDecoder().decode(run.stdout)).toBe(0);
	const bytes = readFileSync(archive);
	writeFileSync(foreign, bytes, { mode: 0o600 });
	const endMs = Date.now();
	const receipt = services.readScratchRetentionProof(stateRoot, startMs, endMs);
	expect(receipt?.outputs.map(output => output.archive)).toEqual([RETAINED_ARCHIVES[0]!]);
	const after = snapshotWatched(paths, { trackRetainedReceipts: true });
	const context = {
		stateRoot, fence: runner.kitProducerFence(stateRoot, undefined, undefined, { retentionReceipts: true }),
		retentionProof: { ...receipt!, startMs, endMs },
	};
	const attributed = runner.liveProducerPaths(before, after, context);
	expect(attributed.has(archive)).toBe(true);
	expect(attributed.has(source)).toBe(true);
	const afterOwned = snapshotWatched(ownedPaths, { trackRetainedReceipts: true });
	expect(runner.liveProducerPaths(beforeOwned, afterOwned, context).has(archive)).toBe(true);
	expect(attributed.has(foreign)).toBe(false);
	expect(runner.liveProducerPaths(before, after, { ...context, fence: operatorWriteFence(stateRoot) }).has(archive)).toBe(false);
	expect(runner.liveProducerPaths(before, after, { ...context, fence: runner.kitProducerFence(stateRoot) }).has(source)).toBe(false);
	expect(runner.liveProducerPaths(before, after, { ...context, retentionProof: null }).has(archive)).toBe(false);
	const wrongRoot = { ...context, retentionProof: { ...context.retentionProof, physicalRoot: `${stateRoot}-other` } };
	expect(runner.liveProducerPaths(before, after, wrongRoot).has(archive)).toBe(false);
	const late = { ...context, retentionProof: { ...context.retentionProof, endMs: startMs - 1 } };
	expect(runner.liveProducerPaths(before, after, late).has(archive)).toBe(false);
	writeFileSync(`${archive}.new`, bytes, { mode: 0o600 });
	renameSync(`${archive}.new`, archive);
	const replaced = snapshotWatched(paths, { trackRetainedReceipts: true });
	expect(runner.liveProducerPaths(before, replaced, context).has(archive)).toBe(false);
	expect(runner.liveProducerPaths(before, replaced, context).has(source)).toBe(false);
}, fixtureDeadlineS(45) * 1000);

test("WRITESET1 keeper receipt reader refuses unregistered, wrong-root and stale results", async () => {
	const { stateRoot } = operatorHome();
	const source = join(stateRoot, RETAINED_RECEIPTS[0]!);
	writeFileSync(source, "old receipt", { mode: 0o600 });
	utimesSync(source, 1, 1);
	const startMs = Date.now();
	const report = await retainStateLedgers(stateRoot, { maxAgeMs: 1000 });
	const finishedMs = Date.now();
	const jobs = join(stateRoot, "jobs");
	mkdirSync(jobs, { mode: 0o700 });
	const trustedRoot = services.scratchRetentionRoot(stateRoot);
	expect(trustedRoot).not.toBeNull();
	const retention = services.scratchRetentionWrites(services.KNOWN_JOBS["scratch-reaper"]!, trustedRoot!, "a".repeat(64), report);
	expect(retention?.outputs).toEqual(report.receiptsArchived);
	const legacyJob = { ...services.KNOWN_JOBS["scratch-reaper"]!, watchedWriteSet: undefined };
	expect(services.scratchRetentionWrites(legacyJob, trustedRoot!, "a".repeat(64), report)).toBeNull();
	expect(services.scratchRetentionWrites(services.KNOWN_JOBS["cache-retain"]!, trustedRoot!, "a".repeat(64), report)).toBeNull();
	expect(services.scratchRetentionWrites(services.KNOWN_JOBS["scratch-reaper"]!, trustedRoot!, "a".repeat(64), { ...report, stateRoot: `${stateRoot}-other` })).toBeNull();
	const path = join(jobs, "scratch-reaper.json");
	const job = { started_at: new Date(startMs).toISOString(), finished_at: new Date(finishedMs).toISOString(), status: "COMPLETE", exit: 0, retention };
	const writeReceipt = (content: unknown) => writeFileSync(path, JSON.stringify(content), { mode: 0o600 });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeUndefined();
	writeReceipt({});
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeNull();
	writeReceipt({ ...job, retention: undefined });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeUndefined();
	writeReceipt(job);
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toEqual(retention);
	expect(services.readScratchRetentionProof(stateRoot, finishedMs + 1, finishedMs + 1)).toBeNull();
	writeReceipt({ ...job, retention: { ...retention, job: "cache-retain" } });
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeNull();
	writeReceipt(job);
	linkSync(path, join(jobs, "foreign.json"));
	expect(services.readScratchRetentionProof(stateRoot, startMs, finishedMs)).toBeNull();
});

darwinTest("WRITESET1 the actual child kernel fence protects the source and keeper receipt without fencing the whole jobs directory", () => {
	const { stateRoot } = operatorHome();
	const jobs = join(stateRoot, "jobs");
	mkdirSync(jobs);
	const fence = runner.kitProducerFence(stateRoot, undefined, undefined, { retentionReceipts: true })!;
	const sandboxed = (script: string, target: string) =>
		runSync([fence.executable, "-p", fence.profile, "/bin/sh", "-c", script, "probe", target], { deadline_s: fixtureDeadlineS(30) });
	const source = join(stateRoot, RETAINED_RECEIPTS[0]!);
	const keeperReceipt = join(jobs, "scratch-reaper.json");
	for (const target of [source, keeperReceipt]) {
		writeFileSync(target, "original", { mode: 0o600 });
		for (const script of ['printf x >> "$1"', 'printf x > "$1.tmp" && /bin/mv -f "$1.tmp" "$1"']) {
			const run = sandboxed(script, target);
			expect(run.rc).not.toBe(0);
			expect(new TextDecoder().decode(run.stderr)).toContain("Operation not permitted");
		}
		expect(readFileSync(target, "utf8")).toBe("original");
	}
	expect(sandboxed('/bin/mv "$1" "$1.other"', jobs).rc).not.toBe(0);
	expect(sandboxed('printf x > "$1"', join(jobs, "different.json")).rc).toBe(0);
});

darwinTest("ledger retention: Darwin denies child create, append and rename only for rooted gzip archives", () => {
	const { home, stateRoot } = operatorHome();
	const actual = join(stateRoot, "root.+ (real)");
	mkdirSync(actual);
	const fence = runner.kitProducerFence(actual)!;
	const sandboxed = (script: string, target: string) =>
		runSync([fence.executable, "-p", fence.profile, "/bin/sh", "-c", script, "probe", target], { deadline_s: fixtureDeadlineS(30) });
	const expectDenied = (script: string, target: string) => {
		const run = sandboxed(script, target);
		expect(run.rc).not.toBe(0);
		expect(new TextDecoder().decode(run.stderr)).toContain("Operation not permitted");
	};
	for (const name of [...RETAINED_ARCHIVES, "claude-save-a-b._9.json.gz"]) {
		const target = join(actual, name);
		expectDenied('printf x > "$1"', target);
		expect(existsSync(target)).toBe(false);
	}
	const existing = join(actual, RETAINED_ARCHIVES[0]!);
	writeFileSync(existing, "original", { mode: 0o600 });
	expectDenied('printf x >> "$1"', existing);
	expectDenied('printf x > "$1.tmp" && /bin/mv "$1.tmp" "$1"', existing);
	for (const target of [
		join(actual, RETAINED_RECEIPTS[0]!),
		join(actual, "claude-save-$.json.gz"),
		join(actual, "claude-save-.json.gz"),
		join(actual, `${RETAINED_ARCHIVES[0]}.bak`),
		join(home, RETAINED_ARCHIVES[0]!),
	]) expect(sandboxed('printf x > "$1"', target).rc).toBe(0);
});
