import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runPlanningAdopt } from "../../src/planning-adopt.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-adopt-test", { root: scratchRoot }).path;
const bin = join(scratch, "bin");
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, "br"), [
	"#!/bin/sh",
	"if [ \"$1\" != \"list\" ]; then",
	"  printf 'br: unsupported subcommand\\n' >&2",
	"  exit 2",
	"fi",
	"printf '%s' \"$ADOPT_FIXTURE_ISSUES_JSON\"",
	"",
].join("\n"), { mode: 0o755 });

const ROWS = [
	{ id: "cfs-1", status: "open", labels: ["mission:cfs-business"], acceptance_criteria: "Legacy acceptance prose." },
	{ id: "cfs-2", status: "open", labels: ["ios-app"], acceptance_criteria: "- [ ] [a] [build] control: row replay `true` -> rc 0" },
	{ id: "cfs-3", status: "closed", labels: ["mission:cfs-business"], acceptance_criteria: "Legacy closed acceptance." },
	{ id: "cfs-4", status: "deferred", labels: ["mission:cfs-business"], acceptance_criteria: "- [ ] [a] [build] deferred `true` -> rc 0" },
	{ id: "other-1", status: "open", labels: ["mission:other"], acceptance_criteria: "Other scope." },
];
const env = (rows: readonly unknown[] = ROWS) => ({
	...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, ADOPT_FIXTURE_ISSUES_JSON: JSON.stringify({ issues: rows, has_more: false }),
});

const COMPLETE_CONFIG = `[plan]
name = "cfs-business"
path = "plan/PLAN.md"
missions = ["cfs-business"]
scope_labels = ["ios-app"]

[land]
ci_mode = "none"
land_route = "exact-parent-no-ci"
decision_path = "plan/decision.md"
`;
const MINIMAL_CONFIG = `[plan]
name = "cfs-business"
path = "plan/PLAN.md"
`;
const PLAN_TEXT = "# Work plan\n\nShip the receipt.\n";
const DECISION_ID = "J-2026-12-20-01";

function put(repo: string, rel: string, content: string): string {
	const path = join(repo, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	return path;
}

function makeRepo(label: string, config: string = COMPLETE_CONFIG, options: { plan?: boolean; decision?: boolean; database?: boolean } = {}): string {
	const repo = join(scratch, label);
	mkdirSync(repo, { recursive: true });
	put(repo, ".omp/plan.toml", config);
	if (options.plan !== false) put(repo, "plan/PLAN.md", PLAN_TEXT);
	if (options.decision !== false) put(repo, "plan/decision.md", `decision_id: ${DECISION_ID}\n`);
	if (options.database !== false) put(repo, ".beads/beads.db", "fixture database placeholder\n");
	put(repo, ".beads/issues.jsonl", `${ROWS.map((row) => JSON.stringify(row)).join("\n")}\n`);
	return repo;
}

function snapshot(repo: string): Record<string, string> {
	return {
		plan: readFileSync(join(repo, "plan/PLAN.md"), "utf8"),
		tracker: readFileSync(join(repo, ".beads/issues.jsonl"), "utf8"),
		config: readFileSync(join(repo, ".omp/plan.toml"), "utf8"),
		decision: existsSync(join(repo, "plan/decision.md")) ? readFileSync(join(repo, "plan/decision.md"), "utf8") : "",
		receipt: existsSync(join(repo, ".omp/adoption.json")) ? readFileSync(join(repo, ".omp/adoption.json"), "utf8") : "",
	};
}

function errorCode(result: { errors?: readonly { code: string }[] }): string {
	return result.errors?.map((error) => error.code).join(",") ?? "";
}

test("adoption receipt: adopted-plan fixture writes .omp/adoption.json with plan sha, scope, real row counts, legacy flag and land route", () => {
	const repo = makeRepo("adopted");
	const before = snapshot(repo);
	const sha = new Bun.CryptoHasher("sha256").update(readFileSync(join(repo, "plan/PLAN.md"))).digest("hex");
	const result = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(result.code).toBe(0);
	expect(result.data.overall).toBe("ADOPTED");
	const receipt = JSON.parse(readFileSync(join(repo, ".omp/adoption.json"), "utf8"));
	expect(receipt).toMatchObject({
		schema: 1, schema_id: "omp-kit-adoption-v1", actor: "RoseSquirrel",
		plan_name: "cfs-business", mission: "cfs-business", plan_path: "plan/PLAN.md", plan_sha256: sha,
		missions: ["cfs-business"], scope_labels: ["ios-app"], open: 2, closed: 1, deferred: 1, total: 4,
		legacy_acceptance: true, legacy_rows: 2,
		land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: DECISION_ID },
	});
	expect(statSync(join(repo, ".omp/adoption.json")).mode & 0o777).toBe(0o600);
	expect(snapshot(repo)).toEqual({ ...before, receipt: readFileSync(join(repo, ".omp/adoption.json"), "utf8") });
	const again = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(again.code).toBe(0);
	expect(again.data.overall).toBe("UNCHANGED");
	expect(snapshot(repo)).toEqual({ ...before, receipt: readFileSync(join(repo, ".omp/adoption.json"), "utf8") });
});

