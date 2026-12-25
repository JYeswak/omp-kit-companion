// Coverage: policy/ttsr.json, rules/, rules-fleet/
// J-2026-12-25-01: Joshua typed "yes switch off 5 reminder rules" to the chief.
// The approved off-list is a human decision, not a probe-readable fact: the five names below are
// the decision record (who: Joshua; when: 2026-12-25; reason: the five highest-firing rules that
// never block). Everything else here is read live from the shipped tree and from omp's own parser.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRuleFile, OMP_SRC } from "../scripts/rule-class.ts";

const APPROVED = ["bash-pipe-exit", "bash-silenced-filter-pipe", "kit-commit-preflight", "kit-regex-engineering", "kit-tool-route"] as const;
const root = join(import.meta.dir, "..");
const policy = JSON.parse(readFileSync(join(root, "policy", "ttsr.json"), "utf8")) as { disabledRules: string[] };
const ruleDirs = [join(root, "rules"), join(root, "rules-fleet")];

/** Every reason a disabled list may not ship: duplicates, names outside the approved five, and names
 * that are not a never-mode rule file in rules/ or rules-fleet/. The planted negatives below run
 * through this same function, so a check that stops catching one of them fails here. */
function listFindings(disabledRules: readonly string[]): string[] {
	const findings: string[] = [];
	const seen = new Set<string>();
	for (const name of disabledRules) {
		if (seen.has(name)) findings.push(`duplicate rule name: ${name}`);
		seen.add(name);
	}
	const approved = new Set<string>(APPROVED);
	for (const name of disabledRules) if (!approved.has(name)) findings.push(`unapproved rule name: ${name}`);
	for (const name of APPROVED) if (!seen.has(name)) findings.push(`approved rule missing: ${name}`);
	for (const name of disabledRules) {
		const file = ruleDirs.map((dir) => join(dir, `${name}.md`)).find((candidate) => existsSync(candidate));
		if (file === undefined) {
			findings.push(`no rule file for: ${name}`);
			continue;
		}
		const { rule } = loadRuleFile(file);
		if (rule.interruptMode !== "never") findings.push(`not never-mode: ${name} (${String(rule.interruptMode)})`);
	}
	return findings;
}

test("shipped disabledRules is exactly the approved five, with no duplicate", () => {
	expect(policy.disabledRules).toEqual([...APPROVED]);
	expect(new Set(policy.disabledRules).size).toBe(policy.disabledRules.length);
	expect(listFindings(policy.disabledRules)).toEqual([]);
});

test("planted negatives: a removed name, an unapproved never-mode rule and a blocking rule each fail the same check", () => {
	const withoutToolRoute = policy.disabledRules.filter((name) => name !== "kit-tool-route");
	expect(listFindings(withoutToolRoute)).toContain("approved rule missing: kit-tool-route");

	const plusGlobSilenced = [...policy.disabledRules, "bash-glob-silenced"];
	expect(listFindings(plusGlobSilenced)).toContain("unapproved rule name: bash-glob-silenced");
	// The name is a real never-mode rule, so only the approval set rejects it.
	expect(loadRuleFile(join(root, "rules", "bash-glob-silenced.md")).rule.interruptMode).toBe("never");

	const plusNoVerify = [...policy.disabledRules, "kit-no-verify"];
	expect(listFindings(plusNoVerify)).toContain("unapproved rule name: kit-no-verify");
	// The name is a real rule file whose interruptMode blocks, so both checks reject it.
	expect(loadRuleFile(join(root, "rules", "kit-no-verify.md")).rule.interruptMode).toBe("always");

	for (const planted of [withoutToolRoute, plusGlobSilenced, plusNoVerify]) expect(listFindings(planted)).not.toEqual([]);
});

// omp drops names in `disabledRules` in the rule loader (capability/rule-buckets.ts:59-62), before any
// registration, and the live path hands that loader the same setting (sdk.ts:2872, :5001). A bare
// TtsrManager#addRule does not consult the list, so this box drives the real drop point.
// Static imports cannot name these: the specifier is the installed omp package, selected at runtime
// from OMP_SRC (the same exception scripts/rule-class.ts and tests/cli/rule-retirement.test.ts take).
const { TtsrManager } = await import(join(OMP_SRC, "export/ttsr.ts"));
const { bucketRules } = await import(join(OMP_SRC, "capability/rule-buckets.ts"));

function registered(disabledRules: readonly string[]): string[] {
	const manager = new TtsrManager({ enabled: true, disabledRules: [...disabledRules] });
	const rules = ["kit-tool-route", "kit-no-verify"].map((name) => loadRuleFile(join(root, "rules", `${name}.md`)).rule);
	bucketRules(rules, manager, { disabledRules });
	return manager.getRules().map((rule: { name: string }) => rule.name);
}

test("after loading, a named reminder is not registered and a blocking rule is; the control registers both", () => {
	const shipped = registered(policy.disabledRules);
	expect(shipped).not.toContain("kit-tool-route");
	expect(shipped).toContain("kit-no-verify");
	expect(registered([])).toContain("kit-tool-route");
});
