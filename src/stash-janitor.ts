/**
 * Stash janitor core (ompkit-9j0qg, STASHJANITOR1): archive and drop git stashes older than 30 days in the
 * repos it is given, then age out its own backups after 90 days. No scheduling lives here.
 *
 * Per old stash, in order; any failure keeps the stash and is that repo's failure:
 * 1. backup ref `refs/stash-backup/<YYYYMMDD>/<NNN>` (NNN = the stash's index in the listing; a ref already at the
 *    same sha is reused, one at another sha moves on to the next unused number), read back before going on;
 * 2. the stash's diff, written atomically to
 *    `<stateDir>/stash-archive/<YYYYMMDD>/<repo-basename>-<8 hex of sha256(real path)>/<NNN>.diff`;
 * 3. an `archive` row appended and fsynced to `<stateDir>/stash-archive/<YYYYMMDD>/manifest.jsonl`;
 * 4. a self-checking drop: `git stash drop` only takes an index, so the stash list is read again, the sha's
 *    current index is dropped and the sha git prints is compared with the intended one. A different sha means a
 *    concurrent `git stash` moved the index: that stash is stored back at once under its own message and the
 *    intended one waits for the next run.
 *
 * The default is a dry run: no ref, file or manifest is written and nothing is dropped; the report still counts.
 * Every git call is bounded (30 s x the host load factor) and runs with GIT_OPTIONAL_LOCKS=0.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, delimiter, join, resolve } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { appendJsonl } from "./kitlib/jsonl.ts";
import { loadFactor } from "./kitlib/load.ts";
import { run, runSync, type RunOptions, type RunResult } from "./kitlib/run.ts";
import { fleetWatchRepos } from "./scratch.ts";

const DAY_MS = 86_400_000;
const GIT_DEADLINE_S = 30;
const LOCK_DEADLINE_S = 10;
const SMALL_OUTPUT_BYTES = 8 << 20;
/** A stash whose diff is larger than this is kept (reason diff-too-large): the diff is held in memory once. */
export const STASH_DIFF_MAX_BYTES = 64 << 20;
export const STASH_OLDER_THAN_DAYS_DEFAULT = 30;
export const STASH_RETENTION_DAYS_DEFAULT = 90;
const BACKUP_REF_PREFIX = "refs/stash-backup/";
const BACKUP_REF_PATTERN = /^refs\/stash-backup\/(\d{8})\/\d{3}$/;
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** `Dropped stash@{1} (<sha>)`: matched on the stash name and sha only, so a translated git still parses. */
const DROPPED_PATTERN = /stash@\{\d+\} \(([0-9a-f]{40}|[0-9a-f]{64})\)/;
const RESTORED_FALLBACK_MESSAGE = "restored by omp-kit stash-janitor";

/** The bounded process runner every per-repo git call goes through; `run` from kitlib by default. */
export type StashRunner = (argv: readonly string[], options: RunOptions) => Promise<RunResult>;

export type StashSkipReason = "deadline" | "timeout" | "not-a-git-repo" | "duplicate" | "list-failed";
export type StashFailureReason =
	| "backup-ref-failed" | "diff-unavailable" | "diff-too-large" | "diff-write-failed" | "manifest-append-failed"
	| "drop-failed" | "drop-unverified" | "drop-index-shifted" | "restore-failed" | "dropped-row-append-failed"
	| "prune-list-failed" | "prune-record-failed" | "prune-ref-failed";

export interface StashFailure {
	/** The stash (or, for a prune failure, the backup ref's target) the failure is about. */
	sha: string | null;
	step: "backup-ref" | "diff" | "manifest" | "drop" | "prune";
	reason: StashFailureReason;
	detail: string;
}

