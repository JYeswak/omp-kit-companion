/**
 * PIPECHECK1 (ompkit-dv2n6): one acceptance grammar shared by `omp-kit pipeline check --bead`
 * and the create-time lint rule. The leading role word is the only place a box may declare
 * `control:` or `planted:`; the filing contract closes declared paths over acceptance files,
 * the release-note fragment and README beside shared command/skill/rule surfaces.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptanceNamedPaths, acceptanceScratchPaths, declaredCovers, fragmentPathFor } from "./admit-derive.ts";

/** The leading `control:`/`planted:` word; nothing else is a house role word. */
export const HOUSE_ROLE_WORD = /^\s*(control|planted)\s*:/i;

const TEST_ROOT = /^(?:tests?|spec|__tests__|Tests)\//;
const TEST_BASENAME = /(?:\.test\.|\.spec\.|_test\.|Tests\.).|^test_.+\.py$/;

/** Test or test-data path, in any layout the driver accepts (TESTPATH1 classifier). */
export function isTestPath(path: string): boolean {
	return TEST_ROOT.test(path) || TEST_BASENAME.test(path.slice(path.lastIndexOf("/") + 1));
}

export interface AcceptanceProblem {
	code: "ACCEPTANCE_IN_DESCRIPTION" | "PATHS_NOT_CLOSED" | "PATHS_NO_TEST" | "TRACKER_POLICY_MISSING" | "LIVE_ARGV" | "CONTROL_MISSING" | "PLANT_MISSING";
	field: string;
	detail: string;
}

export interface AcceptanceGrammarFields {
	acceptance: { boxes: readonly { label: string; cmd: string; role?: string; body?: string }[] };
	paths: string[];
	live: boolean;
	liveBoxes?: readonly { label: string }[];
	unreplayable: readonly string[];
}

export interface AcceptanceGrammarInput {
	id: string;
	description: string;
	acceptanceCriteria: string;
	fields: AcceptanceGrammarFields;
	repo?: string;
}

