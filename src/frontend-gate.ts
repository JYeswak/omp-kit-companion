/**
 * FRONTENDGATE1 (ompkit-ljtuu6): the conveyor and land refuse a front end that
 * has not gone through the frontend-foundations skill. A change that touches
 * the repository's front-end paths must carry a decisions file
 * (`frontend.foundations.json`), an answered questionsNotAsked list, every
 * foundation F0-F29 decided, and a sealed evidence file from a passing
 * `omp-kit frontend check` whose build and criteria digests match the bytes at
 * the revision being judged. Land and the pipeline's verify station bind the
 * candidate's build digest exactly; a public or client surface also needs an
 * owner approval naming the exact digests. Break-glass exists only for a
 * Joshua decision id recorded on the bead (`Frontend-Gate-Break-Glass: J-...`).
 *
 * The digest algorithm here follows `skills/frontend-foundations/scripts/check.mjs`
 * exactly: sha256 over each file as `path + "\0" + byteLength + "\0" + bytes + "\0"`,
 * files sorted by path. The test suite cross-checks it against the real checker.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const FRONTEND_GATE_CODE = "frontend-gate";
export const FRONTEND_LAND_CODE = "LAND_FRONTEND_GATE";
export const FRONTEND_VERIFY_CODE = "BLOCKED:verify-frontend-gate";
export const FRONTEND_CONFIG_PATH = ".omp/frontend.toml";
export const FRONTEND_FOUNDATIONS_PATH = "frontend.foundations.json";
export const FRONTEND_EVIDENCE_PATH = "frontend.evidence.json";
export const FRONTEND_APPROVAL_PATH = "frontend.approval.json";
export const FRONTEND_BREAK_GLASS_MARKER = "Frontend-Gate-Break-Glass:";
export const FRONTEND_OPENING_SENTENCE =
	"Every front end in every kit project goes through this skill; the conveyor and land refuse it otherwise.";

/** The skill's own default front-end paths: any front-end source file, plus served site/web roots and app pages. */
export const DEFAULT_FRONTEND_GLOBS: readonly string[] = Object.freeze([
	"**/*.html",
	"**/*.css",
	"**/*.scss",
	"**/*.tsx",
	"**/*.jsx",
	"**/*.vue",
	"**/*.svelte",
	"**/*.astro",
	"site/**",
	"web/**",
	"app/**/page.*",
]);

/** F0-F29: the skill's canonical inventory (`skills/frontend-foundations/references/foundations.md`). */
const FRONTEND_IDS: readonly string[] = Object.freeze(Array.from({ length: 30 }, (_, index) => `F${String(index)}`));

export type FrontendSurface = "private" | "public" | "client";

export interface FrontendGateConfig {
	globs: readonly string[];
	surface: FrontendSurface;
	/** Where the globs came from: the repo's config path, or "defaults". Named in every refusal. */
	source: string;
}

/** Files are read and listed whole, byte-exact: the build digest must equal the checker's, never a re-encoding. */
export interface FrontendTree {
	read(path: string): Promise<Buffer | null>;
	/** Every regular file under a directory prefix (paths relative to the prefix), or null when it cannot be listed exactly. */
	list(prefix: string): Promise<{ path: string; bytes: Buffer }[] | null>;
}

export interface FrontendSnapshot {
	config: FrontendGateConfig;
	foundations: Buffer | null;
	evidence: Buffer | null;
	approval: Buffer | null;
	buildDir: string | null;
	buildFiles: { path: string; bytes: Buffer }[] | null;
}

export interface FrontendRefusal {
	ok: false;
	code: string;
	/** The skill step that is missing: "story", "questions", a foundation id (F0-F29), "evidence", "build", "approval". */
	step: string;
	detail: string;
	remediation: string;
	touched: string[];
}

export type FrontendVerdict =
	| {
		ok: true;
		applies: boolean;
		touched: string[];
		breakGlass: string | null;
		buildDigest: string | null;
		criteriaDigest: string | null;
	}
	| FrontendRefusal;

