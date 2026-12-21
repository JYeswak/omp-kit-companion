import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, renameSync, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { readJsonl } from "./kitlib/jsonl.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command } from "./commands.ts";
import type { Control, VerifyEvent } from "./verify-ledger.ts";

export const VERIFY_LEDGER_COMMAND: Command = {
	name: "ledger", argument: "rebind", mutation: true, runnable: false,
	description: "Recover verify ledger page identities after a volume migration using restored Time Machine originals. Only the latest page may have an exact backup prefix plus a valid appended tail. If originals are unavailable, --new-epoch archives the old evidence without trusting it.",
	usage: "verify ledger rebind --reason volume-migration (--original-dir PATH --original-source time-machine:ID | --new-epoch) [--dry-run] [--json]",
	flags: [
		{ name: "--reason", value: "volume-migration", description: "The supported repair reason; this is not a general-purpose overwrite" },
		{ name: "--original-dir", value: "PATH", description: "Separate directory containing the pre-migration Time Machine JSONL pages; opened read-only" },
		{ name: "--original-source", value: "time-machine:ID", description: "Backup snapshot identifier written into the rebind receipt" },
		{ name: "--new-epoch", description: "Archive replaced pages read-only and start a new ledger. Earlier coverage stays UNKNOWN; cannot be combined with originals." },
		{ name: "--dry-run", description: "Preview without changing registrations, archiving pages, or writing a receipt" },
	],
	example: "omp-kit verify ledger rebind --reason volume-migration --original-dir ./restored-evidence --original-source time-machine:2026-12-20-152450 --dry-run --json",
};

export interface LedgerRebindOptions {
	reason: "volume-migration";
	originalDir?: string;
	originalSource?: string;
	newEpoch?: boolean;
	dryRun?: boolean;
}

type Page = Control["pages"][number];
type Identity = Pick<Page, "dev" | "ino" | "size">;
interface Change {
	day: string;
	old: Identity;
	new: Identity;
	evidence: "sha-equal" | "prefix+tail";
	original_sha256: string;
	live_sha256: string;
}
interface Receipt {
	schema_version: "omp-kit.verify-ledger-rebind.v1";
	reason: "volume-migration";
	at: string;
	epoch: string;
	original_source: string;
	next_sequence: number;
	pages: Change[];
}
interface EpochReceipt {
	schema_version: "omp-kit.verify-ledger-new-epoch.v1";
	reason: "volume-migration";
	previous_epoch: string;
	new_epoch: string;
	coverage_start: string;
	pre_epoch_coverage: "UNKNOWN";
	control_sha256: string;
	pages: { day: string; registered: Identity; archived: Identity; sha256: string }[];
}

type RebindResult =
	| { status: "UNCHANGED" }
	| { status: "DRY_RUN"; receipt_path: null; receipt: Receipt | EpochReceipt }
	| { status: "REBOUND"; receipt_path: string; receipt: Receipt }
	| { status: "NEW_EPOCH"; archive_path: string; receipt_path: string; receipt: EpochReceipt }
	| { status: "REFUSED"; code: string; day?: string; detail?: string };

type LedgerRebind = (root: string | null, options: LedgerRebindOptions) => Promise<RebindResult>;
type LockedLedger = { directory: string; controlPath: string | null; control: Control | null; publish(control: Control): void };
interface LedgerAccess {
	withLedger(root: string, action: (ledger: LockedLedger) => RebindResult): Promise<RebindResult>;
	privateFile(path: string): Stats | null;
	validEvent(raw: unknown): raw is VerifyEvent;
	matchesRegisteredPage(page: Page, file: Stats): boolean;
	maxDayBytes: number;
	maxControlBytes: number;
	maxReadBytes: number;
	maxRecords: number;
}

class RebindRefusal extends Error {
	constructor(readonly code: string, readonly day?: string) { super(code); }
}
const identity = ({ dev, ino, size }: Identity): Identity => ({ dev, ino, size });
const sameIdentity = (a: Identity, b: Identity): boolean => a.dev === b.dev && a.ino === b.ino && a.size === b.size;
const sameVersion = (a: Stats, b: Stats): boolean =>
	sameIdentity(a, b) && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.uid === b.uid && a.mode === b.mode;

