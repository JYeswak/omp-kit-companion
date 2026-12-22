import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_MANIFEST_NAME, validateReleaseManifest } from "./kit-release.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { incarnationSync } from "./kitlib/proc.ts";
import { readInto } from "./kitlib/positioned-read.ts";
import { isRecord } from "./type-guards.ts";

const ENTRY = "extensions/kit-upgrade-notice.ts";
const VERSION = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ACTIVATION_ID = /^[a-zA-Z0-9_-]{1,96}$/;
const JOURNAL_CHUNK = 64 * 1024;
const MAX_JOURNAL_ROW = 4 * 1024 * 1024;
const MAX_MANIFEST = 1024 * 1024;
const MAX_RECEIPT = 8192;

interface Activation {
	activationId: string;
	activatedAtMs: number;
}
interface Marker extends Activation {
	journalOffset: number;
	journalBytes: number;
	journalSha256: string;
}
interface Bundle {
	version: string;
	bundleSha256: string;
	manifestSha256: string;
}
export interface KitLoadReceipt extends Marker, Bundle {
	schema: 2;
	pid: number;
	processStart: string;
	sessionFile: string;
	sessionDevice: string;
	sessionInode: string;
}

// This namespace is already fenced from isolated updater children.
const RECEIPT_DIRECTORY = join(".local", "state", "omp-kit", "composer");

/** An exit after the latest activation means there is no active generation to attest. */
export function kitActivation(entries: readonly unknown[]): Activation | null {
	for (let i = entries.length - 1; i >= 0; i--) {
		const row = entries[i];
		if (!isRecord(row) || row.type !== "custom") continue;
		if (row.customType === "session_exit") return null;
		if (row.customType !== "session_activation") continue;
		const time = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
		return typeof row.id === "string" && ACTIVATION_ID.test(row.id) && Number.isFinite(time)
			? { activationId: row.id, activatedAtMs: time } : null;
	}
	return null;
}

function withRegularFile<T>(path: string, consume: (fd: number) => T): T | null {
	try {
		const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try { return fstatSync(fd).isFile() ? consume(fd) : null; }
		finally { closeSync(fd); }
	} catch { return null; }
}

function boundedFile(path: string, limit: number, privateRecord = false): Buffer | null {
	return withRegularFile(path, fd => {
		const stat = fstatSync(fd);
		if (stat.size === 0 || stat.size > limit) return null;
		if (privateRecord && (stat.uid !== process.geteuid?.() || (stat.mode & 0o077) !== 0 || stat.nlink !== 1)) return null;
		const bytes = Buffer.allocUnsafe(stat.size);
		return readInto(fd, bytes, 0, bytes.length, 0) === bytes.length ? bytes : null;
	});
}

function installedBundle(home: string, version: string): (Bundle & { path: string }) | null {
	if (!VERSION.test(version)) return null;
	try {
		const prefix = realpathSync(join(home, ".local", "opt", "omp-kit"));
		const proofRoot = join(prefix, "verified-releases");
		const proofDir = lstatSync(proofRoot);
		if (!proofDir.isDirectory() || proofDir.uid !== process.geteuid?.() || (proofDir.mode & 0o077) !== 0) return null;
		const proofBytes = boundedFile(join(proofRoot, `${version}.json`), MAX_RECEIPT, true);
		const proof: unknown = proofBytes && JSON.parse(proofBytes.toString("utf8"));
		if (!isRecord(proof) || proof.schema_version !== 1 || proof.version !== version ||
			typeof proof.manifest_sha256 !== "string" || !SHA256.test(proof.manifest_sha256) ||
			typeof proof.archive_sha256 !== "string" || !SHA256.test(proof.archive_sha256)) return null;
		const release = join(prefix, "releases", version);
		const path = join(release, ENTRY);
		if (realpathSync(path) !== path) return null;
		const bytes = boundedFile(join(release, RELEASE_MANIFEST_NAME), MAX_MANIFEST);
		if (bytes === null || sha256(bytes) !== proof.manifest_sha256) return null;
		const manifest = validateReleaseManifest(JSON.parse(bytes.toString("utf8")));
		const member = manifest.files.find(entry => entry.path === ENTRY);
		return manifest.version === version && member
			? { version, path, bundleSha256: member.sha256, manifestSha256: proof.manifest_sha256 } : null;
	} catch { return null; }
}

function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** Hash the immutable module path supplied by the running extension, never a profile link. */
export function loadedKitBundle(home: string, moduleUrl: string): Bundle | null {
	try {
		const path = fileURLToPath(moduleUrl);
		const version = path.split("/").at(-3) ?? "";
		const bundle = installedBundle(home, version);
		if (bundle === null || path !== bundle.path) return null;
		const bytes = boundedFile(path, MAX_MANIFEST);
		return bytes && sha256(bytes) === bundle.bundleSha256
			? { version, bundleSha256: bundle.bundleSha256, manifestSha256: bundle.manifestSha256 } : null;
	} catch { return null; }
}

