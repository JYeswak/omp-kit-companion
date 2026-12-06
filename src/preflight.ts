/**
 * `omp-kit preflight <act> [<target>] --json` (GATEDIAG1, ompkit-fp72.135.3.16; plan section 23.3): run every
 * check an act will face and print every finding with its remedy and fix in one envelope, changing nothing.
 *
 * commit: the pre-commit members judge the index as staged (they already read GIT_INDEX_FILE / --cached), and the
 * commit-msg members judge a message file (`--message FILE`, default the repo's prepared COMMIT_EDITMSG or an
 * empty message, which is itself a finding). Each staged script with its own `--selftest` is run (the gate that was
 * missing on 2026-10-25 when tracker_snapshot.py reached origin with a NameError). Findings are bound to the staged
 * tree id so a later commit can tell whether the index moved.
 *
 * claim | in-review | close: the tracker's own predicates for the transition, read from `br show --json`; bound to
 * the bead's updated_at.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { envelope, parseFindingLines, unjudged } from "./kitlib/findings.ts";
import type { Envelope, Finding, PreflightAct } from "./kitlib/findings.ts";
import { gitReadArgv, run } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { validatePriorArtComment } from "./grader-next.ts";
import { checkPublishedCommits as checkPublishedCommitShas } from "../extensions/kit-published-commit.ts";
import type { PublicationGit, PublishedCommitCheck } from "../extensions/kit-published-commit.ts";
export { extractCitedCommitReferences } from "../extensions/kit-published-commit.ts";
export type { CitedCommitReference, PublishedCommitCheck, PublishedCommitStatus } from "../extensions/kit-published-commit.ts";
type TrackerRead = (args: string[]) => Promise<unknown>;

const MEMBER_DEADLINE_S = 120;
const SELFTEST_DEADLINE_S = 180;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function git(repo: string, args: string[]): Promise<{ rc: number | null; out: string; err: string }> {
	const r = await run(["git", "-C", repo, ...args], { deadline_s: 60, max_output_bytes: 4 * 1024 * 1024 });
	return { rc: r.rc, out: text(r.stdout).trim(), err: text(r.stderr).trim() };
}

const publicationGit: PublicationGit = async (repo, args) => {
	const r = await run(["git", "-C", repo, ...args], {
		deadline_s: 60, max_output_bytes: 16 * 1024,
	});
	const failure = r.timed_out ? "deadline exceeded" :
		r.killed ? "process interrupted" :
		r.truncated || r.total_truncated ? "output exceeded capture limit" :
		r.rc === null ? "Git could not be started" : null;
	if (failure !== null) return { rc: r.rc, out: "", failed: true, failure };
	// Classify the bounded diagnostic; never copy child stderr or a configured remote into a verdict.
	if (r.rc !== 0 && args[0] === "fetch" && text(r.stderr).includes("cannot lock ref 'refs/remotes/origin/main'"))
		return { rc: r.rc, out: "", failed: false, failure: "origin/main tracking ref could not be locked" };
	return { rc: r.rc, out: r.rc === 0 ? text(r.stdout).trim() : "", failed: false };
};

export async function checkPublishedCommits(
	repo: string,
	shas: readonly string[],
	execute: PublicationGit = publicationGit,
): Promise<PublishedCommitCheck[]> {
	return checkPublishedCommitShas(repo, shas, execute);
}

function members(hooksDir: string, kind: string): string[] {
	const dir = join(hooksDir, "hooks.d", kind);
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter(name => /^[0-9][0-9]-/.test(name)).sort().map(name => join(dir, name))
		.filter(path => { try { return (statSync(path).mode & 0o111) !== 0; } catch { return false; } });
}

/** Match executable shebang dispatch; staged scripts need not have their executable bit set yet. */
function scriptCommand(path: string, fallback: string): string[] {
	const body = readFileSync(path, "utf8");
	if (!body.startsWith("#!")) return [fallback, path];
	if ((statSync(path).mode & 0o111) !== 0) return [path];
	const shebang = body.slice(2).split("\n", 1)[0]!.trim();
	let end = 0;
	while (end < shebang.length && shebang[end] !== " " && shebang[end] !== "\t") end++;
	const interpreter = shebang.slice(0, end);
	const argument = shebang.slice(end).trim();
	return argument ? [interpreter, argument, path] : [interpreter, path];
}

