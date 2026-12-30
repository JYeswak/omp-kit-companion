/**
 * NEXTACTION1 (ompkit-b03it): a wake packet for one seat.
 *
 * At a wake (a task completed or blocked, a turn that ended with work owed, the
 * daily refresh) the kit builds: (1) up to three admissible next actions ranked
 * by system value — unblock its own work, take the top ready item in its pod
 * within WIP limits, or relieve the measured conveyor constraint; (2) the
 * current constraint stage with its WIP and age; (3) today's frontier findings
 * that touch the seat's pod or task, each with source and date. Findings older
 * than 24 h are excluded. No admissible work must name the exact reason.
 *
 * A recommended action must be executable: a command that names a script path
 * which does not exist is not offered as eligible work; the row is skipped with
 * the missing target named. The selftest (pipeline next-action --selftest) runs
 * planted fixtures against this exact builder and proves the ranking is
 * load-bearing (removing it fails the packet check).
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { sameSeatIdentity } from "./planning-convert.ts";
import { realNextAdapters, type Observation } from "./next.ts";
import { acceptance, hasLabel, replayable } from "./next-action-settlement.ts";
import { isRow, shell, type Row } from "./next-stage.ts";
import { isRecord } from "./type-guards.ts";

const GATE_LABELS = ["human-gate", "owner-decision", "kind:process"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ACTIONS = 3;
const MAX_FINDINGS = 5;
const MAX_SKIP_REASONS = 8;
const MAX_RESEARCH_BYTES = 8 * 1024 * 1024;
const SCRIPT_TARGET = /\.(?:py|sh|js|ts|mjs|cjs)$/i;
const SKIP = "no admissible ready work";

export type PacketFinding = { title: string; source: string; date: string; pods?: readonly string[]; taskIds?: readonly string[] };
export type PacketConstraint = { stage: string; wip: number; ageSeconds: number };
export type ValueClass = "unblock-own" | "pod-ready" | "relieve-constraint";
export type WakePacketAction = { id: string; title: string; priority: number; station: string; valueClass: ValueClass; why: string; command: string | null };
export type WakePacketInput = {
	seat: string;
	rows: readonly Row[];
	constraint?: PacketConstraint | null;
	findings?: readonly PacketFinding[];
	now?: number | string;
	pod?: string | null;
	taskIds?: readonly string[];
	wipLimit?: number | null;
	commands?: Readonly<Record<string, string>>;
	repo?: string;
	commandBase?: string;
	commandExists?: (target: string) => boolean;
	/** Mutation control for the selftest: an unranked packet must fail the ranking assertion. */
	disableRanking?: boolean;
};
export type WakePacket = {
	seat: string;
	now: string;
	actions: WakePacketAction[];
	constraint: PacketConstraint | null;
	findings: PacketFinding[];
	reason: string | null;
	skipped: { id: string; reason: string }[];
};

const CLASS_RANK: Record<ValueClass, number> = { "unblock-own": 0, "pod-ready": 1, "relieve-constraint": 2 };