function sha256Bytes(bytes: Buffer): string {
	return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** The checker's build digest: sorted relative paths, `path\0size\0bytes\0` each. */
export function digestFrontendBuild(files: readonly { path: string; bytes: Buffer }[]): string {
	const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const hash = createHash("sha256");
	for (const file of sorted) {
		hash.update(`${file.path}\0${String(file.bytes.length)}\0`);
		hash.update(file.bytes);
		hash.update("\0");
	}
	return `sha256:${hash.digest("hex")}`;
}

export { sha256Bytes as frontendCriteriaDigest };

const JOSHUA_DECISION = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;

/** A break-glass decision id, only from a marker line: `Frontend-Gate-Break-Glass: J-YYYY-MM-DD-NN`. */
export function frontendBreakGlassId(text: string): string | null {
	for (const line of text.split("\n")) {
		const match = line.trim().match(/^Frontend-Gate-Break-Glass:\s*(\S+)$/);
		if (match !== null && JOSHUA_DECISION.test(match[1] as string)) return match[1] as string;
	}
	return null;
}

/** Every break-glass marker found anywhere in a bead record's string values (description, comments, labels). */
export function frontendBreakGlassIdsInRecord(value: unknown): string[] {
	const ids: string[] = [];
	const add = (id: string | null): void => {
		if (id !== null && !ids.includes(id)) ids.push(id);
	};
	const visit = (entry: unknown): void => {
		if (typeof entry === "string") {
			const id = frontendBreakGlassId(entry);
			if (id !== null) { add(id); return; }
			if (entry.includes(FRONTEND_BREAK_GLASS_MARKER)) add(frontendBreakGlassId(entry.replace(/\\n/g, "\n")));
			return;
		}
		if (Array.isArray(entry)) {
			for (const item of entry) visit(item);
			return;
		}
		if (entry !== null && typeof entry === "object") {
			for (const item of Object.values(entry as Record<string, unknown>)) visit(item);
		}
	};
	visit(value);
	return ids;
}

/** The first break-glass marker found anywhere in a bead record's string values (description, comments, labels). */
export function frontendBreakGlassInRecord(value: unknown): string | null {
	return frontendBreakGlassIdsInRecord(value)[0] ?? null;
}

function unquote(raw: string): string {
	const text = raw.trim();
	if ((text.startsWith("\"") && text.endsWith("\"")) || (text.startsWith("'") && text.endsWith("'"))) return text.slice(1, -1);
	return text;
}

/** The small TOML subset `.omp/frontend.toml` uses: `globs = ["..."]` and `surface = "private|public|client"`. */
export function parseFrontendToml(text: string): { globs: string[] | null; surface: FrontendSurface | null } {
	let globs: string[] | null = null;
	let surface: FrontendSurface | null = null;
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
		if (match === null) continue;
		const key = match[1] as string;
		const value = (match[2] as string).trim();
		if (key === "globs") {
			const array = value.match(/^\[([\s\S]*)\]$/);
			if (array !== null) {
				const entries = [...(array[1] as string).matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? "").filter((g) => g.length > 0);
				globs = entries;
			} else if (value.startsWith("\"") || value.startsWith("'")) {
				globs = [unquote(value)];
			}
		} else if (key === "surface") {
			const parsed = unquote(value);
			if (parsed === "private" || parsed === "public" || parsed === "client") surface = parsed;
		}
	}
	return { globs, surface };
}

function matchSegment(pattern: string, segment: string): boolean {
	// `*` matches within a segment, `?` one character; nothing else is special in a front-end path.
	const toRegExp = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
	return new RegExp(`^${toRegExp}$`).test(segment);
}

function matchSegments(pattern: string[], path: string[]): boolean {
	if (pattern.length === 0) return path.length === 0;
	const head = pattern[0] as string;
	if (head === "**") {
		for (let i = 0; i <= path.length; i += 1) if (matchSegments(pattern.slice(1), path.slice(i))) return true;
		return false;
	}
	if (path.length === 0) return false;
	return matchSegment(head, path[0] as string) && matchSegments(pattern.slice(1), path.slice(1));
}

