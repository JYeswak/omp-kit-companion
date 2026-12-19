import { expect, test } from "bun:test";
import { inspectOmpSessions, parsePsProcesses, parseTmuxPanes, sessionProfile, type SessionInstall, type SessionProcess } from "../../src/session-doctor.ts";
import { classifyTernDaemon, KEYCHAIN_UNLOCK_REMEDY, type TernDaemonProbe } from "../../src/tern-daemon-doctor.ts";
import type * as SessionDoctor from "../../src/session-doctor.ts";

const components = (agents: number): SessionInstall[] => [
	{ label: "OMP package", path: "/omp/package", version: "18.5.0", installed_at_epoch_ms: 1000 },
	{ label: "kit plugin", path: "/kit/plugin", version: "0.2.3", installed_at_epoch_ms: 2000 },
	{ label: "~/.agents/AGENTS.md", path: "/fixture/user-home/.agents/AGENTS.md", version: null, installed_at_epoch_ms: agents },
];

const process = (start: number): SessionProcess => ({
	pid: 42,
	ppid: 1,
	command: "bun /fixture/user-home/.bun/bin/omp --profile claude",
	start_epoch_ms: start,
	start_text: "Sat Oct 3 10:00:00 2026",
});

test("session inventory parses OMP processes and tmux panes", () => {
	const ps = " 42 1 Sat Oct  3 10:00:00 2026 bun /fixture/user-home/.bun/bin/omp --profile claude\n 43 1 Sat Oct  3 10:00:01 2026 /bin/zsh -l";
	const tmux = "omp-test 0.1\t42\tomp --profile claude\n";
	expect(parsePsProcesses(ps)).toHaveLength(1);
	expect(parsePsProcesses(ps)[0]?.pid).toBe(42);
	expect(parseTmuxPanes(tmux)).toEqual([{ pane: "omp-test 0.1", pid: 42, start_command: "omp --profile claude" }]);
});

test("session started after all install markers is CURRENT and names its pane", () => {
	const report = inspectOmpSessions({ processes: [process(3000)], panes: [{ pane: "omp-test 0.1", pid: 42, start_command: "omp --profile claude" }], components: components(2500), now_epoch_ms: 4000 });
	const session = report.sessions[0]!;
	expect(session.verdict).toBe("CURRENT");
	expect(session.pane).toBe("omp-test 0.1");
	expect(session.predates).toEqual([]);
	expect(report.text).toContain("kit plugin 0.2.3");
});

test("touching AGENTS.md flips a current session to STALE with the marker named", () => {
	const report = inspectOmpSessions({ processes: [process(3000)], panes: [], components: components(3500), now_epoch_ms: 4000 });
	const session = report.sessions[0]!;
	expect(session.verdict).toBe("STALE");
	expect(session.predates).toEqual(["~/.agents/AGENTS.md"]);
	expect(report.text).toContain("predates ~/.agents/AGENTS.md");
});

test("missing install evidence is UNVERIFIED instead of falsely CURRENT", () => {
	const report = inspectOmpSessions({ processes: [process(3000)], panes: [], components: [{ ...components(2500)[0]!, installed_at_epoch_ms: null }, ...components(2500).slice(1)], now_epoch_ms: 4000 });
	expect(report.sessions[0]?.verdict).toBe("UNVERIFIED");
	expect(report.sessions[0]?.reason).toContain("OMP package");
});

test("NTMPROF1: profile flag is extracted and missing profiles are flagged", () => {
	expect(sessionProfile("omp --profile claude")).toBe("claude");
	expect(sessionProfile("omp --profile muse --model x")).toBe("muse");
	expect(sessionProfile("/bin/omp --profile codex")).toBe("codex");
	expect(sessionProfile("omp -p")).toBeNull();
	expect(sessionProfile("omp --model opus")).toBeNull();
});

// TERNDAEMON1 (ompkit-0ecw3r): process tree of 2026-12-19, daemon 49974 under `tern remote serve` 47010, doctor in a pane.
const daemonRows = (daemonParent: number) => [
	{ pid: 47010, ppid: 1, command: "/Applications/Tern.app/Contents/MacOS/tern remote serve --user --state-dir /fixture/Tern" },
	{ pid: 49974, ppid: daemonParent, command: "/Applications/Tern.app/Contents/MacOS/tern daemon --socket /fixture/Tern/daemon.sock" },
	{ pid: 50001, ppid: 49974, command: "/bin/zsh -l" },
	{ pid: 50002, ppid: 50001, command: "bun omp-kit doctor --scope sessions --json" },
];
const LOCKED = { rc: 36, text: "security: SecKeychainCopySettings /fixture/login.keychain-db: User interaction is not allowed." };
const UNLOCKED = { rc: 0, text: "Keychain \"/fixture/login.keychain-db\" no-timeout" };
const probe = (over: Partial<TernDaemonProbe>): TernDaemonProbe => ({ rows: daemonRows(47010), caller_pid: 50002, caller_session: "Background", keychain: LOCKED, ...over });

