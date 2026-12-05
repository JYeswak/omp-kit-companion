// Coverage: scripts/file-plan-beads.ts (FILERUN1 ompkit-igvyh; section 7.0's filing contract and description template of the flywheel plan).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDeclaredPaths } from "../../src/bead-pipeline.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixtureAsync } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const modulePath = process.env.FILING_MODULE ?? join(import.meta.dir, "../../scripts/file-plan-beads.ts");
const scripts = join(import.meta.dir, "../../scripts");

/** The module under test; the planted boxes point FILING_MODULE at the parent's copy or at a path that does not exist. */
async function load(): Promise<typeof import("../../scripts/file-plan-beads.ts")> {
	expect(existsSync(modulePath), `no filing script found at ${modulePath}`).toBe(true);
	return await import(modulePath);
}

const PLAN = `# Plan

### 7.1 New beads, in rank order

#### ALPHAREAD1: \`scripts/alpha-read.ts\` reads the tracker queue as one sorted list  [S]
- **Context.** The queue verb prints rows in tracker order, so two agents reading it see different first beads. A sorted list removes the disagreement.
- **Rationale.** One sorted list means every agent reads the same first bead, and a reorder shows up as a one-line diff.
- **Interface.** \`bun scripts/alpha-read.ts --json\` prints the queue sorted by priority and then id.
- **paths:** scripts/alpha-read.ts tests/cli/alpha-read.test.ts changelog.d/{ID}.md
- **Acceptance:**
  - [ ] [a] [build] control: the sorted list is identical across two reads of one tracker: \`bun test ./tests/cli/alpha-read.test.ts -t sorted\` -> rc 0
  - [ ] [b] [build] planted: the same selection against the parent finds no reader: \`sh scripts/plant-parent.sh scripts/alpha-read.ts ALPHA_MODULE -- bun test ./tests/cli/alpha-read.test.ts -t sorted\` -> rc 1
- **Tests.** unit: \`tests/cli/alpha-read.test.ts\` (sorted). e2e: none (R1-S5).
- **Blocked-by:** none. **Relieves:** attention.

#### BETAGATE1: the beta gate refuses a queue read that is not sorted  [M]
- **Context.** ALPHAREAD1 prints a sorted list but nothing refuses a reader that skips it, so the first bead can still differ. The gate closes that.
- **Rationale.** A reader that skips the sorted list is refused at the gate, so the disagreement cannot come back.
- **paths:** src/beta-gate.ts tests/cli/beta-gate.test.ts changelog.d/{ID}.md
- **Acceptance:**
  - [ ] [a] [build] control: an unsorted read is refused: \`bun test ./tests/cli/beta-gate.test.ts -t refuses\` -> rc 0
  - [ ] [b] [build] planted: the same selection against the parent finds no gate: \`sh scripts/plant-parent.sh src/beta-gate.ts BETA_MODULE -- bun test ./tests/cli/beta-gate.test.ts -t refuses\` -> rc 1
- **Tests.** unit: \`tests/cli/beta-gate.test.ts\` (refuses). e2e: none (R1-S5).
- **Blocked-by:** ALPHAREAD1. **Relieves:** truth.

### 7.2 Nice-to-have beads

| Bead | Change | Size | Relieves | paths | Control | Planted | Sheet | Blocked-by |
|---|---|---|---|---|---|---|---|---|
| GAMMANOTE1 | \`omp-kit gamma\` prints one note line per queue read | S | context | src/gamma.ts tests/cli/gamma.test.ts changelog.d/{ID}.md | a queue read prints one note line: \`bun test ./tests/cli/gamma.test.ts -t note\` -> rc 0 | against the parent module no note line is printed: \`sh scripts/plant-parent.sh src/gamma.ts GAMMA_MODULE -- bun test ./tests/cli/gamma.test.ts -t note\` -> rc 1 | sheet 9 | ALPHAREAD1 |
`;

const TSV = "key\tid\tsize\tblocked_by\nALPHAREAD1\t\tS\t\nBETAGATE1\t\tM\tALPHAREAD1 ompkit-old1 soft:GAMMANOTE1\nGAMMANOTE1\t\tS\tALPHAREAD1\n";

