import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { parseBoxes } from "./verify.ts";

export const ROUND_CAP = 2;

function archiveNumber(name: string, bead: string): number | null {
	const prefix = `${bead}.attempt`;
	if (!name.startsWith(prefix) || !name.endsWith(".json")) return null;
	const suffix = name.slice(prefix.length, -5);
	const number = Number(suffix);
	return Number.isSafeInteger(number) && number > 0 && String(number) === suffix ? number : null;
}

/** The attempt field also counts in-run builder rounds. Dispatches are the surviving files, not their numbering. */
export function isDispatchFile(name: string, bead: string): boolean {
	return name === `${bead}.json` || archiveNumber(name, bead) !== null;
}

export function archivedDispatches<T extends { bead: string }>(path: string, bead: string, readLedger: (path: string) => T | null): { number: number; ledger: T | null }[] {
	const dir = dirname(path);
	const archives = [];
	for (const name of readdirSync(dir)) {
		if (name === basename(path)) continue;
		const number = archiveNumber(name, bead);
		if (number === null) continue;
		const ledger = readLedger(join(dir, name));
		// A bead whose ID ends in .attemptN can have the same live filename as another bead's archive.
		if (ledger === null || ledger.bead === bead) archives.push({ number, ledger });
	}
	return archives.sort((a, b) => a.number - b.number);
}

export function atRoundCap(counts: ReadonlyMap<string, number>): RoundCapRow[] {
	return [...counts].filter(([, count]) => count > ROUND_CAP)
		.map(([bead, attempts]) => ({ bead, attempts }))
		.sort((a, b) => b.attempts - a.attempts || (a.bead < b.bead ? -1 : a.bead > b.bead ? 1 : 0));
}

const BASELINE = "round cap: original acceptance ";
type Fingerprint = [label: string, digest: string];
export interface RoundCapRow { bead: string; attempts: number }
export interface SizingDecision { text: string; split: boolean }

function fingerprints(text: string): Fingerprint[] {
	return parseBoxes(text).map(box => [box.letter ?? `#${String(box.index)}`,
		createHash("sha256").update(JSON.stringify([box.letter, box.phase, box.body])).digest("hex")]);
}

/** The ledger event binds the initial contract without copying command text into a new store or schema. */
export function acceptanceBaseline(text: string): string {
	return BASELINE + JSON.stringify(fingerprints(text));
}

function firstAcceptance(events: readonly string[]): string | undefined {
	return events.find(event => event.startsWith(BASELINE) && event !== `${BASELINE}[]`);
}

function uncoveredBoxes(original: string | undefined, current: string, children: readonly string[]): string[] {
	const picked = new Map<string, number>();
	for (const text of children) {
		for (const [, digest] of fingerprints(text)) picked.set(digest, (picked.get(digest) ?? 0) + 1);
	}
	const missing = new Set<string>();
	const check = (required: Fingerprint[]): void => {
		const seen = new Map<string, number>();
		for (const [label, digest] of required) {
			const count = (seen.get(digest) ?? 0) + 1;
			seen.set(digest, count);
			if (count > (picked.get(digest) ?? 0)) missing.add(label);
		}
	};
	if (original !== undefined) check(JSON.parse(original.slice(BASELINE.length)) as Fingerprint[]);
	check(fingerprints(current));
	return [...missing].map(label => `[${label}]`);
}

function linkedChild(dependents: unknown, id: string): boolean {
	return Array.isArray(dependents) && dependents.some((edge: unknown) => edge !== null && typeof edge === "object"
		&& "id" in edge && edge.id === id && "dependency_type" in edge && edge.dependency_type === "parent-child");
}

function planningMiss(problem: string, acceptance: string, original: string | undefined): string | null {
	const line = problem.trim();
	const tag = /^\[([a-z])\][ \t]+/.exec(line);
	if (tag === null || /[\r\n]/.test(line) || line.slice(tag[0].length).trim() === "") return "--planning-miss needs one line: '[a] <evidence explaining which subsystem this box unexpectedly needed>'";
	const label = tag[1];
	const baseline = original === undefined ? [] : JSON.parse(original.slice(BASELINE.length)) as Fingerprint[];
	return baseline.some(([name]) => name === label) || parseBoxes(acceptance).some(box => box.letter === label) ? null : `--planning-miss names [${label}], not a parent acceptance box`;
}

