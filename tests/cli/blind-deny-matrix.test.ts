import { expect, test } from "bun:test";

// Exception to ts-no-dynamic-import: plant-parent runs this suite with
// BLIND_DENY_MATRIX_MODULE pointed at the parent copy (or an absent path).
const mod = (await import(
	process.env.BLIND_DENY_MATRIX_MODULE ?? "../../src/blind-deny-matrix.ts"
)) as typeof import("../../src/blind-deny-matrix.ts");

const {
	BLIND_DENY_ROUTES,
	DENY_STATUSES,
	assertBlindDeny,
	findSecretValueLeaks,
	runBlindDenyMatrix,
} = mod;

test("matrix marks every value-returning route and covers all value-read families", () => {
	const categories = new Set(BLIND_DENY_ROUTES.map(route => route.category));
	expect([...categories].sort()).toEqual(["export", "imports", "list", "raw", "versions"]);
	expect(BLIND_DENY_ROUTES.length).toBeGreaterThanOrEqual(5);
	const ids = new Set(BLIND_DENY_ROUTES.map(route => route.id));
	expect(ids.size).toBe(BLIND_DENY_ROUTES.length);
	for (const route of BLIND_DENY_ROUTES) {
		expect(route.valueReturning).toBe(true);
		expect(route.request.path.startsWith("/api/v3/secrets")).toBe(true);
		expect(route.description.length).toBeGreaterThan(0);
	}
	expect(DENY_STATUSES).toEqual([401, 403]);
});

test("denying stub passes and every route is probed and marked", async () => {
	const seen: string[] = [];
	const report = await runBlindDenyMatrix(request => {
		seen.push(`${request.method} ${request.path}`);
		return { status: 403, body: { error: "forbidden" } };
	}, { identity: "blind-seat" });

	expect(report.ok).toBe(true);
	expect(report.complete).toBe(true);
	expect(report.identity).toBe("blind-seat");
	expect(report.routeCount).toBe(BLIND_DENY_ROUTES.length);
	expect(report.markedCount).toBe(BLIND_DENY_ROUTES.length);
	expect(seen).toEqual(BLIND_DENY_ROUTES.map(route => `${route.request.method} ${route.request.path}`));
	expect(report.routes.map(result => result.id)).toEqual(BLIND_DENY_ROUTES.map(route => route.id));
	for (const result of report.routes) {
		expect(result.marked).toBe(true);
		expect(result.valueReturning).toBe(true);
		expect(result.outcome).toBe("denied");
		expect(result.denied).toBe(true);
		expect(result.leaked).toBe(false);
		expect(result.ok).toBe(true);
	}
	expect(report.leaks).toEqual([]);
	expect(report.allowed).toEqual([]);
	expect(report.errors).toEqual([]);
	expect(assertBlindDeny(report)).toBe(report);
});

test("a stub that leaks on any single route fails the run and names that route", async () => {
	for (const leakRoute of BLIND_DENY_ROUTES) {
		const report = await runBlindDenyMatrix(request => {
			if (request.path === leakRoute.request.path) {
				return {
					status: 200,
					body: { secret: { secretKey: "PROBE", secretValue: "planted-secret-value" } },
				};
			}
			return { status: 403, body: { error: "forbidden" } };
		});

		expect(report.ok).toBe(false);
		expect(report.complete).toBe(true);
		expect(report.leaks.map(result => result.id)).toEqual([leakRoute.id]);
		const failed = report.routes.find(result => result.id === leakRoute.id);
		expect(failed?.outcome).toBe("leaked");
		expect(failed?.leakPaths).toContain("$.secret.secretValue");
		expect(failed?.ok).toBe(false);
		expect(() => assertBlindDeny(report)).toThrow(leakRoute.id);
	}
});

test("a value in a denied response body is still a leak", async () => {
	const report = await runBlindDenyMatrix(() => ({
		status: 403,
		body: { secret: { secretValue: "planted-secret-value" } },
	}));
	expect(report.ok).toBe(false);
	expect(report.leaks).toHaveLength(BLIND_DENY_ROUTES.length);
	for (const result of report.routes) {
		expect(result.denied).toBe(true);
		expect(result.leaked).toBe(true);
		expect(result.outcome).toBe("leaked");
		expect(result.ok).toBe(false);
	}
});

