import { expect, test } from "bun:test";

// Exception to ts-no-dynamic-import: plant-parent runs this suite with
// BLIND_REQUEST_MODULE pointed at the parent copy (or an absent path).
const mod = (await import(
	process.env.BLIND_REQUEST_MODULE ?? "../../src/blind-request.ts"
)) as typeof import("../../src/blind-request.ts");

const {
	BLIND_REQUEST_ALLOWLIST,
	BLIND_REQUEST_FIELDS,
	BLIND_REQUEST_SCHEMA,
	BLIND_REQUEST_VERSION,
	BlindRequestError,
	isAllowedBlindRequestAlias,
	parseBlindRequest,
} = mod;

function refusalCode(value: unknown): string | undefined {
	try {
		parseBlindRequest(value);
		return undefined;
	} catch (error) {
		return error instanceof BlindRequestError ? error.code : "UNEXPECTED_ERROR";
	}
}

test("allowlist admits only the service_health alias and describes a frozen schema", () => {
	expect(BLIND_REQUEST_ALLOWLIST).toEqual(["service_health"]);
	expect(Object.isFrozen(BLIND_REQUEST_ALLOWLIST)).toBe(true);
	expect(BLIND_REQUEST_FIELDS).toEqual(["alias"]);
	expect(BLIND_REQUEST_VERSION).toBe(1);
	expect(BLIND_REQUEST_SCHEMA).toEqual({
		version: 1,
		fields: ["alias"],
		aliases: ["service_health"],
	});
	expect(Object.isFrozen(BLIND_REQUEST_SCHEMA)).toBe(true);
	expect(isAllowedBlindRequestAlias("service_health")).toBe(true);
	for (const value of ["service_health_v2", "secret_read", "SERVICE_HEALTH", "", 7, null, undefined])
		expect(isAllowedBlindRequestAlias(value)).toBe(false);
});

test("service_health alias is accepted and returns a fresh frozen request", () => {
	const input = { alias: "service_health" };
	const parsed = parseBlindRequest(input);
	expect(parsed).toEqual({ alias: "service_health" });
	expect(Object.keys(parsed)).toEqual(["alias"]);
	expect(Object.isFrozen(parsed)).toBe(true);
	expect(parsed).not.toBe(input);
	expect(parseBlindRequest(JSON.parse('{"alias":"service_health"}'))).toEqual(parsed);
	expect(parseBlindRequest(Object.assign(Object.create(null), { alias: "service_health" }))).toEqual(parsed);
});

test("arbitrary URLs, headers, argv templates, env and shell flags are refused as unknown fields", () => {
	const forbidden: Array<[string, Record<string, unknown>]> = [
		["url", { alias: "service_health", url: "https://example.invalid/health" }],
		["endpoint", { alias: "service_health", endpoint: "http://127.0.0.1:8080" }],
		["target", { alias: "service_health", target: "https://example.invalid" }],
		["method", { alias: "service_health", method: "POST" }],
		["headers", { alias: "service_health", headers: { Authorization: "Bearer planted-token" } }],
		["argv", { alias: "service_health", argv: ["sh", "-c", "curl https://example.invalid"] }],
		["argvTemplate", { alias: "service_health", argvTemplate: "curl {{url}}" }],
		["template", { alias: "service_health", template: "--shell {{name}}" }],
		["env", { alias: "service_health", env: { TOKEN: "planted-token" } }],
		["shell", { alias: "service_health", shell: true }],
		["flags", { alias: "service_health", flags: ["--shell"] }],
		["command", { alias: "service_health", command: "cf-secret service_health" }],
	];
	for (const [name, value] of forbidden) {
		expect({ name, code: refusalCode(value) }).toEqual({
			name,
			code: "BLIND_REQUEST_UNKNOWN_FIELD",
		});
	}
});

test("unknown aliases and aliases carrying URLs, argv or shell flags are refused", () => {
	const values: unknown[] = [
		{ alias: "service_restart" },
		{ alias: "secret_read" },
		{ alias: "service_health_extra" },
		{ alias: "service_health " },
		{ alias: "service_health --shell" },
		{ alias: "--shell" },
		{ alias: "https://example.invalid/health" },
		{ alias: "curl https://example.invalid" },
		{ alias: "service_health;env" },
		{ alias: "$(cf-secret service_health)" },
	];
	for (const value of values) {
		const code = refusalCode(value);
		expect(["BLIND_REQUEST_BAD_ALIAS", "BLIND_REQUEST_UNKNOWN_ALIAS"]).toContain(code);
	}
	expect(refusalCode({ alias: "service_restart" })).toBe("BLIND_REQUEST_UNKNOWN_ALIAS");
	expect(refusalCode({ alias: "--shell" })).toBe("BLIND_REQUEST_BAD_ALIAS");
	expect(refusalCode({ alias: "https://example.invalid/health" })).toBe("BLIND_REQUEST_BAD_ALIAS");
	expect(refusalCode({ alias: 7 })).toBe("BLIND_REQUEST_BAD_ALIAS");
	expect(refusalCode({ alias: null })).toBe("BLIND_REQUEST_BAD_ALIAS");
});

test("missing alias and non-object requests are refused with typed errors", () => {
	expect(refusalCode({})).toBe("BLIND_REQUEST_MISSING_ALIAS");
	expect(refusalCode({ url: "https://example.invalid" })).toBe("BLIND_REQUEST_UNKNOWN_FIELD");
	for (const value of [null, undefined, "service_health", 1, true, [], ["service_health"], () => "service_health"])
		expect(refusalCode(value)).toBe("BLIND_REQUEST_NOT_OBJECT");

	const symbolKey = Symbol("shell");
	const withSymbol = { alias: "service_health", [symbolKey]: true };
	expect(refusalCode(withSymbol)).toBe("BLIND_REQUEST_UNKNOWN_FIELD");

	class RequestLike {
		alias = "service_health";
	}
	expect(refusalCode(new RequestLike())).toBe("BLIND_REQUEST_NOT_OBJECT");

	try {
		parseBlindRequest({ alias: "service_restart" });
		throw new Error("expected refusal");
	} catch (error) {
		expect(error).toBeInstanceOf(BlindRequestError);
		expect((error as InstanceType<typeof BlindRequestError>).code).toBe("BLIND_REQUEST_UNKNOWN_ALIAS");
		expect((error as Error).message).toContain("service_restart");
		expect((error as Error).message).toContain("service_health");
	}
});
