/**
 * PIPECHECK1 (ompkit-dv2n6): `omp-kit pipeline check --bead` is code run when a bead is
 * filed. The module under test is loaded through PIPELINE_MODULE so the planted box can point
 * the harness at the parent commit's src/bead-pipeline.ts; at the parent the tests fail on
 * their assertions (live refusal, tracker policy), never on import.
 */
import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as grammar from "../../src/acceptance-grammar.ts";
import { makeHarness, type Harness } from "./harness.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineExports;

const TEMPLATE = readFileSync(join(import.meta.dir, "../../config/beads-policy.template.yaml"), "utf8");
const CONTROL = "- [ ] [a] [build] control: the check passes: `bun test ./tests/cli/x.test.ts` -> rc 0";
const PLANTED = "- [ ] [b] [build] planted: the check fails against the parent: `false` -> rc 1";
const CONTROL_NO_FILE = "- [ ] [a] [build] control: the check passes: `true` -> rc 0";
const PLANTED_NO_FILE = "- [ ] [b] [build] planted: the known bad case fails: `false` -> rc 1";

function policy(h: Harness): void {
	mkdirSync(join(h.repo, ".beads"), { recursive: true });
	writeFileSync(join(h.repo, ".beads", "policy.yaml"), TEMPLATE);
}

function putBead(h: Harness, id: string, row: { description: string; acceptance_criteria: string; labels?: string[] }): void {
	h.registerTracker(h.repo, [id]);
	writeFileSync(h.beadFile(id), JSON.stringify([{ id, status: "open", assignee: null, ...row }]));
}

const check = (h: Harness, bead: string, extra: Record<string, string | true> = {}) =>
	h.run("check", { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, ...extra });

const issues = (result: { data: Record<string, unknown> }) => (result.data["issues"] ?? []) as { code: string; detail: string }[];

test("pipeline-check admissible returns ok true and a refused bead names the box and missing word", async () => {
	const h = await makeHarness({ files: { "tests/cli/x.test.ts": "export {};\n" } });
	policy(h);
	h.mkBead("kit-ok", { boxes: [CONTROL, PLANTED], paths: "tests/cli/x.test.ts src/work.txt changelog.d/ok.md" });
	const good = await check(h, "kit-ok");
	expect(good.code, JSON.stringify(good.data)).toBe(0);
	expect(good.data["ok"]).toBe(true);

	h.mkBead("kit-refused", { boxes: [CONTROL, "- [ ] [b] [build] another check: `true` -> rc 0"], paths: "tests/cli/x.test.ts src/work.txt changelog.d/refused.md" });
	const bad = await check(h, "kit-refused");
	expect(bad.code).toBe(2);
	expect(bad.data["ok"]).toBe(false);
	const refusal = issues(bad);
	expect(refusal.some((issue) => issue.code === "PLANT_MISSING" && issue.detail.includes("[b]") && issue.detail.includes("planted:"))).toBe(true);
}, fixtureDeadlineS(30) * 1000);

test("pipeline-check refuses a live box at filing", async () => {
	const h = await makeHarness({ files: { "tests/cli/x.test.ts": "export {};\n" } });
	policy(h);
	const live = "- [ ] [z] [live] live proof: `true` -> rc 0";
	h.mkBead("kit-live", { boxes: [CONTROL, PLANTED, live], paths: "tests/cli/x.test.ts src/work.txt changelog.d/live.md" });
	const result = await check(h, "kit-live");
	expect(result.data["ok"]).toBe(false);
	expect(issues(result).some((issue) => issue.code === "LIVE_ARGV" && issue.detail.includes("[z]") && issue.detail.includes("[live]"))).toBe(true);
}, fixtureDeadlineS(30) * 1000);

test("pipeline-check paths-closed refuses acceptance files, wrong fragments and shared surfaces without README", async () => {
	const h = await makeHarness({ files: { "tests/cli/x.test.ts": "export {};\n" } });
	policy(h);
	h.mkBead("kit-unclosed", { boxes: [CONTROL, PLANTED], paths: "src/work.txt changelog.d/unclosed.md" });
	const unclosed = await check(h, "kit-unclosed");
	expect(unclosed.data["ok"]).toBe(false);
	expect(issues(unclosed).some((issue) => issue.code === "PATHS_NOT_CLOSED" && issue.detail.includes("tests/cli/x.test.ts"))).toBe(true);

	h.mkBead("kit-badfrag", { boxes: [CONTROL, PLANTED], paths: "tests/cli/x.test.ts changelog.d/wrong.md" });
	const badfrag = await check(h, "kit-badfrag");
	expect(issues(badfrag).some((issue) => issue.code === "PATHS_NOT_CLOSED" && issue.detail.includes("changelog.d/wrong.md") && issue.detail.includes("changelog.d/badfrag.md"))).toBe(true);

	h.mkBead("kit-shared", { boxes: [CONTROL, PLANTED], paths: "tests/cli/x.test.ts src/commands.ts changelog.d/shared.md" });
	const shared = await check(h, "kit-shared");
	expect(issues(shared).some((issue) => issue.code === "PATHS_NOT_CLOSED" && issue.detail.includes("README.md"))).toBe(true);

	h.mkBead("kit-closed", { boxes: [CONTROL, PLANTED], paths: "tests/cli/x.test.ts README.md src/work.txt changelog.d/closed.md" });
	const closed = await check(h, "kit-closed");
	expect(closed.data["ok"], JSON.stringify(closed.data)).toBe(true);
}, fixtureDeadlineS(30) * 1000);

