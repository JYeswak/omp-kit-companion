/**
 * FLOORANDON1a (ompkit-pyvf9): the andon stop-file state for the conveyor.
 *
 * J-2026-12-07-02: a defect must stop the line. The chief ran this as an
 * untracked `.triage/andon.py`; this module carries its state format so the kit
 * (never a seat's home directory) owns the logic that reads and acts on it.
 *
 * Directory `<result-dir>/andon/`:
 * - `ALL` is the whole line stopped; any other regular file name is one key's stop.
 * - `log.jsonl` holds one JSON row per stop and per release.
 * - A name starting with `.` is an interrupted write (`.<key>.tmp.<nonce>`), never a stop.
 *
 * Existence is the stop. A file is a stop when it holds the JSON record
 * {@link recordJsonStop} writes, or any text a seat wrote by hand, or bytes this
 * process cannot read at all. Hand-written, corrupt and unreadable files use the
 * file's mtime for `since` and `manual: <first 300 chars>` for `why`. A text or
 * corrupt `ALL` therefore stops everything: the format fails closed.
 *
 * A JSON file counts as a stop only when the full record validates: `event:"stop"`,
 * `key` equal to the file name, a parseable `at`, and typed
 * `bead`/`state`/`class`/`repeat`/`why`. A schema-invalid JSON body containing
 * `at` is read as manual with the mtime, never with the untrusted timestamp.
 *
 * The first record wins. A second stop of an open key appends a `duplicate: true`
 * row to `log.jsonl` and changes nothing else, so `since` (and the mean time to
 * restore) survives a hammering seat. A repeat stop writes `ALL` instead of the
 * key's file and keeps `bead` + `repeat:true` in the record.
 *
 * Writes are atomic and exclusive: write `.<key>.tmp.<nonce>`, `linkSync` it to
 * the key (`EEXIST` means the first record is kept), unlink the dot-file.
 * `renameSync` would overwrite and is wrong here.
 *
 * This module is state only. It parses no argv, spawns no process, and imports
 * nothing from `bead-pipeline.ts` (which imports it), so the 15-minute andon-age
 * reader can consume the same format without a cycle.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, linkSync } from "node:fs";
import { join } from "node:path";

export const ANDON_ALL = "ALL";
export const ANDON_LOG = "log.jsonl";
/** Directory name under the pipeline result dir. */
export const ANDON_DIRNAME = "andon";
/** Bytes read from a stop file; a JSON record longer than this reads as manual, which still stops the line. */
const READ_CAP_BYTES = 65536;
/** andon.py truncates hand-written text this way; the cap keeps one bad file out of the status line. */
const MANUAL_WHY_CHARS = 300;

export interface AndonRecord {
	/** File name: `ALL` or the key whose stop this is. */
	key: string;
	/** The JSON `at` for a valid record, the file mtime otherwise. */
	since: string;
	bead: string | null;
	state: string | null;
	class: string | null;
	repeat: boolean;
	why: string;
	/** Countermeasure bead named by this stop record; historical log rows do not bind it. */
	countermeasure: string | null;
	/** True when the file was not a valid JSON record: hand-written, corrupt or unreadable. */
	manual: boolean;
}

export interface AndonRead {
	dir: string;
	/** The andon directory is present. */
	exists: boolean;
	/** An existing directory or listed entry could not be inspected; consumers hold the line. */
	unreadable: string | null;
	allStopped: boolean;
	/** `ALL` first, then by key. */
	records: AndonRecord[];
}

/** The write shape. `key` is the file name; `repeat` redirects the write to `ALL`. */
export interface StopInput {
	key: string;
	bead?: string | null;
	state?: string | null;
	class?: string | null;
	repeat?: boolean;
	why?: string;
	countermeasure?: string | null;
	/** When set, the stop is a hand-written text stop with exactly this content. */
	manual?: string;
	at?: string;
}

export interface StopOutcome {
	/** False when an earlier record was kept (the duplicate path). */
	changed: boolean;
	/** The file the stop lives in: `ALL` for a repeat stop. */
	key: string;
	record: AndonRecord;
}

export interface AndonStopRow {
	key: string;
	since: string;
	why: string;
	/** The countermeasure bead with its tracker state, or null when the stop names none. */
	countermeasure: { bead: string; state: string | null } | null;
}

