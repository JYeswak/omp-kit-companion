import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { run, runSync } from "./kitlib/run.ts";
import { privateLock } from "./kitlib/lock.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { digestBytes, dirHasKitMembers, parseCheckMembers } from "./hook-refresh.ts";
import { trailerBeads, verifyBead } from "./verify.ts";
import type { VerifyResult } from "./verify.ts";
import { landCommand, PIPELINE_LAND_ENV } from "./land.ts";
import { closePrForLanded } from "./landed-pr-close.ts";
import { findBoundAttempts, recoverLandJournal, resumePublishedLand } from "./land-published-receipt.ts";
import { findCandidateReceipt, findPublishedReceipt, findTransportIntent, LAND_PUBLICATION_REF, readJournal, remoteTipHolds } from "./land-published-receipt.ts";
import type { LandServicePlatform } from "./land.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

/**
 * AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49) part (b): after a land publishes an exact commit, the kit itself
 * closes the bead that commit names.
 *
 * The published commit's message is the only input: exactly one `Bead: <id>` trailer line names the bead, and a
 * commit with no trailer (or with trailers naming more than one distinct bead) is not this module's business, so the
 * land result stays exactly as it is today. With a bead, the real `verify` runs against the published sha — it owns
 * acceptance replay, the review approval gate, the live readback, the tracker write and the close itself. This module
 * reads that verdict and reports it; it never re-derives acceptance, never runs a grader and never pushes.
 *
 * A close that verify refuses is reported, never swallowed: the caller can say "published but not closed: <code>", and
 * the bead keeps whatever status verify left it in (`in_review` for REWORK, the pre-close status for a gate refusal).
 * A `verify` that throws is not caught here: a crash must not read as an ordinary refusal.
 */
export interface CloseAfterLandInput {
	/** The canonical repository the commit was published from. */
	repo: string;
	/** The tracker's repository when it differs from `repo`; verify binds its tracker from this. */
	trackerRepo?: string;
	/** The exact commit land published (`data.pushed_sha`). */
	publishedSha: string;
	/** The seat that published; verify records it as the closing actor. */
	actor: string;
	env: Record<string, string | undefined>;
	/** Test seam: read the commit message. Receives the git arguments after `git -C <repo>`; null when unreadable. */
	runGit?: (args: string[]) => Promise<string | null>;
	/** Test seam: the verify entry point. Defaults to the real `verifyBead`. */
	verifyFn?: typeof verifyBead;
	/** When true, `detail` stays one line so it can sit inside a JSON result unchanged. */
	json?: boolean;
}

export interface CloseAfterLandResult {
	/** True when a bead trailer was found and verify was asked to close it. */
	attempted: boolean;
	/** True only when verify reported CLOSED. */
	closed: boolean;
	/** `CLOSED`, `NO_BEAD_TRAILER`, or verify's own result code. */
	code: string;
	/** The bead the published commit names; null when no single bead was named. */
	bead: string | null;
	/** One line the land result can carry verbatim, naming the code on any failure. */
	detail: string;
}

/** The git seam's default: `git -C <repo> log -1 --format=%B <sha>`, null when git cannot read the commit. */
async function defaultRunGit(repo: string, env: Record<string, string | undefined>): Promise<(args: string[]) => Promise<string | null>> {
	const gitEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (typeof value === "string") gitEnv[key] = value;
	return async (args: string[]) => {
		const result = await run(["git", "-C", repo, ...args], { deadline_s: 60, env: gitEnv });
		if (result.rc !== 0) return null;
		return new TextDecoder().decode(result.stdout);
	};
}

/**
 * Map verify's verdict onto the close result land reports. CLOSED closes the loop; every other code is a refusal this
 * module reports as-is, with verify's own code and the tail of its log as the detail.
 */
function verdict(result: VerifyResult, bead: string, publishedSha: string, json: boolean): CloseAfterLandResult {
	if (result.code === "CLOSED") {
		return {
			attempted: true,
			closed: true,
			code: "CLOSED",
			bead,
			detail: `published ${publishedSha.slice(0, 12)} and closed ${bead}`,
		};
	}
	// The last few non-empty lines of verify's own log: enough to name the failing box without carrying the replay.
	const kept = (result.log ?? "").split("\n").map(line => line.trimEnd()).filter(line => line.trim() !== "");
	const tail = kept.slice(Math.max(0, kept.length - 6)).join("\n");
	const named = `published but not closed: ${result.code}${tail === "" ? "" : ` — ${tail}`}`;
	return {
		attempted: true,
		closed: false,
		code: result.code,
		bead,
		detail: json ? named.split("\n").map(line => line.trim()).filter(line => line !== "").join(" | ") : named,
	};
}

/**
 * Close the bead a just-published commit names. Returns `attempted: false` with `NO_BEAD_TRAILER` when the message
 * names no bead or more than one distinct bead: the land result then stays exactly as it was before this module existed.
 */
