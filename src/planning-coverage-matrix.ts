import type { EndStatePut } from "./planning-end-state.ts";

type PlanKind = "requirement" | "decision" | "invariant";
type PlanEntry = { id: string; kind: PlanKind; line: number; work_items: string[]; no_item_because: string | null };
type WorkItem = { slug: string; line: number; plan_ids: string[] };
type Finding = { code: string; line: number | null; message: string };
type AddFinding = (code: string, line: number | null, message: string) => void;
type Section = { kind: PlanKind; level: number };
type Fence = { marker: string; itemHeaderLine: number | null; item: WorkItem | null; citationsSeen: boolean };

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})[ \t]+(\S.*)$/;
const PLAN_ID = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const WORK_ITEM = /^### ([a-z0-9][a-z0-9-]*) — \S/;
const NO_ITEM = "; no item because:";
const CITATION = "- Plan IDs:";

function sectionKind(heading: string): PlanKind | null {
	switch (heading.toLowerCase()) {
		case "requirements": return "requirement";
		case "decisions": return "decision";
		case "invariants": return "invariant";
		default: return null;
	}
}

function readEntry(text: string, kind: PlanKind, line: number, add: AddFinding): PlanEntry | null {
	const close = text.startsWith("`") ? text.indexOf("`:", 1) : -1;
	const id = close === -1 ? "" : text.slice(1, close);
	if (!PLAN_ID.test(id)) {
		add("PLAN_ENTRY_ID_REQUIRED", line, `Give this ${kind} a stable ID as \`ID\`: ${text}`);
		return null;
	}
	const body = text.slice(close + 2).trim();
	const waiver = body.indexOf(NO_ITEM);
	const reason = waiver === -1 ? null : body.slice(waiver + NO_ITEM.length).trim();
	if (!(waiver === -1 ? body : body.slice(0, waiver)).trim()) add("PLAN_ENTRY_TEXT_REQUIRED", line, `Describe ${kind} ${id}.`);
	if (reason === "") add("PLAN_ENTRY_REASON_REQUIRED", line, `Give a reason after "no item because:" for ${id}.`);
	return { id, kind, line, work_items: [], no_item_because: reason };
}

function readWorkItemLine(fence: Fence, text: string, line: number, add: AddFinding): void {
	if (fence.itemHeaderLine === line) {
		const slug = WORK_ITEM.exec(text)?.[1];
		if (slug && !slug.endsWith("-")) fence.item = { slug, line, plan_ids: [] };
		else if (text.startsWith("### ")) add("WORK_ITEM_ID_INVALID", line, `Use a valid work item slug in ${text}.`);
		return;
	}
	const item = fence.item;
	if (!item || !text.startsWith(CITATION)) return;
	if (fence.citationsSeen) {
		add("WORK_ITEM_CITATIONS_DUPLICATE", line, `Work item ${item.slug} must have only one Plan IDs list.`);
		return;
	}
	fence.citationsSeen = true;
	const citations = text.slice(CITATION.length).trim();
	if (citations) item.plan_ids = [...new Set(citations.split(",").map(id => id.trim()))];
}

function readMatrix(source: string, add: AddFinding) {
	const entries = new Map<string, PlanEntry>();
	const items = new Map<string, WorkItem>();
	let section: Section | null = null;
	let fence: Fence | null = null;
	let line = 0;
	for (const raw of source.split("\n")) {
		line++;
		const text = raw.trim();
		const mark = FENCE.exec(raw)?.[1];
		if (fence) {
			if (mark?.startsWith(fence.marker) && text === mark) {
				const item = fence.item;
				if (item && items.has(item.slug)) add("WORK_ITEM_ID_DUPLICATE", item.line, `Work item ${item.slug} is declared more than once.`);
				else if (item) items.set(item.slug, item);
				fence = null;
			} else readWorkItemLine(fence, text, line, add);
			continue;
		}
		if (mark) {
			fence = { marker: mark, itemHeaderLine: text === "```text" ? line + 1 : null, item: null, citationsSeen: false };
			continue;
		}
		const heading = HEADING.exec(text);
		if (heading) {
			const level = heading[1]!.length;
			const kind = sectionKind(heading[2]!);
			if (kind) section = { kind, level };
			else if (section && level <= section.level) section = null;
			continue;
		}
		if (!section || !text || raw[0] === " " || raw[0] === "\t") continue;
		if (!text.startsWith("- ")) {
			add("PLAN_ENTRY_ID_REQUIRED", line, `Use a list entry with a stable ID for this ${section.kind}: ${text}`);
			continue;
		}
		const entry = readEntry(text.slice(2).trim(), section.kind, line, add);
		if (entry && entries.has(entry.id)) add("PLAN_ENTRY_ID_DUPLICATE", line, `Plan ID ${entry.id} is declared more than once.`);
		else if (entry) entries.set(entry.id, entry);
	}
	if (fence?.item) add("WORK_ITEM_FENCE_UNCLOSED", fence.item.line, `Close the text fence for work item ${fence.item.slug}.`);
	return { entries, items };
}

function checkCoverage(source: string) {
	const findings: Finding[] = [];
	const add: AddFinding = (code, line, message) => { findings.push({ code, line, message }); };
	const { entries, items } = readMatrix(source, add);
	if (!entries.size) add("PLAN_ENTRIES_MISSING", null, "Declare plan IDs in Requirements, Decisions or Invariants; an empty matrix cannot pass.");
	for (const item of items.values()) {
		if (!item.plan_ids.length) add("WORK_ITEM_UNCITED", item.line, `Work item ${item.slug} needs a Plan IDs citation.`);
		for (const id of item.plan_ids) {
			const entry = entries.get(id);
			if (!entry) add("PLAN_ID_UNKNOWN", item.line, `Work item ${item.slug} cites undeclared plan ID ${id || "(empty)"}.`);
			else entry.work_items.push(item.slug);
		}
	}
	for (const entry of entries.values()) {
		if (!entry.work_items.length && entry.no_item_because === null) {
			add("PLAN_ENTRY_ORPHAN", entry.line, `${entry.kind} ${entry.id} has no work item; cite it in Plan IDs or explain "no item because:".`);
		} else if (entry.work_items.length && entry.no_item_because !== null) {
			add("PLAN_ENTRY_REASON_CONFLICT", entry.line, `${entry.kind} ${entry.id} has a work item and a contradictory "no item because:" reason.`);
		}
	}
	return { plan_entries: [...entries.values()], work_items: [...items.values()], findings };
}

export function scorePlanCoverageMatrix(planText: string | null | undefined, stage: string | undefined, put: EndStatePut): void {
	if (planText === undefined) return;
	if (stage === "build") {
		put("plan_coverage_matrix", null, true, "NOT_APPLICABLE", { stage });
		return;
	}
	if (planText === null) {
		put("plan_coverage_matrix", null, true, "UNKNOWN", { reason: "plan text unavailable" });
		return;
	}
	const evidence = checkCoverage(planText);
	const pass = evidence.findings.length === 0;
	put("plan_coverage_matrix", pass, true, pass ? "PASS" : "FAIL", evidence);
}

export function planCoverageLines(evidence: Record<string, unknown> | undefined): string[] {
	const findings = evidence?.findings as Finding[] | undefined;
	return findings?.map(({ line, code, message }) => `  ${line === null ? "" : `line ${line}: `}${code}: ${message}`) ?? [];
}
