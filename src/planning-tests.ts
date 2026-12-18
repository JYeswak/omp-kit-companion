/** PLANTEST1: a `## Tests` table with one row per behaviour.
 *
 * Columns (case-insensitive): what, why, how, gate, kill evidence (or `kill`).
 * A missing table reports TESTS_TABLE_MISSING; a row missing why/how/gate/kill
 * reports TESTS_ROW_INCOMPLETE; a valid table passes with TESTS_OK.
 */

export type TestsRow = {
	what: string;
	why: string;
	how: string;
	gate: string;
	kill: string;
	line: number;
};

export type TestsTable = {
	found: boolean;
	headingLine: number | null;
	rows: TestsRow[];
};

export type TestsCheckCode = "TESTS_OK" | "TESTS_TABLE_MISSING" | "TESTS_ROW_INCOMPLETE";

export type TestsIncomplete = { line: number; missing: string[] };

export type TestsCheck = {
	overall: "PASS" | "FAIL";
	code: TestsCheckCode;
	headingLine: number | null;
	rows: TestsRow[];
	incomplete: TestsIncomplete[];
	text: string;
};

type Heading = { level: number; text: string; line: number };

function normalize(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Blank HTML comments but keep every newline, so line numbers survive. */
function blankComments(markdown: string): string {
	return markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\n]/g, " "));
}

function splitCells(line: string): string[] {
	let text = line.trim();
	if (text.startsWith("|")) text = text.slice(1);
	if (text.endsWith("|")) text = text.slice(0, -1);
	return text.split("|").map((cell) => cell.trim());
}

function isSeparator(line: string): boolean {
	const cells = splitCells(line);
	if (!cells.length) return false;
	return cells.every((cell) => /^:?-{1,}:?$/.test(cell));
}

function headerKey(cell: string): string {
	return normalize(cell);
}

/**
 * Parse the first `## Tests` table in the document. Pure: no I/O.
 * Returns found:false when no Tests heading carries a qualifying table.
 */
export function parseTestsTable(markdown: string): TestsTable {
	const cleaned = blankComments(markdown);
	const lines = cleaned.split(/\r?\n/);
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
	const testsHeading = headings.find((heading) => {
		const text = normalize(heading.text);
		return text === "tests" || text.startsWith("tests ");
	});
	if (!testsHeading) return { found: false, headingLine: null, rows: [] };
	const next = headings.find(
		(candidate) => candidate.line > testsHeading.line && candidate.level <= testsHeading.level,
	);
	const end = next ? next.line - 1 : lines.length;
	// Fence map for the section: ignore tables inside fenced code.
	const inFence = new Array<boolean>(lines.length).fill(false);
	let active: string | null = null;
	lines.forEach((line, index) => {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (marker) {
			if (active === null) active = marker;
			else if (marker[0] === active[0] && marker.length >= active.length) active = null;
			inFence[index] = true;
			return;
		}
		inFence[index] = active !== null;
	});
	for (let i = testsHeading.line; i < end - 1; i++) {
		if (inFence[i] || inFence[i + 1]) continue;
		const headerCells = splitCells(lines[i]!);
		if (!headerCells.length || !lines[i]!.includes("|")) continue;
		if (!lines[i + 1]!.includes("|") || !isSeparator(lines[i + 1]!)) continue;
		const keys = headerCells.map(headerKey);
		const indexOf = (name: string): number => keys.indexOf(name);
		let whatIdx = indexOf("what");
		const whyIdx = indexOf("why");
		const howIdx = indexOf("how");
		const gateIdx = indexOf("gate");
		let killIdx = indexOf("kill evidence");
		if (killIdx < 0) killIdx = indexOf("kill");
		// Not a Tests table unless it carries most of the contract.
		const present = [whatIdx, whyIdx, howIdx, gateIdx, killIdx].filter((idx) => idx >= 0).length;
		if (present < 3) continue;
		const rows: TestsRow[] = [];
		for (let j = i + 2; j < end; j++) {
			if (inFence[j]) break;
			const raw = lines[j]!;
			if (!raw.trim() || !raw.includes("|")) break;
			if (/^ {0,3}#{1,6}[ \t]+/.test(raw)) break;
			const cells = splitCells(raw);
			while (cells.length < headerCells.length) cells.push("");
			const at = (idx: number): string => (idx >= 0 ? (cells[idx] ?? "").trim() : "");
			rows.push({
				what: at(whatIdx),
				why: at(whyIdx),
				how: at(howIdx),
				gate: at(gateIdx),
				kill: at(killIdx),
				line: j + 1,
			});
		}
		return { found: true, headingLine: testsHeading.line, rows };
	}
	return { found: false, headingLine: testsHeading.line, rows: [] };
}

/** Validate the `## Tests` table. Pure: no I/O. */
export function checkTestsTable(markdown: string): TestsCheck {
	const parsed = parseTestsTable(markdown);
	if (!parsed.found) {
		return {
			overall: "FAIL",
			code: "TESTS_TABLE_MISSING",
			headingLine: parsed.headingLine,
			rows: [],
			incomplete: [],
			text: "tests FAIL: no ## Tests table with one row per behaviour (columns: what, why, how, gate, kill evidence)",
		};
	}
	const incomplete: TestsIncomplete[] = [];
	for (const row of parsed.rows) {
		const missing: string[] = [];
		if (!row.what.trim()) missing.push("what");
		if (!row.why.trim()) missing.push("why");
		if (!row.how.trim()) missing.push("how");
		if (!row.gate.trim()) missing.push("gate");
		if (!row.kill.trim()) missing.push("kill evidence");
		if (missing.length) incomplete.push({ line: row.line, missing });
	}
	if (!parsed.rows.length || incomplete.length) {
		const detail = incomplete.length
			? incomplete.map((item) => `line ${item.line}: missing ${item.missing.join(", ")}`).join("; ")
			: "no behaviour rows";
		return {
			overall: "FAIL",
			code: "TESTS_ROW_INCOMPLETE",
			headingLine: parsed.headingLine,
			rows: parsed.rows,
			incomplete,
			text: `tests FAIL: ${parsed.rows.length} row(s), ${incomplete.length || parsed.rows.length} incomplete (${detail})`,
		};
	}
	return {
		overall: "PASS",
		code: "TESTS_OK",
		headingLine: parsed.headingLine,
		rows: parsed.rows,
		incomplete: [],
		text: `tests PASS: ${parsed.rows.length} behaviour row(s) carry what, why, how, gate and kill evidence`,
	};
}
