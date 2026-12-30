import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { authoritativePodActive, buildWakePacket, collectWakePacket, formatWakePacket, runNextActionSelftest, scriptTargets, type PacketConstraint } from "../../src/next-action.ts";
import type { Adapters } from "../../src/next.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import kitGoalKeepalive, { GOAL_CONTINUE } from "../../extensions/kit-goal-keepalive.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = join(import.meta.dir, "..", "..");
const now = "2026-12-30T12:00:00Z";
const constraint: PacketConstraint = { stage: "build", wip: 6, ageSeconds: 7200 };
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
	const packet = buildWakePacket({ seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 1, beta: 0 }, rows, constraint, now });
	expect(packet.actions.map(action => action.id)).toEqual(["own-p0", "pod-p1", "pod-p2"]);
	expect(packet.actions[0]?.priority).toBe(0);
	expect(packet.actions[0]?.valueClass).toBe("unblock-own");
	expect(packet.reason).toBeNull();
	expect(packet.constraint).toEqual(constraint);
	const unranked = buildWakePacket({ seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 1, beta: 0 }, rows, constraint, now, disableRanking: true });
	expect(unranked.actions[0]?.id).toBe("constraint");
	expect(runNextActionSelftest().ok).toBe(true);
}, fixtureDeadlineS() * 1000);

test("claim requires resolved seat pod == row pod and current WIP strictly below the limit", () => {
	const shapeRows = [
		row("alpha-owed", { labels: ["mission:demo", "pod:alpha", "stage:build"], priority: 0 }),
		row("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 1 }),
		row("own-blocked", { assignee: "Beta", status: "blocked", labels: ["mission:demo", "pod:beta"], priority: 2 }),
	];
	const control = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 0, alpha: 0 }, rows: shapeRows, constraint, now });
	expect(control.actions.find(action => action.id === "beta-ready")).toMatchObject({ station: "claim", valueClass: "pod-ready" });
	expect(control.actions.find(action => action.id === "own-blocked")).toMatchObject({ station: "research", valueClass: "unblock-own" });
	const foreign = control.actions.find(action => action.id === "alpha-owed");
	expect(foreign?.station).not.toBe("claim");
	expect(foreign).toMatchObject({ station: "research", valueClass: "relieve-constraint" });

	const atLimitRows = [
		row("beta-active", { status: "in_progress", assignee: "OtherSeat", labels: ["mission:demo", "pod:beta"], priority: 1 }),
		row("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 0 }),
	];
	const atLimit = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 1 }, rows: atLimitRows, constraint, now });
	expect(atLimit.actions.find(action => action.id === "beta-ready")?.station).not.toBe("claim");
	const saturated = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 1 }, rows: atLimitRows, constraint: { ...constraint, stage: "review" }, now });
	expect(saturated.actions).toEqual([]);
	expect(saturated.reason).toContain("at WIP limit");

	for (const packet of [
		buildWakePacket({ seat: "Beta", pod: null, wipLimit: 1, podActive: { beta: 0 }, rows: [shapeRows[1]!], constraint, now }),
		buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: null, podActive: { beta: 0 }, rows: [shapeRows[1]!], constraint, now }),
		buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, rows: [shapeRows[1]!], constraint, now }),
		buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 1 }, rows: [shapeRows[1]!], constraint, now }),
	]) {
		const action = packet.actions.find(item => item.id === "beta-ready");
		expect(action?.station).not.toBe("claim");
		expect(action?.valueClass).toBe("relieve-constraint");
	}
}, fixtureDeadlineS() * 1000);

