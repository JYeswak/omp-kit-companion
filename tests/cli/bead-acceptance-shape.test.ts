// ACCSHAPE1 (ompkit-glsgc): acceptance must be a checkbox list. The module
// under test is COMMANDS_MODULE when plant-parent sets it, else the live
// re-export in src/commands.ts.
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { writeFileSync } from "node:fs";

const mod: typeof import("../../src/bead-acceptance.ts") = await import(
	process.env.COMMANDS_MODULE ?? "../../src/commands.ts",
);

const MALFORMED = "- [a] [build] creating a bead is refused: `bun test ./tests/cli/bead-acceptance-shape.test.ts` -> rc 0";
const GOOD = "- [ ] [a] [build] creating a bead is refused: `bun test ./tests/cli/bead-acceptance-shape.test.ts` -> rc 0";

test("refuses a bead whose acceptance starts `- [a] [build]`, names the line and the fix, and writes nothing", () => {
	const refusal = mod.acceptanceShapeRefusal(MALFORMED);
	expect(refusal).toContain(MALFORMED);
	expect(refusal).toContain(GOOD);
	expect(refusal).toContain("line 1");
	expect(mod.acceptanceShapeRefusal(GOOD)).toBeNull();
	expect(mod.acceptanceShapeOffense(GOOD)).toBeNull();
});

test("refuses the first offending line in a multi-line acceptance", () => {
	const offense = mod.acceptanceShapeOffense(`prose\n${GOOD}\n${MALFORMED}`);
	expect(offense?.lineNumber).toBe(3);
	expect(offense?.line).toBe(MALFORMED);
	expect(offense?.fix).toBe(GOOD);
});

test("repair leaves text: only the bullet prefix changes, obligations and commands byte-identical", () => {
	const input = `Header line stays.\n${MALFORMED}\n${GOOD}\n- [x] [b] [build] done: \`true\` -> rc 0\ntrailing prose`;
	const expected = `Header line stays.\n${GOOD}\n${GOOD}\n- [x] [b] [build] done: \`true\` -> rc 0\ntrailing prose`;
	expect(mod.repairAcceptanceShape(input)).toBe(expected);
	// Every line after the prefix is identical to the input's.
	for (const line of input.split("\n")) {
		if (line.startsWith("- [a]")) expect(mod.repairAcceptanceLine(line)).toBe(GOOD);
		else expect(mod.repairAcceptanceLine(line)).toBe(line);
	}
});

test("repair preserves indentation on indented malformed bullets", () => {
	expect(mod.repairAcceptanceLine("  - [a] [build] indented")).toBe("  - [ ] [a] [build] indented");
	expect(mod.acceptanceShapeOffense("ok\n  - [a] [build] indented")?.line).toBe("- [a] [build] indented");
});

test("doctor reports the existing population as one finding with a repair command", () => {
	const finding = mod.acceptanceShapePopulationFinding([
		{ id: "ompkit-a", acceptance: MALFORMED },
		{ id: "ompkit-b", acceptance: GOOD },
	]);
	expect(finding?.code).toBe("ACCSHAPE1");
	expect(finding?.beadIds).toEqual(["ompkit-a"]);
	expect(finding?.repair).toContain("repair-acceptance-shape");
	expect(mod.acceptanceShapePopulationFinding([{ id: "ompkit-b", acceptance: GOOD }])).toBeNull();
});

const ROOT = resolve(import.meta.dir, "../..");
const GOOD_DESC = "WHAT: (a) refuse malformed acceptance. WHY: frozen beads cannot be maintained.";
const BAD_ACC = "- [a] [build] creating a bead is refused: `true` -> rc 0; planted negative rejects a bare bullet";

async function pyCreateLint(acc: string) {
	const result = await run(["python3", "tests/cli/accshape-create-probe.py", acc], { cwd: ROOT, deadline_s: fixtureDeadlineS(60), max_output_bytes: 4 << 20, env: { ...process.env, ACC_ROOT: ROOT } });
	return { status: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
}

async function pyUpdateLint(acc: string, liveAcc: string) {
	const dir = ownedTmp("accshape-update").path;
	const bead = { id: "acc-1", title: "Shape fixture", status: "open", priority: 2, issue_type: "task", labels: [], description: GOOD_DESC, acceptance_criteria: liveAcc, created_at: "2026-10-01T00:00:00Z", assignee: null, dependencies: [] };
	writeFileSync(join(dir, "bead.json"), JSON.stringify(bead));
	const fake = `#!/usr/bin/env python3
import json, os, sys
print(json.dumps([json.load(open(os.environ["FAKE_BR_BEAD"], encoding="utf-8"))]))
`;
	writeFileSync(join(dir, "br"), fake, { mode: 0o700 });
	const result = await run(["python3", "scripts/br-update-lint.py", "update", "acc-1", "--acceptance", acc, "--description", GOOD_DESC], {
		cwd: ROOT, deadline_s: fixtureDeadlineS(60), max_output_bytes: 4 << 20,
		env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`, BR_UPDATE_REAL: join(dir, "br"), BR_UPDATE_PROJECT: dir, FAKE_BR_BEAD: join(dir, "bead.json") },
	});
	return { status: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
}

test("real create refusal: br_create_guard_core.lint_prospective refuses - [a] and names line and fix", async () => {
	const bad = await pyCreateLint(BAD_ACC);
	expect(bad.status, bad.stderr).toBe(0);
	expect(JSON.parse(bad.stdout)).toEqual(expect.arrayContaining([expect.stringContaining("ACCSHAPE1")]));
	expect(JSON.parse(bad.stdout).join("\n")).toContain("line 1");
	expect(JSON.parse(bad.stdout).join("\n")).toContain("- [ ] [a] [build]");
	const good = await pyCreateLint("- [ ] [a] [build] creating a bead is refused: `true` -> rc 0; planted negative rejects a bare bullet");
	expect(good.status, good.stderr).toBe(0);
	expect(JSON.parse(good.stdout)).not.toContain(expect.stringContaining("ACCSHAPE1"));
}, fixtureDeadlineS(90) * 1000);

test("real update refusal: br-update-lint.py refuses - [a] before writing and names line and fix", async () => {
	const result = await pyUpdateLint(BAD_ACC, "- [ ] [a] [build] stored: `true` -> rc 0");
	expect(result.status, result.stderr).toBe(4);
	expect(result.stderr).toContain("ACCSHAPE1");
	expect(result.stderr).toContain("line 1");
	expect(result.stderr).toContain("- [ ] [a] [build]");
	const good = await pyUpdateLint("- [ ] [a] [build] creating a bead is refused: `true` -> rc 0; planted negative rejects a bare bullet", "- [ ] [a] [build] stored: `true` -> rc 0");
	expect(good.status, good.stderr).not.toBe(4);
}, fixtureDeadlineS(90) * 1000);
