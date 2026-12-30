/**
 * ADMITDEFECT1 (ompkit-vqgov): a bead whose acceptance creates a file its declared `paths:` miss is refused at admit,
 * naming the file, before any builder spawns. A named file that exists at the parent is only read by the box, so an
 * undeclared one is admitted. Measured cause: 12 of 14 CANDIDATE_ESCAPES_PATHS ends in pipeline/chief-171 had declared
 * paths that missed a test, fixture or changelog the bead's own box creates.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineModule from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

// Runtime-selected on purpose: the planted box sets PIPELINE_MODULE to the parent commit's bead-pipeline.ts, which a
// static import cannot express (harness.ts reads the same seam).
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineModule;

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineModule.PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineModule.PipelineLedger;
}

function beadOf(h: Harness, bead: string): { status: string; assignee: string | null } {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string; assignee: string | null }[])[0] as { status: string; assignee: string | null };
}

/** Role spawns the driver made for a bead: the fake omp logs every call with its `--agent-name`. */
function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;
}

/** Bead fields as the driver hands them to admissibility; the new-path finding is recorded by the driver, so it is passed separately, and so is the plant-parent declaration (null = none declared). */
function fieldsOf(boxes: string[], paths: string[], newPaths?: string[], plantParentDecl: PipelineModule.BeadFields["plantParentDecl"] = { path: "work.txt", symbol: "one" }): PipelineModule.BeadFields {
	const parsed = mod.parseAcceptanceBoxes(boxes.join("\n"));
	const fields: PipelineModule.BeadFields = { acceptance: { commands: parsed.boxes.map((box) => box.cmd), passingControl: "", plantedFailure: "", pitfalls: [], boxes: parsed.boxes }, paths, live: parsed.live, unreplayable: parsed.unreplayable, assignee: null, status: null, plantParentDecl };
	return newPaths === undefined ? fields : { ...fields, newPaths };
}

/** The harness's fake builder appends "pipeline build" to every owned path: this control is green at the candidate and
 * red at the parent for the declared product file, and names no file itself. */
const PRODUCT = "- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0";
/**
 * The test box plants its own green file and a planted-run helper, then runs it, so the replay needs nothing from the
 * fixture repo. The helper exits 1 until the build is present (the fake builder appends a line to src/x.ts, so it becomes
 * a directory) and 0 on the candidate, which is what the planted box states. tests/x.test.ts exists at no parent commit.
 */
const TEST_BOX = "- [ ] [a] [build] control: the new test passes: `sh -c 'mkdir -p tests scripts; printf \"import { expect, test } from \\\"bun:test\\\";\\ntest(\\\"x\\\", () => { expect(1).toBe(1); });\\n\" > tests/x.test.ts; printf \"#!/bin/sh\\n[ -d src/work.txt ] || exit 1\\nexit 0\\n\" > scripts/plant-parent.sh; bun test ./tests/x.test.ts'` -> rc 0";
// The box runs a test file the paths line misses: the ompkit-5ijlp / ompkit-dih0e / ompkit-q0cjy shape.
const MISSING = [
	PRODUCT,
	TEST_BOX,
	"- [ ] [c] [build] planted: the parent test fails: `sh scripts/plant-parent.sh src/x.ts X_MODULE -- bun test ./tests/x.test.ts` -> rc 1",
];

/** A neighbouring control: it reads work.txt, committed before the parent, and changes nothing the bead writes. */
const NEIGHBOUR = "work.txt";
const EXISTING = `- [ ] [d] [build] control: the neighbouring fixture is read: \`grep -q one ${NEIGHBOUR}\` -> rc 0`;

