/**
 * DERIVEPATHS1 (ompkit-ehl3z): a bead with no `paths:` line gets its owned paths from its own acceptance — a named file
 * that exists is `derived(exists)`, one the build creates in an existing directory is `derived(creates)` — and the
 * ledger records every derived path with that basis. A name whose directory does not exist either is a typo and refuses
 * the bead naming it (all-or-nothing; box [c]). Nothing named stays skipped with its reason, and a declared line is
 * never overridden. ADMITDEFECT1 (ompkit-vqgov) is the same rule read the other way, so both live beside `admissibility`.
 *
 * Runtime-selected module: the planted box sets PIPELINE_MODULE to the parent commit's bead-pipeline.ts, which a static
 * import cannot express (harness.ts reads the same seam).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineModule from "../../src/bead-pipeline.ts";
import type { PathDerivation } from "../../src/admit-derive.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineModule;

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineModule.PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineModule.PipelineLedger;
}

/** Role spawns the driver made for a bead: the fake omp logs every call with its `--agent-name`. */
function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;
}

// tests/keep.txt is committed before the parent, so an acceptance that reads it is derivable as `exists`; tests/added.txt
// is not, but its directory is, so it is derivable as `creates`. scripts/ghost/ does not exist, so that name is a typo.
const KEEP = { "tests/keep.txt": "keep\n" };
const READ = "- [ ] [a] [build] control: the fixture is read: `grep -q keep tests/keep.txt` -> rc 0";
const CREATES = "- [ ] [a] [build] control: the added file is present: `test -f tests/added.txt` -> rc 0";
const PLANTED = "- [ ] [c] [build] planted: it fails: `false` -> rc 1";
// The harness's house control: red at the parent (no src/ there), green once the builder writes a product file.
const HOUSE = [
	"- [ ] [a] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0",
	"- [ ] [b] [build] planted: it fails: `false` -> rc 1",
];

test("a bead with no `paths:` line whose acceptance names only files that exist is admitted, and the ledger names every derived path and the derivation", async () => {
	const h = await makeHarness({ files: KEEP });
	h.mkBead("kit-der1", { paths: null, boxes: [READ, PLANTED] });

	// The read-only pre-spend check derives the same paths and returns them as the owned contract.
	const checked = await h.run("check", flags(h, "kit-der1"));
	expect(checked.code).toBe(0);
	expect(checked.data["contract"]).toMatchObject({ ownedPaths: ["tests/keep.txt"] });

	const admitted = await h.run("run", flags(h, "kit-der1"));
	const ledger = ledgerOf(h, "kit-der1");
	expect(ledger.paths).toEqual(["tests/keep.txt"]);
	expect(ledger.derivedPaths).toEqual([{ path: "tests/keep.txt", basis: "exists" }]);
	expect(ledger.events.join("\n")).toContain("paths derived from the acceptance");
	expect(ledger.events.join("\n")).toContain("tests/keep.txt (exists)");
	expect(admitted.data["paths_derived"]).toEqual([{ path: "tests/keep.txt", basis: "exists" }]);
	expect(spawns(h, "kit-der1", "builder")).toBe(1);
	expect(String(admitted.data["state"]).split(" ")[0]).toBe("CLOSED");
}, fixtureDeadlineS(300) * 1000);

test("a bead whose acceptance names a file the build creates in an existing directory is admitted as `derived(creates)`", async () => {
	// tests/ exists at the parent (KEEP), tests/added.txt does not: the build adds it there, so the bead owns that path.
	// The land target carries it, as a real land of that candidate would, so the post-land replay sees it too.
	const h = await makeHarness({ files: KEEP, landed: { "tests/added.txt": "pipeline build\n" } });
	h.mkBead("kit-der2", { paths: null, boxes: [CREATES, PLANTED] });

	const admitted = await h.run("run", flags(h, "kit-der2"));
	const ledger = ledgerOf(h, "kit-der2");
	expect(ledger.paths).toEqual(["tests/added.txt"]);
	expect(ledger.derivedPaths).toEqual([{ path: "tests/added.txt", basis: "creates" }]);
	expect(ledger.events.join("\n")).toContain("tests/added.txt (creates)");
	expect(spawns(h, "kit-der2", "builder")).toBe(1);
	expect(String(admitted.data["state"]).split(" ")[0]).toBe("CLOSED");
}, fixtureDeadlineS(300) * 1000);

