import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { compareWatched, operatorWatchedPaths, operatorWriteFence, snapshotWatched } from "../../src/operator-snapshot.ts";
import type { WatchedPaths, WriteFence } from "../../src/operator-snapshot.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { retainStateLedgers } from "../../src/ledger-retain.ts";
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