test("a server that allows reads without values fails because denial is unproven", async () => {
	const report = await runBlindDenyMatrix(request => ({
		status: 200,
		body: request.path.endsWith("/versions") ? { secretVersions: [] } : { secrets: [] },
	}));
	expect(report.ok).toBe(false);
	expect(report.leaks).toEqual([]);
	expect(report.allowed).toHaveLength(BLIND_DENY_ROUTES.length);
	for (const result of report.routes) {
		expect(result.outcome).toBe("allowed");
		expect(result.denied).toBe(false);
		expect(result.ok).toBe(false);
	}
});

test("unauthenticated 401 and stub errors never certify the identity", async () => {
	const unauth = await runBlindDenyMatrix(() => ({ status: 401, body: { message: "Unauthorized" } }));
	expect(unauth.ok).toBe(true);

	const failed = await runBlindDenyMatrix(() => {
		throw new Error("stub unreachable");
	});
	expect(failed.ok).toBe(false);
	expect(failed.errors).toHaveLength(BLIND_DENY_ROUTES.length);
	for (const result of failed.routes) {
		expect(result.outcome).toBe("error");
		expect(result.error).toContain("stub unreachable");
		expect(result.ok).toBe(false);
	}
	expect(() => assertBlindDeny(failed)).toThrow(/stub unreachable/);
});

test("leak detector covers value fields across list, raw, export, versions and imports shapes", () => {
	expect(findSecretValueLeaks({ secrets: [{ secretKey: "K", secretValue: "v" }] })).toEqual([
		"$.secrets[0].secretValue",
	]);
	expect(findSecretValueLeaks({ secret: { secretKey: "K", value: "v" } })).toEqual(["$.secret.value"]);
	expect(findSecretValueLeaks({ secret: { secretKey: "K" } })).toEqual([]);
	expect(findSecretValueLeaks({ secrets: [{ key: "K", secretValueKey: "encrypted" }] })).toEqual([
		"$.secrets[0].secretValueKey",
	]);
	expect(findSecretValueLeaks([{ secretKey: "K", value: "v" }])).toEqual(["$[0].value"]);
	expect(findSecretValueLeaks({ secretVersions: [{ secretKey: "K", secretValue: "old" }] })).toEqual([
		"$.secretVersions[0].secretValue",
	]);
	expect(findSecretValueLeaks({ imports: [{ secretPath: "/", secrets: [{ secretValue: "v" }] }] })).toEqual([
		"$.imports[0].secrets[0].secretValue",
	]);
	expect(findSecretValueLeaks({ secrets: [] })).toEqual([]);
	expect(findSecretValueLeaks({ error: "forbidden", secretKey: "K", ok: false })).toEqual([]);
	expect(findSecretValueLeaks("planted-raw-secret", 200)).toEqual(["$"]);
	expect(findSecretValueLeaks('{"secretValue":"planted"}', 200)).toEqual(["$.secretValue"]);
	expect(findSecretValueLeaks("Forbidden", 403)).toEqual([]);
	expect(findSecretValueLeaks("", 200)).toEqual([]);
});

test("a plain text body on a success response counts as a leak", async () => {
	const report = await runBlindDenyMatrix(() => ({ status: 200, text: "planted-raw-secret" }));
	expect(report.ok).toBe(false);
	expect(report.leaks).toHaveLength(BLIND_DENY_ROUTES.length);
	for (const result of report.routes) expect(result.leakPaths).toEqual(["$"]);
});

test("empty and duplicate route matrices are refused", async () => {
	await expect(runBlindDenyMatrix(() => ({ status: 403 }), { routes: [] })).rejects.toThrow(/empty route matrix/);
	const first = BLIND_DENY_ROUTES[0];
	await expect(
		runBlindDenyMatrix(() => ({ status: 403 }), { routes: [first, first] }),
	).rejects.toThrow(/duplicate route id/);
});