test("adoption receipt: --write-config writes only missing [plan]/[land] keys and the decision file; rerun is idempotent", () => {
	const repo = makeRepo("write-config", MINIMAL_CONFIG, { decision: false });
	const before = snapshot(repo);
	const options = { repo, actor: "RoseSquirrel", writeConfig: true, missions: "cfs-business", scopeLabels: "ios-app",
		ciMode: "none", landRoute: "exact-parent-no-ci", decisionPath: "plan/decision.md", decisionId: DECISION_ID, env: env() };
	const result = runPlanningAdopt(options);
	expect(result.code).toBe(0);
	expect(result.data.overall).toBe("ADOPTED");
	const config = readFileSync(join(repo, ".omp/plan.toml"), "utf8");
	expect(config.startsWith(MINIMAL_CONFIG)).toBe(true);
	expect(config.match(/^missions = /gm)?.length).toBe(1);
	expect(config).toContain('missions = ["cfs-business"]');
	expect(config).toContain('scope_labels = ["ios-app"]');
	expect(config).toContain("[land]");
	expect(readFileSync(join(repo, "plan/decision.md"), "utf8")).toBe(`decision_id: ${DECISION_ID}\n`);
	expect(readFileSync(join(repo, ".beads/issues.jsonl"), "utf8")).toBe(before.tracker);
	expect(readFileSync(join(repo, "plan/PLAN.md"), "utf8")).toBe(before.plan);
	const receipt = JSON.parse(readFileSync(join(repo, ".omp/adoption.json"), "utf8"));
	expect(receipt.open).toBe(2);
	expect(receipt.closed).toBe(1);
	expect(receipt.deferred).toBe(1);
	expect(receipt.legacy_rows).toBe(2);
	const after = snapshot(repo);
	const again = runPlanningAdopt({ ...options, writeConfig: false });
	expect(again.code).toBe(0);
	expect(again.data.overall).toBe("UNCHANGED");
	expect(snapshot(repo)).toEqual(after);
});

test("adoption receipt: --write-config keeps an existing [plan] missions key once and only fills the missing keys", () => {
	const config = `[plan]\nname = "cfs-business"\npath = "plan/PLAN.md"\nmissions = ["cfs-business"]\n`;
	const repo = makeRepo("partial-config", config, { decision: false });
	const result = runPlanningAdopt({ repo, actor: "RoseSquirrel", writeConfig: true, missions: "cfs-business",
		scopeLabels: "ios-app", ciMode: "none", landRoute: "exact-parent-no-ci", decisionPath: "plan/decision.md", decisionId: DECISION_ID, env: env() });
	expect(result.code).toBe(0);
	const written = readFileSync(join(repo, ".omp/plan.toml"), "utf8");
	expect(written.match(/^missions = /gm)?.length).toBe(1);
	expect(written.match(/^scope_labels = /gm)?.length).toBe(1);
});

test("adoption receipt: the registered planning adopt CLI writes the receipt and returns UNCHANGED on rerun", () => {
	const repo = makeRepo("cli");
	const cli = join(repoRoot, "src/cli.ts");
	const run = () => runFixture([process.execPath, cli, "planning", "adopt", "--repo", repo, "--actor", "RoseSquirrel", "--json"], {
		cwd: scratch, env: env(), floor_s: 60,
	});
	const first = run();
	expect(first.rc).toBe(0);
	const firstJson = JSON.parse(new TextDecoder().decode(first.stdout));
	expect(firstJson.ok).toBe(true);
	expect(firstJson.data.overall).toBe("ADOPTED");
	const second = run();
	expect(second.rc).toBe(0);
	const secondJson = JSON.parse(new TextDecoder().decode(second.stdout));
	expect(secondJson.data.overall).toBe("UNCHANGED");
}, Math.round(fixtureDeadlineS(60) * 1000));

