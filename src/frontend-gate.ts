/** FRONTENDGATE1 (ompkit-ljtuu6): shared predicate refusing a front end that skipped frontend-foundations
 *  (story, questionsNotAsked, F0-F29, sealed build/criteria digest, owner approval, bead-recorded break-glass). */
import { createHash } from "node:crypto";
import { createFrontendBuildHasher } from "../skills/frontend-foundations/scripts/check.mjs";
import { changedPaths, commitBeads, dirTree, frontendPaths, gitFrontendTree, groupFrontendRecords, loadFrontendRecord, matchingFrontendGlobs, overlayWorktreeTree, parseFrontendToml, showBeadRecord } from "./frontend-gate-tree.ts";
export { frontendPaths, isFrontendPath, matchingFrontendGlobs, normalizeBuildDir, parseFrontendToml } from "./frontend-gate-tree.ts";
import { appendPipelineEvent, type PipelineEventLedger } from "./pipeline-event-times.ts";

export { dirTree };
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

/** The skill's default front-end paths: any front-end source file, plus served roots and app pages. */
export const DEFAULT_FRONTEND_GLOBS: readonly string[] = Object.freeze([
	"**/*.html", "**/*.css", "**/*.scss", "**/*.tsx", "**/*.jsx", "**/*.vue", "**/*.svelte", "**/*.astro",
	"site/**", "web/**", "app/**/page.*",
]);
const FRONTEND_IDS: readonly string[] = Object.freeze(Array.from({ length: 30 }, (_, index) => `F${String(index)}`));
export type FrontendSurface = "private" | "public" | "client";

export interface FrontendGateConfig { globs: readonly string[]; surface: FrontendSurface; surfaceError?: string | null; source: string }

export interface FrontendTree {
	read(path: string): Promise<Buffer | null>;
	list(prefix: string): Promise<{ path: string; bytes: Buffer }[] | null>;
}

export interface FrontendSnapshot {
	config: FrontendGateConfig;
	foundations: Buffer | null; evidence: Buffer | null; approval: Buffer | null;
	buildDir: string | null; buildFiles: { path: string; bytes: Buffer }[] | null;
	tree?: FrontendTree; recordDir?: string;
}

export interface FrontendRefusal { ok: false; code: string; step: string; detail: string; remediation: string; touched: string[] }

export type FrontendVerdict =
	| { ok: true; applies: boolean; touched: string[]; breakGlass: string | null; buildDigest: string | null; criteriaDigest: string | null }
	| FrontendRefusal;
type FrontendPass = Extract<FrontendVerdict, { ok: true }>;

export interface FrontendGateRecord { where: string; touched: string[]; buildDigest: string | null; breakGlass: string | null; detail: string; at: string }

/** The ledger fields the pipeline wrappers read and update. */
export interface FrontendGateLedger extends PipelineEventLedger { bead: string; repo: string; parent: string; paths: string[]; frontendGate?: FrontendGateRecord }

function sha256Bytes(bytes: Buffer): string {
	return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** The checker's build digest: sorted relative paths, `path\0size\0bytes\0` each. */
export function digestFrontendBuild(files: readonly { path: string; bytes: Buffer }[]): string {
	const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const hash = createFrontendBuildHasher();
	for (const file of sorted) hash.add(file.path, file.bytes);
	return hash.digest();
}
export { sha256Bytes as frontendCriteriaDigest };

const JOSHUA_DECISION = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;

export function frontendBreakGlassId(text: string): string | null {
	for (const line of text.split("\n")) {
		const match = line.trim().match(/^Frontend-Gate-Break-Glass:\s*(\S+)$/);
		if (match !== null && JOSHUA_DECISION.test(match[1] as string)) return match[1] as string;
	}
	return null;
}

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
		if (Array.isArray(entry)) { for (const item of entry) visit(item); return; }
		if (entry !== null && typeof entry === "object") for (const item of Object.values(entry as Record<string, unknown>)) visit(item);
	};
	visit(value);
	return ids;
}

