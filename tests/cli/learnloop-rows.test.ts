import { test } from "bun:test";
import assert from "node:assert/strict";
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LESSONS_LOCAL_RELATIVE_PATH, LESSONS_RELATIVE_PATH } from "../../src/lessons.ts";
import { ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
import type * as RowStore from "../../src/lessons-learning.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

const sidecar = ".omp/lessons.learnloop.local.jsonl";
const modulePath = process.env.LEARNLOOP_ROWS_MODULE ?? join(import.meta.dir, "../../src/lessons-learning.ts");
const absentParent = process.env.LEARNLOOP_ROWS_MODULE !== undefined && modulePath.endsWith(".plant-absent.ts");
const hindsight = {
	kind: "hindsight", class: "NOT_REPLAYABLE", what: "Replay against the exact parent before filing the bead",
	evidence: "verify:fixture-1", occurrence: "verify:fixture-1", multiplier: 4.25,
} as const;
const win = { ...hindsight, kind: "win", what: "Replayed the exact parent", multiplier: undefined } as const;

async function withRoot(fn: (root: string, env: Record<string, string | undefined>) => Promise<void>) {
	const tmp = ownedTmp("learnloop-rows", { root: realpathSync(ownedTmpRoot()) });
	const root = join(tmp.path, "repo");
	try {
		mkdirSync(root);
		await fn(root, {
			...process.env, XDG_STATE_HOME: join(tmp.path, "state"), HOME: tmp.path,
			GIT_CEILING_DIRECTORIES: tmp.path, GIT_DIR: undefined, GIT_COMMON_DIR: undefined,
			GIT_INDEX_FILE: undefined, GIT_WORK_TREE: undefined, GIT_CONFIG_NOSYSTEM: "1",
		});
	} finally { tmp.cleanup(); }
}

const writer = `
const [path, root, attempts] = process.argv.slice(1);
const { appendLearningRows } = await import(path);
const results = [];
for (const [drafts, options] of JSON.parse(attempts)) {
  try {
    const { added, duplicate } = await appendLearningRows(root, drafts, options);
    results.push({ added, duplicate });
  } catch (error) {
    if (!error.code) throw error;
    results.push({ code: error.code });
  }
}
console.log(JSON.stringify(results));`;

type AppendAttempt = readonly [drafts: unknown[], options?: { commit: boolean }];

async function appendAttempts(root: string, env: Record<string, string | undefined>, attempts: readonly AppendAttempt[]) {
	const result = await runFixtureAsync(
		[process.execPath, "-e", writer, modulePath, root, JSON.stringify(attempts)],
		{ cwd: root, env },
	);
	assert.equal(result.rc, 0, new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout));
}

async function append(root: string, env: Record<string, string | undefined>, drafts: unknown[]) {
	const [result] = await appendAttempts(root, env, [[drafts]]);
	return result;
}

// The plant substitutes a runtime module path; static import would bypass it.
const load = (): Promise<typeof RowStore> => import(modulePath);

test("LEARNLOOP_ROW: new kinds survive lesson-store round trip", async () => {
	await withRoot(async (root, env) => {
		let roundTrip: [string, number][] = [];
		// Absence is valid only for the explicit plant; a broken candidate import is an error.
		if (!absentParent) {
			const { readLearningRows } = await load();
			assert.equal(readLearningRows(root).status, "MISSING");
			assert.deepEqual(await append(root, env, [win, hindsight]), { added: 2, duplicate: 0 });
			roundTrip = readLearningRows(root).rows.map(row => [row.kind, row.multiplier]);
		}
		assert.deepEqual(roundTrip, [["win", 1], ["hindsight", 4.25]], "WIN and HINDSIGHT must survive the lesson-store round trip");
	});
}, fixtureDeadlineS() * 1000);

test("racing producers and subsequent replay count each attributable row once", async () => {
	const { readLearningRows } = await load();
	await withRoot(async (root, env) => {
		const results = await Promise.all([append(root, env, [win, hindsight]), append(root, env, [win, hindsight])]);
		assert.deepEqual(results.sort((left, right) => left.added - right.added), [{ added: 0, duplicate: 2 }, { added: 2, duplicate: 0 }]);
		const path = join(root, sidecar);
		const bytes = readFileSync(path);
		assert.deepEqual(await append(root, env, [win, hindsight, win]), { added: 0, duplicate: 3 });
		assert.deepEqual(readFileSync(path), bytes);
		const read = readLearningRows(root);
		assert.equal(read.status, "OK");
		assert.equal(read.rows.length, 2);
		assert.notEqual(read.rows[0]?.id, read.rows[1]?.id);
		assert.deepEqual(read.rows.map(row => row.applies_to), ["repo", "repo"]);
	});
}, fixtureDeadlineS(20) * 1000);

