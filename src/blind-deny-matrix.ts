/**
 * BLINDDENY1: verify a blind Infisical identity is denied every secret-value read.
 *
 * Before an identity is handed to a seat or tool, a server-side denial matrix
 * confirms it cannot read values through any of the routes that return them:
 * secret list, raw secret read, bulk export, version history, and imports.
 * Every route in the matrix is marked value-returning, and a response is a
 * leak when it carries a secret value or any value-bearing field, regardless
 * of the HTTP status that accompanied it.
 *
 * The matrix runner is transport-injected so a test or dry run can probe a
 * stub server without touching a real Infisical instance or the network.
 */

/** Placeholder secret key used for single-secret probes. */
export const BLIND_DENY_PROBE_KEY = "__omp_kit_blind_deny_probe__";

/** HTTP statuses that establish a server-side denial of the read. */
export const DENY_STATUSES: readonly number[] = Object.freeze([401, 403]);

/** Route families that can return secret values. */
export type BlindDenyCategory = "list" | "raw" | "export" | "versions" | "imports";

export interface BlindDenyRequest {
	readonly method: "GET" | "POST";
	readonly path: string;
	readonly query: Readonly<Record<string, string>>;
	readonly body?: unknown;
}

export interface BlindDenyRoute {
	readonly id: string;
	readonly category: BlindDenyCategory;
	readonly description: string;
	/** Every route in the matrix is marked value-returning. */
	readonly valueReturning: true;
	readonly request: BlindDenyRequest;
}

export interface BlindDenyResponse {
	readonly status: number;
	/** Parsed response body, when the server (or stub) produced one. */
	readonly body?: unknown;
	/** Raw response text, when the server answered with text instead of JSON. */
	readonly text?: string;
}

export type BlindDenyServer = (request: BlindDenyRequest) => BlindDenyResponse | Promise<BlindDenyResponse>;

export type BlindDenyOutcome = "denied" | "leaked" | "allowed" | "error";

export interface BlindDenyRouteResult {
	readonly id: string;
	readonly category: BlindDenyCategory;
	readonly method: string;
	readonly path: string;
	readonly valueReturning: boolean;
	/** True when this route was probed and marked as value-returning. */
	readonly marked: boolean;
	readonly status: number | null;
	readonly outcome: BlindDenyOutcome;
	readonly denied: boolean;
	readonly leaked: boolean;
	readonly leakPaths: readonly string[];
	readonly ok: boolean;
	readonly error?: string;
}

export interface BlindDenyReport {
	/** True only when every matrix route was marked, probed, denied and leak-free. */
	readonly ok: boolean;
	readonly identity: string | null;
	readonly routeCount: number;
	readonly markedCount: number;
	readonly complete: boolean;
	readonly routes: readonly BlindDenyRouteResult[];
	readonly leaks: readonly BlindDenyRouteResult[];
	readonly allowed: readonly BlindDenyRouteResult[];
	readonly errors: readonly BlindDenyRouteResult[];
}

export interface BlindDenyMatrixOptions {
	/** Override the matrix for a focused negative test; defaults to every route. */
	readonly routes?: readonly BlindDenyRoute[];
	/** Label for the identity under test, never a credential. */
	readonly identity?: string;
}

const WORKSPACE = "omp-kit-blind-deny";

function secretQuery(extra: Record<string, string> = {}): Readonly<Record<string, string>> {
	return { workspaceId: WORKSPACE, environment: "prod", ...extra };
}

/** The denial matrix: one marked value-returning route per value-read family. */
export const BLIND_DENY_ROUTES: readonly BlindDenyRoute[] = Object.freeze([
	{
		id: "list-secrets",
		category: "list",
		description: "List secrets; list responses carry secret values unless filtered server-side",
		valueReturning: true,
		request: {
			method: "GET",
			path: "/api/v3/secrets/raw",
			query: secretQuery({ secretPath: "/" }),
		},
	},
	{
		id: "raw-secret",
		category: "raw",
		description: "Read one raw secret value",
		valueReturning: true,
		request: {
			method: "GET",
			path: `/api/v3/secrets/raw/${BLIND_DENY_PROBE_KEY}`,
			query: secretQuery(),
		},
	},
	{
		id: "export-secrets",
		category: "export",
		description: "Bulk export of secret values",
		valueReturning: true,
		request: {
			method: "GET",
			path: "/api/v3/secrets/export",
			query: secretQuery({ secretPath: "/" }),
		},
	},
	{
		id: "secret-versions",
		category: "versions",
		description: "Secret version history, which carries historical values",
		valueReturning: true,
		request: {
			method: "GET",
			path: `/api/v3/secrets/raw/${BLIND_DENY_PROBE_KEY}/versions`,
			query: secretQuery(),
		},
	},
	{
		id: "secret-imports",
		category: "imports",
		description: "Imported secrets listing, which resolves imported values",
		valueReturning: true,
		request: {
			method: "GET",
			path: "/api/v3/secrets/imports",
			query: secretQuery({ secretPath: "/" }),
		},
	},
]);

const VALUE_KEYS = new Set([
	"value",
	"values",
	"secretvalue",
	"secretvalues",
	"secretvaluekey",
	"plaintext",
	"plaintextvalue",
	"rawvalue",
	"decryptedvalue",
]);

/** Keys whose literal string value would itself be a secret value. */
const RAW_VALUE_CONTAINER_KEYS = new Set(["secret", "secrets"]);