export function frontendBreakGlassInRecord(value: unknown): string | null {
	return frontendBreakGlassIdsInRecord(value)[0] ?? null;
}

function parseInts(bytes: Buffer | null): unknown {
	if (bytes === null) return null;
	try {
		return JSON.parse(bytes.toString("utf8"));
	} catch {
		return undefined;
	}
}

async function frontendConfig(tree: FrontendTree): Promise<FrontendGateConfig> {
	const configBytes = await tree.read(FRONTEND_CONFIG_PATH);
	const parsed = configBytes === null ? { globs: null, surface: null, surfaceError: null } : parseFrontendToml(configBytes.toString("utf8"));
	return {
		globs: parsed.globs === null || parsed.globs.length === 0 ? DEFAULT_FRONTEND_GLOBS : parsed.globs,
		surface: parsed.surface ?? "private",
		surfaceError: parsed.surfaceError,
		source: configBytes === null ? "defaults" : FRONTEND_CONFIG_PATH,
	};
}

async function recordSnapshot(tree: FrontendTree, config: FrontendGateConfig, recordDir: string): Promise<FrontendSnapshot> {
	return { config, ...(await loadFrontendRecord(tree, recordDir)), tree, recordDir };
}

export async function snapshotFrontend(tree: FrontendTree): Promise<FrontendSnapshot> {
	return recordSnapshot(tree, await frontendConfig(tree), "");
}

interface FoundationDoc {
	story?: unknown;
	foundations?: Record<string, { choice?: unknown }>;
	questionsNotAsked?: unknown;
}

export interface FrontendAssessOptions {
	code: string;
	where: string;
	breakGlassDecision?: string | null;
	requireApproval?: boolean;
}

const SKILL = "the frontend-foundations skill";
const CHECK = "`omp-kit frontend check --write-evidence`";

function recordFile(snapshot: FrontendSnapshot, name: string): string {
	return snapshot.recordDir !== undefined && snapshot.recordDir.length > 0 ? `${snapshot.recordDir}/${name}` : name;
}

function refusal(options: FrontendAssessOptions, snapshot: FrontendSnapshot, touched: string[], step: string, detail: string, remediation: string): FrontendRefusal {
	const named = touched.map((path) => `${path} [${matchingFrontendGlobs(path, snapshot.config.globs).join(",")}]`).join(", ");
	const declared = snapshot.config.globs.join(", ");
	return {
		ok: false, code: options.code, step,
		detail: `front-end paths ${named} are in this change (globs from ${snapshot.config.source}: ${declared}), and ${options.where} has not completed ${SKILL}: ${detail}`,
		remediation, touched,
	};
}

function approvalProblem(snapshot: FrontendSnapshot, buildDigest: string, criteriaDigest: string): string | null {
	const approvalFile = recordFile(snapshot, FRONTEND_APPROVAL_PATH);
	if (snapshot.approval === null) return `owner approval (${approvalFile}) is absent`;
	const approval = parseInts(snapshot.approval);
	if (approval === null || typeof approval !== "object" || Array.isArray(approval)) return `owner approval (${approvalFile}) is not an object`;
	const record = approval as Record<string, unknown>;
	if (record["decision"] !== "approve") return "owner approval does not record decision approve";
	const approver = typeof record["approver"] === "string" ? record["approver"].trim() : "";
	if (approver.length === 0) return "owner approval names no approver";
	if (record["buildDigest"] !== buildDigest) return `owner approval names build ${String(record["buildDigest"]).slice(0, 19)}, not the candidate's ${buildDigest.slice(0, 19)}`;
	if (record["criteriaDigest"] !== criteriaDigest) return `owner approval names criteria ${String(record["criteriaDigest"]).slice(0, 19)}, not the candidate's ${criteriaDigest.slice(0, 19)}`;
	return null;
}