test("pipeline-check acceptance-in-description names the field remedy and admits the field-set bead", async () => {
	const h = await makeHarness({ files: { "tests/cli/x.test.ts": "export {};\n" } });
	policy(h);
	const id = "kit-in-description";
	const description = `WHAT: test fixture\n\nplant-parent: work.txt one\n\npaths: tests/cli/x.test.ts src/work.txt changelog.d/description.md\n\nAcceptance:\n${CONTROL}\n${PLANTED}\n`;
	putBead(h, id, { description, acceptance_criteria: "" });
	const bad = await check(h, id);
	expect(bad.data["ok"]).toBe(false);
	const problem = issues(bad)[0];
	expect(problem?.code).toBe("ACCEPTANCE_IN_DESCRIPTION");
	expect(problem?.detail).toContain(`br update ${id} --acceptance-criteria '<boxes>'`);
	expect(problem?.detail).not.toContain("no runnable acceptance boxes");

	putBead(h, id, { description, acceptance_criteria: `${CONTROL}\n${PLANTED}\n` });
	const good = await check(h, id);
	expect(good.data["ok"], JSON.stringify(good.data)).toBe(true);
}, fixtureDeadlineS(30) * 1000);

test("pipeline-check paths-have-test refuses no test path and skips the no-paths bead", async () => {
	const h = await makeHarness({ files: { "tests/cli/x.test.ts": "export {};\n" } });
	policy(h);
	h.mkBead("kit-no-test", { boxes: [CONTROL_NO_FILE, PLANTED_NO_FILE], paths: "work.txt src/work.txt changelog.d/no-test.md" });
	const noTest = await check(h, "kit-no-test");
	expect(noTest.data["ok"]).toBe(false);
	const problem = issues(noTest).find((issue) => issue.code === "PATHS_NO_TEST");
	expect(problem).toBeDefined();
	expect(problem?.detail).toContain("add the test file to paths:");
	expect(problem?.detail).toContain("NO_TEST_PATH");
	expect(problem?.detail).toContain("CANDIDATE_ESCAPES_PATHS");

	h.mkBead("kit-no-paths", { boxes: [CONTROL, PLANTED], paths: null });
	const noPaths = await check(h, "kit-no-paths");
	expect(issues(noPaths).some((issue) => issue.code === "PATHS_NO_TEST")).toBe(false);
	expect(noPaths.data["ok"], JSON.stringify(noPaths.data)).toBe(true);
}, fixtureDeadlineS(30) * 1000);

test("pipeline-check tracker-policy refuses a policy-less tracker and admits a gated one", async () => {
	const h = await makeHarness({ files: { "tests/cli/x.test.ts": "export {};\n" } });
	h.mkBead("kit-policy", { boxes: [CONTROL, PLANTED], paths: "tests/cli/x.test.ts src/work.txt changelog.d/policy.md" });
	rmSync(join(h.repo, ".beads", "policy.yaml"), { force: true });
	const absent = await check(h, "kit-policy");
	expect(absent.data["ok"]).toBe(false);
	const missing = issues(absent).find((issue) => issue.code === "TRACKER_POLICY_MISSING");
	expect(missing).toBeDefined();
	expect(missing?.detail).toContain(".beads/policy.yaml");
	expect(missing?.detail).toContain("config/beads-policy.template.yaml");

	mkdirSync(join(h.repo, ".beads"), { recursive: true });
	writeFileSync(join(h.repo, ".beads", "policy.yaml"), 'workflow:\n  gates:\n    "open -> closed":\n      require_all:\n        - min_reviewers: 1\n');
	const ungated = await check(h, "kit-policy");
	expect(issues(ungated).some((issue) => issue.code === "TRACKER_POLICY_MISSING")).toBe(true);

	policy(h);
	const gated = await check(h, "kit-policy");
	expect(gated.data["ok"], JSON.stringify(gated.data)).toBe(true);
}, fixtureDeadlineS(30) * 1000);

test("pipeline-check grammar-exports exposes the one grammar and HOUSE_ROLE_WORD", () => {
	expect(typeof grammar.acceptanceProblems).toBe("function");
	const role = grammar.HOUSE_ROLE_WORD;
	for (const word of ["control: x", "planted: x", "  control: x", "Control: x"]) expect(role.test(word)).toBe(true);
	for (const word of ["witness: x", "planted negative", "control", "the control: x", "other: x"]) expect(role.test(word)).toBe(false);
	const source = readFileSync(join(import.meta.dir, "../../src/bead-pipeline.ts"), "utf8");
	expect(source).toMatch(/import \{[^}]*HOUSE_ROLE_WORD[^}]*\} from "\.\/acceptance-grammar\.ts"/);
	expect(source).not.toMatch(/(?:const|let|var)\s+HOUSE_ROLE_WORD/);
});

test("pipeline-check ready-beads fixture records 40 real exports and their expected codes", () => {
	const dir = join(import.meta.dir, "../fixtures/ready-beads");
	const names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
	expect(names.length).toBe(40);
	for (const name of names) {
		const doc = JSON.parse(readFileSync(join(dir, name), "utf8")) as { bead: { id: string; description?: string; acceptance_criteria?: string; labels?: unknown }; expected: { codes: string[] } };
		const b = doc.bead;
		const acceptance = b.acceptance_criteria ?? "";
		const parsed = mod.parseAcceptanceBoxes(acceptance);
		const live = mod.parseLiveBoxes(acceptance);
		const problems = grammar.acceptanceProblems({
			id: b.id, description: b.description ?? "", acceptanceCriteria: acceptance,
			fields: { acceptance: { boxes: parsed.boxes }, paths: mod.parseDeclaredPaths(b.description ?? "", b.labels ?? []), live: parsed.live, liveBoxes: live.boxes, unreplayable: parsed.unreplayable },
		});
		expect(problems.map((problem) => problem.code), name).toEqual(doc.expected.codes);
	}
});
