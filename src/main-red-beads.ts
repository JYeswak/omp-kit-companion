import { join } from "node:path";
import { run } from "./kitlib/run.ts";

function textOf(output: Uint8Array): string {
	return new TextDecoder().decode(output).trim();
}

function parseBeadTrailer(body: string): string | null {
	for (const line of body.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.startsWith("Bead:")) {
			const value = trimmed.slice("Bead:".length).trim();
			if (value !== "") return value.split(/\s+/)[0] ?? null;
		}
	}
	return null;
}

/** Resolve a Bead trailer from the observed commit to the ticket's seat. */
export async function gitTrailerOwner(repoPath: string | null, sha: string): Promise<string | null> {
	if (repoPath === null) return null;
	const result = await run(["git", "-C", repoPath, "log", "-1", "--format=%B", sha], {
		deadline_s: 10, max_output_bytes: 64 * 1024,
	});
	if (result.rc !== 0 || result.truncated) return null;
	const ticket = parseBeadTrailer(new TextDecoder().decode(result.stdout));
	if (ticket === null) return null;
	const shown = await run(["br", "show", ticket, "--json", "--db", join(repoPath, ".beads", "beads.db")],
		{ deadline_s: 15, max_output_bytes: 256 * 1024 });
	if (shown.rc !== 0) return null;
	try {
		const parsed: unknown = JSON.parse(textOf(shown.stdout));
		const row: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
		if (row === null || typeof row !== "object" || !("assignee" in row)) return null;
		return typeof row.assignee === "string" && row.assignee !== "" ? row.assignee : null;
	} catch { return null; }
}

/** After damaged state, recover one already-open ticket for this check instead of duplicating it. */
export async function brFindOpenMainRed(repoRoot: string, checkName: string): Promise<string | null> {
	const result = await run(["br", "list", "--title-contains", `P0 main red: ${checkName} `, "--json",
		"--db", join(repoRoot, ".beads", "beads.db")],
		{ deadline_s: 30, max_output_bytes: 16 * 1024 * 1024, env: process.env });
	if (result.rc !== 0 || result.truncated) throw new Error("MAIN_RED_OPEN_QUERY_UNKNOWN: br list failed or was truncated; opened nothing this round");
	let parsed: unknown;
	try { parsed = JSON.parse(textOf(result.stdout)); }
	catch { throw new Error("MAIN_RED_OPEN_QUERY_UNKNOWN: br list returned unreadable JSON; opened nothing this round"); }
	if (!Array.isArray(parsed)
		&& !(parsed !== null && typeof parsed === "object" && "issues" in parsed && Array.isArray(parsed.issues))) {
		throw new Error("MAIN_RED_OPEN_QUERY_UNKNOWN: br list returned an unrecognized shape; opened nothing this round");
	}
	const rows: unknown[] = Array.isArray(parsed) ? parsed
		: parsed !== null && typeof parsed === "object" && "issues" in parsed && Array.isArray(parsed.issues)
			? parsed.issues : [];
	const prefix = `P0 main red: ${checkName} `;
	for (const row of rows) {
		if (row === null || typeof row !== "object" || !("id" in row) || !("title" in row)) continue;
		if ("status" in row && row.status === "closed") continue;
		if (typeof row.id === "string" && typeof row.title === "string" && row.title.startsWith(prefix)) return row.id;
	}
	return null;
}