function pinnedBytes(path: string, info: Stats, day?: string): Buffer {
	// Size was bounded before opening. O_NONBLOCK also prevents a swapped FIFO from stalling the lock.
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		if (!sameVersion(fstatSync(fd), info)) throw new RebindRefusal("PAGE_CHANGED_DURING_REBIND", day);
		const bytes = Buffer.alloc(info.size);
		for (let offset = 0; offset < bytes.length;) {
			const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
			if (read === 0) throw new RebindRefusal("PAGE_CHANGED_DURING_REBIND", day);
			offset += read;
		}
		if (!sameVersion(fstatSync(fd), info)) throw new RebindRefusal("PAGE_CHANGED_DURING_REBIND", day);
		return bytes;
	} finally { closeSync(fd); }
}

function proveBytes(access: LedgerAccess, originalDir: string, p: ObservedPage, latest: string): Change {
	const day = p.registered.day, originalPath = join(originalDir, `${day}.jsonl`);
	const original = access.privateFile(originalPath);
	if (!original || (original.dev === p.info.dev && original.ino === p.info.ino)) throw new RebindRefusal("EVIDENCE_UNVERIFIED", day);
	if (original.size === 0 || original.size > p.info.size || (original.size < p.info.size && day !== latest)) {
		throw new RebindRefusal("CONTENT_MISMATCH", day);
	}
	const oldBytes = pinnedBytes(originalPath, original, day), liveBytes = pinnedBytes(p.path, p.info, day);
	const original_sha256 = createHash("sha256").update(oldBytes).digest("hex");
	const live_sha256 = createHash("sha256").update(liveBytes).digest("hex");
	const equal = original.size === p.info.size;
	if (equal ? original_sha256 !== live_sha256 : oldBytes.at(-1) !== 10 || !liveBytes.subarray(0, original.size).equals(oldBytes)) {
		throw new RebindRefusal("CONTENT_MISMATCH", day);
	}
	return { day, old: identity(p.registered), new: identity(p.info), evidence: equal ? "sha-equal" : "prefix+tail", original_sha256, live_sha256 };
}

type ObservedPage = { registered: Page; path: string; info: Stats };
function observePages(access: LedgerAccess, directory: string, control: Control, requireSizeMatch = true): ObservedPage[] {
	const pages: ObservedPage[] = [], names = new Set<string>();
	let bytes = 0;
	for (const registered of control.pages) {
		const { day } = registered, name = `${day}.jsonl`, path = join(directory, name);
		if (names.has(name)) throw new RebindRefusal("CONTROL_DUPLICATE_PAGE", day);
		const info = access.privateFile(path);
		if (!info) throw new RebindRefusal("PAGE_MISSING", day);
		if (requireSizeMatch && info.size !== registered.size) throw new RebindRefusal("PAGE_SIZE_CHANGED", day);
		bytes += info.size;
		if (info.size > access.maxDayBytes || bytes > access.maxReadBytes) throw new RebindRefusal("PAGE_READ_LIMIT", day);
		names.add(name);
		pages.push({ registered, path, info });
	}
	const dir = opendirSync(directory);
	try {
		for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
			if (!names.delete(entry.name)) throw new RebindRefusal("PAGE_UNREGISTERED", entry.name);
		}
	} finally { dir.closeSync(); }
	if (names.size !== 0) throw new RebindRefusal("PAGE_MISSING", names.values().next().value?.slice(0, 10));
	return pages;
}

