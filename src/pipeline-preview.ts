import { isAbsolute } from "node:path";
import { readOnlyBrArgs } from "./kitlib/br-read.ts";
import { buildBeadPacket, PacketError, type BeadPacketInput, type PacketRole } from "./bead-packet.ts";
import type { BeadFields } from "./bead-pipeline.ts";
import { isBuildAcceptance, type AcceptanceBox } from "./pipeline-spec.ts";
import { judge, parseBoxes, replayExpectation } from "./verify.ts";

export interface ReplayReadback {
	/** Zero-based index in the build contract, not the repeatable WHAT letter. */
	index: number;
	at: "candidate" | "parent";
	rc: number | null;
	output: string;
}

export interface PreviewContext {
	bead: string;
	repo: string;
	resultDir: string;
	parent: string;
	packets?: readonly BeadPacketInput[];
	observations?: readonly ReplayReadback[];
}

export type SpecIssue = { code: string; field: string; detail: string; bytes?: number };
export type PreviewRefusal = { ok: false; state: string; issues: SpecIssue[]; nextArgv: string[] };
export type PreviewDecision = PreviewRefusal | { ok: true; contract: {
	bead: string; parent: string; repo: string; resultDir: string; ownedPaths: readonly string[];
	boxes: ReplayBox[]; installed: ReplayBox[]; packets: { role: PacketRole; bytes: number }[];
} };
type ReplayBox = { label: string; argv: [string, string, string]; expected: string; role?: "control" | "planted" };
const issue = (code: string, field: string, detail: string): SpecIssue => ({ code, field, detail });
const hex = /^[0-9a-f]{7,64}$/i;

/** Keep the intake guard's first diagnostic while the check reports every missing prerequisite. */
export function specIssues(fields: BeadFields, control: SpecIssue | null, preview = false): SpecIssue[] {
	const result: SpecIssue[] = [];
	const boxes = fields.acceptance.boxes;
	const live = fields.liveUnrunnable ?? [];
	if (fields.unreplayable.length > 0) result.push(issue("REPLAY_ARGV", "acceptance", `acceptance boxes omp-kit verify cannot replay: ${[...fields.unreplayable, ...live].join("; ")}`));
	else if (boxes.length === 0 || boxes.some(box => box.cmd.trim() === "")) result.push(issue("REPLAY_ARGV", "acceptance", "no runnable acceptance boxes (`- [ ] [a] [build] control: ...: \\`cmd\\` -> rc N`)"));
	if (live.length > 0) result.push(issue("LIVE_ARGV", "live", `live acceptance boxes with no runnable command: ${live.join("; ")} (write \`- [ ] [z] [live] <obligation>: \\\`cmd\\\` -> rc N\`)`));
	else if (fields.live && (fields.liveBoxes ?? []).length === 0) result.push(issue("LIVE_ARGV", "live", "live acceptance box: the driver cannot furnish live proof"));
	if (control !== null) result.push(control);
	if (!boxes.some(box => box.role === "planted")) result.push(issue("PLANT_MISSING", "planted", "no planted box: write `planted:` as the leading word of one acceptance box (it is judged by its stated rc)"));
	const uncovered = fields.newPaths ?? [];
	if (uncovered.length > 0) result.push(issue("OWNED_PATHS", "paths", `acceptance names files the declared paths miss: ${uncovered.join(", ")}; add ${uncovered.length === 1 ? "it" : "them"} to the bead's \`paths:\` line`));
	else if (preview && (fields.paths.length === 0 || fields.paths.some(path => path === "." || isAbsolute(path) || path.split("/").includes("..")))) {
		result.push(issue("OWNED_PATHS", "paths", "declare the specific repo-relative paths this run owns"));
	}
	if (preview || boxes.some(isBuildAcceptance)) {
		if (fields.plantParentDecl === null || (preview && fields.plantParentDecl === undefined)) {
			result.push(issue("PLANT_MISSING", "plantParent", "no plant-parent line: add `plant-parent: <file> <symbol>` to the description naming the parent module and the symbol the planted negative proves absent (for example `plant-parent: src/bead-pipeline.ts admissibility [a]`)"));
		} else if (fields.plantParentDecl !== undefined && fields.plantParentProblem) result.push(issue("PLANT_PARENT", "plantParent", fields.plantParentProblem));
	}
	return result;
}

/** Suggest only a replayable correction using the author's own command. */
export function admissionCorrection(boxes: readonly AcceptanceBox[], reason: string): string | null {
	if (!/no control box/i.test(reason)) return null;
	const used = new Set(boxes.map(box => box.label));
	const free = [..."abcdefghijklmnopqrstuvwxyz"].find(letter => !used.has(letter));
	if (free === undefined) return null;
	const source = boxes.find(box => box.role !== "planted" && typeof box.body === "string");
	if (source?.body === undefined) return null;
	const body = source.body.slice(source.role === "control" ? source.body.indexOf(":") + 1 : 0).trim();
	if (body === "") return null;
	const line = `- [ ] [${free}] [build] control: ${body}`;
	const candidate = parseBoxes(line)[0];
	return candidate !== undefined && replayExpectation(candidate).reason === null ? line : null;
}