/** One member, run to completion: its FINDING lines, or one MEMBER_REFUSED/UNJUDGED finding when it exits non-zero without any. */
async function judge(member: string, args: string[], cwd: string, env: Record<string, string>): Promise<Finding[]> {
	const r = await run([...scriptCommand(member, "sh"), ...args], { deadline_s: MEMBER_DEADLINE_S, cwd, env, max_output_bytes: 2 * 1024 * 1024 });
	const found = parseFindingLines(text(r.stdout));
	if (found.length > 0 || r.rc === 0) return found;
	const err = text(r.stderr).split("\n").map(l => l.trim()).filter(Boolean);
	const name = basename(member);
	if (r.timed_out) return [unjudged(name, r.rc, `exceeded ${MEMBER_DEADLINE_S}s`)];
	const line = err.find(l => /REFUSE|refused|FAIL|error/.test(l)) ?? err[0] ?? "";
	return [{ gate: name, code: "MEMBER_REFUSED", detail: line || `exit ${r.rc} with no message`, remedy: "read the member's output; convert it to FINDING lines to get every defect at once", fix: null, blocking: true }];
}

/** Judge selftests in the pinned staged tree, not in the live worktree. */
async function stagedSelftests(repo: string, tree: string, staged: string[], env: Record<string, string>): Promise<Finding[]> {
	const scripts = staged.filter(path => path.endsWith(".py") || path.endsWith(".sh"));
	if (scripts.length === 0) return [];
	const scratch = ownedTmp("preflight-staged-selftest");
	try {
		const root = join(scratch.path, "src");
		mkdirSync(root);
		// Keep the export index outside the projected tree. Loading the pinned
		// object never writes to the user's real index or borrows working files.
		const indexEnv = { ...process.env, GIT_INDEX_FILE: join(scratch.path, "index") } as Record<string, string>;
		for (const args of [["read-tree", tree], ["checkout-index", "--all", `--prefix=${root}/`]]) {
			const projected = await run(["git", ...args], { cwd: repo, env: indexEnv, deadline_s: 60, max_output_bytes: 1024 * 1024 });
			if (projected.rc !== 0 || projected.killed || projected.truncated) {
				return [unjudged("staged-selftest", projected.rc, `cannot export staged tree: ${text(projected.stderr).trim() || args[0]}`)];
			}
		}
		const childEnv: Record<string, string> = { ...env, GIT_CEILING_DIRECTORIES: scratch.path };
		for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_PREFIX"] as const) delete childEnv[key];
		const out: Finding[] = [];
		for (const path of scripts) {
			const full = join(root, path);
			if (!lstatSync(full).isFile() || !readFileSync(full, "utf8").includes("--selftest")) continue;
			const argv = [...scriptCommand(full, path.endsWith(".py") ? "python3" : "sh"), "--selftest"];
			const r = await run(argv, { deadline_s: SELFTEST_DEADLINE_S, cwd: root, env: childEnv, max_output_bytes: 1024 * 1024 });
			if (r.rc === 0) continue;
			const tail = (text(r.stderr) + text(r.stdout)).trim().split("\n").filter(Boolean).at(-1) ?? "";
			out.push({ gate: "staged-selftest", code: r.timed_out ? "SELFTEST_TIMEOUT" : "SELFTEST_FAILED", detail: `${path}: ${tail || `exit ${r.rc}`}`,
				remedy: "fix the failing selftest, stage its corrected bytes, and rerun preflight commit", fix: null, blocking: true });
		}
		return out;
	} catch (error) {
		return [unjudged("staged-selftest", null, error instanceof Error ? error.message : String(error))];
	} finally {
		scratch.cleanup();
	}
}

