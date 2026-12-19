/** TERNDAEMON1 (ompkit-0ecw3r): which session the Tern daemon's panes run in, and whether the login keychain works there. */
import { join } from "node:path";
import { runSync } from "./kitlib/run.ts";

/** The facts the Tern-daemon check reads. Lock state only; no secret is read. */
export interface TernDaemonProbe {
	/** Every process row (pid, ppid, command), so the daemon and its parent can be found. */
	rows: readonly { pid: number; ppid: number; command: string }[];
	/** The pid running the doctor; its ancestry says whether it runs inside the daemon. */
	caller_pid: number;
	/** `launchctl managername` for the caller: "Aqua", "Background", or null when unreadable. */
	caller_session: string | null;
	/** `security show-keychain-info <login keychain>` exit code and output, or null when not run. */
	keychain: { rc: number; text: string } | null;
	/** `plutil -extract LimitLoadToSessionType raw` on the remote service's LaunchAgent plist; null/undefined when unreadable. */
	remote_service_session?: string | null;
}

export type TernDaemonVerdict = "OK" | "WARN" | "FAIL" | "UNVERIFIED";

export interface TernDaemonReport {
	verdict: TernDaemonVerdict;
	daemon_pid: number | null;
	started_by: "remote-service" | "launchd" | "other" | null;
	daemon_session: string | null;
	remote_service_session: string | null;
	caller_session: string | null;
	caller_in_daemon: boolean;
	keychain: "unlocked" | "locked" | "unobserved";
	reason: string;
	remedy: string | null;
}

export const KEYCHAIN_UNLOCK_REMEDY = "security unlock-keychain ~/Library/Keychains/login.keychain-db (type it in any Tern pane; it lasts until the next reboot or logout)";
export const REMOTE_SERVICE_PLIST_REMEDY = "set LimitLoadToSessionType to Aqua in ~/Library/LaunchAgents/so.stencil.tern.remote.plist and log out and back in";
const TERN_DAEMON = /(?:^|\/)tern daemon(?:\s|$)(?!stop)/;
const TERN_REMOTE_SERVE = /(?:^|\/)tern remote serve(?:\s|$)/;
const KEYCHAIN_LOCKED = /User interaction is not allowed|-25308|locked/i;

/** Pure: classify the daemon's session and the login keychain's usability from that session. */
export function classifyTernDaemon(probe: TernDaemonProbe): TernDaemonReport {
	const byPid = new Map(probe.rows.map((row) => [row.pid, row]));
	const daemons = probe.rows.filter((row) => TERN_DAEMON.test(row.command) && !/\s--login(?:\s|$)/.test(row.command));
	const keychain: TernDaemonReport["keychain"] = probe.keychain === null ? "unobserved" : probe.keychain.rc === 0 ? "unlocked" : KEYCHAIN_LOCKED.test(probe.keychain.text) ? "locked" : "unobserved";
	const remoteServiceSession = probe.remote_service_session ?? null;
	const base = { caller_session: probe.caller_session, remote_service_session: remoteServiceSession, keychain };
	if (daemons.length === 0) return { ...base, verdict: "UNVERIFIED", daemon_pid: null, started_by: null, daemon_session: null, caller_in_daemon: false, reason: "no `tern daemon` process found", remedy: null };
	const ancestors = new Set<number>();
	for (let pid: number | undefined = probe.caller_pid, hops = 0; pid && pid > 1 && hops < 64 && !ancestors.has(pid); hops++) {
		ancestors.add(pid);
		pid = byPid.get(pid)?.ppid;
	}
	const daemon = daemons.find((row) => ancestors.has(row.pid)) ?? daemons[0]!;
	const callerInDaemon = ancestors.has(daemon.pid);
	const parent = byPid.get(daemon.ppid);
	const startedBy: TernDaemonReport["started_by"] = parent && TERN_REMOTE_SERVE.test(parent.command) ? "remote-service" : daemon.ppid === 1 ? "launchd" : "other";
	const daemonSession = callerInDaemon ? probe.caller_session : startedBy === "remote-service" ? remoteServiceSession ?? "Background" : null;
	const facts = { ...base, daemon_pid: daemon.pid, started_by: startedBy, daemon_session: daemonSession, caller_in_daemon: callerInDaemon };
	const keychainObservable = callerInDaemon || probe.caller_session === "Background";
	if (daemonSession === "Background" && keychainObservable && keychain === "locked") return { ...facts, verdict: "FAIL", reason: "the daemon's panes run in the Background session and the login keychain is locked there: keychain-backed key helpers (Infisical, ci.py) fail, shown to agents as \"No API key for provider\"", remedy: KEYCHAIN_UNLOCK_REMEDY };
	if (remoteServiceSession === "Background") {
		const where = daemonSession === null ? "the daemon's session is not observable from this caller" : `the daemon's panes run in the ${daemonSession} session`;
		return { ...facts, verdict: "WARN", reason: `${where}: ~/Library/LaunchAgents/so.stencil.tern.remote.plist sets LimitLoadToSessionType to Background (a Tern update or \`tern remote install --user\` rewrote it)`, remedy: REMOTE_SERVICE_PLIST_REMEDY };
	}
	if (daemonSession === null) return { ...facts, verdict: "UNVERIFIED", reason: "the daemon's session is not observable from outside its panes; run the doctor from a Tern pane", remedy: null };
	if (daemonSession !== "Background") return { ...facts, verdict: "OK", reason: `the daemon's panes run in the ${daemonSession} session`, remedy: null };
	const why = keychainObservable && keychain === "unlocked" ? "the login keychain is unlocked there now, but locks again after a reboot or logout" : "the login keychain's state in that session is not observable from this caller";
	return { ...facts, verdict: "WARN", reason: `the daemon's panes run in the Background session (started by ${startedBy}); ${why}`, remedy: KEYCHAIN_UNLOCK_REMEDY };
}

/** A short leaf probe (launchctl, security): rc and combined output, or null when it did not exit in time. */
function runCapture(argv: readonly string[]): { rc: number; text: string } | null {
	try {
		const result = runSync(argv, { deadline_s: 5, max_output_bytes: 1 << 16 });
		if (result.rc === null) return null;
		const decoder = new TextDecoder();
		return { rc: result.rc, text: `${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}` };
	} catch {
		return null;
	}
}

/** Live probe from the caller's own session; null off macOS. `rows` is the caller's existing ps snapshot. */
export function collectTernDaemonProbe(home: string, rows: TernDaemonProbe["rows"]): TernDaemonProbe | null {
	if (process.platform !== "darwin") return null;
	const manager = runCapture(["/bin/launchctl", "managername"]);
	const plist = runCapture(["/usr/bin/plutil", "-extract", "LimitLoadToSessionType", "raw", join(home, "Library", "LaunchAgents", "so.stencil.tern.remote.plist")]);
	return {
		rows,
		caller_pid: process.pid,
		caller_session: manager && manager.rc === 0 ? manager.text.trim() || null : null,
		keychain: runCapture(["/usr/bin/security", "show-keychain-info", join(home, "Library", "Keychains", "login.keychain-db")]),
		remote_service_session: plist && plist.rc === 0 ? plist.text.trim() || null : null,
	};
}
