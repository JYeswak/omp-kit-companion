import type { PrCiVerdict } from "./pr.ts";

// Static lookup tables: a membership test over a fixed vocabulary.
export const FAILED_CONCLUSIONS: Record<string, true> = {
	FAILURE: true, CANCELLED: true, TIMED_OUT: true, ACTION_REQUIRED: true, STARTUP_FAILURE: true, STALE: true,
};

export type PrCiSourceKind = "file" | "kit-default" | "default";

export type PrCiWorkflows =
	| { kind: "declared"; names: string[]; source: string; sourceKind: PrCiSourceKind; requiredChecks: string[] | null; missing: string[] }
	| { kind: "unavailable"; why: string };

export type ExpectedJob = { id: string; label: string; match: (name: string) => boolean };
export type ScopedRow = { name: string; bucket: string };

function unquoteYaml(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === "'") && trimmed[trimmed.length - 1] === trimmed[0])
		return trimmed.slice(1, -1);
	const comment = trimmed.search(/\s#/);
	return (comment === -1 ? trimmed : trimmed.slice(0, comment)).trim();
}

function lineIndent(line: string): number {
	let n = 0;
	while (n < line.length && line[n] === " ") n++;
	return n;
}

/**
 * Expected GitHub check names for a workflow file: every top-level job key and its static `name:`.
 * A matrix expression in `name:` is matched by its literal prefix; a job without `name:` reports its id.
 */
export function workflowExpectedJobs(text: string): ExpectedJob[] {
	const lines = text.split("\n");
	const jobs: ExpectedJob[] = [];
	let inJobs = false;
	let jobIndent = -1;
	let current: { id: string; name?: string } | null = null;
	const finish = (): void => {
		if (current === null) return;
		const id = current.id;
		const raw = current.name ?? id;
		const expr = raw.indexOf("${{");
		if (expr !== -1) {
			const prefix = raw.slice(0, expr);
			jobs.push({ id, label: raw.trim(), match: (name) => name.startsWith(prefix) });
		} else {
			const expected = raw.trim();
			jobs.push({ id, label: expected, match: (name) => name === expected });
		}
		current = null;
	};
	for (const line of lines) {
		const trimmed = line.trim();
		const indent = lineIndent(line);
		if (indent === 0) {
			if (trimmed === "" || trimmed.startsWith("#")) continue;
			finish();
			inJobs = trimmed === "jobs:";
			jobIndent = -1;
			continue;
		}
		if (!inJobs) continue;
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		if (jobIndent === -1) jobIndent = indent;
		if (indent === jobIndent) {
			finish();
			const key = unquoteYaml(trimmed.split(":")[0] ?? "");
			if (key !== "") current = { id: key };
			continue;
		}
		if (current !== null && indent === jobIndent + 2) {
			const nameLine = /^name:\s*(.*)$/.exec(trimmed);
			if (nameLine !== null) current.name = unquoteYaml(nameLine[1] ?? "");
		}
	}
	finish();
	return jobs;
}

/** Expected jobs for one declared workflow, read from the trusted origin/main workflow file. */
export function declaredExpectedJobs(workflow: string, path: string | null, show: (path: string) => { rc: number | null; out: string }): ExpectedJob[] | { why: string } {
	if (path === null) return { why: `origin/main has no readable workflow file for declared PR CI workflow ${workflow}` };
	const blob = show(path);
	if (blob.rc !== 0) return { why: `origin/main workflow file ${path} for declared PR CI workflow ${workflow} could not be read` };
	const expected = workflowExpectedJobs(blob.out);
	if (expected.length === 0) return { why: `origin/main workflow file ${path} for declared PR CI workflow ${workflow} declares no readable jobs` };
	return expected;
}

/** Validate the `.omp/pr-ci.json` workflows list and its optional required check names. */
export function parsePrCiDeclaration(parsed: unknown, declaration: string): { names: string[]; requiredChecks: string[] | null } | { why: string } {
	const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
		? Object.fromEntries(Object.entries(parsed as Record<string, unknown>)) : null;
	const list = record === null ? undefined : record.workflows;
	if (!Array.isArray(list) || list.length === 0)
		return { why: `${declaration} on origin/main does not carry a non-empty "workflows" array` };
	const names: string[] = [];
	for (const entry of list) {
		if (typeof entry !== "string" || entry.trim() === "" || !/^[A-Za-z0-9._/-]+$/.test(entry.trim()))
			return { why: `${declaration} on origin/main has an entry that is not a plain workflow name` };
		names.push(entry.trim().toLowerCase());
	}
	// Optional required check names. Canonical `required_checks`, alias `checks`; malformed means the
	// declaration cannot be trusted and is unavailable rather than falling back to another gate.
	const hasRequired = record !== null && record.required_checks !== undefined;
	const hasAlias = record !== null && record.checks !== undefined;
	const requiredField = hasRequired ? "required_checks" : hasAlias ? "checks" : null;
	let requiredChecks: string[] | null = null;
	if (requiredField !== null) {
		const rawRequired = hasRequired ? record?.required_checks : record?.checks;
		if (!Array.isArray(rawRequired) || rawRequired.length === 0)
			return { why: `${declaration} on origin/main has a malformed "${requiredField}" declaration: expected a non-empty array of required check names` };
		const checked: string[] = [];
		for (const entry of rawRequired) {
			if (typeof entry !== "string" || entry.trim() === "")
				return { why: `${declaration} on origin/main has a malformed "${requiredField}" declaration: every required check name must be a non-empty string` };
			checked.push(entry.trim());
		}
		requiredChecks = checked;
	}
	return { names, requiredChecks };
}

