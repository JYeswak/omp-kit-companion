import { resolve } from "node:path";
import { acceptanceDigest } from "./self-replay-receipt.ts";
import { candidateBoxExistenceRefusal } from "./box-existence.ts";
import { parseBoxes } from "./verify.ts";
import { approvalCommand, ApprovalIdentityError, CHANGE_CLASSES, changeIdentity, writeApproval } from "./approval-binding.ts";
import type { ApprovalRecord, ChangeClass, ChangeIdentity } from "./approval-binding.ts";
import { run } from "./kitlib/run.ts";
import { readOnlyBrArgs } from "./kitlib/br-read.ts";

/**
 * AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49): the reviewer's own command. It records the one approval a close
 * rests on, so the record must bind exactly what the reviewer saw — the acceptance boxes as they stand and the export
 * commit under judgement — and it must never be minted by the bead's author. Every refusal here names the remediation
 * command, because the reviewer, not the closing program, is the one who has to act.
 *
 * The bead read is injected (`BeadReader`) so the trust boundary can be exercised against a fixture tracker; the
 * production reader is `br show <bead> --json` on the selected tracker, with its env honored as given.
 */

/** The two facts an approval needs from the bead: who holds it, and the raw acceptance the reviewer read. */
export interface BeadFacts { assignee: string | null; acceptance: string }

/** Reads one bead's assignee and raw acceptance text; null when the bead cannot be read. */
export type BeadReader = (bead: string, project: string, env: Record<string, string>) => Promise<BeadFacts | null>;

const BEAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GIT_SHA = /^[0-9a-f]{40,64}$/i;
const decoder = new TextDecoder();

/** AUTHORVERIFY1: the production bead reader — one `br show <bead> --json` on the named tracker. */
async function readBeadFacts(bead: string, project: string, env: Record<string, string>): Promise<BeadFacts | null> {
	// The caller-selected tracker read carries the environment's own --db binding (BRINITPIN1), so a bare `br show`
	// never inherits a database the caller did not name. `PIPELINE_BR` names the binary, so an in-test fixture
	// tracker is what runs here and a `br` resolved against an unnamed database in the cwd never does.
	//
	// BEADREADNOLOCK1: a reviewer's approval read must not sit in the DB write-lock queue for its whole deadline.
	// A bare `br show` waits on `.write.lock`; under fleet load three such reads each blocked 30 s on 2026-12-19.
	// Only the WAIT is bounded. The data source deliberately stays the tracker's own read path: this record decides
	// whether an approval binds, so it must not be answered from an exported JSONL that can lag a write. The flag
	// trails the subcommand because a fixture tracker dispatches on `$1`/`$2` and would read a leading flag as the
	// subcommand, returning nothing (that is how the front-of-command form broke the FRONTENDGATE1 control).
	const brBin = env.PIPELINE_BR && env.PIPELINE_BR.trim() !== "" ? env.PIPELINE_BR : "br";
	const dbArgs = env.BEADS_DB ? ["--db", env.BEADS_DB] : [];
	const shown = await run([brBin, ...readOnlyBrArgs(["show", bead, "--json", ...dbArgs, "--lock-timeout", "5000"])], { cwd: project, deadline_s: 60, env, max_output_bytes: 4 * 1024 * 1024 });
	if (shown.rc !== 0 || shown.timed_out || shown.killed) return null;
	let doc: unknown;
	try { doc = JSON.parse(decoder.decode(shown.stdout)); } catch { return null; }
	const row: unknown = Array.isArray(doc) ? doc[0] : doc;
	if (row === null || typeof row !== "object") return null;
	const record = row as Record<string, unknown>;
	const assignee = typeof record.assignee === "string" && record.assignee.trim() !== "" ? record.assignee.trim() : null;
	return { assignee, acceptance: typeof record.acceptance_criteria === "string" ? record.acceptance_criteria : "" };
}

/** AUTHORVERIFY1: what the reviewer asked to approve, after flag parsing but before any trust decision. */
export interface ApprovalRequest {
	bead: string;
	/** The export commit under judgement; a full object name, because the record is compared byte-for-byte later. */
	export: string;
	/** The tracker/repository the export resolves in (absolute). */
	project: string;
	actor: string;
	/** The `--approve-classes` list exactly as given, or null when the flag was absent. */
	approveClasses: readonly string[] | null;
}

/** AUTHORVERIFY1: the recorded approval, as the success envelope reports it. */
export interface ApprovalSuccess {
	bead: string;
	export: string;
	tree: string;
	patch_sha256: string;
	patch_id: string;
	acceptance_sha256: string;
	approved_classes: ChangeClass[];
	reviewer: string;
	path: string;
}

/** AUTHORVERIFY1: one refusal in the kit's own error shape. */
export interface ApprovalError { code: string; message: string; remediation: string }

export type ApprovalOutcome = { ok: true; data: ApprovalSuccess } | { ok: false; error: ApprovalError };

