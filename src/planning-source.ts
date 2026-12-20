import { lstatSync, readFileSync } from "node:fs";

export const MAX_PLAN_BYTES = 8 * 1024 * 1024;

export function readConversionPlan(planPath: string): string {
	const stat = lstatSync(planPath);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_PLAN_BYTES) throw new Error("--plan must be a regular file no larger than 8 MiB");
	return readFileSync(planPath, "utf8");
}

export function splitPlanLines(value: string): string[] {
	const lines = value.split("\n");
	for (let index = 0; index < lines.length; index++) if (lines[index]!.endsWith("\r")) lines[index] = lines[index]!.slice(0, -1);
	return lines;
}

/** BAR row 7: plan unknowns use the same disposition vocabulary as the plan register. */
const requiredFields: Readonly<Record<string, readonly string[]>> = {
	BLOCKS_PLAN: [],
	BLOCKS_BUILD: ["Resolver"],
	ASSUME_REVERSIBLY: ["Default", "Close condition"],
	DEFER_TO_BEAD: ["Resolver"],
	HUMAN_DECISION: ["Recommendation", "Default", "Approver"],
	OUT_OF_SCOPE: [],
};
const dispositionNames = Object.keys(requiredFields).join(", ");
const undecidedText = /\btbd\b|\bdecide[ \t]+later\b/i;
const unknownSection = /^#{1,6}[ \t]+(?:unknowns|open questions)(?:[ \t]+#+)?$/i;
const listPrefix = /^(?:[-+*]|\d+[.)])[ \t]+/;
const emptyValue = /^(?:-|—|n\/a|none|later)?$/i;

type Finding = { line: number; code: string; message: string };
type Register = { columns: string[]; question: number };

function unformat(value: string): string {
	for (const mark of ["**", "`"])
		if (value.length >= 2 * mark.length && value.startsWith(mark) && value.endsWith(mark))
			value = value.slice(mark.length, -mark.length).trim();
	return value;
}

function undecided(value: string): boolean {
	return undecidedText.test(value) || /^OPEN[.!?]?$/.test(unformat(value));
}

function missing(value: string): boolean {
	return emptyValue.test(value) || undecided(value);
}

function cells(line: string): string[] {
	const values = (line.startsWith("|") ? line.slice(1) : line).split(/(?<!\\)\|/);
	if (values.at(-1) === "") values.pop();
	return values.map((value) => unformat(value.trim()));
}

function checkRow(register: Register, values: string[], line: number): Finding | undefined {
	const field = (name: string) => values[register.columns.indexOf(name.toLowerCase())] ?? "";
	const question = values[register.question] ?? "";
	const name = [field("ID"), question].filter(Boolean).join(" — ").slice(0, 180) || "unknown row";
	const disposition = field("Disposition");
	if (missing(disposition))
		return { line, code: "PLAN_UNKNOWN_UNDISPOSITIONED", message: "missing disposition: " + name };
	if (!Object.hasOwn(requiredFields, disposition) || register.columns.indexOf("disposition") !== register.columns.lastIndexOf("disposition"))
		return { line, code: "PLAN_UNKNOWN_INVALID_DISPOSITION", message: `${name}: use exactly one disposition (${dispositionNames})` };
	if (disposition === "BLOCKS_PLAN")
		return { line, code: "BLOCKS_PLAN", message: `${name}: resolve this plan blocker before admission; BLOCKS_PLAN must be zero` };
	const absent = requiredFields[disposition]!.filter((label) => missing(field(label)));
	if (missing(question)) absent.unshift("Question");
	if (absent.length)
		return { line, code: "PLAN_UNKNOWN_DETAILS_MISSING", message: `${name}: ${disposition} requires ${absent.join(", ")}` };
}

export function checkPlanUnknowns(source: string): Finding[] {
	const findings: Finding[] = [];
	const lines = splitPlanLines(source);
	let register: Register | undefined;
	let fence: { marker: string; scan: boolean } | undefined;
	let comment = false;
	let inUnknownSection = false;
	for (let index = 0; index < lines.length; index++) {
		let line = lines[index]!.trim();
		const lineNumber = index + 1;
		const boundary = !comment && /^(`{3,}|~{3,})([^`~]*)$/.exec(line);
		if (boundary) {
			const marker = boundary[1]!;
			const language = boundary[2]!.trim();
			if (!fence) fence = { marker, scan: marker === "```" && language === "text" };
			else if (language === "" && marker.startsWith(fence.marker)) fence = undefined;
			register = undefined;
			continue;
		}
		if (fence && !fence.scan) continue;
		if (comment || line.includes("<!--")) {
			let visible = "";
			let position = 0;
			while (position < line.length) {
				const marker = line.indexOf(comment ? "-->" : "<!--", position);
				if (!comment) visible += line.slice(position, marker < 0 ? undefined : marker);
				if (marker < 0) break;
				position = marker + (comment ? 3 : 4);
				comment = !comment;
			}
			line = visible.trim();
		}
		if (!fence && /^#{1,6}[ \t]/.test(line)) inUnknownSection = unknownSection.test(line);
		if (!fence && line.includes("|")) {
			const values = cells(line);
			if (register) {
				const finding = checkRow(register, values, lineNumber);
				if (finding) findings.push(finding);
				continue;
			}
			const columns = values.map((value) => value.toLowerCase());
			const question = columns.indexOf("question") === -1 ? columns.indexOf("unknown") : columns.indexOf("question");
			const separator = lines[index + 1]?.trim();
			if ((inUnknownSection || (question !== -1 && columns.includes("disposition"))) && separator?.includes("|")) {
				const rule = cells(separator);
				if (rule.length === columns.length && rule.every((cell) => /^:?-+:?$/.test(cell))) {
					register = { columns, question };
					index++;
					continue;
				}
			}
			if (values.some(undecided)) {
				findings.push({ line: lineNumber, code: "PLAN_UNKNOWN_UNDISPOSITIONED", message: "missing disposition: " + line.slice(0, 180) });
				continue;
			}
		}
		register = undefined;
		if (line.startsWith("Planning-Review:")) continue;
		// Native IDs are structured values, not unresolved prose (a generated ID can end in "-tbd").
		if (fence && /^(?:existing|parent): [A-Za-z0-9]+[-.][A-Za-z0-9.-]+(?: \(amend\))?$/.test(line)) continue;
		const text = unformat(line.replace(listPrefix, "").trim());
		if (undecided(text) || /^Unknown[ \t]*:/i.test(text) || (inUnknownSection && !fence && listPrefix.test(line) && !missing(text)))
			findings.push({ line: lineNumber, code: "PLAN_UNKNOWN_UNDISPOSITIONED", message: "missing disposition: " + line.slice(0, 180) });
	}
	return findings;
}
