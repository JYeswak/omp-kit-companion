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

// OLD condition: exact condition string from rules/bash-capped-git-status.md
// before the leading-literal rewrite. Kept verbatim so the rewrite proves
// language equality against it instead of against itself.
const OLD0 = String.raw`(?:^|"command"\s*:\s*"|[;&|\n]|\\n)\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*git\s+(?:-C\s+[^;|\n]{1,256}?\s+)?status\b[^;|\n]{0,512}\|\s*(?:head|tail|cut)\b`;

const BOUNDARY_COMMANDS = [
	"git status --porcelain | head -c 800",
	"git -C /repo status --short | head -20",
	"git status --porcelain | cut -c 1-800; git restore -- src",
	"echo hi\ngit status --porcelain | tail -5",
	"echo hi; FOO=1 BAR=2 git status --short | head -2",
	"printf '%s' 'git status --porcelain | head -c 800'",
	"git diff -- src | head -20",
	"git status --short",
	"git status --short | wc -l",
	"git status --short | head -c",
	"git status --short | xhead -c 8",
];

test("bash-capped-git-status leading-literal rewrite preserves every verdict", async () => {
	const loaded = loadRuleFile(join(root, "rules/bash-capped-git-status.md"));
	expect(loaded.name).toBe("bash-capped-git-status");
	const fresh = loaded.rule.condition ?? [];
	expect(fresh.length).toBe(2);
	if (fresh[0] === undefined) throw new Error("bash-capped-git-status needs two conditions");

	const ruleMod: RuleCompiler = await import(join(OMP_SRC, "capability/rule.ts"));
	const wires: Array<{ name: string; wire: string }> = [];
	const { cases, errors } = parseCaseCorpus(readFileSync(join(root, "cases/cases.tsv"), "utf8"));
	expect(errors).toEqual([]);
	let corpusCount = 0;
	for (const c of cases) {
		if (c.rule !== "bash-capped-git-status" || c.source !== "tool") continue;
		wires.push({ name: `corpus:${c.expect}:L${c.line}`, wire: JSON.stringify({ command: c.snippet }) });
		corpusCount++;
	}
	expect(corpusCount).toBeGreaterThan(0);

	for (const cmd of BOUNDARY_COMMANDS) wires.push({ name: `boundary:${cmd}`, wire: JSON.stringify({ command: cmd }) });
	const live = readFileSync(join(root, "scripts/e2e-live.sh"), "utf8");
	wires.push({ name: "live-wire", wire: JSON.stringify({ command: live }) });
	for (let end = 16; end <= live.length; end += 16) {
		wires.push({ name: `live-prefix:${end}`, wire: live.slice(0, end) });
	}

	const oldNative = new RegExp(OLD0);
	const newNative = new RegExp(fresh[0]);
	const oldOmp = ruleMod.compileRuleCondition(OLD0);
	const newOmp = ruleMod.compileRuleCondition(fresh[0]);
	const disagreements: string[] = [];
	for (const { name, wire } of wires) {
		const votes = [oldNative.test(wire), newNative.test(wire), oldOmp.test(wire), newOmp.test(wire)];
		if (votes[0] !== votes[1] || votes[0] !== votes[2] || votes[0] !== votes[3]) {
			disagreements.push(`${name}: old-native=${votes[0]} new-native=${votes[1]} old-omp=${votes[2]} new-omp=${votes[3]}`);
		}
	}
	console.log(`bash-capped-git-status equivalence: ${wires.length} wires x 4 engines, corpus=${corpusCount}`);
	expect(disagreements).toEqual([]);

	const mutant = fresh[0].replace("head|tail|cut", "head|tail");
	const mutantRe = new RegExp(mutant);
	const kills = wires.filter(({ wire }) => newNative.test(wire) !== mutantRe.test(wire)).length;
	console.log(`bash-capped-git-status mutant: ${kills} killing wires`);
	expect(kills).toBeGreaterThan(0);
}, fixtureDeadlineS(30) * 1000);
