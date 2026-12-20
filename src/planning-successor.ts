import type { EndStatePut } from "./planning-end-state.ts";
import { BEAD_ID } from "./send.ts";

// These verbs perform a stage action. The queue reader and the ready-bead
// dispatcher do not trigger a successor plan when the queue is exhausted.
const STAGE_VERBS = [
	"omp-kit pipeline run", "omp-kit pipeline resume", "omp-kit land", "omp-kit verify",
	"omp-kit pr open", "omp-kit project goal", "omp-kit send",
];
const DELIVERY_VERBS = ["omp-kit send"];
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})[ \t]+(\S.*)$/;

type Finding = { code: string; line: number | null; message: string };
type Stage = { title: string; line: number; level: number; declared: boolean };
type OwnerAction = { action: string; line: number };

function unquote(value: string): string {
	return value.startsWith("`") && value.endsWith("`") ? value.slice(1, -1) : value;
}

function allowedVerb(value: string, allowed: readonly string[]): boolean {
	const command = unquote(value);
	if (!allowed.some((verb) => command.startsWith(verb) && (
		command.length === verb.length || command[verb.length] === " " || command[verb.length] === "\t"
	))) return false;
	return !command.split(/[ \t]+/).some((word) => word === "-h" || word === "--help" || word === "--ack-pending" || word.startsWith("--ack-pending="));
}

function checkSuccessorPlan(source: string): Finding[] {
	const findings: Finding[] = [];
	const add = (code: string, line: number | null, message: string) => findings.push({ code, line, message });
	let fence = "";
	let triggerSeen = false;
	let stageSeen = false;
	let stage: Stage | null = null;
	let owner: OwnerAction | null = null;
	const finishStage = () => {
		if (stage && !stage.declared) add("STAGE_NEXT_ACTION_MISSING", stage.line, `Stage ${stage.title} needs its own Next action.`);
		stage = null;
	};
	const finishOwner = () => {
		if (owner) add("DELIVERY_MECHANISM_MISSING", owner.line, `Owner action "${owner.action}" needs a Delivery mechanism.`);
		owner = null;
	};
	const lines = source.split("\n");
	for (let index = 0; index < lines.length; index++) {
		const raw = lines[index]!;
		const marker = FENCE.exec(raw);
		if (marker) {
			if (!fence) { finishOwner(); fence = marker[1]!; }
			else if (marker[1]!.startsWith(fence) && !raw.slice(marker[0].length).trim()) fence = "";
			continue;
		}
		if (fence) continue;
		const line = index + 1;
		const text = raw.trim();
		if (!text) continue;
		const heading = HEADING.exec(text);
		if (heading) {
			finishOwner();
			const level = heading[1]!.length;
			const title = heading[2]!.trim();
			if (stage && level <= stage.level) finishStage();
			if (level < 2 || !title.toLowerCase().startsWith("stage:")) continue;
			finishStage();
			stageSeen = true;
			stage = { title: title.slice("stage:".length).trim() || "at line " + line, line, level, declared: false };
			continue;
		}
		const field = text.startsWith("- ") ? text.slice(2) : text;
		const colon = field.indexOf(":");
		const label = colon < 0 ? "" : field.slice(0, colon).trim().toLowerCase();
		const value = colon < 0 ? "" : field.slice(colon + 1).trim();
		if (owner && label === "delivery mechanism") {
			if (!allowedVerb(value, DELIVERY_VERBS)) add("DELIVERY_MECHANISM_INVALID", line, `Owner action "${owner.action}" needs a Delivery mechanism that delivers work, such as omp-kit send; posting a task is not delivery.`);
			owner = null;
			continue;
		}
		finishOwner();
		if (label === "successor trigger") {
			if (triggerSeen) add("SUCCESSOR_TRIGGER_DUPLICATE", line, "Declare exactly one Successor trigger.");
			triggerSeen = true;
			if (!value.startsWith("bead ") || !BEAD_ID.test(unquote(value.slice(5).trim()))) {
				add("SUCCESSOR_TRIGGER_INVALID", line, "No supported verb triggers a successor on queue exhaustion; name the building bead as Successor trigger: bead ID.");
			}
		} else if (label === "next action" && stage) {
			if (stage.declared) add("STAGE_NEXT_ACTION_DUPLICATE", line, `Stage ${stage.title} must name only one Next action.`);
			stage.declared = true;
			if (!allowedVerb(value, STAGE_VERBS)) add("STAGE_NEXT_ACTION_INVALID", line, `Stage ${stage.title} needs a Next action using an allowed verb: ${STAGE_VERBS.join(", ")}.`);
		} else if (label === "owner action") {
			owner = { action: value || "at line " + line, line };
		}
	}
	finishStage();
	finishOwner();
	if (!triggerSeen) add("SUCCESSOR_TRIGGER_MISSING", null, "Name the bead that builds the Successor trigger for when the queue runs out.");
	if (!stageSeen) add("STAGE_NEXT_ACTION_MISSING", null, "Declare a Stage: NAME heading and a Next action for each stage.");
	return findings;
}

export function scorePlanSuccessor(planText: string | null | undefined, stage: string | undefined, put: EndStatePut): void {
	if (planText === undefined) return;
	if (stage === "build") {
		put("plan_successor", null, true, "NOT_APPLICABLE", { stage });
		return;
	}
	if (planText === null) {
		put("plan_successor", null, true, "UNKNOWN", { reason: "plan text unavailable" });
		return;
	}
	const findings = checkSuccessorPlan(planText);
	const pass = findings.length === 0;
	put("plan_successor", pass, true, pass ? "PASS" : "FAIL", { findings });
}

export function planSuccessorLines(evidence: Record<string, unknown> | undefined): string[] {
	const findings = evidence?.findings as Finding[] | undefined;
	return findings?.map(({ line, code, message }) => `  ${line === null ? "" : `line ${line}: `}${code}: ${message}`) ?? [];
}
