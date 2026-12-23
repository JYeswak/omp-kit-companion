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

// OLD condition: exact condition string from rules/kit-tool-route-edit.md before
// the leading-literal rewrite. Kept verbatim so the rewrite proves language
// equality against it instead of against itself.
const OLD2 = String.raw`(?:^|(?:^\{|,)[ \t]*"command"[ \t]*:[ \t]*")[ \t]*(?:[^"'\\|&;]{0,80}(?:;|&&)[ \t]*)*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"'\\;&|]*[ \t]+)*perl[ \t]+-[A-Za-z]*i[\s\S]{0,200}\.(?:[cm]?[jt]sx?|py|rs|go|java|c|h|cpp|sh)\b`;

const BOUNDARY_COMMANDS = [
	"perl -pi -e 's/a/b/' src/cli.ts",
	"perl -i -pe 's/a/b/' src/cli.ts",
	"FOO=1 perl -pi -e 's/a/b/' src/cli.ts",
	"echo hi; perl -pi -e 's/a/b/' src/cli.ts",
	"perl -pi -e 's/a/b/' notes.txt",
	"printf '%s' 'perl -pi -e s/a/b/ src/cli.ts'",
	"perl -pi -e 's/a/b/' package.json",
];

test("kit-tool-route-edit perl condition leading-literal rewrite preserves every verdict", async () => {
	const loaded = loadRuleFile(join(root, "rules/kit-tool-route-edit.md"));
	expect(loaded.name).toBe("kit-tool-route-edit");
	const fresh = loaded.rule.condition ?? [];
	expect(fresh.length).toBe(3);
	if (fresh[2] === undefined) throw new Error("kit-tool-route-edit needs three conditions");

	// OMP_SRC resolves at runtime from the installed OMP build; a static import would pin a version path.
	const ruleMod: RuleCompiler = await import(join(OMP_SRC, "capability/rule.ts"));
	const wires: Array<{ name: string; wire: string }> = [];
	const { cases, errors } = parseCaseCorpus(readFileSync(join(root, "cases/cases.tsv"), "utf8"));
	expect(errors).toEqual([]);
	let corpusCount = 0;
	for (const c of cases) {
		if (c.rule !== "kit-tool-route-edit" || c.source !== "tool" || c.tool !== "bash") continue;
		wires.push({ name: `corpus:${c.expect}:L${c.line}`, wire: JSON.stringify({ command: c.snippet }) });
		corpusCount++;
	}
	expect(corpusCount).toBeGreaterThan(0);
	for (const cmd of BOUNDARY_COMMANDS) wires.push({ name: `boundary:${cmd}`, wire: JSON.stringify({ command: cmd }) });
	const liveWire = JSON.stringify({ command: readFileSync(join(root, "scripts/e2e-live.sh"), "utf8") });
	wires.push({ name: "live-wire", wire: liveWire });
	for (let end = 16; end <= liveWire.length; end += 16) wires.push({ name: `live-prefix:${end}`, wire: liveWire.slice(0, end) });

	const oldNative = new RegExp(OLD2);
	const newNative = new RegExp(fresh[2]);
	const oldOmp = ruleMod.compileRuleCondition(OLD2);
	const newOmp = ruleMod.compileRuleCondition(fresh[2]);
	const disagreements: string[] = [];
	for (const { name, wire } of wires) {
		const votes = [oldNative.test(wire), newNative.test(wire), oldOmp.test(wire), newOmp.test(wire)];
		if (votes[0] !== votes[1] || votes[0] !== votes[2] || votes[0] !== votes[3]) {
			disagreements.push(`${name}: old-native=${votes[0]} new-native=${votes[1]} old-omp=${votes[2]} new-omp=${votes[3]}`);
		}
	}
	console.log(`kit-tool-route-edit perl equivalence: ${wires.length} wires x 4 engines, corpus=${corpusCount}`);
	expect(disagreements).toEqual([]);

	const mutant = fresh[2].replace("perl(?=", "perlx(?=");
	const mutantRe = new RegExp(mutant);
	const kills = wires.filter(({ wire }) => newNative.test(wire) !== mutantRe.test(wire)).length;
	console.log(`kit-tool-route-edit perl mutant: ${kills} killing wires`);
	expect(kills).toBeGreaterThan(0);
}, fixtureDeadlineS(30) * 1000);