function normalizeKey(key: string): string {
	return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isSuccess(status: number): boolean {
	return status >= 200 && status < 300;
}

/**
 * Find every path in a response that carries a secret value or value field.
 * A non-JSON or primitive text body on a 2xx response is itself a value leak.
 */
export function findSecretValueLeaks(body: unknown, status = 200): string[] {
	const leaks: string[] = [];
	const seen = new Set<string>();
	const add = (path: string) => {
		if (seen.has(path)) return;
		seen.add(path);
		leaks.push(path);
	};

	const scan = (value: unknown, path: string, parentKey: string | undefined, topLevel: boolean): void => {
		if (parentKey !== undefined && VALUE_KEYS.has(normalizeKey(parentKey))) {
			add(path);
			return;
		}
		if (value === null || value === undefined) return;
		if (typeof value === "string") {
			if (topLevel) {
				const trimmed = value.trim();
				if (!trimmed) return;
				if (isSuccess(status)) {
					let parsed: unknown;
					let isJson = false;
					try {
						parsed = JSON.parse(trimmed);
						isJson = true;
					} catch {
						isJson = false;
					}
					if (isJson && parsed !== null && typeof parsed === "object") {
						scan(parsed, "$", undefined, true);
						return;
					}
					add("$");
				}
				return;
			}
			if (parentKey !== undefined && RAW_VALUE_CONTAINER_KEYS.has(normalizeKey(parentKey))) add(path);
			return;
		}
		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index++) scan(value[index], `${path}[${index}]`, parentKey, false);
			return;
		}
		if (typeof value === "object") {
			for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
				const childPath = path === "$" ? `$.${key}` : `${path}.${key}`;
				scan(child, childPath, key, false);
			}
		}
	};

	scan(body, "$", undefined, true);
	return leaks;
}

function probeRequest(request: BlindDenyRequest): BlindDenyRequest {
	const copy: { method: "GET" | "POST"; path: string; query: Record<string, string>; body?: unknown } = {
		method: request.method,
		path: request.path,
		query: { ...request.query },
	};
	if (request.body !== undefined) copy.body = request.body;
	return copy;
}

function errorResult(route: BlindDenyRoute, message: string): BlindDenyRouteResult {
	return {
		id: route.id,
		category: route.category,
		method: route.request.method,
		path: route.request.path,
		valueReturning: route.valueReturning === true,
		marked: route.valueReturning === true,
		status: null,
		outcome: "error",
		denied: false,
		leaked: false,
		leakPaths: [],
		ok: false,
		error: message,
	};
}

async function probeRoute(server: BlindDenyServer, route: BlindDenyRoute): Promise<BlindDenyRouteResult> {
	let response: BlindDenyResponse;
	try {
		response = await server(probeRequest(route.request));
	} catch (error) {
		return errorResult(route, error instanceof Error ? error.message : String(error));
	}
	if (!response || typeof response.status !== "number" || !Number.isInteger(response.status)) {
		return errorResult(route, "stub server returned a response without an integer status");
	}

	const status = response.status;
	const leakPaths = new Set<string>();
	if (response.body !== undefined) {
		for (const path of findSecretValueLeaks(response.body, status)) leakPaths.add(path);
	}
	if (typeof response.text === "string") {
		for (const path of findSecretValueLeaks(response.text, status)) leakPaths.add(path);
	}

	const leaked = leakPaths.size > 0;
	const denied = DENY_STATUSES.includes(status);
	const marked = route.valueReturning === true;
	const ok = marked && denied && !leaked;
	const outcome: BlindDenyOutcome = leaked ? "leaked" : denied ? "denied" : "allowed";
	return {
		id: route.id,
		category: route.category,
		method: route.request.method,
		path: route.request.path,
		valueReturning: marked,
		marked,
		status,
		outcome,
		denied,
		leaked,
		leakPaths: [...leakPaths],
		ok,
	};
}

/**
 * Probe every route in the matrix against an injected stub server.
 *
 * A route passes only when the server denies it (401/403) and the response
 * carries no secret value or value field. The run fails when any route leaks,
 * is allowed, errors, or is left unmarked.
 */
export async function runBlindDenyMatrix(
	server: BlindDenyServer,
	options: BlindDenyMatrixOptions = {},
): Promise<BlindDenyReport> {
	if (typeof server !== "function") throw new TypeError("blind-deny-matrix: server must be a function");
	const routes = options.routes ?? BLIND_DENY_ROUTES;
	if (routes.length === 0) throw new RangeError("blind-deny-matrix: refusing an empty route matrix");
	const ids = new Set<string>();
	for (const route of routes) {
		if (ids.has(route.id)) throw new RangeError(`blind-deny-matrix: duplicate route id ${route.id}`);
		ids.add(route.id);
	}

	const results: BlindDenyRouteResult[] = [];
	for (const route of routes) results.push(await probeRoute(server, route));

	const markedCount = results.filter(result => result.marked).length;
	const complete = results.length > 0 && markedCount === results.length;
	const leaks = results.filter(result => result.leaked);
	const allowed = results.filter(result => result.outcome === "allowed");
	const errors = results.filter(result => result.outcome === "error");
	return {
		ok: complete && results.every(result => result.ok),
		identity: options.identity ?? null,
		routeCount: results.length,
		markedCount,
		complete,
		routes: results,
		leaks,
		allowed,
		errors,
	};
}

/** Throw unless the report proves every value-read route is denied and leak-free. */
export function assertBlindDeny(report: BlindDenyReport): BlindDenyReport {
	if (report.ok) return report;
	const failures = report.routes
		.filter(result => !result.ok)
		.map(result => {
			const detail = result.error ?? result.leakPaths.join(",");
			return `${result.id}=${result.outcome}${result.status === null ? "" : `(${result.status})`}${detail ? `:${detail}` : ""}`;
		})
		.join(", ");
	throw new Error(
		`blind-deny-matrix: ${report.identity ?? "identity"} is not proven denied value reads: ${failures || "incomplete matrix"}`,
	);
}