test("a bead whose acceptance runs a NEW tests/x.test.ts while paths list only src/x.ts is refused at admit naming tests/x.test.ts: no builder spawns", async () => {
	const h = await makeHarness();
	h.mkBead("kit-vq1", { boxes: MISSING, paths: "src/x.ts src/work.txt changelog.d/vq1.md" });

	const refused = await h.run("run", flags(h, "kit-vq1"));
	expect(refused.data["state"]).toBe("BLOCKED:needs-spec");
	const ledger = ledgerOf(h, "kit-vq1");
	expect(ledger.events.join("\n")).toContain("tests/x.test.ts");
	expect(ledger.events.join("\n")).toContain("not admissible");
	// It costs no model time and takes no claim: no role spawned, the bead is still open and unassigned.
	expect(spawns(h, "kit-vq1", "builder")).toBe(0);
	expect(spawns(h, "kit-vq1", "reviewer")).toBe(0);
	expect(spawns(h, "kit-vq1", "verifier")).toBe(0);
	expect(beadOf(h, "kit-vq1")).toEqual({ ...beadOf(h, "kit-vq1"), status: "open", assignee: null });
	expect(h.calls("omp").filter((line) => line.includes("kit-vq1"))).toEqual([]);
}, fixtureDeadlineS(240) * 1000);

test("control: the same bead with tests/x.test.ts added to its paths is admitted and builds", async () => {
	const h = await makeHarness();
	h.mkBead("kit-vq2", { boxes: MISSING, paths: "src/x.ts src/work.txt tests/x.test.ts changelog.d/vq2.md" });
	const admitted = await h.run("run", flags(h, "kit-vq2"));
	expect(ledgerOf(h, "kit-vq2").events.join("\n")).not.toContain("not admissible");
	expect(spawns(h, "kit-vq2", "builder")).toBe(1);
	expect(String(admitted.data["state"]).split(" ")[0]).toBe("CLOSED");
}, fixtureDeadlineS(300) * 1000);

test("a neighbouring-control box naming an existing undeclared test admits: a file that exists at the parent is a read, not a write", async () => {
	const h = await makeHarness();
	h.mkBead("kit-vq4", { boxes: [...MISSING, EXISTING], paths: "src/x.ts src/work.txt tests/x.test.ts changelog.d/vq4.md" });
	const admitted = await h.run("run", flags(h, "kit-vq4"));
	const events = ledgerOf(h, "kit-vq4").events.join("\n");
	expect(events).not.toContain("not admissible");
	expect(events).not.toContain(`${NEIGHBOUR};`);
	expect(String(admitted.data["state"]).split(" ")[0]).toBe("CLOSED");
	expect(spawns(h, "kit-vq4", "builder")).toBe(1);
}, fixtureDeadlineS(300) * 1000);

