/** CIBILL1 — the `runs-on` statements of one workflow document, read with Bun's native YAML parser.
 *
 * WHY ONE STATEMENT PER `runs-on`, NOT THE DOCUMENT. A workflow's cost is decided by the labels its
 * `runs-on` values name, so this module returns exactly those, each with the job that owns it, the job's
 * `matrix` entries (for `matrix.<key>`), the `env` entries a matrix cell may point at, and — when the job
 * declares `strategy.create-matrix` — that step expression with the `matrix.include` rows a cartesian
 * product draws from. `src/runner-policy.ts` judges them; nothing here decides money.
 *
 * WHAT THE NATIVE PARSER GIVES, AND WHY THAT IS THE HONEST READING. `Bun.YAML.parse` resolves anchors,
 * aliases and merge keys to the effective values, so a `runs-on` written through `&anchor`/`*alias` or
 * `<<:` is judged as the label GitHub would actually schedule — refusing it would refuse a free workflow for
 * a spelling. It returns an ARRAY for a multi-document stream; a workflow file is one document, so that is
 * refused by name. Anything the parser rejects is `syntax`, and a `runs-on` that is not a string or a list
 * of strings is named rather than skipped: an empty statement list must never read as "no labels", which is
 * the shape a billed candidate would also take. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface DynamicAxis {
	/** Each `create-matrix.<key>` step expression, as written. */
	expressions: string[];
	/** The job's `matrix.include` rows, as they resolve; what a cartesian expression draws from. `null` when
	 * the job declares `include` as something this reader cannot reduce (a needs output): only a `runs-on`
	 * that actually reads such a row is then refused. */
	include: Record<string, string>[] | null;
}

export interface Statement {
	/** The job key owning this `runs-on` value. */
	job: string;
	/** `matrix`'s own entries, as written; a non-string axis is kept as its JSON, which the policy reduces. */
	matrix: Record<string, string>;
	/** The job's `env` entries, as written: a matrix cell may reference one. */
	env: Record<string, string>;
	dynamic: DynamicAxis | null;
	/** The `runs-on` value as written. */
	value: string;
}

export interface ReusableCall {
	job: string;
	/** The `uses:` value as written. */
	uses: string;
	/** The same-repository workflow path it names (`./.github/workflows/x.yml`), when it is one. */
	path: string | null;
}

export interface WorkflowScan {
	statements: Statement[];
	/** Jobs that call a reusable workflow instead of naming a runner; their labels live in that workflow. */
	calls: ReusableCall[];
	/** Whatever the reader refuses to resolve, named so the policy can refuse the document. */
	unsupported: string[];
	/** The native parser rejected the bytes. */
	syntax: string | null;
}

function record(row: unknown): Record<string, unknown> | null {
	return typeof row === "object" && row !== null && !Array.isArray(row) ? Object.fromEntries(Object.entries(row)) : null;
}

/** A YAML scalar as the text GitHub's expression engine would see: a string verbatim, a number/boolean as
 * its JSON form, and a collection as JSON so a `matrix.<key>` list still reduces to its labels. */
function scalarText(value: unknown): string | null {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
	if (value === null || value === undefined) return null;
	return JSON.stringify(value);
}

function entries(row: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	const source = record(row);
	if (source === null) return out;
	for (const [key, value] of Object.entries(source)) {
		const text = scalarText(value);
		if (text !== null) out[key] = text;
	}
	return out;
}

/** The `runs-on` values of one job: a bare label, a label list, or the reason the value cannot be read. */
function runsOnValues(job: string, raw: unknown): { values: string[] } | { unsupported: string } {
	if (typeof raw === "string") return { values: [raw] };
	if (Array.isArray(raw)) {
		const values: string[] = [];
		for (const item of raw) {
			if (typeof item !== "string") return { unsupported: `job ${job} declares runs-on as a list carrying a value that is not a label` };
			values.push(item);
		}
		return { values };
	}
	if (typeof raw === "object" && raw !== null) return { unsupported: `job ${job} declares runs-on as a mapping or a non-string scalar` };
	return { values: [String(raw)] };
}

