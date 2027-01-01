import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type DatedPermission = { decision: string; until: string };

function mountainDate(now: Date): string {
	const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
	const value = (type: string) => parts.find(part => part.type === type)?.value ?? "";
	return `${value("year")}-${value("month")}-${value("day")}`;
}

function validDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const parsed = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function untilString(value: unknown): string | null {
	if (typeof value === "string") return value;
	if (typeof value === "object" && value !== null) {
		const text = String(value);
		if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
	}
	return null;
}

function permissionEntries(repo: string): { ok: true; exists: boolean; entries: DatedPermission[] } | { ok: false; why: string } {
	const path = join(repo, ".omp", "contract.toml");
	if (!existsSync(path)) return { ok: true, exists: false, entries: [] };
	try {
		const toml = (Bun as unknown as { TOML?: { parse(input: string): unknown } }).TOML;
		if (toml === undefined) return { ok: false, why: `cannot parse ${path}: Bun.TOML is unavailable` };
		const parsed = toml.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		const raw = parsed?.permissions;
		const entries: DatedPermission[] = [];
		const unreadable = (decision: string, value: unknown) => ({
			ok: false as const,
			why: `the permission for ${decision} in ${path} has an unreadable until date ${value === undefined ? "missing" : JSON.stringify(value)} (expected YYYY-MM-DD); push the candidate with omp-kit pr open --bead <id> and land again`,
		});
		if (Array.isArray(raw)) {
			for (const item of raw) {
				if (typeof item !== "object" || item === null) continue;
				const record = item as Record<string, unknown>;
				const decision = record.decision;
				if (typeof decision !== "string") continue;
				const until = untilString(record.until);
				if (until === null) return unreadable(decision, record.until);
				entries.push({ decision, until });
			}
		} else if (typeof raw === "object" && raw !== null) {
			for (const [decision, value] of Object.entries(raw as Record<string, unknown>)) {
				let rawUntil: unknown = value;
				let until = untilString(value);
				if (until === null && typeof value === "object" && value !== null && "until" in value) {
					rawUntil = (value as Record<string, unknown>).until;
					until = untilString(rawUntil);
				}
				if (until === null) return unreadable(decision, rawUntil);
				entries.push({ decision, until });
			}
		}
		return { ok: true, exists: true, entries };
	} catch (error) {
		return { ok: false, why: `cannot read permission end dates from ${path}: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** PRBRANCH1 bootstrap: J-2026-12-11-34 allows a scoped exception only for a commit no pull request
 * carries yet, and only when the caller names the decision that authorized it. Free text is not a control:
 * the value must be a decision-ledger id (J-YYYY-MM-DD-NN), and once a pull request exists for the head the
 * exception is gone. A decision may carry an end date beside its id in the repo's `.omp/contract.toml`
 * (`[[permissions]] decision = "J-..." until = "YYYY-MM-DD"`); the last Mountain Time day is included. */
export function prCiBootstrapReason(value: string | true | undefined, repo?: string, now: Date = new Date()): { ok: true; id: string; warning?: string } | { ok: false; why: string } {
	if (value === undefined) return { ok: false, why: "no --allow-absent-pr-ci was passed" };
	const text = typeof value === "string" ? value.trim() : "";
	if (!/^J-\d{4}-\d{2}-\d{2}-\d{2}$/.test(text)) return { ok: false, why: "the value must be a decision-ledger id (J-YYYY-MM-DD-NN), not a free-text reason" };
	const noDate = repo === undefined ? `no end date is recorded for decision ${text}: no repo contract was supplied` : `no end date is recorded for decision ${text}: ${join(repo, ".omp", "contract.toml")} has no matching dated permission entry`;
	if (repo === undefined) return { ok: true, id: text, warning: noDate };
	const contract = permissionEntries(repo);
	if (!contract.ok) return { ok: false, why: contract.why };
	if (!contract.exists) return { ok: true, id: text, warning: `no end date is recorded for decision ${text}: ${join(repo, ".omp", "contract.toml")} is absent` };
	const entry = contract.entries.find(item => item.decision === text);
	if (entry === undefined) return { ok: true, id: text, warning: noDate };
	if (!validDate(entry.until)) return { ok: false, why: `the permission for ${text} in ${join(repo, ".omp", "contract.toml")} has invalid until date ${JSON.stringify(entry.until)} (expected YYYY-MM-DD); push the candidate with omp-kit pr open --bead <id> and land again` };
	const today = mountainDate(now);
	if (today > entry.until)
		return { ok: false, why: `decision ${text} permission ended on ${entry.until} (Mountain Time); today is ${today}; push the candidate with omp-kit pr open --bead <id> so hosted CI runs on it and land again` };
	return { ok: true, id: text };
}
