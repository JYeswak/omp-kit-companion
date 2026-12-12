/** CIBILL1 (ompkit-mwkmh, J-2026-12-12-07): the pull-request-required land path must not create a GitHub
 * Actions bill. One classifier serves both halves of the bead:
 *
 * - (a) `judgeCandidateWorkflows` says whether a candidate's changed workflows would run only on standard
 *   GitHub-hosted runners, and on a private repository only on Linux ones. Larger runners are billed per
 *   minute even on a public repository; macOS ($0.062/min) and Windows ($0.031/min) standard runners are
 *   billed on a private one. The allowlist is positive, and a label that cannot be resolved statically is
 *   refused rather than admitted.
 * - (b) `ci cost` (`src/ci-cost.ts`) prices the same labels from the same table to turn billed minutes into
 *   dollars, so the gate and the alarm cannot drift apart.
 *
 * `runs-on` statements come from `src/workflow-scan.ts`, which reads the YAML with `Bun.YAML.parse`. What is
 * resolved here is the GitHub Expressions surface a `runs-on` value actually uses: a literal, `matrix.<key>`
 * (or `matrix['<key>']`) over the job's own declared axis, `env.<NAME>`, `fromJSON('<json>')`, and
 * `fromJSON('<json>')[matrix.<key>]` over the very object the expression carries. A matrix axis is judged as
 * EVERY value it may select, since a workflow that may select macOS may be billed for macOS. */
import type { Statement, WorkflowScan } from "./workflow-scan.ts";

/** Per-minute rates GitHub documents for private-repository standard runners, in US dollars. */
export const RUNNER_RATE_USD_PER_MIN: Record<"linux" | "macos" | "windows", number> = {
	linux: 0.006, macos: 0.062, windows: 0.031,
};

export interface StandardRunner { kind: "linux" | "macos" | "windows"; vcpus: number }

/** Standard GitHub-hosted Linux runners: free on a public repository, billed at the Linux rate on a private
 * one. A `-latest` alias is listed explicitly, so a new alias is a reviewed change and never an admitted guess. */
const STANDARD_LINUX: Record<string, StandardRunner> = {
	"ubuntu-slim": { kind: "linux", vcpus: 1 },
	"ubuntu-latest": { kind: "linux", vcpus: 4 },
	"ubuntu-24.04": { kind: "linux", vcpus: 4 },
	"ubuntu-24.04-arm": { kind: "linux", vcpus: 4 },
	"ubuntu-22.04": { kind: "linux", vcpus: 4 },
	"ubuntu-22.04-arm": { kind: "linux", vcpus: 4 },
	"ubuntu-20.04": { kind: "linux", vcpus: 4 },
};

/** Standard macOS and Windows runners: free on a public repository, billed on a private one. */
const STANDARD_PAID_OS: Record<string, StandardRunner> = {
	"macos-latest": { kind: "macos", vcpus: 3 },
	"macos-15": { kind: "macos", vcpus: 3 },
	"macos-15-intel": { kind: "macos", vcpus: 4 },
	"macos-14": { kind: "macos", vcpus: 3 },
	"macos-14-large": { kind: "macos", vcpus: 12 },
	"macos-13": { kind: "macos", vcpus: 4 },
	"windows-latest": { kind: "windows", vcpus: 4 },
	"windows-2025": { kind: "windows", vcpus: 4 },
	"windows-2022": { kind: "windows", vcpus: 4 },
	"windows-2019": { kind: "windows", vcpus: 2 },
	"windows-11-arm": { kind: "windows", vcpus: 4 },
};

/** Every admitted label with its class: one table, read by the gate and the probe. */
export function standardRunner(label: string): StandardRunner | null {
	const name = label.trim().toLowerCase();
	return STANDARD_LINUX[name] ?? STANDARD_PAID_OS[name] ?? null;
}

export type RunnerClass =
	| { standard: true; kind: "linux" | "macos" | "windows"; vcpus: number }
	| { standard: false; kind: "larger" | "self-hosted" | "unknown"; why: string };

