import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// CHANGELOG.md follows the upstream oh-my-pi shape (can1357/oh-my-pi AGENTS.md "## Changelog",
// scripts/release.ts, scripts/ci-release-notes.ts): entries live under `## [Unreleased]` in
// `### Breaking Changes|Added|Changed|Fixed|Removed` buckets; a release promotes them to
// `## [X.Y.Z] - YYYY-MM-DD`; released sections are immutable; the GitHub release body is generated
// from those sections. changelog.d/<bead>.md fragments are this fleet's merge-safe inbox for
// [Unreleased] (concurrent agents never conflict on one file): `fold` drains them into it.
type Options =
	| { mode: "check"; baseRef: string; head: string; tagged: boolean }
	| { mode: "product-beads"; baseRef: string; head: string; baseCommit?: string }
	| { mode: "fold"; write: boolean }
	| { mode: "promote"; version: string; date: string; write: boolean }
	| { mode: "source"; baseTag: string; head: string; version: string; output: string; historyFile?: string }
	| { mode: "notes"; version: string; floor?: string; ref?: string; output?: string }
	| { mode: "fragment-for"; bead?: string; message?: string; base?: string }
	| { mode: "catch-up"; baseTag: string; throughTag: string; head: string; output?: string; nextVersion?: string }
	| { mode: "residual"; released: string; current: string };
type Fragment = { path: string; content: string; pr?: string };
type UnreleasedLine = { lineNumber: number; text: string; pr?: string };
type UnreleasedSection = {
	lines: string[];
	unreleasedIndex: number;
	nextHeadingIndex: number;
	preservedComments: string[];
	entries: UnreleasedLine[];
};
type ReleaseHistory = {
	mergedPrs: string[];
	fragments: Fragment[];
	byPr: Map<string, Fragment>;
	unreleasedByPr: Map<string, UnreleasedLine>; waivedPrs: Map<string, string>;
	directCommits: DirectCommitCoverage[];
};
type DirectCommitCoverage =
	| { hash: string; bead: string; fragment: Fragment }
	| { hash: string; noChangelogReason: string };
/** One direct commit judged by the notes rule (release check/source and the commit-msg member). */
type CommitVerdict =
	| { verdict: "exempt" }
	| { verdict: "waived"; reason: string }
	| { verdict: "covered"; bead: string; fragment: Fragment }
	| { verdict: "refused"; reason: string };
type Git = (args: string[]) => string;
type MergedPull = (number: string, merge: string) => Promise<unknown>;
/** One changelog entry: a `- ` line plus its indented continuation lines. */
type Entry = string[];
type SectionBody = { comments: string[]; leading: Entry[]; categories: Map<string, Entry[]> };

const CATEGORY_ORDER = ["Breaking Changes", "Added", "Changed", "Fixed", "Removed"] as const;
const DEFAULT_CATEGORY = "Changed";
const UNRELEASED_HEADING = /^## (?:\[Unreleased\]|Unreleased)[ \t]*$/;
const VERSION_HEADING = /^## \[?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\]?(?:[ \t]+(?:-|—)[ \t]+(\d{4}-\d{2}-\d{2}))?[ \t]*$/;
const CATEGORY_HEADING = /^### (\S.*?)[ \t]*$/;
const FRAGMENT_NAME = /^[a-z0-9]+(?:[.-][a-z0-9]+)*\.md$/;
const FRAGMENT_PATH = /^changelog\.d\/[a-z0-9]+(?:[.-][a-z0-9]+)*\.md$/;
const SHIPPED_PATH = /^(?:src|rules|scripts|extensions|installer)\//;
const STABLE_TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const BEAD_SLUG = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const MIN_PRODUCT_BEADS = 1;
const PRODUCT_ROOTS: Readonly<Record<string, true>> = { src: true, rules: true, scripts: true, extensions: true, installer: true, skills: true, policy: true, docs: true };
const EVIDENCE_DIRS: Readonly<Record<string, true>> = { tests: true, test: true, fixtures: true, fixture: true, evidence: true, reports: true };
/** `git commit --verbose` appends the diff below this line; git drops it from the message. */
const SCISSORS = "# ------------------------ >8 ------------------------";
/** The commit-msg member prints this refusal; bound it (git error text can be long). */
const FRAGMENT_FOR_MESSAGE_BYTES = 4096;
const POINTER = "<!-- New notes go in changelog.d/<bead>.md (optional first line `### Added|Changed|Fixed|Removed|Breaking Changes`); the release train folds them here. -->";
/** A refusal is a verdict, not a crash: exit 4, the release train's fail-closed convention. */
class Refusal extends Error {} function fail(reason: string): never { throw new Error(reason); } function refuse(reason: string): never { throw new Refusal(reason); }
export type MergeHistoryEntry = { merge: string; parents: string[]; changelogPaths: string[] }; export function loadMergeHistory(path: string): Map<string, MergeHistoryEntry> {
	let merges: unknown; try { merges = (JSON.parse(readFileSync(path, "utf8")) as { merges?: unknown } | null)?.merges; } catch { fail(`RELEASE_NOTES_HISTORY_UNAVAILABLE: cannot read merge history file ${path}`); } if (!Array.isArray(merges)) fail(`RELEASE_NOTES_HISTORY_UNAVAILABLE: ${path} has no merges array`);
	const result = new Map<string, MergeHistoryEntry>(); for (const entry of merges) { const e = entry as { merge?: unknown; parents?: unknown; changelog_paths?: unknown } | null; if (!e || typeof e.merge !== "string" || !Array.isArray(e.parents) || !e.parents.every(p => typeof p === "string") || !Array.isArray(e.changelog_paths) || !e.changelog_paths.every(p => typeof p === "string")) fail(`RELEASE_NOTES_HISTORY_UNAVAILABLE: ${path} has a malformed merge entry`); result.set(e.merge, { merge: e.merge, parents: e.parents, changelogPaths: e.changelog_paths }); } return result;
}
if (import.meta.main) try { await run(); } catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	const bounded = process.argv[2] === "fragment-for" && message.length > FRAGMENT_FOR_MESSAGE_BYTES
		? `${message.slice(0, FRAGMENT_FOR_MESSAGE_BYTES)} [truncated]` : message;
	console.error(`release-notes: ${error instanceof Refusal ? "REFUSED: " : ""}${bounded}`);
	process.exitCode = error instanceof Refusal ? 4 : 1;
}

function worktreeRoot(): string {
	const rootResult = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
		cwd: process.cwd(), stdout: "pipe", stderr: "pipe",
	});
	if (rootResult.exitCode !== 0) fail(`not in a Git worktree: ${rootResult.stderr.toString().trim()}`);
	return resolve(rootResult.stdout.toString().trim());
}

function requireProductBase(git: Git, gitOk: (args: string[]) => boolean, tag: string, base: string, head: string): void {
	let kind: string;
	try {
		kind = git(["cat-file", "-t", base]);
	} catch {
		fail(`RELEASE_BASE_UNVERIFIED: ${tag} at ${base} is not a readable object`);
	}
	// The hosted object itself must be a commit; do not peel or substitute a local tag.
	if (kind !== "commit" || !gitOk(["merge-base", "--is-ancestor", base, head]))
		fail(`RELEASE_BASE_UNVERIFIED: ${tag} at ${base} is not a commit ancestor of ${head}`);
}