export async function closeAfterLand(input: CloseAfterLandInput): Promise<CloseAfterLandResult> {
	const json = input.json === true;
	const sha = input.publishedSha.trim();
	if (sha === "") {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: "no published sha was named, so no bead can be read from the commit" };
	}
	const runGit = input.runGit ?? (await defaultRunGit(input.repo, input.env));
	const message = await runGit(["log", "-1", "--format=%B", sha]);
	if (message === null) {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: `the message of ${sha.slice(0, 12)} could not be read, so no bead trailer was found` };
	}
	const beads = [...new Set(trailerBeads(message).map(id => id.trim()).filter(id => id !== ""))];
	if (beads.length === 0) {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: `${sha.slice(0, 12)} carries no \`Bead:\` trailer; land's result is unchanged` };
	}
	if (beads.length > 1) {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: `${sha.slice(0, 12)} names ${beads.length} distinct beads (${beads.join(", ")}); one commit closes one bead, so no close was attempted` };
	}
	const bead = beads[0]!;
	// The real verify owns everything after the trailer: acceptance replay, the approval gate, live readback and the
	// tracker write. Its env is the caller's, minus the unset variables.
	const verifyFn = input.verifyFn ?? verifyBead;
	const result = await verifyFn({
		bead,
		exportSha: sha,
		repo: input.repo,
		actor: input.actor,
		trackerRepo: input.trackerRepo ?? input.repo,
		// verify takes defined strings only: an unset variable is absent, never the string "undefined".
		env: Object.fromEntries(Object.entries(input.env).filter(([, value]) => typeof value === "string")) as Record<string, string>,
	});
	return verdict(result, bead, sha, json);
}

/**
 * The registered `land` handler: land publishes, then the kit closes the bead the published commit names.
 *
 * AUTHORVERIFY1 (ompkit-az30ri) part (b). This wrapper lives here rather than inside src/land.ts because that file is
 * held by the z6yym re-parent work the same night; it reads the same publish-success data and never changes the land
 * verdict. A pipeline land (PIPELINE_LAND_ENV) moves its own bead and is left alone, exactly as afterLand does.
 */
export interface LandCommandCloseDeps {
	/** Test seams: the publish step, the close step and the directory land runs in. */
	land?: typeof landCommand;
	close?: typeof closeAfterLand;
	cwd?: () => string;
}
/** The `--exact-parent` flag carries a bare sha or `base..sha`; the candidate is the part after `..`. */
function handlerCandidate(invoked: ParsedCommand): string | null {
	const raw = invoked.flags.get("--exact-parent");
	if (typeof raw !== "string" || raw === "") return null;
	const parts = raw.split("..");
	const candidate = (parts.length > 1 ? parts[parts.length - 1] : parts[0])?.trim() ?? "";
	return candidate === "" ? null : candidate;
}

/** Pre-dispatch repo resolution for the resume check. It intentionally duplicates the post-land
 * resolution below instead of sharing it: that block is landed lines from another bead and stays
 * byte-identical, while the resume needs the repo before land runs. */