/** The STORYFIRST1 story block: one thesis and 3-7 beats, each carrying all five fields (Q13). */
function storyProblem(doc: FoundationDoc): string | null {
	const story = doc.story;
	if (story === null || story === undefined || typeof story !== "object" || Array.isArray(story)) {
		return "story block is missing: write one thesis and 3-7 beats (finding, evidence, turningPoint, cost, visual) before any foundation (references/foundations.md: Q13)";
	}
	const spine = story as Record<string, unknown>;
	if (typeof spine.thesis !== "string" || spine.thesis.trim().length === 0) return "story.thesis is missing or blank (references/foundations.md: Q13)";
	const beats = Array.isArray(spine.beats) ? spine.beats : [];
	if (beats.length < 3 || beats.length > 7) return `story.beats needs 3-7 ordered beats (has ${String(beats.length)}) (references/foundations.md: Q13)`;
	for (let index = 0; index < beats.length; index += 1) {
		const beat = beats[index];
		for (const field of ["finding", "evidence", "turningPoint", "cost", "visual"]) {
			const value = beat !== null && typeof beat === "object" ? (beat as Record<string, unknown>)[field] : undefined;
			if (typeof value !== "string" || value.trim().length === 0) return `story.beats[${String(index)}].${field} is missing or blank (references/foundations.md: Q13)`;
		}
	}
	return null;
}

/**
 * Judge the front end against the skill's decisions and its sealed check evidence.
 * Admission and land differ only in the surface rule: a public or client surface
 * needs owner approval of the exact digests even when no foundation is judgment.
 */
async function assessFrontendRecord(snapshot: FrontendSnapshot, paths: readonly string[], options: FrontendAssessOptions): Promise<FrontendVerdict> {
	const touched = frontendPaths(paths, snapshot.config.globs);
	if (touched.length === 0) return { ok: true, applies: false, touched, breakGlass: null, buildDigest: null, criteriaDigest: null };
	const foundationsFile = recordFile(snapshot, FRONTEND_FOUNDATIONS_PATH);
	const evidenceFile = recordFile(snapshot, FRONTEND_EVIDENCE_PATH);
	const approvalFile = recordFile(snapshot, FRONTEND_APPROVAL_PATH);
	const init = `Run \`node skills/frontend-foundations/scripts/init.mjs\` to write ${foundationsFile}, then answer the story, every foundation and questionsNotAsked.`;
	if (options.breakGlassDecision !== undefined && options.breakGlassDecision !== null) {
		return { ok: true, applies: true, touched, breakGlass: options.breakGlassDecision, buildDigest: null, criteriaDigest: null };
	}
	if (snapshot.config.surfaceError !== undefined && snapshot.config.surfaceError !== null) {
		return refusal(options, snapshot, touched, "config", `missing step config: ${snapshot.config.surfaceError}`,
			"Fix .omp/frontend.toml surface to private, public or client and commit it; an unknown surface is refused, never treated as private.");
	}
	if (snapshot.foundations === null) {
		return refusal(options, snapshot, touched, "story",
			`missing step story: ${foundationsFile} is absent; pick the owner's reference picture, write the story block and decide all 30 foundations first`,
			`${init} Commit the decisions file and the sealed evidence at the parent before a front-end change is admitted.`);
	}
	const parsed = parseInts(snapshot.foundations);
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		return refusal(options, snapshot, touched, "story", `missing step story: ${foundationsFile} is not a JSON object`, init);
	}
	const decisions = parsed as FoundationDoc;
	const story = storyProblem(decisions);
	if (story !== null) {
		return refusal(options, snapshot, touched, "story", `missing step story: ${story}`,
			`Write the page's story under \`story\` in ${foundationsFile} (one thesis and 3-7 beats, each with finding, evidence, turningPoint, cost and visual) and re-run the check.`);
	}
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
			return refusal(options, snapshot, touched, "questions", `missing step questions: questionsNotAsked[${String(index)}] is unanswered`,
				"Each questionsNotAsked entry needs a question and a decision, 'not relevant: <reason>' or 'open: <what settles it>'.");
		}
	}
	const foundationMap = (decisions.foundations ?? {}) as Record<string, { choice?: unknown }>;
	for (const id of FRONTEND_IDS) {
		const foundation = foundationMap[id];
		if (foundation === undefined || foundation === null || typeof foundation !== "object") {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: no decision in ${foundationsFile}`, init);
		}
		const choice = foundation.choice;
		const decided = choice === "default" || (typeof choice === "string" && choice.startsWith("override:") && choice.slice("override:".length).trim().length > 0);
		if (!decided) {
			return refusal(options, snapshot, touched, id, `missing step foundation ${id}: undecided (choice must be "default" or "override: <value>")`,
				"Decide every foundation before ship; a default is a decision only when it is recorded.");
		}
	}
	const criteriaDigest = sha256Bytes(snapshot.foundations);
	if (snapshot.evidence === null) {
		return refusal(options, snapshot, touched, "evidence",
			`missing step evidence: a passing \`omp-kit frontend check\` at ${options.where} left no sealed ${evidenceFile}`,
			`Implement each verifier, run ${CHECK} at this revision and commit ${evidenceFile} beside the decisions file.`);
	}
	const evidence = parseInts(snapshot.evidence);
	if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) {
		return refusal(options, snapshot, touched, "evidence", `missing step evidence: ${evidenceFile} is not a JSON object`, `Re-run ${CHECK}.`);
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
			`Re-run ${CHECK} after editing ${foundationsFile} and commit the fresh evidence.`);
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
				return refusal(options, snapshot, touched, id, `missing step foundation ${id}: the evidence claims PASS for a judgment item, which no run can prove`,
					`Re-run ${CHECK}; a judge item stays NEEDS_JUDGE until the owner approves the exact digests.`);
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
				`Have the owner record decision approve with the exact buildDigest and criteriaDigest in ${approvalFile}, and commit it.`);
		}
	}
	return { ok: true, applies: true, touched, breakGlass: null, buildDigest, criteriaDigest };
}