async function run(): Promise<void> {
	const options = parseArguments(process.argv.slice(2));
	// The history-only floor works in bare mirrors as well as worktrees.
	const root = options.mode === "product-beads" ? process.cwd() : worktreeRoot();
	const exactBase = options.mode === "product-beads" ? options.baseCommit : undefined;
	if (exactBase !== undefined && (process.env.GIT_ALLOW_PROTOCOL !== "" || process.env.GIT_NO_REPLACE_OBJECTS !== "1"))
		fail("RELEASE_BASE_UNVERIFIED: exact base requires the local-only release-notes.sh entrypoint");
	const gitRaw: Git = (args) => {
		const child = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
		const stdout = child.stdout.toString();
		const stderr = child.stderr.toString();
		if (child.exitCode !== 0) fail(`git ${args.join(" ")} failed (${child.exitCode}): ${stdout}${stderr}`);
		return stdout;
	};
	const git: Git = (args) => gitRaw(args).trimEnd();
	const gitOk = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root, stdout: "ignore", stderr: "ignore" }).exitCode === 0;

	if (options.mode === "fold") return runFold(root, options.write);
	if (options.mode === "promote") return runPromote(root, options);
	if (options.mode === "notes") return runNotes(root, options, gitRaw);
	if (options.mode === "source") return runSourceNotes(root, options, git, gitRaw, gitOk, options.historyFile ? loadMergeHistory(options.historyFile) : undefined);
	if (options.mode === "fragment-for") return runFragmentFor(options, git, gitRaw, gitOk);
	if (options.mode === "catch-up") return runCatchUp(options, git, gitRaw, gitOk);
	if (options.mode === "residual") return runResidual(options);

	const baseRef = options.mode === "product-beads" ? `refs/tags/${options.baseRef}` : options.baseRef;
	const base = exactBase ?? git(["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`]);
	const head = git(["rev-parse", "--verify", "--end-of-options", `${options.head}^{commit}`]);
	if (exactBase !== undefined) {
		requireProductBase(git, gitOk, options.baseRef, base, head);
	} else if (git(["merge-base", base, head]) !== base) {
		fail(`base tag ${options.baseRef} is not an ancestor of ${options.head}`);
	}
	if (options.mode === "product-beads") {
		const beads = collectProductBeads(git, gitRaw, gitOk, base, head);
		const remaining = Math.max(0, MIN_PRODUCT_BEADS - beads.length);
		console.log(JSON.stringify({ base_tag: options.baseRef, base_sha: base, source_sha: head,
			minimum: MIN_PRODUCT_BEADS, count: beads.length, remaining, beads }));
		if (remaining !== 0) refuse(`RELEASE_PRODUCT_FLOOR: ${beads.length}/${MIN_PRODUCT_BEADS} product beads; land ${remaining} more before cutting`);
		return;
	}
	const history = await collectHistory(git, gitRaw, gitOk, base, head, options.baseRef, options.head,
		options.tagged ? githubMergedPulls(git, gitOk) : undefined);
	console.log(`OK: ${history.mergedPrs.length} merged PRs and ${history.directCommits.length} direct commits have release-note coverage in ${options.baseRef}..${options.head}`);
	for (const pr of history.mergedPrs) {
		const fragment = history.byPr.get(pr);
		if (fragment) {
			console.log(`PR #${pr} covered by ${fragment.path}: ${fragment.content}`);
		} else {
			const waived = history.waivedPrs.get(pr), line = history.unreleasedByPr.get(pr);
			console.log(waived !== undefined ? `PR #${pr} covered by [no-changelog]: ${waived}` : line ? `PR #${pr} covered by CHANGELOG.md:${line.lineNumber} (Unreleased): ${line.text.trim()}` : `PR #${pr} covered by the release section in CHANGELOG.md`);
		}
	}
	for (const commit of history.directCommits) {
		if ("noChangelogReason" in commit) {
			console.log(`Direct commit ${commit.hash} covered by [no-changelog]: ${commit.noChangelogReason}`);
		} else {
			console.log(`Direct commit ${commit.hash} (Bead: ${commit.bead}) covered by ${commit.fragment.path}`);
		}
	}
}

function parseArguments(args: string[]): Options {
	const usage = "Usage: release-notes.sh check (--base-tag vX.Y.Z | --base-ref REF) --head REF | product-beads --base-tag vX.Y.Z --head REF [--base-commit SHA] | source --base-tag vX.Y.Z --head REF --version X.Y.Z --output PATH | fold [--write] | promote --version X.Y.Z --date YYYY-MM-DD [--write] | notes --version X.Y.Z [--floor X.Y.Z] [--ref REF] [--output PATH] | fragment-for (--bead ID | --message FILE) [--base REF] | catch-up --base-tag vX.Y.Z --through-tag vX.Y.Z --head REF [--output DIR] [--next-version X.Y.Z] | residual --released FILE --current FILE";
	const mode = args[0];
	if (mode === "check") {
		const values = parseFlags(args.slice(1), { "--base-tag": "value", "--base-ref": "value", "--head": "value" }, usage);
		const tagged = values.has("--base-tag");
		if (tagged === values.has("--base-ref")) fail(usage);
		const baseRef = requiredValue(values, tagged ? "--base-tag" : "--base-ref", usage);
		const head = requiredValue(values, "--head", usage);
		if (tagged) validateBaseTag(baseRef, usage);
		return { mode, baseRef, head, tagged };
	}
	if (mode === "product-beads") {
		const values = parseFlags(args.slice(1), { "--base-tag": "value", "--head": "value", "--base-commit": "value" }, usage);
		const baseRef = requiredValue(values, "--base-tag", usage);
		const baseCommit = values.has("--base-commit") ? requiredValue(values, "--base-commit", usage) : undefined;
		if (!STABLE_TAG.test(baseRef) || (baseCommit !== undefined && !/^[0-9a-f]{40}$/.test(baseCommit))) fail(usage);
		return { mode, baseRef, head: requiredValue(values, "--head", usage), ...(baseCommit === undefined ? {} : { baseCommit }) };
	}
	if (mode === "source") {
		const values = parseFlags(args.slice(1), { "--base-tag": "value", "--head": "value", "--version": "value", "--output": "value", "--history-file": "value" }, usage);
		const baseTag = requiredValue(values, "--base-tag", usage);
		const head = requiredValue(values, "--head", usage);
		const version = requiredValue(values, "--version", usage);
		const output = requiredValue(values, "--output", usage);
		validateBaseTag(baseTag, usage);
		if (!isStableVersion(version)) fail(usage);
		const historyFile = values.get("--history-file");
		return { mode, baseTag, head, version, output, ...(historyFile === undefined ? {} : { historyFile: String(historyFile) }) };
	}
	if (mode === "fold") {
		const values = parseFlags(args.slice(1), { "--write": "boolean" }, usage);
		return { mode, write: values.get("--write") === true };
	}
	if (mode === "promote") {
		const values = parseFlags(args.slice(1), { "--version": "value", "--date": "value", "--write": "boolean" }, usage);
		const version = requiredValue(values, "--version", usage);
		const date = requiredValue(values, "--date", usage);
		if (!isStableVersion(version) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(usage);
		const parsedDate = new Date(`${date}T00:00:00.000Z`);
		if (Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) fail("release date must be a real YYYY-MM-DD date");
		return { mode, version, date, write: values.get("--write") === true };
	}
	if (mode === "notes") {
		const values = parseFlags(args.slice(1), { "--version": "value", "--floor": "value", "--ref": "value", "--output": "value" }, usage);
		const version = requiredValue(values, "--version", usage);
		if (!isStableVersion(version)) fail(usage);
		const options: Extract<Options, { mode: "notes" }> = { mode, version };
		const floor = values.get("--floor");
		if (typeof floor === "string") {
			if (!isStableVersion(floor)) fail(usage);
			options.floor = floor;
		}
		const ref = values.get("--ref");
		if (typeof ref === "string") options.ref = ref;
		const output = values.get("--output");
		if (typeof output === "string") options.output = output;
		return options;
	}
	if (mode === "fragment-for") {
		const values = parseFlags(args.slice(1), { "--bead": "value", "--message": "value", "--base": "value" }, usage);
		const bead = values.get("--bead");
		const message = values.get("--message");
		if ((typeof bead === "string") === (typeof message === "string")) fail(usage);
		const options: Extract<Options, { mode: "fragment-for" }> = { mode };
		if (typeof bead === "string") options.bead = bead;
		if (typeof message === "string") options.message = message;
		const base = values.get("--base");
		if (typeof base === "string") options.base = base;
		return options;
	}
	if (mode === "residual") {
		const values = parseFlags(args.slice(1), { "--released": "value", "--current": "value" }, usage);
		return { mode, released: requiredValue(values, "--released", usage), current: requiredValue(values, "--current", usage) };
	}
	if (mode === "catch-up") {
		const values = parseFlags(args.slice(1), { "--base-tag": "value", "--through-tag": "value", "--head": "value", "--output": "value", "--next-version": "value" }, usage);
		const baseTag = requiredValue(values, "--base-tag", usage);
		const throughTag = requiredValue(values, "--through-tag", usage);
		if (!STABLE_TAG.test(baseTag) || !STABLE_TAG.test(throughTag)) fail(usage);
		const head = values.get("--head");
		const options: Extract<Options, { mode: "catch-up" }> = { mode, baseTag, throughTag, head: typeof head === "string" ? head : "HEAD" };
		const output = values.get("--output");
		if (typeof output === "string") options.output = output;
		const nextVersion = values.get("--next-version");
		if (typeof nextVersion === "string") {
			if (!isStableVersion(nextVersion) || compareVersions(nextVersion, throughTag.slice(1)) <= 0) fail("--next-version must be a stable version newer than --through-tag");
			options.nextVersion = nextVersion;
		}
		return options;
	}
	return fail(usage);
}

function parseFlags(args: string[], allowed: Record<string, "value" | "boolean">, usage: string): Map<string, string | true> {
	const values = new Map<string, string | true>();
	for (let index = 0; index < args.length;) {
		const flag = args[index]!;
		if (!Object.prototype.hasOwnProperty.call(allowed, flag) || values.has(flag)) fail(usage);
		if (allowed[flag] === "boolean") {
			values.set(flag, true);
			index++;
			continue;
		}
		const value = args[index + 1];
		if (value === undefined || value.length === 0 || value.startsWith("--")) fail(usage);
		values.set(flag, value);
		index += 2;
	}
	return values;
}

function requiredValue(values: Map<string, string | true>, flag: string, usage: string): string {
	const value = values.get(flag);
	if (typeof value !== "string" || value.length === 0) fail(usage);
	return value;
}

function validateBaseTag(baseTag: string, usage: string): void {
	if (!/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(baseTag)) fail(usage);
}

function isStableVersion(value: string): boolean {
	return /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value);
}

function compareVersions(left: string, right: string): number {
	const a = left.split(".").map(Number);
	const b = right.split(".").map(Number);
	for (let index = 0; index < 3; index++) {
		if (a[index]! !== b[index]!) return a[index]! - b[index]!;
	}
	return 0;
}

/**
 * A GitHub token for the hosted PR lookup: GH_TOKEN/GITHUB_TOKEN, else the gh CLI's
 * hosts.yml `github.com` oauth_token (the same file src/gh-doctor.ts reads; no extra
 * process). Anonymous requests are limited to 60/hour per address, so a shared host
 * exhausts them and a non-OK lookup must not read as a missing fragment.
 */
function githubToken(): string | undefined {
	for (const name of ["GITHUB_TOKEN", "GH_TOKEN"]) {
		const value = process.env[name]?.trim();
		if (value) return value;
	}
	const home = process.env.HOME;
	if (!home) return undefined;
	try {
		const text = readFileSync(join(home, ".config", "gh", "hosts.yml"), "utf8");
		let inGithub = false;
		for (const line of text.split("\n")) {
			if (/^\s*github\.com\s*:\s*$/.test(line)) {
				inGithub = true;
				continue;
			}
			if (/^\S/.test(line)) inGithub = false;
			const match = inGithub ? /^\s*oauth_token\s*:\s*(\S+)\s*$/.exec(line) : null;
			if (match) return match[1]!;
		}
	} catch { /* no gh config: the anonymous lookup still works, at 60 requests an hour. */ }
	return undefined;
}

function githubMergedPulls(git: Git, gitOk: (args: string[]) => boolean): MergedPull | undefined {
	const remote = gitOk(["config", "--get", "remote.origin.url"]) ? git(["config", "--get", "remote.origin.url"]) : "";
	const prefix = ["https://github.com/", "git@github.com:", "ssh://git@github.com/"].find(value => remote.startsWith(value));
	const path = prefix && remote.slice(prefix.length);
	// A verify export has no remote by design, so the hosted PR-title lookup is skipped there
	// unless the caller names the repository: merged PR #1003 was then refused as missing a
	// fragment in the export while the same tree passed in a checkout with origin (2026-12-18).
	const fromRemote = path?.endsWith(".git") ? path.slice(0, -4) : path;
	const fromEnv = process.env.OMP_KIT_RELEASE_NOTES_REPO?.trim() ?? "";
	const repo = fromRemote && /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(fromRemote) ? fromRemote
		: /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(fromEnv) ? fromEnv : undefined;
	if (!repo) return undefined;
	const token = githubToken();
	return async (number, merge) => {
		const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${number}`, {
			headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			redirect: "error", signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) {
			await response.body?.cancel();
			// A rate limit or outage is not the same fact as "no fragment names this PR": throw so
			// the caller refuses RELEASE_NOTES_PR_UNAVAILABLE instead of blaming a missing fragment
			// (measured 2026-12-18 08:18Z: an anonymous non-OK lookup made the notes stage refuse
			// merged PR #1003 as if it had no fragment; it had one, and passed again once the API
			// answered).
			throw new Error(`GitHub API returned ${response.status} for PR #${number}`);
		}
		if (!response.body) return null;
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let body = "", bytes = 0;
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			bytes += chunk.value.length;
			if (bytes > 512 * 1024) {
				await reader.cancel();
				return null;
			}
			body += decoder.decode(chunk.value, { stream: true });
		}
		const pull = JSON.parse(body + decoder.decode()) as { number?: unknown; merged?: unknown; merge_commit_sha?: unknown; title?: unknown;
			base?: { repo?: { full_name?: unknown } } };
		return pull?.number === Number(number) && pull.merged === true && pull.merge_commit_sha === merge &&
			typeof pull.base?.repo?.full_name === "string" && pull.base.repo.full_name.toLowerCase() === repo.toLowerCase()
			? pull.title : null;
	};
}

