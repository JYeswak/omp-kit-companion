import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * kit-composer-state (COMPOSERTRUTH1, ompkit-hznvg): each fleet seat publishes whether its own composer holds a draft.
 *
 * The sentinel's reload/arm gate (respawn_seat.composer_empty) read the composer from a Tern screen capture and held
 * every seat whose screen layout it did not know as HELD_DRAFT. On 2026-10-22 five goal-mode seats with empty
 * composers never reloaded onto 0.2.69-0.2.71, and their own self-restarts rolled back the same way. omp gives a
 * seat's extension its live composer text (ctx.ui.getEditorText(), interactive TUI), so the seat reports it itself:
 * one JSON record per session file under ~/.local/state/omp-kit/composer/, rewritten at session start, at each turn
 * boundary and every COMPOSER_INTERVAL_MS, removed at shutdown. The record says whether a draft exists and carries a
 * sha256 digest and code-point count of it, never its text: RESUMEENTER1 (ompkit-fp72.120.16.215) lets a helper that
 * pasted a line prove the composer holds exactly that line before it presses Enter a second time. Every interactive
 * seat publishes (COMPOSERANY1, ompkit-eryua): the fleet opt-in used to decide it, so an omp pane outside a fleet
 * repo - Joshua's own tab - could never pass the restart helper's send readback. The record is digest-only, and every
 * reader already fails closed on a missing record, so widening the publisher widens no claim. Outside the interactive
 * TUI (RPC's getEditorText is "") nothing is published.
 */
export const COMPOSER_INTERVAL_MS = 5_000;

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
	return join(home, ".local", "state", "omp-kit", "composer", `${key}.json`);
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
	/** Accepted for callers that pass it (tests, seats); the publisher no longer consults the environment. */
	env?: Readonly<Record<string, string | undefined>>;
	now?: () => number;
	pid?: number;
}

export default async function kitComposerState(pi: ComposerStateApi, deps: ComposerStateDeps = {}): Promise<void> {
	const home = deps.home ?? homedir();
	const now = deps.now ?? Date.now;
	const pid = deps.pid ?? process.pid;
	let timer: unknown = null;
	let written: string | null = null;

	function publish(ctx: ComposerStateContext): void {
		try {
			if (ctx.mode !== "tui" || ctx.hasUI !== true || typeof ctx.ui?.getEditorText !== "function") return;
			const raw = ctx.sessionManager?.getSessionFile?.();
			if (typeof raw !== "string" || raw === "") return;
			let sessionFile = raw;
			try { sessionFile = realpathSync(raw); } catch { /* not on disk yet: the raw path is what Tern will report */ }
			const text = ctx.ui.getEditorText();
			const record: ComposerStateRecord = {
				schema: 1, session_file: sessionFile, pid, at: now(),
				empty: typeof text === "string" && text.trim() === "",
				idle: typeof ctx.isIdle === "function" ? ctx.isIdle() : null,
				sha256: typeof text === "string" ? createHash("sha256").update(text, "utf8").digest("hex") : null,
				chars: typeof text === "string" ? [...text].length : null,
			};
			const path = composerRecordPath(home, sessionFile);
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			const tmp = `${path}.${pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(record));
			renameSync(tmp, path);
			written = path;
		} catch {
			// A missed publish only means the reader falls back to its (fail-closed) screen check.
		}
	}

	/**
	 * COMPOSERANY1: publish for every interactive seat that has a session file, fleet member or not. The old
	 * fleet-opt-in gate made a restart helper fail its readback on any pane outside a fleet repo; the record is
	 * digest-only and readers fail closed, so there is nothing to withhold. Kept async so the event wiring and
	 * any caller that awaits a tick are unchanged.
	 */
	async function tick(ctx: ComposerStateContext): Promise<void> {
		publish(ctx);
	}

	pi.on("session_start", async (_event, ctx) => {
		await tick(ctx);
		if (timer === null && typeof ctx.setInterval === "function") timer = ctx.setInterval(() => tick(ctx), COMPOSER_INTERVAL_MS);
	});
	for (const event of ["agent_start", "agent_end", "session_switch"]) {
		pi.on(event, (_event, ctx) => tick(ctx));
	}
	pi.on("session_shutdown", (_event, ctx) => {
		if (timer !== null) {
			try { ctx.clearTimer?.(timer); } catch { /* cleared on shutdown anyway */ }
			timer = null;
		}
		if (written !== null) {
			try { rmSync(written, { force: true }); } catch { /* a stale record is rejected by its dead pid */ }
			written = null;
		}
	});
}
