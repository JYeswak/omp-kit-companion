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
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { checklistLines } from "./acceptance-checklist.ts";
import { envelope, parseFindingLines, unjudged } from "./kitlib/findings.ts";
import { wipLimit } from "./kitlib/wip-limit.ts";
import type { Envelope, Finding, PreflightAct } from "./kitlib/findings.ts";
import { gitReadArgv, run } from "./kitlib/run.ts";
import { readOnlyBrArgs } from "./kitlib/br-read.ts";
import { runTrackerRead } from "./verify-showlock.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { releaseRoot, resolveReleaseFile } from "./paths.ts";
import { verifyPriorArtComment, type PriorArtFetcher } from "./grader-next.ts";
import { evaluatePriorArtClaim, type PriorArtCommentInput } from "./prior-art-proof.ts";
import { isRecord } from "./type-guards.ts";
import { podSlotCandidate } from "./preflight-pod-slot.ts";
import { checkPublishedCommits as checkPublishedCommitShas } from "../extensions/kit-published-commit.ts";
import type { PublicationGit, PublishedCommitCheck } from "../extensions/kit-published-commit.ts";
export { extractCitedCommitReferences } from "../extensions/kit-published-commit.ts";
export type { CitedCommitReference, PublishedCommitCheck, PublishedCommitStatus } from "../extensions/kit-published-commit.ts";
type TrackerRead = (args: string[]) => Promise<unknown>;

/** CLOSECHILD1: the blocking finding code verify consumes when a parent has active direct children. */
export const CLOSE_CHILDREN_CODE = "PARENT_CHILDREN";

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

const NOTES_CHECK_DEADLINE_S = 10;

/** NOTESNAME1: the refusal shape land turns into a typed result. */
export interface LandNotesRefusal { code: string; detail: string; remedy: string }

/** The native release-notes resolver, from the repository or the kit release beside this module. */
function notesResolverScript(repo: string): string | null {
	const candidates = [join(repo, "scripts", "release-notes.ts"), join(import.meta.dir, "..", "scripts", "release-notes.ts")];
	for (const candidate of candidates) {
		try {
			if (statSync(candidate).isFile()) return candidate;
		} catch {}
	}
	try { return resolveReleaseFile("scripts/release-notes.ts", releaseRoot(process.execPath)); } catch { return null; }
}

async function gitEnv(repo: string, args: string[], env?: Record<string, string>): Promise<{ rc: number | null; out: string; err: string }> {
	const r = await run(["git", "-C", repo, ...args], {
		deadline_s: 30, max_output_bytes: 4 * 1024 * 1024,
		...(env === undefined ? {} : { env: { ...process.env, ...env } as Record<string, string> }),
	});
	return { rc: r.rc, out: text(r.stdout).trim(), err: text(r.stderr).trim() };
}

/**
 * NOTESNAME1: judge the staged commit's release-note fragment through the same native resolver the
 * commit-msg and hosted release gates use (`release-notes.ts fragment-for --message`), before any
 * expensive gate. Returns null when the repository keeps no changelog.d or the resolver accepts.
 */
