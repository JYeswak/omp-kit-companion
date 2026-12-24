import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runPlanningConvert } from "../../src/planning-convert.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const failureClass = "BLOCKED:admit:preflight";
const STATIONS_RUNTIME_BLOCK = '```json\n{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-stations fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}\n```\n\n';
const fullRoute = ["build", "review", "push/PR", "CI", "land", "verify", "close", "release", "install", "live use", "rollback"];

function item(slug: string, dependency: string, type = "task"): string {
	return `\`\`\`text
### ${slug} — ${slug} the service
 type: ${type} priority: 1
 labels: plan:stations, mission:stations
 depends-on: ${dependency}
 existing: (new)
 discovered-from: planning stations fixture
 WHAT: (a) Exercise ${slug} on a clean installation.
 WHY: Detect a release that works only in the build directory.
 ACCEPTANCE:
 - [a] Exercise ${slug} from its installed path.
 - [a] Planted negative: remove its installed executable.
 NO-CLAIM: This plan does not certify an unobserved deployment.
\`\`\``;
}

const inputs = `${item("harden", "(none)")}\n\n${item("ship", "harden", "feature")}`;
const headings = `## Station pre-mortem

Delivery route: release
Expected close rate: 50% -> 80%

`;
const mitigation = `| build | ${failureClass} | Native ledgers record the refused preflight | harden | - | - | - | - |`;
const residual = `| build | ${failureClass} | Native ledgers record the refused preflight | - | Runner outage | Required check not reported | Release lead | 2027-01-10 |`;

function stationTable(shipRoute = fullRoute): string {
	const proofs = (slug: string, stations: string[]) => stations.map((station) => `| ${slug} | ${station} | Compare the ${station} receipt to the planned candidate SHA |`).join("\n");
	return `| Work item | Station | Proof |
| --- | --- | --- |
${proofs("harden", fullRoute)}
${proofs("ship", shipRoute)}\n\n`;
}

function failureTable(row: string): string {
	return `| Station | Failure class | Evidence | Mitigation | Residual | Indicator | Owner | Revisit |
| --- | --- | --- | --- | --- | --- | --- | --- |
${row}\n\n`;
}

function checkPlan(markdown: string, states = ["CLOSED", failureClass, "BUILDING"]) {
	const scratch = ownedTmp("planning-stations-fixture", { autoCleanup: false });
	try {
		// Dry-run databases reject symlink ancestors; macOS TMPDIR can start with /var.
		const cwd = realpathSync(scratch.path);
		const resultDir = join(cwd, "var", "pipeline");
		mkdirSync(resultDir, { recursive: true });
		for (const [index, state] of states.entries()) {
			const bead = `stations-${index}`;
			writeFileSync(join(resultDir, `${bead}.json`), JSON.stringify({ v: 1, bead, repo: cwd, attempt: 1, state }));
		}
		const planPath = join(cwd, "PLAN.md");
		writeFileSync(planPath, STATIONS_RUNTIME_BLOCK + markdown);
		return runPlanningConvert({ planPath, mission: "stations", cwd, dbDir: join(cwd, "db") });
	} finally {
		scratch.cleanup();
	}
}

function coveredPlan(row: string, stations = fullRoute): string {
	return headings + stationTable(stations) + failureTable(row) + inputs;
}

const deadline = fixtureDeadlineS(15) * 1000;

test("PLANSTATIONS1 regression: an empty default ledger does not block an unreviewed draft without a station section", () => {
	const previous = process.env.PIPELINE_RESULT_DIR;
	delete process.env.PIPELINE_RESULT_DIR;
	try {
		const result = checkPlan(inputs, []);
		expect(result.data).toMatchObject({ planning_stations: { status: "NOT_MEASURED", findings: [] } });
		expect(result.code).toBe(0);
	} finally {
		if (previous !== undefined) process.env.PIPELINE_RESULT_DIR = previous;
	}
}, deadline);

test("PLANSTATIONS1 control: proof at every applicable station and a ready prerequisite cover the observed failure", () => {
	const result = checkPlan(coveredPlan(mitigation));
	expect(result.data).toMatchObject({
		planning_stations: {
			status: "PASS", sampled_attempts: 2, observed_close_rate: 0.5, end_states: { CLOSED: 1, [failureClass]: 1 },
			uncovered_failure_classes: [], findings: [],
			work_items: expect.arrayContaining([expect.objectContaining({ slug: "ship", proofs: expect.arrayContaining([
				{ station: "close", proof: "Compare the close receipt to the planned candidate SHA" },
			]) })]),
		},
	});
	expect(result.code).toBe(0);
	const missing = checkPlan(coveredPlan(mitigation, fullRoute.filter((station) => station !== "verify")));
	expect(missing.code).toBe(1);
	expect(missing.data).toMatchObject({ planning_stations: { findings: [{ code: "PLAN_STATION_PROOF_MISSING", slug: "ship", station: "verify" }] } });
}, deadline);

test("PLANSTATIONS1 planted: the BAR's prose-only CI/land row cannot stand in for named proof", () => {
	const result = checkPlan(headings + "CI/land: we will watch it closely and fix issues as they come.\n\n" + failureTable(mitigation) + inputs);
	expect(result.code).toBe(1);
	expect(result.data).toMatchObject({ planning_stations: { status: "FAIL", findings: expect.arrayContaining([expect.objectContaining({ code: "PLAN_STATION_PROOF_MISSING", slug: "ship", station: "land" })]) } });
}, deadline);

test("PLANSTATIONS1 planted: missing section, unrelated mitigation, and a three-field residual cannot cover a failure class", () => {
	const noTable = checkPlan(inputs);
	expect(noTable.code).toBe(1);
	expect(noTable.data).toMatchObject({ planning_stations: { status: "FAIL", findings: expect.arrayContaining([expect.objectContaining({ code: "PLAN_STATION_SECTION_MISSING" })]) } });
	for (const plan of [
		coveredPlan(mitigation).replace("depends-on: harden", "depends-on: (none)"),
		coveredPlan(mitigation).replace("depends-on: (none)", "depends-on: runner-repair"),
		coveredPlan(residual.replace("Release lead", "-")),
	]) {
		const result = checkPlan(plan);
		expect(result.code).toBe(1);
		expect(result.data).toMatchObject({ planning_stations: { status: "FAIL", uncovered_failure_classes: [failureClass] } });
	}
}, deadline);

test("PLANSTATIONS1 control: a full residual covers the material class but a fabricated baseline does not pass", () => {
	const plan = coveredPlan(residual);
	expect(checkPlan(plan).code).toBe(0);
	const result = checkPlan(plan.replace("50% -> 80%", "100% -> 100%"));
	expect(result.code).toBe(1);
	expect(result.data).toMatchObject({ planning_stations: { status: "FAIL", findings: [expect.objectContaining({ code: "PLAN_STATION_CLOSE_BASELINE_MISMATCH" })] } });
}, deadline);

test("PLANSTATIONS1 control: exactly five percent stays in the histogram without requiring mitigation", () => {
	const plan = headings.replace("50% -> 80%", "95% -> 98%") + stationTable() + inputs;
	const result = checkPlan(plan, [...Array<string>(19).fill("CLOSED"), failureClass, "DEFERRED:ci"]);
	expect(result.code).toBe(0);
	expect(result.data).toMatchObject({ planning_stations: {
		status: "PASS", sampled_attempts: 20, observed_close_rate: 0.95,
		end_states: { CLOSED: 19, [failureClass]: 1 }, uncovered_failure_classes: [],
	} });
}, deadline);