function resolveHandlerRepo(cwd: string): string | null {
	const top = runSync(["git", "-C", cwd, "rev-parse", "--show-toplevel"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	if (top.rc !== 0) return null;
	let repoRoot = new TextDecoder().decode(top.stdout).trim();
	// An ovnfs checkout names its canonical source; land commits and publishes there, so the close must read that repo
	// rather than the checkout's own (review finding 4: the published sha is not in the checkout's object store).
	const source = runSync(["git", "-C", repoRoot, "config", "--local", "--get", "ovnfs.source"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	if (source.rc === 0) {
		const named = new TextDecoder().decode(source.stdout).trim();
		if (named !== "" && isAbsolute(named)) repoRoot = named;
	}
	return repoRoot;
}

function unresolvedPriorPublication(candidate: string, message: string): CliResult {
	return {
		code: 77,
		data: { overall: "UNRUN", commit: candidate, candidate_sha: candidate, pushed_sha: null },
		errors: [{ code: "UNRESOLVED_PRIOR_PUBLICATION", message, remediation: "Resolve the prior attempt from its exact receipt (or prove the remote lacks it) before another transport; nothing was pushed." }],
		verification: "UNVERIFIED",
	};
}

/** LOCKAFTERPUSH1 pre-dispatch check for the registered handler. A durable exact receipt for this
 * candidate plus independently proven remote ancestry resumes the real close path without calling
 * the publisher (no second push). A prior unresolved or ambiguous post-transport state refuses
 * typed with zero publisher calls. Anything else — ordinary first land, never-pushed approved
 * successor, proven pre-push refusal retry, or a missing/corrupt/unreadable journal — falls through
 * to land: absence of proof is never permission to skip, and land's own pre-transport gate guards. */
async function preDispatchResume(repo: string, candidate: string, actor: string, env: Record<string, string | undefined>, json: boolean, deps: LandCommandCloseDeps): Promise<CliResult | null> {
	const read = readJournal(repo);
	if (!read.ok) return null;
	// Bound materialized attempts come before the originating identity: a retry names the gated
	// candidate, but the boundary may have transported different bytes. A bound row with an exact
	// receipt plus proven ancestry resumes that receipt's close; a bound row without terminal
	// proof refuses typed, and only when the remote demonstrably lacks every bound byte does the
	// run fall through to the originating-identity checks below. Absence of the original on the
	// remote never authorizes a second transport.
	const bound = findBoundAttempts(read.lines, candidate, LAND_PUBLICATION_REF);
	if (bound.length > 0) {
		for (const attempt of bound) {
			const boundReceipt = findPublishedReceipt(read.lines, attempt.candidate, attempt.base, attempt.publication_ref);
			if (boundReceipt === null) continue;
			const resumed = await resumeCrashCutLand({ repo, candidate: attempt.candidate, base: attempt.base, publicationRef: attempt.publication_ref, actor, env, close: deps.close, json });
			if (resumed.code === "UNRESOLVED_PRIOR_PUBLICATION" && !resumed.attempted) {
				return unresolvedPriorPublication(candidate, resumed.detail);
			}
			return { code: 0, data: { overall: "RESUMED", commit: candidate, candidate_sha: candidate, pushed_sha: boundReceipt.pushed_sha, base: boundReceipt.base, close: resumed }, verification: "PERFORMED" };
		}
		let lackedEveryBoundByte = true;
		for (const attempt of bound) {
			if (remoteTipHolds(repo, "origin", LAND_PUBLICATION_REF, attempt.candidate) !== false) {
				lackedEveryBoundByte = false;
				break;
			}
		}
		if (!lackedEveryBoundByte) {
			return unresolvedPriorPublication(candidate, "A prior bound transport attempt has no terminal proof and the remote holds (or may hold) the attempted bytes, so this run pushes nothing.");
		}
	}
	const receipt = findCandidateReceipt(read.lines, candidate, LAND_PUBLICATION_REF);
	if (receipt !== null) {
		const resumed = await resumeCrashCutLand({ repo, candidate, base: receipt.base, publicationRef: receipt.publication_ref, actor, env, close: deps.close, json });
		if (resumed.code === "UNRESOLVED_PRIOR_PUBLICATION" && !resumed.attempted) {
			return unresolvedPriorPublication(candidate, resumed.detail);
		}
		return { code: 0, data: { overall: "RESUMED", commit: candidate, candidate_sha: candidate, pushed_sha: receipt.pushed_sha, base: receipt.base, close: resumed }, verification: "PERFORMED" };
	}
	if (findTransportIntent(read.lines, candidate, LAND_PUBLICATION_REF) !== null) {
		const proof = remoteTipHolds(repo, "origin", LAND_PUBLICATION_REF, candidate);
		if (proof !== false) {
			return unresolvedPriorPublication(candidate, proof === null
				? "A prior transport intent has no terminal proof and the remote proof is unreadable, so this run pushes nothing."
				: "A prior transport intent has no terminal proof and the remote holds the candidate, so this run pushes nothing.");
		}
	}
	return null;
}

/** The separately authorized `land journal recover` verb: compacts the publication journal without
 * pushing, fetching, verifying or closing. Every refusal leaves the journal untouched. */
export async function landJournalCommand(invoked: ParsedCommand, deps: { cwd?: () => string } = {}): Promise<CliResult> {
	if (invoked.argument !== "recover") {
		return {
			code: 2,
			data: { overall: "NOT_RUN" },
			errors: [{ code: "UNKNOWN_SUBCOMMAND", message: `Unknown land journal action: ${invoked.argument ?? ""}`, remediation: "Run omp-kit land journal recover [--repo PATH] --json; nothing was changed." }],
			verification: "NOT_RUN",
		};
	}
	const repoFlag = invoked.flags.get("--repo");
	const cwd = (deps.cwd ?? process.cwd)();
	const repo = typeof repoFlag === "string" && repoFlag !== "" ? resolve(cwd, repoFlag) : cwd;
	const result = await recoverLandJournal(repo);
	if (!result.ok) {
		const text = `land journal: refused (${result.reason}); nothing was changed`;
		return {
			code: 2,
			data: { overall: "REFUSED", reason: result.reason, text },
			errors: [{ code: "LAND_JOURNAL_RECOVERY_REFUSED", message: `land journal recovery refused: ${result.reason}`, remediation: "Resolve the named condition (corrupt/truncated/unknown journal or a held lock) and retry; no journal row was changed, and nothing was pushed, fetched, verified or closed." }],
			verification: "NOT_RUN",
		};
	}
	const text = `land journal: recovered preserved_rows=${result.preserved_rows} archived_rows=${result.archived_rows} archive=${result.archive_path}`;
	return {
		code: 0,
		data: {
			overall: "RECOVERED",
			archive_path: result.archive_path,
			preserved_rows: result.preserved_rows,
			archived_rows: result.archived_rows,
			archived_bytes: result.archived_bytes,
			preserved_bytes: result.preserved_bytes,
			text,
		},
		verification: "PERFORMED",
	};
}

// ---- HOOKCHAINLAND (ompkit-x9msas.78): refresh canonical managed hooks from the exact landed tree ----

/** The shared-chain installer path inside the landed tree. */
export const HOOK_REFRESH_INSTALLER = "scripts/install-commit-msg-bead.sh";
const MANIFEST_MARKER = "INSTALLATION_MANIFEST";
const MANIFEST_MIN_ROW = 5;
const HOOK_REFRESH_LOCK_WAIT_S = 120;
const HOOK_REFRESH_INSTALL_DEADLINE_S = 180;
const HOOK_REFRESH_CHECK_DEADLINE_S = 120;
const HOOK_REFRESH_ARCHIVE_DEADLINE_S = 60;

function decodeUtf8(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}

function isCommitSha(value: string): boolean {
	if (value.length !== 40 && value.length !== 64) return false;
	for (const ch of value) {
		const digit = ch >= "0" && ch <= "9";
		const hex = ch >= "a" && ch <= "f";
		if (!digit && !hex) return false;
	}
	return true;
}

function safeRelativePath(path: string): boolean {
	if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
	for (const segment of path.split("/")) {
		if (segment === "" || segment === "." || segment === "..") return false;
	}
	return true;
}

function insideDir(parent: string, child: string): boolean {
	const rel = relative(parent, child);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function fileDigest(path: string): string | null {
	try {
		if (!statSync(path).isFile()) return null;
		return digestBytes(readFileSync(path));
	} catch {
		return null;
	}
}

function tailText(text: string, limit = 600): string {
	const trimmed = text.trim();
	return trimmed.length <= limit ? trimmed : trimmed.slice(trimmed.length - limit);
}

function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

/** One row of the installer's sanctioned shared-chain mapping: group, chain, installed name, landed source. */
export interface LandedHookManifestRow {
	group: string;
	chain: string;
	dest: string;
	source: string;
}

/** Parse the installer's own INSTALLATION_MANIFEST heredoc (the one member list; nothing mirrored here). */
export function parseLandedHookManifest(installerText: string): LandedHookManifestRow[] {
	const lines = installerText.split("\n");
	const opener = `<<'${MANIFEST_MARKER}'`;
	let start = -1;
	for (let index = 0; index < lines.length; index += 1) {
		if ((lines[index] as string).includes(opener)) {
			start = index + 1;
			break;
		}
	}
	if (start < 0) return [];
	const rows: LandedHookManifestRow[] = [];
	let closed = false;
	for (let index = start; index < lines.length; index += 1) {
		const line = lines[index] as string;
		if (line === MANIFEST_MARKER) {
			closed = true;
			break;
		}
		if (line.trim() === "") continue;
		const parts = line.trim().split(" ").filter(part => part.length > 0);
		if (parts.length !== MANIFEST_MIN_ROW) return [];
		const [group, chain, dest, source] = parts as [string, string, string, string, string];
		if (!safeRelativePath(dest) || !safeRelativePath(source)) return [];
		rows.push({ group, chain, dest, source });
	}
	return closed ? rows : [];
}

/** A managed artifact whose before/after SHA-256 the land receipt records. */
export interface LandHookArtifact {
	member: string;
	source: string | null;
	before_sha256: string | null;
	after_sha256: string | null;
	changed: boolean;
}

export interface LandHookRefreshReceipt {
	required: boolean;
	ok: boolean;
	code: "UNCHANGED" | "NOT_OPTED_IN" | "REFRESHED" | "FRESH" | "HOOK_CHAIN_STALE";
	published_sha: string;
	base_sha: string | null;
	changed_sources: string[];
	hooks_dir: string | null;
	installer_sha256: string | null;
	artifacts: LandHookArtifact[];
	detail: string;
	remedy?: string;
	check?: { rc: number | null; output: string };
}

interface HookLocation {
	hooksDir: string;
	gitDir: string;
	workTree: string | null;
	membersRoot: string;
}

interface ArtifactSpec {
	member: string;
	source: string | null;
	path: string;
}

function gitSyncText(repo: string, args: readonly string[], maxBytes = 4 << 20): { rc: number | null; text: string } {
	const result = runSync(["git", "-C", repo, ...args], { deadline_s: HOOK_REFRESH_ARCHIVE_DEADLINE_S, max_output_bytes: maxBytes });
	return { rc: result.rc, text: decodeUtf8(result.stdout).trim() };
}

function resolveHookLocation(repo: string): HookLocation | null {
	const hooks = gitSyncText(repo, ["rev-parse", "--git-path", "hooks"], 1 << 16);
	if (hooks.rc !== 0 || hooks.text === "") return null;
	const rawHooks = hooks.text;
	const hooksDir = isAbsolute(rawHooks) ? rawHooks : resolve(repo, rawHooks);
	const gitDirResult = gitSyncText(repo, ["rev-parse", "--absolute-git-dir"], 1 << 16);
	if (gitDirResult.rc !== 0 || gitDirResult.text === "") return null;
	const gitDir = gitDirResult.text;
	const top = gitSyncText(repo, ["rev-parse", "--show-toplevel"], 1 << 16);
	const workTree = top.rc === 0 && top.text !== "" ? top.text : null;
	// KITHOOKDIRT1: a tracked hooks dir keeps kit members in the git-dir mirror.
	let tracked = false;
	const listed = gitSyncText(repo, ["ls-files", "--", hooksDir], 1 << 16);
	if (listed.rc === 0 && listed.text !== "") tracked = true;
	const membersRoot = tracked ? join(gitDir, "omp-kit-hooks") : hooksDir;
	return { hooksDir, gitDir, workTree, membersRoot };
}

function artifactSpecs(repo: string, location: HookLocation, rows: readonly LandedHookManifestRow[]): ArtifactSpec[] {
	const specs: ArtifactSpec[] = [];
	const seen = new Set<string>();
	const add = (spec: ArtifactSpec): void => {
		if (seen.has(spec.path)) return;
		seen.add(spec.path);
		specs.push(spec);
	};
	for (const row of rows) {
		const installedPath = join(location.membersRoot, "hooks.d", row.chain, row.dest);
		if (!insideDir(location.membersRoot, installedPath)) continue;
		const rel = relative(repo, installedPath);
		add({ member: rel === "" ? installedPath : rel, source: row.source, path: installedPath });
	}
	const chains = [...new Set(rows.map(row => row.chain))].sort();
	for (const chain of chains) {
		const entry = join(location.hooksDir, chain);
		const entryRel = relative(repo, entry);
		add({ member: entryRel === "" ? entry : entryRel, source: null, path: entry });
		const dispatcher = join(location.hooksDir, "hooks.d", chain, "99-omp-kit-managed");
		const dispatcherRel = relative(repo, dispatcher);
		add({ member: dispatcherRel === "" ? dispatcher : dispatcherRel, source: null, path: dispatcher });
	}
	return specs;
}

function sanitizedInstallerEnv(tmpDir: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value !== "string") continue;
		if (key.startsWith("GIT_")) continue;
		env[key] = value;
	}
	env.TMPDIR = tmpDir;
	return env;
}

function staleReceipt(input: {
	repo: string;
	publishedSha: string;
	baseSha: string | null;
	changedSources: string[];
	hooksDir: string | null;
	installerSha256: string | null;
	artifacts: LandHookArtifact[];
	detail: string;
	check?: { rc: number | null; output: string };
}): LandHookRefreshReceipt {
	const published = input.publishedSha;
	const remedy = `Do not push again: ${published} is published on the target. Hook activation failed (${input.detail}). Reinstall from that exact commit and retry once: in a checkout whose scripts/ match ${published}, run sh scripts/install-commit-msg-bead.sh ${shellQuote(input.repo)}, then rerun the hook check.`;
	return {
		required: true,
		ok: false,
		code: "HOOK_CHAIN_STALE",
		published_sha: published,
		base_sha: input.baseSha,
		changed_sources: input.changedSources,
		hooks_dir: input.hooksDir,
		installer_sha256: input.installerSha256,
		artifacts: input.artifacts,
		detail: input.detail,
		remedy,
		...(input.check === undefined ? {} : { check: input.check }),
	};
}

/**
 * At the common land facade, refresh the canonical repository's installed managed hook chain
 * from the exact published commit when that land changed the shared-chain installer or one of
 * the sources its own manifest maps. Ordinary lands and repositories with no kit members are
 * never written. The installer and helpers come from the landed tree in git, never the working
 * copy or a prior release; freshness is read back through the same exact-source installer --check.
 */
export async function refreshLandedHooks(input: { repo: string; publishedSha: string; baseSha?: string | null }): Promise<LandHookRefreshReceipt> {
	const repo = resolve(input.repo);
	const published = input.publishedSha;
	const baseInput = input.baseSha ?? null;
	const unchanged = (code: "UNCHANGED" | "NOT_OPTED_IN", detail: string, hooksDir: string | null = null, baseSha: string | null = baseInput, changedSources: string[] = []): LandHookRefreshReceipt => ({
		required: false, ok: true, code, published_sha: published, base_sha: baseSha, changed_sources: changedSources,
		hooks_dir: hooksDir, installer_sha256: null, artifacts: [], detail,
	});
	if (!isCommitSha(published)) return unchanged("UNCHANGED", `published sha ${published.slice(0, 24)} is not a commit id; no hook refresh attempted`);
	const location = resolveHookLocation(repo);
	if (location === null) return unchanged("UNCHANGED", "canonical repository hooks path is unreadable; no hook refresh attempted");
	const realpathOr = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
	const hooksPresent = (() => { try { return statSync(location.hooksDir).isDirectory(); } catch { return false; } })();
	const mirrorRoot = join(location.gitDir, "omp-kit-hooks");
	const hasMembers = hooksPresent && (dirHasKitMembers(location.hooksDir) || dirHasKitMembers(mirrorRoot));
	if (!hasMembers) return unchanged("NOT_OPTED_IN", "no kit hook members installed in the canonical repository; refresh never writes such a repo", location.hooksDir);
	// Validate the managed hooks path stays inside this repository (git dir or work tree): never write unowned hooks.
	const realGitDir = realpathOr(location.gitDir);
	const realHooks = realpathOr(location.hooksDir);
	const realWorkTree = location.workTree === null ? null : realpathOr(location.workTree);
	const ownedHooks = insideDir(realGitDir, realHooks) || (realWorkTree !== null && insideDir(realWorkTree, realHooks));
	if (!ownedHooks) {
		return staleReceipt({
			repo, publishedSha: published, baseSha: baseInput, changedSources: [], hooksDir: location.hooksDir,
			installerSha256: null, artifacts: [],
			detail: `managed hooks path ${location.hooksDir} is outside the canonical repository; refusing to write unowned hooks`,
		});
	}
	let baseSha: string | null = null;
	if (baseInput !== null && isCommitSha(baseInput) && baseInput !== published && gitSyncText(repo, ["cat-file", "-e", `${baseInput}^{commit}`], 1 << 16).rc === 0) baseSha = baseInput;
	if (baseSha === null) {
		const parent = gitSyncText(repo, ["rev-parse", "--verify", "--quiet", `${published}^`], 1 << 16);
		if (parent.rc === 0 && isCommitSha(parent.text)) baseSha = parent.text;
	}
	let changed: string[];
	if (baseSha !== null) {
		const diff = gitSyncText(repo, ["diff", "--name-only", baseSha, published], 4 << 20);
		if (diff.rc !== 0) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: [], hooksDir: location.hooksDir,
				installerSha256: null, artifacts: [],
				detail: `cannot diff pre-land tip ${baseSha.slice(0, 12)} to ${published.slice(0, 12)}`,
			});
		}
		changed = diff.text.split("\n").map(line => line.trim()).filter(line => line !== "");
	} else {
		const diff = gitSyncText(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", published], 4 << 20);
		if (diff.rc !== 0) {
			return staleReceipt({
				repo, publishedSha: published, baseSha: null, changedSources: [], hooksDir: location.hooksDir,
				installerSha256: null, artifacts: [],
				detail: `cannot list the files of root landed commit ${published.slice(0, 12)}`,
			});
		}
		changed = diff.text.split("\n").map(line => line.trim()).filter(line => line !== "");
	}
	const installerRun = runSync(["git", "-C", repo, "show", `${published}:${HOOK_REFRESH_INSTALLER}`], { deadline_s: HOOK_REFRESH_ARCHIVE_DEADLINE_S, max_output_bytes: 4 << 20 });
	if (installerRun.rc !== 0 || installerRun.timed_out || installerRun.truncated) {
		// A repository that carries installed kit members may be a product repo whose own landed
		// tree has no shared-chain installer (the kit source lives in the kit repo). Only a land
		// that touches the installer path itself is a refresh request that cannot be satisfied.
		if (changed.includes(HOOK_REFRESH_INSTALLER)) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: [HOOK_REFRESH_INSTALLER], hooksDir: location.hooksDir,
				installerSha256: null, artifacts: [],
				detail: `exact landed installer ${HOOK_REFRESH_INSTALLER} is unreadable at ${published}`,
			});
		}
		return unchanged("UNCHANGED", `landed tree ${published.slice(0, 12)} carries no shared-chain installer; installed hooks left alone`, location.hooksDir, baseSha, []);
	}
	const installerText = decodeUtf8(installerRun.stdout);
	const installerDigest = digestBytes(installerRun.stdout);
	const rows = parseLandedHookManifest(installerText);
	if (rows.length === 0) {
		if (changed.includes(HOOK_REFRESH_INSTALLER)) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: [HOOK_REFRESH_INSTALLER], hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: [],
				detail: `exact landed installer ${HOOK_REFRESH_INSTALLER} has no readable INSTALLATION_MANIFEST`,
			});
		}
		return unchanged("UNCHANGED", `landed installer has no readable INSTALLATION_MANIFEST and no installer source changed; installed hooks left alone`, location.hooksDir, baseSha, []);
	}
	const sanctioned = new Set<string>([HOOK_REFRESH_INSTALLER, ...rows.map(row => row.source)]);
	const changedSanctioned = changed.filter(path => sanctioned.has(path)).sort();
	if (changedSanctioned.length === 0) {
		return unchanged("UNCHANGED", `landed commit ${published.slice(0, 12)} changed no shared-chain installer source; installed hooks left alone`, location.hooksDir, baseSha, []);
	}
	const specs = artifactSpecs(repo, location, rows);
	const beforeDigests = new Map<string, string | null>();
	for (const spec of specs) beforeDigests.set(spec.path, fileDigest(spec.path));
	let lock: Awaited<ReturnType<typeof privateLock>> | null = null;
	const tmp = ownedTmp("land-hook-refresh", { bead: "ompkit-x9msas.78" });
	const buildArtifacts = (): LandHookArtifact[] => {
		const changedSet = new Set(changedSanctioned);
		const artifacts: LandHookArtifact[] = [];
		for (const spec of specs) {
			const before = beforeDigests.get(spec.path) ?? null;
			const after = fileDigest(spec.path);
			const affected = spec.source === null || changedSet.has(spec.source) || before !== after;
			if (!affected) continue;
			artifacts.push({ member: spec.member, source: spec.source, before_sha256: before, after_sha256: after, changed: before !== after });
		}
		return artifacts;
	};
	try {
		try {
			const lockStateDir = join(location.gitDir, "omp-kit", "locks");
			mkdirSync(lockStateDir, { recursive: true, mode: 0o700 });
			lock = await privateLock({ namespace: "land-hooks", path: location.hooksDir }, { state_dir: lockStateDir, deadline_s: HOOK_REFRESH_LOCK_WAIT_S });
		} catch (error) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: buildArtifacts(),
				detail: `could not serialize refresh under canonical custody: ${error instanceof Error ? error.message : String(error)}`,
			});
		}
		const treeDir = join(tmp.path, "tree");
		mkdirSync(treeDir, { recursive: true });
		const archivePath = join(tmp.path, "landed.tar");
		const paths = [...new Set([HOOK_REFRESH_INSTALLER, ...rows.map(row => row.source)])].sort();
		const archive = runSync(["git", "-C", repo, "archive", "--format=tar", `--output=${archivePath}`, published, "--", ...paths], {
			deadline_s: HOOK_REFRESH_ARCHIVE_DEADLINE_S, max_output_bytes: 1 << 20,
		});
		if (archive.rc !== 0) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: buildArtifacts(),
				detail: `cannot export the exact landed tree ${published.slice(0, 12)}: ${tailText(decodeUtf8(archive.stderr))}`,
			});
		}
		const extracted = runSync(["tar", "-xf", archivePath, "-C", treeDir], { deadline_s: HOOK_REFRESH_ARCHIVE_DEADLINE_S, max_output_bytes: 1 << 20 });
		if (extracted.rc !== 0) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: buildArtifacts(),
				detail: `cannot unpack the exact landed tree ${published.slice(0, 12)}: ${tailText(decodeUtf8(extracted.stderr))}`,
			});
		}
		const installerOnDisk = join(treeDir, HOOK_REFRESH_INSTALLER);
		if (fileDigest(installerOnDisk) !== installerDigest) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: buildArtifacts(),
				detail: `exported installer bytes do not match ${published.slice(0, 12)}:${HOOK_REFRESH_INSTALLER}`,
			});
		}
		const env = sanitizedInstallerEnv(tmp.path);
		const installed = await run(["sh", installerOnDisk, repo], { cwd: repo, env, deadline_s: HOOK_REFRESH_INSTALL_DEADLINE_S, max_output_bytes: 4 << 20 });
		const installOutput = `${decodeUtf8(installed.stdout)}${decodeUtf8(installed.stderr)}`;
		if (installed.rc !== 0 || installed.timed_out || installed.killed || installed.truncated) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: buildArtifacts(),
				detail: `exact-source installer exited rc ${String(installed.rc)}${installed.timed_out ? " (timed out)" : ""}${installed.killed ? " (killed)" : ""}: ${tailText(installOutput)}`,
			});
		}
		const checked = await run(["sh", installerOnDisk, "--check", repo], { cwd: repo, env, deadline_s: HOOK_REFRESH_CHECK_DEADLINE_S, max_output_bytes: 4 << 20 });
		const checkOutput = `${decodeUtf8(checked.stdout)}${decodeUtf8(checked.stderr)}`;
		const checkSummary = { rc: checked.rc, output: tailText(checkOutput, 400) };
		const checkProblems = parseCheckMembers(checkOutput);
		if (checked.rc !== 0 || checked.timed_out || checked.killed || checked.truncated || checkProblems.length > 0) {
			return staleReceipt({
				repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
				installerSha256: installerDigest, artifacts: buildArtifacts(),
				detail: `exact-source installer --check is not fresh (rc ${String(checked.rc)}, ${checkProblems.length} drift row(s)): ${tailText(checkOutput)}`,
				check: checkSummary,
			});
		}
		const changedSet = new Set(changedSanctioned);
		const expectedRows = rows.filter(row => changedSet.has(row.source));
		for (const row of expectedRows) {
			const installedPath = join(location.membersRoot, "hooks.d", row.chain, row.dest);
			const afterDigest = fileDigest(installedPath);
			const sourceDigest = fileDigest(join(treeDir, row.source));
			if (afterDigest === null || sourceDigest === null || afterDigest !== sourceDigest) {
				return staleReceipt({
					repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
					installerSha256: installerDigest, artifacts: buildArtifacts(),
					detail: `installed ${row.chain}/${row.dest} does not match landed ${row.source} (installed ${afterDigest ?? "missing"}, landed ${sourceDigest ?? "missing"})`,
					check: checkSummary,
				});
			}
		}
		const artifacts = buildArtifacts();
		const refreshed = artifacts.some(artifact => artifact.changed);
		return {
			required: true,
			ok: true,
			code: refreshed ? "REFRESHED" : "FRESH",
			published_sha: published,
			base_sha: baseSha,
			changed_sources: changedSanctioned,
			hooks_dir: location.hooksDir,
			installer_sha256: installerDigest,
			artifacts,
			detail: `${refreshed ? "refreshed" : "verified"} managed hooks from ${published.slice(0, 12)} (${changedSanctioned.join(", ")}); exact-source --check fresh`,
			check: checkSummary,
		};
	} catch (error) {
		return staleReceipt({
			repo, publishedSha: published, baseSha, changedSources: changedSanctioned, hooksDir: location.hooksDir,
			installerSha256: installerDigest, artifacts: buildArtifacts(),
			detail: `hook refresh failed: ${error instanceof Error ? error.message : String(error)}`,
		});
	} finally {
		if (lock !== null) { try { lock.release(); } catch { /* release failure must not hide the receipt */ } }
		tmp.cleanup();
	}
}

