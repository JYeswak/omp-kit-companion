import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildWakePacket, runNextActionSelftest, scriptTargets } from "../../src/next-action.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = join(import.meta.dir, "..", "..");
const now = "2026-12-30T12:00:00Z";
const constraint = { stage: "build", wip: 6, ageSeconds: 7200 };
const OK_BOX = "- [ ] [a] [build] control: wake packet holds `bun test ./tests/cli/next-action.test.ts` -> rc 0";
const row = (id: string, fields: Record<string, unknown> = {}) => ({
	id, title: id, status: "open", assignee: null, labels: ["mission:demo"], priority: 2,
	acceptance_criteria: OK_BOX, updated_at: "2026-12-30T11:00:00Z", ...fields,
});

test("wake packet ranks own owed P0 first across reversed input and caps actions at three", () => {
	const rows = [
		row("constraint", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 2 }),
		row("pod-p1", { labels: ["mission:demo", "pod:alpha"], priority: 1 }),
		row("own-p0", { assignee: "PLANT", status: "in_progress", labels: ["mission:demo", "pod:alpha"], priority: 0 }),
		row("pod-p2", { labels: ["mission:demo", "pod:alpha"], priority: 2 }),
	];
	const packet = buildWakePacket({ seat: "PLANT", pod: "alpha", rows, constraint, now });
	expect(packet.actions.map(action => action.id)).toEqual(["own-p0", "pod-p1", "pod-p2"]);
	expect(packet.actions[0]?.priority).toBe(0);
	expect(packet.actions[0]?.valueClass).toBe("unblock-own");
	expect(packet.reason).toBeNull();
	expect(packet.constraint).toEqual(constraint);
	const unranked = buildWakePacket({ seat: "PLANT", pod: "alpha", rows, constraint, now, disableRanking: true });
	expect(unranked.actions[0]?.id).toBe("constraint");
	expect(runNextActionSelftest().ok).toBe(true);
}, fixtureDeadlineS() * 1000);

test("wake packet drops research older than 24 h and findings outside the seat pod or task", () => {
	const packet = buildWakePacket({
		seat: "PLANT", pod: "alpha", now, rows: [row("own-p0", { assignee: "PLANT", status: "in_progress", priority: 0 })],
		findings: [
			{ title: "fresh", source: "https://example.invalid/fresh", date: "2026-12-30T10:00:00Z", pods: ["alpha"] },
			{ title: "stale", source: "https://example.invalid/stale", date: "2026-12-29T10:00:00Z", pods: ["alpha"] },
			{ title: "other-pod", source: "https://example.invalid/other", date: "2026-12-30T10:00:00Z", pods: ["gamma"] },
			{ title: "other-task", source: "https://example.invalid/task", date: "2026-12-30T10:00:00Z", taskIds: ["unrelated"] },
		],
	});
	expect(packet.findings).toEqual([{ title: "fresh", source: "https://example.invalid/fresh", date: "2026-12-30T10:00:00Z", pods: ["alpha"] }]);
}, fixtureDeadlineS() * 1000);

test("no admissible work names every skip reason instead of a bare empty action", () => {
	const packet = buildWakePacket({
		seat: "CONTROL", pod: "alpha", now, constraint,
		rows: [
			row("other", { assignee: "OtherSeat" }),
			row("closed", { status: "closed" }),
			row("gate", { labels: ["mission:demo", "owner-decision"] }),
			row("empty", { acceptance_criteria: "" }),
		],
	});
	expect(packet.actions).toEqual([]);
	expect(packet.reason).toStartWith("no admissible ready work:");
	expect(packet.reason).toContain("assigned to OtherSeat");
	expect(packet.reason).toContain("status closed is not claimable");
	expect(packet.reason).toContain("missing or unreplayable acceptance criteria");
}, fixtureDeadlineS() * 1000);

test("a command naming a missing script target is not executable eligible work", () => {
	const tmp = ownedTmp("next-action-command");
	try {
		const script = join(tmp.path, "check_sg_goal.py");
		writeFileSync(script, "print('S1')\n");
		const present = buildWakePacket({
			seat: "PLANT", pod: "alpha", now, constraint,
			rows: [row("bound", { assignee: "PLANT", status: "in_progress", priority: 0, command: `python3 -B ${script} S1` })],
		});
		expect(present.actions[0]?.id).toBe("bound");
		const missing = buildWakePacket({
			seat: "PLANT", pod: "alpha", now, constraint,
			rows: [row("missing-s1", { assignee: "PLANT", status: "in_progress", priority: 0, command: `python3 -B ${join(tmp.path, "missing_sg_goal.py")} S1` })],
		});
		expect(missing.actions).toEqual([]);
		expect(missing.reason).toContain("command target not found:");
		expect(scriptTargets(`python3 -B ${script} S1`)).toEqual([script]);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("CLI pipeline next-action --selftest prints the planted PLANT/CONTROL/REMOVING checks and exits 0", async () => {
	const scratch = ownedTmp("next-action-selftest");
	try {
		const home = join(scratch.path, "home");
		const tmp = join(scratch.path, "tmp");
		mkdirSync(home, { recursive: true });
		mkdirSync(tmp, { recursive: true });
		const env = {
			PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home, TMPDIR: tmp,
			XDG_CONFIG_HOME: join(home, "xdg-config"), XDG_STATE_HOME: join(home, "xdg-state"),
			XDG_DATA_HOME: join(home, "xdg-data"), XDG_CACHE_HOME: join(home, "xdg-cache"),
			BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(scratch.path, "bun-cache"), AGENT_NAME: "", NO_COLOR: "1",
		};
		const result = await runFixtureAsync([process.execPath, join(root, "src", "cli.ts"), "pipeline", "next-action", "--selftest"],
			{ cwd: scratch.path, env, floor_s: 20 });
		const stdout = new TextDecoder().decode(result.stdout);
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(stdout).toContain("PLANT turn ended with P0 owed yields packet with top P0");
		expect(stdout).toContain("PLANT stale research delta older than 24 h excluded");
		expect(stdout).toContain("CONTROL seat with no admissible work names reason");
		expect(stdout).toContain("REMOVING the ranking fails the selftest");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS() * 1000);