test("a bead whose acceptance names a file that does not exist in a directory that does not exist either is refused at admit naming that file, and no path is derived from it", async () => {
	const h = await makeHarness({ files: KEEP });
	// src/ghost/ is at no commit: one typo refuses the whole derivation, so tests/keep.txt is not derived either.
	h.mkBead("kit-der3", {
		paths: null,
		boxes: [READ, "- [ ] [b] [build] control: the ghost is present: `test -f src/ghost/thing.ts` -> rc 0", PLANTED],
	});

	const refused = await h.run("run", flags(h, "kit-der3"));
	expect(refused.data["state"]).toBe("BLOCKED:needs-spec");
	const ledger = ledgerOf(h, "kit-der3");
	const events = ledger.events.join("\n");
	expect(events).toContain("not admissible");
	expect(events).toContain("src/ghost/thing.ts");
	expect(events).toContain("directory that does not exist");
	// All-or-nothing: the existing token is not admitted on a partial match, and nothing reaches the ledger as derived.
	expect(ledger.paths).toEqual([]);
	expect(ledger.derivedPaths).toBeUndefined();
	expect(spawns(h, "kit-der3", "builder")).toBe(0);
	expect(spawns(h, "kit-der3", "reviewer")).toBe(0);
	expect(spawns(h, "kit-der3", "verifier")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("a bead whose acceptance names no file at all stays skipped with its reason and derives nothing", async () => {
	if (typeof mod.acceptanceDerivation !== "function") return; // parent lacks the derivation: the behavioural boxes carry the proof
	const h = await makeHarness();
	h.mkBead("kit-der4", { paths: null, boxes: HOUSE });

	const refused = await h.run("run", flags(h, "kit-der4"));
	expect(refused.data["state"]).toBe("BLOCKED:needs-spec");
	const ledger = ledgerOf(h, "kit-der4");
	expect(ledger.paths).toEqual([]);
	expect(ledger.derivedPaths).toBeUndefined();
	expect(ledger.events.join("\n")).toContain("names no repository file");
	expect(spawns(h, "kit-der4", "builder")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("a declared `paths:` line is never overridden, and no derivation is recorded for it", async () => {
	// src/other.ts is committed before the parent, so the undeclared name is a read (ADMITDEFECT1) and the bead admits.
	// A derivation would own both named files; here the bead's own line is the only declaration.
	const h = await makeHarness({ files: { ...KEEP, "src/other.ts": "other\n" } });
	h.mkBead("kit-der5", {
		paths: "tests/keep.txt",
		boxes: [READ, "- [ ] [b] [build] control: the neighbour is read: `grep -q other src/other.ts` -> rc 0", PLANTED],
	});

	await h.run("run", flags(h, "kit-der5"));
	const ledger = ledgerOf(h, "kit-der5");
	expect(ledger.paths).toEqual(["tests/keep.txt"]);
	expect(ledger.derivedPaths).toBeUndefined();
	expect(ledger.events.join("\n")).not.toContain("paths derived from the acceptance");
	expect(spawns(h, "kit-der5", "builder")).toBe(1);
}, fixtureDeadlineS(300) * 1000);

test("the derivation reads the acceptance's own file tokens at the parent: exists, creates, a typo directory, helpers and scratch", async () => {
	if (typeof mod.acceptanceDerivation !== "function") return; // parent lacks the derivation: the behavioural boxes carry the proof
	const h = await makeHarness({ files: KEEP });
	const derive = (text: string, parent: string | null): Promise<PathDerivation> => mod.acceptanceDerivation(h.env, h.repo, mod.parseAcceptanceBoxes(text).boxes, parent, 60);

	// A file at the parent is owned as-is.
	expect(await derive(READ, h.parent)).toEqual({ paths: ["tests/keep.txt"], entries: [{ path: "tests/keep.txt", basis: "exists" }], creates: [], missing: [], named: 1 });
	// Absent, but its directory exists: the build creates it there.
	expect(await derive(CREATES, h.parent)).toEqual({ paths: ["tests/added.txt"], entries: [{ path: "tests/added.txt", basis: "creates" }], creates: ["tests/added.txt"], missing: [], named: 1 });
	// Absent, and no directory either: a typo, refused naming it, and the existing token is not partially admitted.
	expect(await derive([READ, "- [ ] [b] [build] control: ghost: `test -f src/ghost/thing.ts` -> rc 0"].join("\n"), h.parent)).toEqual({ paths: [], entries: [], creates: [], missing: ["src/ghost/thing.ts"], named: 2 });
	// No parent proves nothing: every named file counts as missing, so such a bead is refused naming it (fail closed).
	expect(await derive(READ, null)).toEqual({ paths: [], entries: [], creates: [], missing: ["tests/keep.txt"], named: 1 });
	// A copy the same command removes is scratch, never an owned path.
	expect(await derive("- [ ] [a] [build] control: x: `sh -c 'cp tests/keep.txt tests/saved.txt; grep -q keep tests/saved.txt; rm -f tests/saved.txt'` -> rc 0", h.parent)).toEqual({ paths: ["tests/keep.txt"], entries: [{ path: "tests/keep.txt", basis: "exists" }], creates: [], missing: [], named: 1 });
	// The plant-parent helper is named by nearly every planted box and is never owned.
	expect(await derive("- [ ] [a] [build] planted: x: `sh scripts/plant-parent.sh tests/keep.txt KEEP_MODULE -- false` -> rc 1", h.parent)).toEqual({ paths: ["tests/keep.txt"], entries: [{ path: "tests/keep.txt", basis: "exists" }], creates: [], missing: [], named: 1 });
	// The replayable AC [d] census over tracker rows: open-shaped rows with no `paths:` line, split by derivation outcome.
	expect(await mod.censusNoPathsAcceptance(h.env, h.repo, [
		{ id: "c-exists", status: "open", description: "WHAT: x", labels: [], acceptance_criteria: READ },
		{ id: "c-declared", status: "open", description: "WHAT: x\npaths: work.txt", labels: [], acceptance_criteria: READ },
		{ id: "c-creates", status: "rework", description: "WHAT: x", labels: [], acceptance_criteria: CREATES },
		{ id: "c-missing", status: "open", description: "WHAT: x", labels: [], acceptance_criteria: `${READ}\n- [ ] [b] [build] control: ghost: \`test -f src/ghost/thing.ts\` -> rc 0` },
		{ id: "c-closed", status: "closed", description: "WHAT: x", labels: [], acceptance_criteria: READ },
		{ id: "c-scoped", status: "open", description: "WHAT: x (b)", labels: [], acceptance_criteria: READ },
		{ id: "c-nothing", status: "open", description: "WHAT: x", labels: [], acceptance_criteria: "- [ ] [a] [build] control: it runs: `true` -> rc 0\n- [ ] [b] [build] planted: it fails: `false` -> rc 1" },
	], h.parent, 60)).toMatchObject({ openShaped: 6, withPaths: 1, noPaths: 5, derivable: 2, creating: 1, missingDirectory: 1, nothingNamed: 2 });
});
