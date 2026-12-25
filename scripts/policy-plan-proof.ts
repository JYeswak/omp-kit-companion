#!/usr/bin/env bun
// policy-plan-proof.ts — ompkit-7k55rh box 3: the shipped off-list reaches a profile and the
// inspector agrees with it.
// Builds a throwaway home holding one profile whose config already holds the policy's repeatMode,
// repeatGap and contextMode, plans the shipped policy against it (src/apply-policy.ts planPolicy),
// applies that plan inside the throwaway home (applyPolicyPlan, state root inside the same home) and
// then requires inspectPolicySettings to report no drift. No real profile is read or written.
// Exit 0 only when every check holds; exit 1 names the first failing check on stdout as JSON.
// Usage: bun scripts/policy-plan-proof.ts
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { YAML } from "bun";
import { applyPolicyPlan, inspectPolicySettings, planPolicy } from "../src/apply-policy.ts";
import { copyTreeSync } from "../src/kitlib/copy.ts";
import { run } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";

// decision: switch off five never-mode reminder rules; reason: Joshua approved, decision
// J-2026-12-25-01 (bead ompkit-7k55rh); who: Joshua; when: 2026-12-25. The policy file is the
// authority; this list is repeated only to compare the plan against the approval.
const expected = ["bash-pipe-exit", "bash-silenced-filter-pipe", "kit-commit-preflight", "kit-regex-engineering", "kit-tool-route"];
const root = join(import.meta.dir, "..");
const base = join(root, "var", "agent-tmp");
mkdirSync(base, { recursive: true, mode: 0o700 });
const home = ownedTmp("policy-plan-proof", { root: base }).path;

function fail(check: string, detail: unknown): never {
	process.stdout.write(JSON.stringify({ status: "FAIL", check, detail }) + "\n");
	process.exit(1);
}

try {
	const profileDirectory = join(home, ".omp", "profiles", "work", "agent");
	mkdirSync(profileDirectory, { recursive: true, mode: 0o700 });
	writeFileSync(join(profileDirectory, "config.yml"), YAML.stringify({
		model: "owned-by-user",
		ttsr: { enabled: true, repeatMode: "after-gap", repeatGap: 0, contextMode: "keep", disabledRules: [] },
	}), { mode: 0o600 });
	const configDirectory = join(home, ".config", "omp-kit");
	mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
	writeFileSync(join(configDirectory, "ttsr-profiles.json"), JSON.stringify(["work"]), { mode: 0o600 });
	const stateRoot = join(home, ".local", "state", "omp-kit");

	// A release root is the shipped policy plus the shipped rules and the manifest packaging derives
	// from those rules; MANIFEST.tsv is generated at package time, never tracked (gitignore line 1).
	const releaseRoot = join(home, "release");
	mkdirSync(join(releaseRoot, "policy"), { recursive: true, mode: 0o700 });
	copyTreeSync(join(root, "rules"), join(releaseRoot, "rules"));
	copyFileSync(join(root, "policy", "ttsr.json"), join(releaseRoot, "policy", "ttsr.json"));
	const manifest = await run(["sh", join(root, "scripts", "build-manifest.sh"), "--stdout"], { cwd: root, env: { ...process.env }, deadline_s: 120 });
	if (manifest.rc !== 0) fail("manifest", Buffer.from(manifest.stderr).toString());
	writeFileSync(join(releaseRoot, "MANIFEST.tsv"), manifest.stdout);

	const plan = planPolicy({ root: releaseRoot, home, stateRoot, profiles: ["work"] });
	if (JSON.stringify(plan.profiles) !== JSON.stringify(["work"])) fail("plan.profiles", plan.profiles);
	if (plan.blockedProfiles.length !== 0) fail("plan.blockedProfiles", plan.blockedProfiles);
	const keys = plan.steps.map((step) => step.key);
	if (JSON.stringify(keys) !== JSON.stringify(["disabledRules"])) fail("plan.keys", keys);
	const value = plan.steps[0]?.value;
	if (JSON.stringify(value) !== JSON.stringify(expected)) fail("plan.disabledRules", value);

	const applied = applyPolicyPlan(plan, { confirmed: true });
	if (applied.status !== "APPLIED") fail("apply.status", applied);

	const finding = inspectPolicySettings({ root: releaseRoot, home });
	const evidence = finding.evidence as { matching_profiles?: string[]; drifted_profiles?: string[]; unverified_profiles?: string[] };
	if (finding.status !== "OK") fail("inspect.status", { status: finding.status, reason: finding.reason, evidence });
	if (!(evidence.matching_profiles ?? []).includes("work")) fail("inspect.matching_profiles", evidence.matching_profiles);
	if ((evidence.drifted_profiles ?? []).length !== 0) fail("inspect.drifted_profiles", evidence.drifted_profiles);

	process.stdout.write(JSON.stringify({
		status: "PASS",
		home,
		planned_keys: keys,
		planned_disabled_rules: value,
		applied: { status: applied.status, keys: applied.keys, files: applied.files },
		inspect: { status: finding.status, matching_profiles: evidence.matching_profiles },
	}) + "\n");
	process.exit(0);
} catch (error) {
	fail("threw", error instanceof Error ? error.message : String(error));
}
