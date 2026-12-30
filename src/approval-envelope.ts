import { createHash } from "node:crypto";

/**
 * APPROVALENV1 (ompkit-wbeoi.1): canonical approval envelope v1.
 *
 * An approval binds all twelve fields that identify the act, its target, the exact content, the
 * policy epoch, its expiry and who requested it. `fleet`, `toolOrigin` and `requesterTaskId` are
 * bound too (IntakeReviewE), so an approval granted for one requester, tool or fleet cannot be
 * replayed by another: each produces a different canonical digest.
 *
 * The wire form is strict: exactly the twelve fields plus `version`, all strings non-empty,
 * `version` strictly the number 1, `targetHostId` in its stable `host:<id>` form (a display name
 * such as "Studio" is refused), no unknown and no duplicate fields. The digest is SHA-256 over a
 * fixed domain string and RFC 8785-style canonical JSON (sorted keys, no whitespace).
 */

export const APPROVAL_ENVELOPE_VERSION = 1 as const;
export const APPROVAL_ENVELOPE_DIGEST_DOMAIN = "omp-kit/approval-envelope/v1";

export const APPROVAL_ENVELOPE_FIELDS = [
	"action",
	"targetHostId",
	"installSlotId",
	"expectedCurrentDigest",
	"artifactDigest",
	"manifestDigest",
	"policyEpoch",
	"approvalId",
	"expiresAt",
	"fleet",
	"toolOrigin",
	"requesterTaskId",
] as const;

export type ApprovalEnvelopeField = (typeof APPROVAL_ENVELOPE_FIELDS)[number];

export interface ApprovalEnvelope {
	version: typeof APPROVAL_ENVELOPE_VERSION;
	action: string;
	targetHostId: string;
	installSlotId: string;
	expectedCurrentDigest: string;
	artifactDigest: string;
	manifestDigest: string;
	policyEpoch: string;
	approvalId: string;
	expiresAt: string;
	fleet: string;
	toolOrigin: string;
	requesterTaskId: string;
}

export type ApprovalEnvelopeErrorCode =
	| "APPROVAL_ENVELOPE_INVALID_JSON"
	| "APPROVAL_ENVELOPE_DUPLICATE_FIELD"
	| "APPROVAL_ENVELOPE_NOT_OBJECT"
	| "APPROVAL_ENVELOPE_UNKNOWN_FIELD"
	| "APPROVAL_ENVELOPE_MISSING_FIELD"
	| "APPROVAL_ENVELOPE_BAD_VERSION"
	| "APPROVAL_ENVELOPE_BAD_FIELD_TYPE"
	| "APPROVAL_ENVELOPE_EMPTY_FIELD"
	| "APPROVAL_ENVELOPE_BAD_TARGET_HOST_ID"
	| "APPROVAL_ENVELOPE_UNSUPPORTED_VALUE";

export class ApprovalEnvelopeError extends Error {
	readonly code: ApprovalEnvelopeErrorCode;

	constructor(code: ApprovalEnvelopeErrorCode, message: string) {
		super(`${code}: ${message}`);
		this.name = "ApprovalEnvelopeError";
		this.code = code;
	}
}

const ENVELOPE_KEYS: readonly string[] = ["version", ...APPROVAL_ENVELOPE_FIELDS];
const ALLOWED_KEYS = new Set(ENVELOPE_KEYS);
/** Stable host identity only: `host:` plus an opaque lower-case id. Display names are refused. */
const TARGET_HOST_ID_PATTERN = /^host:[a-z0-9][a-z0-9._-]{0,127}$/;