function receiptPath(home: string, pid: number): string {
	return join(home, RECEIPT_DIRECTORY, `kit-load.${pid}.json`);
}

export function publishKitLoad(home: string, rawJournal: string, activation: Activation, bundle: Bundle): boolean {
	try {
		const sessionFile = realpathSync(rawJournal);
		const proc = incarnationSync(process.pid);
		if (!sessionFile.endsWith(".jsonl") || proc === null) return false;
		const row = withRegularFile(sessionFile, fd => {
			const stat = fstatSync(fd, { bigint: true });
			const marker = latestMarker(fd, 0, Number(stat.size));
			if (marker?.activationId !== activation.activationId || marker.activatedAtMs !== activation.activatedAtMs) return null;
			return { schema: 2, pid: proc.pid, processStart: proc.start, sessionFile,
				sessionDevice: String(stat.dev), sessionInode: String(stat.ino), ...marker, ...bundle } satisfies KitLoadReceipt;
		});
		if (row === null) return false;
		const path = receiptPath(home, proc.pid);
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		atomicReplaceBytes(path, Buffer.from(JSON.stringify(row)), { mode: 0o600, durability: "file" });
		return true;
	} catch { return false; }
}

/** Remove this process's own sidecar on orderly switch or shutdown. A crashed seat is fenced by its OS birth. */
export function retireKitLoad(home: string, activationId: string): void {
	try {
		const path = receiptPath(home, process.pid);
		const bytes = boundedFile(path, MAX_RECEIPT, true);
		const row: unknown = bytes && JSON.parse(bytes.toString("utf8"));
		if (isRecord(row) && row.pid === process.pid && row.activationId === activationId) unlinkSync(path);
	} catch { /* EOF/exit and the live incarnation check still reject retired generations. */ }
}

/** Walk the appended suffix in bounded blocks, stopping at the newest lifecycle record.
 * `lower` is a previously measured line boundary, not a sliding tail window. */
function latestMarker(fd: number, lower: number, size: number): Marker | null {
	if (!Number.isSafeInteger(size) || lower >= size) return null;
	const block = Buffer.allocUnsafe(Math.min(JOURNAL_CHUNK, size - lower));
	if (readInto(fd, block, 0, 1, size - 1) !== 1 || block[0] !== 10) return null;
	let lineEnd = size - 1;
	for (let end = lineEnd; end >= lower;) {
		const start = Math.max(lower, end - block.length);
		const span = end - start;
		if (readInto(fd, block, 0, span, start) !== span) return null;
		const segment = block.subarray(0, span);
		let delimiter = span;
		while (delimiter > 0 || (start === lower && delimiter === 0)) {
			delimiter = delimiter === 0 ? -1 : segment.lastIndexOf(10, delimiter - 1);
			if (delimiter < 0 && start > lower) break;
			const offset = start + delimiter + 1;
			const length = lineEnd - offset;
			if (length > MAX_JOURNAL_ROW) return null;
			if (length > 0) {
				let line = segment.subarray(delimiter + 1, delimiter + 1 + length);
				if (line.length !== length) {
					line = Buffer.allocUnsafe(length);
					if (readInto(fd, line, 0, length, offset) !== length) return null;
				}
				const row: unknown = JSON.parse(line.toString("utf8"));
				if (isRecord(row) && row.type === "custom" && (row.customType === "session_activation" || row.customType === "session_exit")) {
					const marker = kitActivation([row]);
					return marker && { ...marker, journalOffset: offset, journalBytes: length, journalSha256: sha256(line) };
				}
			}
			lineEnd = offset - 1;
			if (delimiter < 0 || (delimiter === 0 && start > lower)) break;
		}
		if (start === lower) break;
		end = start;
	}
	return null;
}

function sameAnchor(activation: Marker | null, receipt: KitLoadReceipt): boolean {
	return activation?.activationId === receipt.activationId && activation.activatedAtMs === receipt.activatedAtMs &&
		activation.journalOffset === receipt.journalOffset && activation.journalBytes === receipt.journalBytes &&
		activation.journalSha256 === receipt.journalSha256;
}

