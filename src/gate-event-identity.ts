import { createHash } from "node:crypto";

/** Shared gate-ledger identity classification for the miner and explain history. */
export type GateEventIdentity =
	| { kind: "modern-member"; invocation_id: string; member_event_id: string | null; legacy_attempt: string | null; ambiguity: string | null }
	| { kind: "legacy-ambiguous"; legacy_id: string; legacy_attempt: string | null }
	| { kind: "native-tool-call"; tool_call_id: string }
	| { kind: "identified"; event_id: string | null; attempt: string | null }
	| { kind: "anonymous" };

const LEGACY_PPID_HOOK_ID = /^git-\d+(?:-\d+)?$/;
const text = (value: unknown): string | null => typeof value === "string" && value.length > 0 ? value : null;

export function classifyGateEventIdentity(row: Record<string, unknown>): GateEventIdentity {
	const invocation = text(row.invocation_id), eventId = text(row.event_id), attempt = text(row.attempt);
	const toolCall = text(row.tool_call_id) ?? text(row.toolCallId);
	if (toolCall) return { kind: "native-tool-call", tool_call_id: toolCall };
	if (invocation) {
		const ambiguity = eventId === null ? "missing-member-event-id" : attempt !== null && eventId === attempt ? "event-id-aliases-attempt" : null;
		return { kind: "modern-member", invocation_id: invocation, member_event_id: eventId, legacy_attempt: attempt, ambiguity };
	}
	if ((attempt !== null && LEGACY_PPID_HOOK_ID.test(attempt))
		|| (eventId !== null && LEGACY_PPID_HOOK_ID.test(eventId) && (attempt === null || attempt === eventId))) {
		return { kind: "legacy-ambiguous", legacy_id: attempt ?? eventId!, legacy_attempt: attempt };
	}
	if (eventId !== null || attempt !== null) return { kind: "identified", event_id: eventId, attempt };
	return { kind: "anonymous" };
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}
function rowDigest(row: Record<string, unknown>): string {
	return createHash("sha256").update(canonicalJson(row)).digest("hex");
}

export interface GateEventResolution {
	duplicate: boolean;
	eventId: string | null;
	invocationId?: string;
	legacyIdentity?: string;
	identityAmbiguous?: boolean;
}

/** Resolve one decoded gate-events row; legacy git-PPID aliases are never used as unique identity. */
export function resolveGateEventIdentity(
	row: Record<string, unknown>, modernMemberDigests: Map<string, Set<string>>, warn: (message: string) => void,
): GateEventResolution {
	const identityClass = classifyGateEventIdentity(row);
	if (identityClass.kind === "legacy-ambiguous") {
		const legacyId = identityClass.legacy_id;
		warn(`Gate ledger legacy ambiguous identity ${legacyId} is a correlation hint only; row kept as its own observation.`);
		return { duplicate: false, eventId: `legacy-ambiguous:${legacyId}:${rowDigest(row).slice(0, 16)}`, legacyIdentity: legacyId, identityAmbiguous: true };
	}
	if (identityClass.kind === "modern-member") {
		const invocationId = identityClass.invocation_id;
		if (identityClass.ambiguity || identityClass.member_event_id === null) {
			warn(`Gate ledger modern invocation ${invocationId} has ambiguous member identity (${identityClass.ambiguity ?? "missing event id"}); row retained.`);
			return { duplicate: false, eventId: `ambiguous-member:${invocationId}:${rowDigest(row).slice(0, 16)}`, invocationId, identityAmbiguous: true };
		}
		const memberEventId = identityClass.member_event_id, digest = rowDigest(row);
		const digests = modernMemberDigests.get(memberEventId) ?? new Set<string>();
		if (digests.has(digest)) return { duplicate: true, eventId: null };
		let eventId = memberEventId, identityAmbiguous = false;
		if (digests.size > 0) {
			eventId = `ambiguous-member:${memberEventId}:${digest.slice(0, 16)}`;
			identityAmbiguous = true;
			warn(`Gate ledger modern member event ${memberEventId} carries conflicting payloads; both observations retained as ambiguous.`);
		}
		digests.add(digest);
		modernMemberDigests.set(memberEventId, digests);
		return { duplicate: false, eventId, invocationId, ...(identityAmbiguous ? { identityAmbiguous: true } : {}) };
	}
	if (identityClass.kind === "native-tool-call") return { duplicate: false, eventId: identityClass.tool_call_id };
	if (identityClass.kind === "identified") return { duplicate: false, eventId: identityClass.event_id ?? identityClass.attempt };
	return { duplicate: false, eventId: null };
}