export function isFrontendPath(path: string, globs: readonly string[]): boolean {
	const clean = path.replace(/^\.\//, "");
	const segments = clean.split("/").filter((s) => s.length > 0);
	return globs.some((glob) => matchSegments(glob.split("/").filter((s) => s.length > 0), segments));
}

/** The front-end paths among `paths`, in declaration order. */
export function frontendPaths(paths: readonly string[], globs: readonly string[]): string[] {
	return paths.filter((path) => isFrontendPath(path, globs));
}

/** The glob(s) that make `path` a front-end path, so a refusal names the exact rule it fired. */
export function matchingFrontendGlobs(path: string, globs: readonly string[]): string[] {
	const segments = path.replace(/^\.\//, "").split("/").filter((s) => s.length > 0);
	return globs.filter((glob) => matchSegments(glob.split("/").filter((s) => s.length > 0), segments));
}

/** A byte-exact reader over a materialized tree (a checkout or a worktree). */
export function dirTree(root: string): FrontendTree {
	const read = (path: string): Promise<Buffer | null> => {
		try {
			return Promise.resolve(readFileSync(resolve(root, path)));
		} catch {
			return Promise.resolve(null);
		}
	};
	return {
		read,
		list: (prefix) => {
			const files: { path: string; bytes: Buffer }[] = [];
			const base = resolve(root, prefix);
			let failed = false;
			const walk = (dir: string): void => {
				let entries;
				try {
					entries = readdirSync(dir, { withFileTypes: true });
				} catch {
					failed = true;
					return;
				}
				for (const entry of entries) {
					const full = join(dir, entry.name);
					if (entry.isDirectory()) walk(full);
					else if (entry.isFile()) {
						try {
							files.push({ path: full.slice(base.length + 1).split("\\").join("/"), bytes: readFileSync(full) });
						} catch {
							failed = true;
						}
					} else failed = true; // symlink or special file: fail closed, exactly as the checker does
				}
			};
			try {
				if (!statSync(base).isDirectory()) return Promise.resolve(null);
			} catch {
				return Promise.resolve(null);
			}
			walk(base);
			return Promise.resolve(failed ? null : files);
		},
	};
}

/** A relative, in-tree build directory name, or null for an unusable one (absolute or escaping). */
export function normalizeBuildDir(buildDir: string | null): string | null {
	if (buildDir === null) return null;
	const clean = buildDir.replace(/^\.\//, "").replace(/\/+$/, "");
	if (clean.length === 0 || clean.startsWith("/") || clean.split("/").some((s) => s === "..")) return null;
	return clean;
}

function parseInts(bytes: Buffer | null): unknown {
	if (bytes === null) return null;
	try {
		return JSON.parse(bytes.toString("utf8"));
	} catch {
		return undefined;
	}
}

export async function snapshotFrontend(tree: FrontendTree): Promise<FrontendSnapshot> {
	const configBytes = await tree.read(FRONTEND_CONFIG_PATH);
	const parsed = configBytes === null ? { globs: null, surface: null } : parseFrontendToml(configBytes.toString("utf8"));
	const config: FrontendGateConfig = {
		globs: parsed.globs === null || parsed.globs.length === 0 ? DEFAULT_FRONTEND_GLOBS : parsed.globs,
		surface: parsed.surface ?? "private",
		source: configBytes === null ? "defaults" : FRONTEND_CONFIG_PATH,
	};
	const foundations = await tree.read(FRONTEND_FOUNDATIONS_PATH);
	const doc = parseInts(foundations);
	const buildDir = doc !== null && typeof doc === "object" && !Array.isArray(doc) && typeof (doc as Record<string, unknown>)["buildDir"] === "string"
		? normalizeBuildDir((doc as Record<string, unknown>)["buildDir"] as string)
		: null;
	const buildFiles = buildDir === null ? null : await tree.list(buildDir);
	return { config, foundations, evidence: await tree.read(FRONTEND_EVIDENCE_PATH), approval: await tree.read(FRONTEND_APPROVAL_PATH), buildDir, buildFiles };
}

interface FoundationDoc {
	foundations?: Record<string, { choice?: unknown; judge?: unknown; verifier?: unknown }>;
	questionsNotAsked?: unknown;
}

export interface FrontendAssessOptions {
	/** The refusal code this caller publishes (`frontend-gate` at admission, `LAND_FRONTEND_GATE` at land). */
	code: string;
	/** The revision label used in refusal text ("the parent abc1234", "candidate abc1234"). */
	where: string;
	/** A break-glass decision id recorded on the bead; only a Joshua decision id bypasses the gate. */
	breakGlassDecision?: string | null;
	/** Require owner approval of the exact digests even with no judge item (a public or client surface). */
	requireApproval?: boolean;
}

const SKILL = "the frontend-foundations skill";
const CHECK = "`omp-kit frontend check --write-evidence`";

function refusal(options: FrontendAssessOptions, snapshot: FrontendSnapshot, touched: string[], step: string, detail: string, remediation: string): FrontendRefusal {
	const named = touched.map((path) => `${path} [${matchingFrontendGlobs(path, snapshot.config.globs).join(",")}]`).join(", ");
	return {
		ok: false,
		code: options.code,
		step,
		detail: `front-end paths ${named} are in this change (globs from ${snapshot.config.source}), and ${options.where} has not completed ${SKILL}: ${detail}`,
		remediation,
		touched,
	};
}

function approvalProblem(snapshot: FrontendSnapshot, buildDigest: string, criteriaDigest: string): string | null {
	if (snapshot.approval === null) return "owner approval (frontend.approval.json) is absent";
	const approval = parseInts(snapshot.approval);
	if (approval === null || typeof approval !== "object" || Array.isArray(approval)) return "owner approval (frontend.approval.json) is not an object";
	const record = approval as Record<string, unknown>;
	if (record["decision"] !== "approve") return "owner approval does not record decision approve";
	const approver = typeof record["approver"] === "string" ? record["approver"].trim() : "";
	if (approver.length === 0) return "owner approval names no approver";
	if (record["buildDigest"] !== buildDigest) return `owner approval names build ${String(record["buildDigest"]).slice(0, 19)}, not the candidate's ${buildDigest.slice(0, 19)}`;
	if (record["criteriaDigest"] !== criteriaDigest) return `owner approval names criteria ${String(record["criteriaDigest"]).slice(0, 19)}, not the candidate's ${criteriaDigest.slice(0, 19)}`;
	return null;
}

/**
 * Judge the front end against the skill's decisions and its sealed check
 * evidence. Admission and land differ only in the surface rule: a public or
 * client surface needs the owner's approval of the exact digests even when no
 * foundation is a judgment call.
 */
export async function assessFrontend(snapshot: FrontendSnapshot, paths: readonly string[], options: FrontendAssessOptions): Promise<FrontendVerdict> {
	const touched = frontendPaths(paths, snapshot.config.globs);
	if (touched.length === 0) return { ok: true, applies: false, touched, breakGlass: null, buildDigest: null, criteriaDigest: null };
	const init = "Run `node skills/frontend-foundations/scripts/init.mjs` to write frontend.foundations.json, then answer every foundation and questionsNotAsked.";
	if (options.breakGlassDecision !== undefined && options.breakGlassDecision !== null) {
		// The gate's one bypass: a Joshua decision id, recorded on the bead by the marker line, says ship anyway.
		return { ok: true, applies: true, touched, breakGlass: options.breakGlassDecision, buildDigest: null, criteriaDigest: null };
	}
	if (snapshot.foundations === null) {
		return refusal(options, snapshot, touched, "story",
			"missing step story: frontend.foundations.json is absent; pick the owner's reference picture and decide all 30 foundations first",
			`${init} Commit the decisions file and the sealed evidence at the parent before a front-end change is admitted.`);
	}
	const doc = parseInts(snapshot.foundations);
	if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
		return refusal(options, snapshot, touched, "story", "missing step story: frontend.foundations.json is not a JSON object", init);
	}
	const decisions = doc as FoundationDoc;
	const asked = decisions.questionsNotAsked;
	if (!Array.isArray(asked) || asked.length === 0) {
		return refusal(options, snapshot, touched, "questions",
			"missing step questions: questionsNotAsked is missing or empty, so the owner's questions the 30 do not ask were never answered",
			"List what the owner would ask that F0-F29 do not, each with its answer (`references/foundations.md`: Questions we are not asking), and write them into questionsNotAsked.");
	}
	for (let index = 0; index < asked.length; index += 1) {
		const entry = asked[index];
		const question = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>)["question"] : undefined;
		const answer = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>)["answer"] : undefined;
		if (typeof question !== "string" || question.trim().length === 0 || typeof answer !== "string" || answer.trim().length === 0) {
			return refusal(options, snapshot, touched, "questions", `missing step questions: questionsNotAsked[${String(index)}] is unanswered`, "Each questionsNotAsked entry needs a question and a decision, 'not relevant: <reason>' or 'open: <what settles it>'.");
		}
	}
	const foundationMap = (decisions.foundations ?? {}) as Record<string, { choice?: unknown; judge?: unknown; verifier?: unknown }>;
	for (const id of FRONTEND_IDS) {
		const foundation = foundationMap[id];
		if (foundation === undefined || foundation === null || typeof foundation !== "object") {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: no decision in frontend.foundations.json`, init);
		}
		const choice = foundation.choice;
		const decided = choice === "default" || (typeof choice === "string" && choice.startsWith("override:") && choice.slice("override:".length).trim().length > 0);
		if (!decided) {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: undecided (choice must be "default" or "override: <value>")`, "Decide every foundation before ship; a default is a decision only when it is recorded.");
		}
	}
	const criteriaDigest = sha256Bytes(snapshot.foundations);
	if (snapshot.evidence === null) {
		return refusal(options, snapshot, touched, "evidence",
			`missing step evidence: a passing \`omp-kit frontend check\` at ${options.where} left no sealed frontend.evidence.json`,
			`Implement each verifier, run ${CHECK} at this revision and commit frontend.evidence.json beside the decisions file.`);
	}
	const evidence = parseInts(snapshot.evidence);
	if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) {
		return refusal(options, snapshot, touched, "evidence", "missing step evidence: frontend.evidence.json is not a JSON object", `Re-run ${CHECK}.`);
	}
	const sealed = evidence as Record<string, unknown>;
	const results = sealed["results"];
	if (sealed["version"] !== 1 || results === null || typeof results !== "object" || Array.isArray(results)) {
		return refusal(options, snapshot, touched, "evidence", "missing step evidence: the sealed results are malformed", `Re-run ${CHECK}.`);
	}
	if (snapshot.buildDir === null || snapshot.buildFiles === null || snapshot.buildFiles.length === 0) {
		return refusal(options, snapshot, touched, "build",
			`missing step build: the decisions file's build directory (${snapshot.buildDir ?? "unnamed"}) is empty or not committed, so no served build can be bound`,
			"Commit the served build directory the decisions file names (buildDir), or name one that is committed.");
	}
	const buildDigest = digestFrontendBuild(snapshot.buildFiles);
	if (sealed["buildDigest"] !== buildDigest) {
		return refusal(options, snapshot, touched, "build",
			`missing step build: the sealed evidence binds build ${String(sealed["buildDigest"]).slice(0, 19)}, but the candidate's build hashes to ${buildDigest.slice(0, 19)}`,
			`Re-run ${CHECK} after the build changes and commit the fresh evidence.`);
	}
	if (sealed["criteriaDigest"] !== criteriaDigest) {
		return refusal(options, snapshot, touched, "evidence",
			`missing step evidence: the sealed evidence binds criteria ${String(sealed["criteriaDigest"]).slice(0, 19)}, but the decisions file hashes to ${criteriaDigest.slice(0, 19)}`,
			`Re-run ${CHECK} after editing frontend.foundations.json and commit the fresh evidence.`);
	}
	const sealedResults = results as Record<string, { kind?: unknown; status?: unknown; exit?: unknown; refusal?: unknown; timedOut?: unknown }>;
	let judges = 0;
	for (const id of FRONTEND_IDS) {
		const result = sealedResults[id];
		if (result === undefined || result === null || typeof result !== "object") {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: the sealed evidence carries no result for it`, `Re-run ${CHECK}.`);
		}
		if (result.kind === "judge") {
			judges += 1;
			if (typeof result.status === "string" && result.status.toUpperCase() === "PASS") {
				return refusal(options, snapshot, touched, id, `missing step foundation ${id}: the evidence claims PASS for a judgment item, which no run can prove`, `Re-run ${CHECK}; a judge item stays NEEDS_JUDGE until the owner approves the exact digests.`);
			}
			continue;
		}
		if (result.kind !== "verifier") {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: the sealed result is neither a verifier run nor a judge note`, `Re-run ${CHECK}.`);
		}
		if (result.exit !== 0 || result.refusal !== undefined || result.timedOut === true) {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: its verifier did not pass in the sealed run (exit ${String(result.exit)})`, `Fix the verifier for ${id}, then re-run ${CHECK}.`);
		}
	}
	if (judges > 0 || options.requireApproval === true) {
		const problem = approvalProblem(snapshot, buildDigest, criteriaDigest);
		if (problem !== null) {
			return refusal(options, snapshot, touched, "approval",
				`missing step approval: ${problem}${judges > 0 ? ` (${String(judges)} judgment item(s) need the owner)` : " (a public or client surface needs the owner)"}`,
				"Have the owner record decision approve with the exact buildDigest and criteriaDigest in frontend.approval.json, and commit it.");
		}
	}
	return { ok: true, applies: true, touched, breakGlass: null, buildDigest, criteriaDigest };
}

/** Admission: the parent must already carry the decisions and the sealed check. */
export async function assessFrontendAdmission(snapshot: FrontendSnapshot, paths: readonly string[], options: Omit<FrontendAssessOptions, "code"> & { code?: string }): Promise<FrontendVerdict> {
	return assessFrontend(snapshot, paths, { code: options.code ?? FRONTEND_GATE_CODE, ...options });
}

/** Land: the same gate bound to the candidate, and a public or client surface needs the owner's approval of its exact digests. */
export async function assessFrontendLand(snapshot: FrontendSnapshot, paths: readonly string[], options: Omit<FrontendAssessOptions, "code"> & { code?: string }): Promise<FrontendVerdict> {
	return assessFrontend(snapshot, paths, {
		...options,
		code: options.code ?? FRONTEND_LAND_CODE,
		requireApproval: options.requireApproval === true || snapshot.config.surface !== "private",
	});
}