/** A rewritten journal (new inode) re-anchors only its one moved, byte-identical activation record. */
function reanchorMarker(fd: number, size: number, receipt: KitLoadReceipt): Marker | null {
	if (!Number.isSafeInteger(size) || size <= 0) return null;
	const chunk = Buffer.allocUnsafe(Math.min(JOURNAL_CHUNK, size));
	let carry: Buffer | null = null;
	let lineStart = 0;
	let latestMatch: Marker | null = null;
	let matches = 0;
	for (let position = 0; position < size;) {
		const length = Math.min(chunk.length, size - position);
		if (readInto(fd, chunk, 0, length, position) !== length) return null;
		let start = 0;
		for (let i = 0; i < length; i++) {
			if (chunk[i] !== 10) continue;
			const rowLength = (carry?.length ?? 0) + (i - start);
			if (rowLength > MAX_JOURNAL_ROW) return null;
			let line = chunk.subarray(start, i);
			if (carry !== null) {
				if (rowLength === carry.length) line = carry;
				else {
					line = Buffer.allocUnsafe(rowLength);
					carry.copy(line, 0);
					chunk.copy(line, carry.length, start, i);
				}
				carry = null;
			}
			if (rowLength > 0 && (line.includes('"session_activation"') || line.includes('"session_exit"'))) {
				const row: unknown = JSON.parse(line.toString("utf8"));
				if (isRecord(row) && row.type === "custom" &&
					(row.customType === "session_activation" || row.customType === "session_exit")) {
					const activation = kitActivation([row]);
					const marker = activation && { ...activation, journalOffset: lineStart, journalBytes: rowLength, journalSha256: sha256(line) };
					latestMatch = marker && marker.activationId === receipt.activationId &&
						marker.activatedAtMs === receipt.activatedAtMs && marker.journalBytes === receipt.journalBytes &&
						marker.journalSha256 === receipt.journalSha256 ? marker : null;
					if (latestMatch !== null) matches++;
				}
			}
			lineStart += rowLength + 1;
			start = i + 1;
		}
		if (start < length) {
			const remaining = chunk.subarray(start, length);
			if ((carry?.length ?? 0) + remaining.length > MAX_JOURNAL_ROW) return null;
			carry = carry === null ? Buffer.from(remaining) : Buffer.concat([carry, remaining]);
		}
		position += length;
	}
	if (carry !== null && carry.length > 0) return null;
	if (matches !== 1 || latestMatch === null || latestMatch.journalOffset === receipt.journalOffset) return null;
	return latestMatch;
}

/** Missing, unbound, unsafe, or superseded evidence is not a version claim. */
export function readKitLoad(home: string, pid: number, expectedJournal?: string): KitLoadReceipt | null {
	if (!Number.isSafeInteger(pid) || pid < 1) return null;
	try {
		const raw = boundedFile(receiptPath(home, pid), MAX_RECEIPT, true);
		if (raw === null) return null;
		const row: unknown = JSON.parse(raw.toString("utf8"));
		if (!isRecord(row) || row.schema !== 2 || row.pid !== pid || typeof row.processStart !== "string" ||
			typeof row.sessionFile !== "string" || !isAbsolute(row.sessionFile) || !row.sessionFile.endsWith(".jsonl") ||
			typeof row.sessionDevice !== "string" || typeof row.sessionInode !== "string" ||
			typeof row.activationId !== "string" || !ACTIVATION_ID.test(row.activationId) ||
			typeof row.activatedAtMs !== "number" || !Number.isSafeInteger(row.activatedAtMs) ||
			typeof row.version !== "string" || !VERSION.test(row.version) ||
			typeof row.bundleSha256 !== "string" || !SHA256.test(row.bundleSha256) ||
			typeof row.manifestSha256 !== "string" || !SHA256.test(row.manifestSha256) ||
			typeof row.journalOffset !== "number" || !Number.isSafeInteger(row.journalOffset) || row.journalOffset < 0 ||
			typeof row.journalBytes !== "number" || !Number.isSafeInteger(row.journalBytes) || row.journalBytes < 1 ||
			typeof row.journalSha256 !== "string" || !SHA256.test(row.journalSha256)) return null;
		const receipt = row as unknown as KitLoadReceipt;
		if (expectedJournal !== undefined && receipt.sessionFile !== realpathSync(expectedJournal)) return null;
		const installed = installedBundle(home, receipt.version);
		if (installed?.bundleSha256 !== receipt.bundleSha256 || installed.manifestSha256 !== receipt.manifestSha256) return null;
		const activation = withRegularFile(receipt.sessionFile, fd => {
			const stat = fstatSync(fd, { bigint: true });
			const device = String(stat.dev);
			const inode = String(stat.ino);
			if (device === receipt.sessionDevice && inode === receipt.sessionInode)
				return sameAnchor(latestMarker(fd, receipt.journalOffset, Number(stat.size)), receipt) ? receipt : null;
			const marker = reanchorMarker(fd, Number(stat.size), receipt);
			return marker === null ? null : { ...receipt, sessionDevice: device, sessionInode: inode,
				journalOffset: marker.journalOffset, journalBytes: marker.journalBytes, journalSha256: marker.journalSha256 };
		});
		if (activation === null) return null;
		return incarnationSync(pid)?.start === receipt.processStart ? activation : null;
	} catch { return null; }
}