function oversizeNote(text: string): string | null {
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("oversize-justified:")) continue;
		const reason = trimmed.slice("oversize-justified:".length).trim();
		if (reason !== "") return `oversize-justified: ${reason}`;
	}
	return null;
}

export interface SizingBead {
	id: unknown;
	description: string;
	acceptanceText: string;
	dependents: unknown;
}

export function firstDispatchAcceptance(archives: readonly { ledger: { events: readonly string[] } | null }[], active: { events: readonly string[] } | null): string | undefined {
	for (const archive of archives) {
		const baseline = firstAcceptance(archive.ledger?.events ?? []);
		if (baseline !== undefined) return baseline;
	}
	return firstAcceptance(active?.events ?? []);
}

export async function qualifyRetry(input: {
	bead: string;
	dispatches: number;
	fields: SizingBead;
	original: string | undefined;
	children: readonly string[];
	miss: string | undefined;
	readChild: (id: string) => Promise<SizingBead>;
	readComments: () => Promise<string>;
	refuse: (why: string) => Error;
}): Promise<SizingDecision | null> {
	const { bead, dispatches, fields, original, children, miss, readChild, readComments, refuse } = input;
	if (children.length === 0) {
		if (dispatches < ROUND_CAP) return null;
		let note = oversizeNote(fields.description);
		if (note === null) {
			const raw = await readComments();
			let rows: unknown;
			try {
				rows = JSON.parse(raw.trim() || "[]");
			} catch (error) {
				if (!(error instanceof SyntaxError)) throw error;
			}
			if (!Array.isArray(rows)) throw refuse("tracker returned invalid JSON for oversize-justified notes");
			for (const row of rows) {
				if (typeof row?.text !== "string") continue;
				note = oversizeNote(row.text);
				if (note !== null) break;
			}
		}
		if (note !== null) return { text: note, split: false };
		throw refuse(`${dispatches} prior dispatches: add an 'oversize-justified: <why it cannot be split>' note to the bead, or pass --split-into ID,ID --planning-miss '[a] <evidence>'`);
	}
	if (children.length < 2 || children.includes(bead) || new Set(children).size !== children.length) {
		throw refuse("--split-into needs at least two distinct child IDs other than the parent");
	}
	const reason = miss?.trim() ?? "";
	const badMiss = planningMiss(reason, fields.acceptanceText, original);
	if (badMiss !== null) throw refuse(badMiss);
	for (const id of children) {
		if (!linkedChild(fields.dependents, id)) throw refuse(`${id} is not linked to ${bead} by a parent-child dependency`);
	}
	if (original === undefined && parseBoxes(fields.acceptanceText).length === 0) throw refuse("the parent has no acceptance boxes to preserve");
	const childAcceptance: string[] = [];
	for (const id of children) {
		const child = await readChild(id);
		if (child.id !== id) throw refuse(`tracker did not return the child ${id}`);
		childAcceptance.push(child.acceptanceText);
	}
	const missing = uncoveredBoxes(original, fields.acceptanceText, childAcceptance);
	if (missing.length !== 0) throw refuse(`children omit or change original acceptance ${missing.join(", ")}`);
	return { text: `split-into: ${children.join(", ")}\nwhy planning missed the size: ${reason}`, split: true };
}

/** The latest terminal per bead participates in the streak, even when it has several archived dispatches. */
export function streakOf(terminals: readonly { at: string; closed: boolean; bead: string }[], milestones: readonly number[]): { current: number; best: number; next: number | null } {
	const latest = new Map<string, { at: string; closed: boolean }>();
	for (const t of terminals) {
		const seen = latest.get(t.bead);
		if (seen === undefined || seen.at < t.at) latest.set(t.bead, t);
	}
	let current = 0;
	let best = 0;
	for (const t of [...latest.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
		current = t.closed ? current + 1 : 0;
		if (current > best) best = current;
	}
	return { current, best, next: milestones.find(m => m > best) ?? null };
}
