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

import { rustLanePacket, type RustLanePacket } from "./rust-lane.ts";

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

export interface PacketContext {
	what?: string;
	why?: string;
	fix?: string;
	/** Safety and non-goals are never trimmed to fit. */
	scope?: string;
}

export interface BeadPacketInput extends PacketContext {
	bead: string;
	role: PacketRole;
	/** Absolute repo path the checkout was made from. */
	repo: string;
	/** Absolute builder checkout path; absent from reviewer and verifier packets. */
	workspace?: string;
	parentSha: string;
	/** Reviewer/verifier only: the candidate or landed SHA under judgment. */
	targetSha?: string;
	ownedPaths: string[];
	excluded: string[];
	/** CEILINGPACKET1: one sentence per owned file that exists at the parent over the 800-line cap, naming its parent line count as the ceiling; omitted when no owned file is over cap. */
	moduleCeilings?: string[];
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
	rustLane?: RustLanePacket;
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
	return encoder.encode(JSON.stringify(packet)).length;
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

const MAX_CONTEXT_BYTES = { what: 400, why: 400, fix: 600 } as const;
const MAX_PITFALL_BYTES = 512;
const trimOrder = ["fix", "why", "what"] as const;
const encoder = new TextEncoder();

function truncateContext(text: string, maxBytes: number): string {
	const length = Buffer.byteLength(text);
	if (length <= maxBytes) return text;
	let end = 0;
	let used = 0;
	for (const char of text) {
		const next = used + Buffer.byteLength(char);
		if (next + 32 > maxBytes) break;
		used = next;
		end += char.length;
	}
	return `${text.slice(0, end)}...(+${length - used} bytes)`;
}

const descriptionHeading = /^ {0,3}(?:#{1,6}\s+)?(?:\*\*)?(WHAT|WHY|FIX|SCOPE|SAFETY|NON-GOALS|PITFALLS)(?:\*\*)?\s*(?::(?:\*\*)?\s*(.*))?$/i;
const otherHeading = /^ {0,3}(?:#{1,6}\s+\S|(?:\*\*)?[A-Z][A-Z0-9_ -]{0,30}:(?:\s|$)|(?:paths|plant-parent):)/;

/** Read named fields only. Quoted forbidden commands are examples, not role inputs. */
export function packetContextFromDescription(description: string): PacketContext & { pitfalls: string[] } {
	const sections = new Map<string, string[]>();
	let section: string[] | undefined;
	let fence: string | undefined;
	for (const line of description.split(/\r?\n/)) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence !== undefined) {
			if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined;
			continue;
		}
		if (marker && (marker[1]![0] === "~" || !marker[2]!.includes("`"))) {
			fence = marker[1];
			continue;
		}
		const heading = descriptionHeading.exec(line);
		if (heading) {
			const key = heading[1]!.toUpperCase();
			section = sections.get(key);
			if (!section) sections.set(key, section = []);
			if (heading[2]?.trim()) section.push(heading[2].trim());
		} else if (otherHeading.test(line)) {
			section = undefined;
		} else if (section && line.trim()) {
			section.push(line.trim());
		}
	}
	const quotedData = (text: string) => text.replace(/`([^`\n]+)`/g, (quoted, body: string) =>
		scanForbidden(body) || /\b(?:builder|reviewer|verifier)\.json\b/i.test(body) ? "[quoted example omitted]" : quoted);
	const context: PacketContext = {};
	for (const key of trimOrder) {
		const text = sections.get(key.toUpperCase())?.join(" ");
		if (text) context[key] = quotedData(text);
	}
	const scope = (["Scope", "Safety", "Non-goals"] as const).flatMap(label => {
		const text = sections.get(label.toUpperCase())?.join(" ");
		return text ? [`${label}: ${quotedData(text)}`] : [];
	}).join("\n");
	if (scope) context.scope = scope;
	const pitfalls: string[] = [];
	for (const row of sections.get("PITFALLS") ?? []) {
		const text = row.replace(/^(?:[-*+]|\d{1,3}[.)])\s+/, "");
		if (/^(?:none|n\/?a|nothing|nil|tbd|todo|unknown|see above|same as above)\b/i.test(text)) continue;
		if (scanForbidden(text) || /\b(?:builder|reviewer|verifier)\.json\b/i.test(text)) continue;
		pitfalls.push(truncateContext(text, MAX_PITFALL_BYTES));
		// The description is one feeder. Other feeders own the other two slots.
		break;
	}
	return { ...context, pitfalls };
}

/**
 * Build the one-bead packet for a role. Throws PacketError (fail closed)
 * when an input is malformed, a forbidden read is present in the inputs, or
 * the serialized packet exceeds PACKET_BUDGET_BYTES.
 */
export function buildBeadPacket(input: BeadPacketInput): { packet: BeadPacket; bytes: number } {
	if (!input.bead.trim()) failInvalid("packet needs a non-empty bead id");
	if (!input.repo.trim() || !input.repo.startsWith("/")) failInvalid("packet needs an absolute repo path");
	if (input.workspace !== undefined && (!input.workspace.trim() || !input.workspace.startsWith("/"))) failInvalid("packet workspace must be an absolute path");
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
	const moduleCeilings = input.moduleCeilings ?? [];
	for (const sentence of moduleCeilings) {
		if (typeof sentence !== "string" || sentence.trim() === "" || Buffer.byteLength(sentence) > 512) {
			failInvalid("packet ceiling sentences must be non-empty strings within 512 bytes");
		}
	}
	const context: PacketContext = {};
	for (const key of trimOrder) {
		const text = input[key];
		if (text !== undefined) context[key] = truncateContext(text, MAX_CONTEXT_BYTES[key]);
	}
	if (input.scope !== undefined) context.scope = input.scope;
	const rustLane = rustLanePacket(input.ownedPaths);
	const core = {
		bead: input.bead,
		role: input.role,
		repo: input.repo,
		parentSha: input.parentSha,
		...(input.targetSha === undefined ? {} : { targetSha: input.targetSha }),
		...(input.workspace === undefined ? {} : { workspace: input.workspace }),
		ownedPaths: [...input.ownedPaths],
		excluded: [...input.excluded],
		acceptance: [...input.acceptance],
		passingControl: elideRepeatedCommand(input.passingControl, input.acceptance),
		plantedFailure: elideRepeatedCommand(input.plantedFailure, input.acceptance),
		gateContract: input.gateContract,
		pitfalls: [...input.pitfalls],
		...(moduleCeilings.length === 0 ? {} : { moduleCeilings: [...moduleCeilings] }),
		...(rustLane === null ? {} : { rustLane }),
		output: { resultFile: input.output.resultFile, candidateSha: input.output.candidateSha },
	};
	// The scan covers the role's readable inputs only, never the packet's own
	// output path (which legitimately ends in .<role>.result.json): a role
	// must never receive another role's result file through acceptance,
	// pitfalls, paths or the gate contract.
	const scannable = JSON.stringify({ ...core, ...context, output: undefined });
	const hit = scanForbidden(scannable);
	if (hit !== null) {
		throw new PacketError("FORBIDDEN_READ", `packet refuses forbidden read ${JSON.stringify(hit)}; sanitize acceptance, pitfalls and paths`);
	}
	const smuggled = /\b(builder|reviewer|verifier)\.json\b/i.exec(scannable);
	if (smuggled !== null) {
		throw new PacketError("FORBIDDEN_READ", `packet refuses role result file reference ${JSON.stringify(smuggled[0])}; no role ever reads another role's result file`);
	}
	const packet: BeadPacket = { v: PACKET_VERSION, ...core, forbidden: [...FORBIDDEN_READS], ...context };
	let bytes = packetBytes(packet);
	for (const key of trimOrder) {
		if (bytes <= PACKET_BUDGET_BYTES) break;
		const text = packet[key];
		if (text === undefined) continue;
		const minimum = key === "what" ? 96 : 0;
		const current = Buffer.byteLength(text);
		const available = current - (bytes - PACKET_BUDGET_BYTES);
		if (available < 40 && minimum === 0) delete packet[key];
		else if (Math.max(minimum, available) < current) packet[key] = truncateContext(text, Math.max(minimum, available));
		bytes = packetBytes(packet);
		// JSON escaping can use more bytes than the text itself. Only optional
		// rationale/remedy may disappear; never remove the implementation or scope.
		if (bytes > PACKET_BUDGET_BYTES && minimum === 0 && packet[key] !== undefined) {
			delete packet[key];
			bytes = packetBytes(packet);
		}
	}
	if (bytes > PACKET_BUDGET_BYTES) {
		throw new PacketError(
			"PACKET_OVER_BUDGET",
			`packet is ${bytes} bytes over the ${PACKET_BUDGET_BYTES} budget; shorten acceptance commands and pitfalls`,
			bytes,
		);
	}
	return { packet, bytes };
}