test("wake packet drops research older than 24 h and findings outside the seat pod or task", () => {
	const packet = buildWakePacket({
		seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 1 }, now, rows: [row("own-p0", { assignee: "PLANT", status: "in_progress", priority: 0 })],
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
		seat: "CONTROL", pod: "alpha", wipLimit: 10, podActive: { alpha: 0 }, now, constraint,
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
			seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 0 }, now, constraint,
			rows: [row("bound", { assignee: "PLANT", status: "in_progress", priority: 0, command: `python3 -B ${script} S1` })],
		});
		expect(present.actions[0]?.id).toBe("bound");
		const missing = buildWakePacket({
			seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 0 }, now, constraint,
			rows: [row("missing-s1", { assignee: "PLANT", status: "in_progress", priority: 0, command: `python3 -B ${join(tmp.path, "missing_sg_goal.py")} S1` })],
		});
		expect(missing.actions).toEqual([]);
		expect(missing.reason).toContain("command target not found:");
		expect(scriptTargets(`python3 -B ${script} S1`)).toEqual([script]);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("collectWakePacket provenance resolves OMP_KIT_POD and policy WIP limit without touching live state", async () => {
	const tmp = ownedTmp("next-action-collector");
	try {
		mkdirSync(join(tmp.path, ".beads"), { recursive: true });
		mkdirSync(join(tmp.path, ".omp"), { recursive: true });
		writeFileSync(join(tmp.path, ".beads", "policy.yaml"), "wip_limit: 2\n");
		writeFileSync(join(tmp.path, ".omp", "frontier-intake.json"), JSON.stringify({
			items: [{ title: "beta delta", url: "https://example.invalid/beta", published_at: "2026-12-30T10:00:00Z", pods: ["beta"] }],
		}));
		const rows = [
			row("beta-active", { status: "in_progress", assignee: "OtherSeat", labels: ["mission:demo", "pod:beta"], priority: 1 }),
			row("beta-ready", { labels: ["mission:demo", "pod:beta"], priority: 0 }),
		];
		const adapters = { issues: async () => ({ status: "KNOWN" as const, source: "fixture issues", value: rows }) } as unknown as Adapters;
		const collected = await collectWakePacket({ repo: tmp.path, seat: "Beta", env: { OMP_KIT_POD: "beta" },
			podActive: { beta: 1 }, adapters, now: Date.parse("2026-12-30T12:00:00Z") });
		expect(collected.ok).toBe(true);
		if (!collected.ok) throw Error(collected.reason);
		expect(collected.packet.provenance).toMatchObject({
			tracker: "fixture issues",
			pod: { value: "beta", source: "OMP_KIT_POD" },
			wipLimit: { value: 2 },
			research: { items: 1 },
		});
		expect(collected.packet.findings.map(finding => finding.title)).toEqual(["beta delta"]);
		expect(collected.packet.actions.find(action => action.id === "beta-ready")).toMatchObject({ station: "claim", valueClass: "pod-ready" });
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("collector preserves independently ready work outside a scoped legacy plan drain", async () => {
	const tmp = ownedTmp("next-action-independent");
	try {
		const legacyClosed = row("legacy-closed", { status: "closed", labels: ["mission:skillgrowth"], external_ref: "skillgrowth:done", acceptance_criteria: OK_BOX });
		const independentReady = row("independent-ready", { labels: ["mission:demo", "pod:beta"], priority: 0 });
		const adapters = {
			issues: async () => ({ status: "KNOWN" as const, source: "scoped legacy issues", value: [legacyClosed] }),
			ready: async () => ({ status: "KNOWN" as const, source: "native ready", value: [independentReady] }),
		} as unknown as Adapters;
		const collected = await collectWakePacket({ repo: tmp.path, seat: "Beta", env: { OMP_KIT_POD: "beta" },
			podActive: { beta: 0 }, adapters, now: Date.parse("2026-12-30T12:00:00Z") });
		expect(collected.ok).toBe(true);
		if (!collected.ok) throw Error(collected.reason);
		expect(collected.packet.actions.find(action => action.id === "independent-ready")).toMatchObject({ station: "claim", valueClass: "pod-ready" });
		expect(collected.packet.actions.some(action => action.id === "legacy-closed")).toBe(false);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("keepalive wake consumer does not send plan-drained planning advice as executable work", async () => {
	const rows = [row("beta-ready", { labels: ["mission:demo", "pod:beta"], priority: 0 })];
	const packet = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 0 }, rows, constraint, now });
	const handlers = new Map<string, (event: never, ctx: unknown) => unknown>();
	const sent: { customType: string; content: string }[] = [];
	await kitGoalKeepalive({
		on(name, handler) { handlers.set(name, handler as (event: never, ctx: unknown) => unknown); },
		sendMessage(message) { sent.push(message); },
	}, {
		env: { AGENT_NAME: "Beta" },
		repo: "/fixture/repo",
		next: async () => ({
			code: 0,
			data: { next_action: { station: "plan-drained", commands: ["omp-kit planning kickoff check --file /fixture/repo/docs/planning/NEXT-PLAN.md --json"], required_facts: [] } },
			commands: ["omp-kit planning kickoff check --file /fixture/repo/docs/planning/NEXT-PLAN.md --json"], verification: "UNVERIFIED", warnings: [],
		}),
		wakePacket: () => formatWakePacket(packet),
	} as never);
	const ctx = { isIdle: () => true, setTimeout: () => null, clearTimer: () => {} };
	await handlers.get("goal_updated")?.({ goal: { id: "goal-1", status: "active" }, state: { enabled: true } } as never, ctx);
	await handlers.get("agent_end")?.({ messages: [{ role: "assistant", content: [{ type: "text", text: "ended" }] }] } as never, ctx);
	const continuation = sent.find(message => message.customType === GOAL_CONTINUE);
	expect(continuation?.content).not.toContain("next action: omp-kit planning kickoff check");
	expect(continuation?.content).toContain("NEXT-ACTION 1: beta-ready P0 [claim/pod-ready]");
}, fixtureDeadlineS() * 1000);

test("keepalive wake consumer carries the actual packet with the pod/WIP discriminator", async () => {
	const rows = [
		row("alpha-owed", { labels: ["mission:demo", "pod:alpha", "stage:build"], priority: 0 }),
		row("beta-ready", { labels: ["mission:demo", "pod:beta"], priority: 1 }),
	];
	const packet = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 0 }, rows, constraint, now });
	const handlers = new Map<string, (event: never, ctx: unknown) => unknown>();
	const sent: { customType: string; content: string }[] = [];
	await kitGoalKeepalive({
		on(name, handler) { handlers.set(name, handler as (event: never, ctx: unknown) => unknown); },
		sendMessage(message) { sent.push(message); },
	}, {
		env: { AGENT_NAME: "Beta" },
		repo: "/fixture/repo",
		next: async () => ({ code: 0, data: { next_action: null }, commands: [], verification: "UNVERIFIED", warnings: [] }),
		wakePacket: () => formatWakePacket(packet),
	} as never);
	const ctx = { cwd: "/fixture/repo", isIdle: () => true, setTimeout: () => null, clearTimer: () => {} };
	await handlers.get("goal_updated")?.({ goal: { id: "goal-1", status: "active" }, state: { enabled: true } } as never, ctx);
	await handlers.get("agent_end")?.({ messages: [{ role: "assistant", content: [{ type: "text", text: "ended" }] }] } as never, ctx);
	const continuation = sent.find(message => message.customType === GOAL_CONTINUE);
	expect(continuation?.content).toContain("NEXT-ACTION 1: beta-ready P1 [claim/pod-ready]");
	expect(continuation?.content).toContain("alpha-owed");
	expect(continuation?.content).not.toContain("NEXT-ACTION 1: alpha-owed");
	expect(continuation?.content).not.toContain("[claim/pod-ready] alpha-owed");
	expect(sent.some(message => message.customType === GOAL_CONTINUE)).toBe(true);
}, fixtureDeadlineS() * 1000);

