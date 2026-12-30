import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { appendIntent, readIntentJournal, reconcileIntent, type Intent, type IntentBinding } from "../../src/pipeline-intent.ts";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import type * as Pipeline from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";
import { makeHarness } from "./harness.ts";

const root = join(import.meta.dir, "../..");
const driverPath = "src/bead-pipeline.ts";
const driver = join(root, driverPath);

async function interruptingDriver(outputDir: string): Promise<string> {
	const subject = process.env["PIPELINE_MODULE"] ?? driver;
	const bundle = await Bun.build({ target: "bun", entrypoints: [subject], outdir: outputDir, plugins: [{
		name: "interrupt-checkpoint",
		setup(build) {
			build.onLoad({ filter: /\.ts$/ }, ({ path }) => {
				if (path !== subject) return;
				const text = readFileSync(path, "utf8");
				const writeSeam = 'atomicReplaceBytes(resolve(path), bytes, LEDGER_DURABILITY);';
				const anchor = text.includes(writeSeam) ? writeSeam : 'renameSync(tmp, path);\n}\n\nfunction sha256Hex';
				const parts = text.split(anchor);
				assert.equal(parts.length, 2, "fixture must intercept exactly the native ledger publication");
				const stamp = "ledger.updatedAt = new Date().toISOString();";
				const write = "function writeLedgerAtomic(";
				const start = text.indexOf(write);
				const at = text.indexOf(stamp, start);
				assert.ok(start >= 0 && at > start, "checkpoint must stamp the ledger before publication");
				const recycle = `if (process.env["FIXTURE_JOURNAL_INTERRUPT"] === "1" && ledger.driver !== undefined) {
					ledger.driver = { ...ledger.driver, pid: ${process.pid}, start: "previous-incarnation" };
				}\n\t`;
				const interrupt = `if (process.env["FIXTURE_JOURNAL_INTERRUPT"] === "1" && ledger.roles.builder.outcome === "DONE") process.exit(77);\n\t`;
				const planted = parts.join(interrupt + anchor);
				return { contents: planted.slice(0, at) + recycle + planted.slice(at), loader: "ts" };
			});
		},
	}] });
	const entry = bundle.outputs.find(output => output.kind === "entry-point");
	if (!bundle.success || entry === undefined) throw new Error("could not bundle checkpoint interruption fixture");
	return entry.path;
}

