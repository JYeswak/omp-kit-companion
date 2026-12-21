import { test } from "bun:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { validateJsonSchema } from "../../src/mcp-apply.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const numericFields = ["multiplier", "score"] as const;
const quarter = 0.25;

type Example = { ok: boolean; data: { schema?: string; rows?: Record<string, unknown>[] } };
type Specimen = [name: string, instance: Example, valid: boolean];

function specimens(success: Example, refusal: Example): Specimen[] {
	assert.equal(success.ok, true, "the schema must show a successful response");
	assert.equal(refusal.ok, false, "the schema must show a refusal");
	const row = success.data.rows?.[0];
	assert.ok(row, "the success example must contain a ranked row");
	const { evidence: _evidence, ...missingEvidence } = row;
	const withRow = (replacement: Record<string, unknown>) => ({ ...success, data: { ...success.data, rows: [replacement] } });
	return [
		["success example", success, true],
		["refusal example", refusal, true],
		["unknown wire version", { ...success, data: { ...success.data, schema: "omp-kit.lessons-top/v2" } }, false],
		["missing row evidence", withRow(missingEvidence), false],
		["rows on refusal", { ...refusal, data: { ...refusal.data, rows: [] } }, false],
		["off-quarter multiplier", withRow({ ...row, multiplier: 4.1 }), false],
		["off-quarter score", withRow({ ...row, score: 12.1 }), false],
	];
}

function inQuarters(row: Record<string, unknown>): boolean {
	return numericFields.every(key => {
		const value = row[key];
		return typeof value === "number" && value % quarter === 0;
	});
}

async function qualifyWithCheckJsonschema(path: string, cases: Specimen[]) {
	const validator = Bun.which("check-jsonschema");
	assert.ok(validator, "not ok: check-jsonschema missing");
	const common = [validator, "--no-cache", "--force-filetype", "json", "--output-format", "json"];
	const cwd = fileURLToPath(new URL("../../", import.meta.url));
	const meta = await runFixtureAsync([...common, "--check-metaschema", path], { cwd });
	assert.equal(meta.rc, 0, Buffer.from(meta.stderr).toString());
	for (const [name, instance, valid] of cases) {
		const result = await runFixtureAsync([...common, "--schemafile", path, "-"], { cwd, stdin: JSON.stringify(instance) });
		const output = Buffer.from(result.stdout).toString();
		assert.equal(result.rc, valid ? 0 : 1, `${name}: ${output}${Buffer.from(result.stderr)}`);
		const verdict = JSON.parse(output);
		assert.deepEqual(verdict.parse_errors ?? [], [], name);
		assert.equal(verdict.status, valid ? "ok" : "fail", name);
		assert.equal(verdict.errors.length === 0, valid, name);
	}
}

test("LEARNLOOP_SCHEMA: success and refusal enforce the public wire contract", async () => {
	const path = process.env.LEARNLOOP_SCHEMA_MODULE ?? fileURLToPath(new URL("../../policy/lessons-top.schema.json", import.meta.url));
	const source = Bun.file(path);
	const contract = "lessons top wire schema must declare the versioned public contract";
	assert.ok(await source.exists(), contract);
	const schema = await source.json();
	assert.equal(schema.$id, "urn:omp-kit:lessons-top:v1", contract);
	assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
	const [success, refusal]: [Example, Example] = schema.examples;
	const cases = specimens(success, refusal);

	// The in-tree validator intentionally refuses unsupported keywords. Check this one separately.
	for (const key of numericFields) {
		const numeric = schema.$defs.row.properties[key];
		assert.equal(numeric.multipleOf, quarter, `${key} must use quarter increments`);
		delete numeric.multipleOf;
	}
	for (const [name, instance, valid] of cases) {
		const errors = validateJsonSchema(instance, schema);
		const isValid = errors.length === 0 && (instance.data.rows?.every(inQuarters) ?? true);
		assert.equal(isValid, valid, `${name}: ${errors.join("; ")}`);
	}

	// Opt-in independent qualification on the unchanged on-disk Draft 2020-12 schema.
	if (process.env.LEARNLOOP_CHECK_JSONSCHEMA === "1") await qualifyWithCheckJsonschema(path, cases);
}, fixtureDeadlineS(30) * 1000);