const BR_STUB = `#!${process.execPath}
const fs = require("fs");
const dir = process.env.STUB_DIR;
const argv = process.argv.slice(2);
const stateFile = dir + "/state.json";
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { issues: [], n: 0 };
const flag = name => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
const entry = { argv };
const file = flag("--description-file");
if (file) entry.descriptionText = fs.readFileSync(file, "utf8");
fs.appendFileSync(dir + "/br.log", JSON.stringify(entry) + "\\n");
if (argv[0] === "list") {
	console.log(JSON.stringify({ issues: state.issues.map(i => ({ id: i.id, external_ref: i.external_ref })) }));
} else if (argv[0] === "create") {
	state.n += 1;
	const id = "ompkit-t" + state.n + "z9q";
	state.issues.push({ id, external_ref: flag("--external-ref") });
	fs.writeFileSync(stateFile, JSON.stringify(state));
	console.log(JSON.stringify({ id }));
}
`;

interface Call { argv: string[]; descriptionText?: string }

function bench(label: string): { dir: string; env: Record<string, string>; calls: () => Call[]; plan: (text: string) => string; tsv: (text: string) => string } {
	const dir = ownedTmp(label).path;
	for (const root of ["src", "docs", "scripts"]) mkdirSync(join(dir, root));
	writeFileSync(join(dir, "br"), BR_STUB);
	chmodSync(join(dir, "br"), 0o755);
	writeFileSync(join(dir, "rg"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$STUB_DIR/rg.log"\nn=7\ni=0\nwhile [ "$i" -lt "$n" ]; do echo "src/f$i.ts"; i=$((i+1)); done\n`);
	chmodSync(join(dir, "rg"), 0o755);
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	env.PATH = `${dir}:${env.PATH ?? ""}`;
	env.STUB_DIR = dir;
	return {
		dir, env,
		calls: () => (existsSync(join(dir, "br.log")) ? readFileSync(join(dir, "br.log"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l) as Call) : []),
		plan: text => { writeFileSync(join(dir, "plan.md"), text); return join(dir, "plan.md"); },
		tsv: text => { writeFileSync(join(dir, "plan-beads.tsv"), text); return join(dir, "plan-beads.tsv"); },
	};
}

/** The independent oracle: the kit's own admission lint over the same records. */
async function admission(records: Record<string, unknown>[]): Promise<{ id: string; failures: string[] }[]> {
	const result = await runFixtureAsync(["python3", "-I", join(scripts, "bead_lint.py"), "--admission-stdin"], {
		cwd: join(scripts, ".."), stdin: JSON.stringify({ records, targets: records.map(r => r.id) }), env: { PATH: process.env.PATH, HOME: process.env.HOME },
	});
	return (JSON.parse(new TextDecoder().decode(result.stdout)) as { rows: { id: string; failures: string[] }[] }).rows;
}

test("dry-run-lint: each bead gets the ten line description, a recorded NATIVE match count and a readable paths line, and a bead the lint refuses files nothing", async () => {
	const mod = await load();
	const b = bench("filerun-dry");
	const result = await mod.fileBeads({ plan: b.plan(PLAN), tsv: b.tsv(TSV), repo: b.dir, apply: false, env: b.env });
	expect(result.refusals).toEqual([]);
	expect(result.ok).toBe(true);
	expect(result.selected).toEqual(["ALPHAREAD1", "BETAGATE1", "GAMMANOTE1"]);
	// A dry run reads the tracker (br list) and files nothing.
	expect(b.calls().map(c => c.argv[0])).toEqual(["list"]);
	const heads = ["GOAL:", "NATIVE:", "EXISTING:", "DECISION:", "BEST:", "WHAT:", "WHY:", "FIX:", "Pitfalls:", "paths:"];
	const declared: Record<string, string[]> = {
		ALPHAREAD1: ["scripts/alpha-read.ts", "tests/cli/alpha-read.test.ts", "changelog.d/{ID}.md"],
		BETAGATE1: ["src/beta-gate.ts", "tests/cli/beta-gate.test.ts", "changelog.d/{ID}.md"],
		GAMMANOTE1: ["src/gamma.ts", "tests/cli/gamma.test.ts", "changelog.d/{ID}.md"],
	};
	const records: Record<string, unknown>[] = [];
	for (const key of result.selected) {
		const description = result.descriptions[key]!;
		const lines = description.split("\n");
		expect(lines.slice(0, 10).map(l => l.split(" ")[0])).toEqual(heads);
		const [, quoted = "", tail = ""] = lines[1]!.split("'");
		expect(lines[1]!.startsWith("NATIVE: checked at filing: rg -n '")).toBe(true);
		expect(quoted.split("|")).toHaveLength(3);
		expect(quoted.split("|").every(word => word.length >= 4)).toBe(true);
		expect(tail).toBe(" src docs scripts matched 7 files");
		expect(parseDeclaredPaths(description, [])).toEqual(declared[key]!);
		expect(lines[10]).toBe("");
		expect(lines[11]).toMatch(/^- \*\*(Context|Change)\.\*\*/);
		expect(description).not.toContain("**Acceptance");
		records.push({ id: `rec-${key.toLowerCase()}`, title: key, description, acceptance_criteria: result.acceptance[key], labels: ["plan:flywheel"], status: "open", priority: 2, issue_type: "task", created_at: new Date().toISOString(), dependencies: [] });
	}
	expect(result.descriptions.GAMMANOTE1).toContain("BUILD omp-kit gamma prints one note line per queue read because it is a section 7.2 nice-to-have of the plan relieving context");
	expect(result.acceptance.GAMMANOTE1!.split("\n").map(l => l.slice(0, 29))).toEqual(["- [ ] [a] [build] control: a ", "- [ ] [b] [build] planted: ag"]);
	for (const row of await admission(records)) expect(row.failures).toEqual([]);
	// The oracle bites: the same description without its WHAT line fails the admission lint.
	const broken = { ...records[0]!, id: "rec-broken", description: String(records[0]!.description).replace(/^WHAT:.*\n/m, "") };
	expect((await admission([broken]))[0]!.failures.join(" ")).toContain("b-what-why-acc");

	// A box that names no command is refused by the box lint before anything is filed.
	const unreplayable = PLAN.replace("control: the sorted list is identical across two reads of one tracker: `bun test ./tests/cli/alpha-read.test.ts -t sorted` -> rc 0", "control: the sorted list is identical across two reads of one tracker");
	expect(unreplayable).not.toBe(PLAN);
	const b2 = bench("filerun-dry-box");
	const refused = await mod.fileBeads({ plan: b2.plan(unreplayable), tsv: b2.tsv(TSV), repo: b2.dir, apply: true, env: b2.env });
	expect(refused.ok).toBe(false);
	expect(refused.refusals.join("\n")).toMatch(/ALPHAREAD1: box lint refused/);
	expect(b2.calls().filter(c => c.argv[0] !== "list")).toEqual([]);
});

test("refuses-unreadable: a section with no paths line and a prose paths value are each refused by key, never split into words, and nothing is filed", async () => {
	const mod = await load();
	const noPaths = PLAN.replace(/- \*\*paths:\*\* scripts\/alpha-read\.ts[^\n]*\n/, "");
	const prose = PLAN.replace("- **paths:** src/beta-gate.ts tests/cli/beta-gate.test.ts changelog.d/{ID}.md", "- **paths:** src/beta-gate.ts and its test, plus the docs the gate touches (about 59 files)");
	expect(noPaths).not.toBe(PLAN);
	expect(prose).not.toBe(PLAN);
	const b = bench("filerun-unreadable");
	const first = await mod.fileBeads({ plan: b.plan(noPaths), tsv: b.tsv(TSV), repo: b.dir, apply: true, env: b.env });
	expect(first.ok).toBe(false);
	expect(first.refusals.filter(r => r.startsWith("ALPHAREAD1:"))).toEqual([expect.stringContaining("no readable paths line")]);
	expect(first.refusals.some(r => r.startsWith("BETAGATE1:"))).toBe(false);
	const second = await mod.fileBeads({ plan: b.plan(prose), tsv: b.tsv(TSV), repo: b.dir, apply: true, env: b.env });
	expect(second.ok).toBe(false);
	const refusal = second.refusals.find(r => r.startsWith("BETAGATE1:"))!;
	expect(refusal).toContain("paths: value is prose");
	expect(refusal).toContain('first bad token "and"');
	expect(second.refusals.some(r => r.startsWith("ALPHAREAD1:"))).toBe(false);
	// No description was built for the prose row, so no word of it became a path, and the good row was not filed alone.
	expect(second.descriptions.BETAGATE1).toBeUndefined();
	expect(b.calls().filter(c => c.argv[0] !== "list")).toEqual([]);
	expect(readFileSync(join(b.dir, "plan-beads.tsv"), "utf8")).toBe(TSV);
});

test("fragment-and-rerun: the changelog placeholder becomes the fragment path of the id br assigned, and a second run over the same plan creates nothing", async () => {
	const mod = await load();
	const b = bench("filerun-rerun");
	const tsv = b.tsv(TSV);
	const first = await mod.fileBeads({ plan: b.plan(PLAN), tsv, repo: b.dir, apply: true, env: b.env });
	expect(first.failures).toEqual([]);
	expect(first.ok).toBe(true);
	expect(first.created).toEqual([{ key: "ALPHAREAD1", id: "ompkit-t1z9q" }, { key: "BETAGATE1", id: "ompkit-t2z9q" }, { key: "GAMMANOTE1", id: "ompkit-t3z9q" }]);
	const creates = b.calls().filter(c => c.argv[0] === "create");
	expect(creates.map(c => c.argv[c.argv.indexOf("--external-ref") + 1])).toEqual(["plan:ALPHAREAD1", "plan:BETAGATE1", "plan:GAMMANOTE1"]);
	const updates = b.calls().filter(c => c.argv[0] === "update");
	expect(updates.map(c => c.argv[1])).toEqual(["ompkit-t1z9q", "ompkit-t2z9q", "ompkit-t3z9q"]);
	for (const [index, update] of updates.entries()) {
		const text = update.descriptionText!;
		const fragment = `changelog.d/t${index + 1}z9q.md`;
		expect(text).not.toContain("{ID}");
		expect(parseDeclaredPaths(text, []).at(-1)).toBe(fragment);
		expect(text).toContain(`- **paths:**`);
		expect(text.match(/changelog\.d\/[^\s]+\.md/g)).toEqual([fragment, fragment]);
	}
	// The section 7.2 row is created deferred and carries its deferral comment.
	expect(creates[2]!.argv).toContain("deferred");
	expect(b.calls().some(c => c.argv[0] === "comments" && c.argv[2] === "ompkit-t3z9q")).toBe(true);
	const callsBefore = b.calls().length;

	// Same plan, the written-back tsv: nothing is created.
	const again = await mod.fileBeads({ plan: b.plan(PLAN), tsv, repo: b.dir, apply: true, env: b.env });
	expect(again.created).toEqual([]);
	expect(b.calls().slice(callsBefore).filter(c => c.argv[0] === "create" || c.argv[0] === "update")).toEqual([]);
	// Same plan, a fresh tsv with no ids: plan:KEY is already an external ref, so nothing is created and the ids are mapped back.
	const fresh = join(b.dir, "fresh.tsv");
	writeFileSync(fresh, TSV);
	const mapped = await mod.fileBeads({ plan: b.plan(PLAN), tsv: fresh, repo: b.dir, apply: true, env: b.env });
	expect(mapped.created).toEqual([]);
	expect(mapped.mapped).toEqual(first.created);
	expect(b.calls().filter(c => c.argv[0] === "create")).toHaveLength(3);
	expect(readFileSync(fresh, "utf8").split("\n").slice(1, 4).map(l => l.split("\t")[1])).toEqual(["ompkit-t1z9q", "ompkit-t2z9q", "ompkit-t3z9q"]);
});

test("edges-and-ids: blocked_by becomes br dep add argv by id with hard edges only and the id column of the tsv is written back", async () => {
	const mod = await load();
	const b = bench("filerun-edges");
	const tsv = b.tsv(TSV);
	const result = await mod.fileBeads({ plan: b.plan(PLAN), tsv, repo: b.dir, apply: true, env: b.env });
	expect(result.failures).toEqual([]);
	const deps = b.calls().filter(c => c.argv[0] === "dep").map(c => c.argv);
	// br dep add BLOCKED BLOCKER, by id: a key resolves to the id br assigned, an id token is passed as written.
	expect(deps).toEqual([
		["dep", "add", "ompkit-t2z9q", "ompkit-t1z9q"],
		["dep", "add", "ompkit-t2z9q", "ompkit-old1"],
		["dep", "add", "ompkit-t3z9q", "ompkit-t1z9q"],
	]);
	expect(result.edges).toEqual({ added: 3, softSkipped: 1, planned: 3 });
	expect(deps.flat().some(a => a === "related" || a === "-t" || a.includes("GAMMANOTE1"))).toBe(false);
	expect(readFileSync(tsv, "utf8")).toBe("key\tid\tsize\tblocked_by\nALPHAREAD1\tompkit-t1z9q\tS\t\nBETAGATE1\tompkit-t2z9q\tM\tALPHAREAD1 ompkit-old1 soft:GAMMANOTE1\nGAMMANOTE1\tompkit-t3z9q\tS\tALPHAREAD1\n");

	// A blocker that is neither a key nor an id refuses the whole run before anything is filed.
	const b2 = bench("filerun-edges-bad");
	const bad = await mod.fileBeads({ plan: b2.plan(PLAN), tsv: b2.tsv(TSV.replace("ompkit-old1", "NOSUCHKEY9")), repo: b2.dir, apply: true, env: b2.env });
	expect(bad.ok).toBe(false);
	expect(bad.refusals).toEqual([expect.stringMatching(/^BETAGATE1: blocked_by names "NOSUCHKEY9"/)]);
	expect(b2.calls().filter(c => c.argv[0] !== "list")).toEqual([]);
});