test("invalid drafts and a conflicting retry refuse the whole batch without touching stored bytes", async () => {
	await withRoot(async (root, env) => {
		const path = join(root, sidecar);
		assert.deepEqual(await append(root, env, [hindsight]), { added: 1, duplicate: 0 });
		const bytes = readFileSync(path);
		const next = { ...win, occurrence: "verify:fixture-2" };
		const invalid = [
			{ ...win, multiplier: 2 }, { ...win, kind: "loss", multiplier: 2 },
			{ ...hindsight, multiplier: 1.1 }, { ...hindsight, multiplier: 100.25 }, { ...hindsight, multiplier: 0.75 },
			{ ...hindsight, multiplier: null }, { ...hindsight, multiplier: "4.25" },
			{ ...hindsight, evidence: undefined }, { ...hindsight, evidence: " \t" },
			{ ...hindsight, what: "first\nsecond" }, { ...hindsight, what: "a".repeat(5000) },
		];
		assert.deepEqual(await appendAttempts(root, env, [
			...invalid.map((row): AppendAttempt => [[next, row]]),
			[[next, { ...hindsight, multiplier: 5 }]],
			[[next, { ...hindsight, applies_to: "fleet" }]],
			[[next], { commit: true }],
		]), [
			...invalid.map(() => ({ code: "LESSONS_LEARNING_ROW_INVALID" })),
			{ code: "LESSONS_LEARNING_OCCURRENCE_CONFLICT" },
			{ code: "LESSONS_LEARNING_OCCURRENCE_CONFLICT" },
			{ code: "LESSONS_LEARNING_LOCAL_ONLY" },
		]);
		assert.deepEqual(readFileSync(path), bytes);
	});
}, fixtureDeadlineS(20) * 1000);

test("corrupt stores report the row without disclosing bytes or admitting a partial history", async () => {
	const { readLearningRows } = await load();
	await withRoot(async (root, env) => {
		assert.deepEqual(await append(root, env, [win]), { added: 1, duplicate: 0 });
		const path = join(root, sidecar);
		const good = readFileSync(path, "utf8");
		for (const bad of ["{private text}", "{private text}\n", good.replace('"kind":', '"kind":"win","kind":')]) {
			const bytes = good + bad;
			writeFileSync(path, bytes);
			const read = readLearningRows(root);
			assert.equal(read.status, "INVALID");
			assert.deepEqual(read.rows, []);
			assert.equal(read.issue?.line, 2);
			assert.ok(!JSON.stringify(read).includes("private text"));
			assert.deepEqual(await append(root, env, [hindsight]), { code: "LESSONS_LEARNING_ROW_INVALID" });
			assert.equal(readFileSync(path, "utf8"), bytes);
		}
	});
}, fixtureDeadlineS() * 1000);

test("unsafe store path components never alias another file or directory", async () => {
	const { readLearningRows } = await load();
	await withRoot(async (root, env) => {
		const realDir = join(root, "real");
		mkdirSync(realDir);
		const victim = join(realDir, "victim");
		writeFileSync(victim, "keep\n");
		symlinkSync(realDir, join(root, ".omp"));
		assert.equal(readLearningRows(root).status, "UNAVAILABLE");
		assert.deepEqual(await append(root, env, [win]), { code: "LESSONS_LEARNING_SOURCE_UNAVAILABLE" });
		const next = join(root, "next");
		mkdirSync(join(next, ".omp"), { recursive: true });
		symlinkSync(victim, join(next, sidecar));
		assert.equal(readLearningRows(next).status, "UNAVAILABLE");
		assert.deepEqual(await append(next, env, [win]), { code: "LESSONS_LEARNING_SOURCE_UNAVAILABLE" });
		const third = join(root, "third");
		mkdirSync(join(third, ".omp"), { recursive: true });
		linkSync(victim, join(third, sidecar));
		assert.equal(readLearningRows(third).status, "UNAVAILABLE");
		assert.deepEqual(await append(third, env, [win]), { code: "LESSONS_LEARNING_SOURCE_UNAVAILABLE" });
		assert.equal(readFileSync(victim, "utf8"), "keep\n");
	});
}, fixtureDeadlineS() * 1000);

test("extension appends leave historical bytes and the Git worktree untouched", async () => {
	const { readLearningRows } = await load();
	await withRoot(async (root, env) => {
		const git = (args: string[]) => {
			const result = runFixture(["git", ...args], { cwd: root, env });
			assert.equal(result.rc, 0, new TextDecoder().decode(result.stderr));
			return new TextDecoder().decode(result.stdout);
		};
		git(["init", "-q"]);
		mkdirSync(join(root, ".omp"));
		const legacy = [LESSONS_RELATIVE_PATH, LESSONS_LOCAL_RELATIVE_PATH];
		const previous = legacy.map((relative, index) => {
			const bytes = `historical bytes ${index}\n`;
			writeFileSync(join(root, relative), bytes);
			return bytes;
		});
		git(["add", "--", ...legacy]);
		const status = git(["status", "--porcelain", "--untracked-files=all"]);
		assert.deepEqual(await append(root, env, [{ ...hindsight, applies_to: "fleet", multiplier: 100 }]), { added: 1, duplicate: 0 });
		assert.deepEqual(legacy.map(relative => readFileSync(join(root, relative), "utf8")), previous);
		assert.equal(git(["status", "--porcelain", "--untracked-files=all"]), status);
		assert.equal(git(["check-ignore", "--", sidecar]).trim(), sidecar);
		assert.equal(lstatSync(join(root, sidecar)).mode & 0o777, 0o600);
		const row = readLearningRows(root).rows[0];
		assert.deepEqual(row, {
			schema: "omp-kit.learning-row/v1", id: row?.id, kind: "hindsight", class: hindsight.class,
			what: hindsight.what, evidence: hindsight.evidence, occurrence: hindsight.occurrence, multiplier: 100, applies_to: "fleet",
		});
		assert.match(row?.id ?? "", /^lesson_[a-f0-9]{64}$/);
		const bytes = readFileSync(join(root, sidecar));
		git(["add", "-f", "--", sidecar]);
		assert.deepEqual(await append(root, env, [win]), { code: "LESSONS_LEARNING_SOURCE_UNAVAILABLE" });
		assert.deepEqual(readFileSync(join(root, sidecar)), bytes);
	});
}, fixtureDeadlineS() * 1000);
