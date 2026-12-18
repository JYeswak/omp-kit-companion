import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { PresentationResult } from "./output.ts";
import { checkTestsTable, type TestsCheck } from "./planning-tests.ts";

/** The four things the human states before planning; the algorithms stay open. */
export const KICKOFF_SECTIONS = ["What it is", "Who uses it", "End state", "Constraints"] as const;

const MAX_KICKOFF_BYTES = 1 << 20;

export type KickoffSectionStatus = "PRESENT" | "MISSING" | "EMPTY";
export type KickoffSectionReport = { name: string; status: KickoffSectionStatus; heading: string | null; line: number | null };
export type KickoffReport = { overall: "PASS" | "FAIL"; sections: KickoffSectionReport[]; tests: TestsCheck };
export type KickoffOptions = { requireTestsTable?: boolean };

type Heading = { level: number; text: string; line: number };

function normalize(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Blank HTML comments but keep every newline, so line numbers survive and commented-out headings vanish. */
function blankComments(markdown: string): string {
	return markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\n]/g, " "));
}

/**
 * Check presence only: each required section has a heading (any level, case-insensitive, extra words after
 * the name allowed) with some text under it. Other headings are ignored. A section body runs to the next
 * heading of the same or a higher level, so subsections count as its content.
 */
export function checkKickoff(markdown: string, options?: KickoffOptions): KickoffReport {
	const lines = blankComments(markdown).split(/\r?\n/);
	const headings: Heading[] = [];
	let fence: string | null = null;
	lines.forEach((line, index) => {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (marker) {
			if (fence === null) fence = marker;
			else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
			return;
		}
		if (fence !== null) return;
		const match = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line);
		if (match) headings.push({ level: match[1]!.length, text: match[2]!, line: index + 1 });
	});
	const hasContent = (heading: Heading, next: Heading | undefined): boolean => {
		const end = next ? next.line - 1 : lines.length;
		return /[\p{L}\p{N}]/u.test(lines.slice(heading.line, end).join("\n"));
	};
	const sections = KICKOFF_SECTIONS.map((name): KickoffSectionReport => {
		const wanted = normalize(name);
		const matches = headings.filter((heading) => {
			const text = normalize(heading.text);
			return text === wanted || text.startsWith(`${wanted} `);
		});
		if (!matches.length) return { name, status: "MISSING", heading: null, line: null };
		let first: Heading | undefined;
		for (const heading of matches) {
			first ??= heading;
			const next = headings.find((candidate) => candidate.line > heading.line && candidate.level <= heading.level);
			if (hasContent(heading, next)) return { name, status: "PRESENT", heading: heading.text, line: heading.line };
		}
		return { name, status: "EMPTY", heading: first!.text, line: first!.line };
	});
	const tests = checkTestsTable(markdown);
	const sectionsPass = sections.every((section) => section.status === "PRESENT");
	const overall = sectionsPass && (!options?.requireTestsTable || tests.overall === "PASS") ? "PASS" : "FAIL";
	return { overall, sections, tests };
}

function refusal(code: string, message: string, remediation: string): PresentationResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

export function runPlanningKickoff(options: { file: string; cwd: string; requireTestsTable?: boolean }): PresentationResult {
	const path = resolve(options.cwd, options.file);
	let markdown: string;
	try {
		if (!statSync(path).isFile()) throw new Error("not a file");
		if (statSync(path).size > MAX_KICKOFF_BYTES)
			return refusal("KICKOFF_FILE_TOO_LARGE", `${path} is larger than ${MAX_KICKOFF_BYTES} bytes`, "Pass the kickoff document, not a plan or log.");
		markdown = readFileSync(path, "utf8");
	} catch {
		return refusal("KICKOFF_FILE_UNREADABLE", `Cannot read a kickoff file at ${path}`, "Pass --file with the path of a Markdown kickoff document.");
	}
	const report = checkKickoff(markdown, options.requireTestsTable ? { requireTestsTable: true } : undefined);
	const failing = report.sections.filter((section) => section.status !== "PRESENT");
	const testsFailing = Boolean(options.requireTestsTable && report.tests.overall !== "PASS");
	const baseText = failing.length
		? [`kickoff FAIL: ${failing.length} of ${report.sections.length} sections need work`,
			...failing.map((section) => `- ${section.name}: ${section.status === "MISSING" ? "no heading" : `empty under line ${section.line}`}`)].join("\n")
		: `kickoff PASS: all ${report.sections.length} sections have content (presence only; whether the purpose is sharp is your call)`;
	const text = testsFailing ? `${baseText}\n${report.tests.text}` : baseText;
	const testErrors = testsFailing
		? report.tests.code === "TESTS_TABLE_MISSING"
			? [{ code: "TESTS_TABLE_MISSING" as const, message: "Plan has no ## Tests table with one row per behaviour", remediation: "Add a ## Tests table with columns what, why, how, gate, kill evidence; one row per behaviour." }]
			: report.tests.incomplete.map((item) => ({ code: "TESTS_ROW_INCOMPLETE" as const, message: `Tests row at line ${item.line} is missing ${item.missing.join(", ")}`, remediation: "Fill every Tests row with what, why, how, gate and kill evidence." }))
		: [];
	return {
		code: failing.length || testsFailing ? 1 : 0,
		data: { kind: "planning-kickoff", overall: report.overall, file: path, sections: report.sections, tests: report.tests, text },
		errors: [...failing.map((section) => section.status === "MISSING"
			? { code: "KICKOFF_SECTION_MISSING", message: `Kickoff section "${section.name}" is missing`, remediation: `Add a "## ${section.name}" heading and state it in your own words; see skills/jeff-planning-enhanced/references/KICKOFF_template.md.` }
			: { code: "KICKOFF_SECTION_EMPTY", message: `Kickoff section "${section.name}" is empty`, remediation: `Write under "${section.heading}" (line ${section.line}); a template comment does not count.` }), ...testErrors],
		verification: "PERFORMED",
	};
}
