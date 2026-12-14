/** GATEVERDICT1: a gate PASS is reusable only for the exact inputs that produced it. */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	VERDICT_SCHEMA, appendGateVerdictReuse, gateVerdictDir, gateVerdictFromRun, gateVerdictKeyId, judgeDigest,
	pruneGateVerdicts, readGateVerdict, runtimeDigest, selectionDigest, writeGateVerdict,
	type GateVerdictFs, type GateVerdictKey,
} from "../../src/land-gate-verdict.ts";

const baseKey = (): GateVerdictKey => ({
	schema: VERDICT_SCHEMA,
	candidate: "a".repeat(40), tree: "b".repeat(40), base: "c".repeat(40),
	judge: "d".repeat(64), selection: "e".repeat(64), runtime: "f".repeat(64),
	hostClass: "Darwin/arm64/ncpu-32",
});
const green = (key: GateVerdictKey) =>
	`FRESH-GATE: GREEN commit=${key.candidate} elapsed=12s tests=3s queued=0s judged=9s`;
// The producer's real line (scripts/fresh-gate.sh judge_budget): the bare token `complete`, then ` ci=` and its state.
const complete = "FRESH-GATE: COMPLETION complete ci=active";

function scratch(): string {
	return ownedTmp("gate-verdict").path;
}

test("the key id is stable and every component moves it", () => {
	const key = baseKey();
	const id = gateVerdictKeyId(key);
	expect(gateVerdictKeyId({ ...key })).toBe(id);
	const mutations: Partial<GateVerdictKey>[] = [
		{ candidate: "1".repeat(40) }, { tree: "2".repeat(40) }, { base: "3".repeat(40) },
		{ judge: "4".repeat(64) }, { selection: "5".repeat(64) }, { runtime: "6".repeat(64) },
		{ hostClass: "Linux/x64/ncpu-8" },
	];
	const seen = new Set([id]);
	for (const mutation of mutations) {
		const moved = gateVerdictKeyId({ ...key, ...mutation });
		expect(moved).not.toBe(id);
		seen.add(moved);
	}
	expect(seen.size).toBe(mutations.length + 1);
});

test("digests are order-insensitive over sets and sensitive over content", () => {
	const a = judgeDigest([{ path: "x", sha: "1" }, { path: "y", sha: "2" }]);
	expect(judgeDigest([{ path: "y", sha: "2" }, { path: "x", sha: "1" }])).toBe(a);
	expect(judgeDigest([{ path: "x", sha: "9" }, { path: "y", sha: "2" }])).not.toBe(a);
	const s = selectionDigest({ changed: ["b", "a"], affectedTests: "x", gateCiOnly: "" });
	expect(selectionDigest({ changed: ["a", "b"], affectedTests: "x", gateCiOnly: "" })).toBe(s);
	expect(selectionDigest({ changed: ["a", "b"], affectedTests: "y", gateCiOnly: "" })).not.toBe(s);
	expect(runtimeDigest({ path: "/a", bun: "1", python: "2", omp: "3" }))
		.not.toBe(runtimeDigest({ path: "/b", bun: "1", python: "2", omp: "3" }));
});

test("a written PASS reads back, and a mutated key does not", () => {
	const dir = join(scratch(), "store");
	const key = baseKey();
	const record = gateVerdictFromRun({ key, greenLine: green(key), completionLine: complete, candidate: key.candidate, elapsedMs: 12_000 });
	expect(record).not.toBeNull();
	expect(writeGateVerdict(dir, record!)).toBe(true);
	expect(readGateVerdict(dir, key, key.candidate)?.verdict).toBe("PASS");
	expect(readGateVerdict(dir, { ...key, base: "9".repeat(40) }, key.candidate)).toBeNull();
});

test("only a GREEN line naming this candidate is recordable", () => {
	const key = baseKey();
	expect(gateVerdictFromRun({ key, greenLine: undefined, completionLine: complete, candidate: key.candidate, elapsedMs: null })).toBeNull();
	expect(gateVerdictFromRun({ key, greenLine: "FRESH-GATE: RED: x", completionLine: complete, candidate: key.candidate, elapsedMs: null })).toBeNull();
	expect(gateVerdictFromRun({
		key, greenLine: `FRESH-GATE: GREEN commit=${"0".repeat(40)} x`, candidate: key.candidate, elapsedMs: null,
	})).toBeNull();
});

test("a corrupt, wrong-version or expired record is removed and misses", () => {
	const dir = join(scratch(), "store2");
	const key = baseKey();
	const name = `${gateVerdictKeyId(key)}.json`;
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, name), "{not json");
	expect(readGateVerdict(dir, key, key.candidate)).toBeNull();
	expect(existsSync(join(dir, name))).toBe(false);

	const good = gateVerdictFromRun({ key, greenLine: green(key), completionLine: complete, candidate: key.candidate, elapsedMs: 1 })!;
	writeFileSync(join(dir, name), JSON.stringify({ ...good, version: 2 }));
	expect(readGateVerdict(dir, key, key.candidate)).toBeNull();

	writeFileSync(join(dir, name), JSON.stringify({ ...good, createdMs: Date.now() - 8 * 24 * 3600 * 1000 }));
	expect(readGateVerdict(dir, key, key.candidate)).toBeNull();
});