/** The class of one `runs-on` value, or the reason it cannot be admitted. */
export function classifyRunnerLabel(label: string): RunnerClass {
	const name = label.trim().toLowerCase();
	const standard = standardRunner(name);
	if (standard !== null) return { standard: true, ...standard };
	if (name === "" ) return { standard: false, kind: "unknown", why: "the runs-on value is empty" };
	if (name === "self-hosted" || name.startsWith("self-hosted") || name.endsWith("-self-hosted"))
		return { standard: false, kind: "self-hosted", why: `${label} is a self-hosted runner, outside the standard-runner allowlist whose capacity and billing GitHub models` };
	// Larger runners are named `<os>-<N>-core` (Linux and Windows); `linux_4_core` normalizes onto the same
	// shape. They are billed per minute even on a public repository.
	if (/(?:^|[-_.])\d+[-_]core(?:$|[-_.])/.test(name) || /gpu|a100|h100/.test(name))
		return { standard: false, kind: "larger", why: `${label} is a larger runner, billed per minute even on a public repository` };
	return { standard: false, kind: "unknown", why: `${label} is not a standard GitHub-hosted runner label` };
}

export type Visibility = "public" | "private" | "unknown";

/** Who owns the repository. A user-owned public repository cannot configure larger runners (they are set up
 * at the organization or enterprise level), which is the fact that lets an unresolvable label be a warning
 * there and a refusal everywhere else. */
export type OwnerType = "user" | "organization";

/** `gh api repos/{owner}/{repo}`: one call answers both questions the policy asks — `.visibility` and
 * `.owner.type`. Anything the call cannot answer is `unknown`, and an unknown owner is treated as an
 * organization so an unreadable reply never widens what is admitted. */
export function repoVisibility(repo: string, io: { gh: (args: readonly string[]) => { rc: number | null; stdout: string } | null }): { visibility: Visibility; owner: OwnerType; why: string } {
	// The API takes an OWNER/REPO slug. A checkout path passed here would become `repos//Users/...`, answer 404
	// and read as unknown, so the misuse is named instead of reaching GitHub.
	if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
		return { visibility: "unknown", owner: "organization",
			why: repo === "" ? "the repository has no GitHub origin, so its visibility is unknown" : `${JSON.stringify(repo)} is not an OWNER/REPO slug, so its visibility is unknown` };
	const run = io.gh(["api", `repos/${repo}`]);
	if (run === null) return { visibility: "unknown", owner: "organization", why: "the gh binary could not be started, so repository visibility is unknown" };
	if (run.rc !== 0) return { visibility: "unknown", owner: "organization", why: `gh api repos/${repo} exited ${String(run.rc)}` };
	let parsed: unknown;
	try { parsed = JSON.parse(run.stdout); } catch { return { visibility: "unknown", owner: "organization", why: "gh api repos/… did not return JSON" }; }
	const row = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
	const ownerRow = typeof row.owner === "object" && row.owner !== null && !Array.isArray(row.owner) ? row.owner as Record<string, unknown> : {};
	// GitHub reports "User" or "Organization"; anything else (an absent field, a new value) is read as an
	// organization, the narrower answer.
	const owner: OwnerType = ownerRow.type === "User" ? "user" : "organization";
	// The REST API reports lowercase; `gh repo view --json` reports uppercase, so both are read rather than
	// letting a case difference turn a known repository into an unknown one.
	const raw = typeof row.visibility === "string" ? row.visibility.toLowerCase() : row.visibility;
	const visibility: Visibility = raw === "public" ? "public" : raw === "private" || raw === "internal" ? "private" : "unknown";
	const why = visibility === "unknown" ? `gh api repos/${repo} reported visibility ${typeof raw === "string" ? JSON.stringify(raw) : "(absent)"}`
		: `gh reports a ${visibility} repository owned by a${owner === "user" ? " user account" : "n organization"}`;
	return { visibility, owner, why };
}

