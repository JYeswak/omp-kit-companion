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
 * A claim recommendation is authorized only when the resolved seat pod equals
 * the resolved row pod AND the resolved pod WIP is strictly below the resolved
 * limit. Missing pod or missing limit is never unlimited capacity: such a row
 * can only be a non-claim constraint-relief recommendation when its stage is
 * the measured constraint. A command naming a missing script target is never
 * offered as eligible work.
 *
 * The selftest (pipeline next-action --selftest) runs planted fixtures against
 * this exact builder, including the seat/pod/WIP discriminator and the
 * ranking-removal control, without reading live state.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { sameSeatIdentity } from "./planning-convert.ts";
import { realNextAdapters, type Adapters, type Observation } from "./next.ts";
import { run as kitlibRun } from "./kitlib/run.ts";
import { resolveRealBr } from "./kitlib/readonly-br.ts";
import { acceptance, hasLabel, replayable } from "./next-action-settlement.ts";
import { isRow, shell, type Row } from "./next-stage.ts";
import { wipLimit } from "./kitlib/wip-limit.ts";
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
export type PacketProvenance = {
	tracker: string;
	pod: { value: string | null; source: string };
	wipLimit: { value: number | null; source: string };
	capacity: { complete: boolean; source: string };
	research: { path: string | null; items: number };
};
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
	/** Authoritative complete active (in_progress/rework/in_review) counts by pod, independent of shown/plan-scoped rows. */
	podActive?: Readonly<Record<string, number>>;
	commands?: Readonly<Record<string, string>>;
	repo?: string;
	commandBase?: string;
	commandExists?: (target: string) => boolean;
	provenance?: PacketProvenance;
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
	provenance?: PacketProvenance;
};

const CLASS_RANK: Record<ValueClass, number> = { "unblock-own": 0, "pod-ready": 1, "relieve-constraint": 2 };