/** Every acceptance box written in the description under an `Acceptance:` heading, or null. */
function descriptionAcceptanceBoxes(description: string): string | null {
	const lines = description.split(/\r?\n/);
	const boxes: string[] = [];
	let inSection = false;
	for (const line of lines) {
		const heading = /^\s*(?:#{1,6}\s*)?\*{0,2}Acceptance\*{0,2}\s*:\s*\*{0,2}\s*(.*)$/i.exec(line);
		if (heading !== null) {
			inSection = true;
			const rest = (heading[1] ?? "").trim();
			if (rest.startsWith("- [")) boxes.push(rest);
			continue;
		}
		if (!inSection) continue;
		const trimmed = line.trim();
		if (trimmed === "") continue;
		if (/^- \[[ xX]\]/.test(trimmed)) { boxes.push(trimmed); continue; }
		if (/^\s/.test(line)) continue;
		break;
	}
	return boxes.length > 0 ? boxes.join("\n") : null;
}

/** Whether the tracker's policy text gates the in_review -> closed transition. Text read: br has no policy print verb. */
export function policyGatesReviewToClosed(text: string): boolean {
	const lines = text.split(/\r?\n/);
	let gatesIndent: number | null = null;
	for (let at = 0; at < lines.length; at++) {
		const raw = lines[at]!;
		if (raw.trim() === "" || /^\s*#/.test(raw)) continue;
		const indent = raw.length - raw.trimStart().length;
		if (gatesIndent !== null && indent <= gatesIndent) gatesIndent = null;
		if (/^\s*gates\s*:\s*(?:#.*)?$/.test(raw)) { gatesIndent = indent; continue; }
		if (gatesIndent === null || indent <= gatesIndent) continue;
		const key = /^\s*["']?in_review\s*->\s*closed["']?\s*:\s*(.*)$/.exec(raw);
		if (key === null) continue;
		const inline = (key[1] ?? "").trim();
		if (/\b(?:require_all|min_reviewers)\b/.test(inline)) return true;
		const keyIndent = indent;
		for (let next = at + 1; next < lines.length; next++) {
			const child = lines[next]!;
			if (child.trim() === "" || /^\s*#/.test(child)) continue;
			const childIndent = child.length - child.trimStart().length;
			if (childIndent <= keyIndent) break;
			if (/\b(?:require_all|min_reviewers)\b/.test(child)) return true;
		}
	}
	return false;
}

/** The tracker policy refusing every gate report: absent file or no in_review -> closed gate. */
function trackerPolicyProblem(repo: string): string | null {
	const policyPath = join(repo, ".beads", "policy.yaml");
	let text: string;
	try { text = readFileSync(policyPath, "utf8"); }
	catch {
		return `no .beads/policy.yaml in ${repo} gates the in_review -> closed transition; copy config/beads-policy.template.yaml to .beads/policy.yaml (a tracker with no policy refuses every gate report and ends the run BLOCKED:reviewer-gate)`;
	}
	if (policyGatesReviewToClosed(text)) return null;
	return `.beads/policy.yaml in ${repo} declares no in_review -> closed gate; copy the gated transition from config/beads-policy.template.yaml to .beads/policy.yaml (a tracker whose policy gates no in_review -> closed transition refuses every gate report)`;
}

const ACCEPTANCE_HELPER = /^(?:scripts\/plant-parent\.sh|scripts\/kitlib-tmp\.sh|scripts\/commit-preflight\.sh|tests\/cli\/fixture-process\.ts|tests\/cli\/fixture-deadline\.ts)$/;

/**
 * The filing-time grammar: acceptance field vs description, house live refusal, declared path closure,
 * test-path requirement and the tracker policy gate. Returns every problem in refusal order.
 */
export function acceptanceProblems(input: AcceptanceGrammarInput): AcceptanceProblem[] {
	const problems: AcceptanceProblem[] = [];
	const { id, description, acceptanceCriteria, fields } = input;
	if (acceptanceCriteria.trim() === "" && fields.acceptance.boxes.length === 0) {
		const boxes = descriptionAcceptanceBoxes(description);
		if (boxes !== null) {
			problems.push({ code: "ACCEPTANCE_IN_DESCRIPTION", field: "acceptance",
				detail: `acceptance_criteria is empty but the description holds acceptance boxes under Acceptance:; move them into the field with \`br update ${id} --acceptance-criteria '<boxes>'\`` });
			return problems;
		}
	}
	const boxes = fields.acceptance.boxes;
	const roleWord = (box: { role?: string; body?: string }, role: string): boolean => box.role === role || (typeof box.body === "string" && HOUSE_ROLE_WORD.exec(box.body)?.[1]?.toLowerCase() === role);
	if (!boxes.some((box) => roleWord(box, "control"))) {
		const label = boxes[0]?.label ?? "a";
		problems.push({ code: "CONTROL_MISSING", field: "control",
			detail: `box [${label}] is missing the leading word control:; write \`control:\` as the leading word of one acceptance box (it is judged by its stated rc)` });
	}
	if (!boxes.some((box) => roleWord(box, "planted"))) {
		const label = boxes.at(-1)?.label ?? "b";
		problems.push({ code: "PLANT_MISSING", field: "planted",
			detail: `box [${label}] is missing the leading word planted:; write \`planted:\` as the leading word of one acceptance box (it is judged by its stated rc)` });
	}
	if (fields.live || (fields.liveBoxes?.length ?? 0) > 0) {
		const label = fields.liveBoxes?.[0]?.label ?? "live";
		problems.push({ code: "LIVE_ARGV", field: "live",
			detail: `live acceptance box [${label}]: [live] boxes are refused at filing; write the box as [build] with a leading control: or planted: word` });
	}
	const hasPathsLine = /^\s*paths\s*:/im.test(description);
	const paths = fields.paths;
	if (hasPathsLine && paths.length > 0) {
		for (const path of paths) {
			const expectedFragment = fragmentPathFor(id);
			if (path.startsWith("changelog.d/") && path !== expectedFragment) {
				problems.push({ code: "PATHS_NOT_CLOSED", field: "paths",
					detail: `paths declares the release-note fragment ${path}, not fragmentPathFor(${id}) = ${expectedFragment}; declare ${expectedFragment}` });
			}
		}
		const namedFiles: string[] = [];
		for (const box of fields.acceptance.boxes) {
			const scratch = acceptanceScratchPaths(box.cmd);
			for (const named of acceptanceNamedPaths(box.cmd)) {
				if (ACCEPTANCE_HELPER.test(named) || scratch.has(named)) continue;
				if (!namedFiles.includes(named)) namedFiles.push(named);
			}
		}
		for (const named of namedFiles) {
			if (!paths.some((declared) => declaredCovers(declared, named))) {
				problems.push({ code: "PATHS_NOT_CLOSED", field: "paths",
					detail: `acceptance names ${named}, which the bead's paths: line does not declare; add ${named} to paths:` });
			}
		}
		const sharedSurface = paths.find((path) => path === "src/commands.ts" || path.startsWith("skills/") || /^rules\/[^/]+\.md$/.test(path));
		if (sharedSurface !== undefined && !paths.includes("README.md")) {
			problems.push({ code: "PATHS_NOT_CLOSED", field: "paths",
				detail: `paths declares a shared command/skill/rule surface (${sharedSurface}), so paths: must also declare README.md` });
		}
	}
	if (paths.length > 0 && !paths.some(isTestPath)) {
		problems.push({ code: "PATHS_NO_TEST", field: "paths",
			detail: `paths declares no test path, so the driver refuses a candidate with NO_TEST_PATH and refuses a test path paths: does not own (CANDIDATE_ESCAPES_PATHS); add the test file to paths:` });
	}
	if (input.repo !== undefined) {
		const policy = trackerPolicyProblem(input.repo);
		if (policy !== null) problems.push({ code: "TRACKER_POLICY_MISSING", field: "policy", detail: policy });
	}
	return problems;
}
