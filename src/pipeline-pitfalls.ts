/**
 * Pipeline pitfall feeder: collects prior terminal refusal codes and reviewer REWORK
 * reasons from sibling ledgers and packs them into one bounded packet entry so a
 * builder sees earlier refusals without blowing the packet budget.
 *
 * PITFALLREG1 (ompkit-w7xn6): behavior lives here so bead-pipeline.ts stays under its
 * line and module-size ceilings.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { readLedger, type PipelineLedger } from "./bead-pipeline.ts";

export const REWORK_REASON_MAX = 500;

/** Byte bound on the feeder entry the reviewer and verifier packets carry. */
const PITFALL_FEEDER_MAX_BYTES = 512;

/** Worst-case feeder string used by the pre-admit packet budget probes. */
export const PITFALL_FEEDER_WORST_CASE = (() => {
	const prefix = "review: REWORK: ";
	return `${prefix}${"x".repeat(PITFALL_FEEDER_MAX_BYTES - Buffer.byteLength(prefix))}`;
})();

type PacketLedger = Pick<PipelineLedger, "bead" | "repo" | "parent" | "paths" | "fragmentKept">;

function truncatePitfallLine(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text) <= maxBytes) return text;
	const room = maxBytes - 3;
	let out = "";
	let used = 0;
	for (const char of text) {
		const next = used + Buffer.byteLength(char);
		if (next > room) break;
		out += char;
		used = next;
	}
	return `${out}...`;
}

