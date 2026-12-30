// APPROVALENV1 (ompkit-wbeoi.1): canonical approval envelope v1 binds all twelve fields.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";

interface Envelope {
	version: number;
	[key: string]: string | number;
}

interface EnvelopeModule {
	APPROVAL_ENVELOPE_VERSION: 1;
	APPROVAL_ENVELOPE_FIELDS: readonly string[];
	APPROVAL_ENVELOPE_DIGEST_DOMAIN: string;
	parseApprovalEnvelope(input: unknown): Envelope;
	validateApprovalEnvelope(input: unknown): Envelope;
	canonicalJson(value: unknown): string;
	canonicalApprovalEnvelope(input: unknown): string;
	approvalEnvelopeDigest(input: unknown): string;
}

// plant-parent.sh points APPROVAL_ENVELOPE_MODULE at the parent copy; a static import cannot.
const envelopeModule = (await import(process.env.APPROVAL_ENVELOPE_MODULE ?? "../../src/approval-envelope.ts")) as EnvelopeModule;

const REQUIRED_FIELDS = [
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

const base = (): Envelope => ({
	version: 1,
	action: "install-slot",
	targetHostId: "host:studio-01",
	installSlotId: "slot:test-01",
	expectedCurrentDigest: "a".repeat(64),
	artifactDigest: "b".repeat(64),
	manifestDigest: "c".repeat(64),
	policyEpoch: "epoch-42",
	approvalId: "approval-0001",
	expiresAt: "2027-01-01T00:00:00Z",
	fleet: "rose",
	toolOrigin: "omp-kit",
	requesterTaskId: "task-0001",
});

function errorCode(fn: () => unknown): string | undefined {
	try {
		fn();
		return undefined;
	} catch (error) {
		return (error as { code?: string }).code;
	}
}

test("identical envelopes digest identically; canonical bytes are sorted and compact", () => {
	const first = base();
	const second = base();
	expect(envelopeModule.approvalEnvelopeDigest(first)).toBe(envelopeModule.approvalEnvelopeDigest(second));
	expect(envelopeModule.approvalEnvelopeDigest(first)).toMatch(/^[0-9a-f]{64}$/);

	const canonical = envelopeModule.canonicalApprovalEnvelope(first);
	expect(canonical).not.toMatch(/\s/);
	const keys = [...Object.keys(first)].sort();
	expect(canonical).toBe(envelopeModule.canonicalJson(first));
	expect(canonical).toBe(`{${keys.map(key => `${JSON.stringify(key)}:${JSON.stringify(first[key])}`).join(",")}}`);
	expect(canonical.indexOf('"action"')).toBeLessThan(canonical.indexOf('"version"'));
});

test("reordered keys parse equal and digest identically, from objects and from JSON text", () => {
	const forward = base();
	const reversed = Object.fromEntries(Object.entries(forward).reverse()) as Envelope;
	expect(envelopeModule.parseApprovalEnvelope(reversed)).toEqual(envelopeModule.parseApprovalEnvelope(forward));
	expect(envelopeModule.approvalEnvelopeDigest(reversed)).toBe(envelopeModule.approvalEnvelopeDigest(forward));

	const pretty = JSON.stringify(forward, null, 2);
	const reorderedText = JSON.stringify(reversed);
	expect(envelopeModule.parseApprovalEnvelope(pretty)).toEqual(forward);
	expect(envelopeModule.approvalEnvelopeDigest(reorderedText)).toBe(envelopeModule.approvalEnvelopeDigest(forward));
});

test("changing any one of the twelve fields changes the digest", () => {
	expect(envelopeModule.APPROVAL_ENVELOPE_FIELDS).toEqual([...REQUIRED_FIELDS]);
	const original = envelopeModule.approvalEnvelopeDigest(base());
	const seen = new Set([original]);
	for (const field of REQUIRED_FIELDS) {
		const changed = base();
		changed[field] = field === "targetHostId" ? "host:studio-02" : `${changed[field]}-changed`;
		expect(envelopeModule.parseApprovalEnvelope(changed)[field]).toBe(changed[field]);
		const digest = envelopeModule.approvalEnvelopeDigest(changed);
		expect(digest, field).not.toBe(original);
		expect(seen.has(digest), field).toBe(false);
		seen.add(digest);
	}
	expect(seen.size).toBe(REQUIRED_FIELDS.length + 1);
	// The IntakeReviewE fields are bound: cross-fleet, cross-tool and cross-requester differ.
	for (const field of ["fleet", "toolOrigin", "requesterTaskId"]) {
		const changed = base();
		changed[field] = `other-${field}`;
		expect(envelopeModule.approvalEnvelopeDigest(changed), field).not.toBe(original);
	}
});

test("unknown, missing, duplicate and wrong-version fields are refused", () => {
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), extra: "x" }))).toBe("APPROVAL_ENVELOPE_UNKNOWN_FIELD");
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), targetDisplayName: "Studio" }))).toBe("APPROVAL_ENVELOPE_UNKNOWN_FIELD");

	for (const key of ["version", ...REQUIRED_FIELDS]) {
		const missing = base();
		delete missing[key];
		expect(errorCode(() => envelopeModule.parseApprovalEnvelope(missing)), key).toBe("APPROVAL_ENVELOPE_MISSING_FIELD");
	}

	expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), version: 2 }))).toBe("APPROVAL_ENVELOPE_BAD_VERSION");
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), version: "1" }))).toBe("APPROVAL_ENVELOPE_BAD_VERSION");

	const text = JSON.stringify(base());
	const duplicateField = text.replace('"action":', '"action":"duplicate","action":');
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope(duplicateField))).toBe("APPROVAL_ENVELOPE_DUPLICATE_FIELD");
	const duplicateVersion = text.replace('"version":1', '"version":1,"version":1');
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope(duplicateVersion))).toBe("APPROVAL_ENVELOPE_DUPLICATE_FIELD");
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope('{"version":1,"version":1}'))).toBe("APPROVAL_ENVELOPE_DUPLICATE_FIELD");

	expect(errorCode(() => envelopeModule.parseApprovalEnvelope("{not json"))).toBe("APPROVAL_ENVELOPE_INVALID_JSON");
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope("[]"))).toBe("APPROVAL_ENVELOPE_NOT_OBJECT");
	expect(errorCode(() => envelopeModule.parseApprovalEnvelope(null))).toBe("APPROVAL_ENVELOPE_NOT_OBJECT");
});

