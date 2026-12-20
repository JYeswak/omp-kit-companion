import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { buildBeadPacket, FORBIDDEN_READS, type BeadPacketInput } from "../../src/bead-packet.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness } from "./harness.ts";
import type * as Pipeline from "../../src/bead-pipeline.ts";
import type { PreviewContext, ReplayReadback } from "../../src/pipeline-preview.ts";

const root = join(import.meta.dir, "../..");
const driver = "src/bead-pipeline.ts";
// The exact parent module is selected by plant-parent.sh.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? join(root, driver))) as typeof Pipeline;
const CONTROL = "- [ ] [a] [build] control: run the affected check: `bun test ./tests/local.test.ts` -> rc 0";
const PLANTED = "- [ ] [a] [build] planted: the known bad case fails: `bun test ./tests/local.test.ts -t known-bad` -> rc 1 and prints AssertionError: known-bad";
const valid = [CONTROL, PLANTED].join("\n");

function fields(text = valid): Pipeline.BeadFields {
	const parsed = mod.parseAcceptanceBoxes(text);
	return { acceptance: { commands: parsed.boxes.map(box => box.cmd), passingControl: parsed.boxes.find(box => box.role === "control")?.cmd ?? "",
		plantedFailure: parsed.boxes.find(box => box.role === "planted")?.cmd ?? "", pitfalls: [], boxes: parsed.boxes },
		live: parsed.live, unreplayable: parsed.unreplayable, paths: ["tests/local.test.ts"], assignee: null, status: "open",
		plantParentDecl: { path: "src/tool.ts", symbol: "judge" }, liveBoxes: mod.parseLiveBoxes(text).boxes, liveUnrunnable: mod.parseLiveBoxes(text).unrunnable };
}

const context = { bead: "kit-preview", repo: root, resultDir: join(root, "var/preview"), parent: "a".repeat(40) } satisfies PreviewContext;
const f01 = (input: Pipeline.BeadFields, options: PreviewContext) => mod.admissibility(input, options);

function packet(fields0 = fields()): BeadPacketInput {
	const { commands, passingControl, plantedFailure, pitfalls } = fields0.acceptance;
	return { bead: context.bead, repo: context.repo, role: "builder", parentSha: context.parent, ownedPaths: fields0.paths, excluded: [],
		acceptance: commands, passingControl, plantedFailure, gateContract: "run only the admitted replay", pitfalls,
		output: { resultFile: join(context.resultDir, "builder.result.json"), candidateSha: "" } };
}

test("conveyor spec_preview P_F01", () => {
	const all = fields("- [ ] [a] [build] check without replay argv\n- [ ] [a] [live] check without an installed command");
	all.paths = [];
	all.plantParentDecl = null;
	const keys = f01(all, { ...context, parent: "" });
	const expected = ["CONTROL_MISSING", "LIVE_ARGV", "OWNED_PATHS", "PARENT", "PLANT_MISSING", "REPLAY_ARGV"];
	assert.deepEqual("issues" in keys ? [...new Set(keys.issues.map(issue => issue.code))].sort() : [], expected,
		"P_F01: name all six missing replay prerequisites in one read-only decision");
	for (const [input, options, code] of [
		[fields(PLANTED), context, "CONTROL_MISSING"],
		[{ ...fields(), plantParentDecl: null }, context, "PLANT_MISSING"],
		[fields(), { ...context, parent: "" }, "PARENT"],
		[{ ...fields(), paths: [] }, context, "OWNED_PATHS"],
		[fields(`${valid}\n- [ ] [a] [build] never closed: \`abc -> rc 0`), context, "REPLAY_ARGV"],
		[fields(`${valid}\n- [ ] [a] [live] no run`), context, "LIVE_ARGV"],
	] as const) {
		const decision = f01(input, options);
		expect(decision).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ code })]) });
	}
});