export interface StashRepoReport {
	repo: string;
	stashes_before: number;
	/** Stashes older than the cutoff when the run listed them. */
	old: number;
	/** Old stashes with a verified backup ref, a diff file and an `archive` manifest row from this run. */
	archived: number;
	dropped: number;
	/** Old stashes this run left in place (every old stash in a dry run). */
	kept: number;
	stashes_after: number;
	/** Backup refs past retention that this run deleted. */
	pruned_refs: number;
	/** Backup refs past retention found before any deletion; a dry run reports these and deletes none. */
	expired_refs: number;
	/** Old stashes that were archived and then no longer listed when their drop came. */
	gone?: number;
	/** The run stopped at `deadlineMs` with old stashes of this repo not yet reached. */
	stopped?: "deadline";
	skipped?: { reason: StashSkipReason; detail?: string };
	failed?: StashFailure[];
}

export interface StashJanitorReport {
	apply: boolean;
	/** The UTC date bucket (YYYYMMDD) this run archives under. */
	date: string;
	older_than_days: number;
	retention_days: number;
	repos: StashRepoReport[];
	/** Archive date directories past retention that this run removed. */
	pruned_dirs: string[];
	/** Failures that belong to no single repo (an archive directory that could not be removed). */
	errors: string[];
	totals: {
		repos: number; skipped: number; failed: number; stashes_before: number; old: number; archived: number;
		dropped: number; kept: number; stashes_after: number; pruned_refs: number; expired_refs: number; pruned_dirs: number;
	};
}

export interface StashJanitorInput {
	/** Where `discoverStashRepos` looks when `repos` is not given. */
	home: string;
	/** The repos to look at; `discoverStashRepos(home)` when absent. */
	repos?: readonly string[];
	/** The instant ages are measured against (epoch ms). */
	nowMs: number;
	/** Only `true` writes or drops anything. */
	apply?: boolean;
	/** The kit state root (private, 0700); archives go under `<stateDir>/stash-archive`. */
	stateDir: string;
	olderThanDays?: number;
	retentionDays?: number;
	/** Wall-clock instant (epoch ms, as `clock()` reads it) after which no further repo or stash is started. */
	deadlineMs?: number;
	runner?: StashRunner;
	/** Wall clock for `deadlineMs`; `Date.now` by default. */
	clock?: () => number;
}

interface GitResult { ok: boolean; timedOut: boolean; truncated: boolean; bytes: Uint8Array; text: string; error: string }
interface StashEntry { sha: string; index: number; message: string; ctMs: number }

function gitEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.GIT_OPTIONAL_LOCKS = "0";
	return env;
}