export interface RunnerFinding {
	job: string;
	/** The complete `runs-on` value as written. */
	raw: string;
	/** Each label the value may run under. */
	labels: string[];
	admitted: boolean;
	code?: "RUNNER_WORKFLOW_UNREADABLE" | "RUNNER_REUSABLE_UNJUDGED" | "RUNNER_LABEL_UNRESOLVED" | "RUNNER_LABEL_NOT_STANDARD" | "RUNNER_PAID_OS_IN_PRIVATE";
	why: string;
}

/** A matrix value reduced to the labels it may select: a scalar, a JSON array, a list of any of those, or a
 * JSON object whose every value is a label or a list. `null` when it is not statically reducible. */
function labelsOfValue(value: string): string[] | null {
	const text = value.trim();
	if (text.startsWith("[") || text.startsWith("{")) {
		let parsed: unknown;
		try { parsed = JSON.parse(text); } catch { return null; }
		return labelsOfJson(parsed);
	}
	return text === "" ? null : [text];
}

function labelsOfJson(parsed: unknown): string[] | null {
	if (typeof parsed === "string") return parsed.trim() === "" ? null : [parsed];
	if (Array.isArray(parsed)) {
		const out: string[] = [];
		for (const item of parsed) {
			const nested = labelsOfJson(item);
			if (nested === null) return null;
			out.push(...nested);
		}
		return out.length === 0 ? null : out;
	}
	if (typeof parsed === "object" && parsed !== null) {
		const out: string[] = [];
		for (const item of Object.values(parsed)) {
			const nested = labelsOfJson(item);
			if (nested === null) return null;
			out.push(...nested);
		}
		return out.length === 0 ? null : out;
	}
	return null;
}

/** A resolved `fromJSON` value: every label it may select, and the object it read when it read one. */
interface Selected { labels: string[]; object?: Record<string, unknown> }

/** One `fromJSON` argument as JSON. A single-quoted expression string carries the JSON text literally; a
 * double-quoted one carries the expression language's escapes, which are JSON's own, so it is unescaped once. */
function fromJsonValue(body: string, quote: string): Selected | null {
	let json = body;
	if (quote === '"') {
		try { json = JSON.parse(`"${body}"`) as string; } catch { return null; }
	}
	let parsed: unknown;
	try { parsed = JSON.parse(json); } catch { return null; }
	const labels = labelsOfJson(parsed);
	if (labels === null) return null;
	return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? { labels, object: parsed as Record<string, unknown> } : { labels };
}

/** Every `fromJSON('…')` argument in one expression, with the object the last one read (a `runs-on` value
 * carries one object at most). `null` when any argument is not a static JSON document (a needs output). */
function fromJsonArguments(expression: string): { labels: string[]; object?: Record<string, unknown> } | null {
	const labels: string[] = [];
	let object: Record<string, unknown> | undefined;
	let cursor = 0;
	for (;;) {
		const at = expression.indexOf("fromJSON(", cursor);
		if (at < 0) return { labels, ...(object === undefined ? {} : { object }) };
		let i = at + "fromJSON(".length;
		while (i < expression.length && /\s/.test(expression[i] ?? "")) i++;
		const quote = expression[i];
		if (quote !== "'" && quote !== '"') return null;
		let j = i + 1;
		let body = "";
		for (; j < expression.length; j++) {
			const ch = expression[j] ?? "";
			if (ch === "\\") { body += ch + (expression[j + 1] ?? ""); j++; continue; }
			if (ch === quote) break;
			body += ch;
		}
		if (j >= expression.length) return null;
		const selected = fromJsonValue(body, quote);
		if (selected === null) return null;
		labels.push(...selected.labels);
		if (selected.object !== undefined) object = selected.object;
		cursor = j + 1;
	}
}

/** An `env.<NAME>` reference in a `runs-on` expression, reduced through the job's own `env` map: a matrix
 * axis may hold that reference. `null` when the env key is not declared as one static label. */
