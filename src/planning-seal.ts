import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * BAR J4: the planted-defect menu is sealed until every reviewer has filed
 * findings. The seal is checkable from round artifacts alone: each round row
 * records the menu's sha256 and the instant it was recorded, and the check
 * holds only when that record predates the findings (or a read-receipt shows
 * the menu was never read before them) and no copy of the menu sits beside
 * the reviewers' outputs.
 *
 * Every error carries the `seal: ` prefix so a caller can tell a seal finding
 * from a reviews finding without a second code path.
 */

/** Prefix every seal error carries. */
export const SEAL_PREFIX = "seal: ";
/** Subdirectory of the rounds directory holding the sealed menu copies. */
export const SEAL_DIR = "sealed";
/** Read-receipt log recording when each planted menu was read. */
export const RECEIPTS_NAME = "planted-receipts.jsonl";
/** The round artifacts the producer appends. */
export const ROUNDS_NAME = "rounds.jsonl";
const MAX_SEAL_BYTES = 4 << 20;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export type SealRoundRow = Record<string, unknown> & {
	round?: unknown;
	planted_menu_name?: unknown;
	planted_menu_sha256?: unknown;
	planted_menu_recorded_at?: unknown;
};

export type SealReceipt = Record<string, unknown> & { menu_sha256?: unknown; read_at?: unknown };

export type PlantedSealInput = {
	/** Directory holding rounds.jsonl, the sealed menu copies and the receipts log. */
	roundsDir: string;
	/** The findings JSONL the reviewers filed. */
	findings: string;
	/** Findings rows the caller already parsed; read from `findings` when omitted. */
	findingsRows?: readonly Record<string, unknown>[];
};

export function sha256Hex(bytes: Uint8Array | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function readBounded(path: string): Buffer | null {
	try {
		const stat = statSync(path);
		if (!stat.isFile() || stat.size > MAX_SEAL_BYTES) return null;
		return readFileSync(path);
	} catch {
		return null;
	}
}

function parseRows(text: string): Record<string, unknown>[] | null {
	const rows: Record<string, unknown>[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			return null;
		}
		if (!value || typeof value !== "object" || Array.isArray(value)) return null;
		rows.push(value as Record<string, unknown>);
	}
	return rows;
}