function isWhitespace(ch: string | undefined): boolean {
	return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

/**
 * Strict JSON parser that remembers every object key it has already seen, so a duplicate field
 * (`{"action":"a","action":"b"}`) is refused instead of silently keeping the last value as
 * `JSON.parse` does. Numbers must be finite, matching RFC 8785.
 */
function parseStrictJson(text: string): unknown {
	let index = 0;

	const fail = (message: string, code: ApprovalEnvelopeErrorCode = "APPROVAL_ENVELOPE_INVALID_JSON"): never => {
		throw new ApprovalEnvelopeError(code, `${message} at offset ${index}`);
	};

	const skipWhitespace = (): void => {
		while (index < text.length && isWhitespace(text[index])) index += 1;
	};

	const parseString = (): string => {
		if (text[index] !== '"') return fail("expected string");
		const start = index;
		index += 1;
		while (index < text.length) {
			const ch = text[index];
			if (ch === "\\") {
				index += 2;
				continue;
			}
			if (ch === '"') {
				index += 1;
				const raw = text.slice(start, index);
				try {
					return JSON.parse(raw) as string;
				} catch {
					return fail("invalid string literal");
				}
			}
			index += 1;
		}
		return fail("unterminated string");
	};

	const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;
	const parseNumber = (): number => {
		const match = NUMBER_PATTERN.exec(text.slice(index));
		if (!match) return fail("invalid number");
		index += match[0].length;
		const value = Number(match[0]);
		if (!Number.isFinite(value)) return fail("non-finite number");
		return value;
	};

	const parseObject = (): Record<string, unknown> => {
		index += 1;
		const result: Record<string, unknown> = Object.create(null);
		skipWhitespace();
		if (text[index] === "}") {
			index += 1;
			return result;
		}
		for (;;) {
			skipWhitespace();
			if (text[index] !== '"') return fail("expected object key");
			const key = parseString();
			if (Object.prototype.hasOwnProperty.call(result, key)) {
				return fail(`duplicate field ${JSON.stringify(key)}`, "APPROVAL_ENVELOPE_DUPLICATE_FIELD");
			}
			skipWhitespace();
			if (text[index] !== ":") return fail("expected ':'");
			index += 1;
			result[key] = parseValue();
			skipWhitespace();
			const ch = text[index];
			if (ch === ",") {
				index += 1;
				skipWhitespace();
				if (text[index] === "}") return fail("trailing comma");
				continue;
			}
			if (ch === "}") {
				index += 1;
				return result;
			}
			return fail("expected ',' or '}'");
		}
	};

	const parseArray = (): unknown[] => {
		index += 1;
		const result: unknown[] = [];
		skipWhitespace();
		if (text[index] === "]") {
			index += 1;
			return result;
		}
		for (;;) {
			result.push(parseValue());
			skipWhitespace();
			const ch = text[index];
			if (ch === ",") {
				index += 1;
				skipWhitespace();
				if (text[index] === "]") return fail("trailing comma");
				continue;
			}
			if (ch === "]") {
				index += 1;
				return result;
			}
			return fail("expected ',' or ']'");
		}
	};

	const parseValue = (): unknown => {
		skipWhitespace();
		const ch = text[index];
		if (ch === undefined) return fail("unexpected end of input");
		if (ch === "{") return parseObject();
		if (ch === "[") return parseArray();
		if (ch === '"') return parseString();
		if (ch === "t" && text.startsWith("true", index)) {
			index += 4;
			return true;
		}
		if (ch === "f" && text.startsWith("false", index)) {
			index += 5;
			return false;
		}
		if (ch === "n" && text.startsWith("null", index)) {
			index += 4;
			return null;
		}
		if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
		return fail(`unexpected character ${JSON.stringify(ch)}`);
	};

	const value = parseValue();
	skipWhitespace();
	if (index !== text.length) return fail("trailing content");
	return value;
}

/**
 * RFC 8785-style canonical JSON: object keys sorted by UTF-16 code units (JavaScript's default
 * string order), no whitespace, ECMAScript number serialization, and only JSON values accepted.
 */
export function canonicalJson(value: unknown): string {
	if (value === null) return "null";
	switch (typeof value) {
		case "boolean":
			return value ? "true" : "false";
		case "number":
			if (!Number.isFinite(value)) {
				throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_UNSUPPORTED_VALUE", "canonical JSON refuses non-finite numbers");
			}
			return JSON.stringify(value);
		case "string":
			return JSON.stringify(value);
		case "object": {
			if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(",")}]`;
			const proto = Object.getPrototypeOf(value);
			if (proto !== Object.prototype && proto !== null) {
				throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_UNSUPPORTED_VALUE", "canonical JSON accepts plain objects only");
			}
			const record = value as Record<string, unknown>;
			const keys = Object.keys(record).sort();
			return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
		}
		default:
			throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_UNSUPPORTED_VALUE", `canonical JSON refuses values of type ${typeof value}`);
	}
}

function asEnvelope(input: unknown): ApprovalEnvelope {
	return typeof input === "string" ? parseApprovalEnvelope(input) : validateApprovalEnvelope(input);
}

/** Validates a parsed envelope object, refusing missing fields, unknown fields and bad types. */
export function validateApprovalEnvelope(input: unknown): ApprovalEnvelope {
	if (input === null || typeof input !== "object" || Array.isArray(input)) {
		throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_NOT_OBJECT", "envelope must be a JSON object");
	}
	const record = input as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!ALLOWED_KEYS.has(key)) {
			throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_UNKNOWN_FIELD", `unknown field ${JSON.stringify(key)}`);
		}
	}
	for (const key of ENVELOPE_KEYS) {
		if (!Object.prototype.hasOwnProperty.call(record, key)) {
			throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_MISSING_FIELD", `missing field ${JSON.stringify(key)}`);
		}
	}
	if (record.version !== APPROVAL_ENVELOPE_VERSION) {
		throw new ApprovalEnvelopeError(
			"APPROVAL_ENVELOPE_BAD_VERSION",
			`version must be ${APPROVAL_ENVELOPE_VERSION}, got ${JSON.stringify(record.version)}`,
		);
	}
	const validated: Record<string, unknown> = { version: APPROVAL_ENVELOPE_VERSION };
	for (const field of APPROVAL_ENVELOPE_FIELDS) {
		const value = record[field];
		if (typeof value !== "string") {
			throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_BAD_FIELD_TYPE", `field ${JSON.stringify(field)} must be a string`);
		}
		if (value.trim().length === 0) {
			throw new ApprovalEnvelopeError("APPROVAL_ENVELOPE_EMPTY_FIELD", `field ${JSON.stringify(field)} must not be empty`);
		}
		if (field === "targetHostId" && !TARGET_HOST_ID_PATTERN.test(value)) {
			throw new ApprovalEnvelopeError(
				"APPROVAL_ENVELOPE_BAD_TARGET_HOST_ID",
				`targetHostId ${JSON.stringify(value)} must be a stable host id (host:<id>), not a display name`,
			);
		}
		validated[field] = value;
	}
	return validated as unknown as ApprovalEnvelope;
}

/**
 * Strict typed parse. A string is parsed as JSON with duplicate-key detection; any other value is
 * validated as an already-parsed object. Missing/unknown/duplicate fields and wrong types or
 * version are refused with an ApprovalEnvelopeError naming the code.
 */
export function parseApprovalEnvelope(input: unknown): ApprovalEnvelope {
	const value = typeof input === "string" ? parseStrictJson(input) : input;
	return validateApprovalEnvelope(value);
}

/** Canonical JSON bytes of a validated envelope: sorted keys, no whitespace. */
export function canonicalApprovalEnvelope(input: unknown): string {
	return canonicalJson(asEnvelope(input));
}

/**
 * Domain-separated SHA-256 digest of the canonical envelope: lowercase hex over the fixed domain
 * string, a newline separator, and the canonical JSON bytes.
 */
export function approvalEnvelopeDigest(input: unknown): string {
	const canonical = canonicalApprovalEnvelope(input);
	return createHash("sha256")
		.update(APPROVAL_ENVELOPE_DIGEST_DOMAIN, "utf8")
		.update("\n", "utf8")
		.update(canonical, "utf8")
		.digest("hex");
}
