/**
 * One acceptance grammar for the pipeline and `omp-kit verify`: a bead is
 * admitted only if every box is one verify can replay (its own parseBoxes and
 * unreplayableReason), the role comes only from the box text's leading
 * `control:`/`planted:` word, every box is judged by its exact stated outcome
 * (`-> rc N` passes only on exit N), and the control must be red at the
 * parent (CONTROL_PASSES_AT_PARENT otherwise) so a trivial planted box cannot
 * vouch for a change the control does not catch.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { BeadFields, PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const UNIFIED = [
	"- [ ] [a] [build] control: a bead written in the unified form is admitted with its boxes judged by stated rc: `bun test ./tests/x.test.ts` -> rc 0",
	"- [ ] [b] [build] planted: the same test against the parent fails: `sh -c 'git show HEAD~1:f > g || exit 3; bun test ./tests/x.test.ts; rc=$?; rm -f g; exit $rc'` -> rc 1",
].join("\n");

/** The fields the driver reads from a bead, built the way readBeadFields builds them. */
function fieldsOf(acceptance: string): BeadFields {
	const { boxes, live, unreplayable } = mod.parseAcceptanceBoxes(acceptance) as { boxes: BeadFields["acceptance"]["boxes"]; live: boolean; unreplayable?: string[] };
	return { acceptance: { commands: boxes.map((box) => box.cmd), passingControl: "", plantedFailure: "", pitfalls: [], boxes }, paths: [], live, unreplayable: unreplayable ?? [], assignee: null, status: null };
}

function refusal(acceptance: string): string {
	const out = mod.admissibility(fieldsOf(acceptance));
	return out.ok ? "" : out.reason;
}

test("the unified house form yields a control and a planted box judged by their stated outcome", () => {
	const { boxes } = mod.parseAcceptanceBoxes(UNIFIED);
	expect(boxes.map((box) => [box.label, box.role, box.expected])).toEqual([["a", "control", "rc 0"], ["b", "planted", "rc 1"]]);
	expect(boxes[1]?.cmd).toContain("|| exit 3");
	expect(mod.admissibility(fieldsOf(UNIFIED))).toEqual({ ok: true });
});

test("an o5mxe-style planted box with rc 0 (a passing mutation test) is admitted with its stated rc 0", () => {
	const text = "- [ ] [a] [build] control: the suite passes: `bun test ./tests/x` -> rc 0\n- [ ] [b] [build] planted: a mutation that breaks the rule makes the suite fail, and the mutation test itself passes: `bun test ./tests/mutation` -> rc 0";
	expect(mod.parseAcceptanceBoxes(text).boxes.find((box) => box.role === "planted")?.expected).toBe("rc 0");
	expect(mod.admissibility(fieldsOf(text))).toEqual({ ok: true });
});