/** Resolve changed front-end paths to their own record; a single root record keeps the legacy path. */
function combinedFrontendDigest(entries: readonly string[]): string {
	return sha256Bytes(Buffer.from(`${[...entries].sort().join("\n")}\n`, "utf8"));
}

export async function assessFrontend(snapshot: FrontendSnapshot, paths: readonly string[], options: FrontendAssessOptions): Promise<FrontendVerdict> {
	const touched = frontendPaths(paths, snapshot.config.globs);
	if (touched.length === 0) return { ok: true, applies: false, touched, breakGlass: null, buildDigest: null, criteriaDigest: null };
	if (options.breakGlassDecision !== undefined && options.breakGlassDecision !== null) {
		return { ok: true, applies: true, touched, breakGlass: options.breakGlassDecision, buildDigest: null, criteriaDigest: null };
	}
	if (snapshot.tree === undefined) return assessFrontendRecord(snapshot, touched, options);
	const groups = await groupFrontendRecords(snapshot.tree, touched);
	const missing = groups.find((group) => !group.present);
	if (missing !== undefined) {
		const virtual: FrontendSnapshot = { ...snapshot, foundations: null, evidence: null, approval: null, buildDir: null, buildFiles: null, recordDir: missing.dir };
		const own = recordFile(virtual, FRONTEND_FOUNDATIONS_PATH);
		return refusal(options, virtual, missing.paths, "story",
			`missing step story: own front-end record ${own} is absent for this front end; pick the owner's reference picture, write the story block and decide all 30 foundations first`,
			`Run \`node skills/frontend-foundations/scripts/init.mjs\` in ${missing.dir.length === 0 ? "the repo root" : missing.dir} to write ${own}, then answer the story, every foundation and questionsNotAsked; commit it and the sealed evidence beside it.`);
	}
	const verdicts: { dir: string; verdict: FrontendPass }[] = [];
	for (const group of groups) {
		const record = group.dir === "" && snapshot.recordDir === "" ? snapshot : await recordSnapshot(snapshot.tree, snapshot.config, group.dir);
		const verdict = await assessFrontendRecord(record, group.paths, options);
		if (!verdict.ok) return verdict;
		verdicts.push({ dir: group.dir, verdict });
	}
	const [only] = verdicts;
	if (only !== undefined && verdicts.length === 1) return { ...only.verdict, touched };
	return { ok: true, applies: true, touched, breakGlass: null,
		buildDigest: combinedFrontendDigest(verdicts.map(({ dir, verdict }) => `${dir}:${verdict.buildDigest ?? ""}`)),
		criteriaDigest: combinedFrontendDigest(verdicts.map(({ dir, verdict }) => `${dir}:${verdict.criteriaDigest ?? ""}`)) };
}

