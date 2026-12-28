import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { OMP_SRC, loadRuleFile } from "../../scripts/rule-class.ts";

const root = resolve(import.meta.dir, "../..");

/** Minimal compiler surface of omp's capability/rule.ts; the module lives in the
 * runtime-selected OMP_SRC tree, so only a dynamic import can reach it. */
interface RuleCompiler {
	compileRuleCondition(pattern: string): { test(input: string): boolean };
}

const loaded = loadRuleFile(join(root, "rules/kit-probe-readable-facts.md"));
const patterns = loaded.rule.condition ?? [];
if (patterns.length !== 7) throw new Error(`kit-probe-readable-facts needs 7 conditions, got ${patterns.length}`);
// Exception to static imports: OMP_SRC resolves at runtime (env/PATH/source cache).
const ruleMod: RuleCompiler = await import(join(OMP_SRC, "capability/rule.ts"));
const conditions = patterns.map(pattern => ruleMod.compileRuleCondition(pattern));
const fires = (input: string): boolean => conditions.some(condition => condition.test(input));

const DECISION = "# decision: keep legacy pin; reason: legacy plugin needs it; who: release owner; when: 2026-12-28";
const CONFIG = ".omp/profiles/claude/agent/config.yml";
const FILLER = "x".repeat(600);

/** A JSON-stringified edit argument: the newline after the decision comment is the two characters `\n`. */
function jsonEdit(content: string, oldString = FILLER): string {
	return JSON.stringify({ path: CONFIG, old_string: oldString, new_string: content });
}

const literals: ReadonlyArray<readonly [string, string]> = [
	["version pin", "pinned_version: 1.2.3"],
	["profile count", "profiles: 17"],
	["identical count", "12 identical"],
	["edited count", "6 edited"],
	["Users path", "/Users/josh/.omp/profiles/claude/agent/config.yml"],
	["home path", "/home/operator/.cache/omp-kit"],
	["live lease", "lease = 12345"],
];

test.each(literals)("JSON-encoded edit allows a complete decision comment before an escaped newline: %s", (_name, literal) => {
	expect(fires(jsonEdit(`${DECISION}\n${literal}`))).toBe(false);
});

test.each(literals)("decoded content allows a complete decision comment before a literal line: %s", (_name, literal) => {
	expect(fires(`${DECISION}\n${literal}`)).toBe(false);
});

test.each(literals)("JSON-encoded edit refuses the literal line without a decision comment: %s", (_name, literal) => {
	expect(fires(jsonEdit(`${literal}`))).toBe(true);
	expect(fires(jsonEdit(`modelRoles: {}\n${literal}`))).toBe(true);
});

test.each(
	[
		["missing when", "# decision: pin; reason: legacy; who: owner", "/Users/josh/.omp/profiles/claude/agent/config.yml"],
		["missing who", "# decision: pin; reason: legacy; when: 2026-12-28", "pinned_version: 1.2.3"],
		["invalid when", "# decision: pin; reason: legacy; who: owner; when: 2026-12", "/Users/josh/.omp/profiles/claude/agent/config.yml"],
		["comment split by an escaped newline", "# decision: pin; reason: legacy\nwho: owner; when: 2026-12-28", "/Users/josh/.omp/profiles/claude/agent/config.yml"],
	] as const,
)("malformed or partial decision comments still refuse: %s", (_name, comment, literal) => {
	expect(fires(jsonEdit(`${comment}\n${literal}`))).toBe(true);
	expect(fires(`${comment}\n${literal}`)).toBe(true);
});

test("an inline decision record on the literal line stays quiet", () => {
	expect(fires(`reason = "decision: keep legacy pin; reason: legacy plugin; who: release owner; when: 2026-10-04"`)).toBe(false);
	expect(fires(`pinned_version = "1.2.3"; reason: compatibility pin; who: owner; when: 2026-10-04`)).toBe(false);
});