export async function preflightCommit(repo: string, options: { message?: string; env?: Record<string, string> } = {}): Promise<Envelope> {
	const env = { ...process.env, ...(options.env ?? {}) } as Record<string, string>;
	const base = await git(repo, ["rev-parse", "--verify", "--quiet", "HEAD"]);
	if (base.rc !== 0 && base.rc !== 1) {
		return envelope("commit", null, "unknown", [unjudged("git", base.rc, base.err || "could not resolve the commit baseline")]);
	}
	const tree = await git(repo, ["write-tree"]);
	if (tree.rc !== 0) return envelope("commit", null, "unknown", [unjudged("git", tree.rc, tree.err || "write-tree failed")]);
	const snapshot = `tree:${tree.out}`;
	const hooks = await git(repo, ["rev-parse", "--git-path", "hooks"]);
	const hooksDir = resolve(repo, hooks.out);
	// The scope and the projected script must come from the same index
	// snapshot; a second --cached read can silently select a newer index.
	const stagedArgv = base.rc === 1
		? ["git", "ls-tree", "-r", "--full-tree", "--name-only", "-z", tree.out]
		: gitReadArgv(["diff", "--name-only", "--diff-filter=ACMR", "-z", base.out, tree.out, "--"]);
	const stagedOut = await run(stagedArgv, { cwd: repo, deadline_s: 60, max_output_bytes: 4 * 1024 * 1024 });
	if (stagedOut.rc !== 0 || stagedOut.killed || stagedOut.truncated) {
		return envelope("commit", null, snapshot, [unjudged("git", stagedOut.rc, text(stagedOut.stderr).trim() || "could not enumerate the pinned staged tree")]);
	}
	const staged = text(stagedOut.stdout).split("\0").filter(Boolean);
	const findings: Finding[] = [];
	if (staged.length === 0) findings.push({ gate: "preflight", code: "NOTHING_STAGED", detail: "the index has no staged change", remedy: "stage the paths you hold, then preflight again", fix: null, blocking: true });
	for (const member of members(hooksDir, "pre-commit")) findings.push(...await judge(member, [], repo, env));
	let message = options.message;
	if (message === undefined) {
		const prepared = join(resolve(repo, (await git(repo, ["rev-parse", "--git-dir"])).out), "COMMIT_EDITMSG");
		message = existsSync(prepared) ? prepared : undefined;
	}
	if (message === undefined) {
		findings.push({ gate: "preflight", code: "NO_MESSAGE", detail: "no commit message to judge (pass --message FILE)", remedy: "write the message file, then preflight commit --message FILE", fix: null, blocking: true });
	} else {
		for (const member of members(hooksDir, "commit-msg")) findings.push(...await judge(member, [message], repo, env));
	}
	findings.push(...await stagedSelftests(repo, tree.out, staged, env));
	return envelope("commit", null, snapshot, findings);
}

interface BeadView { id: string; status: string; assignee: string | null; updated_at: string; acceptance: { index: number; checked: boolean; text: string }[]; labels: string[]; reworkFeedback: string | null;
	/** Raw acceptance, description and comment bodies: the Supersedes: lines and the recorded original acceptance live there. */
	acceptanceText: string; description: string; commentTexts: string[];
	/** The comments `br show` embedded, or null when the show row carries none (the fixture and older br print them only through `comments list`). */
	comments: unknown[] | null }

/** A background verifier's own label and the seat that spawned it. */
export interface VerifierIdentity { label: string; parent: string }

const HANDOFF_COMMENT = /^\s*(?:DONE|HANDOFF)\b/i;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * CLOSEAUTHOR1 (ompkit-xl75q): the people who built the change under verification: the assignee and the author of the
 * latest DONE/HANDOFF comment (the in_review transition comment is that line). Git carries no Agent trailer to read
 * (AGENTTRAILER1), so the bead's own record is the author binding. Order of the result is not meaningful.
 */