test("conveyor journal P_H05", async () => {
	const h = await makeHarness({ mode: "ovnfs" });
	const fixture = ownedTmp("journal-driver", { autoCleanup: false });
	try {
		const bead = "kit-journal-resume";
		h.mkBead(bead);
		const options = { bead, repo: h.repo, resultDir: h.resultDir, parent: h.parent, boardChannel: "testchan" };
		const entry = await interruptingDriver(fixture.path);
		const run = (interrupt: boolean) => runFixtureAsync([process.execPath, "-e", `
			import { runBeadPipeline } from ${JSON.stringify(entry)};
			await runBeadPipeline(${JSON.stringify(options)});
		`], { cwd: h.repo, env: { ...h.env, FIXTURE_JOURNAL_INTERRUPT: interrupt ? "1" : "0" }, floor_s: 25 });
		const interrupted = await run(true);
		assert.equal(interrupted.rc, 77, new TextDecoder().decode(interrupted.stderr));
		const state = join(h.resultDir, `${bead}.json`);
		const before = JSON.parse(readFileSync(state, "utf8"));
		expect(before.shas.candidate).toBeNull();
		expect(before.driver).toMatchObject({ pid: process.pid, start: "previous-incarnation" });
		expect(existsSync(join(h.resultDir, `${bead}.builder.result.json`))).toBe(true);
		await run(false);
		assert.equal(h.calls("omp").filter(call => call.includes(`--agent-name ${before.labels.builder}`)).length, 1,
			"P_H05: an interrupted checkpoint must not dispatch a second builder for the accepted result");
		expect(JSON.parse(readFileSync(state, "utf8")).roles.builder.outcome).toBe("DONE");
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(55) * 1000);

const pending = { operationKey: "a".repeat(64), proofDigest: "b".repeat(64), state: "pending" } as const;
const applied = { ...pending, state: "applied", candidate: "c".repeat(40), resultDigest: "d".repeat(64),
	diff: "e".repeat(64), calls: 1, tokens: 2, uncachedTokens: null } as const;

test("conveyor journal CONTROL", () => {
	const fixture = ownedTmp("journal-cas");
	const path = join(fixture.path, "bead.intents.jsonl");
	expect(reconcileIntent(readIntentJournal(path), pending)).toEqual({ kind: "start", revision: null });
	expect(appendIntent(path, null, pending)).toMatchObject({ kind: "written" });
	expect(appendIntent(path, null, pending)).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
	const waiting = readIntentJournal(path);
	assert.equal(waiting.kind, "ready");
	expect(reconcileIntent(waiting, pending)).toMatchObject({
		kind: "recover", next_safe_action: "verify-checkpoint-then-recover",
		receipt: { ...pending, next_safe_action: "verify-checkpoint-then-recover" },
	});
	expect(appendIntent(path, waiting.revision, applied)).toMatchObject({ kind: "written" });
	const settled = readIntentJournal(path);
	assert.equal(settled.kind, "ready");
	expect(reconcileIntent(settled, pending)).toMatchObject({ kind: "recover", receipt: applied });
	expect(appendIntent(path, settled.revision, pending)).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
	expect(reconcileIntent(settled, { ...pending, proofDigest: "f".repeat(64) })).toEqual({ kind: "hold", reason: "PROOF_MISMATCH" });
	const retryPath = join(fixture.path, "retry.intents.jsonl");
	const first = appendIntent(retryPath, null, pending);
	assert.equal(first.kind, "written");
	const noEffect = appendIntent(retryPath, first.revision, { ...pending, state: "no-effect" });
	assert.equal(noEffect.kind, "written");
	const second = appendIntent(retryPath, noEffect.revision, pending);
	assert.equal(second.kind, "written");
	expect(appendIntent(retryPath, first.revision, applied)).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
	expect(reconcileIntent(readIntentJournal(retryPath), pending)).toMatchObject({ kind: "recover", next_safe_action: "verify-checkpoint-then-recover" });
});

test("conveyor journal P_H11", async () => {
	const h = await makeHarness({ mode: "ovnfs" });
	const bead = "kit-journal-corrupt";
	h.mkBead(bead);
	const path = join(h.resultDir, `${bead}.json`);
	const link = join(h.resultDir, "other.json");
	const fresh = join(h.resultDir, "newer.intents.jsonl");
	const options = { bead, repo: h.repo, resultDir: h.resultDir, parent: h.parent, boardChannel: "testchan", env: h.env };
	// The fixture can select the exact parent driver at runtime.
	const pipeline = (await import(process.env["PIPELINE_MODULE"] ?? driver)) as typeof Pipeline;
	writeFileSync(path, '{"v":1,');
	await expect(pipeline.runBeadPipeline(options)).rejects.toMatchObject({ code: "LEDGER_CORRUPT" });
	const saved = readFileSync(path, "utf8");
	expect(saved).toBe('{"v":1,');
	const next = { ...options, bead: "kit-journal-linked" };
	symlinkSync(link, join(h.resultDir, `${next.bead}.json`));
	writeFileSync(link, '{"v":1,"shas":{},"roles":{}}');
	await expect(pipeline.runBeadPipeline(next)).rejects.toMatchObject({ code: "LEDGER_CORRUPT" });
	expect(h.calls("omp")).toEqual([]);
	expect(h.calls("br")).toEqual([]);
	writeFileSync(fresh, `${JSON.stringify({ ...pending, schema: 2 })}\n`);
	expect(readIntentJournal(fresh)).toEqual({ kind: "corrupt", reason: "ROW_OR_TRANSITION" });
	expect(appendIntent(fresh, null, pending)).toEqual({ kind: "corrupt", reason: "ROW_OR_TRANSITION" });
}, fixtureDeadlineS(20) * 1000);

function replayPending(reconcile: typeof reconcileIntent, seed: number, count: number): void {
	let rng = seed;
	let dispatches = 0;
	for (let i = 0; i < count; i++) {
		rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
		const binding: IntentBinding = { operationKey: rng.toString(16).padStart(64, "0"), proofDigest: pending.proofDigest };
		const current = new Map<string, Intent>([[binding.operationKey, { ...binding, state: "pending" }]]);
		const journal = { kind: "ready", revision: "f".repeat(64), current } as const;
		const decision = reconcile(journal, binding);
		dispatches += Number(decision.kind === "start");
		assert.deepEqual(decision, {
			kind: "recover", revision: journal.revision, next_safe_action: "verify-checkpoint-then-recover",
			receipt: { ...binding, state: "pending", next_safe_action: "verify-checkpoint-then-recover" },
		}, `P_FUZZ_JOURNAL seed=${seed} case=${i}`);
		current.set(binding.operationKey, { ...binding, state: "no-effect" });
		assert.deepEqual(reconcile(journal, binding), { kind: "start", revision: journal.revision });
	}
	assert.equal(dispatches, 0);
}

test("conveyor journal P_FUZZ_JOURNAL", async () => {
	for (const seed of [17, 73, 221]) replayPending(reconcileIntent, seed, 256);
	const path = join(root, "src/pipeline-intent.ts");
	const scratch = ownedTmp("journal-mutant", { autoCleanup: false });
	try {
		const build = await Bun.build({ entrypoints: [path], outdir: scratch.path, target: "bun", plugins: [{
			name: "collapse-pending-into-no-effect",
			setup(builder) {
				builder.onLoad({ filter: /\/pipeline-intent\.ts$/ }, ({ path: file }) => {
					const text = readFileSync(file, "utf8");
					const parts = text.split('if (intent.state === "pending") return pendingRecovery(intent, journal.revision);');
					assert.equal(parts.length, 2, "exactly one pending-intent reconciliation branch");
					return { contents: parts.join(""), loader: "ts" };
				});
			},
		}] });
		const entry = build.outputs.find(output => output.kind === "entry-point");
		assert.ok(build.success && entry !== undefined, "journal mutant must compile");
		// The mutated bundle is generated in scratch and its path is known only at runtime.
		const mutant = (await import(entry.path)) as { reconcileIntent: typeof reconcileIntent };
		assert.throws(() => replayPending(mutant.reconcileIntent, 17, 1), { name: "AssertionError", message: /^P_FUZZ_JOURNAL seed=17 case=0\n/ });
	} finally {
		scratch.cleanup();
	}
});

test("module ceiling journal", () => {
	// Immediate parent dae5ea40fca7989523650ee678403012134a1e3f, measured from the Git blob.
	const parent = { lines: 7821, bytes: 455871, longestByteLine: 567 };
	const measure = (path: string) => {
		const text = readFileSync(join(root, path), "utf8");
		return { lines: lineCount(text), bytes: Buffer.byteLength(text),
			longestByteLine: text.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0) };
	};
	const candidate = measure(driverPath);
	const journal = measure("src/pipeline-intent.ts");
	expect(moduleSizeFinding(driverPath, candidate.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding(driverPath, parent.lines + 1, parent.lines)).toContain("grew");
	expect(moduleSizeFinding("src/pipeline-intent.ts", journal.lines, null)).toBeNull();
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`journal module ceiling ${JSON.stringify({ parent, candidate, journal })}`);
});