export async function assessFrontendAdmission(snapshot: FrontendSnapshot, paths: readonly string[], options: Omit<FrontendAssessOptions, "code"> & { code?: string }): Promise<FrontendVerdict> {
	return assessFrontend(snapshot, paths, { code: options.code ?? FRONTEND_GATE_CODE, ...options });
}

/** Land: the same gate bound to the candidate; a public or client surface needs owner approval of its exact digests. */
export async function assessFrontendLand(snapshot: FrontendSnapshot, paths: readonly string[], options: Omit<FrontendAssessOptions, "code"> & { code?: string }): Promise<FrontendVerdict> {
	return assessFrontend(snapshot, paths, {
		...options, code: options.code ?? FRONTEND_LAND_CODE,
		requireApproval: options.requireApproval === true || snapshot.config.surface !== "private",
	});
}

async function recordedBreakGlassIds(repo: string, beads: readonly string[], env: Record<string, string | undefined>, timeoutS: number): Promise<string[]> {
	const ids: string[] = [];
	for (const bead of beads) {
		for (const id of frontendBreakGlassIdsInRecord(await showBeadRecord(repo, bead, env, timeoutS))) {
			if (!ids.includes(id)) ids.push(id);
		}
	}
	return ids;
}

/** Admission: refuse BLOCKED:frontend-gate before claim, reserve or spawn when the parent lacks the skill's decisions and sealed check. */
export async function frontendAdmissionGate(ledger: FrontendGateLedger, env: Record<string, string | undefined>, timeoutS: number): Promise<{ ok: true } | { ok: false; detail: string }> {
	const snapshot = await snapshotFrontend(gitFrontendTree(ledger.repo, ledger.parent, env, timeoutS));
	if (frontendPaths(ledger.paths, snapshot.config.globs).length === 0) return { ok: true };
	const verdict = await assessFrontend(snapshot, ledger.paths, {
		code: FRONTEND_GATE_CODE, where: `the parent ${ledger.parent.slice(0, 12)}`,
		breakGlassDecision: (await recordedBreakGlassIds(ledger.repo, [ledger.bead], env, timeoutS))[0] ?? null,
	});
	if (verdict.ok && !verdict.applies) return { ok: true };
	if (!verdict.ok) return { ok: false, detail: `${verdict.detail}; ${verdict.remediation}` };
	const at = new Date().toISOString(); ledger.frontendGate = {
		where: `parent ${ledger.parent.slice(0, 12)}`, touched: verdict.touched,
		buildDigest: verdict.buildDigest, breakGlass: verdict.breakGlass,
		detail: verdict.breakGlass === null ? "admission bound the sealed front-end evidence" : `admission proceeded on break-glass ${verdict.breakGlass}`,
		at,
	};
	appendPipelineEvent(ledger, verdict.breakGlass === null
		? `frontend gate (admission): ${verdict.touched.join(", ")} bound to build ${String(verdict.buildDigest)}`
		: `frontend gate (admission): ${verdict.touched.join(", ")} admitted on break-glass ${verdict.breakGlass}`, at);
	return { ok: true };
}