// The planted case loads the session doctor through SESSION_DOCTOR_MODULE so
// `sh scripts/plant-parent.sh src/session-doctor.ts SESSION_DOCTOR_MODULE -- ...`
// replays it against the pre-change module, where no tern_daemon is reported.
test("TERNDAEMON1-planted: Background-session daemon from the remote service with a locked keychain is FAIL with the unlock remedy", async () => {
	// Runtime-selected module (SESSION_DOCTOR_MODULE), so a static import cannot serve the parent plant.
	// globalThis: this file's process() fixture helper shadows the Node global.
	const { inspectOmpSessions: inspect } = await import(globalThis.process.env.SESSION_DOCTOR_MODULE ?? "../../src/session-doctor.ts") as typeof SessionDoctor;
	const report = classifyTernDaemon(probe({}));
	expect(report.verdict).toBe("FAIL");
	expect(report.started_by).toBe("remote-service");
	expect(report.daemon_session).toBe("Background");
	expect(report.caller_in_daemon).toBe(true);
	expect(report.keychain).toBe("locked");
	expect(report.remedy).toBe(KEYCHAIN_UNLOCK_REMEDY);
	const doctor = inspect({ processes: [], panes: [], components: components(2500), now_epoch_ms: 4000, tern_daemon: probe({}) });
	expect(doctor.overall).toBe("REPORT");
	expect(doctor.tern_daemon?.verdict).toBe("FAIL");
	expect(doctor.text).toContain("verdict=FAIL pid=49974 started_by=remote-service session=Background keychain=locked");
	expect(doctor.text).toContain("security unlock-keychain");
});

test("TERNDAEMON1-control: an unlocked keychain is WARN, and a pane of an Aqua-session daemon is OK", () => {
	const unlocked = classifyTernDaemon(probe({ keychain: UNLOCKED }));
	expect(unlocked.verdict).toBe("WARN");
	expect(unlocked.reason).toContain("locks again after a reboot");
	const aqua = classifyTernDaemon(probe({ rows: daemonRows(1), caller_session: "Aqua", keychain: UNLOCKED }));
	expect(aqua.verdict).toBe("OK");
	expect(aqua.started_by).toBe("launchd");
	expect(aqua.daemon_session).toBe("Aqua");
	expect(aqua.remedy).toBeNull();
	// An Aqua caller outside the daemon cannot see the daemon session's keychain: WARN, never FAIL or OK.
	const outside = classifyTernDaemon(probe({ caller_pid: 999, caller_session: "Aqua", keychain: UNLOCKED }));
	expect(outside.verdict).toBe("WARN");
	expect(outside.caller_in_daemon).toBe(false);
	expect(inspectOmpSessions({ processes: [], panes: [], components: components(2500), now_epoch_ms: 4000 }).tern_daemon).toBeUndefined();
});

test("TERNDAEMON1-absent: no daemon process, or a launchd daemon seen from outside, is UNVERIFIED and never OK", () => {
	const none = classifyTernDaemon(probe({ rows: [{ pid: 50002, ppid: 1, command: "bun omp-kit doctor" }, { pid: 7, ppid: 1, command: "/Applications/Tern.app/Contents/MacOS/tern daemon stop" }] }));
	expect(none.verdict).toBe("UNVERIFIED");
	expect(none.daemon_pid).toBeNull();
	const unseen = classifyTernDaemon(probe({ rows: daemonRows(1), caller_pid: 999, caller_session: "Aqua" }));
	expect(unseen.verdict).toBe("UNVERIFIED");
	expect(unseen.daemon_session).toBeNull();
});

test("NTMPROF1: pane without --profile carries the default-profile reason and text", () => {
	expect(sessionProfile("bun /fixture/omp")).toBeNull();
	const noFlag = { pid: 42, ppid: 1, command: "bun /fixture/user-home/.bun/bin/omp", start_epoch_ms: 3000, start_text: "Sat Oct 3 10:00:00 2026" };
	const report = inspectOmpSessions({ processes: [noFlag], panes: [], components: components(2500), now_epoch_ms: 4000 });
	expect(report.sessions[0]?.reason).toContain("launched without --profile");
	expect(report.text).toContain("profile=<default>");
	const named = inspectOmpSessions({ processes: [process(3000)], panes: [], components: components(2500), now_epoch_ms: 4000 });
	expect(named.sessions[0]?.reason ?? "").not.toContain("--profile");
	expect(named.text).toContain("profile=claude");
});