test("a bead whose box names its own changelog fragment must declare the fragment even though an earlier build wrote it", async () => {
	// changelog.d/vq5.md is committed before the parent: the fragment exists, and is still the bead's write.
	const h = await makeHarness({ files: { "changelog.d/vq5.md": "- earlier note\n" } });
	h.mkBead("ompkit-vq5", {
		boxes: [...MISSING, "- [ ] [e] [build] control: the release note is present: `test -f changelog.d/vq5.md` -> rc 0"],
		paths: "src/x.ts src/work.txt tests/x.test.ts",
	});
	const refused = await h.run("run", flags(h, "ompkit-vq5"));
	expect(refused.data["state"]).toBe("BLOCKED:needs-spec");
	expect(ledgerOf(h, "ompkit-vq5").events.join("\n")).toContain("changelog.d/vq5.md");
	expect(spawns(h, "ompkit-vq5", "builder")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("admittance: a no-paths bead is admitted or refused by what its acceptance names, never exempt", async () => {
	const h = await makeHarness();
	// No declared paths: DERIVEPATHS1 derives them from the acceptance. This acceptance names tests/x.test.ts, src/x.ts
	// and the src/work.txt its test probes; the fixture's parent has no tests/ or src/ directory, so the names are typos
	// by the derivation's rule and the bead is refused naming them — never admitted on a partial match.
	h.mkBead("kit-vq3", { boxes: MISSING, paths: null });
	expect((await h.run("run", flags(h, "kit-vq3"))).data["state"]).toBe("BLOCKED:needs-spec");
	const events = ledgerOf(h, "kit-vq3").events.join("\n");
	expect(events).toContain("not admissible");
	expect(events).toContain("tests/x.test.ts");
	expect(events).toContain("directories that do not exist");
	expect(spawns(h, "kit-vq3", "builder")).toBe(0);

	// The path SOURCE is what admits: a declaration, or a derivation that names files. Fields with neither (an older
	// caller, a declared line, a `--paths` override) keep today's shape, and a derivation that names a typo is refused.
	const noFiles = fieldsOf([
		"- [ ] [a] [build] control: it runs: `true` -> rc 0",
		"- [ ] [b] [build] planted: it fails: `false` -> rc 1",
	], []);
	expect(mod.admissibility(noFiles).ok).toBe(true);
	expect(mod.admissibility({ ...noFiles, derivation: { paths: ["tests/x.test.ts"], entries: [{ path: "tests/x.test.ts", basis: "creates" }], creates: ["tests/x.test.ts"], missing: [], named: 1 } }).ok).toBe(true);
	expect(mod.admissibility({ ...noFiles, derivation: { paths: [], entries: [], creates: [], missing: ["src/x.ts"], named: 1 } })).toEqual({ ok: false, reason: expect.stringContaining("src/x.ts") });
	// A declared line is a source on its own, even for a file the build creates.
	expect(mod.admissibility(fieldsOf([
		"- [ ] [a] [build] control: the new test passes: `bun test ./tests/x.test.ts` -> rc 0",
		"- [ ] [b] [build] planted: it fails: `false` -> rc 1",
	], ["tests/x.test.ts"])).ok).toBe(true);
}, fixtureDeadlineS(240) * 1000);

test("declared-path coverage: a directory declared with a trailing `/` covers its files, a bare path is a file, and a recorded new path is refused naming it", () => {
	if (typeof mod.acceptancePathsUncovered !== "function") return; // parent lacks the extractor: the behavioural boxes carry the proof
	expect(mod.admissibility(fieldsOf(MISSING, ["src/x.ts", "src/work.txt", "tests/"])).ok).toBe(true);
	expect(mod.admissibility(fieldsOf(MISSING, ["src/x.ts", "src/work.txt"], ["tests/x.test.ts"]))).toEqual({ ok: false, reason: expect.stringContaining("tests/x.test.ts") });
	expect(mod.admissibility(fieldsOf(MISSING, ["src/x.ts", "src/work.txt"], [])).ok).toBe(true);
});

/**
 * F1: the inline planted idiom writes `<file>.plant-parent.<ext>` and `rm`s it in the same command; scripts/plant-parent.sh
 * leaves the same scratch copy. Neither is ever committed, so neither is a file the bead must declare.
 */
test("the inline plant-parent idiom and any file the same command removes are not owned writes", () => {
	if (typeof mod.acceptanceScratchPaths !== "function") return; // parent lacks the extractor: the behavioural boxes carry the proof
	const box = "- [ ] [a] [build] planted: x: `sh -c 'git show HEAD~1:src/bead-pipeline.ts > src/bead-pipeline.plant-parent.ts; bun test ./tests/x.test.ts; rm -f src/bead-pipeline.plant-parent.ts'` -> rc 1";
	const boxes = mod.parseAcceptanceBoxes(box).boxes;
	// B2: `HEAD~1:src/bead-pipeline.ts` is a rev:path read, so only the write target and the test are named.
	expect(mod.acceptanceNamedPaths(boxes[0]?.cmd ?? "")).toEqual(["src/bead-pipeline.plant-parent.ts", "tests/x.test.ts"]);
	expect([...mod.acceptanceScratchPaths(boxes[0]?.cmd ?? "")]).toEqual(["src/bead-pipeline.plant-parent.ts"]);
	// Only the new test is missing; the scratch copy and the product file are not.
	expect(mod.acceptancePathsUncovered(["src/bead-pipeline.ts"], boxes, "ompkit-x", () => false)).toEqual(["tests/x.test.ts"]);
	// The scratch suffix alone is exempt even when the box does not `rm` it (scripts/plant-parent.sh removes it on exit).
	expect(mod.acceptancePathsUncovered([], mod.parseAcceptanceBoxes("- [ ] [a] [build] control: x: `test -f scripts/x.plant-absent.py` -> rc 0").boxes, "ompkit-x", () => false)).toEqual([]);
	expect(mod.declaredCovers("prompts/*", "prompts/pipeline-builder.md")).toBe(true);
	expect(mod.declaredCovers("src/*", "src/a/b.ts")).toBe(true);
	expect(mod.declaredCovers("src/x.ts", "src/x.test.ts")).toBe(false);
	// B1: a star mid-path is a prefix up to the star — land's original rule, which admit shares.
	expect(mod.declaredCovers("prompts/pipeline-builder*.md", "prompts/pipeline-builder@v1.md")).toBe(true);
	expect(mod.declaredCovers("prompts/pipeline-verifier*.md", "prompts/pipeline-verifier@v1.md")).toBe(true);
	expect(mod.declaredCovers("prompts/pipeline-builder*.md", "prompts/pipeline-reviewer@v1.md")).toBe(false);
	// B1 at admit: a box that writes the prompt file its declared mid-path glob covers is admitted.
	const promptBox = "- [ ] [a] [build] control: x: `test -f prompts/pipeline-builder@v1.md` -> rc 0";
	expect(mod.acceptancePathsUncovered(["prompts/pipeline-builder*.md"], mod.parseAcceptanceBoxes(promptBox).boxes, "ompkit-x", () => false)).toEqual([]);
});

/** B2: `<rev>:<path>` after a git show reads another tree, never a file this bead writes. */
test("a rev:path token from a git show is a read, not an owned write", () => {
	if (typeof mod.acceptanceNamedPaths !== "function") return; // parent lacks the extractor
	const box = "- [ ] [a] [build] control: x: `git -C /Users/josh/.claude show 41f6d2da~1:skills/planning-arc/assets/INTENT_template.md > /dev/null` -> rc 0";
	expect(mod.acceptanceNamedPaths(mod.parseAcceptanceBoxes(box).boxes[0]?.cmd ?? "")).toEqual([]);
	// The redirection target of that same show is still named.
	const local = "- [ ] [a] [build] control: x: `git show HEAD~1:tests/x.test.ts > src/snap.txt` -> rc 0";
	expect(mod.acceptanceNamedPaths(mod.parseAcceptanceBoxes(local).boxes[0]?.cmd ?? "")).toEqual(["src/snap.txt"]);
});

/** B4: a path a command copies and then removes is scratch, not a shipped write. */
test("a cp-then-rm copy in the same command is scratch", () => {
	if (typeof mod.acceptanceScratchPaths !== "function") return; // parent lacks the extractor
	const box = "- [ ] [a] [build] control: x: `sh -c 'cp src/a.ts src/tmp-copy.ts && bun test ./tests/x.test.ts; rm -f src/tmp-copy.ts'` -> rc 0";
	const cmd = mod.parseAcceptanceBoxes(box).boxes[0]?.cmd ?? "";
	expect(mod.acceptanceNamedPaths(cmd)).toContain("src/tmp-copy.ts");
	expect([...mod.acceptanceScratchPaths(cmd)]).toEqual(["src/tmp-copy.ts"]);
	expect(mod.acceptancePathsUncovered(["src/a.ts", "tests/x.test.ts"], mod.parseAcceptanceBoxes(box).boxes, "ompkit-x", () => false)).toEqual([]);
});

/** F3: `pipeline run --paths` widens what the run owns, exactly as it does for the ledger and at land. */
test("a run --paths override that covers the new test is admitted, and the bead's own paths line is not consulted", async () => {
	const h = await makeHarness();
	h.mkBead("kit-vq6", { boxes: MISSING, paths: "src/x.ts src/work.txt changelog.d/vq6.md" });
	// --paths is a newline-separated repeatable flag (csvFlag).
	const refused = await h.run("run", { ...flags(h, "kit-vq6"), "--paths": "src/x.ts\nsrc/work.txt\ntests/x.test.ts\nchangelog.d/vq6.md" });
	expect(spawns(h, "kit-vq6", "builder")).toBe(1);
	expect(String(refused.data["state"])).toBe("CLOSED");
}, fixtureDeadlineS(300) * 1000);

/** F4: the fragment is fragmentPathFor's file (land's own rule), not a second derivation. */
test("a multi-hyphen bead's fragment is the last hyphen segment: changelog.d/2fdu7.md, not changelog.d/release-floor-pack-2fdu7.md", () => {
	if (typeof mod.acceptancePathsUncovered !== "function") return; // parent lacks the extractor
	const boxes = mod.parseAcceptanceBoxes("- [ ] [a] [build] control: x: `test -f changelog.d/2fdu7.md` -> rc 0").boxes;
	expect(mod.fragmentPathFor("ompkit-release-floor-pack-2fdu7")).toBe("changelog.d/2fdu7.md");
	// The real fragment is a write even though it exists at the parent; the mis-named file is not the bead's fragment.
	expect(mod.acceptancePathsUncovered(["src/x.ts"], boxes, "ompkit-release-floor-pack-2fdu7", () => true)).toEqual(["changelog.d/2fdu7.md"]);
});

/** ADMITPLANT1 (ompkit-nm3sx): a build bead declares `plant-parent: <file> <symbol>`; the driver resolves both against the parent commit at admit. */
test("planted parent: a bead without a plant-parent line, or naming a module or symbol the parent lacks, is refused at admit; a resolvable line is admitted", async () => {
	const paths = "src/x.ts src/work.txt tests/x.test.ts changelog.d/ap1.md";
	// The admission clause itself: no declaration, and the parent-tree problem the driver records.
	const missing = mod.admissibility(fieldsOf(MISSING, ["src/x.ts", "src/work.txt", "tests/x.test.ts"], [], null));
	expect(missing.ok).toBe(false);
	expect(missing.ok ? "" : missing.reason).toContain("plant-parent");
	expect(missing.ok ? "" : missing.reason).toContain("plant-parent: <file> <symbol>");
	const unresolvable = mod.admissibility({ ...fieldsOf(MISSING, ["src/x.ts", "src/work.txt", "tests/x.test.ts"]), plantParentProblem: "plant-parent line names src/nope.ts, which the parent abc does not hold" });
	expect(unresolvable.ok).toBe(false);
	expect(unresolvable.ok ? "" : unresolvable.reason).toContain("src/nope.ts");
	// Driver path: no declaration spawns no builder and refuses BLOCKED:needs-spec naming the line.
	const h = await makeHarness();
	h.mkBead("kit-ap1", { boxes: MISSING, paths, plantParent: null });
	const refused = await h.run("run", flags(h, "kit-ap1"));
	expect(refused.data["state"]).toBe("BLOCKED:needs-spec");
	expect(ledgerOf(h, "kit-ap1").events.join("\n")).toContain("plant-parent");
	expect(spawns(h, "kit-ap1", "builder")).toBe(0);
	// A module the parent lacks, and a symbol the parent file does not name: both refused at admit naming the name.
	h.mkBead("kit-ap2", { boxes: MISSING, paths, plantParent: "src/nope.ts one" });
	const noModule = await h.run("run", flags(h, "kit-ap2"));
	expect(noModule.data["state"]).toBe("BLOCKED:needs-spec");
	expect(ledgerOf(h, "kit-ap2").events.join("\n")).toContain("src/nope.ts");
	expect(spawns(h, "kit-ap2", "builder")).toBe(0);
	h.mkBead("kit-ap3", { boxes: MISSING, paths, plantParent: "work.txt missingSymbol" });
	const noSymbol = await h.run("run", flags(h, "kit-ap3"));
	expect(noSymbol.data["state"]).toBe("BLOCKED:needs-spec");
	expect(ledgerOf(h, "kit-ap3").events.join("\n")).toContain("missingSymbol");
	expect(spawns(h, "kit-ap3", "builder")).toBe(0);
	// A directory at the parent is not a module: its listing must not satisfy the symbol scan.
	h.mkBead("kit-ap5", { boxes: MISSING, paths, plantParent: "src one" });
	const dirPath = await h.run("run", flags(h, "kit-ap5"));
	expect(dirPath.data["state"]).toBe("BLOCKED:needs-spec");
	expect(ledgerOf(h, "kit-ap5").events.join("\n")).toContain("does not hold as a file");
	expect(spawns(h, "kit-ap5", "builder")).toBe(0);
	// A resolvable line (the parent's work.txt holds `one`) is admitted and builds.
	h.mkBead("kit-ap4", { boxes: MISSING, paths, plantParent: "work.txt one" });
	const admitted = await h.run("run", flags(h, "kit-ap4"));
	expect(ledgerOf(h, "kit-ap4").events.join("\n")).not.toContain("not admissible");
	expect(spawns(h, "kit-ap4", "builder")).toBe(1);
	expect(String(admitted.data["state"]).split(" ")[0]).toBe("CLOSED");
}, fixtureDeadlineS(360) * 1000);

test("no build box: a bead whose boxes are only landed/after is not asked for a planted parent, while one build box without a declaration is refused in the same clause", () => {
	const landedOnly = "- [ ] [a] [landed] control: the landed file is present: `true` -> rc 0\n- [ ] [b] [landed] planted: the parent lacks it: `false` -> rc 1";
	const landed = mod.parseAcceptanceBoxes(landedOnly);
	const fields: PipelineModule.BeadFields = { acceptance: { commands: landed.boxes.map((box) => box.cmd), passingControl: "", plantedFailure: "", pitfalls: [], boxes: landed.boxes }, paths: [], live: landed.live, unreplayable: landed.unreplayable, assignee: null, status: null, plantParentDecl: null };
	expect(mod.admissibility(fields)).toEqual({ ok: true });
	// One [build] box is enough to require the declaration, whatever the other boxes' phases.
	const oneBuild = "- [ ] [a] [build] control: it runs: `true` -> rc 0\n- [ ] [b] [landed] planted: it fails: `false` -> rc 1";
	const built = mod.parseAcceptanceBoxes(oneBuild);
	const refused = mod.admissibility({ ...fields, acceptance: { ...fields.acceptance, commands: built.boxes.map((box) => box.cmd), boxes: built.boxes }, unreplayable: built.unreplayable });
	expect(refused.ok).toBe(false);
	expect(refused.ok ? "" : refused.reason).toContain("plant-parent");
});

/** F8: a path inside a test-name filter is prose, not a file. */
test("a file name inside -t/--test-name-pattern is not an owned write", () => {
	if (typeof mod.acceptanceNamedPaths !== "function") return; // parent lacks the extractor
	const cmd = mod.parseAcceptanceBoxes("- [ ] [a] [build] control: x: `bun test ./tests/cli/x.test.ts -t \"src/bead-pipeline.ts fails\"` -> rc 0").boxes[0]?.cmd ?? "";
	expect(mod.acceptanceNamedPaths(cmd)).toEqual(["tests/cli/x.test.ts"]);
});