export interface AndonStatusData {
	/** UTC day the counts cover. */
	day: string;
	all_stopped: boolean;
	/** `ALL` first, then by key. */
	stopped: AndonStopRow[];
	/** Open bead stops; `ALL` is `all_stopped`, never counted. */
	capacity_held: number;
	stops_today: number;
	releases_today: number;
	mean_time_to_restore_s: number | null;
	repeat_stops_today: number;
	unreadable: string | null;
}

export interface AndonStatus extends AndonStatusData {
	text: string;
}

/** `<result-dir>/andon`: the one directory this module owns. */
export function andonDir(resultDir: string): string {
	return join(resultDir, ANDON_DIRNAME);
}

/** `2026-12-10T04:05:06Z`: ISO seconds, the frozen `at` spelling. */
export function isoSeconds(ms: number): string {
	return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

/** Why `key` may not be a stop file name, or null when it may. */
export function unsafeKeyReason(key: string): string | null {
	if (key === "") return "an empty key";
	if (key === "." || key === "..") return "a reserved name";
	if (key.startsWith(".")) return "a dot-name (a dot-name is an interrupted write, never a stop)";
	if (key.includes("/") || key.includes("\\") || key.includes("\0")) return "a path separator";
	if (key.length > 128) return "a name longer than 128 chars";
	return null;
}

/** True when the line is stopped for any reason, including a directory that cannot be listed. */
export function lineStopped(read: AndonRead): boolean {
	return read.unreadable !== null || read.allStopped || read.records.length > 0;
}

function readHead(path: string): string {
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(READ_CAP_BYTES);
		const read = readSync(fd, buffer, 0, READ_CAP_BYTES, 0);
		return buffer.subarray(0, read).toString("utf8");
	} finally {
		closeSync(fd);
	}
}

function manualWhy(raw: string): string {
	return `manual: ${raw.trim().slice(0, MANUAL_WHY_CHARS)}`;
}

function nullableString(value: unknown): value is string | null {
	return value === null || typeof value === "string";
}

/** The frozen record, fully typed; a JSON body that fails any clause reads as manual instead. */
interface StopJson {
	at: string;
	event: "stop";
	key: string;
	bead: string | null;
	state: string | null;
	class: string | null;
	repeat: boolean;
	why: string;
	countermeasure?: string;
}

function asStopJson(body: unknown, key: string): StopJson | null {
	if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
	const row = body as Record<string, unknown>;
	if (row["event"] !== "stop") return null;
	if (row["key"] !== key) return null;
	if (typeof row["at"] !== "string" || Number.isNaN(Date.parse(row["at"]))) return null;
	if (!nullableString(row["bead"]) || !nullableString(row["state"]) || !nullableString(row["class"])) return null;
	if (typeof row["repeat"] !== "boolean" || typeof row["why"] !== "string") return null;
	if (row["countermeasure"] !== undefined && typeof row["countermeasure"] !== "string") return null;
	return row as unknown as StopJson;
}

function recordFromJson(json: StopJson, key: string): AndonRecord {
	return {
		key,
		since: json.at,
		bead: json.bead,
		state: json.state,
		class: json.class,
		repeat: json.repeat,
		why: json.why,
		countermeasure: typeof json.countermeasure === "string" && json.countermeasure.trim() !== "" ? json.countermeasure : null,
		manual: false,
	};
}

function mtimeIso(path: string): string {
	try {
		return isoSeconds(statSync(path).mtimeMs);
	} catch {
		return isoSeconds(0);
	}
}

function readStopFile(dir: string, key: string): AndonRecord {
	const path = join(dir, key);
	let raw: string;
	try {
		raw = readHead(path);
	} catch {
		return { key, since: mtimeIso(path), bead: null, state: null, class: "manual", repeat: false, why: "manual: unreadable", countermeasure: null, manual: true };
	}
	let body: unknown;
	try {
		body = JSON.parse(raw) as unknown;
	} catch {
		return { key, since: mtimeIso(path), bead: null, state: null, class: "manual", repeat: false, why: manualWhy(raw), countermeasure: null, manual: true };
	}
	const json = asStopJson(body, key);
	if (json === null) {
		// An invalid body still names a stop, but its `at` is not trusted: the mtime is the evidence.
		return { key, since: mtimeIso(path), bead: null, state: null, class: "manual", repeat: false, why: manualWhy(raw), countermeasure: null, manual: true };
	}
	return recordFromJson(json, key);
}

