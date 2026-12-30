import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDead, probeIncarnationSync, type Incarnation } from "./kitlib/proc.ts";

/**
 * RESTARTIDLE1: the self-restart one-shot holds the seat's wake while it runs, so the pane can
 * reach the idle prompt the restart watcher needs. The hold is the same seat-keyed marker the
 * one-shot writes (`respawn-inflight-<session>-<block>.json` in the loop sentinel's state dir,
 * `{pid, started, at}`); this consumer only reads it, never writes or clears it.
 *
 * Active means: this seat resolves to exactly one roster session from registration evidence,
 * a marker exists under that key, its pid/started shape is valid, its `at` parses and is no
 * older than RESTART_HOLD_MAX_AGE_MS, and the recorded incarnation is not proven dead, reused
 * or zombie. Anything else — no Tern pane, no session, a missing, malformed or unreadable
 * marker, a missing/unparseable/stale `at`, a dead incarnation — reads inactive, failing open
 * to delivery so a seat is never deafened. Unknown liveness holds, mirroring the sentinel:
 * only proven dead/reused/zombie markers clear, and the age cap still bounds the hold.
 */

/** Sentinel state dir; mirrors respawn_seat.sentinel_state_dir (XDG_STATE_HOME else ~/.local/state). */
export function restartSentinelDir(home: string, env: Readonly<Record<string, string | undefined>>): string {
	const xdg = env.XDG_STATE_HOME;
	const base = xdg !== undefined && xdg !== "" ? xdg : join(home, ".local", "state");
	return join(base, "omp-kit-orchestration", "loop-sentinel");
}

/** Seat-keyed marker path; mirrors respawn_seat.inflight_marker_path exactly. */
export function inflightMarkerPath(dir: string, session: string, block: string): string {
	const safe = `${session}-${block}`.replace(/[^A-Za-z0-9_.-]/g, "_");
	return join(dir, `respawn-inflight-${safe}.json`);
}

/**
 * The seat's roster session from registration evidence, mirroring
 * respawn_seat.resolve_roster_session's pane step: the one sessions[] entry (or the chief
 * session) whose coordinatorPane/workerPanes names this block. Zero or disagreeing hits read
 * as no evidence (null). The transcript session file is never evidence. The tab-name step has
 * no evidence in an extension context and is not attempted.
 */
export function resolveHoldSession(watch: unknown, block: string): string | null {
	try {
		const names: string[] = [];
		const want = `tern:${block}`;
		const root = (typeof watch === "object" && watch !== null ? watch as Record<string, unknown> : {});
		const chief = root.chief;
		if (typeof chief === "object" && chief !== null) {
			const c = chief as Record<string, unknown>;
			if (c.pane === want && typeof c.session === "string" && c.session !== "") names.push(c.session);
		}
		const sessions = root.sessions;
		if (Array.isArray(sessions)) {
			for (const row of sessions) {
				if (typeof row !== "object" || row === null) continue;
				const panes: string[] = [];
				for (const key of ["coordinatorPane", "workerPanes"] as const) {
					const v = (row as Record<string, unknown>)[key];
					if (typeof v === "string") panes.push(v);
					else if (Array.isArray(v)) for (const p of v) if (typeof p === "string") panes.push(p);
				}
				if (!panes.includes(want)) continue;
				const s = (row as Record<string, unknown>).session ?? (row as Record<string, unknown>).name;
				if (typeof s === "string" && s !== "") names.push(s);
			}
		}
		return new Set(names).size === 1 ? names[0]! : null;
	} catch {
		return null;
	}
}

/**
 * Hard wall-clock bound on a restart hold. The producer's worst case is about 600 s pause
 * admission + 600 s idle wait + 180 s start (roughly 1380 s), so 1800 s covers a genuine run
 * while a hung one-shot or a marker leaked by a SIGKILLed respawn goes inactive instead of
 * deafening the seat for as long as the named pid lives.
 */
export const RESTART_HOLD_MAX_AGE_MS = 1800_000;

/** True when a live self-restart hold names this seat incarnation; false fails open to delivery. */
export function restartHoldActive(
	home: string,
	env: Readonly<Record<string, string | undefined>>,
	opts: {
		fleetWatch?: unknown;
		fleetWatchPath?: string;
		sentinelDir?: string;
		isDead?: (recorded: Incarnation) => boolean;
		/** Milliseconds since the epoch; default Date.now(). The extension passes its own clock. */
		nowMs?: number;
	} = {},
): boolean {
	const pane = env.TERN_PANE;
	if (!pane || !/^[1-9][0-9]*$/.test(pane)) return false;
	let watch = opts.fleetWatch;
	if (watch === undefined) {
		const fleetWatchPath = opts.fleetWatchPath ?? join(home, ".config", "omp-kit", "fleet-watch.json");
		try {
			watch = JSON.parse(readFileSync(fleetWatchPath, "utf8"));
		} catch {
			return false;
		}
	}
	const session = resolveHoldSession(watch ?? null, pane);
	if (session === null) return false;
	let doc: unknown;
	try {
		doc = JSON.parse(readFileSync(inflightMarkerPath(opts.sentinelDir ?? restartSentinelDir(home, env), session, pane), "utf8"));
	} catch {
		return false;
	}
	if (typeof doc !== "object" || doc === null) return false;
	const record = doc as Record<string, unknown>;
	const { pid, started, at } = record;
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff) return false;
	if (typeof started !== "string" || started.trim() === "") return false;
	if (typeof at !== "string") return false;
	const written = Date.parse(at);
	if (!Number.isFinite(written)) return false;
	if ((opts.nowMs ?? Date.now()) - written > RESTART_HOLD_MAX_AGE_MS) return false;
	const dead = opts.isDead ?? ((rec: Incarnation) => isDead(probeIncarnationSync(rec)));
	try {
		return !dead({ pid, start: started });
	} catch {
		return true;
	}
}
