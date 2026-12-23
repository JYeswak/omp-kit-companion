import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseCaseCorpus } from "../../src/case-corpus.ts";
import { OMP_SRC, loadRuleFile } from "../../scripts/rule-class.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
interface RuleCompiler {
	compileRuleCondition(pattern: string): { test(input: string): boolean };
}

// OLD condition: exact condition string from rules/kit-close-reason-no-evidence.md
// before the close-literal anchor rewrite. Kept verbatim so the rewrite proves
// language equality against it instead of against itself.
const OLD1 = String.raw`(?i)b(?:r(?<=(?:(?:"command"\s*:\s*")(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*|[;&|(]|\\n)(?:\\{1,3}[nt])?\s*(?:(?:command|exec)\s+|(?:timeout|gtimeout)\s+(?:[^\s"'\\;&|]+\s+)*?)?(?:[A-Za-z0-9_./-]+/)?br)\s+close\b(?:(?!(?:\s|\\{1,3}n)+(?:\\?["'])?(?:--reason|-r)(?:\\?["'])?(?=[\s=]))(?:\s|\\{1,3}n)+(?:[^\s"'\\;&|]|'[^']*'|\\"(?:[^"\\]|\\\\(?:\\.|[^\\"])|\\[^"\\])*\\")+)*?(?:\s|\\\\\\n)+(?:\\?["'])?(?:--reason|-r)(?:\\?["'])?(?:\s+|=)(?!(?=[0-9a-f]{0,39}[a-f])[0-9a-f]{7,40}(?=[\s;&|"]|\\n))[^\s"'\\;&|]+(?=[\s;&|"]|\\n)|d(?<=(?:(?:"command"\s*:\s*")(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*|[;&|(]|\\n)(?:\\{1,3}[nt])?\s*(?:(?:command|exec)\s+|(?:timeout|gtimeout)\s+(?:[^\s"'\\;&|]+\s+)*?)?(?:[A-Za-z0-9_./-]+/)?bd)\s+close\b(?:(?!(?:\s|\\{1,3}n)+(?:\\?["'])?(?:--reason|-r)(?:\\?["'])?(?=[\s=]))(?:\s|\\{1,3}n)+(?:[^\s"'\\;&|]|'[^']*'|\\"(?:[^"\\]|\\\\(?:\\.|[^\\"])|\\[^"\\])*\\")+)*?(?:\s|\\\\\\n)+(?:\\?["'])?(?:--reason|-r)(?:\\?["'])?(?:\s+|=)(?!(?=[0-9a-f]{0,39}[a-f])[0-9a-f]{7,40}(?=[\s;&|"]|\\n))[^\s"'\\;&|]+(?=[\s;&|"]|\\n))`;

const BOUNDARY_COMMANDS = [
	"pwd\\n\\tbr close issue-123 --reason done",
	"echo hi; br close issue-123 --reason done",
	"br close issue-123 --reason 'bun test tests/cli/ttsr-harness.test.ts -> 23 passed'",
	"br close issue-123 --reason 1234567",
	"echo 'br close x --reason done'",
	"bd close x --reason done",
];

test("kit-close-reason-no-evidence anchored close preserves every verdict", async () => {
	const loaded = loadRuleFile(join(root, "rules/kit-close-reason-no-evidence.md"));
	expect(loaded.name).toBe("kit-close-reason-no-evidence");
	const fresh = loaded.rule.condition ?? [];
	expect(fresh.length).toBe(2);
	if (fresh[1] === undefined) throw new Error("kit-close-reason-no-evidence needs two conditions");

	// OMP_SRC resolves at runtime from the installed OMP build; a static import would pin a version path.
	const ruleMod: RuleCompiler = await import(join(OMP_SRC, "capability/rule.ts"));
	const wires: Array<{ name: string; wire: string }> = [];
	const { cases, errors } = parseCaseCorpus(readFileSync(join(root, "cases/cases.tsv"), "utf8"));
	expect(errors).toEqual([]);
	let corpusCount = 0;
	for (const c of cases) {
		if (c.rule !== "kit-close-reason-no-evidence" || c.source !== "tool" || c.tool !== "bash") continue;
		wires.push({ name: `corpus:${c.expect}:L${c.line}`, wire: JSON.stringify({ command: c.snippet }) });
		corpusCount++;
	}
	expect(corpusCount).toBeGreaterThan(0);
	const scenarios = JSON.parse(readFileSync(join(root, "tests/live/scenarios.json"), "utf8")) as Array<{
		rule?: string; turns?: Array<{ tool?: { name?: string; args?: { command?: string } } }>;
	}>;
	for (const s of scenarios) {
		if (s.rule !== "kit-close-reason-no-evidence") continue;
		for (const t of s.turns ?? []) if (t.tool?.name === "bash" && typeof t.tool.args?.command === "string") {
			wires.push({ name: `scenario:${s.id ?? "?"}`, wire: JSON.stringify({ command: t.tool.args.command }) });
		}
	}
	for (const cmd of BOUNDARY_COMMANDS) wires.push({ name: `boundary:${cmd}`, wire: JSON.stringify({ command: cmd }) });
	const liveWire = JSON.stringify({ command: readFileSync(join(root, "scripts/e2e-live.sh"), "utf8") });
	wires.push({ name: "live-wire", wire: liveWire });
	for (let e = 16; e <= liveWire.length; e += 16) wires.push({ name: `live-prefix:${e}`, wire: liveWire.slice(0, e) });

	const oldNative = new RegExp(OLD1.replace(/^\(\?i\)/, ""), "i");
	const newNative = new RegExp(fresh[1].replace(/^\(\?i\)/, ""), "i");
	const oldOmp = ruleMod.compileRuleCondition(OLD1);
	const newOmp = ruleMod.compileRuleCondition(fresh[1]);
	const disagreements: string[] = [];
	for (const { name, wire } of wires) {
		const votes = [oldNative.test(wire), newNative.test(wire), oldOmp.test(wire), newOmp.test(wire)];
		if (votes[0] !== votes[1] || votes[0] !== votes[2] || votes[0] !== votes[3]) {
			disagreements.push(`${name}: old-native=${votes[0]} new-native=${votes[1]} old-omp=${votes[2]} new-omp=${votes[3]}`);
		}
	}
	console.log(`kit-close-reason-no-evidence equivalence: ${wires.length} wires x 4 engines, corpus=${corpusCount}`);
	expect(disagreements).toEqual([]);

	const mutant = fresh[1].replace("close(?<=", "closex(?<=");
	const mutantRe = new RegExp(mutant.replace(/^\(\?i\)/, ""), "i");
	const kills = wires.filter(({ wire }) => newNative.test(wire) !== mutantRe.test(wire)).length;
	console.log(`kit-close-reason-no-evidence mutant: ${kills} killing wires`);
	expect(kills).toBeGreaterThan(0);
}, fixtureDeadlineS(30) * 1000);
