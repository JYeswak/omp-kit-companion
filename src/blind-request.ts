/**
 * BLINDREQ1 (ompkit-wbeoi.11): the only request a blind seat may send the broker.
 *
 * `cf-secret NAME` let the caller pick an arbitrary argument and shape the
 * invocation. This schema replaces that with a single allowlisted alias. A
 * request names an intent only: it never carries a URL, target, HTTP method,
 * header, argv template, environment or shell flag. Adapters own those details.
 */

/** Request schema version carried by the frozen schema description. */
export const BLIND_REQUEST_VERSION = 1 as const;

/** The complete set of aliases a broker request may name. */
export const BLIND_REQUEST_ALLOWLIST = Object.freeze(["service_health"] as const);

/** A broker request alias admitted by {@link BLIND_REQUEST_ALLOWLIST}. */
export type BlindRequestAlias = (typeof BLIND_REQUEST_ALLOWLIST)[number];

/** The only field a broker request may carry. */
export const BLIND_REQUEST_FIELDS = Object.freeze(["alias"] as const);

/** A field admitted in a broker request. */
export type BlindRequestField = (typeof BLIND_REQUEST_FIELDS)[number];

/** A validated broker request. Adapters supply target, method and headers. */
export interface BlindRequest {
	readonly alias: BlindRequestAlias;
}

/** Frozen description of the request schema. */
export interface BlindRequestSchema {
	readonly version: typeof BLIND_REQUEST_VERSION;
	readonly fields: readonly BlindRequestField[];
	readonly aliases: readonly BlindRequestAlias[];
}

/** Machine-readable schema shared by parser callers and tests. */
export const BLIND_REQUEST_SCHEMA: BlindRequestSchema = Object.freeze({
	version: BLIND_REQUEST_VERSION,
	fields: BLIND_REQUEST_FIELDS,
	aliases: BLIND_REQUEST_ALLOWLIST,
});

export type BlindRequestErrorCode =
	| "BLIND_REQUEST_NOT_OBJECT"
	| "BLIND_REQUEST_UNKNOWN_FIELD"
	| "BLIND_REQUEST_MISSING_ALIAS"
	| "BLIND_REQUEST_BAD_ALIAS"
	| "BLIND_REQUEST_UNKNOWN_ALIAS";

/** Refusal raised by {@link parseBlindRequest}; `code` is stable for callers. */
export class BlindRequestError extends Error {
	readonly code: BlindRequestErrorCode;

	constructor(code: BlindRequestErrorCode, message: string) {
		super(message);
		this.name = "BlindRequestError";
		this.code = code;
	}
}

const ALIAS_PATTERN = /^[a-z][a-z0-9_]*$/;
const ALLOWED_FIELDS: ReadonlySet<string> = new Set(BLIND_REQUEST_FIELDS);
const ALLOWED_ALIASES: ReadonlySet<string> = new Set(BLIND_REQUEST_ALLOWLIST);

/** True when `value` is an allowlisted broker request alias. */
export function isAllowedBlindRequestAlias(value: unknown): value is BlindRequestAlias {
	return typeof value === "string" && ALLOWED_ALIASES.has(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function fail(code: BlindRequestErrorCode, message: string): never {
	throw new BlindRequestError(code, message);
}

/**
 * Validate an untrusted value as a broker request.
 *
 * Only a plain object naming one allowlisted `alias` is accepted. Every other
 * own key — including `url`, `target`, `method`, `headers`, `argv`, `env`,
 * `shell` and `flags` — is refused rather than ignored, and the alias must be
 * the exact allowlisted token, never a URL, command line or unknown name.
 */
export function parseBlindRequest(input: unknown): BlindRequest {
	if (!isPlainObject(input))
		fail("BLIND_REQUEST_NOT_OBJECT", "blind request must be a plain object");

	const ownNames = Object.getOwnPropertyNames(input);
	if (Object.getOwnPropertySymbols(input).length > 0)
		fail("BLIND_REQUEST_UNKNOWN_FIELD", "blind request refuses symbol fields");

	for (const key of ownNames) {
		if (!ALLOWED_FIELDS.has(key))
			fail(
				"BLIND_REQUEST_UNKNOWN_FIELD",
				`blind request field ${JSON.stringify(key)} is not allowed; adapters own target, method, headers and arguments`,
			);
	}

	if (!Object.hasOwn(input, "alias"))
		fail("BLIND_REQUEST_MISSING_ALIAS", "blind request requires an alias");

	const alias: unknown = input.alias;
	if (typeof alias !== "string" || !ALIAS_PATTERN.test(alias))
		fail(
			"BLIND_REQUEST_BAD_ALIAS",
			`blind request alias must be a lowercase identifier, got ${JSON.stringify(alias)}`,
		);

	if (!isAllowedBlindRequestAlias(alias))
		fail(
			"BLIND_REQUEST_UNKNOWN_ALIAS",
			`blind request alias ${JSON.stringify(alias)} is not allowlisted; allowed: ${BLIND_REQUEST_ALLOWLIST.join(", ")}`,
		);

	return Object.freeze({ alias });
}