/** Read stops; a missing directory is empty, but uninspectable entries fail closed. */
export function readAndon(dir: string): AndonRead {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? "";
		if (code === "ENOENT") return { dir, exists: false, unreadable: null, allStopped: false, records: [] };
		return { dir, exists: true, unreadable: `${code === "" ? "unlisted" : code}: ${(error as Error).message}`, allStopped: false, records: [] };
	}
	const records: AndonRecord[] = [];
	let unreadable: string | null = null;
	for (const name of names) {
		if (name === ANDON_LOG || name.startsWith(".")) continue;
		let regular: boolean;
		try {
			regular = lstatSync(join(dir, name)).isFile();
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			// A disappearing file is a normal concurrent release; an opaque entry is not evidence of a clear line.
			if (code !== "ENOENT") unreadable ??= `${code ?? "unstatable"}: ${(error as Error).message}`;
			continue;
		}
		if (!regular) continue;
		records.push(readStopFile(dir, name));
	}
	records.sort((left, right) => {
		if (left.key === ANDON_ALL) return right.key === ANDON_ALL ? 0 : -1;
		if (right.key === ANDON_ALL) return 1;
		return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
	});
	return { dir, exists: true, unreadable, allStopped: records.some((record) => record.key === ANDON_ALL), records };
}

/** Write `body` to `key` with link(2) exclusivity; returns false when an earlier record already holds the name. */
function writeExclusive(dir: string, key: string, body: string): boolean {
	const temp = join(dir, `.${key}.tmp.${randomUUID()}`);
	writeFileSync(temp, body, { flag: "wx" });
	try {
		linkSync(temp, join(dir, key));
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	} finally {
		try {
			unlinkSync(temp);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}

function defaultWhy(input: StopInput, key: string): string {
	if (input.why !== undefined && input.why.trim() !== "") return input.why.trim();
	const base = input.bead ? `${input.bead} ended ${input.state ?? "unknown"}` : `whole line stopped (${key})`;
	return input.repeat ? `${base}; REPEAT` : base;
}

function recordToStopOutcome(dir: string, key: string, record: AndonRecord, changed: boolean): StopOutcome {
	return { changed, key, record: changed ? record : readStopFile(dir, key) };
}

/** Write the JSON stop record for one key. Keeps the first record and appends one `duplicate` row for a second stop. */
export function recordJsonStop(dir: string, input: StopInput): StopOutcome {
	const reason = unsafeKeyReason(input.key);
	if (reason !== null) throw new Error(`refusing andon key ${JSON.stringify(input.key)}: ${reason}`);
	mkdirSync(dir, { recursive: true });
	const at = input.at ?? isoSeconds(Date.now());
	const record = {
		at,
		event: "stop" as const,
		key: input.key,
		bead: input.bead ?? null,
		state: input.state ?? null,
		class: input.class ?? null,
		repeat: input.repeat === true,
		why: defaultWhy(input, input.key),
		...(input.countermeasure === undefined || input.countermeasure === null ? {} : { countermeasure: input.countermeasure }),
	};
	const changed = writeExclusive(dir, input.key, JSON.stringify(record));
	appendFileSync(join(dir, ANDON_LOG), `${JSON.stringify(changed ? record : { ...record, duplicate: true })}\n`);
	return recordToStopOutcome(dir, input.key, recordFromJson(record, input.key), changed);
}

/** Write a hand-written text stop: any text a seat would have typed. Keeps the first record the same way. */
export function recordManualStop(dir: string, input: StopInput & { manual: string }): StopOutcome {
	const reason = unsafeKeyReason(input.key);
	if (reason !== null) throw new Error(`refusing andon key ${JSON.stringify(input.key)}: ${reason}`);
	mkdirSync(dir, { recursive: true });
	const at = input.at ?? isoSeconds(Date.now());
	const changed = writeExclusive(dir, input.key, input.manual);
	const row = {
		at,
		event: "stop" as const,
		key: input.key,
		bead: input.bead ?? null,
		state: input.state ?? null,
		class: input.class ?? "manual",
		repeat: false,
		why: manualWhy(input.manual),
		...(input.countermeasure === undefined || input.countermeasure === null ? {} : { countermeasure: input.countermeasure }),
	};
	appendFileSync(join(dir, ANDON_LOG), `${JSON.stringify(changed ? row : { ...row, duplicate: true })}\n`);
	const record: AndonRecord = { key: input.key, since: at, bead: input.bead ?? null, state: input.state ?? null, class: "manual", repeat: false, why: manualWhy(input.manual), countermeasure: row.countermeasure ?? null, manual: true };
	return recordToStopOutcome(dir, input.key, record, changed);
}

/**
 * Stop one key. `repeat` redirects the file to `ALL` (one release restores the line); a `manual` body
 * writes a hand-written stop instead of a JSON record.
 */
export function recordStop(dir: string, input: StopInput): StopOutcome {
	const key = input.repeat === true ? ANDON_ALL : input.key;
	const target: StopInput = { ...input, key };
	if (input.manual !== undefined) return recordManualStop(dir, { ...target, manual: input.manual });
	return recordJsonStop(dir, target);
}

interface LogRow {
	at?: unknown;
	event?: unknown;
	duplicate?: unknown;
	repeat?: unknown;
	stopped_s?: unknown;
}

function readLog(dir: string): LogRow[] {
	let text: string;
	try {
		text = readFileSync(join(dir, ANDON_LOG), "utf8");
	} catch {
		return [];
	}
	const rows: LogRow[] = [];
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		let body: unknown;
		try {
			body = JSON.parse(line) as unknown;
		} catch {
			continue;
		}
		if (body !== null && typeof body === "object" && !Array.isArray(body)) rows.push(body as LogRow);
	}
	return rows;
}

/**
 * Read the log into today's counts. `stops_today` counts one row per stop (duplicates excluded);
 * `mean_time_to_restore_s` averages the release rows' `stopped_s` and is null when none was released.
 */
function countLog(rows: LogRow[], day: string): Pick<AndonStatusData, "stops_today" | "releases_today" | "mean_time_to_restore_s" | "repeat_stops_today"> {
	const isDay = (row: LogRow): boolean => typeof row.at === "string" && row.at.startsWith(day);
	const stops = rows.filter((row) => row.event === "stop" && row.duplicate !== true && isDay(row));
	const releases = rows.filter((row) => row.event === "release" && isDay(row));
	const durations = releases.map((row) => row.stopped_s).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
	const mean = durations.length === 0 ? null : Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length);
	return {
		stops_today: stops.length,
		releases_today: releases.length,
		mean_time_to_restore_s: mean,
		repeat_stops_today: stops.filter((row) => row.repeat === true).length,
	};
}

