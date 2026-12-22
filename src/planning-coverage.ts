/**
 * Plan-box coverage rules for planning skills: typed references resolve against numbered
 * `## <N>. ...` sections and markdown table rows in the current plan, generic labels and
 * bare N/A placeholders are refused, and reruns preserve prior answers by exact identity.
 */
import type { PlanSkillItem, PlanSkillsDoc } from "./planning-skills.ts";

/**
 * A covering box must name a real acceptance box in the current plan: the typed prefix
 * `§<section> row <row-id>` refers to a numbered `## <N>. ...` section and a markdown
 * table data row inside that section. Trailing detail after whitespace is allowed, but
 * generic prose with no typed prefix (or a prefix that does not resolve) is refused.
 */
export const TYPED_BOX_REF = /^§(\d+)\s+row\s+([A-Za-z0-9][A-Za-z0-9._-]*)(?=$|\s)/;
const NUMBERED_H2 = /^(\d+)\.\s/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*)$/;
/**
 * Bare placeholders that say nothing about why a must-have item does not apply. This is
 * intentionally conservative: only an exact placeholder (ignoring case, spacing and a
 * trailing period) is refused, so a real reason that merely mentions "not applicable"
 * with its own detail still passes.
 */
const GENERIC_NA_REASONS: Record<string, true> = {
	"n/a": true,
	"n.a": true,
	na: true,
	"not applicable": true,
	none: true,
	todo: true,
};

export function isGenericPlaceholderReason(reason: string): boolean {
	return GENERIC_NA_REASONS[reason.toLowerCase().replace(/[.!?]+$/g, "").replace(/\s+/g, " ").trim()] === true;
}

export type PlanBoxIndex = ReadonlyMap<string, ReadonlySet<string>>;

/** Numbered H2 sections with the markdown table data row IDs beneath each one. */
export function planBoxIndex(planText: string): PlanBoxIndex {
	const index = new Map<string, Set<string>>();
	let inFence = false;
	let marker = "";
	let current: Set<string> | null = null;
	let table: string[] = [];
	const flushTable = () => {
		if (current !== null && table.length >= 2 && TABLE_SEPARATOR.test(table[1]!)) {
			for (const row of table.slice(2)) {
				const cells = row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
				const id = cells[0]?.trim() ?? "";
				if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) current.add(id);
			}
		}
		table = [];
	};
	for (const line of planText.split("\n")) {
		const fm = FENCE.exec(line);
		if (fm) {
			flushTable();
			if (!inFence) {
				inFence = true;
				marker = fm[1]!;
			} else if (fm[1] === marker) {
				inFence = false;
			}
			continue;
		}
		if (inFence) continue;
		const hm = HEADING.exec(line);
		if (hm) {
			flushTable();
			const level = hm[1]!.length;
			if (level === 1) current = null;
			else if (level === 2) {
				const numbered = NUMBERED_H2.exec(hm[2]!.trim());
				if (numbered) {
					const rows = index.get(numbered[1]!) ?? new Set<string>();
					index.set(numbered[1]!, rows);
					current = rows;
				} else current = null;
			}
			continue;
		}
		if (/^\s*\|/.test(line)) {
			if (current !== null) table.push(line);
			continue;
		}
		flushTable();
	}
	flushTable();
	return index;
}

export function validItemCoverage(item: PlanSkillItem, planBoxes: PlanBoxIndex | null): boolean {
	const box = typeof item.covered_by === "string" ? item.covered_by.trim() : "";
	const reason = typeof item.reason === "string" ? item.reason.trim() : "";
	const hasBox = box !== "";
	const hasReason = reason !== "" && !isGenericPlaceholderReason(reason);
	if (hasBox === hasReason) return false;
	if (hasReason) return true;
	if (planBoxes === null) return false;
	const match = TYPED_BOX_REF.exec(box);
	return match !== null && (planBoxes.get(match[1]!)?.has(match[2]!) ?? false);
}

export function coverageKey(sectionId: string, headingPath: string, textSha256: string, skill: string, item: string): string {
	return JSON.stringify([sectionId, headingPath, textSha256, skill, item]);
}

type PriorCoverage = Pick<PlanSkillItem, "covered_by" | "reason">;

/**
 * Coverage answers from the existing skills.json, keyed by the exact (section, skill, item)
 * identity. A section whose heading or text changed, or an item whose text changed or
 * disappeared, has no matching key, so its old coverage is never carried over onto a stale or
 * changed section or item. Only a single concrete answer (a box or a reason, not both and not
 * neither) is kept; validation still judges whether a kept answer resolves and is specific.
 */
export function priorCoverageMap(doc: PlanSkillsDoc | null): Map<string, PriorCoverage> {
	const prior = new Map<string, PriorCoverage>();
	if (doc === null) return prior;
	for (const section of doc.sections) {
		for (const chosen of section.chosen) {
			for (const item of chosen.items) {
				const hasBox = typeof item.covered_by === "string" && item.covered_by.trim() !== "";
				const hasReason = typeof item.reason === "string" && item.reason.trim() !== "";
				if (hasBox === hasReason) continue;
				prior.set(coverageKey(section.section_id, section.heading_path, section.text_sha256, chosen.skill, item.item), {
					covered_by: item.covered_by,
					reason: item.reason,
				});
			}
		}
	}
	return prior;
}