function describe(result: RunResult): GitResult {
	const decoder = new TextDecoder();
	const stderr = decoder.decode(result.stderr).trim();
	const error = result.timed_out ? "git timed out" : result.truncated ? "git output exceeded its cap"
		: stderr !== "" ? stderr.split("\n")[0] ?? "" : `git exited ${String(result.rc)}`;
	return { ok: result.rc === 0 && !result.timed_out && !result.truncated, timedOut: result.timed_out, truncated: result.truncated,
		bytes: result.stdout, text: decoder.decode(result.stdout), error };
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function dateBucket(nowMs: number): string {
	return new Date(nowMs).toISOString().slice(0, 10).replaceAll("-", "");
}

/** Start of a YYYYMMDD bucket in epoch ms (UTC), or null when the eight digits are not a calendar date. */
function bucketStartMs(bucket: string): number | null {
	const ms = Date.UTC(Number(bucket.slice(0, 4)), Number(bucket.slice(4, 6)) - 1, Number(bucket.slice(6, 8)));
	return Number.isFinite(ms) && dateBucket(ms) === bucket ? ms : null;
}

/** Where one repo's diffs for one date bucket live; `repoRealPath` is the repo's real path. */
export function stashArchiveRepoDir(stateDir: string, date: string, repoRealPath: string): string {
	const digest = createHash("sha256").update(repoRealPath, "utf8").digest("hex").slice(0, 8);
	return join(resolve(stateDir), "stash-archive", date, `${basename(repoRealPath)}-${digest}`);
}

function hasGitEntry(dir: string): boolean {
	try {
		return lstatSync(dir).isDirectory() && !lstatSync(join(dir, ".git")).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * The repos whose stashes the janitor looks at: OMP_KIT_STASH_REPOS (a path-delimiter list) alone when set; else
 * every ~/Developer/* directory with a real `.git`, every repo fleet-watch.json names and ~/.claude when it is a
 * repo. De-duplicated by git common dir, so a repo and its worktrees (one stash list) appear once. A directory
 * that is not a repo is left out, except in the override list, where the run reports it as skipped.
 */
export function discoverStashRepos(home: string): string[] {
	const override = process.env.OMP_KIT_STASH_REPOS;
	const fromOverride = override !== undefined && override !== "";
	const candidates: string[] = [];
	if (fromOverride) {
		candidates.push(...override.split(delimiter).map(part => part.trim()).filter(part => part !== ""));
	} else {
		const dev = join(home, "Developer");
		let projects: string[] = [];
		try {
			projects = readdirSync(dev).sort();
		} catch {
			projects = [];
		}
		for (const project of projects) if (hasGitEntry(join(dev, project))) candidates.push(join(dev, project));
		for (const { repo } of fleetWatchRepos(home)) candidates.push(repo);
		if (hasGitEntry(join(home, ".claude"))) candidates.push(join(home, ".claude"));
	}
	const env = gitEnv();
	const seen = new Set<string>();
	const repos: string[] = [];
	for (const repo of candidates) {
		const probe = describe(runSync(["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"],
			{ deadline_s: GIT_DEADLINE_S * loadFactor(), max_output_bytes: SMALL_OUTPUT_BYTES, env }));
		const common = probe.ok ? probe.text.trim() : "";
		if (common === "") {
			if (fromOverride && !repos.includes(repo)) repos.push(repo);
			continue;
		}
		if (seen.has(common)) continue;
		seen.add(common);
		repos.push(repo);
	}
	return repos;
}

/**
 * One pass over `repos`. A repo that is not a work tree root, times out or shares a stash list with one already
 * visited is skipped by reason and the run goes on; a repo not started before `deadlineMs` is skipped "deadline".
 * With `apply`, backup refs older than `retentionDays` are deleted (old value checked) and their archive date
 * directories removed afterwards, each removal recorded in `<stateDir>/stash-archive/prune.jsonl` first.
 */
export async function runStashJanitor(input: StashJanitorInput): Promise<StashJanitorReport> {
	const olderThanDays = input.olderThanDays ?? STASH_OLDER_THAN_DAYS_DEFAULT;
	const retentionDays = input.retentionDays ?? STASH_RETENTION_DAYS_DEFAULT;
	// A zero or NaN cutoff would make every stash old: refuse it rather than drop this week's work.
	if (!(olderThanDays >= 1) || !(retentionDays >= 1) || !Number.isFinite(input.nowMs))
		throw new RangeError("stash-janitor: olderThanDays and retentionDays must be at least 1 and nowMs finite");
	const apply = input.apply === true;
	const nowMs = input.nowMs;
	const stateDir = resolve(input.stateDir);
	const archiveRoot = join(stateDir, "stash-archive");
	const date = dateBucket(nowMs);
	const at = new Date(nowMs).toISOString();
	const runner = input.runner ?? run;
	const clock = input.clock ?? Date.now;
	const env = gitEnv();
	const pastDeadline = (): boolean => input.deadlineMs !== undefined && clock() >= input.deadlineMs;
	const expired = (bucket: string): boolean => {
		const start = bucketStartMs(bucket);
		return start !== null && nowMs - start > retentionDays * DAY_MS;
	};

	const git = async (repo: string, args: readonly string[], maxOutputBytes = SMALL_OUTPUT_BYTES): Promise<GitResult> => {
		try {
			return describe(await runner(["git", "-C", repo, ...args], { deadline_s: GIT_DEADLINE_S * loadFactor(), max_output_bytes: maxOutputBytes, env }));
		} catch (error) {
			return { ok: false, timedOut: false, truncated: false, bytes: new Uint8Array(), text: "", error: messageOf(error) };
		}
	};
	const record = async (path: string, row: Record<string, unknown>): Promise<void> => {
		await appendJsonl(path, () => row, { deadline_s: LOCK_DEADLINE_S, durable: true, state_dir: stateDir });
	};
	/** The stash list, newest first (index 0), or the failure when git failed or printed a line that is not a stash. */
	const listStashes = async (repo: string): Promise<{ entries: StashEntry[] } | { failure: GitResult }> => {
		const listed = await git(repo, ["stash", "list", "--format=%H%x09%ct%x09%gs"]);
		if (!listed.ok) return { failure: listed };
		const entries: StashEntry[] = [];
		for (const line of listed.text.split("\n")) {
			if (line === "") continue;
			const [sha = "", ct = "", ...rest] = line.split("\t");
			if (!SHA_PATTERN.test(sha) || !/^\d+$/.test(ct)) return { failure: { ...listed, ok: false, error: `unreadable stash list line: ${line.slice(0, 80)}` } };
			entries.push({ sha, index: entries.length, message: rest.join("\t"), ctMs: Number(ct) * 1000 });
		}
		return { entries };
	};

	/** Step 1: the backup ref for `sha`, created only where no ref exists and read back. */
	const backupRef = async (repo: string, stash: StashEntry): Promise<{ ref: string; nnn: string } | { error: string }> => {
		for (let number = stash.index; number <= 999; number++) {
			const nnn = String(number).padStart(3, "0");
			const ref = `${BACKUP_REF_PREFIX}${date}/${nnn}`;
			const existing = await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
			if (existing.timedOut) return { error: existing.error };
			if (existing.ok) {
				if (existing.text.trim() === stash.sha) return { ref, nnn };
				continue;
			}
			// The empty old value makes git refuse when the ref appeared in the meantime.
			const created = await git(repo, ["update-ref", ref, stash.sha, ""]);
			if (!created.ok) return { error: created.error };
			const readBack = await git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
			if (!readBack.ok || readBack.text.trim() !== stash.sha) return { error: `${ref} does not resolve to the stash after update-ref` };
			return { ref, nnn };
		}
		return { error: "no unused backup ref number up to 999" };
	};

	/** Steps 1-4 for one old stash. Counts on `row`; a returned failure means the stash was kept. */
	const archiveAndDrop = async (repo: string, real: string, stash: StashEntry, row: StashRepoReport): Promise<StashFailure | null> => {
		const fail = (step: StashFailure["step"], reason: StashFailureReason, detail: string): StashFailure => ({ sha: stash.sha, step, reason, detail });
		const backup = await backupRef(repo, stash);
		if ("error" in backup) return fail("backup-ref", "backup-ref-failed", backup.error);

		const shown = await git(repo, ["stash", "show", "-p", "--binary", "--include-untracked", "--no-color", "--no-ext-diff", "--no-textconv", stash.sha], STASH_DIFF_MAX_BYTES);
		if (shown.truncated) return fail("diff", "diff-too-large", `the diff exceeds ${STASH_DIFF_MAX_BYTES} bytes`);
		if (!shown.ok || shown.bytes.length === 0) return fail("diff", "diff-unavailable", shown.ok ? "git stash show printed nothing" : shown.error);
		const diff = join(stashArchiveRepoDir(stateDir, date, real), `${backup.nnn}.diff`);
		try {
			mkdirSync(stashArchiveRepoDir(stateDir, date, real), { recursive: true, mode: 0o700 });
			atomicReplaceBytes(diff, shown.bytes, { mode: 0o600, durability: "full" });
		} catch (error) {
			return fail("diff", "diff-write-failed", messageOf(error));
		}

		const manifest = join(archiveRoot, date, "manifest.jsonl");
		const common = { repo: real, sha: stash.sha, date, at };
		try {
			await record(manifest, { event: "archive", ...common, message: stash.message, backup_ref: backup.ref, diff, diff_bytes: shown.bytes.length,
				stash_created: new Date(stash.ctMs).toISOString() });
		} catch (error) {
			return fail("manifest", "manifest-append-failed", messageOf(error));
		}
		row.archived++;

		// `git stash drop` takes an index, never a sha: read the list again and check what git says it dropped.
		const relisted = await git(repo, ["stash", "list", "--format=%H%x09%gs"]);
		if (!relisted.ok) return fail("drop", "drop-failed", relisted.error);
		const current = relisted.text.split("\n").filter(line => line !== "").map(line => {
			const [sha = "", ...rest] = line.split("\t");
			return { sha, message: rest.join("\t") };
		});
		const index = current.findIndex(entry => entry.sha === stash.sha);
		if (index < 0) {
			row.gone = (row.gone ?? 0) + 1;
			try { await record(manifest, { event: "gone", ...common }); } catch { /* the stash is not ours to drop any more */ }
			return null;
		}
		const drop = await git(repo, ["stash", "drop", `stash@{${index}}`]);
		const printed = DROPPED_PATTERN.exec(drop.text)?.[1];
		if (printed === undefined) return fail("drop", drop.ok ? "drop-unverified" : "drop-failed", drop.ok ? `unreadable drop output: ${drop.text.trim().slice(0, 120)}` : drop.error);
		if (printed === stash.sha) {
			row.dropped++;
			try {
				await record(manifest, { event: "dropped", ...common });
			} catch (error) {
				// The stash is dropped and fully archived; only the row is missing. Reported, never undone.
				return fail("drop", "dropped-row-append-failed", messageOf(error));
			}
			return null;
		}

		// A concurrent `git stash` moved the index and git dropped another stash: put that one back under its own
		// message (the one it had in the re-listing, or its commit subject when it was pushed after the re-listing).
		let message = current.find(entry => entry.sha === printed)?.message;
		if (message === undefined) {
			const subject = await git(repo, ["log", "-1", "--format=%s", printed]);
			message = subject.ok && subject.text.trim() !== "" ? subject.text.trim() : RESTORED_FALLBACK_MESSAGE;
		}
		const stored = await git(repo, ["stash", "store", "-m", message, printed]);
		try {
			await record(manifest, { event: stored.ok ? "restored" : "restore-failed", ...common, sha: printed, intended: stash.sha, message });
		} catch { /* the failure below already names the sha */ }
		return stored.ok
			? fail("drop", "drop-index-shifted", `git dropped ${printed} instead; it was stored back as "${message}"`)
			: fail("drop", "restore-failed", `git dropped ${printed} instead and storing it back failed (${stored.error}); recover it with: git stash store -m <message> ${printed}`);
	};

	const rows: StashRepoReport[] = [];
	const errors: string[] = [];
	const prunedDirs: string[] = [];
	const seenCommonDirs = new Set<string>();
	/** Buckets whose archive directory must stay this run: a backup ref of theirs is still there. */
	const heldBuckets = new Set<string>();
	/** A repo was not fully looked at, so its backup refs are unknown: no archive directory is removed. */
	let holdAllDirs = false;

	for (const repo of input.repos ?? discoverStashRepos(input.home)) {
		const row: StashRepoReport = { repo, stashes_before: 0, old: 0, archived: 0, dropped: 0, kept: 0, stashes_after: 0, pruned_refs: 0, expired_refs: 0 };
		rows.push(row);
		const skip = (reason: StashSkipReason, detail?: string): void => {
			row.skipped = detail === undefined ? { reason } : { reason, detail };
			if (reason === "deadline" || reason === "timeout" || reason === "list-failed") holdAllDirs = true;
		};
		if (pastDeadline()) { skip("deadline"); continue; }
		// One probe answers "is this a work tree root" and names the stash list's owner (shared by worktrees).
		const probe = await git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-cdup"]);
		if (probe.timedOut) { skip("timeout", probe.error); continue; }
		const [commonDir = "", cdup = ""] = probe.text.split("\n");
		let real = "";
		try { real = realpathSync(repo); } catch { real = ""; }
		if (!probe.ok || commonDir === "" || cdup !== "" || real === "") { skip("not-a-git-repo", probe.ok ? "not the root of a work tree" : probe.error); continue; }
		if (seenCommonDirs.has(commonDir)) { skip("duplicate", `shares its stash list with a repo already visited (${commonDir})`); continue; }
		seenCommonDirs.add(commonDir);

		const listed = await listStashes(repo);
		if ("failure" in listed) { skip(listed.failure.timedOut ? "timeout" : "list-failed", listed.failure.error); continue; }
		const old = listed.entries.filter(entry => nowMs - entry.ctMs > olderThanDays * DAY_MS);
		row.stashes_before = listed.entries.length;
		row.stashes_after = listed.entries.length;
		row.old = old.length;
		const failures: StashFailure[] = [];

		if (apply) {
			for (const stash of old) {
				if (pastDeadline()) { row.stopped = "deadline"; break; }
				const failure = await archiveAndDrop(repo, real, stash, row);
				if (failure !== null) failures.push(failure);
			}
		}

		// Retention of the janitor's own backup refs.
		const refs = await git(repo, ["for-each-ref", "--format=%(refname)%09%(objectname)", BACKUP_REF_PREFIX]);
		if (!refs.ok) {
			holdAllDirs = true;
			failures.push({ sha: null, step: "prune", reason: "prune-list-failed", detail: refs.error });
		} else {
			for (const line of refs.text.split("\n")) {
				const [ref = "", sha = ""] = line.split("\t");
				const bucket = BACKUP_REF_PATTERN.exec(ref)?.[1];
				if (bucket === undefined || !expired(bucket)) continue;
				row.expired_refs++;
				if (!apply) continue;
				try {
					mkdirSync(archiveRoot, { recursive: true, mode: 0o700 });
					await record(join(archiveRoot, "prune.jsonl"), { event: "prune-ref", repo: real, ref, sha, bucket, at });
				} catch (error) {
					heldBuckets.add(bucket);
					failures.push({ sha, step: "prune", reason: "prune-record-failed", detail: messageOf(error) });
					continue;
				}
				// The old value is checked: a ref that moved since the listing is left alone.
				const removed = await git(repo, ["update-ref", "-d", ref, sha]);
				if (removed.ok) row.pruned_refs++;
				else {
					heldBuckets.add(bucket);
					failures.push({ sha, step: "prune", reason: "prune-ref-failed", detail: `${ref}: ${removed.error}` });
				}
			}
		}

		if (apply) {
			const after = await listStashes(repo);
			row.stashes_after = "entries" in after ? after.entries.length : row.stashes_before - row.dropped - (row.gone ?? 0);
		}
		row.kept = row.old - row.dropped - (row.gone ?? 0);
		if (failures.length > 0) row.failed = failures;
	}

	// Archive directories go after their refs, and only when every repo was looked at.
	if (apply && !holdAllDirs) {
		let buckets: string[] = [];
		try {
			buckets = readdirSync(archiveRoot).filter(name => /^\d{8}$/.test(name) && expired(name)).sort();
		} catch {
			buckets = [];
		}
		for (const bucket of buckets) {
			if (heldBuckets.has(bucket)) continue;
			const dir = join(archiveRoot, bucket);
			try {
				if (!lstatSync(dir).isDirectory()) continue;
				await record(join(archiveRoot, "prune.jsonl"), { event: "prune-dir", dir, bucket, at });
				rmSync(dir, { recursive: true });
				prunedDirs.push(dir);
			} catch (error) {
				errors.push(`archive directory ${dir} was not removed: ${messageOf(error)}`);
			}
		}
	}

	const sum = (pick: (row: StashRepoReport) => number): number => rows.reduce((total, row) => total + pick(row), 0);
	return {
		apply, date, older_than_days: olderThanDays, retention_days: retentionDays, repos: rows, pruned_dirs: prunedDirs, errors,
		totals: {
			repos: rows.length, skipped: rows.filter(row => row.skipped !== undefined).length, failed: rows.filter(row => row.failed !== undefined).length,
			stashes_before: sum(row => row.stashes_before), old: sum(row => row.old), archived: sum(row => row.archived), dropped: sum(row => row.dropped),
			kept: sum(row => row.kept), stashes_after: sum(row => row.stashes_after), pruned_refs: sum(row => row.pruned_refs),
			expired_refs: sum(row => row.expired_refs), pruned_dirs: prunedDirs.length,
		},
	};
}
