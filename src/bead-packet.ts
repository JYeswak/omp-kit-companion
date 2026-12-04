/**
 * bead-packet: one-bead role packets (TOKENS90 W1, ompkit pipeline).
 *
 * A packet is the only context a role agent receives: the bead id, the exact
 * parent SHA, the owned paths, the literal acceptance commands and at most
 * three pitfalls. It never carries the parent transcript, the Board, the
 * project queue or another role's result file. Budgets are enforced in bytes
 * on the serialized JSON: over budget fails closed before any spawn.
 *
 * Zero model calls. No subprocesses. No home-directory reads. Portable.
 */

export const PACKET_BUDGET_BYTES = 4096;
export const PACKET_VERSION = 1;

/**
 * Substrings that must never appear in packet inputs. A hit refuses the
 * packet (FORBIDDEN_READ) instead of spawning an agent that the seat would
 * then have to pay to misbehave. Matching is case-insensitive.
 *
 * The scan covers the inputs only, never the packet's own `forbidden`
 * declaration (which names these rules so the role can read them).
 */
export const FORBIDDEN_READS: readonly string[] = [
	"vb read",
	"history://",
	"agent://",
	"br ready",
	"parent transcript",
	"next bead",
	"board inbox",
	"result file",
];

export type PacketRole = "builder" | "reviewer" | "verifier";

export interface PacketOutput {
	/** Absolute path the role agent writes its result file to, then exits. */
	resultFile: string;
	/** `git rev-parse HEAD` in the role checkout; empty until the role fills it. */
	candidateSha: string;
}

export interface BeadPacketInput {
	bead: string;
	role: PacketRole;
	/** Absolute repo path the checkout was made from. */
	repo: string;
	parentSha: string;
	/** Reviewer/verifier only: the candidate or landed SHA under judgment. */
	targetSha?: string;
	ownedPaths: string[];
	excluded: string[];
	/** Literal acceptance commands, exactly as the verifier will replay them. */
	acceptance: string[];
	passingControl: string;
	plantedFailure: string;
	gateContract: string;
	pitfalls: string[];
	output: PacketOutput;
}

export interface BeadPacket extends BeadPacketInput {
	v: number;
	forbidden: string[];
}

export class PacketError extends Error {
	readonly code: "PACKET_OVER_BUDGET" | "FORBIDDEN_READ" | "PACKET_INVALID";
	readonly bytes?: number;
	constructor(code: PacketError["code"], message: string, bytes?: number) {
		super(message);
		this.name = "PacketError";
		this.code = code;
		this.bytes = bytes;
	}
}

function failInvalid(message: string): never {
	throw new PacketError("PACKET_INVALID", message);
}

function isHexSha(value: string): boolean {
	return /^[0-9a-f]{7,64}$/i.test(value.trim());
}

/** Byte length of the canonical serialized packet. */
export function packetBytes(packet: BeadPacket): number {
	return new TextEncoder().encode(JSON.stringify(packet)).length;
}

/**
 * A control or planted command that is already one of the acceptance commands
 * is named by its index instead of being repeated: a packet carries each
 * command once, so the budget buys information, not copies.
 */
export function elideRepeatedCommand(command: string, acceptance: readonly string[]): string {
	const at = acceptance.findIndex((entry) => entry.trim() === command.trim());
	return at < 0 ? command : `same as acceptance[${at}]`;
}

function scanForbidden(text: string): string | null {
	const lower = text.toLowerCase();
	for (const needle of FORBIDDEN_READS) {
		if (lower.includes(needle)) return needle;
	}
	return null;
}

/**
 * Build the one-bead packet for a role. Throws PacketError (fail closed)
 * when an input is malformed, a forbidden read is present in the inputs, or
 * the serialized packet exceeds PACKET_BUDGET_BYTES.
 */
export function buildBeadPacket(input: BeadPacketInput): { packet: BeadPacket; bytes: number } {
	if (!input.bead.trim()) failInvalid("packet needs a non-empty bead id");
	if (!input.repo.trim() || !input.repo.startsWith("/")) failInvalid("packet needs an absolute repo path");
	if (!isHexSha(input.parentSha)) failInvalid("packet needs a hex parent SHA");
	if (input.targetSha !== undefined && !isHexSha(input.targetSha)) failInvalid("packet target SHA must be hex");
	if (input.ownedPaths.length === 0) failInvalid("packet needs at least one owned path");
	if (input.acceptance.length === 0) failInvalid("packet needs at least one acceptance command");
	if (!input.passingControl.trim()) failInvalid("packet needs a passing control command");
	if (!input.plantedFailure.trim()) failInvalid("packet needs a planted failure command");
	if (input.pitfalls.length > 3) failInvalid("packet carries at most 3 pitfalls");
	if (!input.output.resultFile.trim() || !input.output.resultFile.startsWith("/")) {
		failInvalid("packet needs an absolute result file path");
	}
	const core = {
		bead: input.bead,
		role: input.role,
		repo: input.repo,
		parentSha: input.parentSha,
		...(input.targetSha === undefined ? {} : { targetSha: input.targetSha }),
		ownedPaths: [...input.ownedPaths],
		excluded: [...input.excluded],
		acceptance: [...input.acceptance],
		passingControl: elideRepeatedCommand(input.passingControl, input.acceptance),
		plantedFailure: elideRepeatedCommand(input.plantedFailure, input.acceptance),
		gateContract: input.gateContract,
		pitfalls: [...input.pitfalls],
		output: { resultFile: input.output.resultFile, candidateSha: input.output.candidateSha },
	};
	// The scan covers the role's readable inputs only, never the packet's own
	// output path (which legitimately ends in .<role>.result.json): a role
	// must never receive another role's result file through acceptance,
	// pitfalls, paths or the gate contract.
	const scannable = JSON.stringify({ ...core, output: undefined });
	const hit = scanForbidden(scannable);
	if (hit !== null) {
		throw new PacketError("FORBIDDEN_READ", `packet refuses forbidden read ${JSON.stringify(hit)}; sanitize acceptance, pitfalls and paths`);
	}
	const smuggled = /\b(builder|reviewer|verifier)\.json\b/i.exec(scannable);
	if (smuggled !== null) {
		throw new PacketError("FORBIDDEN_READ", `packet refuses role result file reference ${JSON.stringify(smuggled[0])}; no role ever reads another role's result file`);
	}
	const packet: BeadPacket = { v: PACKET_VERSION, ...core, forbidden: [...FORBIDDEN_READS] };
	const bytes = new TextEncoder().encode(JSON.stringify(packet)).length;
	if (bytes > PACKET_BUDGET_BYTES) {
		throw new PacketError(
			"PACKET_OVER_BUDGET",
			`packet is ${bytes} bytes over the ${PACKET_BUDGET_BYTES} budget; shorten acceptance commands and pitfalls`,
			bytes,
		);
	}
	return { packet, bytes };
}