export async function landCommandWithClose(invoked: ParsedCommand, native?: LandServicePlatform, deps: LandCommandCloseDeps = {}): Promise<CliResult> {
	if (process.env[PIPELINE_LAND_ENV] !== "1") {
		const preRepo = resolveHandlerRepo((deps.cwd ?? process.cwd)());
		const preCandidate = handlerCandidate(invoked);
		if (preRepo !== null && preCandidate !== null) {
			const resumed = await preDispatchResume(preRepo, preCandidate, process.env.AGENT_NAME ?? "unknown", process.env, invoked.json, deps);
			if (resumed !== null) return resumed;
		}
	}
	const result = await (deps.land ?? landCommand)(invoked, native);
	const data = result.data as Record<string, unknown> | null;
	if (result.code !== 0 || data === null || typeof data !== "object" || data.overall !== "PUSHED") return result;
	const published = typeof data.pushed_sha === "string" && data.pushed_sha !== "" ? data.pushed_sha : typeof data.commit === "string" && data.commit !== "" ? data.commit : null;
	if (published === null) return result;
	const top = runSync(["git", "-C", (deps.cwd ?? process.cwd)(), "rev-parse", "--show-toplevel"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	if (top.rc !== 0) return result;
	let repoRoot = new TextDecoder().decode(top.stdout).trim();
	// An ovnfs checkout names its canonical source; land commits and publishes there, so the close must read that repo
	// rather than the checkout's own (review finding 4: the published sha is not in the checkout's object store).
	const source = runSync(["git", "-C", repoRoot, "config", "--local", "--get", "ovnfs.source"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	if (source.rc === 0) {
		const named = new TextDecoder().decode(source.stdout).trim();
		if (named !== "" && isAbsolute(named)) repoRoot = named;
	}
	// HOOKCHAINLAND: direct and conveyor lands both refresh a canonical repo's installed chain
	// before any auto-close opt-out, so a landed hook fix can never stay dormant on disk.
	const hookRefresh = await refreshLandedHooks({ repo: repoRoot, publishedSha: published, baseSha: typeof data.base === "string" ? data.base : null });
	const withRefresh: Record<string, unknown> = { ...data, hook_refresh: hookRefresh };
	if (!hookRefresh.ok) {
		const detail = hookRefresh.detail;
		const error = { code: "HOOK_CHAIN_STALE", message: detail, remediation: hookRefresh.remedy ?? "" };
		// A pipeline land owns its own bead transition: it must never receive a `close` key.
		if (process.env[PIPELINE_LAND_ENV] === "1") {
			return { ...result, data: withRefresh, errors: [...(result.errors ?? []), error] };
		}
		const close = { attempted: false, closed: false, code: "HOOK_CHAIN_STALE", bead: null, detail };
		const text = typeof data.text === "string" ? `${data.text} ${detail}` : undefined;
		return {
			...result,
			data: { ...withRefresh, close, ...(text === undefined ? {} : { text }) },
			errors: [...(result.errors ?? []), error],
		};
	}
	if (process.env[PIPELINE_LAND_ENV] === "1") return { ...result, data: withRefresh };
	const close = await (deps.close ?? closeAfterLand)({ repo: repoRoot, publishedSha: published, actor: process.env.AGENT_NAME ?? "unknown", env: process.env, json: invoked.json });
	const queue = data.exact_parent_queue; const receipt = data.exact_parent_receipt;
	const candidates = [queue && typeof queue === "object" && "root_candidate" in queue ? (queue as Record<string, unknown>).root_candidate : undefined, receipt && typeof receipt === "object" && "old_sha" in receipt ? (receipt as Record<string, unknown>).old_sha : undefined, data.candidate_sha, data.commit, published];
	let prClose: ReturnType<typeof closePrForLanded> = null;
	for (const value of candidates) if (typeof value === "string" && value !== "") { prClose = closePrForLanded(repoRoot, value, published); if (prClose !== null) break; }
	const text = typeof data.text === "string" && close.attempted ? `${data.text} ${close.detail}` : undefined;
	return { ...result, data: { ...withRefresh, close, ...(prClose === null ? {} : { pr_close: prClose }), ...(text === undefined ? {} : { text }) } };
}

/**
 * LOCKAFTERPUSH1 (ompkit-x9msas.117): resume a land that crashed between durable receipt and close.
 * Only an exact published receipt plus independently proven remote ancestry (isolated fetch of the
 * canonical ref, no local-main move) authorizes the real close path: `closeAfterLand` runs against
 * the already-pushed sha, so the tracker closes with exactly one remote push. Any other proof
 * state returns typed unresolved-prior-publication without pushing or closing.
 */
export async function resumeCrashCutLand(input: {
	repo: string;
	candidate: string;
	base: string;
	publicationRef: string;
	actor: string;
	env: Record<string, string | undefined>;
	close?: typeof closeAfterLand;
	json?: boolean;
}): Promise<CloseAfterLandResult | { attempted: false; closed: false; code: "UNRESOLVED_PRIOR_PUBLICATION"; bead: null; detail: string }> {
	const resumed = resumePublishedLand(input.repo, input.candidate, input.base, input.publicationRef);
	if (resumed.outcome === "unknown") {
		return { attempted: false, closed: false, code: "UNRESOLVED_PRIOR_PUBLICATION", bead: null, detail: `no exact published receipt with proven remote ancestry for ${input.candidate.slice(0, 12)} (${resumed.reason}); nothing was pushed or closed` };
	}
	return (input.close ?? closeAfterLand)({ repo: input.repo, publishedSha: resumed.receipt.pushed_sha, actor: input.actor, env: input.env, json: input.json });
}