function validateEvents(access: LedgerAccess, pages: ObservedPage[], next: number): void {
	const attempts = new Map<number, { id: string; digest: string; day: string; begin: boolean; final: boolean }>();
	const ids = new Map<string, number>();
	let records = 0, begins = 0, first = next;
	for (const { registered: { day }, path, info } of pages) {
		const result = readJsonl(path, { maxBytes: access.maxDayBytes });
		if (result.missing) throw new RebindRefusal("PAGE_MISSING", day);
		if (result.more || result.errors.length || result.pending_tail_bytes || !result.rows.length) throw new RebindRefusal("PAGE_PARSE_ERROR", day);
		if (!result.cursor || !sameIdentity({ ...result.cursor, size: result.cursor.offset }, info)) throw new RebindRefusal("PAGE_CHANGED_DURING_REBIND", day);
		for (const row of result.rows) {
			if (++records > access.maxRecords) throw new RebindRefusal("RECORD_LIMIT", day);
			if (!access.validEvent(row) || new Date(row.at).toISOString().slice(0, 10) !== day) throw new RebindRefusal("INVALID_EVENT", day);
			const { sequence, id, begin_digest, phase } = row;
			const bound = ids.get(id), known = attempts.get(sequence);
			if (sequence >= next || (bound !== undefined && bound !== sequence)
				|| (known && (known.id !== id || known.digest !== begin_digest || (phase === "begin" && known.begin) || (phase === "finalize" && known.final)))) {
				throw new RebindRefusal("PAGE_SEQUENCE_DISCONTINUOUS", day);
			}
			const attempt = known ?? { id, digest: begin_digest, day, begin: false, final: false };
			if (!known) { attempts.set(sequence, attempt); ids.set(id, sequence); }
			if (phase === "begin") { attempt.begin = true; begins++; first = Math.min(first, sequence); }
			if (phase === "finalize") attempt.final = true;
		}
	}
	// Only begin allocates a number. Follow-ups reuse it, and retention can drop the oldest begins.
	for (const [sequence, attempt] of attempts) {
		if (sequence >= first && !attempt.begin) throw new RebindRefusal("PAGE_SEQUENCE_DISCONTINUOUS", attempt.day);
	}
	if (begins !== next - first) throw new RebindRefusal("PAGE_SEQUENCE_DISCONTINUOUS", pages.at(-1)?.registered.day);
}

const MIGRATION_EPOCH = "volume-migration-";
export const hasUnknownPriorVerifyEpoch = (epoch: string): boolean => epoch.startsWith(MIGRATION_EPOCH);

function ownedDirectory(path: string): Stats | undefined {
	const info = lstatSync(path, { throwIfNoEntry: false });
	if (info && (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)) {
		throw new RebindRefusal("EPOCH_DIRECTORY_UNSAFE");
	}
	return info;
}

function requireEmptyDirectory(path: string): void {
	const dir = opendirSync(path);
	try { if (dir.readSync()) throw new RebindRefusal("EPOCH_ACTIVE_DIRECTORY_NOT_EMPTY"); }
	finally { dir.closeSync(); }
}

function syncDirectory(path: string): void {
	const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try { fsyncSync(fd); } finally { closeSync(fd); }
}