function envScalar(statement: Statement, name: string): string | null {
	const cell = statement.env[name];
	if (cell === undefined) return null;
	const reference = /^\s*(?:\$\{\{\s*)?matrix\.([A-Za-z_][\w-]*)\s*\}?\s*$/.exec(cell);
	if (reference === null) return cell.trim() === "" ? null : cell;
	const axis = statement.matrix[reference[1] ?? ""];
	if (axis === undefined) return null;
	const labels = labelsOfValue(axis);
	return labels !== null && labels.length === 1 ? (labels[0] ?? null) : null;
}

const MATRIX_REF = /matrix\.([A-Za-z_][\w-]*)/g;
const MATRIX_INDEX = /matrix\[\s*['"]([^'"]+)['"]\s*\]/g;

/** Resolve one `runs-on` statement. A matrix axis is EVERY value it declares: the policy judges the whole
 * set, since a workflow that may select macOS may be billed for macOS. */
/** How deep a `matrix.<key>` cell may be expanded before the reference is called unresolved: a cell that
 * names another cell (`matrix.os` holding `${{ matrix.os }}`) otherwise expands forever. */
const MAX_MATRIX_DEPTH = 8;

export function resolveRunnerValue(statement: Statement): { labels: string[] } | { unresolved: string } {
	return resolveValue(statement, statement.value, { seen: new Set(), depth: 0 });
}

/** Resolve one `runs-on` value. A matrix axis is EVERY value it may run under: the declared axis, every
 * `include` row's value for that key, and a cell that is itself an expression, expanded under a depth bound
 * and a visited set so a cycle is named rather than followed forever. */
function resolveValue(statement: Statement, value: string, ctx: { seen: Set<string>; depth: number }): { labels: string[] } | { unresolved: string } {
	const text = value;
	// A whole `${{ … }}` value is an expression; anything else is the label written verbatim (a labelless
	// `runs-on: build` names a runner group, which is not a standard label and is judged as itself).
	const whole = /^\$\{\{(.*)\}\}$/.exec(text.trim());
	if (whole === null) return text.includes("${{") ? { unresolved: `${text} mixes an expression with other text, so its label is not statically decidable` } : { labels: [text] };
	const expression = whole[1] ?? "";
	const envOnly = /^\s*env\.([A-Za-z_][\w]*)\s*$/.exec(expression);
	if (envOnly !== null) {
		const resolved = envScalar(statement, envOnly[1] ?? "");
		return resolved === null ? { unresolved: `the expression ${text} reads env, which this workflow does not declare as one static label` } : { labels: [resolved] };
	}
	// `fromJSON('{"a":"macos-15",…}')[matrix.key]` selects from the object the expression itself carries.
	const indexed = /^\s*fromJSON\(\s*(['"])((?:[^\\]|\\.)*?)\1\s*\)\s*\[\s*matrix\.([A-Za-z_][\w-]*)\s*\]\s*$/.exec(expression);
	if (indexed !== null) {
		// The indexed argument is a complete JSON document written inside a YAML quoted scalar, so it is parsed
		// as JSON directly rather than unescaped from the expression's own quoting.
		let object: Record<string, unknown> | null = null;
		try {
			const parsed: unknown = JSON.parse(indexed[2] ?? "");
			if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) object = Object.fromEntries(Object.entries(parsed));
		} catch { object = null; }
		if (object === null) return { unresolved: `the expression ${text} indexes a JSON value that is not one static object` };
		const indexKey = indexed[3] ?? "";
		const axis = statement.matrix[indexKey];
		const keys = axis === undefined ? null : labelsOfValue(axis);
		if (keys === null) return { unresolved: `the expression ${text} indexes an object by matrix.${indexKey}, whose values this workflow does not declare statically` };
		const labels: string[] = [];
		for (const key of keys) {
			const selected = object[key] === undefined ? null : labelsOfJson(object[key]);
			if (selected === null) return { unresolved: `the expression ${text} selects ${JSON.stringify(key)}, which the object it indexes does not define as a label` };
			labels.push(...selected);
		}
		return { labels };
	}
	const fromJson = fromJsonArguments(expression);
	if (fromJson === null) return { unresolved: `the expression ${text} calls fromJSON with a value this workflow does not declare statically (a needs output or a variable)` };
	const labels = [...fromJson.labels];
	const reference = /^\s*matrix\.([A-Za-z_][\w-]*)\s*$/.exec(expression) ?? /^\s*matrix\[\s*['"]([^'"]+)['"]\s*\]\s*$/.exec(expression);
	if (reference !== null) {
		const key = reference[1] ?? "";
		// A declared `include` this reader cannot reduce may add a value for this very axis (GitHub adds a row
		// that cannot join an existing combination as a new one), so the axis is UNRESOLVED rather than the
		// declared set: admitting it would admit whatever the needs output selects.
		if (statement.dynamic !== null && statement.dynamic.include === null)
			return { unresolved: `the expression ${text} reads matrix.${key} while the job's matrix.include is a value this reader cannot reduce (a needs output or a variable), so the values this axis may run under are unknown` };
		const cell = statement.matrix[key];
		if (cell === undefined) {
			// `matrix.include` rows can carry the axis `runs-on` reads (`matrix.runner` with one row per platform),
			// so the values are read from the rows before the reference is called unresolvable.
			const rows = (statement.dynamic?.include ?? []).map((row) => row[key]).filter((entry): entry is string => entry !== undefined);
			if (rows.length === 0) return { unresolved: `the expression ${text} reads matrix.${key}, which the job's strategy does not declare statically (a needs output or a create-matrix axis)` };
			const fromRows: string[] = [];
			for (const row of rows) {
				const selected = labelsOfValue(row);
				if (selected === null) return { unresolved: `matrix.include carries ${JSON.stringify(row)} for ${key}, which is not a static label` };
				fromRows.push(...selected);
			}
			return { labels: fromRows };
		}
		// The cell is itself an expression the reader kept verbatim: expand it under the bound and visited set,
		// then widen the result with every include row, because a row may add a value to a declared axis.
		if (cell.includes("${{")) {
			if (ctx.depth >= MAX_MATRIX_DEPTH) return { unresolved: `matrix.${key} expands through more than ${String(MAX_MATRIX_DEPTH)} nested matrix references, so its label is not statically decidable` };
			if (ctx.seen.has(cell)) return { unresolved: `matrix.${key} is ${JSON.stringify(cell)}, a cycle of matrix references, so its label is not statically decidable` };
			const nested = new Set(ctx.seen);
			nested.add(cell);
			const inner = resolveValue(statement, cell, { seen: nested, depth: ctx.depth + 1 });
			if ("unresolved" in inner) return inner;
			return { labels: includeWidened(statement, key, inner.labels) };
		}
		const selected = labelsOfValue(cell);
		if (selected !== null) return { labels: includeWidened(statement, key, selected) };
		return { unresolved: `matrix.${key} is ${JSON.stringify(cell)}, which is not a static label or label list` };
	}
	// An expression that combines a cartesian `matrix` axis with other text products every include row, so
	// every row's label is judged.
	const keys = [...expression.matchAll(MATRIX_REF)].map((match) => match[1] ?? "").concat([...expression.matchAll(MATRIX_INDEX)].map((match) => match[1] ?? ""));
	if (statement.dynamic !== null && statement.dynamic.expressions.length > 0 && keys.length > 0 && statement.dynamic.include !== null && statement.dynamic.include.length > 0) {
		const cartesian: string[] = [];
		for (const row of statement.dynamic.include) {
			for (const cell of Object.values(row)) {
				const selected = labelsOfValue(cell);
				if (selected === null) return { unresolved: `the expression ${text} reads a strategy.create-matrix include row that is not one static label` };
				cartesian.push(...selected);
			}
		}
		if (cartesian.length > 0) return { labels: [...new Set([...labels, ...cartesian])] };
	}
	if (statement.dynamic !== null && statement.dynamic.expressions.length > 0 && (statement.dynamic.include === null || statement.dynamic.include.length === 0) && keys.length > 0)
		return { unresolved: `the expression ${text} reads a strategy.create-matrix axis whose include rows are not a static list` };
	// A boolean composition of static `fromJSON` literals (`inputs.x && fromJSON('["macos-15"]') || …`) selects
	// every label any branch names, so all of them are judged: a branch that may pick macOS may be billed for
	// macOS. This is an over-approximation of the run, never an under-approximation.
	if (labels.length > 0) return { labels: [...new Set(labels)] };
	return { unresolved: `the expression ${text} does not name a label` };
}

/** GitHub's documented `include` semantics: a row that cannot be added to an existing combination is added as
 * a new combination, and once it matches no combination, each of its keys is applied to every combination. So
 * `os: [ubuntu-latest]` with `include: [{os: macos-15}]` schedules macOS too. Reading only the declared axis
 * would admit that, so every include row's value for `key` joins the set a `matrix.<key>` reference may select.
 * A value here is what the axis may run under, which is exactly the set the cost decision must cover. */
function includeWidened(statement: Statement, key: string, declared: readonly string[]): string[] {
	const rows = statement.dynamic?.include;
	// A declared axis already carries every value: only an include row can add one.
	if (rows === null || rows === undefined || rows.length === 0) return [...declared];
	const widened = new Set(declared);
	for (const row of rows) {
		const value = row[key];
		if (value === undefined) continue;
		const selected = labelsOfValue(value);
		if (selected === null) continue;
		for (const label of selected) widened.add(label);
	}
	return [...widened];
}

export interface RunnerPolicyVerdict {
	state: "admitted" | "refused" | "unavailable";
	visibility: Visibility;
	owner: OwnerType;
	/** Readings admitted with a named reason (an unresolvable label on a public user-owned repository). */
	warnings: string[];
	code?: RunnerFinding["code"] | "RUNNER_POLICY_VISIBILITY_UNKNOWN";
	detail: string;
	findings: RunnerFinding[];
}

export function judgeLabel(label: string, visibility: Visibility): { admitted: boolean; code?: RunnerFinding["code"]; why: string } {
	const kind = classifyRunnerLabel(label);
	if (!kind.standard) return { admitted: false, code: "RUNNER_LABEL_NOT_STANDARD", why: kind.why };
	if (kind.kind !== "linux" && visibility !== "public")
		return { admitted: false, code: "RUNNER_PAID_OS_IN_PRIVATE", why: `${label} is a billed ${kind.kind} standard runner and the repository visibility is ${visibility}; only Linux standard runners are admitted here` };
	return { admitted: true, why: visibility === "public" ? `${label} is a standard ${kind.kind} runner, free on a public repository` : `${label} is a standard ${kind.kind} runner, billed at $${String(RUNNER_RATE_USD_PER_MIN[kind.kind])}/min on a private repository` };
}

/** CIBILL1 (a), the verdict `omp-kit pr open` refuses on: it is the one publishing verb that creates the
 * pull request whose hosted CI runs. (`land` reads that pull request's CI verdict instead, so it inherits
 * this decision without repeating the workflow scan.) Visibility is read only when a macOS or Windows
 * label is present, because that is the one decision it changes; an unknown reading refuses those labels.
 * Only an explicit `OMP_KIT_GH` seam (as `prCiForCommit` scopes it) answers: without it, visibility is
 * unknown and a macOS/Windows candidate refuses instead of reaching out to GitHub from a local run. */
export function judgeCandidateWorkflows(workflows: readonly { path: string; scan: WorkflowScan }[], io: { gh: ((args: readonly string[]) => { rc: number | null; stdout: string } | null) | null; repo: string }): RunnerPolicyVerdict {
	const unreadable: RunnerFinding[] = [];
	const resolved: { path: string; runner: Statement; result: { labels: string[] } | { unresolved: string } }[] = [];
	// A reusable-workflow call runs the CALLED workflow's runners. `src/pr.ts` follows a same-repository call and
	// hands the called workflow here too, so a call whose target is not among these workflows is one nobody
	// judged: a remote call, or a chain deeper than the caller's bound. Both are refused, never admitted.
	const judged = new Set(workflows.map((workflow) => workflow.path));
	for (const workflow of workflows) {
		for (const call of workflow.scan.calls) {
			const why = call.path === null
				? `${workflow.path} job ${call.job} calls the reusable workflow ${call.uses}, which is not a same-repository ./.github/workflows file that can be judged at the candidate commit`
				: !judged.has(call.path)
					? `${workflow.path} job ${call.job} calls ${call.uses}, whose workflow was not judged with this candidate (a chain deeper than the caller follows)`
					: null;
			if (why !== null) unreadable.push({ job: call.job, raw: call.uses, labels: [], admitted: false, code: "RUNNER_REUSABLE_UNJUDGED", why });
		}
	}
	for (const workflow of workflows) {
		if (workflow.scan.syntax !== null) {
			unreadable.push({ job: "(document)", raw: workflow.path, labels: [], admitted: false, code: "RUNNER_WORKFLOW_UNREADABLE", why: `${workflow.path} is not parseable YAML (${workflow.scan.syntax}), so its runs-on labels cannot be read` });
			continue;
		}
		for (const item of workflow.scan.unsupported)
			unreadable.push({ job: "(document)", raw: workflow.path, labels: [], admitted: false, code: "RUNNER_WORKFLOW_UNREADABLE", why: `${workflow.path} uses ${item}, which this reader does not resolve, so its runs-on labels cannot be read` });
		for (const runner of workflow.scan.statements) {
			resolved.push({ path: workflow.path, runner, result: resolveRunnerValue(runner) });
		}
	}
	if (unreadable.length > 0) {
		const reusable = unreadable.some((finding) => finding.code === "RUNNER_REUSABLE_UNJUDGED");
		return { state: "refused", visibility: "unknown", owner: "organization", warnings: [], code: reusable ? "RUNNER_REUSABLE_UNJUDGED" : "RUNNER_WORKFLOW_UNREADABLE", detail: unreadable.map((finding) => finding.why).join("; "), findings: unreadable };
	}
	const ambiguous = resolved.filter((item) => "unresolved" in item.result);
	// An unresolved expression may still name macOS or Windows, so visibility decides whether it is a refusal
	// or only an unknown: read it whenever the candidate is not provably Linux-only.
	const maybePaid = ambiguous.length > 0 || resolved.some((item) => "labels" in item.result && item.result.labels.some((label) => {
		const kind = classifyRunnerLabel(label);
		return kind.standard && kind.kind !== "linux";
	}));
	const read = maybePaid && io.gh !== null ? repoVisibility(io.repo, { gh: io.gh })
		: { visibility: "unknown" as Visibility, owner: "organization" as OwnerType, why: io.gh === null ? "no OMP_KIT_GH seam is set, so repository visibility is unknown" : "the candidate declares only Linux labels, so visibility does not change the verdict" };
	const visibility = maybePaid ? read.visibility : "public";
	const owner = read.owner;
	const findings: RunnerFinding[] = [];
	for (const item of resolved) {
		if ("unresolved" in item.result) {
			findings.push({ job: item.runner.job, raw: item.runner.value, labels: [], admitted: false, code: "RUNNER_LABEL_UNRESOLVED", why: `${item.path}: ${item.result.unresolved}` });
			continue;
		}
		for (const label of item.result.labels) {
			const judged = judgeLabel(label, visibility);
			findings.push({ job: item.runner.job, raw: item.runner.value, labels: item.result.labels, admitted: judged.admitted, ...(judged.code === undefined ? {} : { code: judged.code }), why: `${item.path}: ${judged.why}` });
		}
	}
	const refused = findings.filter((finding) => !finding.admitted);
	// WHERE A BILL CAN ARISE. An unresolved label is a refusal unless the repository is public AND owned by a
	// user account. Standard runners are free in a public repository, and larger runners — the only paid ones —
	// are configured at the organization or enterprise level and are available only on GitHub Team and GitHub
	// Enterprise Cloud, so a user-owned public repository cannot schedule one:
	// https://docs.github.com/en/actions/concepts/runners/larger-runners (billing: "accounts on GitHub Team and
	// GitHub Enterprise Cloud"; "Usage in public repositories is also billed at the per-minute rate") and
	// https://docs.github.com/en/actions/how-tos/manage-runners/larger-runners/manage-larger-runners ("You can
	// configure larger runners for your organization or enterprise"). Everywhere else — a private repository,
	// or a public one owned by an organization, where a larger runner could be configured — it stays a refusal.
	const warningOnly = visibility === "public" && owner === "user";
	const unresolved = refused.filter((finding) => finding.code === "RUNNER_LABEL_UNRESOLVED");
	const hard = refused.filter((finding) => finding.code !== "RUNNER_LABEL_UNRESOLVED");
	const warnings = warningOnly
		? unresolved.map((finding) => `${finding.raw} [job ${finding.job}] is not statically resolvable (${finding.why}); admitted because a public user-owned repository cannot configure larger runners, so no paid runner can be scheduled here`)
		: [];
	const blocking = hard.length > 0 ? hard : warningOnly ? [] : unresolved;
	if (blocking.length === 0)
		return { state: "admitted", visibility, owner, warnings,
			detail: `every runs-on label is a standard runner admitted for a ${visibility} repository${warnings.length === 0 ? "" : `, with ${String(warnings.length)} unresolved label(s) admitted as a warning`} (${read.why})`,
			findings };
	const order: RunnerFinding["code"][] = ["RUNNER_WORKFLOW_UNREADABLE", "RUNNER_REUSABLE_UNJUDGED", "RUNNER_LABEL_UNRESOLVED", "RUNNER_LABEL_NOT_STANDARD", "RUNNER_PAID_OS_IN_PRIVATE"];
	const code = order.find((entry) => blocking.some((finding) => finding.code === entry));
	if (code === "RUNNER_PAID_OS_IN_PRIVATE" && visibility === "unknown")
		return { state: "unavailable", visibility, owner, warnings, code: "RUNNER_POLICY_VISIBILITY_UNKNOWN", detail: `a macOS or Windows runs-on label needs the repository visibility and it is unknown: ${read.why}`, findings };
	const reason = blocking === unresolved && unresolved.length > 0
		? ` and the repository is ${visibility === "public" ? "public but organization-owned, where a larger runner could be configured" : "not a public user-owned repository"}`
		: "";
	return { state: "refused", visibility, owner, warnings, code, detail: blocking.map((finding) => `${finding.raw} [job ${finding.job}]: ${finding.why}`).join("; ") + reason, findings };
}

/** The workflow paths between two commits, from a `-z` name-status list: a renamed file is judged under its
 * new path, and a deleted one carries no labels to run. */
export function changedWorkflowPaths(nameStatusZ: readonly string[]): string[] {
	// `git diff --name-status -z` emits one record per change: `A\0path\0` for added, modified, deleted and
	// type-changed entries, and `R<score>\0old\0new\0` / `C<score>\0old\0new\0` for a rename or copy, which
	// carries THREE fields. Reading pairs would mis-pair every rename after the first one, and skipping `R`
	// would admit a rename of `ci.yml` to another name carrying a paid runner: both are judged under the NEW
	// path, because that is the file the candidate commit would run.
	const out: string[] = [];
	const fields = nameStatusZ.filter((field) => field !== "");
	for (let i = 0; i < fields.length; i++) {
		const status = fields[i] ?? "";
		const renamed = /^[RC]/.test(status);
		if (!/^[ACMRT]/.test(status)) continue;
		const path = fields[i + (renamed ? 2 : 1)] ?? "";
		i += renamed ? 2 : 1;
		if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) out.push(path);
	}
	return out;
}