const seatMatches = (value: unknown, seat: string) => typeof value === "string" && sameSeatIdentity(value, seat);
const labelsOf = (row: Row): string[] => Array.isArray(row.labels) ? row.labels.filter((label): label is string => typeof label === "string") : [];
const terminal = (row: Row) => row.status === "closed" || row.status === "tombstone";
const priorityOf = (row: Row) => Number.isFinite(Number(row.priority)) ? Number(row.priority) : 4;
const podOf = (row: Row): string | null => {
	const label = labelsOf(row).find(value => value.startsWith("pod:"));
	return label ? label.slice(4) : null;
};
const stageOf = (row: Row): string => {
	const label = labelsOf(row).find(value => value.startsWith("stage:"));
	if (label) return label.slice(6);
	if (row.status === "in_progress") return "build";
	if (row.status === "in_review") return "review";
	if (row.status === "rework") return "rework";
	if (row.status === "blocked") return "blocked";
	return "ready";
};
const commandOf = (row: Row, input: WakePacketInput): string | null => {
	if (typeof row.command === "string" && row.command.trim()) return row.command.trim();
	const mapped = input.commands?.[row.id];
	return typeof mapped === "string" && mapped.trim() ? mapped.trim() : null;
};
/** Script paths named by a command line, with their quoting removed. */
export function scriptTargets(command: string): string[] {
	const targets: string[] = [];
	for (const raw of command.split(/\s+/)) {
		const token = raw.replace(/^["']+|["']+$/g, "");
		if (!token || token.startsWith("-")) continue;
		if (SCRIPT_TARGET.test(token)) targets.push(token);
	}
	return targets;
}

function deriveConstraint(rows: readonly Row[], nowMs: number): PacketConstraint | null {
	const activeRows = rows.filter(row => !terminal(row));
	if (!activeRows.length) return null;
	const groups = new Map<string, Row[]>();
	for (const row of activeRows) {
		const stage = stageOf(row);
		groups.set(stage, [...(groups.get(stage) ?? []), row]);
	}
	let best: { stage: string; rows: Row[] } | null = null;
	for (const [stage, group] of groups) {
		if (!best || group.length > best.rows.length || (group.length === best.rows.length && stage < best.stage))
			best = { stage, rows: group };
	}
	const times = activeRows.map(row => typeof row.updated_at === "string" ? Date.parse(row.updated_at) : Number.NaN).filter(Number.isFinite);
	const oldest = times.length ? Math.min(...times) : nowMs;
	return { stage: best!.stage, wip: best!.rows.length, ageSeconds: Math.max(0, Math.floor((nowMs - oldest) / 1000)) };
}

function normalizeFindings(raw: readonly PacketFinding[] | undefined, seatPod: string | null, seatTaskIds: ReadonlySet<string>, nowMs: number): PacketFinding[] {
	const kept: PacketFinding[] = [];
	for (const finding of raw ?? []) {
		const at = Date.parse(finding.date);
		if (!Number.isFinite(at) || nowMs - at > DAY_MS) continue;
		const pods = finding.pods ?? [];
		const taskIds = finding.taskIds ?? [];
		const touchesPod = seatPod !== null && pods.some(pod => pod === seatPod);
		const touchesTask = taskIds.some(id => seatTaskIds.has(id));
		if (!touchesPod && !touchesTask) continue;
		kept.push({ title: finding.title, source: finding.source, date: finding.date, ...(pods.length ? { pods } : {}), ...(taskIds.length ? { taskIds } : {}) });
		if (kept.length >= MAX_FINDINGS) break;
	}
	return kept;
}

/** Pure wake-packet builder shared by the CLI and the planted selftest. */
export function buildWakePacket(input: WakePacketInput): WakePacket {
	const nowMs = typeof input.now === "string" ? Date.parse(input.now) : typeof input.now === "number" ? input.now : Date.now();
	const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();
	const seatPod = input.pod ?? null;
	const seatTaskIds = new Set<string>([...(input.taskIds ?? [])]);
	for (const row of input.rows) if (seatMatches(row.assignee, input.seat)) seatTaskIds.add(row.id);
	const constraint = input.constraint ?? deriveConstraint(input.rows, effectiveNow);
	const podWip = new Map<string, number>();
	for (const row of input.rows) {
		const pod = podOf(row);
		if (pod === null || !["in_progress", "rework", "in_review"].includes(row.status)) continue;
		podWip.set(pod, (podWip.get(pod) ?? 0) + 1);
	}
	const exists = input.commandExists ?? ((target: string) => existsSync(target));
	const base = input.commandBase ?? process.cwd();
	const skipped: WakePacket["skipped"] = [];
	const candidates: WakePacketAction[] = [];
	for (const row of input.rows) {
		if (!isRow(row)) continue;
		const id = row.id;
		const status = row.status;
		const assignee = typeof row.assignee === "string" ? row.assignee : null;
		const skip = (reason: string): void => { skipped.push({ id, reason }); };
		if (terminal(row)) { skip(`status ${status} is not claimable`); continue; }
		const gate = GATE_LABELS.find(label => hasLabel(row, label));
		if (gate) { skip(`label ${gate} needs an owner/human decision, not a worker claim`); continue; }
		if (assignee && !seatMatches(assignee, input.seat)) { skip(`assigned to ${assignee}; owned work is never taken`); continue; }
		if (!acceptance(row).trim() || !replayable(row)) { skip("missing or unreplayable acceptance criteria"); continue; }
		const native = input.repo ? shell(["br", "show", id, "--db", join(input.repo, ".beads", "beads.db"), "--json"]) : null;
		const command = commandOf(row, input) ?? native;
		if (command) {
			const missing = scriptTargets(command).find(token => {
				const target = isAbsolute(token) ? token : resolve(input.commandBase ?? base, token);
				return !exists(target);
			});
			if (missing) { skip(`command target not found: ${missing}`); continue; }
		}
		const own = assignee !== null && seatMatches(assignee, input.seat);
		const rework = status === "rework" || hasLabel(row, "rework");
		if (status === "blocked") {
			if (!own) { skip("status blocked is not claimable"); continue; }
			candidates.push({ id, title: typeof row.title === "string" ? row.title : id, priority: priorityOf(row), station: "research", valueClass: "unblock-own", why: `unblock its own work on ${id}`, command });
			continue;
		}
		if (status === "in_progress" || rework) {
			if (!own) { skip(rework && !assignee ? "in rework; the owning seat must apply the requested rework first" : `status ${status} is not claimable`); continue; }
			candidates.push({ id, title: typeof row.title === "string" ? row.title : id, priority: priorityOf(row), station: rework ? "rework" : "finish", valueClass: "unblock-own", why: `unblock its own work on ${id}`, command });
			continue;
		}
		if (!["open", "ready"].includes(status)) { skip(`status ${status} is not claimable`); continue; }
		if (own) {
			candidates.push({ id, title: typeof row.title === "string" ? row.title : id, priority: priorityOf(row), station: "claim", valueClass: "unblock-own", why: `unblock its own owed work on ${id}`, command });
			continue;
		}
		const rowPod = podOf(row);
		const podEligible = seatPod === null || rowPod === null || rowPod === seatPod;
		const currentWip = rowPod !== null ? podWip.get(rowPod) ?? 0 : 0;
		const atWipLimit = input.wipLimit != null && rowPod !== null && currentWip >= input.wipLimit;
		const stageMatch = constraint !== null && stageOf(row) === constraint.stage;
		if (podEligible && !atWipLimit) {
			candidates.push({ id, title: typeof row.title === "string" ? row.title : id, priority: priorityOf(row), station: "claim", valueClass: "pod-ready", why: `take the top ready item in pod ${rowPod ?? "unknown"}`, command });
			continue;
		}
		if (stageMatch && constraint) {
			candidates.push({ id, title: typeof row.title === "string" ? row.title : id, priority: priorityOf(row), station: "claim", valueClass: "relieve-constraint", why: `relieve the measured conveyor constraint at ${constraint.stage}`, command });
			continue;
		}
		if (!podEligible) { skip(`belongs to pod ${rowPod}, not seat pod ${seatPod}`); continue; }
		if (atWipLimit) { skip(`pod ${rowPod} at WIP limit ${currentWip}/${String(input.wipLimit)}`); continue; }
		skip(`does not relieve the measured conveyor constraint at ${constraint?.stage ?? "none"}`);
	}
	const ranked = input.disableRanking
		? [...candidates]
		: [...candidates].sort((a, b) => CLASS_RANK[a.valueClass] - CLASS_RANK[b.valueClass] || a.priority - b.priority || a.id.localeCompare(b.id, "en"));
	const actions = ranked.slice(0, MAX_ACTIONS);
	const findings = normalizeFindings(input.findings, seatPod, seatTaskIds, effectiveNow);
	const reason = actions.length
		? null
		: skipped.length
			? `${SKIP}: ${skipped.slice(0, MAX_SKIP_REASONS).map(line => `${line.id}: ${line.reason}`).join("; ")}`
			: `${SKIP}: tracker returned 0 rows and named no refused row`;
	return { seat: input.seat, now: new Date(effectiveNow).toISOString(), actions, constraint, findings, reason, skipped };
}

export function formatWakePacket(packet: WakePacket): string {
	const lines: string[] = [];
	if (!packet.actions.length) lines.push(`NO ELIGIBLE WORK: ${packet.reason}`);
	for (const [index, action] of packet.actions.entries())
		lines.push(`NEXT-ACTION ${index + 1}: ${action.id} P${action.priority} [${action.station}/${action.valueClass}] ${action.why}${action.command ? ` -> ${action.command}` : ""}`);
	if (packet.constraint) lines.push(`CONSTRAINT ${packet.constraint.stage}: wip=${packet.constraint.wip} age=${packet.constraint.ageSeconds}s`);
	for (const finding of packet.findings) lines.push(`RESEARCH ${finding.date} ${finding.title} [${finding.source}]`);
	return lines.join("\n");
}

const OK_BOX = "- [ ] [a] [build] control: wake packet holds `bun test ./tests/cli/next-action.test.ts` -> rc 0";
function fixtureRow(id: string, fields: Record<string, unknown> = {}): Row {
	return { id, title: id, status: "open", assignee: null, labels: ["mission:demo"], priority: 2,
		acceptance_criteria: OK_BOX, updated_at: "2026-12-30T11:00:00Z", ...fields } as Row;
}

/** Planted fixtures and the mutation control; pure, deterministic, no live state. */
export function runNextActionSelftest(): { ok: boolean; lines: string[]; failures: string[] } {
	const now = "2026-12-30T12:00:00Z";
	const lines: string[] = [];
	const failures: string[] = [];
	const check = (ok: boolean, pass: string, failure: string): void => {
		if (ok) { lines.push(pass); return; }
		lines.push(`FAIL ${failure}`);
		failures.push(failure);
	};
	const constraint: PacketConstraint = { stage: "build", wip: 6, ageSeconds: 7200 };
	const plantRows: Row[] = [
		fixtureRow("plant-constraint", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 2 }),
		fixtureRow("plant-pod-p1", { labels: ["mission:demo", "pod:alpha"], priority: 1 }),
		fixtureRow("plant-p0", { assignee: "PLANT", status: "in_progress", labels: ["mission:demo", "pod:alpha"], priority: 0 }),
		fixtureRow("plant-pod-p2", { labels: ["mission:demo", "pod:alpha"], priority: 2 }),
	];
	const plantInput: WakePacketInput = { seat: "PLANT", pod: "alpha", rows: plantRows, constraint, now };
	const plant = buildWakePacket(plantInput);
	check(plant.actions.length === MAX_ACTIONS && plant.actions[0]?.id === "plant-p0" && plant.actions[0]?.priority === 0,
		`PLANT turn ended with P0 owed yields packet with top P0: ${plant.actions[0]?.id ?? "none"} P${String(plant.actions[0]?.priority ?? "?")} (top ${plant.actions.length} of ${plantRows.length} admissible actions)`,
		`PLANT turn ended with P0 owed did not yield top P0: ${plant.actions[0]?.id ?? "none"} P${String(plant.actions[0]?.priority ?? "?")}`);
	const staleRows = [fixtureRow("plant-p0", { assignee: "PLANT", status: "in_progress", labels: ["mission:demo", "pod:alpha"], priority: 0 })];
	const findings: PacketFinding[] = [
		{ title: "fresh frontier delta", source: "https://example.invalid/fresh", date: "2026-12-30T10:00:00Z", pods: ["alpha"] },
		{ title: "stale frontier delta", source: "https://example.invalid/stale", date: "2026-12-29T10:00:00Z", pods: ["alpha"] },
		{ title: "other pod delta", source: "https://example.invalid/other", date: "2026-12-30T10:00:00Z", pods: ["gamma"] },
	];
	const research = buildWakePacket({ seat: "PLANT", pod: "alpha", rows: staleRows, constraint, findings, now });
	const keptTitles = research.findings.map(finding => finding.title);
	const freshKept = research.findings.some(finding => finding.title === "fresh frontier delta" && finding.source === "https://example.invalid/fresh" && finding.date === "2026-12-30T10:00:00Z");
	const staleDropped = !keptTitles.includes("stale frontier delta") && !keptTitles.includes("other pod delta");
	check(freshKept && staleDropped,
		"PLANT stale research delta older than 24 h excluded: fresh delta kept with source and date; 26 h stale delta and unrelated pod dropped",
		"PLANT stale research delta older than 24 h was not excluded or the fresh delta was lost");
	const controlRows: Row[] = [
		fixtureRow("control-other", { assignee: "OtherSeat" }),
		fixtureRow("control-closed", { status: "closed" }),
		fixtureRow("control-gate", { labels: ["mission:demo", "owner-decision"] }),
		fixtureRow("control-empty", { acceptance_criteria: "" }),
	];
	const control = buildWakePacket({ seat: "CONTROL", pod: "alpha", rows: controlRows, constraint, now });
	const reasonNames = control.reason !== null && control.reason.startsWith(`${SKIP}:`)
		&& control.reason.includes("assigned to OtherSeat") && control.reason.includes("status closed")
		&& control.reason.includes("missing or unreplayable acceptance criteria");
	check(control.actions.length === 0 && reasonNames,
		`CONTROL seat with no admissible work names reason: ${control.reason ?? "none"}`,
		`CONTROL seat with no admissible work did not name the exact reason: ${control.reason ?? "none"}`);
	const missingCommand = buildWakePacket({
		seat: "PLANT", pod: "alpha", now, constraint,
		rows: [fixtureRow("sg-s1", { assignee: "PLANT", priority: 0, command: "python3 -B fixtures-missing/check_sg_goal.py S1" })],
		commandExists: () => false,
	});
	const boundSkipped = missingCommand.actions.length === 0 && missingCommand.skipped.some(line => line.id === "sg-s1" && line.reason.startsWith("command target not found:"));
	check(boundSkipped,
		`PLANT missing command target is not executable eligible work: ${missingCommand.skipped[0]?.reason ?? "none"}`,
		"PLANT missing command target was still offered as an eligible action");
	const unranked = buildWakePacket({ ...plantInput, disableRanking: true });
	const unrankedTop = unranked.actions[0];
	const rankingRemovedFails = unrankedTop?.id !== "plant-p0" || unrankedTop?.priority !== 0;
	check(rankingRemovedFails,
		`REMOVING the ranking fails the selftest: unranked packet top is ${unrankedTop?.id ?? "none"} P${String(unrankedTop?.priority ?? "?")} instead of plant-p0 P0`,
		"REMOVING the ranking did not change the packet top, so the ranking is not load-bearing");
	return { ok: failures.length === 0, lines, failures };
}

function readResearchInput(path: string): { items?: PacketFinding[]; error?: string } {
	try {
		const stat = statSync(path);
		if (!stat.isFile()) return { error: "not a file" };
		if (stat.size > MAX_RESEARCH_BYTES) return { error: `larger than ${MAX_RESEARCH_BYTES} bytes` };
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		const raw = Array.isArray(parsed) ? parsed
			: isRecord(parsed) && Array.isArray(parsed.findings) ? parsed.findings
			: isRecord(parsed) && Array.isArray(parsed.items) ? parsed.items
			: null;
		if (!raw) return { error: "no items or findings array" };
		const items: PacketFinding[] = [];
		for (const entry of raw) {
			if (!isRecord(entry)) continue;
			const title = typeof entry.title === "string" ? entry.title : null;
			const source = typeof entry.source === "string" ? entry.source : typeof entry.url === "string" ? entry.url : null;
			const date = typeof entry.date === "string" ? entry.date : typeof entry.published_at === "string" ? entry.published_at : null;
			if (!title || !source || !date) continue;
			const pods = Array.isArray(entry.pods) ? entry.pods.filter((value): value is string => typeof value === "string") : typeof entry.pod === "string" ? [entry.pod] : [];
			const taskIds = Array.isArray(entry.taskIds) ? entry.taskIds.filter((value): value is string => typeof value === "string")
				: isRecord(entry.gap) && typeof entry.gap.id === "string" ? [entry.gap.id] : [];
			items.push({ title, source, date, pods, taskIds });
		}
		return { items };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

export async function nextActionCommand(request: ParsedCommand): Promise<CliResult> {
	if (request.flags.has("--selftest")) {
		const result = runNextActionSelftest();
		const text = result.lines.join("\n");
		if (!result.ok)
			return { code: 1, data: { overall: "SELFTEST_FAIL", text },
				errors: [{ code: "NEXT_ACTION_SELFTEST_FAILED", message: result.failures.join("\n") || "wake-packet selftest failed",
					remediation: "Fix the wake-packet ranking, stale-delta filter, executable binding or no-work reason; nothing was changed." }], verification: "PERFORMED" };
		return { code: 0, data: { overall: "SELFTEST_PASS", text }, verification: "PERFORMED" };
	}
	const seatFlag = request.flags.get("--seat");
	const seat = typeof seatFlag === "string" ? seatFlag.trim() : (process.env.AGENT_NAME ?? "").trim();
	if (!seat)
		return { code: 2, data: { overall: "NOT_RUN" },
			errors: [{ code: "MISSING_SEAT", message: "pipeline next-action needs a seat", remediation: "Pass --seat NAME or set AGENT_NAME; the packet is built for one seat." }], verification: "NOT_RUN" };
	const repoFlag = request.flags.get("--repo");
	const repo = resolve(typeof repoFlag === "string" && repoFlag ? repoFlag : process.cwd());
	let rows: Row[];
	try {
		const fact: Observation = await realNextAdapters().issues({ repo, agent: seat });
		if (fact.status === "UNKNOWN")
			return { code: 1, data: { overall: "UNKNOWN", reason: fact.reason, text: `UNKNOWN: tracker unavailable — ${fact.reason}` },
				errors: [{ code: "TRACKER_UNKNOWN", message: fact.reason, remediation: "Restore the repository tracker, then rerun; no eligible-work claim was made." }], verification: "UNVERIFIED" };
		if (!Array.isArray(fact.value) || !fact.value.every(isRow))
			return { code: 1, data: { overall: "UNKNOWN", reason: "malformed tracker rows", text: "UNKNOWN: malformed tracker rows" },
				errors: [{ code: "TRACKER_MALFORMED", message: "malformed tracker rows", remediation: "Repair the tracker read; no eligible-work claim was made." }], verification: "UNVERIFIED" };
		rows = fact.value;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { code: 1, data: { overall: "UNKNOWN", reason, text: `UNKNOWN: tracker unavailable — ${reason}` },
			errors: [{ code: "TRACKER_UNKNOWN", message: reason, remediation: "Restore the repository tracker, then rerun; no eligible-work claim was made." }], verification: "UNVERIFIED" };
	}
	const warnings: string[] = [];
	let findings: PacketFinding[] = [];
	const researchFlag = request.flags.get("--research");
	if (typeof researchFlag === "string" && researchFlag.trim()) {
		const researchPath = isAbsolute(researchFlag) ? researchFlag : resolve(repo, researchFlag);
		const read = readResearchInput(researchPath);
		if (read.error) warnings.push(`research: ${read.error}; ranking continues without research findings`);
		else findings = read.items ?? [];
	}
	const packet = buildWakePacket({ seat, rows, findings, repo, commandBase: repo, now: Date.now() });
	const text = formatWakePacket(packet);
	return { code: 0, data: { overall: packet.actions.length ? "OK" : "NO_ELIGIBLE_WORK", seat, repo, packet, text }, warnings, verification: "UNVERIFIED" };
}