/** Verify: re-bind the landed candidate's build digest byte-exact before any verifier model call. */
export async function frontendVerifyGate(ledger: FrontendGateLedger, env: Record<string, string | undefined>, checkout: string, landed: string, timeoutS: number): Promise<string | null> {
	const changed = await changedPaths(ledger.repo, ledger.parent, landed, env, timeoutS);
	if (changed === null) return "the landed change's paths could not be read; the front-end gate cannot bind a build digest";
	const verdict = await assessFrontendLand(await snapshotFrontend(dirTree(checkout)), changed.length === 0 ? ledger.paths : changed, {
		code: "verify-frontend-gate", where: `the landed change ${landed.slice(0, 12)}`,
		breakGlassDecision: (await recordedBreakGlassIds(ledger.repo, [ledger.bead], env, timeoutS))[0] ?? null,
	});
	if (!verdict.ok) return `${verdict.detail}; ${verdict.remediation}`;
	if (!verdict.applies) return null;
	const at = new Date().toISOString(); ledger.frontendGate = {
		where: `verify ${landed.slice(0, 12)}`, touched: verdict.touched,
		buildDigest: verdict.buildDigest, breakGlass: verdict.breakGlass,
		detail: verdict.breakGlass === null ? "verify re-bound the sealed front-end evidence" : `verify proceeded on break-glass ${verdict.breakGlass}`,
		at,
	};
	appendPipelineEvent(ledger, verdict.breakGlass === null
		? `frontend gate (verify): ${verdict.touched.join(", ")} re-bound to build ${String(verdict.buildDigest)} at ${landed.slice(0, 12)}`
		: `frontend gate (verify): ${verdict.touched.join(", ")} verified on break-glass ${verdict.breakGlass}`, at);
	return null;
}

type LandGateRefusal = { code: string; detail: string; remediation: string };

function beadIdsInMessage(message: string, extra: string | null): string[] {
	const ids: string[] = [];
	const add = (id: string): void => {
		const clean = id.trim();
		if (clean.length > 0 && !ids.includes(clean)) ids.push(clean);
	};
	if (extra !== null) add(extra);
	for (const line of message.split("\n")) {
		const match = line.match(/^\s*Bead:\s*(\S+)\s*$/);
		if (match !== null) add(match[1] as string);
	}
	return ids;
}

async function landRefusalFor(repo: string, tree: FrontendTree, paths: readonly string[], message: string, beads: readonly string[], where: string): Promise<LandGateRefusal | null> {
	const env = process.env;
	const claimed = frontendBreakGlassId(message);
	let breakGlass: string | null = null;
	let unrecorded = "";
	if (claimed !== null) {
		const recorded = await recordedBreakGlassIds(repo, beads, env, 30);
		if (recorded.includes(claimed)) breakGlass = claimed;
		else unrecorded = `; break-glass ${claimed} in the commit message is not recorded on the bead and is not honored`;
	}
	const verdict = await assessFrontendLand(await snapshotFrontend(tree), paths, { where, breakGlassDecision: breakGlass });
	if (verdict.ok) return null;
	let missingTrailer = "";
	if (claimed === null && beads.length > 0) {
		const recorded = await recordedBreakGlassIds(repo, beads, env, 30);
		if (recorded.length > 0) missingTrailer = `; the bead records Frontend-Gate-Break-Glass: ${recorded[0]} but the commit message lacks the Frontend-Gate-Break-Glass: trailer, which is required`;
	}
	return { code: verdict.code, detail: `${verdict.detail}${unrecorded}${missingTrailer}`, remediation: verdict.remediation };
}

/** Land: one committed candidate's front end must bind its own build and criteria digests; the bead's recorded Joshua id is the one break-glass. */
export async function frontendLandRefusal(repo: string, candidate: string, paths: readonly string[], message: string): Promise<LandGateRefusal | null> {
	const env = process.env;
	return landRefusalFor(repo, gitFrontendTree(repo, candidate, env, 30), paths, message, await commitBeads(repo, candidate, env), `the candidate ${candidate.slice(0, 12)}`);
}

/** Land worktree routes (`--paths`, `--patch`, `--review`): the candidate tree is the base commit overlaid with the exact paths about to be committed. */
export async function frontendLandWorktreeRefusal(repo: string, base: string, paths: readonly string[], message: string, bead: string | null = null): Promise<LandGateRefusal | null> {
	const env = process.env;
	const tree = overlayWorktreeTree(gitFrontendTree(repo, base, env, 30), repo, paths);
	return landRefusalFor(repo, tree, paths, message, beadIdsInMessage(message, bead), "the candidate worktree");
}
