import { expect, test } from "bun:test";
import type * as TernDaemonDoctor from "../../src/tern-daemon-doctor.ts";

// TERN_DAEMON_MODULE lets scripts/plant-parent.sh run these tests against the parent commit's module.
// The specifier is runtime-selected, so this is loaded via import() rather than a static import.
const doctor = (await import(process.env.TERN_DAEMON_MODULE ?? "../../src/tern-daemon-doctor.ts")) as typeof TernDaemonDoctor;
const { classifyTernDaemon } = doctor;
type Probe = TernDaemonDoctor.TernDaemonProbe;

// Process tree from TERNDAEMON1 (tests/cli/session-doctor.test.ts): daemon 49974 under `tern remote serve` 47010, doctor inside a pane.
const daemonRows = () => [
	{ pid: 47010, ppid: 1, command: "/Applications/Tern.app/Contents/MacOS/tern remote serve --user --state-dir /fixture/Tern" },
	{ pid: 49974, ppid: 47010, command: "/Applications/Tern.app/Contents/MacOS/tern daemon --socket /fixture/Tern/daemon.sock" },
	{ pid: 50001, ppid: 49974, command: "/bin/zsh -l" },
	{ pid: 50002, ppid: 50001, command: "bun omp-kit doctor --scope sessions --json" },
];
const UNLOCKED = { rc: 0, text: "Keychain \"/fixture/login.keychain-db\" no-timeout" };
const LOCKED = { rc: 36, text: "security: SecKeychainCopySettings /fixture/login.keychain-db: User interaction is not allowed." };
// Launchd-started daemon (ppid 1): no `tern remote serve` parent, as after a reboot.
const launchdRows = () => [
	{ pid: 49974, ppid: 1, command: "/Applications/Tern.app/Contents/MacOS/tern daemon --socket /fixture/Tern/daemon.sock" },
	{ pid: 50001, ppid: 49974, command: "/bin/zsh -l" },
	{ pid: 50002, ppid: 50001, command: "bun omp-kit doctor --scope sessions --json" },
];
const probe = (over: Partial<Probe>): Probe => ({ rows: daemonRows(), caller_pid: 999, caller_session: "Aqua", keychain: UNLOCKED, ...over });

test("TERNDAEMON2-planted: plist Aqua, seen from outside the panes, is OK with daemon_session Aqua", () => {
	const report = classifyTernDaemon(probe({ remote_service_session: "Aqua" }));
	expect(report.verdict).toBe("OK");
	expect(report.daemon_session).toBe("Aqua");
	expect(report.remote_service_session).toBe("Aqua");
	expect(report.started_by).toBe("remote-service");
	expect(report.caller_in_daemon).toBe(false);
});

test("TERNDAEMON2-control: plist Background warns naming the plist and key, inside and outside; unreadable keeps the old inference", () => {
	for (const over of [{ remote_service_session: "Background" }, { caller_pid: 50002, remote_service_session: "Background" }] as Partial<Probe>[]) {
		const report = classifyTernDaemon(probe(over));
		expect(report.verdict).toBe("WARN");
		// Outside, the plist session is inferred; inside, the caller's own session still wins.
		expect(report.daemon_session).toBe(over.caller_pid === 50002 ? "Aqua" : "Background");
		expect(report.remote_service_session).toBe("Background");
		expect(report.reason).toContain("so.stencil.tern.remote.plist");
		expect(report.reason).toContain("LimitLoadToSessionType");
		expect(report.remedy).toContain("LimitLoadToSessionType");
		expect(report.remedy).toContain("Aqua");
		expect(report.caller_in_daemon).toBe(over.caller_pid === 50002);
	}
	// A locked keychain inside an Aqua pane is OK: FAIL requires a Background daemon session.
	const aquaLocked = classifyTernDaemon(probe({ caller_pid: 50002, keychain: LOCKED, remote_service_session: "Aqua" }));
	expect(aquaLocked.verdict).toBe("OK");
	expect(aquaLocked.daemon_session).toBe("Aqua");
	// A launchd-started daemon with a reverted plist warns, inside and outside its panes.
	for (const over of [{ caller_pid: 50002 }, { caller_pid: 999 }] as Partial<Probe>[]) {
		const report = classifyTernDaemon(probe({ rows: launchdRows(), ...over, remote_service_session: "Background" }));
		expect(report.started_by).toBe("launchd");
		expect(report.verdict).toBe("WARN");
		expect(report.reason).toContain("so.stencil.tern.remote.plist");
		expect(report.reason).toContain("LimitLoadToSessionType");
		expect(report.caller_in_daemon).toBe(over.caller_pid === 50002);
	}
	for (const remote_service_session of [null, undefined] as const) {
		const report = classifyTernDaemon(probe({ remote_service_session }));
		expect(report.verdict).toBe("WARN");
		expect(report.daemon_session).toBe("Background");
		expect(report.remote_service_session).toBeNull();
		expect(report.reason).not.toContain("so.stencil.tern.remote.plist");
		expect(report.remedy).toBe(doctor.KEYCHAIN_UNLOCK_REMEDY);
	}
});