export async function preflightCommitNotes(repo: string, messageFile: string, options: { env?: Record<string, string>; base?: string; deadline_s?: number } = {}): Promise<Finding | null> {
	const env = { ...process.env, ...(options.env ?? {}) } as Record<string, string>;
	const head = await run(["git", "-C", repo, "cat-file", "-e", "HEAD:changelog.d"], { deadline_s: 10, env });
	if (head.rc !== 0) return null;
	const resolver = notesResolverScript(repo);
	if (resolver === null) return unjudged("commit-notes", null, "release-notes resolver is unavailable; cannot judge the changelog fragment name");
	const judge = async (base: string | undefined): Promise<{ finding: Finding | null; verdict?: string; fragment?: string }> => {
		const args = ["bun", "run", "--no-env-file", "--config=/dev/null", resolver, "fragment-for", "--message", messageFile];
		if (base !== undefined) args.push("--base", base);
		const r = await run(args, { cwd: repo, env, deadline_s: options.deadline_s ?? NOTES_CHECK_DEADLINE_S, max_output_bytes: 1024 * 1024 });
		const stdout = text(r.stdout).trim();
		if (r.rc === 0) {
			try {
				const parsed: unknown = JSON.parse(stdout.split("\n").pop() ?? "");
				if (isRecord(parsed)) return { finding: null, ...(typeof parsed.verdict === "string" ? { verdict: parsed.verdict } : {}), ...(typeof parsed.fragment === "string" ? { fragment: parsed.fragment } : {}) };
			} catch {}
			return { finding: null };
		}
		const stderr = text(r.stderr).trim();
		let reason = "";
		try {
			const parsed: unknown = JSON.parse(stdout.split("\n").pop() ?? "");
			if (isRecord(parsed) && typeof parsed.reason === "string") reason = parsed.reason;
		} catch {}
		if (reason === "") reason = stderr.split("\n").map(line => line.trim()).filter(Boolean).pop() ?? `release-notes fragment-for exited ${String(r.rc)}`;
		reason = reason.replace(/^release-notes:\s*(?:REFUSED:\s*)?/, "");
		if (r.timed_out || r.rc === null) return { finding: unjudged("commit-notes", r.rc, `notes check exceeded ${options.deadline_s ?? NOTES_CHECK_DEADLINE_S}s: ${reason}`) };
		const expected = /changelog\.d\/[A-Za-z0-9._-]+\.md/.exec(reason)?.[0] ?? null;
		return {
			finding: {
				gate: "commit-notes", code: "NOTES_FRAGMENT", detail: reason,
				remedy: expected !== null
					? `write ${expected} with user-facing '- ' bullets (or add an own-line '[no-changelog] <reason>' waiver), then retry; no commit was created`
					: "write the changelog fragment the Bead trailer names (or add an own-line '[no-changelog] <reason>' waiver), then retry; no commit was created",
				fix: null, blocking: true,
			},
		};
	};
	const floor = await judge(options.base);
	if (floor.finding !== null) return floor.finding;
	if (floor.verdict !== "covered" || floor.fragment === undefined) return null;
	const changed = await run(["git", "-C", repo, "diff", "--cached", "--no-renames", "--name-only"], { deadline_s: 10, env });
	if (changed.rc === 0 && text(changed.stdout).split(/\r?\n/).map(line => line.trim()).includes(floor.fragment)) return null;
	const headCommit = await run(["git", "-C", repo, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { deadline_s: 10, env });
	if (headCommit.rc !== 0 || text(headCommit.stdout).trim() === "") return null;
	// The delta judge: an existing fragment on HEAD cannot cover this commit; it must add or modify one.
	return (await judge("HEAD")).finding;
}

const notesRefusal = (finding: Finding | null): LandNotesRefusal | null => finding === null ? null
	: { code: "LAND_COMMIT_NOTES_REFUSED", detail: finding.detail, remedy: finding.remedy };

/** NOTESNAME1: the path-mode save candidate is HEAD plus exactly `paths`; judge that index before holds/commit. */
export async function preflightLandNotesPaths(repo: string, message: string, paths: string[]): Promise<LandNotesRefusal | null> {
	const hasNotes = await run(["git", "-C", repo, "cat-file", "-e", "HEAD:changelog.d"], { deadline_s: 10 });
	if (hasNotes.rc !== 0) return null;
	const scratch = ownedTmp("land-notes-paths");
	try {
		const env = { GIT_INDEX_FILE: join(scratch.path, "index") };
		const read = await gitEnv(repo, ["read-tree", "HEAD"], env);
		if (read.rc !== 0) return { code: "LAND_COMMIT_NOTES_REFUSED", detail: `The changelog fragment check could not read HEAD: ${read.err || `git exited ${String(read.rc)}`}`, remedy: "Repair the repository and retry; nothing was committed." };
		const add = await gitEnv(repo, ["--literal-pathspecs", "add", "-A", "--", ...paths], env);
		if (add.rc !== 0) return { code: "LAND_COMMIT_NOTES_REFUSED", detail: `The changelog fragment check could not inspect the saved paths: ${add.err || `git exited ${String(add.rc)}`}`, remedy: "Repair the repository and retry; nothing was committed." };
		const messageFile = join(scratch.path, "message");
		writeFileSync(messageFile, message.endsWith("\n") ? message : `${message}\n`);
		return notesRefusal(await preflightCommitNotes(repo, messageFile, { env }));
	} finally { scratch.cleanup(); }
}

/** NOTESNAME1: judge an existing exact-parent candidate's own tree/message against its parent before holds/admission. */
export async function preflightLandNotesCandidate(repo: string, members: { candidate: string; base: string }[]): Promise<LandNotesRefusal | null> {
	for (const member of members) {
		const parentHasNotes = await gitEnv(repo, ["cat-file", "-e", `${member.base}:changelog.d`]);
		if (parentHasNotes.rc !== 0) continue;
		const message = await run(["git", "-C", repo, "show", "-s", "--format=%B", member.candidate], { deadline_s: 10, max_output_bytes: 1024 * 1024 });
		if (message.rc !== 0) return { code: "LAND_COMMIT_NOTES_REFUSED", detail: "The candidate commit message could not be read for the changelog fragment check", remedy: "Repair the repository and retry; nothing was committed." };
		const scratch = ownedTmp("land-notes-candidate");
		try {
			const reader = join(scratch.path, "reader");
			const init = await run(["git", "init", "-q", "-b", "main", reader], { cwd: scratch.path, deadline_s: 30 });
			if (init.rc !== 0) return { code: "LAND_COMMIT_NOTES_REFUSED", detail: "The changelog fragment check could not create its private candidate reader", remedy: "Repair the repository and retry; nothing was committed." };
			const gitDir = join(reader, ".git");
			const objects = await gitEnv(repo, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
			if (objects.rc !== 0 || objects.out === "") return { code: "LAND_COMMIT_NOTES_REFUSED", detail: "The changelog fragment check could not resolve the object store", remedy: "Repair the repository and retry; nothing was committed." };
			const objectsDir = objects.out;
			mkdirSync(join(gitDir, "objects", "info"), { recursive: true });
			const alternates = [objectsDir];
			try {
				for (const line of readFileSync(join(objectsDir, "info", "alternates"), "utf8").split(/\r?\n/).map(entry => entry.trim()).filter(Boolean))
					alternates.push(resolve(objectsDir, line));
			} catch {}
			writeFileSync(join(gitDir, "objects", "info", "alternates"), `${alternates.join("\n")}\n`);
			writeFileSync(join(gitDir, "HEAD"), `${member.base}\n`);
			const env = { GIT_DIR: gitDir, GIT_WORK_TREE: reader, GIT_INDEX_FILE: join(gitDir, "index") };
			const read = await gitEnv(repo, ["read-tree", member.candidate], env);
			if (read.rc !== 0) return { code: "LAND_COMMIT_NOTES_REFUSED", detail: `The changelog fragment check could not read the candidate tree: ${read.err || `git exited ${String(read.rc)}`}`, remedy: "Repair the repository and retry; nothing was committed." };
			const messageFile = join(scratch.path, "message");
			const body = text(message.stdout);
			writeFileSync(messageFile, body.endsWith("\n") ? body : `${body}\n`);
			const tags = await gitEnv(repo, ["tag", "--merged", member.base, "--list", "v*", "--sort=-v:refname"]);
			const tag = tags.rc === 0 ? tags.out.split(/\r?\n/).map(entry => entry.trim()).find(entry => /^v\d+\.\d+\.\d+$/.test(entry)) : undefined;
			let baseSha: string | undefined;
			if (tag !== undefined) {
				const sha = await gitEnv(repo, ["rev-parse", "--verify", `${tag}^{commit}`]);
				if (sha.rc === 0 && sha.out !== "") baseSha = sha.out;
			}
			const finding = await preflightCommitNotes(repo, messageFile, { env, ...(baseSha === undefined ? {} : { base: baseSha }) });
			if (finding !== null) return notesRefusal(finding);
		} finally { scratch.cleanup(); }
	}
	return null;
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
	let message = options.message;
	if (message === undefined) {
		const prepared = join(resolve(repo, (await git(repo, ["rev-parse", "--git-dir"])).out), "COMMIT_EDITMSG");
		message = existsSync(prepared) ? prepared : undefined;
	}
	const commitMsgMembers = members(hooksDir, "commit-msg");
	// NOTESNAME1: an isolated checkout can have no installed notes chain (ovnfs resolves a hookless
	// git dir, and a plain init template is not the kit gate). Judge the note filename natively
	// through the same resolver first, so the path refusal precedes expensive members and selftests.
	const hasNotesHook = commitMsgMembers.some(member => /commit-gate|commit-notes/.test(basename(member)));
	if (message !== undefined && !hasNotesHook) {
		const notes = await preflightCommitNotes(repo, message, { env });
		if (notes !== null) findings.push(notes);
	}
	for (const member of members(hooksDir, "pre-commit")) findings.push(...await judge(member, [], repo, env));
	if (message === undefined) {
		findings.push({ gate: "preflight", code: "NO_MESSAGE", detail: "no commit message to judge (pass --message FILE)", remedy: "write the message file, then preflight commit --message FILE", fix: null, blocking: true });
	} else {
		for (const member of commitMsgMembers) findings.push(...await judge(member, [message], repo, env));
	}
	findings.push(...await stagedSelftests(repo, tree.out, staged, env));
	return envelope("commit", null, snapshot, findings);
}

interface BeadView { id: string; status: string; assignee: string | null; createdBy: string | null; updated_at: string; createdAt: string; acceptance: AcceptanceItem[]; labels: string[]; reworkFeedback: string | null;
	/** Raw acceptance, description and comment bodies: the Supersedes: lines and the recorded original acceptance live there. */
	acceptanceText: string; description: string; commentTexts: string[]; comments: PriorArtCommentInput[];
	/** CLOSECHILD1: ids of direct parent-child dependents whose status is not terminal (closed/tombstone). */
	activeChildren: string[];
	/** CLOSECHILD1: why br show's dependent list could not be judged, or null when it was complete. */
	childEvidence: string | null }

/** CLOSEAUTHOR1: a background verifier closing under an actor (label, parent seat and session). */
export interface CloseVerifierIdentity { label: string; parent: string; session?: string }
export interface ChangeAuthorSet { names: string[]; sessions: string[] }
const sameCloseIdentity = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
function addCloseIdentity(list: string[], value: string): void {
	const v = value.trim();
	if (v !== "" && !list.some(x => sameCloseIdentity(x, v))) list.push(v);
}
function closeIdentityTokens(value: string): string[] {
	const head = value.split(/\.\s|\(|;/, 1)[0]?.trim() ?? "";
	return head.split(",").map(part => part.trim().split(/\s+/)[0] ?? "").filter(token => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(token));
}
function closeSessionTokens(value: string): string[] {
	const out: string[] = [], raw = value.trim();
	if (raw === "") return out;
	const fromUrl = /session_([A-Za-z0-9_-]+)/.exec(raw);
	if (fromUrl?.[1]) out.push(fromUrl[1]);
	const last = raw.replace(/\/+$/, "").split("/").pop() ?? "";
	if (last !== "" && !/\s/.test(last) && last.length <= 128) out.push(last);
	if (raw.length <= 128 && !/\s/.test(raw)) out.push(raw);
	return out;
}
const CLOSE_IDENTITY_KEYS = new Set(["agent", "agent-seat", "author", "author-seat", "authored-by", "builder", "builders", "builder-seat"]);
const CLOSE_SESSION_KEYS = new Set(["builder-session", "authored-session", "session", "claude-session"]);
const CLOSE_SHA_OR_DATE = /^(?:[0-9a-f]{7,64}(?:\s+[0-9a-f]{7,64})*|\d{4}-\d{2}-\d{2}.*)$/i;
/** CLOSEAUTHOR1: whether a commit message carries a `Bead:` trailer naming this bead (exact token). */
export function messageNamesBeadTrailer(message: string, bead: string): boolean {
	for (const line of message.split("\n")) {
		const m = /^Bead:[ \t]*(.+)$/i.exec(line);
		if (m && m[1]!.split(/[\s,]+/).some(id => sameCloseIdentity(id, bead))) return true;
	}
	return false;
}
/** CLOSEAUTHOR1: builder seats and builder sessions named by a commit message's identity trailers. */
export function changeAuthorsFromMessage(message: string): ChangeAuthorSet {
	const result: ChangeAuthorSet = { names: [], sessions: [] };
	for (const line of message.split("\n")) {
		const m = /^([A-Za-z][A-Za-z0-9-]*):[ \t]*(.*)$/.exec(line);
		if (!m) continue;
		const key = m[1]!.toLowerCase(), value = m[2]!.trim();
		if (value === "") continue;
		if (CLOSE_IDENTITY_KEYS.has(key)) for (const token of closeIdentityTokens(value)) addCloseIdentity(result.names, token);
		else if (CLOSE_SESSION_KEYS.has(key)) for (const token of closeSessionTokens(value)) addCloseIdentity(result.sessions, token);
		else if (key === "authored-on" && !CLOSE_SHA_OR_DATE.test(value)) for (const token of closeIdentityTokens(value)) addCloseIdentity(result.names, token);
	}
	return result;
}
/** CLOSEAUTHOR1: every seat/session named by commits carrying this bead's `Bead:` trailer, plus their git author. */
export async function changeAuthorsForBead(repo: string, bead: string, env: Record<string, string> = {}): Promise<ChangeAuthorSet> {
	const result: ChangeAuthorSet = { names: [], sessions: [] };
	try {
		const r = await run(["git", "-C", repo, "log", "--all", "--fixed-strings", `--grep=${bead}`, "--max-count=500", "--format=%H%x1f%an%x1f%B%x1e"], { deadline_s: 30, env, max_output_bytes: 4 * 1024 * 1024 });
		if (r.rc !== 0) return result;
		for (const record of text(r.stdout).split("\x1e")) {
			const [sha, author, ...rest] = record.replace(/^\n+/, "").split("\x1f");
			const message = rest.join("\x1f");
			if (sha === undefined || !messageNamesBeadTrailer(message, bead)) continue;
			if (author !== undefined) addCloseIdentity(result.names, author);
			const found = changeAuthorsFromMessage(message);
			for (const name of found.names) addCloseIdentity(result.names, name);
			for (const session of found.sessions) addCloseIdentity(result.sessions, session);
		}
	} catch { /* unreadable history has no commit authors; the bead's own self-close checks stand */ }
	return result;
}
/** CLOSEAUTHOR1: the one author-binding check shared by close preflight, verify, native close and the native guard. */
export function changeAuthorFindings(input: { actor: string | null; verifier?: CloseVerifierIdentity; bead: { assignee: string | null; createdBy: string | null }; change: ChangeAuthorSet }): { code: string; detail: string; remedy: string }[] {
	const out: { code: string; detail: string; remedy: string }[] = [];
	const remedy = "close under an identity that did not author the change; another seat holds the close";
	const actor = input.actor?.trim() ?? "", verifier = input.verifier;
	const authors = [...input.change.names];
	if (verifier !== undefined) {
		if (input.bead.assignee) addCloseIdentity(authors, input.bead.assignee);
		if (input.bead.createdBy) addCloseIdentity(authors, input.bead.createdBy);
	}
	if (actor !== "" && input.change.names.some(name => sameCloseIdentity(name, actor))) out.push({ code: "ACTOR_IS_AUTHOR", detail: `closer actor ${JSON.stringify(actor)} authored the bead-trailer change commits`, remedy });
	if (verifier !== undefined) {
		const label = verifier.label?.trim() ?? "", parent = verifier.parent?.trim() ?? "", session = verifier.session?.trim() ?? "";
		const match = (value: string) => authors.find(name => value !== "" && sameCloseIdentity(name, value));
		const labelWho = match(label); if (labelWho !== undefined) out.push({ code: "LABEL_IS_AUTHOR", detail: `background label ${JSON.stringify(label)} must differ from the author ${JSON.stringify(labelWho)}`, remedy });
		const parentWho = match(parent); if (parentWho !== undefined) out.push({ code: "PARENT_IS_AUTHOR", detail: `parent seat ${JSON.stringify(parent)} must differ from the author ${JSON.stringify(parentWho)}`, remedy });
		const actorWho = match(actor); if (actorWho !== undefined && !out.some(f => f.code === "ACTOR_IS_AUTHOR")) out.push({ code: "ACTOR_IS_AUTHOR", detail: `recorder ${JSON.stringify(actor)} must differ from the author ${JSON.stringify(actorWho)}`, remedy });
		if (session !== "" && input.change.sessions.some(value => sameCloseIdentity(value, session))) out.push({ code: "SESSION_IS_AUTHOR", detail: `background verifier session ${JSON.stringify(session)} must differ from the builder session`, remedy });
	}
	return out;
}

/** PREFLIGHTGAP1: the deadline for the in_review admission child. */
/** PREFLIGHTGAP1: the deadline for the in_review admission child. */
const AC_PHASE_DEADLINE_S = 20;

/**
 * PREFLIGHTGAP1 (ompkit-t7cn7.14): `preflight in-review` promises every check the transition will face, so it
 * runs the act's own predicate - `scripts/ac_phase.py` `in_review_admission`, the one `br-update-lint.py` calls
 * - rather than a second copy of the rule. A missing script, a missing python or an unreadable answer is
 * UNJUDGED (blocking), never OK.
 */
async function acPhaseAdmission(repo: string, bead: BeadView, env: Record<string, string>, script: string | null): Promise<Finding[]> {
	if (script === null)
		return [unjudged("ac-phase", null, "scripts/ac_phase.py is absent, so the in_review admission could not be judged")];
	let r;
	try {
		// The bead travels as argv[2], never on stdin: the payload is then a literal the pysafe ratchet can
		// read, and the child reads no unbounded stream. It is one bead, so the argument stays far under the
		// platform's limit.
		const payload = JSON.stringify({ id: bead.id, created_at: bead.createdAt, acceptance_criteria: bead.acceptanceText });
		r = await run(["python3", "-I", "-B", "-c", `
import json, runpy, sys
check = runpy.run_path(sys.argv[1])["in_review_admission"]
print(json.dumps(check(json.loads(sys.argv[2]))))
`, script, payload], {
			cwd: repo, env, deadline_s: AC_PHASE_DEADLINE_S, max_output_bytes: 65536,
		});
	} catch (error) {
		return [unjudged("ac-phase", null, `the admission child could not run: ${error instanceof Error ? error.message : String(error)}`)];
	}
	if (r.timed_out) return [unjudged("ac-phase", r.rc, `exceeded ${AC_PHASE_DEADLINE_S}s`)];
	if (r.truncated || r.total_truncated) return [unjudged("ac-phase", r.rc, "the admission answer was truncated")];
	if (r.rc !== 0 || r.killed) return [unjudged("ac-phase", r.rc, text(r.stderr).trim().split("\n").at(-1) ?? "")];
	let doc: unknown;
	try { doc = JSON.parse(text(r.stdout)); } catch {
		return [unjudged("ac-phase", r.rc, "the admission answer was not JSON")];
	}
	if (!isRecord(doc) || typeof doc.enforced !== "boolean" || !Array.isArray(doc.refusals))
		return [unjudged("ac-phase", r.rc, "the admission answer lacks an enforcement decision or refusal list")];
	if (!doc.enforced) {
		if (doc.refusals.length !== 0 || typeof doc.notice !== "string" || !doc.notice.startsWith("AC_PHASE_LEGACY "))
			return [unjudged("ac-phase", r.rc, "the admission answer has a contradictory legacy decision")];
		return [{ gate: "br-policy", code: "AC_PHASE_LEGACY", detail: doc.notice,
			remedy: "no action: the phase gates do not apply to this bead", fix: null, blocking: false }];
	}
	if (doc.notice !== null)
		return [unjudged("ac-phase", r.rc, "enforced phase admission cannot carry a legacy notice")];
	const out: Finding[] = [];
	for (const row of doc.refusals) {
		if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || !row[0]
			|| typeof row[1] !== "string" || !row[1])
			return [unjudged("ac-phase", r.rc, "the admission answer held a malformed refusal row")];
		out.push({
			gate: "br-policy", code: row[0], detail: row[1],
			remedy: row[0] === "AC_UNTICKED_BUILD_LANDED"
				? "tick each [build]/[landed] box once its command is proven, then retry"
				: "give every acceptance box exactly one phase tag, then retry",
			fix: null, blocking: true,
		});
	}
	return out;
}

/** Use the target rule first; Bun's compiled module path is not the installed package. */
function acPhaseScript(repo: string): string | null {
	const helper = "scripts/ac_phase.py";
	try {
		for (const candidate of [join(repo, helper), join(import.meta.dir, "..", helper)]) {
			if (existsSync(candidate)) return statSync(candidate).isFile() ? candidate : null;
		}
		return resolveReleaseFile(helper, releaseRoot(process.execPath));
	} catch {
		return null;
	}
}

/** One checklist item with the number br gives it; `text` is what follows the checkbox, so ticking keeps it. */
interface AcceptanceItem { index: number; checked: boolean; text: string }
const acceptanceItems = (acceptance: string): AcceptanceItem[] =>
	checklistLines(acceptance).filter(item => item !== null).map((item, i) => ({ index: i + 1, ...item }));
const boxLetter = (text: string) => /^\[([a-z])\]/.exec(text)?.[1] ?? null;

/**
 * The acceptance recorded before a scope change: the first `## Original acceptance` section of the description
 * (written by `omp-kit verify` when it moves boxes out), or null when the bead records none.
 */
function recordedOriginalAcceptance(description: string): AcceptanceItem[] | null {
	const lines = description.split("\n");
	const start = lines.findIndex(l => /^##\s+Original acceptance\b/.test(l.trim()));
	if (start < 0) return null;
	const section = lines.slice(start + 1);
	const end = section.findIndex(l => /^##\s/.test(l.trim()));
	const boxes = acceptanceItems((end < 0 ? section : section.slice(0, end)).join("\n"));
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
		const same = bead.acceptance.find(c => c.text === box.text);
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
	const argv = claim ? [env.BR_REAL || "br", ...readOnlyBrArgs(args), ...db] : ["br", ...readOnlyBrArgs(args)];
	const r = await runTrackerRead(argv, {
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
		const argv = claim ? [env.BR_REAL || "br", ...readOnlyBrArgs(["where", ...(env.BEADS_DB ? ["--db", env.BEADS_DB] : [])])] : ["br", ...readOnlyBrArgs(["where"])];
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
	const acceptance = acceptanceItems(acText);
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
	const comments: PriorArtCommentInput[] = (Array.isArray(b.comments) ? b.comments : []).flatMap(c => {
		if (!c || typeof c !== "object" || Array.isArray(c)) return [];
		const record = c as Record<string, unknown>;
		const text = typeof record.text === "string" ? record.text : typeof record.body === "string" ? record.body : "";
		if (!text) return [];
		const item: PriorArtCommentInput = { text };
		if (typeof record.author === "string") item.author = record.author;
		if (typeof record.created_at === "string") item.created_at = record.created_at;
		else if (typeof record.timestamp === "string") item.timestamp = record.timestamp;
		return [item];
	});
	// CLOSECHILD1: only direct parent-child dependents count; related, outgoing blocking and other ids are not children.
	// A terminal child (closed or tombstone) is inactive, mirroring native br's close guard. Anything unreadable is UNKNOWN.
	const activeChildren: string[] = [];
	let childEvidence: string | null = null;
	if (b.dependents !== undefined && b.dependents !== null) {
		if (!Array.isArray(b.dependents)) childEvidence = "br show returned dependents that are not a list";
		else for (const dep of b.dependents) {
			if (!isRecord(dep)) { childEvidence = "br show returned a dependent that is not an object"; break; }
			if (typeof dep.dependency_type !== "string") { childEvidence = "a dependent has no dependency_type"; break; }
			if (dep.dependency_type !== "parent-child") continue;
			if (typeof dep.id !== "string" || dep.id === "") { childEvidence = "a parent-child dependent has no id"; break; }
			if (typeof dep.status !== "string" || dep.status === "") { childEvidence = `parent-child dependent ${dep.id} has no status`; break; }
			if (dep.status !== "closed" && dep.status !== "tombstone") activeChildren.push(dep.id);
		}
	}
	return { id: String(b.id), status: String(b.status), assignee: typeof b.assignee === "string" && b.assignee ? b.assignee : null, createdBy: typeof b.created_by === "string" && b.created_by ? b.created_by : null,
		updated_at: String(b.updated_at ?? ""), createdAt: String(b.created_at ?? ""), acceptance, labels: Array.isArray(b.labels) ? b.labels.map(String) : [], reworkFeedback,
		acceptanceText: acText, description: typeof b.description === "string" ? b.description : "", commentTexts, comments, activeChildren, childEvidence };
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

interface BlockingDependency { issue_id: string; depends_on_id: string; type: string; status: string }

/** CLAIMDEP1: judge `br dep list <id> --type blocks --json` evidence; any unreadable shape refuses the claim. */
function decodeBlockingDependencies(value: unknown, id: string): { dependencies: BlockingDependency[]; error: string | null } {
	if (!Array.isArray(value)) return { dependencies: [], error: "br dep list returned a non-list" };
	const dependencies: BlockingDependency[] = [];
	for (let index = 0; index < value.length; index++) {
		const row = value[index];
		if (!isRecord(row)) return { dependencies: [], error: `br dep list row ${index} is not an object` };
		if (typeof row.issue_id !== "string" || row.issue_id !== id) return { dependencies: [], error: `br dep list row ${index} names a different issue` };
		if (typeof row.depends_on_id !== "string" || row.depends_on_id === "") return { dependencies: [], error: `br dep list row ${index} has no prerequisite id` };
		if (typeof row.type !== "string" || row.type === "") return { dependencies: [], error: `br dep list row ${index} has no dependency type` };
		if (typeof row.status !== "string" || row.status === "") return { dependencies: [], error: `br dep list row ${index} has no status` };
		dependencies.push({ issue_id: row.issue_id, depends_on_id: row.depends_on_id, type: row.type, status: row.status });
	}
	return { dependencies, error: null };
}


/** The tracker transition predicates, every one judged, none applied. */

export async function preflightBead(act: Exclude<PreflightAct, "commit" | "publish" | "scratch-release">, repo: string, id: string, options: { actor?: string; env?: Record<string, string>; read?: TrackerRead; fetch?: PriorArtFetcher; now?: Date; transcripts?: string[]; commitRepo?: string; verifier?: CloseVerifierIdentity } = {}): Promise<Envelope> {
	const env = { ...process.env, ...(options.env ?? {}) } as Record<string, string>;
	const claim = act === "claim";
	const read = options.read ?? ((args: string[]) => readTracker(repo, env, act === "claim" ? args : [...args, "--no-auto-import", "--no-auto-flush"], claim));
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
				const verdicts = await Promise.all(comments.flatMap(comment => comment && typeof comment === "object" && "text" in comment && typeof comment.text === "string"
					? [verifyPriorArtComment(comment.text, { fetch: options.fetch, now: options.now })] : []));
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
		if (actor) {
			const slot = podSlotCandidate(env, actor, id);
			if (slot.candidate && !bead.labels.includes("admission-test"))
				push("POD_SLOT_CANDIDATE", slot.detail, "use an admitted slot or run the slot's declared admission-test bead (label admission-test); claim refused before any claim");
		}
		for (const finding of evaluatePriorArtClaim({
			beadId: bead.id, description: bead.description, comments: bead.comments, actor: actor ?? "",
			env: options.env ?? {}, now: options.now, transcripts: options.transcripts,
		})) push(finding.code, finding.detail, finding.remedy);
		// CLAIMDEP1 (ompkit-1ra0d.254.9.1): the native blocks edges are a prerequisite of the claim.
		// A resolved prerequisite is closed or tombstone (native activeStatus); any other status is
		// unresolved, an informational edge is not a hard prerequisite, and unreadable evidence is UNJUDGED.
		try {
			const dependencyValue = await read(["dep", "list", id, "--type", "blocks", "--json"]);
			const decoded = decodeBlockingDependencies(dependencyValue, id);
			if (decoded.error !== null) f.push(unjudged("br", null, `the blocking dependencies of ${id} could not be judged: ${decoded.error}`));
			else for (const dep of decoded.dependencies) {
				if (dep.type !== "blocks") continue;
				if (dep.status === "closed" || dep.status === "tombstone") continue;
				push("BLOCKED_BY_DEPENDENCY", `${id} has unresolved blocking prerequisite ${dep.depends_on_id} (status ${dep.status})`,
					"finish or resolve the prerequisite before claiming this bead; native br still reports an unresolved blocks edge");
			}
		} catch (error) {
			f.push(unjudged("br", null, `the blocking dependencies of ${id} could not be read: ${error instanceof Error ? error.message : String(error)}`));
		}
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
			let held: string[] = [];
			try {
				// WIPLIMIT1 (ompkit-5kon1): rework counts toward the limit, so the
				// status filter names both holding states (`--status` repeats).
				const result = await read(["list", "--assignee", actor, "--status", "in_progress", "--status", "rework", "--json"]);
				const rows = Array.isArray(result) ? result : result && typeof result === "object" && "issues" in result ? result.issues : null;
				held = Array.isArray(rows)
					? rows.map((row) => (row !== null && typeof row === "object" && "id" in row && typeof row.id === "string" ? row.id : "")).filter((id) => id !== "")
					: [];
			} catch { /* unreadable list: not a finding about this bead */ }
			// WIPCLAIM1 (ompkit-md565) set the per-seat limit; WIPLIMIT1 (ompkit-5kon1) raises it to 5
			// in-progress beads per seat, read from the project's policy (`wip_limit:` in
			// .beads/policy.yaml) or OMP_KIT_WIP_LIMIT, so the sixth claim is refused at claim
			// time and the chief's after-the-fact WIP_OVER page is a backstop, not the only control.
			const limit = await wipLimit(repo, env);
			// WIPCOVER1 (ompkit-y1yss): the target itself is never a new holding. The real
			// `br list --assignee <actor> --status in_progress` includes an in_progress target
			// assigned to the actor (measured 2026-12-16), so counting it refuses a reclaim of
			// the seat's own bead - the exact case the md565 pitfalls forbid. A sixth DISTINCT
			// bead still refuses: it is not in the list, so the count is unchanged for it.
			const others = held.filter((heldId) => heldId !== id);
			if (others.length >= limit) push("SEAT_BUSY", `${actor} already holds ${others.length} in_progress bead(s) besides ${id} (limit ${limit}): ${others.slice(0, 8).join(", ")}`,
				`finish or release one before claiming another; the limit is ${limit} per seat (wip_limit in .beads/policy.yaml, or OMP_KIT_WIP_LIMIT)`);
		}
		// CLAIMWITNESS1 (ompkit-jxgpxy): judge planted [build] witnesses against the current parent tree at claim.
		if (/\bplanted\s*:/i.test(bead.acceptanceText)) f.push(...await (await import("./claim-witness.ts")).claimWitnessFindings(repo, bead.acceptanceText, env));
	}
	if (act === "in-review") {
		if (bead.status !== "in_progress") push("NOT_IN_PROGRESS", `${id} is ${bead.status}`, "only an in_progress bead moves to in_review");
		if (bead.acceptance.length === 0) push("NO_ACCEPTANCE", `${id} has no acceptance checklist`, "write `- [ ] [a] [landed] ...` boxes citing replayable commands");
		const descoped = descopedBoxes(bead);
		if (descoped.length) f.push({ gate: "br-policy", code: "ACCEPTANCE_DESCOPED", detail: `${id} no longer holds its original acceptance as written: ${descoped.join(", ")}`,
			remedy: "restore each box, or declare the intended change with a `Supersedes: [<letter>]` line in the acceptance, description or a bead comment", fix: null, blocking: false });
		for (const finding of await acPhaseAdmission(repo, bead, env, acPhaseScript(repo))) f.push(finding);
		push("TRANSITION_COMMENT", "in_review requires --transition-comment", "pass --transition-comment naming export sha and the exact commands", ["br", "update", id, "--status", "in_review", "--transition-comment", "<DONE line>"]);
	}
	if (act === "close") {
		if (bead.childEvidence !== null) f.push(unjudged("br", null, `the direct parent-child children of ${id} could not be judged: ${bead.childEvidence}`));
		else if (bead.activeChildren.length > 0) push(CLOSE_CHILDREN_CODE, `${id} has ${bead.activeChildren.length} active direct parent-child child(ren): ${bead.activeChildren.join(", ")}`,
			"close or resolve every direct child first; native br refuses the parent close while a child is not closed or tombstone");
		if (bead.status !== "in_review") push("NOT_IN_REVIEW", `${id} is ${bead.status}`, "a bead closes from in_review only");
		if (actor && bead.assignee && bead.assignee === actor) push("SELF_CLOSE", `${id} is assigned to ${actor}`, "a non-author closes; spawn a background verifier and hand the verdict to a peer");
		const change = await changeAuthorsForBead(options.commitRepo ?? repo, id, env);
		for (const found of changeAuthorFindings({ actor, verifier: options.verifier, bead, change })) push(found.code, found.detail, found.remedy);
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