test("a symlinked record is refused, and pruning keeps the newest", () => {
	const dir = join(scratch(), "store3");
	const key = baseKey();
	const good = gateVerdictFromRun({ key, greenLine: green(key), completionLine: complete, candidate: key.candidate, elapsedMs: 1 })!;
	mkdirSync(dir, { recursive: true });
	const target = join(scratch(), "outside.json");
	writeFileSync(target, JSON.stringify(good));
	symlinkSync(target, join(dir, `${gateVerdictKeyId(key)}.json`));
	expect(readGateVerdict(dir, key, key.candidate)).toBeNull();

	for (let i = 0; i < 5; i += 1) {
		const k = { ...key, base: String(i).repeat(40) };
		writeGateVerdict(dir, gateVerdictFromRun({ key: k, greenLine: green(k), completionLine: complete, candidate: k.candidate, elapsedMs: i })!);
	}
	expect(pruneGateVerdicts(dir, 2)).toBeGreaterThan(0);
	expect(readdirSync(dir).filter(name => name.endsWith(".json")).length).toBe(2);
});

test("the store directory derives from the git dir, never the worktree", () => {
	expect(gateVerdictDir("/repo/.git")).toBe("/repo/.git/omp-kit/gate-verdicts");
	expect(gateVerdictDir(null)).toBeNull();
});

test("reuse audit records one line per reuse and stays bounded", () => {
	const dir = scratch();
	const key = baseKey();
	const record = gateVerdictFromRun({ key, greenLine: `FRESH-GATE: GREEN commit=${key.candidate}`, completionLine: complete, candidate: key.candidate, elapsedMs: 140_000 });
	expect(record).not.toBeNull();
	appendGateVerdictReuse(dir, record!, 3, 2);
	appendGateVerdictReuse(dir, record!, 4, 2);
	appendGateVerdictReuse(dir, record!, 5, 2);
	const rows = readdirSync(dir).includes("reuse.jsonl") ? readFileSync(join(dir, "reuse.jsonl"), "utf8").trim().split("\n") : [];
	expect(rows).toHaveLength(2);
	const last = JSON.parse(rows.at(-1)!);
	expect(last.key).toBe(gateVerdictKeyId(key));
	expect(last.judgedMs).toBe(140000);
	expect(last.elapsedMs).toBe(5);
});

test("a MISS returns before any unlink, so a concurrent writer's record survives", () => {
	const key = baseKey();
	const live = gateVerdictFromRun({ key, greenLine: green(key), completionLine: complete, candidate: key.candidate, elapsedMs: 1 })!;
	const dir = join(scratch(), "store-miss");
	const path = join(dir, `${gateVerdictKeyId(key)}.json`);
	const files = new Map<string, string>([[path, JSON.stringify(live)]]);
	let unlinked = 0;
	const vanished = (): never => { throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }); };
	// The window: this reader's lstat lands before the writer's rename, so the record is reported absent
	// while the writer's bytes are already in place under the same name.
	const missFs: GateVerdictFs = {
		lstatSync: vanished,
		readFileSync: (read) => files.get(read) ?? "",
		unlinkSync: (removed) => { unlinked += 1; files.delete(removed); },
	};
	expect(readGateVerdict(dir, key, key.candidate, { fs: missFs })).toBeNull();
	expect(unlinked).toBe(0);
	expect(files.get(path)).toBe(JSON.stringify(live));

	// Planted negative: the removal rule for a record that IS there and cannot be read is unchanged.
	let removed = 0;
	const deniedFs: GateVerdictFs = {
		lstatSync: () => { throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }); },
		readFileSync: () => "",
		unlinkSync: () => { removed += 1; },
	};
	expect(readGateVerdict(dir, key, key.candidate, { fs: deniedFs })).toBeNull();
	expect(removed).toBe(1);
});

test("a deferred or tokenless GREEN is never recorded", () => {
	const key = baseKey();
	expect(gateVerdictFromRun({ key, greenLine: green(key), completionLine: complete, candidate: key.candidate, elapsedMs: null })).not.toBeNull();
	// Planted: the two deferral shapes the producer can emit today, plus a producer that emits no token.
	for (const line of [
		"FRESH-GATE: COMPLETION deferred-to-ci n=3 ci=active",
		"FRESH-GATE: COMPLETION deferred-to-paused-ci n=3 ci=paused",
		undefined,
		"FRESH-GATE: COMPLETION whatever",
	]) {
		expect(gateVerdictFromRun({ key, greenLine: green(key), completionLine: line, candidate: key.candidate, elapsedMs: null })).toBeNull();
	}
});

test("only the producer's exact completion grammar records", () => {
	const key = baseKey();
	// Planted (box [c]): a token that only STARTS with the word complete, and three malformed variants of the real
	// line. Each would have been recorded by a prefix match and reused as a full PASS.
	for (const line of [
		"FRESH-GATE: COMPLETION complete-invalid ci=active",
		"FRESH-GATE: COMPLETION complete",
		"FRESH-GATE: COMPLETION complete ci=",
		"FRESH-GATE: COMPLETION complete ci=active extra",
	]) {
		expect(gateVerdictFromRun({ key, greenLine: green(key), completionLine: line, candidate: key.candidate, elapsedMs: null }), line).toBeNull();
	}
	// Control: the real line still records, including a paused-CI state the producer can name; surrounding whitespace is
	// trimmed before the grammar is matched, which is tolerance the parser has always had.
	for (const line of ["FRESH-GATE: COMPLETION complete ci=active", "FRESH-GATE: COMPLETION complete ci=UNKNOWN",
		" FRESH-GATE: COMPLETION complete ci=active\t"]) {
		expect(gateVerdictFromRun({ key, greenLine: green(key), completionLine: line, candidate: key.candidate, elapsedMs: null }), line).not.toBeNull();
	}
});