function pitfallSentence(raw: string, shas: PipelineLedger["shas"] | undefined): string {
	let text = raw
		.split(/\r?\n/)
		.map((line) => {
			const trimmed = line.trim();
			return /^(?:diff --git |index [0-9a-f]+\.\.|@@ |\+\+\+ |--- )/i.test(trimmed) ? "" : line;
		})
		.filter((line) => line.trim() !== "")
		.join(" ");
	const diffAt = text.search(/\bdiff --git\b/);
	if (diffAt >= 0) text = text.slice(0, diffAt);
	const stamps = shas as (PipelineLedger["shas"] & { parent?: string | null }) | undefined;
	for (const value of [stamps?.candidate, stamps?.diff, stamps?.parent, stamps?.landed]) {
		if (typeof value !== "string" || value.length < 7) continue;
		text = text.split(value).join("[sha]");
		const short = value.slice(0, 12);
		if (short.length >= 7) text = text.split(short).join("[sha]");
	}
	text = text
		.replace(/\b[0-9a-f]{7,64}\b/gi, "[sha]")
		.replace(/[\u0000-\u001f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	const sentence = /^(.{1,600}?[.!?])(?:\s|$)/.exec(text);
	if (sentence !== null) text = sentence[1]!;
	return text === "" ? "the conveyor recorded this refusal" : text;
}

function preReviewRefusalCode(kind: string): string {
	const known: Record<string, string> = {
		"commit format": "COMMIT_FORMAT",
		"kitlib ratchet": "KITLIB_RATCHET",
		"control red-green proof": "CONTROL_RED_GREEN",
		"module size ceiling": "MODULE_SIZE_CEILING",
	};
	const mapped = known[kind.toLowerCase()];
	if (mapped !== undefined) return mapped;
	return kind.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "REFUSAL";
}

function refusalStation(code: string, ledger: PipelineLedger): string {
	const lower = code.toLowerCase();
	if (/^(?:needs-spec|plan-gate|reservation|admit|packet-|reuse-candidate|invalid|load|disk)/.test(lower)) return "admit";
	if (/^(?:land(?:-|$)|parent-moved|pr-ci|fresh-gate)/.test(lower)) return "land";
	if (/^(?:verify|close|live-)/.test(lower)) return "verify";
	if (/^(?:reviewer|review|rework|replay)/.test(lower)) return "review";
	if (/^(?:candidate|builder|control|planted|no[_-]|commit[_-]|kitlib[_-]|module[_-]|parent-(?:overlay|checkout|proof)|role-schema)/.test(lower)) return "build";
	if (typeof ledger.shas?.landed === "string" && ledger.shas.landed !== "") return "verify";
	if (ledger.roles?.reviewer?.outcome === "APPROVE") return "land";
	if (ledger.roles?.reviewer?.outcome === "REWORK" || ledger.roles?.reviewer?.outcome === "FAIL") return "review";
	if (typeof ledger.shas?.candidate === "string" && ledger.shas.candidate !== "") return "review";
	if (ledger.roles?.builder?.outcome === "DONE") return "review";
	return "build";
}

export function ledgerFeederPitfall(ledger: PacketLedger, resultDir: string): string | null {
	let names: string[];
	try {
		names = readdirSync(resultDir)
			.filter((name) => name.endsWith(".json") && !name.endsWith(".result.json") && !name.endsWith(".tmp"))
			.sort();
	} catch {
		return null;
	}
	const collected: { code: string; station: string; sentence: string; at: string; order: number; wording: string }[] = [];
	let order = 0;
	const add = (code: string, station: string, raw: string, at: string, shas: PipelineLedger["shas"] | undefined) => {
		const cleaned = code.trim();
		if (cleaned === "") return;
		const sentence = pitfallSentence(raw, shas);
		collected.push({
			code: cleaned,
			station,
			sentence,
			at,
			order: order++,
			wording: raw.trim() === "" ? "" : sentence.toLowerCase().replace(/\s+/g, " ").trim(),
		});
	};
	for (const name of names) {
		const prior = readLedger(join(resultDir, name));
		if (prior === null) continue;
		const priorRepo = typeof prior.repo === "string" ? prior.repo : "";
		if (ledger.repo !== "" && priorRepo !== "" && priorRepo !== ledger.repo) continue;
		const events = Array.isArray(prior.events) ? prior.events : [];
		const times = Array.isArray(prior.eventTimes) ? prior.eventTimes : [];
		const updated = typeof prior.updatedAt === "string" ? prior.updatedAt : "";
		const timeAt = (index: number) => {
			const value = times[index];
			return typeof value === "string" && value !== "" ? value : updated;
		};
		for (let index = 0; index < events.length; index += 1) {
			const line = events[index]!;
			const rework = /^reviewer REWORK:\s*(.*)$/i.exec(line);
			if (rework !== null) {
				add("REWORK", "review", rework[1] ?? "", timeAt(index), prior.shas);
				continue;
			}
			const preReview = /^(.+?) refused before review:\s*(.*)$/i.exec(line);
			if (preReview !== null) {
				const kind = (preReview[1] ?? "").trim();
				const problem = (preReview[2] ?? "").trim();
				const coded = /^([A-Z][A-Z0-9_]{2,}):\s*(.*)$/.exec(problem);
				add(
					coded === null ? preReviewRefusalCode(kind) : coded[1]!,
					"build",
					coded === null ? problem : coded[2]!,
					timeAt(index),
					prior.shas,
				);
			}
		}
		const state = typeof prior.state === "string" ? prior.state : "";
		const terminal = /^(?:BLOCKED|PARKED):([^:\s]+)$/.exec(state);
		if (terminal !== null) {
			const code = terminal[1]!;
			let eventIndex = -1;
			for (let index = events.length - 1; index >= 0; index -= 1) {
				if (events[index]!.startsWith(`${state}:`)) {
					eventIndex = index;
					break;
				}
			}
			const detail = eventIndex >= 0 ? events[eventIndex]!.slice(state.length + 1).trim() : "";
			add(code, refusalStation(code, prior), detail, eventIndex >= 0 ? timeAt(eventIndex) : updated, prior.shas);
		}
	}
	const instant = (value: string) => {
		const ms = Date.parse(value);
		return Number.isFinite(ms) ? ms : 0;
	};
	collected.sort((a, b) => instant(b.at) - instant(a.at) || b.order - a.order);
	const seenCodes = new Set<string>();
	const seenWording = new Set<string>();
	const lines: string[] = [];
	for (const entry of collected) {
		const codeKey = entry.code.toUpperCase();
		if (seenCodes.has(codeKey)) continue;
		if (entry.wording !== "" && seenWording.has(entry.wording)) continue;
		seenCodes.add(codeKey);
		if (entry.wording !== "") seenWording.add(entry.wording);
		lines.push(truncatePitfallLine(`${entry.station}: ${entry.code}: ${entry.sentence}`, PITFALL_FEEDER_MAX_BYTES));
	}
	let packed = "";
	for (const line of lines) {
		const next = packed === "" ? line : `${packed}\n${line}`;
		if (Buffer.byteLength(next) > PITFALL_FEEDER_MAX_BYTES) {
			if (packed === "") packed = truncatePitfallLine(line, PITFALL_FEEDER_MAX_BYTES);
			break;
		}
		packed = next;
	}
	return packed === "" ? null : packed;
}

export function ledgerPitfalls(base: readonly string[], entry: string | null): string[] {
	const pitfalls = [...base];
	if (entry !== null && pitfalls.length < 3) pitfalls.push(entry);
	return pitfalls;
}