test("the role comes only from the leading control:/planted: word; the bracket-tag spelling is unreplayable and refused", () => {
	expect(refusal("- [ ] [control] `true` -> rc 0\n- [ ] [planted] `false` -> rc 1")).toMatch(/verify cannot replay.*\[#1\] unsupported-phase/);
	expect(refusal("- [ ] [a] [build] Control: x: `true` -> rc 0\n- [ ] [b] [build] Planted: y: `false` -> rc 1")).toBe("");
	// A role word that is not the box's leading word does not count.
	expect(refusal("- [ ] [a] [build] this box is the control: `true` -> rc 0\n- [ ] [b] [build] and a planted: `false` -> rc 1")).toMatch(/no control box/);
});

test("admission equals verify's grammar: a bead with any box verify cannot replay is refused, naming it", () => {
	const good = "- [ ] [a] [build] control: x: `true` -> rc 0\n- [ ] [b] [build] planted: y: `false` -> rc 1";
	expect(refusal(good)).toBe("");
	// A multi-character id is a phase to verify, and not a known one.
	expect(refusal(`${good}\n- [ ] [c0] [build] extra: \`true\` -> rc 0`)).toMatch(/verify cannot replay.*unsupported-phase/);
	// An arrow before the command, and a box with no command.
	expect(refusal(`${good}\n- [ ] [c] [build] a -> b arrow first: \`true\` -> rc 0`)).toMatch(/arrow-before-command/);
	expect(refusal(`${good}\n- [ ] [c] [build] prose with no command at all`)).toMatch(/no-command/);
	// An unknown phase.
	expect(refusal(`${good}\n- [ ] [c] [someday] later: \`true\` -> rc 0`)).toMatch(/unsupported-phase/);
});

test("a bead with neither spelling, or only one role, is not admissible", () => {
	expect(refusal("- [ ] [a] [build] the suite passes: `true` -> rc 0\n- [ ] [b] [build] the planted run fails: `false` -> rc 1")).toMatch(/no control box/);
	expect(refusal("- [ ] [a] [build] control: x: `true` -> rc 0\n- [ ] [b] [build] something else: `false` -> rc 1")).toMatch(/no planted box/);
});

const SCOPED_PAIR = [
	"- [ ] [a] [build] control: the check passes: `true` -> rc 0",
	"- [ ] [a] [build] planted: its witness fails: `false` -> rc 1",
];

function writeScopedBead(h: Harness, boxes: readonly string[], description = "WHAT:\n(a) prove the check.\n\nWHY:\nVerify only the declared work."): string {
	const id = "ompkit-spec-parser";
	h.registerTracker(h.repo, [id]);
	writeFileSync(h.beadFile(id), JSON.stringify([{
		id,
		status: "open",
		description: `${description}\n\nplant-parent: work.txt one`,
		acceptance_criteria: boxes.join("\n"),
	}]));
	return id;
}

test("conveyor spec_parser P_SPEC_PARSER", async () => {
	const h = await makeHarness();
	const id = writeScopedBead(h, [
		...SCOPED_PAIR,
		"- [ ] [z] [build] extra check: `true` -> rc 0",
		"- [ ] [z] [build] planted: its witness fails: `false` -> rc 1",
	]);
	const fields = await mod.readBeadFields(h.env, id, fixtureDeadlineS(5), h.repo);
	const admission = mod.admissibility(fields);
	if (admission.ok && fields.acceptance.boxes.filter(box => box.label === "z").length === 2)
		throw new Error("not ok P_SPEC_PARSER: admission accepted two runnable boxes for undeclared WHAT scope z");
	expect(admission).toMatchObject({ ok: false, reason: expect.stringContaining("[z] undeclared WHAT scope") });
}, fixtureDeadlineS(10) * 1000);

// 22 cases frozen from tests/cli/bead-replayable.test.ts at 59d0d13fef311c2389650baf02811f8fb1bea6b3:
// PARITY (including its expanded QUOTED_OBLIGATIONS and ARROW_BEFORE) and SUFFIX_BOX.
// The oracle covers the r-verify-replayable grammar, not the Python linter's separate output-source policy.
const REPLAYABLE_CORPUS = [
	["- [ ] [a] [build] widget builds `sh scripts/ok.sh` -> prints ok; planted negative refused", null],
	["- [ ] [a] [build] widget builds and the UI looks right; planted negative refused", "no-command"],
	["- [ ] [a,b] [build] widget builds `sh scripts/ok.sh` -> rc 0; planted negative refused", "unsupported-phase"],
	["- [ ] [a] [b] [build] widget builds `sh scripts/ok.sh` -> rc 0; planted negative refused", "unsupported-phase"],
	["- [ ] [a] [after 7d] widget holds `sh scripts/ok.sh` -> rc 0; planted negative refused", "unsupported-phase"],
	["- [ ] [a] `sh scripts/ok.sh` -> rc 0 letter only, no phase; planted negative refused", null],
	["- [ ] [build] phase only `sh scripts/ok.sh` -> rc 0; planted negative refused", null],
	["- [ ] [a] [live] on the installed kit `sh scripts/ok.sh` -> rc 0; planted negative refused", null],
	["- [x] [a] [build] ticked but names no command; planted negative refused", "no-command"],
	["- [ ] [v] [live] verification note\n- [ ] [a] [landed] widget lands `sh scripts/ok.sh` -> rc 0; planted negative refused", null],
	["- [ ] [a] [build] exit-only `sh scripts/ok.sh`; planted negative refused", "command-not-followed-by-expected"],
	["- [ ] [a] [build] the seat moves it with `br update <id> --status in_review` once `true` -> rc 0", "command-not-followed-by-expected"],
	["- [ ] [a] [build] a fresh `scratch new` dir is used; replay `true` -> rc 0", "command-not-followed-by-expected"],
	["- [ ] [a] [build] `brew list --versions` shows the pin; `true` -> rc 0", "command-not-followed-by-expected"],
	["- [ ] [a] [build] the worker must `ask` before acting `true` -> rc 0", "command-not-followed-by-expected"],
	["- [ ] [a] [build] an arrow with no expected outcome `true` ->; planted negative refused", "command-not-followed-by-expected"],
	["- [ ] [a] [build] Replay `sh scripts/ok.sh` -> prints ok; obligation 'br update <id> --status in_review'", null],
	["- [ ] [a] [build] status open -> in_review is recorded `true` -> rc 0", "arrow-before-command"],
	["- [ ] [a] [landed] the open->closed move lands `sh scripts/ok.sh` -> prints ok; planted negative refused", "arrow-before-command"],
	["- [ ] [a] [build] status open '->' in_review `sh scripts/ok.sh` -> prints ok", null],
	["- [ ] [a] [build] Replay `sh scripts/ok.sh` -> prints ok; status open -> in_review", null],
	["- [ ] [a] [build] planted negative: an ignored output obligation is refused `true` -> rc 0; status=PUBLISHED", "assertion-like-suffix"],
] as const;

const sourceRoot = resolve(import.meta.dir, "../..");
const driverPath = "src/bead-pipeline.ts";
const specPath = "src/pipeline-spec.ts";

async function withParserMutant(
	path: string,
	old: string,
	replacement: string,
	check: (mutant: PipelineModule) => Promise<void>,
): Promise<void> {
	const tmp = ownedTmp("acceptance-grammar-mutant", { autoCleanup: false });
	try {
		const selected = join(sourceRoot, path);
		let mutated = false;
		const built = await Bun.build({
			entrypoints: [join(sourceRoot, driverPath)],
			outdir: tmp.path,
			target: "bun",
			plugins: [{
				name: "acceptance-grammar-mutant",
				setup(build) {
					build.onLoad({ filter: /(?:bead-pipeline|pipeline-spec)\.ts$/ }, ({ path }) => {
						if (path !== selected) return;
						const parts = readFileSync(path, "utf8").split(old);
						expect(parts.length, `unique mutation target in ${path}`).toBe(2);
						mutated = true;
						return { contents: parts.join(replacement), loader: "ts" };
					});
				},
			}],
		});
		expect(built.success && mutated).toBe(true);
		const entry = built.outputs.find(output => output.kind === "entry-point");
		if (entry === undefined) throw new Error("no mutant pipeline entrypoint");
		// The bundle is generated in owned scratch and does not exist at author time.
		await check((await import(entry.path)) as PipelineModule);
	} finally {
		tmp.cleanup();
	}
}

test("conveyor spec_parser CONTROL", async () => {
	for (const [acceptance, expected] of REPLAYABLE_CORPUS) {
		const build = mod.parseAcceptanceBoxes(acceptance);
		const live = mod.parseLiveBoxes(acceptance);
		const reasons = build.unreplayable.concat(live.unrunnable).map(problem => problem.split(" ").at(-1));
		expect(reasons, acceptance).toEqual(expected === null ? [] : [expected]);
		expect(build.boxes.length + live.boxes.length, acceptance).toBe(expected === null ? 1 : 0);
	}

	const h = await makeHarness();
	const read = (reader: PipelineModule, id: string) => reader.readBeadFields(h.env, id, fixtureDeadlineS(5), h.repo);
	const malformed = writeScopedBead(h, [
		...SCOPED_PAIR,
		"- [ ] [a] [build] no outcome: `true` ->",
		"- [ ] [z] [build] unexpected scope: `true` -> rc 0",
		"- [ ] [y] [live] unexpected live scope: `true` -> rc 0",
	], "WHAT: (a) prove the check with the example `(z)`. WHY: (y) old behavior.");
	const mixed = await runPipeline(h, malformed);
	expect(mixed["state"]).toBe("BLOCKED:needs-spec");
	expect(String(mixed["detail"])).toContain("[a] command-not-followed-by-expected; [z] undeclared WHAT scope; [y] undeclared WHAT scope");
	expect(h.calls("omp")).toEqual([]);

	const wrongScope = writeScopedBead(h, [...SCOPED_PAIR, "- [ ] [z] [build] extra check: `true` -> rc 0"]);
	expect(mod.admissibility(await read(mod, wrongScope))).toMatchObject({ ok: false, reason: expect.stringContaining("[z] undeclared WHAT scope") });
	await withParserMutant(specPath, "!scopes.has(box.letter)", "false", async mutant => {
		expect(mutant.admissibility(await read(mutant, wrongScope))).toEqual({ ok: true });
	});

	const noControl = writeScopedBead(h, [SCOPED_PAIR[0]!.replace("control: ", ""), SCOPED_PAIR[1]!]);
	expect(mod.admissibility(await read(mod, noControl))).toMatchObject({ ok: false, reason: expect.stringContaining("no control box:") });
	await withParserMutant(driverPath, 'if (!fields.acceptance.boxes.some((box) => roleWord(box, "control"))) {', "if (false) {", async mutant => {
		expect(mutant.admissibility(await read(mutant, noControl))).toEqual({ ok: true });
	});

	const valid = writeScopedBead(h, [...SCOPED_PAIR, "- [ ] [b] [live] check installed kit: `true` -> rc 0"],
		"WHAT:\n(a) prove the check.\n(b) check the installed kit.");
	const fields = await read(mod, valid);
	expect(mod.admissibility(fields)).toEqual({ ok: true });
	expect(fields.liveBoxes).toEqual([{ label: "b", cmd: "true", expected: "rc 0", item: 3 }]);
}, fixtureDeadlineS(25) * 1000);

test("module ceiling spec_parser", () => {
	// Immediate parent b3e566f6f1e27385e755be68ad98a4e5a734b639, measured from the Git blob.
	// The frozen measurements also let the staged gate's history-free archive run this specimen.
	const parent = { lines: 7876, bytes: 458737, longestByteLine: 567 };
	const measure = (path: string) => {
		const text = readFileSync(join(sourceRoot, path), "utf8");
		return {
			lines: lineCount(text),
			bytes: Buffer.byteLength(text),
			longestByteLine: text.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0),
		};
	};
	const driver = measure(driverPath);
	const spec = measure(specPath);
	expect(moduleSizeFinding(driverPath, driver.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding(specPath, spec.lines, null)).toBeNull();
	expect(moduleSizeFinding(driverPath, parent.lines + 1, parent.lines)).toContain("grew");
	console.log(`spec_parser module ceiling ${JSON.stringify({ parent, driver, spec })}`);
});

/** Wraps the fake omp: PIPELINE_TEST_PLANTED_RC overrides the planted rc every role reports in its result file. */
function installPlantedRc(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
rf=""
for a in "$@"; do case "$a" in @*) rf="\${a#@}";; esac; done
"${h.bin}/omp.base" "$@"; rc=$?
if [ -n "\${PIPELINE_TEST_PLANTED_RC:-}" ] && [ -n "$rf" ]; then
	out=$(grep -o '"resultFile":"[^"]*"' "$rf" | head -1 | cut -d'"' -f4)
	[ -f "$out" ] && python3 -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d["planted"]["rc"]=int(sys.argv[2]); json.dump(d, open(p, "w"))' "$out" "$PIPELINE_TEST_PLANTED_RC"
fi
exit $rc
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return out.data as Record<string, unknown>;
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function summary(data: Record<string, unknown>): string {
	return `${String(data["state"])} ${String(data["detail"])}`;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

const CONTROL = "- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0";

test("a unified-form bead runs end to end: the control is red at the parent, every box replays with its stated outcome", async () => {
	const h = await makeHarness();
	h.mkBead("ompkit-ag1", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0", CONTROL, "- [ ] [c] [build] planted: it fails: `false` -> rc 1"] });
	const data = await runPipeline(h, "ompkit-ag1");
	expect(summary(data)).toMatch(/^CLOSED/);
	const ledger = ledgerOf(h, "ompkit-ag1");
	expect(ledger.boxes.map((entry) => [entry.box, entry.disposition])).toEqual([["a", "satisfied"], ["b", "satisfied"], ["c", "satisfied"]]);
	expect(ledger.events.some((line) => /control box \[b\] is red at the parent/.test(line))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("a planted rc 0 mutation-test box is replayed as rc 0 and the builder's planted rc 0 is accepted", async () => {
	const h = await makeHarness();
	installPlantedRc(h);
	h.mkBead("ompkit-ag2", { boxes: [CONTROL, "- [ ] [c] [build] planted: the mutation test passes: `true` -> rc 0"] });
	const data = await runPipeline(h, "ompkit-ag2", { PIPELINE_TEST_PLANTED_RC: "0" });
	expect(summary(data)).toMatch(/^CLOSED/);
}, fixtureDeadlineS(120) * 1000);

test("a planted rc 0 box whose builder reports a failing planted rc is refused", async () => {
	const h = await makeHarness();
	h.mkBead("ompkit-ag3", { boxes: [CONTROL, "- [ ] [c] [build] planted: the mutation test passes: `true` -> rc 0"] });
	// The fake builder reports planted rc 1; the box states rc 0.
	const data = await runPipeline(h, "ompkit-ag3");
	expect(String(data["state"])).toBe("BLOCKED:PLANTED_MISMATCH");
}, fixtureDeadlineS(60) * 1000);

test("rc is exact: a planted command stating rc 1 that exits 2 fails the driver replay, and the builder's rc is held to the stated rc", async () => {
	const h = await makeHarness();
	h.mkBead("ompkit-ag4", { boxes: [CONTROL, "- [ ] [c] [build] planted: it fails with status one: `sh -c 'exit 2'` -> rc 1"] });
	const data = await runPipeline(h, "ompkit-ag4");
	expect(String(data["state"])).toBe("BLOCKED:replay-fail");
	expect(String(data["detail"])).toMatch(/exited rc 2.*"rc 1"/);
	// The fake builder reports planted rc 1, which is not the rc 3 this box states.
	h.mkBead("ompkit-ag5", { boxes: [CONTROL, "- [ ] [c] [build] planted: it fails with status three: `sh -c 'exit 3'` -> rc 3"] });
	expect(String((await runPipeline(h, "ompkit-ag5"))["state"])).toBe("BLOCKED:PLANTED_MISMATCH");
}, fixtureDeadlineS(120) * 1000);

test("a control that already passes at the parent is sent back as CONTROL_PASSES_AT_PARENT, so `planted: true -> rc 0` cannot vouch for it", async () => {
	const h = await makeHarness();
	installPlantedRc(h);
	h.mkBead("ompkit-ag6", { boxes: ["- [ ] [a] [build] control: it passes with or without the change: `true` -> rc 0", "- [ ] [b] [build] planted: a trivial mutation test: `true` -> rc 0"] });
	const data = await runPipeline(h, "ompkit-ag6", { PIPELINE_TEST_PLANTED_RC: "0" });
	expect(String(data["state"])).toBe("BLOCKED:rework-exhausted");
	expect(String(data["detail"])).toContain("CONTROL_PASSES_AT_PARENT");
	const ledger = ledgerOf(h, "ompkit-ag6");
	expect(ledger.events.some((line) => line.includes("control red-green proof refused before review: CONTROL_PASSES_AT_PARENT"))).toBe(true);
	// Every build was reworked on that reason; no reviewer was ever spawned.
	expect(h.calls("omp").filter((line) => line.includes("-reviewer-")).length).toBe(0);
	expect(h.calls("omp").filter((line) => line.includes("-builder-")).length).toBe(3);
}, fixtureDeadlineS(180) * 1000);

/**
 * Wraps the fake omp: each builder first writes tests/new-check.sh with the body in PIPELINE_TEST_NEWTEST (a test the
 * candidate adds; the fake builder's later append is never reached past its `exit`), and the file named by
 * PIPELINE_TEST_DATA_PATH (default data/needed.txt) when PIPELINE_TEST_DATA is set (a data fixture the test needs).
 */
function installTestWriter(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
label=""; prev=""
for a in "$@"; do
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done
case "$label" in *-builder-*)
	if [ -n "\${PIPELINE_TEST_NEWTEST:-}" ]; then
		mkdir -p tests
		printf '%s\\n' "$PIPELINE_TEST_NEWTEST" > tests/new-check.sh
	fi
	if [ -n "\${PIPELINE_TEST_DATA:-}" ]; then
		data="\${PIPELINE_TEST_DATA_PATH:-data/needed.txt}"
		mkdir -p "$(dirname "$data")"
		printf '%s\\n' "$PIPELINE_TEST_DATA" > "$data"
	fi;;
esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

// The harness's fake land reports a commit that never held the new test, so this control passes where the file is absent.
const NEW_TEST_CONTROL = "- [ ] [a] [build] control: the new check passes with the change: `[ -f tests/new-check.sh ] || exit 0; sh tests/new-check.sh` -> rc 0";
const PLANTED = "- [ ] [b] [build] planted: it fails: `false` -> rc 1";
/** Declared paths of a bead that ships a product file, a release note, the new test and optionally a data fixture. */
const newTestPaths = (bead: string, extra = ""): string => `src/work.txt changelog.d/${bead.split("-").at(-1)}.md tests/new-check.sh${extra}`;

test("(a) a candidate whose new test asserts the new behaviour is red at the parent with the test overlaid, and proceeds", async () => {
	const h = await makeHarness();
	installTestWriter(h);
	h.mkBead("ompkit-ag7", { boxes: [NEW_TEST_CONTROL, PLANTED], paths: newTestPaths("ompkit-ag7") });
	// The new behaviour is the product file: src/work.txt exists with the builder's line. At the parent it does not exist.
	const data = await runPipeline(h, "ompkit-ag7", { PIPELINE_TEST_NEWTEST: "grep -q 'pipeline build' src/work.txt; exit $?" });
	expect(summary(data)).toMatch(/^CLOSED/);
	expect(ledgerOf(h, "ompkit-ag7").events.some((line) => /control box \[a\] is red at the parent .* with 1 candidate test path\(s\) overlaid/.test(line))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("(b) a candidate whose new test only asserts something already true at the parent is sent back as CONTROL_PASSES_AT_PARENT", async () => {
	const h = await makeHarness();
	installTestWriter(h);
	// No absent-file escape here: the bare parent (no overlay) would make `sh tests/new-check.sh` trivially red (rc 127).
	const strict = ["- [ ] [a] [build] control: the new check passes with the change: `sh tests/new-check.sh` -> rc 0", PLANTED];
	h.mkBead("ompkit-ag8", { boxes: strict, paths: newTestPaths("ompkit-ag8") });
	// The new test passes against the old code: work.txt already starts with "one" at the parent. The test file is new, so
	// the bare parent (without it) would make the control trivially red; only the overlay shows it proves nothing.
	const data = await runPipeline(h, "ompkit-ag8", { PIPELINE_TEST_NEWTEST: "grep -q one work.txt; exit $?" });
	expect(String(data["state"])).toBe("BLOCKED:rework-exhausted");
	expect(String(data["detail"])).toContain("CONTROL_PASSES_AT_PARENT");
	expect(String(data["detail"])).toMatch(/even with the candidate's 1 changed test path\(s\) \(tests and fixtures\) overlaid, so the tests do not exercise the change/);
	expect(h.calls("omp").filter((line) => line.includes("-reviewer-")).length).toBe(0);
}, fixtureDeadlineS(180) * 1000);

test("(c) data-outside-test-root: a data file outside every test root is not overlaid, so its test is red at the parent for lack of the file and the candidate proceeds", async () => {
	const h = await makeHarness();
	installTestWriter(h);
	h.mkBead("ompkit-ag9", { boxes: [NEW_TEST_CONTROL, PLANTED], paths: newTestPaths("ompkit-ag9", " data/needed.txt") });
	// data/needed.txt is product-side data, not a test path: only tests/new-check.sh comes along, and at the parent the file it needs is absent.
	const data = await runPipeline(h, "ompkit-ag9", { PIPELINE_TEST_NEWTEST: "[ -f data/needed.txt ]; exit $?", PIPELINE_TEST_DATA: "needed" });
	expect(summary(data)).toMatch(/^CLOSED/);
	expect(ledgerOf(h, "ompkit-ag9").events.some((line) => /control box \[a\] is red at the parent .* with 1 candidate test path\(s\) overlaid/.test(line))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("(c) data-outside-test-root twin: the same data file under tests/fixtures is overlaid with the test, so the test passes at the parent and is sent back", async () => {
	const h = await makeHarness();
	installTestWriter(h);
	h.mkBead("ompkit-ag12", { boxes: [NEW_TEST_CONTROL, PLANTED], paths: newTestPaths("ompkit-ag12", " tests/fixtures/needed.txt") });
	const data = await runPipeline(h, "ompkit-ag12", { PIPELINE_TEST_NEWTEST: "[ -f tests/fixtures/needed.txt ]; exit $?", PIPELINE_TEST_DATA: "needed", PIPELINE_TEST_DATA_PATH: "tests/fixtures/needed.txt" });
	expect(String(data["state"])).toBe("BLOCKED:rework-exhausted");
	expect(String(data["detail"])).toContain("CONTROL_PASSES_AT_PARENT");
	expect(String(data["detail"])).toMatch(/2 changed test path\(s\)/);
}, fixtureDeadlineS(180) * 1000);

test("(d) a candidate that changed no test path is always reworked, even with a control that is red at the parent", async () => {
	const h = await makeHarness();
	// The control `false` is red at the parent (and anywhere); no test path changed, so no test proves the change.
	h.mkBead("ompkit-ag10", { boxes: ["- [ ] [a] [build] control: always red: `false` -> rc 0", PLANTED], paths: "src/work.txt changelog.d/ag10.md" });
	const data = await runPipeline(h, "ompkit-ag10");
	expect(String(data["state"])).toBe("BLOCKED:rework-exhausted");
	expect(String(data["detail"])).toContain("NO_TEST_PATH");
	expect(String(data["detail"])).toContain("no test proves the change");
	expect(h.calls("omp").filter((line) => line.includes("-reviewer-")).length).toBe(0);
	expect(h.calls("omp").filter((line) => line.includes("-builder-")).length).toBe(3);
}, fixtureDeadlineS(180) * 1000);

test("(e) a control that times out at the parent is not a red: BLOCKED:parent-proof-timeout", async () => {
	const h = await makeHarness();
	// At the parent src/work.txt does not exist, so the control sleeps past the bound; at the candidate it exits 0 at once.
	h.mkBead("ompkit-ag11", { boxes: ["- [ ] [a] [build] control: it needs the product file: `[ -f src/work.txt ] || sleep 30` -> rc 0", PLANTED] });
	const data = await runPipeline(h, "ompkit-ag11", { PIPELINE_TIMEOUT_S: "3" });
	expect(String(data["state"])).toBe("BLOCKED:parent-proof-timeout");
	expect(String(data["detail"])).toMatch(/did not finish within 3s at the parent/);
	expect(h.calls("omp").filter((line) => line.includes("-reviewer-")).length).toBe(0);
}, fixtureDeadlineS(120) * 1000);
