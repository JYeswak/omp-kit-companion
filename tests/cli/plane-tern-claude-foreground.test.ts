import { expect, test } from "bun:test";
import { basename } from "node:path";

import { identifyTernSeat, observeTernSeat, parseTernProcess } from "../../src/plane-tern.ts";

const seat = { session: "Default", pane: "123", windowKey: "window-1", cwd: "/repo" };
const processFixture = {
	pane: 123,
	child: { pid: 12, name: "zsh", argv: ["/bin/zsh", "-l"], cwd: "/repo" },
	group: 13,
	foreground: { pid: 13, name: "18.11.0", argv: ["omp", "--profile", "codex"], cwd: "/repo" },
};
const header = JSON.stringify({ type: "session", version: 3, id: "session-1", timestamp: "2026-10-16T00:00:00.000Z", cwd: "/repo" });
const user = JSON.stringify({ type: "message", id: "user-1", parentId: null, timestamp: "2026-10-16T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "seed" }] } });
const assistant = JSON.stringify({ type: "message", id: "assistant-1", parentId: "user-1", timestamp: "2026-10-16T00:00:02.000Z", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } });
const terminalJournal = [header, user, assistant, JSON.stringify({ type: "model_usage", id: "usage-1", parentId: "assistant-1", timestamp: "2026-10-16T00:00:03.000Z", activeLeafId: "assistant-1" })].join("\n") + "\n";
function seatRecordJson(over: Record<string, unknown> = {}): string {
	return JSON.stringify({ schema: 1, pane_id: "123", repo: "/repo", session_id: "session-1",
		session_file: "/sessions/session-1.jsonl", pid: 4242, mode: "tui", tui: true, session_modes: null, goal: null,
		idle: true, has_pending_messages: false, editor_text: null, editor_sha256: null, async_jobs: null,
		updated_at: Date.now(), ...over });
}
function testIo(working: boolean, journal: string) {
	return {
		run(argv: string[]) {
			if (argv.includes("inspect")) {
				return { code: 0, out: JSON.stringify({ sessions: [{ id: 41, name: "Default", shown: true,
					tabs: [{ id: 42, number: 1, name: "test", shown: true, zoomed: false,
						blocks: [{ id: 123, cwd: "/repo", program: "/bin/zsh", title: "shell", exited: null }] }] }],
					panes: [{ pane: 123, cwd: "/repo", exited: null, working, omp_session_file: "/sessions/session-1.jsonl",
						program: "/bin/zsh", args: ["-l"], title: "shell" }], clients: [], detached: [] }) };
			}
			if (argv.includes("process")) return { code: 0, out: JSON.stringify(processFixture) };
			if (argv[0] === "/bin/ps") return { code: 0, out: "Wed Oct 14 19:39:32 2026 omp --profile codex AGENT_NAME=SilverCondor\n" };
			return { code: 2, out: "" };
		},
		readSessionFile: (_path: string) => journal,
		readSeatRecord: (_path: string) => seatRecordJson({ idle: !working && journal === terminalJournal,
			session_id: journal === terminalJournal ? "session-1" : null }),
		wait: async (_ms: number) => {},
	};
}

// SENDFOREGROUND1 (ompkit-1zkh50): the live chief pane runs under Tern's restore wrapper
// `/bin/zsh -lc '<ENV=... omp --profile claude --restore <claude session>; exec zsh -l' --resume <session>`.
const CLAUDE_CHIEF_RESUME = "/sessions/session-1.jsonl";
const CLAUDE_CHIEF_SCRIPT = `AGENT_NAME=PeachLeopard BOARD_PROFILE=PeachLeopard omp --profile claude --restore ${CLAUDE_CHIEF_RESUME}; exec zsh -l`;
const CLAUDE_CHIEF_ARGV = ["/bin/zsh", "-lc", CLAUDE_CHIEF_SCRIPT, "--resume", CLAUDE_CHIEF_RESUME];
const withClaudeForeground = (argv: string[] = CLAUDE_CHIEF_ARGV, name = "zsh") =>
	({ ...processFixture, foreground: { ...processFixture.foreground, name, argv } });
test("claude foreground: an identified Claude-profile chief seat shell foreground is accepted", () => {
	expect(parseTernProcess(withClaudeForeground(), "/repo", "123")).toMatchObject({ status: "FOUND",
		foreground: { name: "zsh", cwd: "/repo", argv: CLAUDE_CHIEF_ARGV } });
	expect(parseTernProcess(withClaudeForeground(["/bin/bash", "-lc", "AGENT_NAME=Mine omp --profile claude --restore /s.jsonl"]), "/repo", "123"))
		.toMatchObject({ status: "FOUND" });
	expect(parseTernProcess(withClaudeForeground(["/bin/zsh", "-lc", "omp --restore /s.jsonl --profile claude"]), "/repo", "123"))
		.toMatchObject({ status: "FOUND" });
	expect(parseTernProcess(withClaudeForeground(["/bin/zsh", "-lc", "omp --profile=claude --restore /s.jsonl"]), "/repo", "123"))
		.toMatchObject({ status: "FOUND" });
});
test("claude foreground: observation keeps idle and ownership checks on the shell wrapper", async () => {
	const ioWith = (...names: (string | null)[]) => {
		const seeded = testIo(false, terminalJournal);
		let reads = 0;
		return { ...seeded, run: (argv: string[]) => {
			if (argv.includes("process")) return { code: 0, out: JSON.stringify(withClaudeForeground()) };
			if (argv[0] === "/bin/ps") {
				const agent = names[Math.min(reads++, names.length - 1)];
				return { code: 0, out: `Wed Oct 14 19:39:32 2026 ${CLAUDE_CHIEF_ARGV.join(" ")}${agent ? ` AGENT_NAME=${agent}` : ""}\n` };
			}
			return seeded.run(argv);
		} };
	};
	const observed = await observeTernSeat(seat, ioWith("PeachLeopard"));
	expect(observed).toMatchObject({ state: "IDLE", working: false, oracleBusy: false,
		fg: { name: "zsh", started: "Wed Oct 14 19:39:32 2026", agentName: "PeachLeopard" } });
	expect(await identifyTernSeat(seat, ioWith("PeachLeopard")))
		.toMatchObject({ status: "IDENTIFIED", agent: "PeachLeopard" });
	// The identity in the wrapper command line is not evidence of its live environment.
	expect(await identifyTernSeat(seat, ioWith(null)))
		.toMatchObject({ status: "UNKNOWN", reason: "AGENT_NAME_UNREADABLE" });
	expect(await identifyTernSeat(seat, ioWith("PeachLeopard", "OtherAgent")))
		.toMatchObject({ status: "REFUSED", code: "SEAT_REBOUND" });
	// Idle still refuses: the seat record saying busy against an idle pane never becomes IDLE.
	const busyIo = { ...ioWith("PeachLeopard"), readSeatRecord: () => seatRecordJson({ idle: false }) };
	expect(await observeTernSeat(seat, busyIo)).toMatchObject({ state: "UNKNOWN",
		reason: expect.stringContaining("WORKING_ORACLE_DISAGREEMENT") });
});
test("claude foreground planted: an unrelated non-OMP foreground stays refused with unchanged bytes", () => {
	const unrelated: string[][] = [
		["node"],
		["/bin/zsh", "-lc", "echo omp --profile claude --restore /s.jsonl"],
		["/bin/zsh", "-lc", "grep 'omp --profile claude' /tmp/notes"],
		["/bin/zsh", "-lc", "echo 'x; omp --profile claude'"],
		["/bin/zsh", "-lc", "omp --profile codex --restore /s.jsonl"],
		["/bin/zsh", "-lc", "omp --profile codex -- --profile claude"],
		["/bin/zsh", "-lc", "omp --profile codex -- --profile=claude"],
		["/bin/zsh", "-lc", "omp --profile claude --note 'unterminated"],
		["/bin/zsh", "-c", "omp --profile claude"],
		["/opt/tools/18.13.3", "--profile", "claude"],
		["/bin/zsh", "-lc", "/usr/bin/18.13.3 --profile claude"],
	];
	for (const argv of unrelated) {
		expect([argv, parseTernProcess(withClaudeForeground(argv, basename(argv[0]!)), "/repo", "123")])
			.toMatchObject([argv, { status: "UNKNOWN", reason: "FOREGROUND_OMP_MISSING" }]);
	}
	const snapshot = JSON.stringify(withClaudeForeground(["node"]));
	expect(parseTernProcess(snapshot, "/repo", "123")).toEqual({ status: "UNKNOWN", reason: "FOREGROUND_OMP_MISSING" });
});