const seatMatches = (value: unknown, seat: string) => typeof value === "string" && sameSeatIdentity(value, seat);
const labelsOf = (row: Row): string[] => Array.isArray(row.labels) ? row.labels.filter((label): label is string => typeof label === "string") : [];
const terminal = (row: Row) => row.status === "closed" || row.status === "tombstone";
const priorityOf = (row: Row) => Number.isFinite(Number(row.priority)) ? Number(row.priority) : 4;
const podOf = (row: Row): string | null => {
	const pods = new Set<string>();
	for (const label of labelsOf(row)) {
		if (!label.startsWith("pod:")) continue;
		const value = label.slice(4).trim();
		if (value) pods.add(value);
	}
	return pods.size === 1 ? [...pods][0]! : null;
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

const normalizedLimit = (value: number | null | undefined): number | null => {
	const limit = Number(value);
	return value != null && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : null;
};

/** Pure wake-packet builder shared by the CLI, consumers and the planted selftest. */
export function buildWakePacket(input: WakePacketInput): WakePacket {
	const nowMs = typeof input.now === "string" ? Date.parse(input.now) : typeof input.now === "number" ? input.now : Date.now();
	const effectiveNow = Number.isFinite(nowMs) ? nowMs : Date.now();
	const seatPod = typeof input.pod === "string" && input.pod.trim() ? input.pod.trim() : null;
	const limit = normalizedLimit(input.wipLimit);
	const podActive = input.podActive;
	const capacityKnown = podActive !== undefined;
	const seatTaskIds = new Set<string>([...(input.taskIds ?? [])]);
	for (const row of input.rows) if (seatMatches(row.assignee, input.seat)) seatTaskIds.add(row.id);
	const constraint = input.constraint ?? deriveConstraint(input.rows, effectiveNow);
	const exists = input.commandExists ?? ((target: string) => existsSync(target));
	const base = input.commandBase ?? process.cwd();
	const inspect = (id: string): string | null => input.repo ? shell(["br", "show", id, "--db", join(input.repo, ".beads", "beads.db"), "--json"]) : null;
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
		const native = inspect(id);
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
		const title = typeof row.title === "string" ? row.title : id;
		const priority = priorityOf(row);
		if (status === "blocked") {
			if (!own) { skip("status blocked is not claimable"); continue; }
			candidates.push({ id, title, priority, station: "research", valueClass: "unblock-own", why: `unblock its own work on ${id}`, command });
			continue;
		}
		if (status === "in_progress" || rework) {
			if (!own) { skip(rework && !assignee ? "in rework; the owning seat must apply the requested rework first" : `status ${status} is not claimable`); continue; }
			candidates.push({ id, title, priority, station: rework ? "rework" : "finish", valueClass: "unblock-own", why: `unblock its own work on ${id}`, command });
			continue;
		}
		if (!["open", "ready"].includes(status)) { skip(`status ${status} is not claimable`); continue; }
		const rowPod = podOf(row);
		const podMatches = seatPod !== null && rowPod !== null && seatPod === rowPod;
		const currentWip = rowPod !== null && capacityKnown ? podActive[rowPod] ?? 0 : null;
		const belowLimit = currentWip !== null && limit !== null && currentWip < limit;
		const claimAuthorized = podMatches && belowLimit;
		if (own) {
			candidates.push({ id, title, priority, station: claimAuthorized ? "claim" : "research", valueClass: "unblock-own",
				why: claimAuthorized ? `unblock its own owed work on ${id}`
					: `unblock its own owed work on ${id}; claim not authorized (pod ${rowPod ?? "unknown"} vs seat pod ${seatPod ?? "unknown"}, WIP ${currentWip ?? "unknown"}/${limit ?? "unknown"})`,
				command: claimAuthorized ? command : inspect(id) });
			continue;
		}
		const stageMatch = constraint !== null && stageOf(row) === constraint.stage;
		if (claimAuthorized) {
			candidates.push({ id, title, priority, station: "claim", valueClass: "pod-ready",
				why: `take the top ready item in pod ${rowPod}`, command });
			continue;
		}
		if (stageMatch && constraint) {
			candidates.push({ id, title, priority, station: "research", valueClass: "relieve-constraint",
				why: `relieve the measured conveyor constraint at ${constraint.stage} on ${id} (no claim: pod ${rowPod ?? "unknown"} vs seat pod ${seatPod ?? "unknown"}, WIP ${currentWip ?? "unknown"}/${limit ?? "unknown"})`,
				command: inspect(id) });
			continue;
		}
		if (!podMatches) {
			skip(seatPod === null ? `seat pod unresolved; no claim authorized for row pod ${rowPod ?? "unknown"}` : `belongs to pod ${rowPod ?? "unknown"}, not seat pod ${seatPod}; no claim authorized`);
		} else if (!capacityKnown) {
			skip(`authoritative pod WIP capacity unresolved for pod ${rowPod ?? "unknown"}; no claim authorized`);
		} else if (limit === null) {
			skip(`WIP limit unresolved for pod ${rowPod ?? "unknown"}; no claim authorized`);
		} else if (!belowLimit) {
			skip(`pod ${rowPod} at WIP limit ${currentWip ?? "unknown"}/${limit}; no claim authorized`);
		}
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
	return { seat: input.seat, now: new Date(effectiveNow).toISOString(), actions, constraint, findings, reason, skipped,
		...(input.provenance ? { provenance: input.provenance } : {}) };
}

export function formatWakePacket(packet: WakePacket): string {
	const lines: string[] = [];
	if (!packet.actions.length) lines.push(`NO ELIGIBLE WORK: ${packet.reason}`);
	for (const [index, action] of packet.actions.entries())
		lines.push(`NEXT-ACTION ${index + 1}: ${action.id} P${action.priority} [${action.station}/${action.valueClass}] ${action.why}${action.command ? ` -> ${action.command}` : ""}`);
	if (packet.constraint) lines.push(`CONSTRAINT ${packet.constraint.stage}: wip=${packet.constraint.wip} age=${packet.constraint.ageSeconds}s`);
	if (packet.provenance) lines.push(`PROVENANCE tracker=${packet.provenance.tracker} pod=${packet.provenance.pod.value ?? "unresolved"}(${packet.provenance.pod.source}) wipLimit=${packet.provenance.wipLimit.value ?? "unresolved"}(${packet.provenance.wipLimit.source}) capacity=${packet.provenance.capacity.complete ? "complete" : "unknown"}(${packet.provenance.capacity.source}) research=${packet.provenance.research.path ?? "none"}:${packet.provenance.research.items}`);
	for (const finding of packet.findings) lines.push(`RESEARCH ${finding.date} ${finding.title} [${finding.source}]`);
	return lines.join("\n");
}

const OK_BOX = "- [ ] [a] [build] control: wake packet holds `bun test ./tests/cli/next-action.test.ts` -> rc 0";
function fixtureRow(id: string, fields: Record<string, unknown> = {}): Row {
	return { id, title: id, status: "open", assignee: null, labels: ["mission:demo"], priority: 2,
		acceptance_criteria: OK_BOX, updated_at: "2026-12-30T11:00:00Z", ...fields } as Row;
}

/** Planted fixtures and the mutation controls; pure, deterministic, no live state. */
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
	const plantInput: WakePacketInput = { seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 1, beta: 0 }, rows: plantRows, constraint, now };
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
	const research = buildWakePacket({ seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 1 }, rows: staleRows, constraint, findings, now });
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
	const control = buildWakePacket({ seat: "CONTROL", pod: "alpha", wipLimit: 10, podActive: { alpha: 0 }, rows: controlRows, constraint, now });
	const reasonNames = control.reason !== null && control.reason.startsWith(`${SKIP}:`)
		&& control.reason.includes("assigned to OtherSeat") && control.reason.includes("status closed")
		&& control.reason.includes("missing or unreplayable acceptance criteria");
	check(control.actions.length === 0 && reasonNames,
		`CONTROL seat with no admissible work names reason: ${control.reason ?? "none"}`,
		`CONTROL seat with no admissible work did not name the exact reason: ${control.reason ?? "none"}`);
	const missingCommand = buildWakePacket({
		seat: "PLANT", pod: "alpha", wipLimit: 10, podActive: { alpha: 0 }, now, constraint,
		rows: [fixtureRow("sg-s1", { assignee: "PLANT", priority: 0, command: "python3 -B fixtures-missing/check_sg_goal.py S1" })],
		commandExists: () => false,
	});
	const boundSkipped = missingCommand.actions.length === 0 && missingCommand.skipped.some(line => line.id === "sg-s1" && line.reason.startsWith("command target not found:"));
	check(boundSkipped,
		`PLANT missing command target is not executable eligible work: ${missingCommand.skipped[0]?.reason ?? "none"}`,
		"PLANT missing command target was still offered as an eligible action");
	const shapeRows: Row[] = [
		fixtureRow("alpha-owed", { labels: ["mission:demo", "pod:alpha", "stage:build"], priority: 0 }),
		fixtureRow("beta-ready", { labels: ["mission:demo", "pod:beta"], priority: 1 }),
		fixtureRow("own-blocked", { assignee: "Beta", status: "blocked", labels: ["mission:demo", "pod:beta"], priority: 2 }),
	];
	const shape = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 0, alpha: 0 }, rows: shapeRows, constraint, now });
	const alphaAction = shape.actions.find(action => action.id === "alpha-owed");
	const betaAction = shape.actions.find(action => action.id === "beta-ready");
	const ownAction = shape.actions.find(action => action.id === "own-blocked");
	const crossNonClaim = alphaAction === undefined || (alphaAction.station !== "claim" && alphaAction.valueClass === "relieve-constraint");
	const samePodControl = betaAction?.station === "claim" && betaAction?.valueClass === "pod-ready" && ownAction?.valueClass === "unblock-own";
	check(crossNonClaim && samePodControl,
		`CONTROL same-pod under limit is claim/pod-ready and own blocked work is unblock-own; cross-pod row is relief-only (${alphaAction ? `${alphaAction.station}/${alphaAction.valueClass}` : "absent"})`,
		`seat/pod discriminator failed: alpha=${alphaAction?.station ?? "absent"}/${alphaAction?.valueClass ?? "-"} beta=${betaAction?.station ?? "absent"}/${betaAction?.valueClass ?? "-"} own=${ownAction?.station ?? "absent"}/${ownAction?.valueClass ?? "-"}`);
	const atLimitRows: Row[] = [
		fixtureRow("beta-active", { status: "in_progress", assignee: "OtherSeat", labels: ["mission:demo", "pod:beta"], priority: 1 }),
		fixtureRow("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 0 }),
	];
	const atLimit = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 1 }, rows: atLimitRows, constraint, now });
	const atLimitAction = atLimit.actions.find(action => action.id === "beta-ready");
	const atLimitOk = atLimitAction === undefined || (atLimitAction.station !== "claim" && atLimitAction.valueClass === "relieve-constraint");
	const saturated = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 1 }, rows: atLimitRows, constraint: { ...constraint, stage: "review" }, now });
	check(atLimitOk && saturated.actions.length === 0,
		`PLANT at-limit ready row is never a claim (${atLimitAction ? `${atLimitAction.station}/${atLimitAction.valueClass}` : "absent"}); saturated no-constraint row yields no action`,
		`at-limit discriminator failed: action=${atLimitAction?.station ?? "absent"}/${atLimitAction?.valueClass ?? "-"} saturated=${saturated.actions.length}`);
	const unknownPod = buildWakePacket({ seat: "Beta", pod: null, wipLimit: 1, podActive: { beta: 0 }, rows: [fixtureRow("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 0 })], constraint, now });
	const unknownLimit = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: null, podActive: { beta: 0 }, rows: [fixtureRow("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 0 })], constraint, now });
	const unknownCapacity = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, rows: [fixtureRow("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 0 })], constraint, now });
	const scopedZero = buildWakePacket({ seat: "Beta", pod: "beta", wipLimit: 1, podActive: { beta: 1 }, rows: [fixtureRow("beta-ready", { labels: ["mission:demo", "pod:beta", "stage:build"], priority: 0 })], constraint, now });
	const unknownOk = [unknownPod, unknownLimit, unknownCapacity, scopedZero].every(packet => {
		const action = packet.actions.find(item => item.id === "beta-ready");
		return action === undefined || (action.station !== "claim" && action.valueClass === "relieve-constraint");
	});
	check(unknownOk,
		"PLANT unknown pod, unknown WIP limit or unknown authoritative capacity is never a claim; shown count 0 with authoritative active peer 1/1 is never a claim; only matching-stage relief remains",
		`unknown authority accepted: pod=${unknownPod.actions[0]?.station ?? "absent"}/${unknownPod.actions[0]?.valueClass ?? "-"} limit=${unknownLimit.actions[0]?.station ?? "absent"}/${unknownLimit.actions[0]?.valueClass ?? "-"} capacity=${unknownCapacity.actions[0]?.station ?? "absent"}/${unknownCapacity.actions[0]?.valueClass ?? "-"} scoped0=${scopedZero.actions[0]?.station ?? "absent"}/${scopedZero.actions[0]?.valueClass ?? "-"}`);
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

export type WakeCollectOptions = {
	repo: string;
	seat: string;
	env?: Record<string, string | undefined>;
	pod?: string | null;
	wipLimit?: number | null;
	podActive?: Readonly<Record<string, number>>;
	researchPath?: string | null;
	adapters?: Adapters;
	now?: number;
};
export type WakeCollectResult = { ok: true; packet: WakePacket } | { ok: false; reason: string };

const ACTIVE_STATUSES = ["in_progress", "rework", "in_review"] as const;
const MAX_ACTIVE_ROWS = 500;

/** Complete active counts by pod, independent of plan scope. Incomplete/unreadable => capacity unknown. */
export async function authoritativePodActive(repo: string,
	deps: { run?: typeof kitlibRun; brPath?: string } = {}): Promise<{ complete: boolean; activeByPod?: Record<string, number>; source: string }> {
	const db = join(repo, ".beads", "beads.db");
	if (!existsSync(db)) return { complete: false, source: "tracker missing" };
	const br = deps.brPath ? { ok: true as const, path: deps.brPath, skipped: [] } : resolveRealBr(process.env.PATH);
	if (!br.ok) return { complete: false, source: "br unavailable" };
	const run = deps.run ?? kitlibRun;
	const result = await run([br.path, "list", ...ACTIVE_STATUSES.flatMap(status => ["--status", status]),
		"--limit", String(MAX_ACTIVE_ROWS), "--json", "--no-auto-import", "--no-auto-flush", "--db", db],
		{ cwd: repo, deadline_s: 10, grace_s: 0.2, max_output_bytes: 16 << 20 });
	const stdout = new TextDecoder().decode(result.stdout);
	if (result.timed_out || result.truncated || result.rc !== 0) {
		// The repeated status filter is all-or-nothing: an undeclared active status makes the whole count unknown.
		if (result.rc !== 0 && stdout.includes("VALIDATION_FAILED") && stdout.includes("unknown status"))
			return { complete: false, source: "br list active statuses unsupported" };
		return { complete: false, source: "br list active statuses unreadable" };
	}
	let parsed: unknown;
	try { parsed = JSON.parse(stdout); } catch { return { complete: false, source: "br list active statuses malformed" }; }
	const list = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.issues) ? parsed.issues : null;
	if (list === null) return { complete: false, source: "br list active statuses unsupported shape" };
	if (isRecord(parsed) && typeof parsed.has_more !== "boolean")
		return { complete: false, source: "br list active statuses malformed has_more" };
	if ((isRecord(parsed) && parsed.has_more === true) || list.length >= MAX_ACTIVE_ROWS)
		return { complete: false, source: `br list active statuses capped at ${MAX_ACTIVE_ROWS}` };
	const rows = new Map<string, Row>();
	for (const row of list) {
		if (!isRow(row)) return { complete: false, source: "br list active statuses malformed row" };
		if (!ACTIVE_STATUSES.includes(row.status as typeof ACTIVE_STATUSES[number]))
			return { complete: false, source: `br list active statuses unexpected status ${row.status}` };
		const pod = podOf(row);
		if (pod === null) return { complete: false, source: `br list active statuses row ${row.id} missing or ambiguous pod` };
		const prior = rows.get(row.id);
		if (prior) {
			if (prior.status !== row.status)
				return { complete: false, source: `br list active statuses conflicting duplicate status row ${row.id}` };
			if (podOf(prior) !== pod)
				return { complete: false, source: `br list active statuses conflicting duplicate pod row ${row.id}` };
			// Idempotent equal duplicates (same id, status, and one normalized pod) collapse to a single count.
		}
		rows.set(row.id, row);
	}
	const activeByPod: Record<string, number> = {};
	for (const row of rows.values()) {
		const pod = podOf(row);
		if (pod === null) return { complete: false, source: `br list active row ${row.id} missing or ambiguous pod` };
		activeByPod[pod] = (activeByPod[pod] ?? 0) + 1;
	}
	return { complete: true, activeByPod, source: "br list active statuses complete" };
}

async function ownSeatRows(repo: string, seat: string): Promise<Row[]> {
	const db = join(repo, ".beads", "beads.db");
	if (!existsSync(db)) return [];
	const br = resolveRealBr(process.env.PATH);
	if (!br.ok) return [];
	try {
		const result = await kitlibRun([br.path, "list", "--assignee", seat, "--limit", "50", "--json", "--no-auto-import", "--no-auto-flush", "--db", db],
			{ cwd: repo, deadline_s: 10, grace_s: 0.2, max_output_bytes: 16 << 20 });
		if (result.timed_out || result.truncated || result.rc !== 0) return [];
		const parsed: unknown = JSON.parse(new TextDecoder().decode(result.stdout));
		const raw = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.issues) ? parsed.issues : [];
		return raw.filter(isRow);
	} catch { return []; }
}

/** Read-only live inputs for a wake packet: bounded tracker read, resolved pod/limit, optional frontier file. */
export async function collectWakePacket(options: WakeCollectOptions): Promise<WakeCollectResult> {
	const env = options.env ?? process.env;
	const repo = resolve(options.repo);
	const adapters = options.adapters ?? realNextAdapters();
	let fact: Observation;
	try { fact = await adapters.issues({ repo, agent: options.seat }); }
	catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
	if (fact.status === "UNKNOWN") return { ok: false, reason: fact.reason };
	if (!Array.isArray(fact.value) || !fact.value.every(isRow)) return { ok: false, reason: "malformed tracker rows" };
	const rows = new Map<string, Row>(fact.value.map((row: Row) => [row.id, row]));
	if (typeof adapters.ready === "function") {
		try {
			const ready = await adapters.ready({ repo, agent: options.seat });
			if (ready.status === "KNOWN" && Array.isArray(ready.value))
				for (const row of ready.value) if (isRow(row) && !rows.has(row.id)) rows.set(row.id, row);
		} catch { /* independent ready work is preserved when readable, never invented */ }
	}
	if (!options.adapters) for (const row of await ownSeatRows(repo, options.seat)) if (!rows.has(row.id)) rows.set(row.id, row);
	const capacity = options.podActive !== undefined
		? { complete: true, activeByPod: options.podActive, source: "option" }
		: options.adapters ? { complete: false, source: "caller supplied no complete active count" } : await authoritativePodActive(repo);
	const podActive = capacity.complete ? capacity.activeByPod : undefined;
	const envPod = typeof env.OMP_KIT_POD === "string" && env.OMP_KIT_POD.trim() ? env.OMP_KIT_POD.trim() : null;
	const pod = options.pod !== undefined ? (options.pod?.trim() || null) : envPod;
	const podSource = options.pod !== undefined ? "--pod" : envPod ? "OMP_KIT_POD" : "unresolved";
	let limit = normalizedLimit(options.wipLimit);
	let limitSource = "--wip-limit";
	if (limit === null) {
		limit = await wipLimit(repo, env);
		limitSource = typeof env.OMP_KIT_WIP_LIMIT === "string" && env.OMP_KIT_WIP_LIMIT !== "" ? "OMP_KIT_WIP_LIMIT" : ".beads/policy.yaml or default";
	}
	const researchPath = options.researchPath !== undefined
		? (options.researchPath && options.researchPath.trim() ? options.researchPath : null)
		: (typeof env.OMP_KIT_RESEARCH_DELTA === "string" && env.OMP_KIT_RESEARCH_DELTA.trim() ? env.OMP_KIT_RESEARCH_DELTA
			: existsSync(join(repo, ".omp", "frontier-intake.json")) ? join(repo, ".omp", "frontier-intake.json") : null);
	let findings: PacketFinding[] = [];
	let researchUsed: string | null = null;
	if (researchPath !== null) {
		const read = readResearchInput(researchPath);
		if (!read.error) { findings = read.items ?? []; researchUsed = researchPath; }
	}
	const packet = buildWakePacket({ seat: options.seat, rows: [...rows.values()], findings, repo, commandBase: repo, pod, wipLimit: limit,
		...(podActive ? { podActive } : {}), now: options.now ?? Date.now(),
		provenance: { tracker: fact.source, pod: { value: pod, source: podSource }, wipLimit: { value: limit, source: limitSource },
			capacity: { complete: capacity.complete, source: capacity.source },
			research: { path: researchUsed, items: findings.length } } });
	return { ok: true, packet };
}

export async function collectWakePacketText(options: WakeCollectOptions): Promise<string | null> {
	const result = await collectWakePacket(options);
	return result.ok ? formatWakePacket(result.packet) : null;
}

export async function nextActionCommand(request: ParsedCommand): Promise<CliResult> {
	if (request.flags.has("--selftest")) {
		const result = runNextActionSelftest();
		const text = result.lines.join("\n");
		if (!result.ok)
			return { code: 1, data: { overall: "SELFTEST_FAIL", text },
				errors: [{ code: "NEXT_ACTION_SELFTEST_FAILED", message: result.failures.join("\n") || "wake-packet selftest failed",
					remediation: "Fix the wake-packet ranking, pod/WIP discriminator, stale-delta filter, executable binding or no-work reason; nothing was changed." }], verification: "PERFORMED" };
		return { code: 0, data: { overall: "SELFTEST_PASS", text }, verification: "PERFORMED" };
	}
	const seatFlag = request.flags.get("--seat");
	const seat = typeof seatFlag === "string" ? seatFlag.trim() : (process.env.AGENT_NAME ?? "").trim();
	if (!seat)
		return { code: 2, data: { overall: "NOT_RUN" },
			errors: [{ code: "MISSING_SEAT", message: "pipeline next-action needs a seat", remediation: "Pass --seat NAME or set AGENT_NAME; the packet is built for one seat." }], verification: "NOT_RUN" };
	const repoFlag = request.flags.get("--repo");
	const repo = resolve(typeof repoFlag === "string" && repoFlag ? repoFlag : process.cwd());
	const podFlag = request.flags.get("--pod");
	const pod = typeof podFlag === "string" ? podFlag.trim() : undefined;
	const limitFlag = request.flags.get("--wip-limit");
	let limit: number | undefined;
	if (limitFlag !== undefined) {
		const parsed = typeof limitFlag === "string" ? Number(limitFlag) : Number.NaN;
		if (!Number.isFinite(parsed) || parsed <= 0)
			return { code: 2, data: { overall: "NOT_RUN" },
				errors: [{ code: "INVALID_WIP_LIMIT", message: "--wip-limit must be a positive integer", remediation: "Pass --wip-limit N with N >= 1; no packet was built." }], verification: "NOT_RUN" };
		limit = Math.floor(parsed);
	}
	const researchFlag = request.flags.get("--research");
	const researchPath = typeof researchFlag === "string" && researchFlag.trim() ? (isAbsolute(researchFlag) ? researchFlag : resolve(repo, researchFlag)) : undefined;
	const collected = await collectWakePacket({ repo, seat, env: process.env, ...(pod !== undefined ? { pod } : {}), ...(limit !== undefined ? { wipLimit: limit } : {}), ...(researchPath !== undefined ? { researchPath } : {}) });
	if (!collected.ok)
		return { code: 1, data: { overall: "UNKNOWN", reason: collected.reason, text: `UNKNOWN: tracker unavailable — ${collected.reason}` },
			errors: [{ code: "TRACKER_UNKNOWN", message: collected.reason, remediation: "Restore the repository tracker, then rerun; no eligible-work claim was made." }], verification: "UNVERIFIED" };
	const packet = collected.packet;
	const text = formatWakePacket(packet);
	return { code: 0, data: { overall: packet.actions.length ? "OK" : "NO_ELIGIBLE_WORK", seat, repo, packet, text }, warnings: [], verification: "UNVERIFIED" };
}