test("keepalive periodic heartbeat wake also carries the packet", async () => {
	const rows = [
		row("alpha-owed", { labels: ["mission:demo", "pod:alpha", "stage:build"], priority: 0 }),
		row("beta-ready", { labels: ["mission:demo", "pod:beta"], priority: 1 }),
	];
	const packet = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 0 }, rows, constraint, now });
	const handlers = new Map<string, (event: never, ctx: unknown) => unknown>();
	const sent: { customType: string; content: string }[] = [];
	const armed: (() => void)[] = [];
	await kitGoalKeepalive({
		on(name, handler) { handlers.set(name, handler as (event: never, ctx: unknown) => unknown); },
		sendMessage(message) { sent.push(message); },
	}, {
		env: { AGENT_NAME: "Beta" },
		repo: "/fixture/repo",
		next: async () => ({ code: 0, data: { next_action: null }, commands: [], verification: "UNVERIFIED", warnings: [] }),
		wakePacket: () => formatWakePacket(packet),
	} as never);
	const ctx = { cwd: "/fixture/repo", isIdle: () => true, setTimeout(fn: () => void) { armed.push(fn); return fn; }, clearTimer() {} };
	await handlers.get("goal_updated")?.({ goal: { id: "goal-1", status: "active" }, state: { enabled: true } } as never, ctx);
	await handlers.get("agent_end")?.({ messages: [{ role: "assistant", content: [{ type: "text", text: "ended" }] }] } as never, ctx);
	expect(armed).toHaveLength(1);
	armed[0]!();
	for (let i = 0; i < 8; i++) await Promise.resolve();
	const heartbeat = sent.find(message => message.customType === "kit-goal-keepalive");
	expect(heartbeat?.content).toContain("NEXT-ACTION 1: beta-ready P1 [claim/pod-ready]");
	expect(heartbeat?.content).toContain("alpha-owed");
}, fixtureDeadlineS() * 1000);