/** Declared workflow with an explicit required-check list: each named check must be a passing row. */
export function requiredChecksVerdict(sha: string, pr: number, url: string | null, rows: readonly ScopedRow[], requiredChecks: readonly string[], scopeLabel: string): PrCiVerdict {
	const reported = new Map<string, string[]>();
	for (const row of rows) {
		const buckets = reported.get(row.name) ?? [];
		buckets.push(row.bucket);
		reported.set(row.name, buckets);
	}
	const missing: string[] = [];
	const cancelled: string[] = [];
	const skipped: string[] = [];
	const failed: string[] = [];
	const pending: string[] = [];
	for (const required of requiredChecks) {
		const buckets = reported.get(required) ?? [];
		if (buckets.length === 0) { missing.push(required); continue; }
		if (buckets.some((bucket) => bucket === "fail" || FAILED_CONCLUSIONS[bucket] === true)) failed.push(required);
		else if (buckets.some((bucket) => bucket === "cancel")) cancelled.push(required);
		else if (buckets.some((bucket) => bucket === "skipping")) skipped.push(required);
		else if (buckets.some((bucket) => bucket === "pass")) continue;
		else pending.push(required);
	}
	if (failed.length > 0) return { state: "red", sha, pr, url, detail: `${String(failed.length)} required PR CI check(s) failed: ${failed.join(", ")}`, failed };
	if (missing.length > 0) return { state: "unavailable", sha, pr, url, detail: `required PR CI check(s) ${missing.join(", ")} did not report a passing row in ${scopeLabel}`, failed: [] };
	if (cancelled.length > 0) return { state: "unavailable", sha, pr, url, detail: `required PR CI check(s) ${cancelled.join(", ")} were cancelled`, failed: [] };
	if (skipped.length > 0) return { state: "unavailable", sha, pr, url, detail: `required PR CI check(s) ${skipped.join(", ")} were skipped`, failed: [] };
	if (pending.length > 0) return { state: "pending", sha, pr, url, detail: `required PR CI check(s) ${pending.join(", ")} are still running`, failed: [] };
	return { state: "green", sha, pr, url, detail: `all ${String(requiredChecks.length)} required PR CI check(s) passed in ${scopeLabel}`, failed, joined: true };
}

/** Declared workflow with no check list: every trusted workflow job must have a passing row. */
export function expectedJobsVerdict(sha: string, pr: number, url: string | null, workflow: string, rows: readonly ScopedRow[], expected: ExpectedJob[] | { why: string }): PrCiVerdict {
	if ("why" in expected) return { state: "unavailable", sha, pr, url, detail: expected.why, failed: [] };
	if (rows.length === 0) return { state: "pending", sha, pr, url, detail: `the declared PR CI workflow(s) ${workflow} have not reported a check on this pull request yet `, failed: [] };
	const failed: string[] = rows
		.filter((row) => row.bucket === "fail" || row.bucket === "cancel" || FAILED_CONCLUSIONS[row.bucket] === true)
		.map((row) => row.name);
	if (failed.length > 0) return { state: "red", sha, pr, url, detail: `${String(failed.length)} CI check(s) failed`, failed };
	const skipped = rows.filter((row) => row.bucket === "skipping").map((row) => row.name);
	if (skipped.length > 0) return { state: "unavailable", sha, pr, url, detail: `PR CI check(s) ${skipped.join(", ")} were skipped, so they do not verify this commit`, failed: [] };
	const unsettled = rows.filter((row) => row.bucket !== "pass").length;
	if (unsettled > 0) return { state: "pending", sha, pr, url, detail: `${String(unsettled)} ${workflow} check(s) still running`, failed: [] };
	const missing = expected.filter((job) => !rows.some((row) => row.bucket === "pass" && job.match(row.name))).map((job) => job.label);
	if (missing.length > 0) return { state: "unavailable", sha, pr, url, detail: `declared PR CI workflow ${workflow} is missing expected job(s): ${missing.join(", ")}`, failed: [] };
	return { state: "green", sha, pr, url, detail: `all ${String(rows.length)} ${workflow} check(s) settled (${String(rows.length)} passed)`, failed, joined: true };
}