export async function collectHistory(git: Git, gitRaw: Git, gitOk: (args: string[]) => boolean,
	base: string, head: string, baseTag: string, headRef: string, lookup?: MergedPull, mergeHistory?: Map<string, MergeHistoryEntry>): Promise<ReleaseHistory> {
	const log = git(["log", "--reverse", "--format=%H%x09%s", `${base}..${head}`]);
	const seenPrs = new Map<string, string>();
	for (const row of log.split(/\r?\n/).filter(Boolean)) {
		const tab = row.indexOf("\t");
		const subject = row.slice(tab + 1);
		const match = subject.match(/^Merge pull request #(\d+)\b/) ?? subject.match(/\(#(\d+)\)$/);
		const pr = match?.[1];
		if (pr && !seenPrs.has(pr)) seenPrs.set(pr, row.slice(0, tab));
	}
	const mergedPrs = [...seenPrs.keys()];
	// RETRONOTES1 (ompkit-bry96): a fragment may name a PR merged after the release floor but before
	// this range's base - unreleased work whose note belongs to the next release. Without this the
	// narrow push-gate range (live main..candidate) refuses every retroactive note, so a missing
	// fragment on an already-merged PR could never be repaired and main stayed red forever.
	const floor = latestReleaseTag(git, base);
	const unreleasedPrs = new Set<string>();
	if (floor) {
		for (const subject of git(["log", "--format=%s", `${floor}..${base}`]).split(/\r?\n/).filter(Boolean)) {
			const match = subject.match(/^Merge pull request #(\d+)\b/) ?? subject.match(/\(#(\d+)\)$/);
			if (match?.[1]) unreleasedPrs.add(match[1]);
		}
	}

	const { fragments, folded } = rangeFragments(git, base, base, head, head);
	const byPr = new Map<string, Fragment>();
	for (const fragment of fragments) {
		if (!fragment.pr) continue;
		if (byPr.has(fragment.pr)) fail(`multiple changelog fragments name PR #${fragment.pr}`);
		byPr.set(fragment.pr, fragment);
	}

	const unreleased = readUnreleasedSection(gitRaw(["show", `${head}:CHANGELOG.md`]));
	const baseReleaseSection = readUnreleasedSection(gitRaw(["show", `${base}:CHANGELOG.md`]));
	const priorUnreleased = new Set(baseReleaseSection.entries.map(line => line.text));
	const unreleasedByPr = new Map<string, UnreleasedLine>(); const waivedPrs = new Map<string, string>();
	for (const line of unreleased.entries) {
		const references = [...line.text.matchAll(/\(PR #(\d+)\)/g)].map(match => match[1]!);
		if (references.length > 1) fail(`CHANGELOG.md:${line.lineNumber} names multiple PRs`);
		const pr = references[0];
		if (!pr) continue;
		if (!seenPrs.has(pr) && priorUnreleased.has(line.text)) continue;
		if (unreleasedByPr.has(pr)) fail(`CHANGELOG.md ## [Unreleased] has multiple lines naming PR #${pr}`);
		if (!seenPrs.has(pr) && !unreleasedPrs.has(pr))
			fail(`CHANGELOG.md:${line.lineNumber} references PR #${pr}, absent from ${baseTag}..${headRef}`);
		unreleasedByPr.set(pr, { ...line, pr });
	}

	// At the release commit, promotion has moved Unreleased lines into the new version section.
	const releasedPrs = new Set<string>();
	const releaseHeading = unreleased.lines[unreleased.nextHeadingIndex]!;
	if (VERSION_HEADING.exec(releaseHeading)?.[1] !== baseTag.replace(/^v/, "")) {
		const end = unreleased.lines.findIndex((line, index) => index > unreleased.nextHeadingIndex && /^##\s+/.test(line));
		for (const line of unreleased.lines.slice(unreleased.nextHeadingIndex + 1, end < 0 ? undefined : end)) {
			for (const match of line.matchAll(/\(PR #(\d+)\)/g)) releasedPrs.add(match[1]!);
		}
	}
	for (const [pr, merge] of seenPrs) {
		const fragment = byPr.get(pr);
		const line = unreleasedByPr.get(pr);
		if (fragment && line) fail(`merged PR #${pr} has both a changelog.d fragment and a tagged line in CHANGELOG.md ## [Unreleased]`);
		if (fragment || line || releasedPrs.has(pr)) continue;
		const waivers = [...git(["log", "-1", "--format=%B", merge]).matchAll(/^[ \t]*\[no-changelog\][ \t]*(.*)$/gm)]; // A squash merge is one first-parent commit: the direct rule (judgeDirectCommit) honours its own-line [no-changelog] <reason> waiver, so the merged-PR rule reads that same commit the same way (PR #1220, 2026-12-20).
		if (git(["rev-list", "--parents", "-n", "1", merge]).trim().split(" ").length === 2 && git(["log", "-1", "--format=%s", merge]).trimEnd().endsWith(`(#${pr})`) && waivers.length === 1 && (waivers[0]![1] ?? "").trim() !== "") { waivedPrs.set(pr, (waivers[0]![1] ?? "").trim()); continue; }
		// A merge that changes only tests/ or docs/ needs no release note. The direct-commit gate already
		// exempts those paths (judgeDirectCommit's SHIPPED_PATH), and such a PR cannot name its own pull
		// request before it opens, so demanding a note buys nothing but a fragment-only repair PR that
		// then needs its own note: measured on PR #984, which blocked the 0.2.217 cut three times
		// (autocut 01:12Z, 01:13Z, 01:19Z) while changing only tests/pipeline/run.test.ts. A merge that
		// touches changelog.d or any other path keeps the conservative rule, including the bead-title
		// lookup below. A merge with no parent history (a release export) keeps it too.
		let proseOnly: boolean;
		try {
			proseOnly = git(["diff-tree", "--no-commit-id", "--name-only", "-r", `${merge}^1`, merge])
				.split("\n").filter(Boolean).every(path => /^(?:tests|docs)\//.test(path));
		} catch {
			proseOnly = false;
		}
		if (proseOnly) continue;
		// Only a tagged release check reads hosted metadata. Incremental land keeps its offline contract.
		// A later or similarly named fragment cannot vouch for this merge: the squash/merge itself must touch it.
		if (lookup) {
			const metadata = mergeHistory?.get(merge); // parent-less export: metadata names changed changelog.d paths
			const paths = metadata ? new Set(metadata.changelogPaths) : new Set(git(["diff-tree", "--no-commit-id", "--name-only", "-r",
				`${merge}^1`, merge, "--", "changelog.d"]).split("\n"));
			const eligible = fragments.filter(candidate => !candidate.pr && paths.has(candidate.path));
			if (eligible.length) {
				let title: unknown;
				try { title = await lookup(pr, merge); }
				catch { refuse(`RELEASE_NOTES_PR_UNAVAILABLE: could not verify hosted metadata for PR #${pr} at ${merge}`); }
				const close = typeof title === "string" && title.startsWith("[ompkit-") ? title.indexOf("]") : -1;
				const bead = close > 8 && typeof title === "string" && (close === title.length - 1 || title[close + 1] === " ")
					? title.slice(8, close) : "";
				if (BEAD_SLUG.test(bead)) {
					// One PR may ship several bead-named fragments (e.g. #1003 touched
					// changelog.d/i7my4-notes.md and changelog.d/i7my4-pr1001.md). Every match is
					// named for this bead and touched by this merge, so the set is unambiguous; a
					// strict single match turned a covered PR into a release-time refusal.
					const stems = [`changelog.d/${bead}`, `changelog.d/ompkit-${bead}`];
					const matches = eligible.filter(candidate => stems.some(stem => candidate.path === `${stem}.md` || candidate.path.startsWith(`${stem}-`)));
					if (matches.length >= 1) {
						byPr.set(pr, matches[0]!);
						continue;
					}
				}
			}
		}
		fail(`merged PR #${pr} has no changelog.d fragment or tagged line in CHANGELOG.md ## [Unreleased]`);
	}
	// Allow cleanup of fragments whose PRs are recorded in the base tag; unknown references still fail.
	const baseReleasedPrs = prsReleasedIn(baseReleaseSection);

	for (const fragment of fragments) {
		if (fragment.pr && !seenPrs.has(fragment.pr) && !baseReleasedPrs.has(fragment.pr) && !unreleasedPrs.has(fragment.pr))
			fail(`fragment ${fragment.path} references PR #${fragment.pr}, absent from ${baseTag}..${headRef}`);
	}
	// Do not re-emit historical notes when their fragments are edited after the base release.
	const currentFragments = fragments.filter(fragment => !fragment.pr || !baseReleasedPrs.has(fragment.pr));
	for (const pr of baseReleasedPrs) byPr.delete(pr);
	// Folded notes may be the only surviving reference after an unpublished
	// promotion or history repair. Use entries from this source, never newer main.
	const priorChangelogEntries = new Set(bodyEntries(parseBody(
		baseReleaseSection.lines.filter(line => !line.startsWith("# ") && !UNRELEASED_HEADING.test(line) && !VERSION_HEADING.test(line)),
		"CHANGELOG.md at the release floor",
	)).map(entryKey));
	const namedFoldedNotes: Fragment[] = [];
	for (const entry of bodyEntries(parseBody(
		unreleased.lines.filter(line => !line.startsWith("# ") && !UNRELEASED_HEADING.test(line) && !VERSION_HEADING.test(line)),
		"CHANGELOG.md in the selected source",
	))) {
		if (priorChangelogEntries.has(entryKey(entry))) continue;
		const content = entry.join("\n");
		if (content.includes("(commit ")) namedFoldedNotes.push({ path: "CHANGELOG.md", content });
	}
	const directCommits = collectDirectCommitCoverage(git, gitRaw, base, head, [...currentFragments, ...folded, ...namedFoldedNotes]);
	return { mergedPrs, fragments: currentFragments, byPr, unreleasedByPr, waivedPrs, directCommits };
}

function toFragment(path: string, content: string): Fragment {
	if (!content.trim()) fail(`empty changelog fragment: ${path}`);
	const references = [...content.matchAll(/\(PR #(\d+)\)/g)].map(match => match[1]!);
	if (references.length > 1) fail(`fragment names multiple PRs: ${path}`);
	const fragment: Fragment = { path, content: content.trim() };
	if (references[0]) fragment.pr = references[0];
	return fragment;
}

/**
 * Fragments that can cover a direct commit judged against `base` (a commit, or the empty tree
 * when no release floor exists): every changelog.d fragment added or modified between base and
 * `head` (null: the index, the commit being made), plus fragments added after `baseCommit` in
 * `history` and later folded into CHANGELOG.md. A fragment that merely exists, because it
 * shipped at the floor, covers nothing (KITLIB-FRAG, ompkit-m21ru).
 */
function rangeFragments(
	git: Git,
	base: string,
	baseCommit: string | null,
	head: string | null,
	history: string | null,
): { fragments: Fragment[]; folded: Fragment[] } {
	const changedPaths = git(head === null
		? ["diff", "--cached", "--name-only", "--diff-filter=AMR", base, "--", "changelog.d"]
		: ["diff", "--name-only", "--diff-filter=AMR", base, head, "--", "changelog.d"])
		.split(/\r?\n/).filter(Boolean);
	const invalidPath = changedPaths.find(path => !FRAGMENT_PATH.test(path));
	if (invalidPath) fail(`fragment path must be changelog.d/<bead>.md: ${invalidPath}`);
	// One grep reads every text: `--cached` is the index (GIT_INDEX_FILE is respected, so `commit --only` is judged as committed).
	const lines = changedPaths.length === 0 ? [] : git(["grep", "-a", "-z", "--no-line-number", "--no-column", "--no-color", "-e", "",
		head ?? "--cached", "--", ...changedPaths]).split("\n").map(line => line.split("\0"));
	const fragments = changedPaths.sort().map(path => toFragment(path, lines
		.filter(([name]) => name === (head === null ? path : `${head}:${path}`)).map(([, text]) => text).join("\n")));
	// A fragment added in this range and then folded into CHANGELOG.md (deleted by `fold` or the
	// release bump commit) still covers its direct commit; read it from just before its deletion.
	if (history === null) return { fragments, folded: [] };
	const shipped = new Set(git(["ls-tree", "-r", "--name-only", base, "--", "changelog.d"]).split("\n"));
	const texts = new Map<string, string>(); // one log holds every deleted text; the newest deletion of a path comes first
	for (const file of git(["log", "--diff-filter=D", "-p", "--format=", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/",
		baseCommit ? `${baseCommit}..${history}` : history, "--", "changelog.d"]).split(/^diff --git /m).slice(1)) {
		const path = /^--- a\/(.+)$/m.exec(file)?.[1] ?? "";
		if (texts.has(path) || !FRAGMENT_PATH.test(path) || shipped.has(path) || changedPaths.includes(path)) continue;
		texts.set(path, file.slice(file.indexOf("\n@@ ") + 1).split("\n").filter(line => line.startsWith("-")).map(line => line.slice(1)).join("\n"));
	}
	return { fragments, folded: [...texts.keys()].sort().map(path => toFragment(path, texts.get(path)!)) };
}

/** PRs named anywhere below `## [Unreleased]`: their notes already shipped at that floor. */
function prsReleasedIn(section: UnreleasedSection): Set<string> {
	const prs = new Set<string>();
	for (const line of section.lines.slice(section.unreleasedIndex + 1)) {
		for (const match of line.matchAll(/\(PR #(\d+)\)/g)) prs.add(match[1]!);
	}
	return prs;
}

/** changelog.d/<slug>.md or changelog.d/<bead>.md among `fragments`; null when the bead id is unusable. */
function resolveBeadFragment(bead: string, fragments: Fragment[]): { expected: string[]; fragment: Fragment | undefined } | null {
	const slug = bead.split("-").at(-1)!;
	if (!BEAD_SLUG.test(slug)) return null;
	const expected = [`changelog.d/${slug}.md`, `changelog.d/${bead}.md`];
	return { expected, fragment: fragments.find(candidate => expected.includes(candidate.path)) };
}

function productPath(path: string): boolean {
	if (path === "README.md") return true;
	const segments = path.split("/");
	const name = segments.pop()!;
	return segments.length > 0 && Object.hasOwn(PRODUCT_ROOTS, segments[0]!) &&
		!segments.some(segment => Object.hasOwn(EVIDENCE_DIRS, segment)) &&
		!name.includes(".test.") && !name.endsWith("_test.py");
}

function productChanges(gitRaw: Git, before: string, after: string): Map<string, string> {
	const fields = gitRaw(["diff", "--raw", "--no-abbrev", "--no-renames", "-z", before, after]).split("\0");
	const changes = new Map<string, string>();
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const path = fields[i + 1]!;
		if (productPath(path)) changes.set(path, fields[i]!);
	}
	return changes;
}

function retainedLineRanges(gitRaw: Git, base: string, head: string, path: string): [number, number][] {
	const patch = gitRaw(["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color",
		"--no-renames", "--unified=0", base, head, "--", path]);
	const ranges: [number, number][] = [];
	for (const line of patch.split("\n")) {
		if (!line.startsWith("@@ ")) continue;
		const [, , post] = line.split(" ", 4);
		if (!post?.startsWith("+")) fail(`unexpected Git hunk header for ${path}`);
		const [start, count = 1] = post!.slice(1).split(",").map(Number);
		if (count > 0) ranges.push([start!, start! + count]);
	}
	return ranges;
}

/** The same own-line trailer form used by the commit-message notes gate. */
function commitBeads(body: string): string[] {
	return [...body.matchAll(/^[ \t]*Bead:[ \t]*(\S+)[ \t]*$/gm)].map(match => match[1]!);
}

function collectProductBeads(git: Git, gitRaw: Git, gitOk: (args: string[]) => boolean, base: string, head: string): string[] {
	const net = productChanges(gitRaw, base, head);
	if (net.size === 0) return [];
	const range = rangeFragments(git, base, base, head, head);
	const fragments = [...range.fragments, ...range.folded];
	const fields = gitRaw([
		"log", "--first-parent", "--format=%H%x00%B%x00", `${base}..${head}`,
	]).split("\0");
	const eligible = new Map<string, string>();
	const noteOwners = new Map<string, string>();
	const ambiguousNotes = new Set<string>();
	const noteForBead = new Map<string, string>();
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const hash = fields[index]!.trim();
		const body = fields[index + 1]!;
		const beads = commitBeads(body);
		const bead = beads[0];
		if (!hash || beads.length !== 1 || !bead?.startsWith("ompkit-") || !BEAD_SLUG.test(bead) ||
			body.split("\n").some(line => line.trimStart().startsWith("[no-changelog]"))) continue;
		const note = resolveBeadFragment(bead, fragments)?.fragment?.path;
		if (!note) continue;
		const owner = noteOwners.get(note);
		if (owner && owner !== bead) ambiguousNotes.add(note);
		else noteOwners.set(note, bead);
		noteForBead.set(bead, note);
		eligible.set(hash, bead);
	}
	for (const [hash, bead] of eligible) {
		if (ambiguousNotes.has(noteForBead.get(bead)!)) eligible.delete(hash);
	}
	const beads = new Set<string>();
	if (eligible.size === 0) return [];
	for (const [path, netDelta] of net) {
		const ranges = retainedLineRanges(gitRaw, base, head, path);
		if (ranges.length === 0) {
			// No output line to blame (deletion, mode, binary or empty file).
			// Require the last change to prove the exact before/after transition.
			const last = git(["--literal-pathspecs", "log", "--first-parent", "-1", "--format=%H", `${base}..${head}`, "--", path]);
			const bead = eligible.get(last);
			if (bead && productChanges(gitRaw, `${last}^1`, last).get(path) === netDelta) beads.add(bead);
			continue;
		}
		const blame = gitRaw(["--literal-pathspecs", "blame", "--first-parent", "--no-textconv", "--incremental", `${base}..${head}`, "--", path]);
		for (const line of blame.split("\n")) {
			const [hash, , start, count] = line.split(" ", 4);
			const bead = eligible.get(hash!);
			if (bead && !beads.has(bead) && ranges.some(([lo, hi]) => Number(start) < hi && Number(start) + Number(count) > lo))
				beads.add(bead);
		}
	}
	return [...beads].sort();
}

/**
 * The one notes rule for a direct commit: release check/source apply it to every first-parent
 * commit, and the commit-msg member (scripts/check-commit-notes.sh, via `fragment-for --message`)
 * applies it to the commit being made, so the two gates cannot drift (KITLIB-FRAG, ompkit-m21ru).
 * `shortHash` is absent at commit time, when no fragment can name the commit yet.
 */
function judgeDirectCommit(label: string, shortHash: string | undefined, body: string, changedPaths: string[], fragments: Fragment[]): CommitVerdict {
	const subject = body.split("\n", 1)[0]?.trimEnd() ?? "";
	const squashPr = subject.match(/\(#(\d+)\)$/)?.[1];
	if (squashPr && fragments.some(fragment => fragment.pr === squashPr)) return { verdict: "exempt" };
	if (!changedPaths.some(path => SHIPPED_PATH.test(path))) return { verdict: "exempt" };

	const waivers = [...body.matchAll(/^[ \t]*\[no-changelog\][ \t]*(.*)$/gm)];
	if (waivers.length > 1) return { verdict: "refused", reason: `${label} has multiple [no-changelog] reasons` };
	if (waivers.length === 1) {
		const reason = waivers[0]![1]!.trim();
		if (!reason) return { verdict: "refused", reason: `${label} has an empty [no-changelog] reason` };
		return { verdict: "waived", reason };
	}

	// A GitHub squash merge's subject ends "(#N)" and carries the PR title. A title that opens
	// with [ompkit-<slug>] is covered by the fragment named for that slug, the same lookup the
	// merged-PR loop gives a PR merged with its own fragment. Without it a squash-merged PR whose
	// fragment does not name "(PR #N)" — the number cannot be in the fragment before the PR
	// exists — failed the notes stage at release time only: #1011 (597b2835b6), 0.2.217 cut
	// 2026-12-18 04:19Z (NOTESQUASHTITLE1 ompkit-anbcu).
	if (squashPr && subject.startsWith("[ompkit-")) {
		const close = subject.indexOf("]");
		const slug = close > 8 ? subject.slice(8, close) : "";
		if (BEAD_SLUG.test(slug)) {
			// Any bead-named fragment for this slug that this squash commit itself touched
			// (changelog.d/<slug>.md, changelog.d/ompkit-<slug>.md, or <slug>-*.md); a fragment
			// present in the range but added by another commit does not vouch for this merge.
			const stems = [`changelog.d/${slug}`, `changelog.d/ompkit-${slug}`];
			const match = fragments.find(candidate => !candidate.pr && changedPaths.includes(candidate.path) &&
				stems.some(stem => candidate.path === `${stem}.md` || candidate.path.startsWith(`${stem}-`)));
			if (match) return { verdict: "covered", bead: `ompkit-${slug}`, fragment: match };
		}
	}
	const beads = commitBeads(body);
	const referenced = shortHash ? fragments.find(candidate => candidate.content.includes(`(commit ${shortHash})`)) : undefined;
	if (referenced) return { verdict: "covered", bead: beads[0] ?? "-", fragment: referenced };
	if (beads.length !== 1) {
		const naming = shortHash ? `, or a fragment naming (commit ${shortHash})` : "";
		return { verdict: "refused", reason: `${label} touches shipped paths but must have one Bead: trailer, a [no-changelog] reason${naming}` };
	}
	const bead = beads[0]!;
	const resolved = resolveBeadFragment(bead, fragments);
	if (!resolved) return { verdict: "refused", reason: `${label} has an invalid Bead: trailer: ${bead}` };
	// LANDFINDINGS1 (ompkit-1ra0d.141): a [no-changelog] subject tag looks like
	// the waiver but is not one: the waiver is an own-line `[no-changelog]
	// <reason>`. Name the honored form so the next commit is not a retry.
	if (!resolved.fragment) {
		const hint = /\[no-changelog\]/.test(body)
			? "; a [no-changelog] subject tag is not a waiver on shipped paths: put `[no-changelog] <reason>` on its own message line" : "";
		return { verdict: "refused", reason: `${label} (Bead: ${bead}) has no changelog fragment: ${resolved.expected[0]}${hint}` };
	}
	return { verdict: "covered", bead, fragment: resolved.fragment };
}

function collectDirectCommitCoverage(
	git: Git,
	gitRaw: Git,
	base: string,
	head: string,
	fragments: Fragment[],
): DirectCommitCoverage[] {
	const fields = gitRaw([
		"log", "--first-parent", "--reverse", "--format=%H%x00%P%x00%B%x00", `${base}..${head}`,
	]).split("\0");
	const coverages: DirectCommitCoverage[] = [];
	const errors: string[] = [];
	for (let index = 0; index + 2 < fields.length; index += 3) {
		const hash = fields[index]!.trim();
		const parents = fields[index + 1]!.trim().split(/\s+/).filter(Boolean);
		const body = fields[index + 2]!;
		if (!hash || parents.length !== 1) continue;
		const changedPaths = git([
			"diff-tree", "--no-commit-id", "--no-renames", "--name-only", "-r", hash,
		]).split(/\r?\n/).filter(Boolean);
		const shortHash = hash.slice(0, 7);
		const judged = judgeDirectCommit(`direct commit ${shortHash}`, shortHash, body, changedPaths, fragments);
		if (judged.verdict === "refused") errors.push(judged.reason);
		else if (judged.verdict === "waived") coverages.push({ hash: shortHash, noChangelogReason: judged.reason });
		else if (judged.verdict === "covered") coverages.push({ hash: shortHash, bead: judged.bead, fragment: judged.fragment });
	}
	if (errors.length) fail(errors.join("\n"));
	return coverages;
}

/** The latest stable `vX.Y.Z` tag reachable from `head`: the floor the next release is judged from. */
function latestReleaseTag(git: Git, head: string): string | undefined {
	const tags = git(["tag", "--merged", head, "--list", "v*"]).split(/\r?\n/).filter(tag => STABLE_TAG.test(tag));
	return tags.reduce<string | undefined>((max, tag) => !max || compareVersions(tag.slice(1), max.slice(1)) > 0 ? tag : max, undefined);
}

/** A commit-msg file as git will record it: no `#` comment lines, nothing below the scissors line. */
function messageBody(text: string): string {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const scissors = lines.indexOf(SCISSORS);
	return (scissors < 0 ? lines : lines.slice(0, scissors)).filter(line => !line.startsWith("#")).join("\n");
}

/**
 * `fragment-for`: the release rule for the commit being made. The floor is `--base` or the latest
 * stable release tag reachable from HEAD; a fragment counts only if the staged tree adds or
 * modifies it since that floor (or it was added after the floor and folded). `--bead` resolves one
 * bead; `--message` judges the whole staged commit (shipped paths, waiver, one Bead: trailer).
 * Prints one JSON verdict; a refusal exits 4.
 */
function runFragmentFor(options: Extract<Options, { mode: "fragment-for" }>, git: Git, gitRaw: Git, gitOk: (args: string[]) => boolean): void {
	const head = gitOk(["rev-parse", "--verify", "-q", "HEAD^{commit}"]) ? git(["rev-parse", "--verify", "HEAD^{commit}"]) : null;
	const floor = options.base ?? (head ? latestReleaseTag(git, head) : undefined);
	const baseCommit = floor ? git(["rev-parse", "--verify", "--end-of-options", `${floor}^{commit}`]) : null;
	if (baseCommit && !(head && gitOk(["merge-base", "--is-ancestor", baseCommit, head]))) fail(`release floor ${floor} is not an ancestor of HEAD`);
	const base = baseCommit ?? git(["hash-object", "-t", "tree", "/dev/null"]);
	const range = rangeFragments(git, base, baseCommit, null, head);
	let fragments = [...range.fragments, ...range.folded];
	if (baseCommit && gitOk(["cat-file", "-e", `${baseCommit}:CHANGELOG.md`])) {
		const released = prsReleasedIn(readUnreleasedSection(gitRaw(["show", `${baseCommit}:CHANGELOG.md`])));
		fragments = fragments.filter(fragment => !fragment.pr || !released.has(fragment.pr));
	}
	const where = { base: floor ?? null, base_sha: baseCommit };
	if (options.bead !== undefined) {
		const resolved = resolveBeadFragment(options.bead, fragments);
		const reason = !resolved
			? `invalid bead id: ${options.bead}`
			: !resolved.fragment ? `Bead: ${options.bead} has no changelog fragment: ${resolved.expected[0]}` : undefined;
		console.log(JSON.stringify({
			verdict: reason ? "refused" : "covered", bead: options.bead, ...where,
			expected: resolved?.expected ?? [], fragment: resolved?.fragment?.path ?? null, ...(reason ? { reason } : {}),
		}));
		if (reason) refuse(reason);
		return;
	}
	const body = messageBody(readFileSync(options.message!, "utf8"));
	const changedPaths = git(["diff", "--cached", "--no-renames", "--name-only"]).split(/\r?\n/).filter(Boolean);
	const judged = judgeDirectCommit("this commit", undefined, body, changedPaths, fragments);
	console.log(JSON.stringify(judged.verdict === "covered"
		? { verdict: judged.verdict, bead: judged.bead, fragment: judged.fragment.path, ...where }
		: { ...judged, ...where }));
	if (judged.verdict === "refused") refuse(judged.reason);
}

function readUnreleasedSection(changelog: string): UnreleasedSection {
	const lines = changelog.split(/\r?\n/);
	const unreleasedHeadings: number[] = [];
	for (let index = 0; index < lines.length; index++) {
		if (UNRELEASED_HEADING.test(lines[index]!)) unreleasedHeadings.push(index);
	}
	if (unreleasedHeadings.length !== 1) fail("CHANGELOG.md must contain exactly one ## [Unreleased] section");
	const unreleasedIndex = unreleasedHeadings[0]!;
	const nextHeadingIndex = lines.findIndex((line, index) => index > unreleasedIndex && /^##\s+/.test(line));
	if (nextHeadingIndex < 0) fail("CHANGELOG.md ## [Unreleased] section must precede a version section");

	const preservedComments: string[] = [];
	const entries: UnreleasedLine[] = [];
	let inComment = false;
	for (let index = unreleasedIndex + 1; index < nextHeadingIndex; index++) {
		const line = lines[index]!;
		if (inComment) {
			preservedComments.push(line);
			if (line.includes("-->")) inComment = false;
		} else if (line.includes("<!--")) {
			preservedComments.push(line);
			if (!line.includes("-->")) inComment = true;
		} else if (line.trim()) {
			entries.push({ lineNumber: index + 1, text: line });
		}
	}
	if (inComment) fail("CHANGELOG.md has an unclosed comment in ## [Unreleased]");
	return { lines, unreleasedIndex, nextHeadingIndex, preservedComments, entries };
}

// ---------------------------------------------------------------------------------------------
// fold / promote / notes
// ---------------------------------------------------------------------------------------------

/** Parse a section body (lines between headings) into comments, uncategorized entries and buckets. */
function parseBody(lines: string[], where: string): SectionBody {
	const body: SectionBody = { comments: [], leading: [], categories: new Map() };
	let bucket: Entry[] = body.leading;
	let current: Entry | undefined;
	let inComment = false;
	for (const line of lines) {
		if (inComment || line.includes("<!--")) {
			body.comments.push(line);
			inComment = inComment ? !line.includes("-->") : !line.includes("-->");
			current = undefined;
			continue;
		}
		const category = CATEGORY_HEADING.exec(line);
		if (category) {
			const title = category[1]!;
			bucket = body.categories.get(title) ?? [];
			body.categories.set(title, bucket);
			current = undefined;
			continue;
		}
		if (!line.trim()) { current = undefined; continue; }
		if (/^#/.test(line)) fail(`${where}: unexpected heading inside a changelog section: ${line}`);
		if (/^\s+\S/.test(line) && current) { current.push(line); continue; }
		current = [line.startsWith("- ") ? line : `- ${line.trim()}`];
		bucket.push(current);
	}
	if (inComment) fail(`${where}: unclosed comment`);
	return body;
}

function entryKey(entry: Entry): string {
	return entry[0]!.trim();
}

function bodyEntries(body: SectionBody): Entry[] {
	return [...body.leading, ...[...body.categories.values()].flat()];
}

function orderedCategories(body: SectionBody): string[] {
	return [...body.categories.keys()].filter(title => body.categories.get(title)!.length > 0).sort((a, b) => {
		const ai = CATEGORY_ORDER.indexOf(a as (typeof CATEGORY_ORDER)[number]);
		const bi = CATEGORY_ORDER.indexOf(b as (typeof CATEGORY_ORDER)[number]);
		if (ai !== -1 && bi !== -1) return ai - bi;
		if (ai !== -1) return -1;
		if (bi !== -1) return 1;
		return a.localeCompare(b);
	});
}

function renderEntries(body: SectionBody): string[] {
	const out: string[] = [];
	if (body.leading.length) out.push(...body.leading.flat(), "");
	for (const title of orderedCategories(body)) out.push(`### ${title}`, "", ...body.categories.get(title)!.flat(), "");
	return out;
}

/** A fragment: an optional first `### Category` line, then bullets (paragraphs become one bullet each). */
function parseFragment(path: string, content: string): { category: string; entries: Entry[] } {
	const lines = content.replace(/\r\n/g, "\n").split("\n");
	const first = lines.findIndex(line => line.trim());
	if (first < 0) fail(`empty changelog fragment: ${path}`);
	let category = DEFAULT_CATEGORY;
	let start = first;
	const heading = CATEGORY_HEADING.exec(lines[first]!);
	if (heading) {
		if (!CATEGORY_ORDER.includes(heading[1] as (typeof CATEGORY_ORDER)[number]))
			fail(`${path}: unknown category "${heading[1]}"; use one of ${CATEGORY_ORDER.join(", ")}`);
		category = heading[1]!;
		start = first + 1;
	}
	const entries: Entry[] = [];
	let paragraph: string[] = [];
	let current: Entry | undefined;
	const flush = () => {
		if (paragraph.length) entries.push([`- ${paragraph.join(" ")}`]);
		paragraph = [];
	};
	for (const line of lines.slice(start)) {
		if (line.includes("<!--")) fail(`${path}: comments are not allowed in fragments`);
		if (/^#/.test(line)) fail(`${path}: only one optional leading "### Category" line is allowed; found ${JSON.stringify(line)}`);
		if (!line.trim()) { flush(); current = undefined; continue; }
		if (line.startsWith("- ")) { flush(); current = [line.trimEnd()]; entries.push(current); continue; }
		if (/^\s+\S/.test(line) && current) { current.push(line.trimEnd()); continue; }
		current = undefined;
		paragraph.push(line.trim());
	}
	flush();
	if (!entries.length) fail(`empty changelog fragment: ${path}`);
	return { category, entries };
}

type Changelog = { lines: string[]; unreleasedStart: number; unreleasedEnd: number };

function locateUnreleased(text: string): Changelog {
	const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
	const starts = lines.flatMap((line, index) => UNRELEASED_HEADING.test(line) ? [index] : []);
	if (starts.length !== 1) fail("CHANGELOG.md must contain exactly one ## [Unreleased] section");
	const unreleasedStart = starts[0]!;
	let unreleasedEnd = lines.findIndex((line, index) => index > unreleasedStart && /^## /.test(line));
	if (unreleasedEnd < 0) unreleasedEnd = lines.length;
	return { lines, unreleasedStart, unreleasedEnd };
}

/** Every entry already in a released section; fold drops exact duplicates (fix-changelogs dedupe). */
function releasedKeys(changelog: Changelog): Set<string> {
	const keys = new Set<string>();
	changelog.lines.forEach((line, index) => {
		if ((index < changelog.unreleasedStart || index >= changelog.unreleasedEnd) && line.startsWith("- ")) keys.add(line.trim());
	});
	return keys;
}

/** Every whole released entry (its bullet plus continuation lines), for catch-up's exact matching. */
function releasedEntries(changelog: Changelog): Entry[] {
	const entries: Entry[] = [];
	let current: Entry | undefined;
	changelog.lines.forEach((line, index) => {
		if (index >= changelog.unreleasedStart && index < changelog.unreleasedEnd) { current = undefined; return; }
		if (line.startsWith("- ")) { current = [line]; entries.push(current); return; }
		if (current && /^\s+\S/.test(line)) { current.push(line); return; }
		current = undefined;
	});
	return entries;
}

/** An entry's exact identity: every line, trailing whitespace ignored. A rewritten continuation line is new text. */
function exactEntryKey(entry: Entry): string {
	return entry.map(line => line.trimEnd()).join("\n").trim();
}

// ADVANCEREF1 (ompkit-fp72.120.16.235): what a fragment gained after its release cut. Prints the current copy's own
// `### Category` line (when it has one) and only the entries whose exact text (exactEntryKey) the released copy lacks;
// prints nothing when every entry shipped. release-local's next-version advance writes this back in place of a
// fragment changed after SOURCE, and deletes the fragment when it is empty.
function runResidual(options: Extract<Options, { mode: "residual" }>): void {
	const shipped = new Set(parseFragment(options.released, readFileSync(options.released, "utf8")).entries.map(exactEntryKey));
	const text = readFileSync(options.current, "utf8");
	const current = parseFragment(options.current, text);
	const residual = current.entries.filter(entry => !shipped.has(exactEntryKey(entry)));
	if (!residual.length) return;
	const first = text.replace(/\r\n/g, "\n").split("\n").find(line => line.trim());
	const heading = first !== undefined && CATEGORY_HEADING.test(first) ? [`### ${current.category}`, ""] : [];
	process.stdout.write(`${[...heading, ...residual.flat()].join("\n")}\n`);
}

function listFragments(root: string): string[] {
	const dir = join(root, "changelog.d");
	if (!existsSync(dir)) return [];
	const names = readdirSync(dir).filter(name => name.endsWith(".md")).sort();
	const invalid = names.find(name => !FRAGMENT_NAME.test(name));
	if (invalid) fail(`fragment path must be changelog.d/<bead>.md: changelog.d/${invalid}`);
	return names.map(name => `changelog.d/${name}`);
}

function fold(root: string, text: string): { text: string; body: SectionBody; changelog: Changelog; folded: string[]; added: number; duplicates: number } {
	const changelog = locateUnreleased(text);
	const body = parseBody(changelog.lines.slice(changelog.unreleasedStart + 1, changelog.unreleasedEnd), "CHANGELOG.md ## [Unreleased]");
	const seen = releasedKeys(changelog);
	for (const entry of bodyEntries(body)) seen.add(entryKey(entry));
	const folded = listFragments(root);
	let added = 0;
	let duplicates = 0;
	for (const path of folded) {
		const fragment = parseFragment(path, readFileSync(join(root, path), "utf8"));
		const bucket = body.categories.get(fragment.category) ?? [];
		body.categories.set(fragment.category, bucket);
		for (const entry of fragment.entries) {
			if (seen.has(entryKey(entry))) { duplicates++; continue; }
			seen.add(entryKey(entry));
			bucket.push(entry);
			added++;
		}
	}
	const comments = body.comments.some(line => line.includes(POINTER)) ? body.comments : [POINTER, ...body.comments];
	const section = ["## [Unreleased]", "", ...comments, "", ...renderEntries(body)];
	const rest = changelog.lines.slice(changelog.unreleasedEnd);
	const output = [...changelog.lines.slice(0, changelog.unreleasedStart), ...section, ...rest].join("\n").replace(/\n{3,}/g, "\n\n");
	return { text: `${output.replace(/\n+$/, "")}\n`, body: { ...body, comments }, changelog, folded, added, duplicates };
}

function runFold(root: string, write: boolean): void {
	const path = join(root, "CHANGELOG.md");
	const result = fold(root, readFileSync(path, "utf8"));
	if (write) {
		writeFileSync(path, result.text);
		for (const fragment of result.folded) unlinkSync(join(root, fragment));
	} else {
		process.stdout.write(result.text);
	}
	console.error(`FOLDED fragments=${result.folded.length} entries_added=${result.added} duplicates_dropped=${result.duplicates}${write ? "" : " (preview; --write applies and removes the fragments)"}`);
}

/** package.json `version` and `omp.version`, read through guards (parsed JSON is untrusted). */
function packageVersions(text: string): { version: unknown; ompVersion: unknown } {
	const parsed: unknown = JSON.parse(text);
	if (!parsed || typeof parsed !== "object") return { version: undefined, ompVersion: undefined };
	const version = "version" in parsed ? parsed.version : undefined;
	const omp = "omp" in parsed ? parsed.omp : undefined;
	const ompVersion = omp && typeof omp === "object" && "version" in omp ? omp.version : undefined;
	return { version, ompVersion };
}

function setPackageVersion(text: string, version: string): string {
	let count = 0;
	const updated = text.replace(/^([ \t]*)"version": "[^"\n]*"/gm, (_match, indent: string) => { count++; return `${indent}"version": "${version}"`; });
	const parsed = packageVersions(updated);
	if (count !== 2 || parsed.version !== version || parsed.ompVersion !== version)
		fail(`package.json must carry exactly a top-level "version" and an "omp.version" (found ${count} version fields)`);
	return updated;
}

function runPromote(root: string, options: Extract<Options, { mode: "promote" }>): void {
	const changelogPath = join(root, "CHANGELOG.md");
	const packagePath = join(root, "package.json");
	const folded = fold(root, readFileSync(changelogPath, "utf8"));
	const lines = folded.text.replace(/\n+$/, "").split("\n");
	const released = lines.flatMap(line => VERSION_HEADING.exec(line)?.[1] ?? []);
	if (released.includes(options.version)) fail(`release section already exists: ## [${options.version}]`);
	const newest = released.reduce<string | undefined>((max, version) => !max || compareVersions(version, max) > 0 ? version : max, undefined);
	if (newest && compareVersions(options.version, newest) <= 0) fail(`version ${options.version} must be greater than the newest released section ${newest}`);
	const entries = bodyEntries(folded.body);
	if (!entries.length) refuse("nothing to release: CHANGELOG.md ## [Unreleased] has no entries and changelog.d/ has no fragments");

	const changelog = locateUnreleased(folded.text);
	const section = [
		"## [Unreleased]", "", ...folded.body.comments, "",
		`## [${options.version}] - ${options.date}`, "", ...renderEntries(folded.body),
	];
	const output = [...changelog.lines.slice(0, changelog.unreleasedStart), ...section, ...changelog.lines.slice(changelog.unreleasedEnd)]
		.join("\n").replace(/\n{3,}/g, "\n\n");
	const packageText = readFileSync(packagePath, "utf8");
	const previous = String(packageVersions(packageText).version ?? "?");
	const nextPackage = setPackageVersion(packageText, options.version);
	if (options.write) {
		writeFileSync(changelogPath, `${output.replace(/\n+$/, "")}\n`);
		writeFileSync(packagePath, nextPackage);
		for (const fragment of folded.folded) unlinkSync(join(root, fragment));
	} else {
		process.stdout.write(`${[`## [${options.version}] - ${options.date}`, "", ...renderEntries(folded.body)].join("\n").replace(/\n+$/, "")}\n`);
	}
	console.log(`PROMOTED version=${options.version} date=${options.date} entries=${entries.length} fragments=${folded.folded.length} package_version=${previous}->${options.version}${options.write ? "" : " (preview; --write applies)"}`);
}

// CHANGELOGCATCHUP1 (ompkit-fp72.120.16.231): a one-time catch-up for releases that were cut without a promote. For each
// stable tag after --base-tag through --through-tag, in version order, fold that tag's own fragments, read from the tag
// (cut-time bytes), into its own `## [X.Y.Z] - <tag date, UTC>` section. An entry whose exact text (every line) an
// older section already holds is dropped, so a fragment shipped in vN contributes to vN+1 only the entries it gained
// (appended, or rewritten in any line) by vN+1's cut. Only git objects are read (the head's CHANGELOG.md and fragments, never the working tree), and
// output goes only to --output: CHANGELOG.md, delete.txt (head fragments whose every entry is now released), keep.txt
// (head fragments that still hold unreleased entries) and, with --next-version, package.json stating it.
type CatchUpSection = { version: string; date: string; source: string; body: SectionBody; fragments: number; fresh: number; extended: number; entries: number };
function runCatchUp(options: Extract<Options, { mode: "catch-up" }>, git: Git, gitRaw: Git, gitOk: (args: string[]) => boolean): void {
	const commitOf = (ref: string) => git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
	const head = commitOf(options.head);
	const base = options.baseTag.slice(1);
	const through = options.throughTag.slice(1);
	if (compareVersions(through, base) <= 0) fail(`--through-tag ${options.throughTag} must be newer than --base-tag ${options.baseTag}`);
	const tags = git(["tag", "--list", "v*"]).split("\n").filter(tag => STABLE_TAG.test(tag))
		.filter(tag => compareVersions(tag.slice(1), base) >= 0 && compareVersions(tag.slice(1), through) <= 0)
		.sort((a, b) => compareVersions(a.slice(1), b.slice(1)));
	if (tags[0] !== options.baseTag) fail(`base tag ${options.baseTag} does not exist`);
	if (tags.at(-1) !== options.throughTag) fail(`through tag ${options.throughTag} does not exist`);
	const commits = tags.map(tag => commitOf(`refs/tags/${tag}`));
	for (let index = 1; index < tags.length; index++)
		if (!gitOk(["merge-base", "--is-ancestor", commits[index - 1]!, commits[index]!]))
			fail(`${tags[index - 1]} is not an ancestor of ${tags[index]}; which release shipped a fragment is undecidable across branches`);
	if (!gitOk(["merge-base", "--is-ancestor", commits.at(-1)!, head])) fail(`${options.throughTag} is not an ancestor of ${options.head}`);

	const changelog = locateUnreleased(gitRaw(["show", `${head}:CHANGELOG.md`]));
	const newest = changelog.lines.flatMap(line => VERSION_HEADING.exec(line)?.[1] ?? [])
		.reduce<string | undefined>((max, version) => !max || compareVersions(version, max) > 0 ? version : max, undefined);
	if (newest !== base) fail(`CHANGELOG.md at ${options.head} must end at ## [${base}] (its newest released section is ${newest ?? "none"}); catch-up never re-promotes a released version`);
	const unreleased = parseBody(changelog.lines.slice(changelog.unreleasedStart + 1, changelog.unreleasedEnd), "CHANGELOG.md ## [Unreleased]");
	if (bodyEntries(unreleased).length) fail(`CHANGELOG.md at ${options.head} holds entries under ## [Unreleased]; which release shipped them is unknown, so release or fold them first`);
	// CHANGELOGCATCHUP1 rework: fold's first-line key called an entry released when only a continuation line was rewritten
	// after its cut (fp72.120.16.214, 46804c8e7f), so its fragment was deleted with the new text in no section and the
	// 0.2.90 notes check refused the commit. Catch-up matches whole entries.
	const seen = new Set(releasedEntries(changelog).map(exactEntryKey));

	const blobs = new Map<string, string>();
	const read = (oid: string): string => {
		const cached = blobs.get(oid);
		if (cached !== undefined) return cached;
		const text = gitRaw(["cat-file", "blob", oid]);
		blobs.set(oid, text);
		return text;
	};
	// listFragments' rule on a tree: every direct changelog.d/*.md child is a fragment and must be named <bead>.md.
	const fragmentsAt = (commit: string, label: string): Map<string, string> => {
		const files = new Map<string, string>();
		for (const record of gitRaw(["ls-tree", "-r", "-z", commit, "--", "changelog.d/"]).split("\0").filter(Boolean)) {
			const tab = record.indexOf("\t");
			const [, type, oid] = record.slice(0, tab).split(" ");
			const path = record.slice(tab + 1);
			if (type !== "blob" || !path.endsWith(".md") || path.slice("changelog.d/".length).includes("/")) continue;
			if (!FRAGMENT_PATH.test(path)) fail(`${label}: fragment path must be changelog.d/<bead>.md: ${path}`);
			files.set(path, oid!);
		}
		return files;
	};

	let previous = fragmentsAt(commits[0]!, options.baseTag);
	const sections: CatchUpSection[] = [];
	const folded = new Set<string>();
	for (let index = 1; index < tags.length; index++) {
		const tag = tags[index]!;
		const files = fragmentsAt(commits[index]!, tag);
		const body: SectionBody = { comments: [], leading: [], categories: new Map() };
		let fresh = 0, extended = 0, entries = 0;
		for (const path of [...files.keys()].sort()) {
			const fragment = parseFragment(`${tag}:${path}`, read(files.get(path)!));
			let added = 0;
			for (const entry of fragment.entries) {
				if (seen.has(exactEntryKey(entry))) continue;
				seen.add(exactEntryKey(entry));
				const bucket = body.categories.get(fragment.category) ?? [];
				body.categories.set(fragment.category, bucket);
				bucket.push(entry);
				added++;
			}
			if (!added) continue;
			entries += added;
			folded.add(path);
			if (previous.has(path)) extended++;
			else fresh++;
		}
		const created = Number(git(["for-each-ref", "--format=%(creatordate:unix)", `refs/tags/${tag}`]));
		sections.push({ version: tag.slice(1), date: new Date(created * 1000).toISOString().slice(0, 10), source: commits[index]!,
			body, fragments: files.size, fresh, extended, entries });
		previous = files;
	}

	const rendered = sections.filter(section => section.entries > 0).reverse()
		.flatMap(section => [`## [${section.version}] - ${section.date}`, "", ...renderEntries(section.body)]);
	const text = [...changelog.lines.slice(0, changelog.unreleasedEnd), "", ...rendered, ...changelog.lines.slice(changelog.unreleasedEnd)]
		.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "");
	const remove: string[] = [];
	const keep: string[] = [];
	const headFragments = fragmentsAt(head, options.head);
	for (const [path, oid] of headFragments) {
		let keys: string[];
		try {
			keys = parseFragment(`${options.head}:${path}`, read(oid)).entries.map(exactEntryKey);
		} catch (error) {
			keep.push(`${path}\tunparseable: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		const pending = keys.filter(key => !seen.has(key)).length;
		if (pending) keep.push(`${path}\t${pending} unreleased ${pending === 1 ? "entry" : "entries"}`);
		else remove.push(path);
	}
	let nextPackage: string | undefined;
	if (options.nextVersion) {
		const packageText = gitRaw(["show", `${head}:package.json`]);
		const stated = packageVersions(packageText).version;
		if (stated !== through) fail(`package.json at ${options.head} states ${String(stated)}, not ${through}; --next-version advances only a main that states the last release`);
		nextPackage = setPackageVersion(packageText, options.nextVersion);
	}
	if (options.output) {
		if (!existsSync(options.output)) fail(`--output ${options.output} does not exist; create an owned scratch directory first`);
		// "wx": never overwrite an earlier run's output.
		writeFileSync(join(options.output, "CHANGELOG.md"), `${text}\n`, { flag: "wx" });
		writeFileSync(join(options.output, "delete.txt"), remove.map(path => `${path}\n`).join(""), { flag: "wx" });
		writeFileSync(join(options.output, "keep.txt"), keep.map(line => `${line}\n`).join(""), { flag: "wx" });
		if (nextPackage) writeFileSync(join(options.output, "package.json"), nextPackage, { flag: "wx" });
	}
	for (const section of sections)
		console.log(`CATCHUP version=${section.version} date=${section.date} source=${section.source.slice(0, 10)} fragments=${section.fragments} new_fragments=${section.fresh} extended_fragments=${section.extended} entries=${section.entries}${section.entries ? "" : " section=none"}`);
	const absent = [...folded].filter(path => !headFragments.has(path)).length;
	console.log(`CATCHUP_TOTAL head=${head} versions=${sections.length} sections=${sections.filter(section => section.entries > 0).length} entries=${sections.reduce((sum, section) => sum + section.entries, 0)} folded_fragments=${folded.size} folded_absent_at_head=${absent} delete=${remove.length} keep=${keep.length}${nextPackage ? ` package_version=${through}->${options.nextVersion}` : ""} output=${options.output ?? "none (report only)"}`);
}

function runNotes(root: string, options: Extract<Options, { mode: "notes" }>, gitRaw: Git): void {
	const text = options.ref ? gitRaw(["show", `${options.ref}:CHANGELOG.md`]) : readFileSync(join(root, "CHANGELOG.md"), "utf8");
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const headings = lines.flatMap((line, index) => /^## /.test(line) ? [index] : []);
	const spans = headings.flatMap(index => {
		const version = VERSION_HEADING.exec(lines[index]!)?.[1];
		if (!version) return [];
		return [{ version, start: index, end: headings.find(next => next > index) ?? lines.length }];
	});
	if (!spans.some(span => span.version === options.version))
		refuse(`CHANGELOG.md${options.ref ? ` at ${options.ref}` : ""} has no ## [${options.version}] section`);
	// Like upstream ci-release-notes.ts: aggregate (floor, version] so sections of tags that never
	// got a GitHub release are not stranded; newest first, exact duplicate lines dropped.
	const selected = spans
		.filter(span => compareVersions(span.version, options.version) <= 0 &&
			(options.floor ? compareVersions(span.version, options.floor) > 0 : span.version === options.version))
		.sort((a, b) => compareVersions(b.version, a.version));
	const merged: SectionBody = { comments: [], leading: [], categories: new Map() };
	const seen = new Set<string>();
	for (const span of selected) {
		const body = parseBody(lines.slice(span.start + 1, span.end), `CHANGELOG.md ## [${span.version}]`);
		const take = (from: Entry[], into: Entry[]) => {
			for (const entry of from) {
				if (seen.has(entryKey(entry))) continue;
				seen.add(entryKey(entry));
				into.push(entry);
			}
		};
		take(body.leading, merged.leading);
		for (const [title, entries] of body.categories) {
			const bucket = merged.categories.get(title) ?? [];
			merged.categories.set(title, bucket);
			take(entries, bucket);
		}
	}
	if (!bodyEntries(merged).length) refuse(`CHANGELOG.md ## [${options.version}] has no entries; an empty release body is refused`);
	const notes = `${renderEntries(merged).join("\n").replace(/\n+$/, "")}\n`;
	if (options.output) {
		const output = resolve(root, options.output);
		if (output === join(root, "CHANGELOG.md")) fail("notes never overwrite CHANGELOG.md");
		writeFileSync(output, notes);
		console.error(`NOTES version=${options.version} sections=${selected.map(span => span.version).join(",")} entries=${seen.size} -> ${options.output}`);
		return;
	}
	process.stdout.write(notes);
}

/** Render an immutable source range without promoting or rewriting the source tree. */
async function runSourceNotes(root: string, options: Extract<Options, { mode: "source" }>, git: Git, gitRaw: Git, gitOk: (args: string[]) => boolean, mergeHistory?: Map<string, MergeHistoryEntry>): Promise<void> {
	const base = git(["rev-parse", "--verify", "--end-of-options", `${options.baseTag}^{commit}`]);
	const head = git(["rev-parse", "--verify", "--end-of-options", `${options.head}^{commit}`]);
	if (git(["merge-base", base, head]) !== base) fail("release source must descend from the published notes floor");
	await collectHistory(git, gitRaw, gitOk, base, head, options.baseTag, options.head, githubMergedPulls(git, gitOk), mergeHistory);
	const bodies = (ref: string): SectionBody[] => {
		const text = gitRaw(["show", `${ref}:CHANGELOG.md`]);
		const section = locateUnreleased(text);
		const result = [parseBody(section.lines.slice(section.unreleasedStart + 1, section.unreleasedEnd), `${ref}:Unreleased`)];
		for (const path of git(["ls-tree", "-r", "--name-only", ref, "--", "changelog.d"]).split("\n").filter(Boolean)) {
			if (!FRAGMENT_PATH.test(path)) fail(`invalid release fragment: ${path}`);
			const fragment = parseFragment(path, gitRaw(["show", `${ref}:${path}`]));
			result.push({ comments: [], leading: [], categories: new Map([[fragment.category, fragment.entries]]) });
		}
		// Manual release bumps may have promoted notes in this range. Include new
		// sections too; pre-existing section entries remain in the baseline set.
		let start = section.unreleasedEnd;
		while (start < section.lines.length) {
			const next = section.lines.findIndex((line, index) => index > start && line.startsWith("## "));
			const end = next < 0 ? section.lines.length : next;
			if (VERSION_HEADING.test(section.lines[start]!)) result.push(parseBody(section.lines.slice(start + 1, end), `${ref}:${section.lines[start]}`));
			start = end;
		}
		return result;
	};
	const seen = new Set(bodies(base).flatMap(body => bodyEntries(body).map(entryKey)));
	const merged: SectionBody = { comments: [], leading: [], categories: new Map() };
	for (const body of bodies(head)) {
		const take = (entries: Entry[], target: Entry[]) => {
			for (const entry of entries) {
				if (seen.has(entryKey(entry))) continue;
				seen.add(entryKey(entry));
				target.push(entry);
			}
		};
		take(body.leading, merged.leading);
		for (const [category, entries] of body.categories) {
			const target = merged.categories.get(category) ?? [];
			merged.categories.set(category, target);
			take(entries, target);
		}
	}
	if (!bodyEntries(merged).length) refuse("nothing to release in the selected source range");
	const output = resolve(root, options.output);
	if (output === join(root, "CHANGELOG.md")) fail("source notes never overwrite CHANGELOG.md");
	writeFileSync(output, `${renderEntries(merged).join("\n").replace(/\n+$/, "")}\n`);
	console.log(`SOURCE_NOTES version=${options.version} source_sha=${head} base_sha=${base}`);
}
