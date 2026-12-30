// RELNOTES1 (ompkit-zum7i.275.1): extract release-note claims as evidence.
// A claim is admissible only with a cited proof target. A citation in release
// notes establishes what the notes state, never that a runtime consumer
// received, loaded, or restored it.
// RELNOTES2 (ompkit-zum7i.275.2): probe an installed tree for runtime-delivery
// markers so claims about window-key addressing and agent_state support are
// checked against the installed consumer, not against release notes.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type CitationKind = "link" | "reference" | "autolink" | "source" | "commit";

export interface ClaimCitation {
	kind: CitationKind;
	target: string;
	raw: string;
}

export interface ReleaseClaim {
	index: number;
	line: number;
	text: string;
	raw: string;
	citations: ClaimCitation[];
	/** True only when the claim carries at least one well-formed citation. */
	cited: boolean;
}

export interface ReleaseClaimExtraction {
	claims: ReleaseClaim[];
	uncited: ReleaseClaim[];
	links: Map<string, string>;
}

export interface ReleaseClaimCandidate {
	text: string;
	citations?: Array<string | ClaimCitation>;
	line?: number;
}

export interface ReleaseClaimValidation {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	reasons: string[];
	claim: ReleaseClaim | null;
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const LINK_DEFINITION = /^\s*\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+["'(].*)?\s*$/;
const MARKDOWN_LINK = /!?\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
const REFERENCE_LINK = /\[([^\]]+)\]\[([^\]]+)\]/g;
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^>\s]+)>/g;
const SOURCE_TARGET = /(?:^|[\s(])(?:source|proof|evidence)\s*[:=]\s*`?([^\s`),;]+)`?/gi;
const BARE_COMMIT = /\bcommit[:\s]+([0-9a-f]{7,40})\b/gi;
const PLACEHOLDER_TARGETS = new Set(["", "#", "todo", "tbd", "pending", "placeholder", "source", "proof", "evidence"]);

function cleanTarget(raw: string): string {
	return raw.trim().replace(/^<|>$/g, "").replace(/[.,;:]+$/u, "");
}

function isUsableTarget(target: string): boolean {
	if (PLACEHOLDER_TARGETS.has(target.toLowerCase())) return false;
	if (/^javascript:/i.test(target)) return false;
	if (/^#[\w-]*$/.test(target)) return false;
	return true;
}

function normalizeLabel(label: string): string {
	return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function collectLinkDefinitions(lines: string[]): Map<string, string> {
	const links = new Map<string, string>();
	for (const line of lines) {
		const match = LINK_DEFINITION.exec(line);
		if (!match) continue;
		const target = cleanTarget(match[2] ?? "");
		if (isUsableTarget(target)) links.set(normalizeLabel(match[1] ?? ""), target);
	}
	return links;
}

function extractCitations(text: string, links: Map<string, string>): ClaimCitation[] {
	const citations: ClaimCitation[] = [];
	const seen = new Set<string>();
	const add = (kind: CitationKind, rawTarget: string, raw: string) => {
		const target = cleanTarget(rawTarget);
		if (!isUsableTarget(target)) return;
		const key = `${kind}:${target}`;
		if (seen.has(key)) return;
		seen.add(key);
		citations.push({ kind, target, raw });
	};

	for (const match of text.matchAll(MARKDOWN_LINK)) {
		if (match[0].startsWith("!")) continue;
		add("link", match[2] ?? "", match[0]);
	}
	for (const match of text.matchAll(REFERENCE_LINK)) {
		const label = normalizeLabel(match[2] ?? "");
		const target = links.get(label);
		if (target) add("reference", target, match[0]);
	}
	for (const match of text.matchAll(AUTOLINK)) {
		add("autolink", match[1] ?? "", match[0]);
	}
	for (const match of text.matchAll(SOURCE_TARGET)) {
		add("source", match[1] ?? "", match[0].trim().replace(/^[(\s]+/, ""));
	}
	for (const match of text.matchAll(BARE_COMMIT)) {
		add("commit", match[1] ?? "", match[0]);
	}
	return citations;
}

function claimText(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/**
 * Extract list-shaped claims from release-note markdown. Only bullet and
 * numbered list items are claims; headings, paragraphs, and link definitions
 * are context. Indented continuation lines belong to the preceding claim.
 */
export function extractReleaseClaims(markdown: string): ReleaseClaimExtraction {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const links = collectLinkDefinitions(lines);
	const claims: ReleaseClaim[] = [];
	let current: { line: number; indent: number; raw: string; text: string } | null = null;

	const flush = () => {
		if (!current) return;
		const citations = extractCitations(current.text, links);
		const index = claims.length + 1;
		claims.push({
			index,
			line: current.line,
			text: claimText(current.text),
			raw: current.raw,
			citations,
			cited: citations.length > 0,
		});
		current = null;
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const item = LIST_ITEM.exec(line);
		if (item) {
			flush();
			const rest = item[3] ?? "";
			current = { line: i + 1, indent: item[1]?.length ?? 0, raw: line, text: rest };
			continue;
		}
		if (current) {
			if (line.trim() === "") {
				flush();
				continue;
			}
			const indent = line.length - line.trimStart().length;
			if (!HEADING.test(line) && indent > current.indent && !LINK_DEFINITION.test(line)) {
				current.raw += `\n${line}`;
				current.text += `\n${line}`;
				continue;
			}
			flush();
		}
	}
	flush();

	return {
		claims,
		uncited: claims.filter(claim => !claim.cited),
		links,
	};
}

function candidateCitations(input: ReleaseClaimCandidate, links: Map<string, string>): ClaimCitation[] {
	const citations = extractCitations(input.text, links);
	for (const item of input.citations ?? []) {
		if (typeof item === "string") {
			const target = cleanTarget(item);
			if (!isUsableTarget(target)) continue;
			if (!citations.some(c => c.target === target)) {
				citations.push({ kind: "source", target, raw: item });
			}
			continue;
		}
		const target = cleanTarget(item.target);
		if (!isUsableTarget(target)) continue;
		if (!citations.some(c => c.target === target)) citations.push({ ...item, target });
	}
	return citations;
}

function normalizedClaimText(text: string): string {
	return claimText(
		text
			.replace(SOURCE_TARGET, " ")
			.replace(AUTOLINK, " ")
			.replace(BARE_COMMIT, " ")
			.replace(MARKDOWN_LINK, match => (match.startsWith("!") ? " " : (match.replace(/^!?\[([^\]]*)\].*$/, "$1") || " ")))
			.replace(REFERENCE_LINK, "$1")
			.replace(/\(\s*(?:link|reference|source|proof|evidence|commit)\s*\)/gi, " ")
			.replace(/\s+([.,;:!?])/g, "$1"),
	).toLowerCase();
}

/**
 * Validate a candidate release-note claim against cited proof. The candidate
 * may carry its own citation or be checked against an extracted release-note
 * document; an uncited candidate stays refused even when its wording is
 * identical to a cited claim in the notes unless that citation is supplied.
 */
export function validateReleaseClaim(
	candidate: string | ReleaseClaimCandidate,
	evidence?: string | ReleaseClaimExtraction,
): ReleaseClaimValidation {
	const input: ReleaseClaimCandidate = typeof candidate === "string" ? { text: candidate } : candidate;
	const reasons: string[] = [];
	const links = evidence
		? typeof evidence === "string"
			? collectLinkDefinitions(evidence.replace(/\r\n?/g, "\n").split("\n"))
			: evidence.links
		: new Map<string, string>();

	let citations = candidateCitations(input, links);
	const text = normalizedClaimText(input.text);

	if (!text) reasons.push("claim text is empty");

	if (citations.length === 0 && evidence) {
		const extracted = typeof evidence === "string" ? extractReleaseClaims(evidence) : evidence;
		const match = extracted.claims.find(claim => normalizedClaimText(claim.text) === text);
		if (match && match.citations.length > 0) citations = match.citations;
	}

	if (citations.length === 0) {
		reasons.push("claim has no cited proof");
	} else {
		const invalid = citations.filter(c => !isUsableTarget(c.target));
		if (invalid.length === citations.length) reasons.push("claim citations are placeholders or malformed");
	}

	const accepted = reasons.length === 0;
	const claim: ReleaseClaim | null = accepted
		? {
				index: 1,
				line: input.line ?? 1,
				text: claimText(input.text),
				raw: input.text,
				citations,
				cited: true,
			}
		: null;

	return {
		status: accepted ? "ACCEPTED" : "REFUSED",
		accepted,
		reasons,
		claim,
	};
}

export interface RuntimeDeliveryMarker {
	window_keys: boolean;
	agent_state: boolean;
}

export interface RuntimeDeliveryProbeResult {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	tree: string;
	marker: string;
	reasons: string[];
	delivered: RuntimeDeliveryMarker | null;
}

export const RUNTIME_DELIVERY_MARKER = "runtime-delivery.json";

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Probe an installed tree for the runtime-delivery marker that proves the
 * installed consumer ships native window-key addressing and agent_state
 * support. Release notes alone never satisfy this check: the marker must be
 * present in the installed tree and declare both capabilities true.
 */
export function probeRuntimeDelivery(installedTree: string): RuntimeDeliveryProbeResult {
	const tree = installedTree;
	const marker = join(installedTree, RUNTIME_DELIVERY_MARKER);
	const reasons: string[] = [];
	let delivered: RuntimeDeliveryMarker | null = null;

	if (!isDirectory(installedTree)) {
		reasons.push("installed tree is not a directory");
	} else {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(marker, "utf8"));
		} catch (error) {
			const code = (error as { code?: string } | undefined)?.code;
			reasons.push(code === "ENOENT" ? `runtime-delivery marker is missing: ${RUNTIME_DELIVERY_MARKER}` : "runtime-delivery marker is unreadable or not valid JSON");
			parsed = undefined;
		}
		if (parsed !== undefined) {
			if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
				reasons.push("runtime-delivery marker must be a JSON object");
			} else {
				const record = parsed as Record<string, unknown>;
				const windowKeys = record.window_keys === true;
				const agentState = record.agent_state === true;
				if (!windowKeys) reasons.push("runtime-delivery marker does not declare window_keys support");
				if (!agentState) reasons.push("runtime-delivery marker does not declare agent_state support");
				if (windowKeys && agentState) delivered = { window_keys: true, agent_state: true };
			}
		}
	}

	const accepted = reasons.length === 0;
	return {
		status: accepted ? "ACCEPTED" : "REFUSED",
		accepted,
		tree,
		marker,
		reasons,
		delivered,
	};
}

// RELNOTES3 (ompkit-zum7i.275.3): budget-pause and daemon-restore continuity
// after an update. A state fixture carries the observed before/after states;
// release-note claims that a goal stays budget-paused across an update, or
// that a daemon restore keeps its paused/active state, are checked against
// those fixture states rather than against the notes.
export type ContinuityPauseState = "paused" | "active";

export interface GoalBudgetSnapshot {
	status: ContinuityPauseState;
	pause_reason: string | null;
}

export interface DaemonSnapshot {
	status: ContinuityPauseState;
}

export interface ContinuityFixture {
	update: {
		before: GoalBudgetSnapshot;
		after: GoalBudgetSnapshot;
	};
	daemon_restore: {
		before: DaemonSnapshot;
		after: DaemonSnapshot;
	};
}

export interface ContinuityProbeResult {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	fixture: string;
	reasons: string[];
	continuity: {
		update: { before: GoalBudgetSnapshot | null; after: GoalBudgetSnapshot | null };
		daemon_restore: { before: DaemonSnapshot | null; after: DaemonSnapshot | null };
	};
}

const CONTINUITY_PAUSE_STATES = new Set<string>(["paused", "active"]);

function parseGoalSnapshot(value: unknown, label: string, reasons: string[]): GoalBudgetSnapshot | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		reasons.push(`${label} must be a JSON object`);
		return null;
	}
	const record = value as Record<string, unknown>;
	const status = record.status;
	const pauseReason = record.pause_reason;
	if (typeof status !== "string" || !CONTINUITY_PAUSE_STATES.has(status)) {
		reasons.push(`${label}.status must be "paused" or "active"`);
		return null;
	}
	if (pauseReason !== null && typeof pauseReason !== "string") {
		reasons.push(`${label}.pause_reason must be a string or null`);
		return null;
	}
	return { status: status as ContinuityPauseState, pause_reason: pauseReason };
}

function parseDaemonSnapshot(value: unknown, label: string, reasons: string[]): DaemonSnapshot | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		reasons.push(`${label} must be a JSON object`);
		return null;
	}
	const record = value as Record<string, unknown>;
	const status = record.status;
	if (typeof status !== "string" || !CONTINUITY_PAUSE_STATES.has(status)) {
		reasons.push(`${label}.status must be "paused" or "active"`);
		return null;
	}
	return { status: status as ContinuityPauseState };
}

/**
 * Probe a continuity fixture for the two post-update guarantees: a goal held
 * by a budget pause before an update is still paused with the same pause
 * reason after it, and a daemon restore preserves the daemon's paused/active
 * state. A fixture whose recorded after-state lost the pause is refused with
 * the reason it was lost.
 */
export function probeContinuity(fixturePath: string): ContinuityProbeResult {
	const reasons: string[] = [];
	const continuity: ContinuityProbeResult["continuity"] = {
		update: { before: null, after: null },
		daemon_restore: { before: null, after: null },
	};
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(fixturePath, "utf8"));
	} catch (error) {
		const code = (error as { code?: string } | undefined)?.code;
		reasons.push(code === "ENOENT" ? `continuity fixture is missing: ${fixturePath}` : "continuity fixture is unreadable or not valid JSON");
		parsed = undefined;
	}
	if (parsed !== undefined) {
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			reasons.push("continuity fixture must be a JSON object");
		} else {
			const record = parsed as Record<string, unknown>;
			const update = record.update;
			const restore = record.daemon_restore;
			if (typeof update !== "object" || update === null || Array.isArray(update)) {
				reasons.push("continuity fixture.update must be a JSON object");
			} else {
				const before = parseGoalSnapshot((update as Record<string, unknown>).before, "continuity fixture.update.before", reasons);
				const after = parseGoalSnapshot((update as Record<string, unknown>).after, "continuity fixture.update.after", reasons);
				continuity.update = { before, after };
				if (before && before.status !== "paused") {
					reasons.push("continuity fixture.update.before is not a paused goal");
				} else if (before && before.pause_reason !== "budget") {
					reasons.push("continuity fixture.update.before is not a budget pause");
				}
				if (before && before.status === "paused" && after) {
					if (after.status !== "paused") {
						reasons.push("goal budget-pause was lost after update");
					} else if (after.pause_reason !== before.pause_reason) {
						reasons.push("goal budget pause reason changed after update");
					}
				}
			}
			if (typeof restore !== "object" || restore === null || Array.isArray(restore)) {
				reasons.push("continuity fixture.daemon_restore must be a JSON object");
			} else {
				const before = parseDaemonSnapshot((restore as Record<string, unknown>).before, "continuity fixture.daemon_restore.before", reasons);
				const after = parseDaemonSnapshot((restore as Record<string, unknown>).after, "continuity fixture.daemon_restore.after", reasons);
				continuity.daemon_restore = { before, after };
				if (before && after && before.status !== after.status) {
					reasons.push(
						before.status === "paused"
							? "daemon restore lost paused state"
							: "daemon restore lost active state",
					);
				}
			}
		}
	}

	const accepted = reasons.length === 0;
	return {
		status: accepted ? "ACCEPTED" : "REFUSED",
		accepted,
		fixture: fixturePath,
		reasons,
		continuity,
	};
}