function isoMs(value: unknown): number | null {
	if (typeof value !== "string" || !value.trim()) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

function isoText(ms: number): string {
	return new Date(ms).toISOString();
}

/**
 * The instant the reviewers filed findings: the earliest recorded `filed_at`
 * on the findings rows, else the findings file's own modification time.
 */
export function findingsFiledAt(path: string, rows: readonly Record<string, unknown>[]): number | null {
	const stamps: number[] = [];
	for (const row of rows) {
		const ms = isoMs(row["filed_at"]);
		if (ms !== null) stamps.push(ms);
	}
	if (stamps.length > 0) return Math.min(...stamps);
	try {
		const stat = statSync(path);
		return stat.isFile() ? stat.mtimeMs : null;
	} catch {
		return null;
	}
}

/** Files directly in `dir` that are a planted menu rather than seal metadata. */
export function visiblePlantedMenus(dir: string, recorded: ReadonlySet<string>): string[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const found: string[] = [];
	for (const entry of entries.sort()) {
		if (entry === RECEIPTS_NAME) continue;
		let isFile = false;
		try {
			isFile = statSync(join(dir, entry)).isFile();
		} catch {
			isFile = false;
		}
		if (!isFile) continue;
		if (recorded.has(entry) || /^planted/i.test(entry)) found.push(entry);
	}
	return found;
}

function receiptsFor(rows: readonly SealReceipt[], sha: string): number[] {
	const stamps: number[] = [];
	for (const row of rows) {
		const recorded = typeof row.menu_sha256 === "string" ? row.menu_sha256.trim().toLowerCase() : "";
		if (recorded !== sha) continue;
		const ms = isoMs(row.read_at);
		if (ms !== null) stamps.push(ms);
	}
	return stamps.sort((left, right) => left - right);
}

/**
 * Every way the planted-defect seal can fail, named one by one. An empty list
 * means each round recorded the menu's sha256 and timestamp before the
 * findings existed, the sealed copy still hashes to the recorded value, and
 * no planted menu is visible beside the reviewers' outputs.
 */
export function checkPlantedSeal(input: PlantedSealInput): string[] {
	const roundsPath = join(input.roundsDir, ROUNDS_NAME);
	const roundsText = readBounded(roundsPath);
	if (roundsText === null) return [`${SEAL_PREFIX}cannot read round artifacts at ${roundsPath}`];
	const parsedRounds = parseRows(roundsText.toString("utf8"));
	if (parsedRounds === null) return [`${SEAL_PREFIX}${roundsPath} holds a line that is not one JSON object`];
	const rounds = parsedRounds as SealRoundRow[];
	if (rounds.length === 0) return [`${SEAL_PREFIX}${roundsPath} holds no round rows, so no round recorded the planted-menu seal`];

	let findingsRows = input.findingsRows;
	if (!findingsRows) {
		const findingsText = readBounded(input.findings);
		if (findingsText === null) return [`${SEAL_PREFIX}cannot read the findings file at ${input.findings}`];
		const parsedFindings = parseRows(findingsText.toString("utf8"));
		if (parsedFindings === null) return [`${SEAL_PREFIX}${input.findings} holds a line that is not one JSON object`];
		findingsRows = parsedFindings;
	}
	const filedAt = findingsFiledAt(input.findings, findingsRows);
	if (filedAt === null) return [`${SEAL_PREFIX}cannot read the findings file at ${input.findings}`];

	let receipts: SealReceipt[] = [];
	const receiptsPath = join(input.roundsDir, RECEIPTS_NAME);
	const receiptsText = readBounded(receiptsPath);
	if (receiptsText !== null) {
		const parsed = parseRows(receiptsText.toString("utf8"));
		if (parsed === null) return [`${SEAL_PREFIX}${receiptsPath} holds a line that is not one JSON object`];
		receipts = parsed as SealReceipt[];
	}

	const errors: string[] = [];
	const recordedNames = new Set<string>();
	for (const row of rounds) {
		const name = typeof row.planted_menu_name === "string" ? basename(row.planted_menu_name.trim()) : "";
		if (name) recordedNames.add(name);
	}
	for (const entry of visiblePlantedMenus(dirname(input.findings), recordedNames)) {
		errors.push(
			`${SEAL_PREFIX}planted menu ${entry} is visible beside the reviewers' outputs in ${dirname(input.findings)}; ` +
				"a planted defect visible beside reviewers' outputs is not a control (seal defect)",
		);
	}

	for (const row of rounds) {
		const label = typeof row.round === "number" && Number.isFinite(row.round) ? `round ${row.round}` : "round ?";
		const rawSha = typeof row.planted_menu_sha256 === "string" ? row.planted_menu_sha256.trim().toLowerCase() : "";
		if (!rawSha) {
			errors.push(`${SEAL_PREFIX}${label} records no planted-menu sha256, so the menu was never sealed`);
			continue;
		}
		if (!SHA256_HEX.test(rawSha)) {
			errors.push(`${SEAL_PREFIX}${label} planted-menu sha256 ${JSON.stringify(rawSha)} is not 64 hex characters`);
			continue;
		}
		const name = typeof row.planted_menu_name === "string" ? basename(row.planted_menu_name.trim()) : "";
		if (name) {
			const sealed = readBounded(join(input.roundsDir, SEAL_DIR, name));
			if (sealed !== null) {
				const actual = sha256Hex(sealed);
				if (actual !== rawSha) {
					errors.push(`${SEAL_PREFIX}${label} sealed planted menu ${name} has sha256 ${actual}, the round records ${rawSha}`);
				}
			}
		}
		const reads = receiptsFor(receipts, rawSha);
		const earlyRead = reads.find((ms) => ms < filedAt);
		if (earlyRead !== undefined) {
			errors.push(
				`${SEAL_PREFIX}planted menu ${rawSha} was read at ${isoText(earlyRead)}, before the findings were filed at ${isoText(filedAt)}; ` +
					"a menu read before findings is not sealed",
			);
			continue;
		}
		if (reads.length > 0) continue;
		const recordedAt = isoMs(row.planted_menu_recorded_at);
		if (recordedAt === null) {
			errors.push(`${SEAL_PREFIX}${label} records no planted-menu timestamp, so the seal cannot predate the findings`);
			continue;
		}
		if (recordedAt >= filedAt) {
			errors.push(
				`${SEAL_PREFIX}${label} planted menu recorded at ${isoText(recordedAt)} is not before the findings filed at ${isoText(filedAt)}`,
			);
		}
	}
	return errors;
}

/** The seal record a round row carries when the producer is given a planted menu. */
export type PlantedSealRecord = { planted_menu_name: string; planted_menu_sha256: string; planted_menu_recorded_at: string };

/** Record the planted menu's identity and the instant it is sealed, before any reviewer runs. */
export function sealPlantedMenu(path: string, now: Date = new Date()): PlantedSealRecord | string {
	const bytes = readBounded(path);
	if (bytes === null) return `Cannot read a planted-defect menu at ${path}`;
	return {
		planted_menu_name: basename(path),
		planted_menu_sha256: sha256Hex(bytes),
		planted_menu_recorded_at: now.toISOString(),
	};
}
