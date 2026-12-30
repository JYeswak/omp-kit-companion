/** Extract serve candidate ids, dropping beads assigned to a seat other than a conveyor role. */
function keptByAssignee(entry: Record<string, unknown>): boolean {
	const raw = entry["assignee"];
	if (typeof raw !== "string") return true;
	const assignee = raw.trim();
	return assignee === "" || assignee.startsWith("conveyor-");
}

export function extractServeCandidateIds(doc: unknown): string[] {
	const ids: string[] = [];
	const push = (value: unknown): void => {
		if (typeof value === "string" && value.trim() !== "") ids.push(value.trim());
		else if (value !== null && typeof value === "object") {
			if (!keptByAssignee(value as Record<string, unknown>)) return;
			if ("id" in value && typeof value.id === "string" && value.id.trim() !== "") ids.push(value.id.trim());
			else if ("bead" in value && typeof value.bead === "string" && value.bead.trim() !== "") ids.push(value.bead.trim());
			else if ("issue_id" in value && typeof value.issue_id === "string" && value.issue_id.trim() !== "") ids.push(value.issue_id.trim());
		}
	};
	if (Array.isArray(doc)) {
		for (const item of doc) push(item);
		return [...new Set(ids)];
	}
	if (doc !== null && typeof doc === "object") {
		if ("beads" in doc && Array.isArray(doc.beads)) for (const item of doc.beads) push(item);
		else if ("items" in doc && Array.isArray(doc.items)) for (const item of doc.items) push(item);
		else if ("data" in doc && Array.isArray(doc.data)) for (const item of doc.data) push(item);
		else push(doc);
	}
	return [...new Set(ids)];
}