function startNewEpoch(access: LedgerAccess, ledger: LockedLedger, control: Control, controlPath: string, dryRun: boolean): RebindResult {
	const state = access.privateFile(controlPath);
	if (!state || state.size > access.maxControlBytes) throw new RebindRefusal("CONTROL_MISSING_OR_INVALID");
	const oldControl = pinnedBytes(controlPath, state);
	const control_sha256 = createHash("sha256").update(oldControl).digest("hex");
	const new_epoch = `${MIGRATION_EPOCH}${control_sha256}`;
	const archive_path = join(dirname(controlPath), `archive-${control_sha256}`);
	const receipt_path = join(archive_path, "receipt.json"), archiveControl = join(archive_path, "control.json");
	const archivedPages = join(archive_path, basename(ledger.directory));
	const archiveDir = ownedDirectory(archive_path);
	const resume = archiveDir !== undefined && ownedDirectory(archivedPages) !== undefined;
	const liveDir = ownedDirectory(ledger.directory);
	if (resume && liveDir) requireEmptyDirectory(ledger.directory);
	if (!resume && !liveDir) throw new RebindRefusal("EPOCH_ACTIVE_DIRECTORY_MISSING");
	const pages = observePages(access, resume ? archivedPages : ledger.directory, control, false);
	if (!resume && pages.every(page => access.matchesRegisteredPage(page.registered, page.info))) throw new RebindRefusal("EPOCH_RESET_NOT_NEEDED");

	let coverage_start = new Date().toISOString(), savedReceipt: Buffer | null = null;
	if (resume) {
		const saved = access.privateFile(receipt_path);
		if (!saved || saved.size > access.maxControlBytes * 2) throw new RebindRefusal("EPOCH_ARCHIVE_INVALID");
		savedReceipt = pinnedBytes(receipt_path, saved);
		let stored: Partial<EpochReceipt> | null;
		try { stored = JSON.parse(savedReceipt.toString("utf8")); }
		catch { throw new RebindRefusal("EPOCH_ARCHIVE_INVALID"); }
		if (typeof stored?.coverage_start !== "string" || !Number.isFinite(Date.parse(stored.coverage_start))) throw new RebindRefusal("EPOCH_ARCHIVE_INVALID");
		coverage_start = stored.coverage_start;
	}
	const receipt: EpochReceipt = { schema_version: "omp-kit.verify-ledger-new-epoch.v1", reason: "volume-migration", previous_epoch: control.epoch,
		new_epoch, coverage_start, pre_epoch_coverage: "UNKNOWN", control_sha256, pages: pages.map(({ registered, path, info }) => {
			if (info.nlink !== 1) throw new RebindRefusal("EPOCH_PAGE_HARDLINKED", registered.day);
			return { day: registered.day, registered: identity(registered), archived: identity(info),
				sha256: createHash("sha256").update(pinnedBytes(path, info, registered.day)).digest("hex") };
		}) };
	const receiptBytes = Buffer.from(`${JSON.stringify(receipt)}\n`);
	if (savedReceipt) {
		const savedControl = access.privateFile(archiveControl);
		if (!savedControl || savedControl.size !== oldControl.length || !savedReceipt.equals(receiptBytes)
			|| !pinnedBytes(archiveControl, savedControl).equals(oldControl)) {
			throw new RebindRefusal("EPOCH_ARCHIVE_INVALID");
		}
	}
	if (dryRun) return { status: "DRY_RUN", receipt_path: null, receipt };
	if (!resume) {
		if (!archiveDir) mkdirSync(archive_path, { mode: 0o700 });
		const writeOptions = { mode: 0o400, durability: "full" } as const;
		atomicReplaceBytes(archiveControl, oldControl, writeOptions);
		atomicReplaceBytes(receipt_path, receiptBytes, writeOptions);
		syncDirectory(dirname(controlPath));
	}
	for (const { registered, path, info } of pages) {
		const after = access.privateFile(path);
		if (!after || !sameVersion(info, after)) throw new RebindRefusal("PAGE_CHANGED_DURING_REBIND", registered.day);
	}
	// The old control is authoritative until publication. If interrupted after the rename, the
	// old control leads a retry to the same archive; its exact manifest and bytes must still match.
	if (!resume) renameSync(ledger.directory, archivedPages);
	for (const { registered } of pages) chmodSync(join(archivedPages, `${registered.day}.jsonl`), 0o400);
	chmodSync(archivedPages, 0o500);
	chmodSync(archive_path, 0o500);
	syncDirectory(archivedPages);
	syncDirectory(archive_path);
	if (!resume || !liveDir) mkdirSync(ledger.directory, { mode: 0o700 });
	syncDirectory(dirname(ledger.directory));
	ledger.publish({ ...control, epoch: new_epoch, coverage_floor: coverage_start, next_sequence: 1, pages: [] });
	return { status: "NEW_EPOCH", archive_path, receipt_path, receipt };
}