test("planted adoption: a missing plan or an invalid land route is refused by name and writes no receipt", () => {
	const missingRepo = makeRepo("planted-missing-plan", COMPLETE_CONFIG, { plan: false });
	const missing = runPlanningAdopt({ repo: missingRepo, actor: "RoseSquirrel", env: env() });
	expect(missing.code).toBe(2);
	expect(errorCode(missing)).toContain("ADOPTION_PLAN_MISSING");
	expect(existsSync(join(missingRepo, ".omp/adoption.json"))).toBe(false);

	for (const [label, config] of [
		["bad-pair", COMPLETE_CONFIG.replace('land_route = "exact-parent-no-ci"', 'land_route = "pr-ci"')],
		["bad-ci", COMPLETE_CONFIG.replace('ci_mode = "none"', 'ci_mode = "local"')],
		["missing-decision", COMPLETE_CONFIG],
	] as const) {
		const repo = makeRepo(`planted-${label}`, config, { decision: label !== "missing-decision" });
		const before = snapshot(repo);
		const result = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
		expect(result.code, label).toBe(2);
		expect(errorCode(result), label).toContain("ADOPTION_LAND_ROUTE_INVALID");
		expect(existsSync(join(repo, ".omp/adoption.json")), label).toBe(false);
		expect(snapshot(repo), label).toEqual(before);
	}
});

test("planted adoption: a writer that rewrites plan/tracker rows or config without --write-config is refused by name", () => {
	const repo = makeRepo("planted-no-write-config", MINIMAL_CONFIG, { decision: false });
	const before = snapshot(repo);
	const result = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(result.code).toBe(2);
	expect(errorCode(result)).toContain("ADOPTION_CONFIG_INCOMPLETE");
	expect(existsSync(join(repo, ".omp/adoption.json"))).toBe(false);
	expect(snapshot(repo)).toEqual(before);

	const conflictRepo = makeRepo("planted-conflict");
	const conflictBefore = snapshot(conflictRepo);
	const conflict = runPlanningAdopt({ repo: conflictRepo, actor: "RoseSquirrel", writeConfig: true, missions: "other-business", env: env() });
	expect(conflict.code).toBe(2);
	expect(errorCode(conflict)).toContain("ADOPTION_CONFIG_CONFLICT");
	expect(snapshot(conflictRepo)).toEqual(conflictBefore);
	expect(readFileSync(join(conflictRepo, ".beads/issues.jsonl"), "utf8")).toBe(conflictBefore.tracker);
});

test("planted adoption: a changed plan sha, scope, target policy or land route is refused by name and never accepted", () => {
	const repo = makeRepo("planted-changed");
	const first = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(first.code).toBe(0);
	const originalConfig = readFileSync(join(repo, ".omp/plan.toml"), "utf8");
	const originalDecision = readFileSync(join(repo, "plan/decision.md"), "utf8");
	const receiptBytes = readFileSync(join(repo, ".omp/adoption.json"), "utf8");

	put(repo, "plan/PLAN.md", `${PLAN_TEXT}\nA changed plan line.\n`);
	const changedSha = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(changedSha.code).toBe(2);
	expect(errorCode(changedSha)).toContain("ADOPTION_PLAN_CHANGED");
	expect(readFileSync(join(repo, ".omp/adoption.json"), "utf8")).toBe(receiptBytes);

	put(repo, "plan/PLAN.md", PLAN_TEXT);
	put(repo, ".omp/plan.toml", originalConfig.replace('missions = ["cfs-business"]', 'missions = ["cfs-business", "cfs-extra"]'));
	const changedScope = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(changedScope.code).toBe(2);
	expect(errorCode(changedScope)).toContain("ADOPTION_SCOPE_CHANGED");
	expect(readFileSync(join(repo, ".omp/adoption.json"), "utf8")).toBe(receiptBytes);

	put(repo, ".omp/plan.toml", originalConfig.replace('ci_mode = "none"', 'ci_mode = "github"').replace('land_route = "exact-parent-no-ci"', 'land_route = "pr-ci"'));
	const changedPolicy = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(changedPolicy.code).toBe(2);
	expect(errorCode(changedPolicy)).toContain("ADOPTION_TARGET_POLICY_CHANGED");
	expect(readFileSync(join(repo, ".omp/adoption.json"), "utf8")).toBe(receiptBytes);

	put(repo, ".omp/plan.toml", originalConfig);
	put(repo, "plan/decision.md", "decision_id: J-2026-12-21-01\n");
	const changedRoute = runPlanningAdopt({ repo, actor: "RoseSquirrel", env: env() });
	expect(changedRoute.code).toBe(2);
	expect(errorCode(changedRoute)).toContain("ADOPTION_LAND_ROUTE_CHANGED");
	expect(readFileSync(join(repo, ".omp/adoption.json"), "utf8")).toBe(receiptBytes);
	put(repo, "plan/decision.md", originalDecision);
});