test("authoritative active inventory reads all active states in one snapshot and refuses moving or malformed pages", async () => {
	const scratch = ownedTmp("next-action-active-snapshot");
	try {
		const repo = join(scratch.path, "repo");
		mkdirSync(join(repo, ".beads"), { recursive: true });
		writeFileSync(join(repo, ".beads", "beads.db"), "");
		const run = (bodyFor: (argv: readonly string[]) => { rc?: number; body: unknown }) => async (argv: readonly string[]) => {
			const spec = bodyFor(argv);
			const text = JSON.stringify(spec.body);
			return { rc: spec.rc ?? 0, stdout: new TextEncoder().encode(text), stderr: new Uint8Array(), timed_out: false, truncated: false } as never;
		};
		const calls: readonly string[][] = [];
		const moving = await authoritativePodActive(repo, {
			brPath: "/bin/true",
			run: (async (argv: readonly string[]) => {
				(calls as string[][]).push([...argv]);
				const statuses = argv.filter(arg => arg === "--status").length;
				const body = statuses === 3 ? { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:alpha"] }], has_more: false } : { issues: [], has_more: false };
				return { rc: 0, stdout: new TextEncoder().encode(JSON.stringify(body)), stderr: new Uint8Array(), timed_out: false, truncated: false } as never;
			}) as never,
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]!.filter(arg => arg === "--status")).toHaveLength(3);
		expect(moving).toMatchObject({ complete: true, activeByPod: { alpha: 1 } });
		const badPages: [string, unknown, number?][] = [
			["missing-status", { issues: [{ id: "alpha", labels: ["pod:alpha"] }], has_more: false }],
			["open-on-inprogress", { issues: [{ id: "alpha", status: "open", labels: ["pod:alpha"] }], has_more: false }],
			["missing-pod", { issues: [{ id: "alpha", status: "in_progress", labels: [] }], has_more: false }],
			["ambiguous-pod", { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:alpha", "pod:beta"] }], has_more: false }],
			["same-id-conflicting-pods", { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:alpha"] }, { id: "alpha", status: "in_progress", labels: ["pod:beta"] }], has_more: false }],
			["same-id-conflicting-pods-reversed", { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:beta"] }, { id: "alpha", status: "in_progress", labels: ["pod:alpha"] }], has_more: false }],
			["same-id-conflicting-status", { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:alpha"] }, { id: "alpha", status: "rework", labels: ["pod:alpha"] }], has_more: false }],
			["has-more", { issues: [], has_more: true }],
			["missing-has-more", { issues: [] }],
			["unsupported-status-set", { error: { code: "VALIDATION_FAILED", message: "unknown status" } }, 1],
		];
		for (const [name, body, rc] of badPages) {
			const result = await authoritativePodActive(repo, { brPath: "/bin/true", run: run(() => ({ body, ...(rc ? { rc } : {}) })) as never });
			expect(result.complete, name).toBe(false);
		}
		const goodPages: [string, unknown, Record<string, number>][] = [
			["single-row", { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:alpha"] }], has_more: false }, { alpha: 1 }],
			["agreeing-duplicate", { issues: [{ id: "alpha", status: "in_progress", labels: ["pod:alpha"] }, { id: "alpha", status: "in_progress", labels: ["pod:alpha "] }], has_more: false }, { alpha: 1 }],
		];
		for (const [name, body, activeByPod] of goodPages) {
			const result = await authoritativePodActive(repo, { brPath: "/bin/true", run: run(() => ({ body })) as never });
			expect(result, name).toMatchObject({ complete: true, activeByPod });
		}
	} finally {
		scratch.cleanup();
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
		expect(stdout).toContain("same-pod under limit is claim/pod-ready");
		expect(stdout).toContain("unknown authoritative capacity is never a claim");
		expect(existsSync(join(tmp, "unexpected"))).toBe(false);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS() * 1000);
