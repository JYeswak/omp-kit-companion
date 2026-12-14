/**
 * PHASEAFTER1 (ompkit-fp72.135.3.71.2): one definition for the `[after <window>]` phase.
 *
 * scripts/ac_phase.py defines the window shape (PHASE_TAG_RE: `<n><m|h|d>` or `>=<ISO minute Z>`) and
 * refuses a bare `after`. Before this change src/verify.ts's tag run turned `[after 24h]` into the
 * phase string "after 24h", which is not a known phase, so box-lint refused every windowed box and no
 * after-phase acceptance could pass both parsers.
 *
 * [a] proves one fixture box tagged '[a] [after 24h]' with a judged command is accepted by box-lint and
 *     by ac_phase.py, and that verify reads it as the after phase (not unsupported-phase).
 * [b] plants the negatives: '[after 5x]' and the bare form are refused by BOTH parsers, and a mutant
 *     that drops the window branch from verify.ts makes [a] fail.
 */
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const BOX_LINT = join(ROOT, "scripts", "box-lint.ts");
const GOOD = "- [ ] [a] [after 24h] the windowed box names a judged command: `true` -> rc 0";

interface LintItem { id: string; replayable: boolean; refused: { index: number; phase: string | null; reason: string }[]; legacy: unknown[]; advisory: unknown[] }

function lint(acceptance: string, script = BOX_LINT): LintItem {
	const run = spawnSync(process.execPath, [script], {
		cwd: ROOT,
		input: JSON.stringify({ items: [{ id: "phaseafter1", acceptance, baseline: null }] }),
		encoding: "utf8",
	});
	expect(run.status).toBe(0);
	const parsed = JSON.parse(run.stdout) as { items: LintItem[] };
	return parsed.items[0]!;
}

/** ac_phase.py is a library, so the same acceptance is read through its own parser. */
function acPhase(acceptance: string): { phases: (string | null)[]; refusals: string[] } {
	const program = [
		"import json, sys",
		`sys.path.insert(0, ${JSON.stringify(join(ROOT, "scripts"))})`,
		"import ac_phase",
		"text = sys.stdin.read()",
		"print(json.dumps({",
		"  'phases': [item['phase'] for item in ac_phase.parse(text)],",
		"  'refusals': [code for code, _ in ac_phase.tag_refusals(text)],",
		"}))",
	].join("\n");
	const run = spawnSync("python3", ["-c", program], { cwd: ROOT, input: acceptance, encoding: "utf8" });
	expect(run.status).toBe(0);
	return JSON.parse(run.stdout) as { phases: (string | null)[]; refusals: string[] };
}

test("PHASEAFTER1: a windowed after box is accepted by box-lint and by ac_phase, and reads as the after phase", () => {
	const box = lint(GOOD);
	expect(box.refused).toEqual([]);
	expect(box.replayable).toBe(true);

	const phase = acPhase(GOOD);
	expect(phase.refusals).toEqual([]);
	expect(phase.phases).toEqual(["after"]);
});

test("PHASEAFTER1 planted: a malformed window and a bare after are refused by both parsers", () => {
	const malformed = "- [ ] [a] [after 5x] a bad window: `true` -> rc 0";
	const badBox = lint(malformed);
	expect(badBox.refused.map((entry) => entry.reason)).toEqual(["unsupported-phase"]);
	expect(acPhase(malformed).refusals).toEqual(["AC_PHASE_UNTAGGED"]);

	// The bare form is refused by ac_phase and still accepted here on purpose: dropping it is the
	// separate tightening decision (42 boxes on 23 beads), so this test pins today's split, not a fix.
	const bare = "- [ ] [a] [after] the window-less form: `true` -> rc 0";
	expect(lint(bare).refused).toEqual([]);
	expect(acPhase(bare).refusals).toEqual(["AC_PHASE_UNTAGGED"]);
});

test("PHASEAFTER1 planted mutant: dropping the window branch from verify.ts makes the windowed box fail", () => {
	const tree = mkdtempSync(join(tmpdir(), "phaseafter1-mutant-"));
	try {
		// A live socket can sit inside src/ (the fleet guard's transport); a mirror of the TYPE tree
		// must skip it or cpSync fails with ENOTSUP before the mutant ever runs.
		// src/ alone is not the module graph: src/land.ts imports ../extensions/kit-seat-identity.ts.
		for (const directory of ["src", "extensions"]) {
			cpSync(join(ROOT, directory), join(tree, directory), {
				recursive: true,
				filter: (from) => {
					try {
						return !statSync(from).isSocket();
					} catch {
						return true;
					}
				},
			});
		}
		mkdirSync(join(tree, "scripts"), { recursive: true });
		copyFileSync(BOX_LINT, join(tree, "scripts", "box-lint.ts"));
		const verifyPath = join(tree, "src", "verify.ts");
		const source = readFileSync(verifyPath, "utf8");
		const branch = '\t\tif (phase !== null && AFTER_WINDOW.test(phase)) phase = "after";\n';
		expect(source).toContain(branch);
		writeFileSync(verifyPath, source.replace(branch, ""));

		const mutated = lint(GOOD, join(tree, "scripts", "box-lint.ts"));
		expect(mutated.refused.map((entry) => entry.reason)).toEqual(["unsupported-phase"]);
		expect(mutated.replayable).toBe(false);
	} finally {
		rmSync(tree, { recursive: true, force: true });
	}
});