test("non-string and empty fields are refused", () => {
	for (const field of REQUIRED_FIELDS) {
		expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), [field]: 7 })), field).toBe("APPROVAL_ENVELOPE_BAD_FIELD_TYPE");
		expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), [field]: "" })), field).toBe("APPROVAL_ENVELOPE_EMPTY_FIELD");
		expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), [field]: "   " })), field).toBe("APPROVAL_ENVELOPE_EMPTY_FIELD");
	}
});

test("display-name-only targets are refused; stable host ids are accepted", () => {
	for (const displayName of ["Studio", "Studio MacBook Pro", "studio", "host:Studio", "host:", "host:-bad"]) {
		expect(errorCode(() => envelopeModule.parseApprovalEnvelope({ ...base(), targetHostId: displayName })), displayName).toBe(
			"APPROVAL_ENVELOPE_BAD_TARGET_HOST_ID",
		);
		expect(errorCode(() => envelopeModule.approvalEnvelopeDigest({ ...base(), targetHostId: displayName })), displayName).toBe(
			"APPROVAL_ENVELOPE_BAD_TARGET_HOST_ID",
		);
	}
	for (const stableId of ["host:studio-01", "host:a", "host:node.01_x"]) {
		expect(envelopeModule.parseApprovalEnvelope({ ...base(), targetHostId: stableId }).targetHostId).toBe(stableId);
	}
});

test("digest is domain-separated from plain SHA-256 of canonical bytes and round-trips through canonical text", () => {
	const envelope = base();
	const canonical = envelopeModule.canonicalApprovalEnvelope(envelope);
	const digest = envelopeModule.approvalEnvelopeDigest(envelope);
	const plain = createHash("sha256").update(canonical, "utf8").digest("hex");
	expect(digest).not.toBe(plain);
	const expected = createHash("sha256")
		.update(envelopeModule.APPROVAL_ENVELOPE_DIGEST_DOMAIN, "utf8")
		.update("\n", "utf8")
		.update(canonical, "utf8")
		.digest("hex");
	expect(digest).toBe(expected);
	expect(envelopeModule.parseApprovalEnvelope(canonical)).toEqual(envelopeModule.parseApprovalEnvelope(envelope));
	expect(envelopeModule.approvalEnvelopeDigest(canonical)).toBe(digest);
});

test("canonical JSON rejects non-JSON values and sorts nested keys", () => {
	expect(envelopeModule.canonicalJson({ b: [2, { z: 1, a: "x" }], a: true })).toBe('{"a":true,"b":[2,{"a":"x","z":1}]}');
	expect(errorCode(() => envelopeModule.canonicalJson({ value: Number.NaN }))).toBe("APPROVAL_ENVELOPE_UNSUPPORTED_VALUE");
	expect(errorCode(() => envelopeModule.canonicalJson({ value: undefined }))).toBe("APPROVAL_ENVELOPE_UNSUPPORTED_VALUE");
	expect(errorCode(() => envelopeModule.canonicalJson({ value: 1n }))).toBe("APPROVAL_ENVELOPE_UNSUPPORTED_VALUE");
});