/** AUTHORVERIFY1: the injected edge of the trust boundary; tests replace the bead read, never the git facts. */
export interface ApprovalDeps {
	env?: Record<string, string | undefined>;
	readBead?: BeadReader;
}

/** AUTHORVERIFY1: the kit's refusal shape for this command, reused by the flag checks and by the core's outcome. */
const refused = (error: ApprovalError): ApprovalRefusal => ({ code: 2, data: { overall: "NOT_RUN" }, errors: [error], verification: "NOT_RUN" });
type ApprovalRefusal = { code: 2; data: Record<string, unknown>; errors: readonly ApprovalError[]; verification: "NOT_RUN" };

/** `test, gate` for a detected list, `no classes` for none: a refusal always names what it saw. */
const classList = (classes: readonly string[]): string => classes.length === 0 ? "no classes" : classes.join(", ");

/** AUTHORVERIFY1: split `--approve-classes test,gate`; unknown tokens are refused, never silently dropped. */
function parseClasses(raw: readonly string[]): { classes: ChangeClass[]; unknown: string[] } {
	const classes: ChangeClass[] = [];
	const unknown: string[] = [];
	for (const token of raw.map(value => value.trim().toLowerCase()).filter(value => value !== "")) {
		if ((CHANGE_CLASSES as readonly string[]).includes(token)) {
			const cls = token as ChangeClass;
			if (!classes.includes(cls)) classes.push(cls);
		} else unknown.push(token);
	}
	return { classes, unknown };
}

/**
 * AUTHORVERIFY1: record the reviewer's approval for one export, or refuse with the reason the close would fail.
 *
 * Order matters: authorship first (an author never approves their own change, whatever the diff), then whether the
 * export can be read at all, then whether the approved classes cover what the change actually touches. A record is
 * only written once every check passes, so a refusal never leaves a partial record behind.
 */
export async function recordApproval(request: ApprovalRequest, deps: ApprovalDeps = {}): Promise<ApprovalOutcome> {
	const env = { ...process.env, ...(deps.env ?? {}) } as Record<string, string>;
	const bead = request.bead.trim();
	const sha = request.export.trim();
	if (!BEAD_ID.test(bead)) {
		return { ok: false, error: { code: "APPROVAL_INPUT_REQUIRED", message: `"${request.bead}" is not a usable bead id`,
			remediation: "Pass the exact bead id as the argument: omp-kit review approve <bead> --export <sha>" } };
	}
	if (!GIT_SHA.test(sha)) {
		return { ok: false, error: { code: "APPROVAL_INPUT_REQUIRED", message: `--export "${request.export}" is not a full commit object name`,
			remediation: "Pass the full export sha the land step will name (40-64 hex characters), never an abbreviation or a branch." } };
	}
	const actor = request.actor.trim();
	if (actor === "") {
		return { ok: false, error: { code: "APPROVAL_ACTOR_REQUIRED", message: "no reviewing seat was named",
			remediation: "Pass --actor NAME or export AGENT_NAME; the approval is attributed to that seat and checked against the assignee." } };
	}
	const project = resolve(request.project);
	const readBead = deps.readBead ?? readBeadFacts;
	const facts = await readBead(bead, project, env);
	if (facts === null) {
		return { ok: false, error: { code: "APPROVAL_BEAD_UNREADABLE", message: `${bead} could not be read from the tracker at ${project}`,
			remediation: "Check --project names the repository holding the bead, and that br show <bead> --json answers there." } };
	}
	if (facts.assignee !== null && actor.toLowerCase() === facts.assignee.toLowerCase()) {
		return { ok: false, error: { code: "APPROVAL_BY_AUTHOR", message: `the approval for ${bead} would be recorded by ${facts.assignee}, its assignee; an author never approves their own change`,
			remediation: `a different registered seat runs \`${approvalCommand(bead, sha)}\`` } };
	}
	let identity: ChangeIdentity | null;
	try {
		identity = changeIdentity(project, sha, env);
	} catch (error) {
		if (!(error instanceof ApprovalIdentityError)) throw error;
		return { ok: false, error: { code: "APPROVAL_BINDS_OTHER_DIFF", message: error.message, remediation: error.remediation } };
	}
	if (identity === null) {
		return { ok: false, error: { code: "APPROVAL_BINDS_OTHER_DIFF", message: `export ${sha} cannot be read in ${project}, so no change identity can be bound`,
			remediation: "The reviewer approves a commit this repository can read: check --export and --project, then retry." } };
	}
	const parsed = parseClasses(request.approveClasses ?? []);
	if (parsed.unknown.length > 0) {
		return { ok: false, error: { code: "APPROVAL_INPUT_REQUIRED", message: `--approve-classes names unknown classes: ${parsed.unknown.join(", ")}`,
			remediation: `Use only ${CHANGE_CLASSES.join(", ")}; a class the kit cannot recheck is never recorded.` } };
	}
	const detected = identity.classes;
	// An absent --approve-classes names nothing, so a change touching any gated class is refused rather than implied.
	const requested = request.approveClasses === null ? [] : parsed.classes;
	const missing = detected.filter(cls => !requested.includes(cls));
	if (missing.length > 0) {
		return { ok: false, error: { code: "GATE_APPROVAL_REQUIRED", message: `export ${identity.commit} changes ${classList(missing)} files, which need a separate non-author approval; --approve-classes names [${classList(requested)}]`,
			remediation: `the reviewer re-runs \`${approvalCommand(bead, identity.commit)} --approve-classes ${detected.join(",")}\` to cover every detected class` } };
	}
	const overClaimed = requested.filter(cls => !detected.includes(cls));
	if (overClaimed.length > 0) {
		return { ok: false, error: { code: "GATE_APPROVAL_REQUIRED", message: `export ${identity.commit} is detected as ${detected.length === 0 ? "no class" : `[${detected.join(", ")}]`}, so --approve-classes cannot name ${classList(overClaimed)}; the record never over-claims`,
			remediation: `re-run \`${approvalCommand(bead, identity.commit)}${detected.length === 0 ? "" : ` --approve-classes ${detected.join(",")}`}\` covering exactly what the commit changes` } };
	}
	const boxRefusal = candidateBoxExistenceRefusal(project, bead, facts.acceptance, identity.commit);
	if (boxRefusal !== null) {
		return { ok: false, error: { code: boxRefusal.code, message: boxRefusal.message, remediation: boxRefusal.remediation } };
	}
	const record: ApprovalRecord = {
		schema: 1, bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
		patch_id: identity.patch_id,
		acceptance_sha256: acceptanceDigest(parseBoxes(facts.acceptance)), approved_classes: [...requested],
		reviewer: actor, time: new Date().toISOString(),
	};
	const path = writeApproval(env, record);
	if (path === null) {
		return { ok: false, error: { code: "APPROVAL_UNWRITABLE", message: `the approval for ${bead} could not be written under the kit state dir`,
			remediation: "Check HOME (or XDG_STATE_HOME) names an absolute, writable directory, then retry." } };
	}
	return { ok: true, data: {
		bead, export: record.export, tree: record.tree, patch_sha256: record.patch_sha256, patch_id: record.patch_id ?? identity.patch_id,
		acceptance_sha256: record.acceptance_sha256, approved_classes: record.approved_classes,
		reviewer: record.reviewer, path,
	} };
}