test("conveyor spec_preview CONTROL", async () => {
	const h = await makeHarness();
	h.mkBead(context.bead, { boxes: [CONTROL, PLANTED], paths: "tests/local.test.ts", plantParent: "work.txt one [a]" });
	const trackerBefore = readFileSync(h.beadFile(context.bead), "utf8");
	const options = { "--bead": context.bead, "--repo": h.repo, "--result-dir": h.resultDir, "--parent": h.parent, "--paths": "tests/local.test.ts" };
	const invalid = await h.run("check", { ...options, "--result-dir": "relative-results" });
	expect(invalid).toMatchObject({ code: 2, data: { issues: expect.arrayContaining([expect.objectContaining({ code: "RESULT_DIR" })]) } });
	expect(h.calls("br")).toEqual([]);
	const clean = await h.run("check", options);
	assert.equal(clean.code, 0, JSON.stringify(clean.data));
	expect(clean.data).toMatchObject({ contract: { parent: h.parent, boxes: [{ argv: ["/bin/sh", "-c", "bun test ./tests/local.test.ts"] }, { role: "planted" }] } });
	expect(h.calls("br")).toHaveLength(1);
	for (const tool of ["omp", "vb", "ovnfs", "omp-kit"]) expect(h.calls(tool)).toEqual([]);
	expect(readFileSync(h.beadFile(context.bead), "utf8")).toBe(trackerBefore);
}, fixtureDeadlineS(20) * 1000);

test("conveyor spec_preview P_F11", () => {
	const out = f01(fields(), { ...context, resultDir: "../relative" });
	expect(out).toMatchObject({ ok: false, state: "BLOCKED:packet-invalid", issues: [{ code: "RESULT_DIR", field: "resultDir" }], nextArgv: ["pwd", "-P"] });
});

test("conveyor spec_preview P_F23", () => {
	const base = packet();
	const length = buildBeadPacket({ ...base, gateContract: "" }).bytes;
	for (const bytes of [4095, 4096, 4097]) {
		const out = f01(fields(), { ...context, packets: [{ ...base, gateContract: `é${"a".repeat(bytes - length - 2)}` }] });
		if (bytes <= 4096) expect(out).toMatchObject({ ok: true, contract: { packets: [{ role: "builder", bytes }] } });
		else expect(out).toMatchObject({ ok: false, state: "BLOCKED:packet-over-budget", issues: [{ code: "PACKET_OVER_BUDGET", field: "builder", bytes }] });
	}
});

const readback = (patch: Partial<ReplayReadback>): ReplayReadback => ({ index: 1, at: "candidate", rc: 1, output: "AssertionError: known-bad\n 1 fail", ...patch });

test("conveyor spec_preview P_F30", () => {
	for (const observation of [readback({ rc: 3 }), readback({ output: "AssertionError: unrelated\n 1 fail" })]) {
		expect(f01(fields(), { ...context, observations: [observation] })).toMatchObject({ ok: false, state: "BLOCKED:PLANTED_MISMATCH" });
	}
	expect(f01(fields(), { ...context, observations: [readback({})] }).ok).toBe(true);
});

test("conveyor spec_preview P_F32", () => {
	const sentinel = `${FORBIDDEN_READS[1]}discard-me-fixture`;
	const out = f01(fields(), { ...context, packets: [{ ...packet(), pitfalls: [sentinel] }] });
	expect(out).toMatchObject({ ok: false, state: "BLOCKED:packet-forbidden-read", issues: [{ code: "FORBIDDEN_READ", field: "builder" }] });
	expect(JSON.stringify(out)).not.toContain(sentinel);
});

test("conveyor spec_preview P_H02", () => {
	const noPlantFailure = fields(valid.replace("rc 1 and prints AssertionError: known-bad", "rc 0"));
	for (const index of [0, 1]) {
		expect(f01(noPlantFailure, { ...context, observations: [readback({ index, at: "parent", rc: 0, output: "1 pass" })] }))
			.toMatchObject({ ok: false, issues: [{ code: "VACUOUS_PARENT" }] });
	}
	const missing = fields(valid.replace("rc 1 and prints AssertionError: known-bad", "rc 127"));
	expect(f01(missing, { ...context, observations: [readback({ rc: 127, output: "missing program" })] }))
		.toMatchObject({ ok: false, issues: [{ code: "REPLAY_UNJUDGED" }] });
	expect(f01({ ...fields(), paths: ["."] }, context)).toMatchObject({ ok: false, issues: [{ code: "OWNED_PATHS" }] });
	const view = fields();
	view.newPaths = ["tests/unowned.test.ts"];
	expect(f01(view, context)).toMatchObject({ ok: false, issues: [{ code: "OWNED_PATHS" }] });
});

test("conveyor spec_preview P_A10", () => {
	const observed = [readback({ index: 0, rc: 1 }), readback({ rc: 0, output: "1 pass" }), readback({ output: "unrelated" })];
	const out = f01(fields(), { ...context, observations: observed });
	expect(out).toMatchObject({ ok: false, issues: [{ code: "CONTROL_FAILED" },
		{ code: "PLANTED_MISMATCH", detail: "planted check passed" },
		{ code: "PLANTED_MISMATCH", detail: "observed rc or assertion does not match the stated outcome" }] });
});

