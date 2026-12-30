// SECRETLIST1 (ompkit-eqng6): dcg refuses a bare `infisical secrets` listing (with
// --plain/filters) and `infisical export` to stdout, while keeping single-key
// substitutions and `infisical run --` allowed. The fixture mirrors the rule in the
// canonical ~/.claude zeststream.fleet_hazards pack so the test stays portable.
import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const DCG = Bun.which("dcg");
const PACK = process.env.OMP_KIT_FLEET_HAZARD_SOURCE
	?? join(REPO_ROOT, "tests/fixtures/dcg/zeststream-fleet-hazards-infisical.yaml");
const tmp = DCG
	? ownedTmp("dcg-secret-listing", { bead: "ompkit-eqng6" })
	: undefined;
const CONFIG = tmp ? join(tmp.path, "dcg-config.toml") : "";
if (tmp) writeFileSync(CONFIG, `[packs]\nenabled = []\ncustom_paths = [${JSON.stringify(PACK)}]\n`);

afterAll(() => tmp?.cleanup());

function env(): Record<string, string> {
	return {
		PATH: process.env.PATH ?? "",
		HOME: tmp!.path,
		DCG_CONFIG: CONFIG,
		NO_COLOR: "1",
	};
}

function run(args: string[]) {
	return runFixture([DCG!, ...args], { cwd: tmp!.path, env: env(), floor_s: 10 });
}

function decide(command: string): { decision: string; rule: string | undefined; rc: number; output: string } {
	const result = run(["test", "--dialect", "posix", "--format", "json", command]);
	const output = new TextDecoder().decode(result.stdout);
	const parsed = JSON.parse(output) as { decision?: string; rule_id?: string | null };
	return { decision: parsed.decision ?? "", rule: parsed.rule_id ?? undefined, rc: result.rc ?? 1, output };
}

const TIMEOUT = fixtureDeadlineS(20) * 1000;
const RULE = "zeststream.fleet_hazards:infisical-secrets-list-emits-values";

test.skipIf(!DCG)("fixture pack validates with the dcg schema", () => {
	const result = run(["pack", "validate", "--format", "json", PACK]);
	const validation = JSON.parse(new TextDecoder().decode(result.stdout)) as { valid?: boolean; errors?: unknown[] };
	expect(result.rc).toBe(0);
	expect(validation.valid).toBe(true);
	expect(validation.errors).toEqual([]);
}, TIMEOUT);

const denied = [
	"infisical secrets",
	"infisical secrets --plain | awk '{print $1}'",
	"infisical secrets --projectId example --env prod --plain --silent | awk '{print $1}' | grep -iE 'anthropic|claude'",
	"infisical export",
	"infisical export --format=dotenv",
	"infisical export 2>/dev/null",
];

for (const command of denied) {
	test.skipIf(!DCG)(`refuses ${command}`, () => {
		const result = decide(command);
		expect(result.decision, result.output).toBe("deny");
		expect(result.rule).toBe(RULE);
		expect(result.rc).toBe(1);
	}, TIMEOUT);
}

const allowed = [
	"KEY=$(infisical secrets get NAME --plain)",
	"infisical run -- cmd",
	"infisical export > secrets.json",
	"infisical export --env=prod --format=json > secrets.json",
	"infisical export --env=prod --format=json --output-file=secrets.json",
	"infisical export -o secrets.json",
	"infisical secrets --help",
];

for (const command of allowed) {
	test.skipIf(!DCG)(`allows ${command}`, () => {
		const result = decide(command);
		expect(result.decision, result.output).toBe("allow");
		expect(result.rule).toBeUndefined();
		expect(result.rc).toBe(0);
	}, TIMEOUT);
}
