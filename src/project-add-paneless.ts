// NOAM2 (ompkit-tnqyr.6): the pane-less resume guards, kept out of the over-cap project-add.ts.
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { FleetWatchSession } from "./fleet-watch.ts";

export interface GuardRefusal { code: string; detail: string; remediation: string }

/**
 * A pane-less fleet-watch row (left by an interrupted `project add`) may only be resumed when it names
 * the same coordinator session and the same canonical repo. Both refusals are pure: they run before
 * any roster read, mint, write, turn-on, delivery or receipt.
 */
export function refusePaneLessResume(row: FleetWatchSession, session: string, repo: string): GuardRefusal | null {
	const stored = typeof row.repo === "string" && row.repo.trim() !== "" ? row.repo : "";
	let canonical: string | null = null;
	if (stored !== "" && isAbsolute(stored) && resolve(stored) === stored) {
		try { canonical = realpathSync(stored); } catch { canonical = null; }
	}
	if (canonical === null || canonical !== repo) {
		return { code: "PROJECT_FLEET_WATCH_INVALID",
			detail: `pane-less session ${session} is bound to ${canonical ?? JSON.stringify(stored || "(none)")}, not the requested repo ${repo}`,
			remediation: "Repair or remove the pane-less fleet-watch row; a resume may not rebind a session to another repo. The run changed nothing." };
	}
	const coordinator = typeof row.coordinatorSession === "string" && row.coordinatorSession.trim() !== "" ? row.coordinatorSession : session;
	if (coordinator !== session) {
		return { code: "PROJECT_FLEET_WATCH_INVALID",
			detail: `pane-less session ${session} names coordinator session ${JSON.stringify(coordinator)}`,
			remediation: `Repair the fleet-watch coordinatorSession for ${session} (or resume as ${coordinator}); the run changed nothing.` };
	}
	return null;
}