export function createLedgerRebind(access: LedgerAccess): LedgerRebind {
	return async (root: string | null, options: LedgerRebindOptions): Promise<RebindResult> => {
		const { reason, originalDir, originalSource, newEpoch, dryRun } = options;
		if (reason !== "volume-migration" || (newEpoch && (originalDir !== undefined || originalSource !== undefined))
			|| (originalDir === undefined) !== (originalSource === undefined)
			|| (originalDir !== undefined && (!isAbsolute(originalDir) || resolve(originalDir) !== originalDir))
			|| (originalSource !== undefined && (originalSource.length > 160 || !/^time-machine:[A-Za-z0-9._-]+$/.test(originalSource)))) {
			return { status: "REFUSED", code: "INVALID_FLAG" };
		}
		if (root === null) return { status: "REFUSED", code: "STATE_ROOT_UNAVAILABLE" };
		try {
			return await access.withLedger(root, ledger => {
				const { directory, controlPath, control, publish } = ledger;
				if (!control || !controlPath) throw new RebindRefusal("CONTROL_MISSING_OR_INVALID");
				if (newEpoch) return startNewEpoch(access, ledger, control, controlPath, dryRun === true);
				if (!ownedDirectory(directory)) throw new RebindRefusal("LEDGER_DIRECTORY_MISSING");
				const pages = observePages(access, directory, control);
				const replaced = pages.filter(page => !sameIdentity(page.registered, page.info));
				if (!replaced.length) return { status: "UNCHANGED" };
				if (!originalDir || !originalSource) throw new RebindRefusal("EVIDENCE_UNVERIFIED", replaced[0]?.registered.day);
				const originals = lstatSync(originalDir, { throwIfNoEntry: false });
				if (!originals?.isDirectory()) throw new RebindRefusal("EVIDENCE_UNVERIFIED", replaced[0]?.registered.day);
				const latest = pages.reduce((max, page) => page.registered.day > max ? page.registered.day : max, "");
				const changes = replaced.map(page => proveBytes(access, originalDir, page, latest));
				validateEvents(access, pages, control.next_sequence);
				const receipt: Receipt = { schema_version: "omp-kit.verify-ledger-rebind.v1", reason, at: new Date().toISOString(),
					epoch: control.epoch, original_source: originalSource, next_sequence: control.next_sequence, pages: changes };
				const receipt_path = dryRun ? null : join(dirname(controlPath), `rebind-${randomUUID()}.json`);
				// Persist the proposed bindings first. A receipt alone is not proof of publication; control is authoritative.
				if (receipt_path) atomicReplaceBytes(receipt_path, Buffer.from(`${JSON.stringify(receipt)}\n`), { mode: 0o600, durability: "full" });
				for (const { registered, path, info } of pages) {
					const after = access.privateFile(path);
					if (!after || !sameVersion(info, after)) throw new RebindRefusal("PAGE_CHANGED_DURING_REBIND", registered.day);
				}
				if (!receipt_path) return { status: "DRY_RUN", receipt_path, receipt };
				const changed = new Map(changes.map(change => [change.day, change.new]));
				publish({ ...control, pages: control.pages.map(page => ({ ...page, ...changed.get(page.day) })) });
				return { status: "REBOUND", receipt_path, receipt };
			});
		} catch (error) {
			if (error instanceof RebindRefusal) return { status: "REFUSED", code: error.code, ...(error.day === undefined ? {} : { day: error.day }) };
			return { status: "REFUSED", code: "REBIND_IO_ERROR", detail: error instanceof Error ? error.message : String(error) };
		}
	};
}

export async function runLedgerRebindCommand(request: ParsedCommand, root: string | null, rebind: LedgerRebind): Promise<CliResult> {
	const flags = request.flags;
	const originalDir = flags.get("--original-dir"), originalSource = flags.get("--original-source");
	const result: RebindResult = request.argument === "rebind" && flags.get("--reason") === "volume-migration"
		? await rebind(root, { reason: "volume-migration", dryRun: flags.has("--dry-run"), newEpoch: flags.has("--new-epoch"),
			...(typeof originalDir === "string" ? { originalDir: resolve(originalDir) } : {}),
			...(typeof originalSource === "string" ? { originalSource } : {}) })
		: { status: "REFUSED", code: "INVALID_FLAG" };
	if (result.status === "REFUSED") return { code: 2, data: result, verification: "NOT_RUN", errors: [{ code: result.code,
		message: `Verify ledger rebind refused${result.day ? ` for ${result.day}` : ""}${result.detail ? `: ${result.detail}` : ""}.`,
		remediation: result.code === "INVALID_FLAG" || result.code === "EVIDENCE_UNVERIFIED"
			? "Use verify ledger rebind --reason volume-migration --original-dir PATH --original-source time-machine:ID --dry-run. If originals are unavailable and a fresh epoch is authorized, use --new-epoch instead of both original flags."
			: "Check the registered ledger and backup pages; do not edit control.json or substitute unproven evidence." }] };
	const text = result.status === "UNCHANGED" ? "No verify ledger pages need rebinding."
		: result.status === "DRY_RUN" ? `Would ${"new_epoch" in result.receipt ? "archive" : "rebind"} ${result.receipt.pages.length} verify ledger page(s).`
		: result.status === "NEW_EPOCH" ? `Archived ${result.receipt.pages.length} verify ledger page(s). Earlier coverage is UNKNOWN. Receipt: ${result.receipt_path}`
		: `Rebound ${result.receipt.pages.length} verify ledger page(s). Receipt: ${result.receipt_path}`;
	return { code: 0, data: request.json ? result : { text }, verification: "PERFORMED" };
}