function dynamicAxis(job: string, strategy: Record<string, unknown> | null): { dynamic: DynamicAxis | null } | { unsupported: string } {
	const create = strategy === null ? undefined : strategy["create-matrix"];
	const expressions: string[] = [];
	if (typeof create === "string") expressions.push(create);
	else if (create !== undefined) {
		const map = record(create);
		if (map === null) return { unsupported: `job ${job} declares create-matrix as a sequence, not one dynamic map` };
		for (const value of Object.values(map)) {
			const text = scalarText(value);
			if (text === null) return { unsupported: `job ${job} declares a create-matrix step that is not one expression` };
			expressions.push(text);
		}
	}
	const matrix = record(strategy === null ? undefined : strategy.matrix);
	const list = matrix === null ? undefined : matrix.include;
	let include: Record<string, string>[] | null = [];
	if (Array.isArray(list)) {
		for (const row of list) {
			const entriesOfRow = record(row);
			if (entriesOfRow === null) include = null;
			if (include !== null) include.push(entries(entriesOfRow ?? {}));
		}
	} else if (list !== undefined) {
		include = null;
	}
	// An `include` row can name the very axis `runs-on` reads (`matrix.runner`), so the rows are kept even
	// when the job has no `create-matrix`: without them that reference would read as unresolvable.
	const declared = list !== undefined;
	return expressions.length === 0 && !declared ? { dynamic: null } : { dynamic: { expressions, include } };
}

/** Read one workflow document. An unreadable document is named, never reported as an empty one. */
export function scanWorkflow(bytes: string): WorkflowScan {
	let parsed: unknown;
	try {
		parsed = Bun.YAML.parse(bytes);
	} catch (error) {
		const first = (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
		return { statements: [], calls: [], unsupported: [], syntax: first.slice(0, 300) };
	}
	if (Array.isArray(parsed))
		return { statements: [], calls: [], unsupported: [`a stream of ${String(parsed.length)} YAML documents, not one workflow`], syntax: null };
	const document = record(parsed);
	const jobs = document === null ? null : record(document.jobs);
	if (jobs === null) return { statements: [], calls: [], unsupported: [], syntax: null };
	const statements: Statement[] = [];
	const calls: ReusableCall[] = [];
	const unsupported: string[] = [];
	for (const [job, body] of Object.entries(jobs)) {
		const fields = record(body);
		if (fields === null) continue;
		const raw = fields["runs-on"];
		if (raw === undefined) {
			// A job with no `runs-on` may be a reusable-workflow call (`uses:`), whose runners are named in the
			// called workflow. It is recorded so the policy judges that workflow, or refuses a call it cannot.
			const uses = fields.uses;
			if (typeof uses === "string" && uses.trim() !== "") {
				const local = /^\.\/\.github\/workflows\/[^/]+\.ya?ml$/.test(uses.trim()) ? uses.trim().slice(2) : null;
				calls.push({ job, uses, path: local });
			}
			continue;
		}
		const read = runsOnValues(job, raw);
		if ("unsupported" in read) { unsupported.push(read.unsupported); continue; }
		const strategy = record(fields.strategy);
		const matrixFields = record(strategy === null ? undefined : strategy.matrix);
		const matrix: Record<string, string> = {};
		if (matrixFields !== null) {
			for (const [key, value] of Object.entries(matrixFields)) {
				if (key === "include" || key === "exclude") continue;
				const text = scalarText(value);
				if (text !== null) matrix[key] = text;
			}
		}
		const axis = dynamicAxis(job, strategy);
		if ("unsupported" in axis) { unsupported.push(axis.unsupported); continue; }
		const env = entries(fields.env);
		for (const value of read.values) statements.push({ job, matrix, env, dynamic: axis.dynamic, value });
	}
	return { statements, calls, unsupported: [...new Set(unsupported)], syntax: null };
}

export function isWorkflowPath(path: string): boolean {
	return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

/** The workflow files a commit carries under `.github/workflows/`, in tree order. */
export function workflowPaths(treeListing: string): string[] {
	return treeListing.split("\0").filter(isWorkflowPath);
}

/** Read one workflow file from a checkout (a candidate tree or a repository root). */
export function scanWorkflowFile(root: string, path: string): WorkflowScan {
	let bytes: string;
	try {
		bytes = readFileSync(join(root, path), "utf8");
	} catch (error) {
		return { statements: [], calls: [], unsupported: [`${path} could not be read: ${error instanceof Error ? error.message : String(error)}`], syntax: null };
	}
	return scanWorkflow(bytes);
}