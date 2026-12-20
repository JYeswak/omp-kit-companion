import { createHash } from "node:crypto";
import {
	closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { safePid } from "../src/kitlib/proc.ts";

/**
 * kit-composer-state (COMPOSERTRUTH1, ompkit-hznvg): each interactive seat reports whether its own composer holds a draft.
 *
 * The sentinel's reload/arm gate (respawn_seat.composer_empty) read the composer from a Tern screen capture and held
 * every seat whose screen layout it did not know as HELD_DRAFT. On 2026-10-22 five goal-mode seats with empty
 * composers never reloaded onto 0.2.69-0.2.71, and their own self-restarts rolled back the same way. omp gives a
 * seat's extension its live composer text (ctx.ui.getEditorText(), interactive TUI), so the seat reports it itself:
 * one JSON record per session file under ~/.local/state/omp-kit/composer/, sampled at turn boundaries and every
 * COMPOSER_INTERVAL_MS. Writes happen on change or at the heartbeat; the record is removed on clean shutdown.
 * It carries a draft's emptiness, sha256 and code-point count, never the text. A user-level seat registry enables
 * the observation independently of repository opt-in. It is inert outside the interactive TUI.
 */
export const COMPOSER_INTERVAL_MS = 5_000;

// Two samples give a 10 s steady-state heartbeat, with 5 s of slack for the readers' freshness bound.
const HEARTBEAT_SAMPLES = 2;
const STALE_MS = 15_000; // src/send.ts and respawn_seat.composer_record
const JSON_LIMIT = 64 * 1024;
const RECORD_NAME = /^[0-9a-f]{16}\.json(?:\.([1-9][0-9]{0,9})\.tmp)?$/;

function composerDirectory(home: string): string {
	return join(home, ".local", "state", "omp-kit", "composer");
}

function readSmallJson(path: string): Record<string, unknown> | null {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > JSON_LIMIT) return null;
		const bytes = Buffer.alloc(stat.size + 1);
		const read = readSync(fd, bytes);
		if (read !== stat.size) return null;
		const value: unknown = JSON.parse(bytes.toString("utf8", 0, read));
		return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
	} finally {
		closeSync(fd);
	}
}

function composerEnabled(home: string, env: Readonly<Record<string, string | undefined>>): boolean {
	const setting = env.OMP_KIT_COMPOSER_STATE;
	if (setting !== undefined) return setting === "on";
	try {
		// Same user-level registry as kit-inbox-wake. Its registration survives a pane's absence during restart.
		const registry = readSmallJson(env.CC_SEATS || join(home, ".local", "state", "omp-kit", "cc", "seats.v1.json"));
		return registry?.schema_version === "omp-kit.cc.seats.v1" && Array.isArray(registry.sessions);
	} catch {
		return false; // A stock install or an invalid registry does not enable draft hashing.
	}
}