/** The one-line summary plus one `STOPPED` line per stop (andon.py:139-149, without the planned-release split). */
export function statusLine(data: AndonStatusData): string {
	const mean = data.mean_time_to_restore_s === null ? "-" : `${data.mean_time_to_restore_s}s`;
	const lines = [
		`andon ${data.day}: ${data.stopped.length} stopped; stops today ${data.stops_today} (repeats ${data.repeat_stops_today}); releases ${data.releases_today}; mean time to restore ${mean}`,
	];
	for (const stop of data.stopped) {
		const countermeasure = stop.countermeasure === null ? "" : ` [countermeasure ${stop.countermeasure.bead}: ${stop.countermeasure.state ?? "unknown"}]`;
		lines.push(`  STOPPED ${stop.key} since ${stop.since}: ${stop.why}${countermeasure}`);
	}
	if (data.unreadable !== null) lines.push(`  UNREADABLE ${data.unreadable}; the line is stopped`);
	return lines.join("\n");
}

/**
 * Status for one result dir. `resolveCountermeasure` maps a countermeasure bead to its tracker state;
 * without a resolver a named countermeasure is reported with `state: null` rather than guessed.
 */
export function andonStatus(dir: string, resolveCountermeasure?: (bead: string) => string | null): AndonStatus {
	const read = readAndon(dir);
	const rows = readLog(dir);
	const day = new Date().toISOString().slice(0, 10);
	const stopped: AndonStopRow[] = read.records.map((record) => {
		// Historical log rows count transitions; only the current stop can name its countermeasure.
		const bead = record.countermeasure;
		return {
			key: record.key,
			since: record.since,
			why: record.why,
			countermeasure: bead === null ? null : { bead, state: resolveCountermeasure === undefined ? null : resolveCountermeasure(bead) },
		};
	});
	const data: AndonStatusData = {
		day,
		all_stopped: read.allStopped,
		stopped,
		capacity_held: read.records.filter((record) => record.key !== ANDON_ALL).length,
		...countLog(rows, day),
		unreadable: read.unreadable,
	};
	return { ...data, text: statusLine(data) };
}