export function closeAuthors(assignee: string | null, comments: readonly unknown[]): string[] {
	const authors = new Set<string>();
	if (assignee !== null && assignee.trim() !== "") authors.add(assignee.trim());
	let latest: { author: string; time: number; id: number } | null = null;
	for (const value of comments) {
		if (value === null || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const body = typeof row.text === "string" ? row.text : typeof row.body === "string" ? row.body : "";
		if (typeof row.author !== "string" || row.author.trim() === "" || !HANDOFF_COMMENT.test(body)) continue;
		const parsed = Date.parse(String(row.created_at ?? row.timestamp ?? ""));
		const time = Number.isFinite(parsed) ? parsed : -Infinity;
		const id = typeof row.id === "number" ? row.id : -Infinity;
		if (latest === null || time > latest.time || time === latest.time && id >= latest.id) latest = { author: row.author.trim(), time, id };
	}
	if (latest !== null) authors.add(latest.author);
	return [...authors];
}

/** The one author-binding check, shared by `omp-kit verify` and native close preflight: a background verifier's label or parent seat may not be among the authors, and an empty author set is unknown, never a pass. */
export function verifierAuthorFinding(v: VerifierIdentity, authors: readonly string[]): { code: string; detail: string } | null {
	if (authors.length === 0) return { code: "AUTHOR_UNKNOWN", detail: "the bead names no author (no assignee and no DONE/HANDOFF comment), so no verifier can be shown to differ from the builder" };
	const label = authors.find(a => sameName(a, v.label));
	if (label !== undefined) return { code: "LABEL_IS_AUTHOR", detail: `background label ${JSON.stringify(v.label.trim())} must differ from the author ${JSON.stringify(label)}` };
	const parent = authors.find(a => sameName(a, v.parent));
	if (parent !== undefined) return { code: "PARENT_IS_AUTHOR", detail: `parent seat ${JSON.stringify(v.parent.trim())} must differ from the author ${JSON.stringify(parent)}` };
	return null;
}

const CHECKLIST_LINE = /^- \[[ xX]\]/;
const boxLetter = (line: string) => /^- \[[ xX]\]\s*\[([a-z])\]/.exec(line)?.[1] ?? null;
/** A box's identity across a write: its text without the checkbox state. */
const boxBody = (line: string) => line.replace(/^- \[[ xX]\]\s*/, "").trim();

/**
 * The acceptance recorded before a scope change: the first `## Original acceptance` section of the description
 * (written by `omp-kit verify` when it moves boxes out), or null when the bead records none.
 */
function recordedOriginalAcceptance(description: string): { index: number; checked: boolean; text: string }[] | null {
	const lines = description.split("\n");
	const start = lines.findIndex(l => /^##\s+Original acceptance\b/.test(l.trim()));
	if (start < 0) return null;
	const boxes: { index: number; checked: boolean; text: string }[] = [];
	for (const raw of lines.slice(start + 1)) {
		if (/^##\s/.test(raw.trim())) break;
		const line = raw.trim();
		if (CHECKLIST_LINE.test(line)) boxes.push({ index: boxes.length + 1, checked: /^- \[[xX]\]/.test(line), text: line });
	}
	return boxes.length ? boxes : null;
}

/** Box letters and 1-based indices named by `Supersedes: [a] [3]` lines in the acceptance, description or comments. */
function supersededBoxes(bead: BeadView): Set<string> {
	const named = new Set<string>();
	for (const body of [bead.acceptanceText, bead.description, ...bead.commentTexts]) {
		for (const m of body.matchAll(/^[\s>*-]*Supersedes:[ \t]*(.*)$/gim)) {
			for (const t of m[1]!.matchAll(/\[([a-z]|\d+)\]/g)) named.add(t[1]!);
		}
	}
	return named;
}

/** Original boxes the bead no longer holds as written (deleted, reworded or unticked) and that no Supersedes: line names. */
function descopedBoxes(bead: BeadView): string[] {
	const original = recordedOriginalAcceptance(bead.description);
	if (original === null) return [];
	const named = supersededBoxes(bead);
	const out: string[] = [];
	for (const box of original) {
		const letter = boxLetter(box.text);
		if ((letter !== null && named.has(letter)) || named.has(String(box.index))) continue;
		const same = bead.acceptance.find(c => boxBody(c.text) === boxBody(box.text));
		const label = letter !== null ? `[${letter}]` : `#${box.index}`;
		if (same) {
			if (box.checked && !same.checked) out.push(`${label} unticked`);
			continue;
		}
		const sameLetter = letter !== null && bead.acceptance.some(c => boxLetter(c.text) === letter);
		out.push(`${label} ${sameLetter ? "reworded" : "deleted"}`);
	}
	return out;
}

/** Claim reads bind the raw tracker explicitly; other transitions retain their PATH namespace and budget. */
async function readTracker(repo: string, env: Record<string, string>, args: string[], claim: boolean): Promise<unknown> {
	const db = env.BEADS_DB ? ["--db", env.BEADS_DB] : [];
	const argv = claim ? [env.BR_REAL || "br", ...args, "--no-auto-import", "--no-auto-flush", ...db] : ["br", ...args];
	const r = await run(argv, {
		deadline_s: claim ? 3 : 60, cwd: repo, env, max_output_bytes: 4 * 1024 * 1024,
	});
	if (r.rc !== 0 || r.killed || r.truncated) throw new Error(`${args.join(" ")} failed (${r.timed_out ? "timeout" : r.rc}): ${text(r.stderr).trim().split("\n")[0] ?? ""}`);
	return JSON.parse(text(r.stdout));
}

/** Name the unmet tracker prerequisite when `br show` cannot resolve the bead: the sought bead plus
the bound tracker's own identity read from the tracker itself (never a hardcoded path; best effort). */
async function missingBeadDetail(repo: string, env: Record<string, string>, id: string, rc: number, firstLine: string | undefined, claim: boolean): Promise<string> {
	let binding = `tracker binding unresolved in ${repo}`;
	try {
		const argv = claim ? [env.BR_REAL || "br", "where", ...(env.BEADS_DB ? ["--db", env.BEADS_DB] : [])] : ["br", "where"];
		const w = await run(argv, { deadline_s: claim ? 3 : 30, cwd: repo, env, max_output_bytes: 65536 });
		binding = text(w.stdout).split("\n").map(l => l.trim()).find(l => l.startsWith("database:")) ?? binding;
	} catch { /* the original failed read still produces an UNJUDGED finding */ }
	return `br show ${id} failed (exit ${rc}): ${firstLine || "no message"}; unmet prerequisite: bead resolvable in bound tracker (${binding})`;
}

async function readBead(repo: string, id: string, env: Record<string, string>, read: TrackerRead, claim: boolean): Promise<BeadView | Finding> {
	let doc: unknown;
	try { doc = await read(["show", id, "--json"]); } catch (error) {
		return unjudged("br", null, await missingBeadDetail(repo, env, id, -1, error instanceof Error ? error.message : String(error), claim));
	}
	const row = Array.isArray(doc) && doc.length === 1 ? doc[0] : doc;
	if (!row || typeof row !== "object" || !("id" in row) || row.id !== id) return unjudged("br", null, "br show printed no matching bead");
	const b = row as Record<string, unknown>;
	const acText = typeof b.acceptance_criteria === "string" ? b.acceptance_criteria : "";
	const acceptance = acText.split("\n").filter(l => /^- \[[ xX]\]/.test(l)).map((l, i) => ({ index: i + 1, checked: /^- \[[xX]\]/.test(l), text: l }));
	let reworkFeedback: string | null = null;
	let feedbackTime = -Infinity;
	for (const comment of Array.isArray(b.comments) ? b.comments : []) {
		if (!comment || typeof comment !== "object") continue;
		const body = typeof comment.text === "string" ? comment.text : typeof comment.body === "string" ? comment.body : "";
		const trimmed = body.trimStart();
		if (!trimmed.startsWith("REWORK ") && !trimmed.startsWith("VERDICT: REWORK") && !trimmed.startsWith("Verdict: REWORK")) continue;
		const parsed = Date.parse(String(comment.created_at ?? comment.timestamp ?? ""));
		const time = Number.isFinite(parsed) ? parsed : -Infinity;
		if (time >= feedbackTime) { reworkFeedback = body; feedbackTime = time; }
	}
	const commentTexts = (Array.isArray(b.comments) ? b.comments : []).flatMap(c => c && typeof c === "object" ? [typeof c.text === "string" ? c.text : typeof c.body === "string" ? c.body : ""] : []);
	return { id: String(b.id), status: String(b.status), assignee: typeof b.assignee === "string" && b.assignee ? b.assignee : null,
		updated_at: String(b.updated_at ?? ""), acceptance, labels: Array.isArray(b.labels) ? b.labels.map(String) : [], reworkFeedback,
		acceptanceText: acText, description: typeof b.description === "string" ? b.description : "", commentTexts,
		comments: Array.isArray(b.comments) ? b.comments : null };
}

/** A preview distinguishes a missing, already-satisfied, or unreadable native gate. */
async function reviewerGateForClose(read: TrackerRead, id: string): Promise<"needed" | "not-needed" | "unknown"> {
	try {
		const result = await read(["gate", "list", id, "--json"]);
		if (!result || typeof result !== "object" || !("issue_id" in result) || result.issue_id !== id
			|| !("current_status" in result) || result.current_status !== "in_review"
			|| !("gated_transitions" in result) || !Array.isArray(result.gated_transitions)) return "unknown";
		for (const edge of result.gated_transitions) {
			if (!edge || typeof edge !== "object" || typeof edge.from !== "string" || typeof edge.to !== "string" || !Array.isArray(edge.gates)) return "unknown";
			if (edge.from !== "in_review" || edge.to !== "closed") continue;
			for (const gate of edge.gates) {
				if (!gate || typeof gate !== "object" || typeof gate.gate !== "string") return "unknown";
				if (gate.gate !== "min_reviewers") continue;
				return gate.satisfied === true ? "not-needed" : gate.satisfied === false ? "needed" : "unknown";
			}
		}
		return "not-needed";
	} catch {
		return "unknown";
	}
}

const PHASE_TAG = /\[(build|landed|live)\]/;

/** The tracker transition predicates, every one judged, none applied. */
export async function preflightBead(act: Exclude<PreflightAct, "commit" | "publish" | "scratch-release">, repo: string, id: string, options: { actor?: string; env?: Record<string, string>; read?: TrackerRead; /** CLOSEAUTHOR1: the background verifier closing under `actor`; its label and parent are checked against the change's authors. */ verifier?: VerifierIdentity } = {}): Promise<Envelope> {
	const env = { ...process.env, ...(options.env ?? {}) } as Record<string, string>;
	const claim = act === "claim";
	const read = options.read ?? ((args: string[]) => readTracker(repo, env,
		act === "close" ? [...args, "--no-auto-import", "--no-auto-flush"] : args, claim));
	const bead = await readBead(repo, id, env, read, claim);
	if ("gate" in bead) return envelope(act, id, "unknown", [bead]);
	const snapshot = `bead:${bead.updated_at || "no-updated-at"}`;
	const f: Finding[] = [];
	const push = (code: string, detail: string, remedy: string, fix: string[] | null = null) => f.push({ gate: "br-policy", code, detail, remedy, fix, blocking: true });
	const actor = options.actor ?? env.AGENT_NAME ?? null;
	const queuedFix = (act === "in-review" || act === "close") && bead.labels.some(label => label === "grader-next-step-3" || label === "grader-next-step-4");
	if (queuedFix) {
		try {
			const comments = await read(["comments", "list", "--json", id]);
			if (!Array.isArray(comments)) {
				push("PRIORART_UNJUDGED", "the bead comment response is not a complete list", "read the bead comments and retry; queued fix admission remains refused");
			} else {
				const verdicts = comments.flatMap(comment => comment && typeof comment === "object" && "text" in comment && typeof comment.text === "string"
					? [validatePriorArtComment(comment.text)] : []);
				if (!verdicts.some(verdict => verdict.status === "CODE" || verdict.status === "NOTHING_FOUND")) {
					const reason = verdicts[0]?.reason ?? "no comments exist";
					push("PRIORART_REQUIRED", `queued fix ${id} lacks a valid code-cited prior-art comment: ${reason}`,
						"add a bead comment with prior=, did=, applied= and quoted= source lines, or a complete prior=nothing-found search record");
				}
			}
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			push("PRIORART_UNJUDGED", `bead comments could not be read: ${reason}`, "restore tracker comment reads and retry; queued fix admission remains refused");
		}
	}
	const gated = bead.labels.filter(l => ["human-gate", "owner-decision", "kind:process"].includes(l));
	if (act === "claim") {
		if (bead.status === "rework" && bead.reworkFeedback) f.unshift({
			gate: "br-policy", code: "REWORK_FEEDBACK", detail: bead.reworkFeedback,
			remedy: "Resume the existing review feedback without replacing its original acceptance.", fix: null, blocking: false,
		});
		if (bead.status !== "open" && bead.status !== "rework") push("NOT_OPEN", `${id} is ${bead.status}`, "claim only an open or rework bead");
		// CLAIMSELF1 (ompkit-1ra0d.158): a claim by the current assignee is a
		// reversible no-op that activates the bead, not a conflict. Only a
		// different holder (or an unknown actor) is refused ASSIGNED.
		if (bead.assignee && bead.assignee !== actor) push("ASSIGNED", `${id} is assigned to ${bead.assignee}`, "pick another bead or ask the holder");
		if (bead.labels.includes("needs-director")) push("NEEDS_DIRECTOR", `${id} carries an unresolved director disposition (needs-director)`, "route it to the director; claim only after the label is resolved with a recorded disposition");
		if (gated.length) push("GATED_LABEL", `${id} carries ${gated.join(", ")}`, "route it; never claim a human-gate, owner-decision or kind:process bead");
		if (actor) {
			let n = 0;
			try {
				const result = await read(["list", "--assignee", actor, "--status", "in_progress", "--json"]);
				const rows = Array.isArray(result) ? result : result && typeof result === "object" && "issues" in result ? result.issues : null;
				n = Array.isArray(rows) ? rows.length : 0;
			} catch { /* unreadable list: not a finding about this bead */ }
			if (n > 0) push("SEAT_BUSY", `${actor} already holds ${n} in_progress bead(s)`, "finish or release it first (one bead in progress per seat)");
		}
	}
	if (act === "in-review") {
		if (bead.status !== "in_progress") push("NOT_IN_PROGRESS", `${id} is ${bead.status}`, "only an in_progress bead moves to in_review");
		if (bead.acceptance.length === 0) push("NO_ACCEPTANCE", `${id} has no acceptance checklist`, "write `- [ ] [a] [landed] ...` boxes citing replayable commands");
		const untagged = bead.acceptance.filter(a => !PHASE_TAG.test(a.text));
		if (untagged.length) push("AC_PHASE_MISSING", `${untagged.length} box(es) lack a [build]|[landed]|[live] tag: ${untagged.map(a => a.index).join(",")}`, "add the phase tag to each box");
		const descoped = descopedBoxes(bead);
		if (descoped.length) f.push({ gate: "br-policy", code: "ACCEPTANCE_DESCOPED", detail: `${id} no longer holds its original acceptance as written: ${descoped.join(", ")}`,
			remedy: "restore each box, or declare the intended change with a `Supersedes: [<letter>]` line in the acceptance, description or a bead comment", fix: null, blocking: false });
		push("TRANSITION_COMMENT", "in_review requires --transition-comment", "pass --transition-comment naming export sha and the exact commands", ["br", "update", id, "--status", "in_review", "--transition-comment", "<DONE line>"]);
	}
	if (act === "close") {
		if (bead.status !== "in_review") push("NOT_IN_REVIEW", `${id} is ${bead.status}`, "a bead closes from in_review only");
		// CLOSEAUTHOR1: the author set is the assignee plus the author of the latest DONE/HANDOFF comment; the verifier's
		// label and parent seat are held to it, and an empty set is AUTHOR_UNKNOWN, not a pass.
		let comments = bead.comments;
		let commentsError: string | null = null;
		if (comments === null) {
			try {
				const listed = await read(["comments", "list", "--json", id]);
				comments = Array.isArray(listed) ? listed : listed && typeof listed === "object" && "comments" in listed && Array.isArray(listed.comments) ? listed.comments : null;
				if (comments === null) commentsError = "the comment response is not a list";
			} catch (error) { commentsError = error instanceof Error ? error.message : String(error); }
		}
		const authors = closeAuthors(bead.assignee, comments ?? []);
		if (actor && authors.some(a => sameName(a, actor))) push("SELF_CLOSE", bead.assignee && sameName(bead.assignee, actor) ? `${id} is assigned to ${actor}` : `${actor} authored the DONE/HANDOFF handoff of ${id}`, "a non-author closes; spawn a background verifier and hand the verdict to a peer");
		if (options.verifier !== undefined) {
			const found = commentsError !== null
				? { code: "AUTHOR_UNKNOWN", detail: `bead comments could not be read (${commentsError}); the change author cannot be established` }
				: verifierAuthorFinding(options.verifier, authors);
			if (found !== null) push(found.code, found.detail, "close under a verifier whose label and parent seat did not build the change");
		}
		const unticked = bead.acceptance.filter(a => !a.checked);
		if (unticked.length) push("AC_UNTICKED", `${unticked.length} box(es) unticked: ${unticked.map(a => a.index).join(",")}`, "replay each, then tick with --check-acceptance", ["br", "update", id, "--check-acceptance", unticked.map(a => a.index).join(",")]);
		const reviewerGate = bead.status === "in_review" ? await reviewerGateForClose(read, id) : "unknown";
		if (reviewerGate === "needed") {
			const independent = actor !== null && actor !== bead.assignee;
			push("REVIEWER_GATE", "native workflow requires an outstanding min_reviewers report",
				"an independent reviewer reports passing evidence under their own identity",
				independent ? ["br", "gate", "report", id, "--gate", "min_reviewers", "--provider", `reviewer:${actor}`, "--status", "pass", "--to", "closed", "--actor", actor] : null);
		} else if (reviewerGate === "unknown") {
			push("REVIEWER_GATE", bead.status !== "in_review" ? "reviewer gate must be checked after reaching in_review" : "native reviewer gate could not be verified",
				"confirm the configured transition with br gate list before reporting; no report command is established");
		}
		push("TRANSITION_COMMENT", "close requires --reason with evidence and --transition-comment", "cite the commands you re-ran and their results, commit shas, verifier family", ["br", "close", id, "--reason", "<command -> result; commit sha>", "--transition-comment", "<same>"]);
	}
	// Transition-comment and reviewer guidance describe the act, not blocking findings.
	for (const x of f) if (x.code === "TRANSITION_COMMENT" || x.code === "REVIEWER_GATE") x.blocking = false;
	return envelope(act, id, snapshot, f);
}