function writerIsDead(pid: unknown): boolean {
	try {
		process.kill(safePid(pid), 0);
		return false;
	} catch (error) {
		// EPERM, malformed PIDs and unknown errors are not evidence of death.
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
}

function reapComposerRecords(dir: string, now: number): void {
	let names: string[];
	try {
		if (!lstatSync(dir).isDirectory()) return;
		names = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) {
		const match = RECORD_NAME.exec(name);
		if (!match) continue;
		const path = join(dir, name);
		try {
			const seen = lstatSync(path);
			if (!seen.isFile() || now - seen.mtimeMs <= STALE_MS) continue;
			let pid: unknown = match[1];
			if (pid === undefined) {
				const record = readSmallJson(path);
				if (record?.schema !== 1 || typeof record.at !== "number" || now - record.at <= STALE_MS) continue;
				pid = record.pid;
			}
			if (!writerIsDead(pid)) continue;
			// Avoid removing a replacement published after the candidate was inspected.
			const current = lstatSync(path);
			if (current.dev !== seen.dev || current.ino !== seen.ino || current.ctimeMs !== seen.ctimeMs) continue;
			rmSync(path);
		} catch {
			// A concurrently replaced or unreadable entry is not a reason to stop the session.
		}
	}
}

export interface ComposerStateRecord {
	schema: 1;
	/** Realpath of the omp session file this seat writes, as `tern inspect` reports it. */
	session_file: string;
	pid: number;
	/** Epoch milliseconds of this observation. */
	at: number;
	empty: boolean;
	idle: boolean | null;
	/** Hex sha256 of the composer text's UTF-8 bytes, untrimmed; null when omp returned no string. Never the text. */
	sha256: string | null;
	/** Unicode code points in the composer text (Python len()), untrimmed; null when omp returned no string. */
	chars: number | null;
}

/** Where the record for one session file lives: sha1 of its realpath, so the reader needs no listing. */
export function composerRecordPath(home: string, sessionFile: string): string {
	const key = createHash("sha1").update(sessionFile).digest("hex").slice(0, 16);
	return join(composerDirectory(home), `${key}.json`);
}

export interface ComposerStateContext {
	cwd: string;
	mode?: string;
	hasUI?: boolean;
	isIdle?: () => boolean;
	ui?: { getEditorText?: () => string };
	sessionManager?: { getSessionFile?: () => string | undefined };
	setInterval?: (callback: () => void, ms: number) => unknown;
	clearTimer?: (timer: unknown) => void;
}

export interface ComposerStateApi {
	on(event: string, handler: (event: never, ctx: ComposerStateContext) => unknown): void;
}

export interface ComposerStateDeps {
	home?: string;
	env?: Readonly<Record<string, string | undefined>>;
	now?: () => number;
	pid?: number;
}

function interactive(ctx: ComposerStateContext): ctx is ComposerStateContext & { ui: { getEditorText: () => string } } {
	return ctx.mode === "tui" && ctx.hasUI === true && typeof ctx.ui?.getEditorText === "function";
}

export default async function kitComposerState(pi: ComposerStateApi, deps: ComposerStateDeps = {}): Promise<void> {
	const home = deps.home ?? homedir();
	if (!composerEnabled(home, deps.env ?? process.env)) return;
	const now = deps.now ?? Date.now;
	const pid = deps.pid ?? process.pid;
	let timer: unknown = null;
	let written: { path: string; record: ComposerStateRecord } | null = null;
	let samplesSinceWrite = 0;

	function publish(ctx: ComposerStateContext, periodic = false): void {
		try {
			if (!interactive(ctx)) return;
			const raw = ctx.sessionManager?.getSessionFile?.();
			if (typeof raw !== "string" || raw === "") return;
			let sessionFile = raw;
			try { sessionFile = realpathSync(raw); } catch { /* not on disk yet: the raw path is what Tern will report */ }
			const text = ctx.ui.getEditorText();
			const hasText = typeof text === "string";
			const empty = hasText && text.trim() === "";
			const idle = typeof ctx.isIdle === "function" ? ctx.isIdle() : null;
			const sha256 = hasText ? createHash("sha256").update(text, "utf8").digest("hex") : null;
			let chars = null;
			if (hasText) {
				chars = 0;
				for (const _ of text) chars++;
			}
			const previous = written?.record;
			if (periodic) samplesSinceWrite++;
			if (previous?.session_file === sessionFile && previous.pid === pid && previous.empty === empty &&
				previous.idle === idle && previous.sha256 === sha256 && previous.chars === chars &&
				samplesSinceWrite < HEARTBEAT_SAMPLES) return;
			const record: ComposerStateRecord = { schema: 1, session_file: sessionFile, pid, at: now(), empty, idle, sha256, chars };
			const path = composerRecordPath(home, sessionFile);
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			const tmp = `${path}.${pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
			renameSync(tmp, path);
			written = { path, record };
			samplesSinceWrite = 0;
		} catch {
			// A missed publish only means the reader falls back to its (fail-closed) screen check.
		}
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		if (interactive(ctx)) reapComposerRecords(composerDirectory(home), now());
		publish(ctx);
		if (timer === null && typeof ctx.setInterval === "function") timer = ctx.setInterval(() => publish(ctx, true), COMPOSER_INTERVAL_MS);
	});
	for (const event of ["agent_start", "agent_end", "session_switch"]) {
		pi.on(event, (_event, ctx) => publish(ctx));
	}
	pi.on("session_shutdown", (_event, ctx) => {
		if (timer !== null) {
			try { ctx.clearTimer?.(timer); } catch { /* cleared on shutdown anyway */ }
			timer = null;
		}
		if (written !== null) {
			try { rmSync(written.path, { force: true }); } catch { /* a stale record is rejected by its dead pid */ }
			written = null;
		}
	});
}