export function previewLocationIssues(input: PreviewContext, resolveDefault = false): SpecIssue[] {
	const findings: SpecIssue[] = [];
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.bead)) findings.push(issue("BEAD", "bead", "use the exact bead id"));
	if (!isAbsolute(input.repo)) findings.push(issue("REPO", "repo", "use an absolute repository path"));
	if (!isAbsolute(input.resultDir)) findings.push(issue("RESULT_DIR", "resultDir", "use an absolute result directory, not a path relative to the invoking process"));
	if (!(resolveDefault && input.parent === "") && !hex.test(input.parent)) findings.push(issue("PARENT", "parent", "resolve the exact parent commit"));
	return findings;
}

export function packetPreview(input: BeadPacketInput): { role: PacketRole; bytes: number } | SpecIssue {
	try { return { role: input.role, bytes: buildBeadPacket(input).bytes }; }
	catch (error) {
		if (!(error instanceof PacketError)) throw error;
		return { ...issue(error.code, input.role, error.message), ...(error.bytes === undefined ? {} : { bytes: error.bytes }) };
	}
}

export function packetBlock(code: string) {
	return code === "PACKET_OVER_BUDGET" ? "BLOCKED:packet-over-budget"
		: code === "FORBIDDEN_READ" ? "BLOCKED:packet-forbidden-read" : "BLOCKED:packet-invalid";
}

export function previewRefusal(issues: SpecIssue[], input: PreviewContext): PreviewRefusal {
	const first = issues[0]!;
	const state = first.code === "RESULT_DIR" || first.code === "REPO" || first.code === "BEAD" || first.code.startsWith("PACKET_") || first.code === "FORBIDDEN_READ" ? packetBlock(first.code)
		: first.code === "PLANTED_MISMATCH" ? "BLOCKED:PLANTED_MISMATCH" : "BLOCKED:needs-spec";
	const nextArgv = first.code === "RESULT_DIR" || first.code === "REPO" ? ["pwd", "-P"]
		: first.code === "PARENT" ? ["git", "-C", input.repo, "rev-parse", "--verify", "origin/main^{commit}"]
		: first.code === "BEAD" ? readOnlyBrArgs(["br", "list", "--json"]) : readOnlyBrArgs(["br", "show", input.bead, "--json"]);
	return { ok: false, state, issues, nextArgv };
}

/** Judge only existing receipts. No replay command is executed by a preview. */
function replayIssue(box: AcceptanceBox | undefined, readback: ReplayReadback): SpecIssue | null {
	const field = box?.label ?? `#${readback.index}`;
	if (!box || readback.rc === null || readback.rc === 126 || readback.rc === 127) return issue("REPLAY_UNJUDGED", field, "no executable replay was observed");
	const verdict = judge(box.expected, readback.rc, readback.output);
	if (verdict.detail.startsWith("VACUOUS_PASS:")) return issue("REPLAY_UNJUDGED", field, "replay ran no tests");
	if (readback.at === "parent") {
		if (box.role === "control") return verdict.pass ? issue("VACUOUS_PARENT", field, "the control already passes at the parent") : null;
		if (box.role === "planted" && readback.rc === 0) return issue("VACUOUS_PARENT", field, "the planted check exits green at the parent");
	}
	if (!verdict.pass) return issue(box.role === "planted" ? "PLANTED_MISMATCH" : box.role === "control" ? "CONTROL_FAILED" : "REPLAY_MISMATCH", field,
		readback.rc === 0 && box.role === "planted" ? "planted check passed" : "observed rc or assertion does not match the stated outcome");
	return null;
}

function replayBox({ label, role, cmd, expected }: AcceptanceBox): ReplayBox {
	return { label, argv: ["/bin/sh", "-c", cmd], expected, ...(role === undefined ? {} : { role }) };
}

export function checkPipelineSpec(fields: BeadFields, input: PreviewContext, control: SpecIssue | null): PreviewDecision {
	const issues = [...specIssues(fields, control, true), ...previewLocationIssues(input)];
	const packets: { role: PacketRole; bytes: number }[] = [];
	for (const packet of input.packets ?? []) {
		const checked = packetPreview(packet);
		if ("code" in checked) issues.push(checked);
		else packets.push(checked);
	}
	for (const readback of input.observations ?? []) {
		const failure = replayIssue(fields.acceptance.boxes[readback.index], readback);
		if (failure !== null) issues.push(failure);
	}
	return issues.length > 0 ? previewRefusal(issues, input) : { ok: true, contract: {
		bead: input.bead, parent: input.parent, repo: input.repo, resultDir: input.resultDir, ownedPaths: fields.paths,
		boxes: fields.acceptance.boxes.map(replayBox), installed: (fields.liveBoxes ?? []).map(replayBox), packets,
	} };
}