/** AUTHORVERIFY1: the subset of the parsed request the handler reads, so the core stays testable without the parser. */
export interface ApprovalCliRequest { argument?: string; json: boolean; flags: ReadonlyMap<string, string | true> }

/** AUTHORVERIFY1: the presentation result the handler returns; structurally the kit's CliResult. */
export interface ApprovalCliResult {
	code: 0 | 2;
	data: Record<string, unknown>;
	errors?: readonly ApprovalError[];
	verification: "PERFORMED" | "NOT_RUN";
}

/** AUTHORVERIFY1: `omp-kit review approve <bead> --export <sha> ...`, the trust boundary's write half. */
export async function reviewApproveCommand(request: ApprovalCliRequest, deps: ApprovalDeps = {}): Promise<ApprovalCliResult> {
	const exportFlag = request.flags.get("--export");
	const projectFlag = request.flags.get("--project");
	const actorFlag = request.flags.get("--actor");
	const classesFlag = request.flags.get("--approve-classes");
	const flag = (name: string, value: string | true | undefined): ApprovalCliResult | null =>
		request.flags.has(name) && (typeof value !== "string" || value.trim() === "")
			? refused({ code: "APPROVAL_INPUT_REQUIRED", message: `${name} needs a value`, remediation: `Pass ${name} with the value this command documents in \`omp-kit help review approve\`.` })
			: null;
	const bad = flag("--export", exportFlag) ?? flag("--project", projectFlag) ?? flag("--actor", actorFlag) ?? flag("--approve-classes", classesFlag);
	if (bad !== null) return bad;
	const outcome = await recordApproval({
		bead: request.argument ?? "",
		export: typeof exportFlag === "string" ? exportFlag : "",
		project: typeof projectFlag === "string" && projectFlag.trim() !== "" ? projectFlag.trim() : process.cwd(),
		actor: typeof actorFlag === "string" && actorFlag.trim() !== "" ? actorFlag.trim() : process.env.AGENT_NAME ?? "",
		approveClasses: request.flags.has("--approve-classes") ? String(classesFlag).split(",") : null,
	}, deps);
	if (!outcome.ok) return refused(outcome.error);
	const text = `approval recorded for ${outcome.data.bead}: pass --approved-diff ${outcome.data.patch_sha256} to the land step`;
	return { code: 0, data: request.json ? { ...outcome.data } : { ...outcome.data, text }, verification: "PERFORMED" };
}
