/** OUTPUTSCHEMA1a planted: a role run whose yield violates the schema ends parked on role-schema-refusal from exit code 4. */
import { expect, test } from "bun:test";
import {
	isRoleSchemaRefusal,
	ROLE_SCHEMA_EXIT_CODE,
	ROLE_SCHEMA_PARK_STATE,
	ROLE_SCHEMA_REFUSAL_CODE,
	roleResultJsonSchema,
	roleSchemaRefusalMessage,
	validateRoleResult,
} from "../../src/role-output-schema.ts";

const BUILDER_YIELD = {
	v: 1,
	bead: "ompkit-5197gm.1",
	role: "builder",
	agent: "seat-builder-ompkit-5197gm.1",
	model: "m",
	attempt: 1,
	parentSha: "a".repeat(40),
	verdict: "DONE",
	candidateSha: "b".repeat(40),
	commands: [],
	control: { cmd: "bun test x", rc: 0 },
	planted: { cmd: "bun test y", rc: 0 },
	usage: { calls: 1, tokens: 2 },
	findings: ["did the work"],
};

test("exit 4 without a schema-valid result is a schema refusal; any other exit is not", () => {
	expect(isRoleSchemaRefusal(4, false)).toBe(true);
	expect(isRoleSchemaRefusal(4, true)).toBe(false);
	expect(isRoleSchemaRefusal(1, false)).toBe(false);
	expect(isRoleSchemaRefusal(0, false)).toBe(false);
	expect(isRoleSchemaRefusal(3, false)).toBe(false);
});

test("the refusal parks on a named PARKED state, not a BLOCKED one", () => {
	expect(ROLE_SCHEMA_EXIT_CODE).toBe(4);
	expect(ROLE_SCHEMA_REFUSAL_CODE).toBe("ROLE_SCHEMA_REFUSAL");
	expect(ROLE_SCHEMA_PARK_STATE).toBe("PARKED:role-schema-refusal");
	expect(ROLE_SCHEMA_PARK_STATE.startsWith("PARKED:")).toBe(true);
});

test("the refusal message names the exit, the role run and the empty result file", () => {
	const message = roleSchemaRefusalMessage("builder", "seat-builder-x", "m", "x.builder.result.json", null);
	expect(message).toContain("4");
	expect(message).toContain("builder");
	expect(message).toContain("seat-builder-x");
	expect(message).toContain("x.builder.result.json");
});

test("schema-valid yields pass every role; violating yields fail", () => {
	expect(validateRoleResult("builder", BUILDER_YIELD)).toEqual([]);
	expect(validateRoleResult("reviewer", { ...BUILDER_YIELD, role: "reviewer", verdict: "APPROVE", diffSha256: "c".repeat(64) })).toEqual([]);
	expect(validateRoleResult("verifier", { ...BUILDER_YIELD, role: "verifier", verdict: "PASS", landedSha: "d".repeat(40) })).toEqual([]);
	// A builder yield carrying a reviewer verdict is the hand-parsed past: accepted then, refused now.
	expect(validateRoleResult("builder", { ...BUILDER_YIELD, verdict: "APPROVE" }).length).toBeGreaterThan(0);
	expect(validateRoleResult("builder", { ...BUILDER_YIELD, verdict: undefined }).length).toBeGreaterThan(0);
	expect(validateRoleResult("builder", { ...BUILDER_YIELD, candidateSha: undefined }).length).toBeGreaterThan(0);
	expect(validateRoleResult("reviewer", { ...BUILDER_YIELD, role: "reviewer", verdict: "DONE" }).length).toBeGreaterThan(0);
	expect(validateRoleResult("verifier", { ...BUILDER_YIELD, role: "verifier", verdict: "PASS" }).length).toBeGreaterThan(0);
	expect(validateRoleResult("builder", "not-an-object").length).toBeGreaterThan(0);
});

test("each role schema titles and constrains its own role and verdicts", () => {
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		const schema = roleResultJsonSchema(role) as { title: string; properties: Record<string, Record<string, unknown>> };
		expect(schema.title).toContain(role);
		expect(schema.properties["role"]).toEqual({ const: role });
	}
});
