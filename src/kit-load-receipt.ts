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
const MAX_JOURNAL_TAIL = 256 * 1024;
const MAX_MANIFEST = 1024 * 1024;
const MAX_RECEIPT = 8192;

interface Activation {
	activationId: string;
	activatedAtMs: number;
}
interface Bundle {
	version: string;
	bundleSha256: string;
}
export interface KitLoadReceipt extends Activation, Bundle {
	schema: 1;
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
		const root = realpathSync(join(home, ".local", "opt", "omp-kit", "releases"));
		const release = join(root, version);
		const path = join(release, ENTRY);
		if (realpathSync(path) !== path) return null;
		const bytes = boundedFile(join(release, RELEASE_MANIFEST_NAME), MAX_MANIFEST);
		if (bytes === null) return null;
		const manifest = validateReleaseManifest(JSON.parse(bytes.toString("utf8")));
		const member = manifest.files.find(entry => entry.path === ENTRY);
		return manifest.version === version && member ? { version, path, bundleSha256: member.sha256 } : null;
	} catch { return null; }
}

/** Hash the immutable module path supplied by the running extension, never a profile link. */
export function loadedKitBundle(home: string, moduleUrl: string): Bundle | null {
	try {
		const path = fileURLToPath(moduleUrl);
		const version = path.split("/").at(-3) ?? "";
		const bundle = installedBundle(home, version);
		if (bundle === null || path !== bundle.path) return null;
		const bytes = boundedFile(path, MAX_MANIFEST);
		return bytes && createHash("sha256").update(bytes).digest("hex") === bundle.bundleSha256
			? { version, bundleSha256: bundle.bundleSha256 } : null;
	} catch { return null; }
}

function receiptPath(home: string, pid: number): string {
	return join(home, RECEIPT_DIRECTORY, `kit-load.${pid}.json`);
}

export function publishKitLoad(home: string, rawJournal: string, activation: Activation, bundle: Bundle): boolean {
	try {
		const sessionFile = realpathSync(rawJournal);
		const journal = lstatSync(sessionFile, { bigint: true });
		const proc = incarnationSync(process.pid);
		if (!journal.isFile() || !sessionFile.endsWith(".jsonl") || proc === null) return false;
		const path = receiptPath(home, proc.pid);
		const row: KitLoadReceipt = { schema: 1, pid: proc.pid, processStart: proc.start, sessionFile,
			sessionDevice: String(journal.dev), sessionInode: String(journal.ino), ...activation, ...bundle };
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

function journalActivation(receipt: KitLoadReceipt): Activation | null {
	return withRegularFile(receipt.sessionFile, fd => {
		const stat = fstatSync(fd, { bigint: true });
		if (String(stat.dev) !== receipt.sessionDevice || String(stat.ino) !== receipt.sessionInode) return null;
		const size = Number(stat.size);
		if (!Number.isSafeInteger(size)) return null;
		const offset = Math.max(0, size - MAX_JOURNAL_TAIL);
		const bytes = Buffer.allocUnsafe(size - offset);
		if (readInto(fd, bytes, 0, bytes.length, offset) !== bytes.length || bytes.at(-1) !== 10 || fstatSync(fd).size !== size) return null;
		const lines = bytes.toString("utf8").trimEnd().split("\n");
		if (offset > 0) lines.shift();
		// Parse backwards until the newest lifecycle boundary, not every message in the window.
		for (let i = lines.length - 1; i >= 0; i--) {
			const row: unknown = JSON.parse(lines[i]!);
			if (isRecord(row) && row.type === "custom" && (row.customType === "session_activation" || row.customType === "session_exit"))
				return kitActivation([row]);
		}
		return null;
	});
}

/** Missing, unbound, unsafe, or superseded evidence is not a version claim. */
export function readKitLoad(home: string, pid: number, expectedJournal?: string): KitLoadReceipt | null {
	if (!Number.isSafeInteger(pid) || pid < 1) return null;
	try {
		const raw = boundedFile(receiptPath(home, pid), MAX_RECEIPT, true);
		if (raw === null) return null;
		const row: unknown = JSON.parse(raw.toString("utf8"));
		if (!isRecord(row) || row.schema !== 1 || row.pid !== pid || typeof row.processStart !== "string" ||
			typeof row.sessionFile !== "string" || !isAbsolute(row.sessionFile) || !row.sessionFile.endsWith(".jsonl") ||
			typeof row.sessionDevice !== "string" || typeof row.sessionInode !== "string" ||
			typeof row.activationId !== "string" || !ACTIVATION_ID.test(row.activationId) ||
			typeof row.activatedAtMs !== "number" || !Number.isSafeInteger(row.activatedAtMs) ||
			typeof row.version !== "string" || !VERSION.test(row.version) ||
			typeof row.bundleSha256 !== "string" || !SHA256.test(row.bundleSha256)) return null;
		const receipt = row as unknown as KitLoadReceipt;
		if (expectedJournal !== undefined && receipt.sessionFile !== realpathSync(expectedJournal)) return null;
		if (installedBundle(home, receipt.version)?.bundleSha256 !== receipt.bundleSha256) return null;
		const activation = journalActivation(receipt);
		if (activation?.activationId !== receipt.activationId || activation.activatedAtMs !== receipt.activatedAtMs) return null;
		return incarnationSync(pid)?.start === receipt.processStart ? receipt : null;
	} catch { return null; }
}