async function withMutant(file: string, before: string, after: string, check: (module: typeof Pipeline) => void): Promise<void> {
	const scratch = ownedTmp("preview-mutant", { autoCleanup: false });
	try {
		const selected = join(root, file);
		const built = await Bun.build({ entrypoints: [join(root, driver)], outdir: scratch.path, target: "bun", plugins: [{
			name: "preview-mutation", setup(builder) {
				builder.onLoad({ filter: /\.ts$/ }, ({ path }) => {
					if (path !== selected) return;
					const parts = readFileSync(path, "utf8").split(before);
					assert.equal(parts.length, 2, `exact mutation anchor in ${file}`);
					return { contents: parts.join(after), loader: "ts" };
				});
			},
		}] });
		const entry = built.outputs.find(item => item.kind === "entry-point");
		assert.ok(built.success && entry !== undefined);
		// Bundled mutants are generated in scratch and selected at runtime.
		check((await import(entry.path)) as typeof Pipeline);
	} finally { scratch.cleanup(); }
}

function fuzzReplay(check: typeof mod.admissibility, seed: number, count: number) {
	let state = seed;
	for (let i = 0; i < count; i++) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		const preview = check(fields(`${valid}\n- [ ] [a] [build] cut fence: \`fixture-${state.toString(36)} -> rc 0`), context);
		assert.equal(!preview.ok && preview.issues.some(issue => issue.code === "REPLAY_ARGV"), true, `P_FUZZ_SPEC_PREVIEW seed=${seed} case=${i}`);
	}
}

test("conveyor spec_preview P_FUZZ_SPEC_PREVIEW", async () => {
	for (const seed of [17, 73, 221]) fuzzReplay(mod.admissibility, seed, 256);
	await withMutant("src/pipeline-preview.ts", "if (fields.unreplayable.length > 0)", "if (false)", mutant => {
		assert.throws(() => fuzzReplay(mutant.admissibility, 17, 1), { name: "AssertionError", message: /^P_FUZZ_SPEC_PREVIEW seed=17 case=0/ });
	});
});

test("conveyor spec_preview P_H41", async () => {
	const textFields = ["what", "why", "fix", "scope", "gateContract", "passingControl", "plantedFailure", "repo", "bead"] as const;
	const listFields = ["acceptance", "pitfalls", "ownedPaths", "excluded", "moduleCeilings"] as const;
	for (const literal of FORBIDDEN_READS) {
		for (const field of [...textFields, ...listFields]) {
			const value = `${field === "repo" ? "/" : ""}fixture ${literal} end`;
			const p = { ...packet(), [field]: (listFields as readonly string[]).includes(field) ? [value] : value };
			expect(f01(fields(), { ...context, packets: [p] })).toMatchObject({ ok: false, issues: [{ code: "FORBIDDEN_READ" }] });
		}
	}
	expect(f01(fields(), { ...context, packets: [{ ...packet(), what: "safe description" }] }).ok).toBe(true);
	await withMutant("src/bead-packet.ts", "{ ...core, ...context, output: undefined }", "{ ...core, ...context, what: undefined, output: undefined }", mutant => {
		const decision = mutant.admissibility(fields(), { ...context, packets: [{ ...packet(), what: `synthetic ${FORBIDDEN_READS[0]}` }] });
		expect(decision.ok).toBe(true);
	});
});

test("module ceiling spec_preview", () => {
	// Immediate parent 9054ba9f05b6e1984b374598eca6ce5017071940; measured from its Git blob.
	const parent = { lines: 7821, bytes: 456964, longestByteLine: 567 };
	const measure = (file: string) => {
		const text = readFileSync(join(root, file), "utf8");
		return { lines: lineCount(text), bytes: Buffer.byteLength(text), longestByteLine: text.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0) };
	};
	const candidate = measure(driver);
	const preview = measure("src/pipeline-preview.ts");
	expect(moduleSizeFinding(driver, candidate.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding(driver, parent.lines + 1, parent.lines)).toContain("grew");
	expect(moduleSizeFinding("src/pipeline-preview.ts", preview.lines, null)).toBeNull();
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`spec_preview module ceiling ${JSON.stringify({ parent, candidate, preview })}`);
});
