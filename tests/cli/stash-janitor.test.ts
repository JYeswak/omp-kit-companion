// ompkit-9j0qg STASHJANITOR1: the stash janitor archives and drops old stashes by sha, keeps a stash whenever a step
// fails, and never loses a stash to an index that moved under it. Every repo here is a real fixture repo.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type * as StashJanitor from "../../src/stash-janitor.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// STASH_JANITOR_MODULE lets scripts/plant-parent.sh run these tests against the parent commit, where the module is absent.
const janitor = (await import(process.env.STASH_JANITOR_MODULE ?? "../../src/stash-janitor.ts")) as typeof StashJanitor;

afterEach(cleanupAllOwnedTmp);

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-07T12:00:00Z");
const DATE = "20261207";
const TMP_ROOT = join(import.meta.dir, "..", "..", "var", "agent-tmp");
mkdirSync(TMP_ROOT, { recursive: true });
// The fixtures sit inside this checkout: the ceiling keeps git from ever answering for the enclosing repo.
const HERMETIC: Record<string, string> = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: realpathSync(TMP_ROOT) };
const GIT_ENV: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) GIT_ENV[key] = value;
Object.assign(GIT_ENV, HERMETIC);

const hermetic: StashJanitor.StashRunner = (argv, options) => run(argv, { ...options, env: { ...options.env, ...HERMETIC } });

function git(repo: string, args: string[], env: Record<string, string> = {}): string {
	const result = runSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=stash-test", "-c", "user.email=stash-test@example.com", ...args],
		{ cwd: repo, deadline_s: fixtureDeadlineS(), max_output_bytes: 1 << 20, env: { ...GIT_ENV, ...env } });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout).trim();
}

/** A fresh world: `root` holds the fixture repos, `state` is the kit state root (not created yet). */
function world(): { root: string; state: string } {
	const root = realpathSync(ownedTmp("stash-janitor", { root: TMP_ROOT }).path);
	return { root, state: join(root, "state") };
}

function makeRepo(root: string, name: string): string {
	const repo = join(root, name);
	mkdirSync(repo, { recursive: true });
	git(repo, ["init", "-q", "-b", "main"]);
	// The name in the seed gives every fixture repo its own commit and stash shas, even within one second.
	writeFileSync(join(repo, "a.txt"), `seed ${name}\n`);
	git(repo, ["add", "a.txt"]);
	git(repo, ["commit", "-qm", "seed [pending]"]);
	return repo;
}

/** Stashes a change to a.txt whose committer date is `ageDays` before NOW; returns the stash's sha. */
function stash(repo: string, message: string, ageDays: number): string {
	writeFileSync(join(repo, "a.txt"), `seed\n${message} line\n`);
	const when = `@${Math.floor((NOW - ageDays * DAY) / 1000)} +0000`;
	git(repo, ["stash", "push", "-qm", message], { GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when });
	return git(repo, ["rev-parse", "stash@{0}"]);
}

function stashList(repo: string): { sha: string; message: string }[] {
	return git(repo, ["stash", "list", "--format=%H%x09%gs"]).split("\n").filter(line => line !== "").map(line => {
		const [sha = "", message = ""] = line.split("\t");
		return { sha, message };
	});
}

function backupRefs(repo: string): Record<string, string> {
	const refs: Record<string, string> = {};
	for (const line of git(repo, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/stash-backup/"]).split("\n")) {
		const [ref = "", sha = ""] = line.split(" ");
		if (ref !== "") refs[ref] = sha;
	}
	return refs;
}

function jsonl(path: string): Record<string, unknown>[] {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").split("\n").filter(line => line !== "").map(line => JSON.parse(line) as Record<string, unknown>);
}

function manifestEvents(state: string, sha: string): unknown[] {
	return jsonl(join(state, "stash-archive", DATE, "manifest.jsonl")).filter(row => row.sha === sha).map(row => row.event);
}

test("STASHJANITOR1 one old and one new stash: only the old one is archived (ref, diff, manifest) and dropped", async () => {
	const { root, state } = world();
	const repo = makeRepo(root, "one");
	const oldSha = stash(repo, "old work", 45);
	const newSha = stash(repo, "new work", 1);
	const report = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, apply: true, stateDir: state, runner: hermetic });

	expect(stashList(repo)).toEqual([{ sha: newSha, message: "On main: new work" }]);
	expect(backupRefs(repo)).toEqual({ [`refs/stash-backup/${DATE}/001`]: oldSha });
	const diff = join(janitor.stashArchiveRepoDir(state, DATE, repo), "001.diff");
	expect(readFileSync(diff, "utf8")).toContain("+old work line");
	const rows = jsonl(join(state, "stash-archive", DATE, "manifest.jsonl"));
	expect(rows.map(row => [row.event, row.sha])).toEqual([["archive", oldSha], ["dropped", oldSha]]);
	expect(rows[0]).toMatchObject({ repo, date: DATE, message: "On main: old work", backup_ref: `refs/stash-backup/${DATE}/001`, diff, diff_bytes: statSync(diff).size });
	expect(report.repos).toEqual([{ repo, stashes_before: 2, old: 1, archived: 1, dropped: 1, kept: 0, stashes_after: 1, pruned_refs: 0, expired_refs: 0 }]);
	expect(report.totals).toMatchObject({ repos: 1, skipped: 0, failed: 0, old: 1, archived: 1, dropped: 1 });
});

test("STASHJANITOR1 two old stashes under a newer one are both dropped by sha although the first drop shifts the second's index", async () => {
	const { root, state } = world();
	const repo = makeRepo(root, "two");
	const oldest = stash(repo, "oldest work", 60);
	const older = stash(repo, "older work", 45);
	const newSha = stash(repo, "new work", 2);
	const report = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, apply: true, stateDir: state, runner: hermetic });

	expect(stashList(repo).map(entry => entry.sha)).toEqual([newSha]);
	expect(backupRefs(repo)).toEqual({ [`refs/stash-backup/${DATE}/001`]: older, [`refs/stash-backup/${DATE}/002`]: oldest });
	expect(manifestEvents(state, older)).toEqual(["archive", "dropped"]);
	expect(manifestEvents(state, oldest)).toEqual(["archive", "dropped"]);
	expect(readFileSync(join(janitor.stashArchiveRepoDir(state, DATE, repo), "002.diff"), "utf8")).toContain("+oldest work line");
	expect(report.repos[0]).toMatchObject({ stashes_before: 3, old: 2, archived: 2, dropped: 2, kept: 0, stashes_after: 1 });
	expect(report.repos[0]?.failed).toBeUndefined();
});

test("STASHJANITOR1 the default is a dry run: no ref, file or manifest is written and no stash changes, but the counts are reported", async () => {
	const { root, state } = world();
	const repo = makeRepo(root, "dry");
	stash(repo, "old work", 45);
	stash(repo, "new work", 1);
	const before = stashList(repo);
	const report = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, stateDir: state, runner: hermetic });

	expect(stashList(repo)).toEqual(before);
	expect(backupRefs(repo)).toEqual({});
	expect(existsSync(state)).toBe(false);
	expect(report.apply).toBe(false);
	expect(report.repos[0]).toMatchObject({ stashes_before: 2, old: 1, archived: 0, dropped: 0, kept: 1, stashes_after: 2 });
});

test("STASHJANITOR1 retention: a backup ref older than 90 days and its diff directory are pruned, a younger one stays", async () => {
	const { root, state } = world();
	const repo = makeRepo(root, "retain");
	const head = git(repo, ["rev-parse", "HEAD"]);
	const expiredRef = "refs/stash-backup/20260801/000", youngRef = "refs/stash-backup/20261001/000";
	git(repo, ["update-ref", expiredRef, head]);
	git(repo, ["update-ref", youngRef, head]);
	const archive = join(state, "stash-archive");
	for (const bucket of ["20260801", "20261001"]) {
		mkdirSync(join(archive, bucket, "retain-00000000"), { recursive: true, mode: 0o700 });
		writeFileSync(join(archive, bucket, "retain-00000000", "000.diff"), "diff --git a/a.txt b/a.txt\n");
		writeFileSync(join(archive, bucket, "manifest.jsonl"), "{}\n");
	}

	const dry = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, stateDir: state, runner: hermetic });
	expect(dry.repos[0]).toMatchObject({ expired_refs: 1, pruned_refs: 0 });
	expect(Object.keys(backupRefs(repo)).sort()).toEqual([expiredRef, youngRef]);
	expect(existsSync(join(archive, "20260801"))).toBe(true);

	const report = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, apply: true, stateDir: state, runner: hermetic });
	expect(backupRefs(repo)).toEqual({ [youngRef]: head });
	expect(existsSync(join(archive, "20260801"))).toBe(false);
	expect(existsSync(join(archive, "20261001", "retain-00000000", "000.diff"))).toBe(true);
	expect(jsonl(join(archive, "prune.jsonl")).map(row => [row.event, row.bucket])).toEqual([["prune-ref", "20260801"], ["prune-dir", "20260801"]]);
	expect(report.repos[0]).toMatchObject({ expired_refs: 1, pruned_refs: 1 });
	expect(report.pruned_dirs).toEqual([join(archive, "20260801")]);
});

test("STASHJANITOR1 a directory that is not a repo is skipped by name, a repo past the deadline is not touched, and the run goes on", async () => {
	const { root, state } = world();
	const plain = join(root, "plain");
	mkdirSync(plain);
	const repo = makeRepo(root, "real");
	const oldSha = stash(repo, "old work", 45);
	const late = makeRepo(root, "late");
	const lateSha = stash(late, "old work", 45);
	// The clock passes the deadline once the first two repos have been started.
	let reads = 0;
	const report = await janitor.runStashJanitor({ home: root, repos: [plain, repo, late], nowMs: NOW, apply: true, stateDir: state, runner: hermetic,
		deadlineMs: 1000, clock: () => (reads++ < 3 ? 0 : 2000) });

	expect(report.repos[0]?.skipped?.reason).toBe("not-a-git-repo");
	expect(report.repos[1]).toMatchObject({ old: 1, dropped: 1 });
	expect(manifestEvents(state, oldSha)).toEqual(["archive", "dropped"]);
	expect(report.repos[2]?.skipped).toEqual({ reason: "deadline" });
	expect(stashList(late).map(entry => entry.sha)).toEqual([lateSha]);
	expect(report.totals).toMatchObject({ repos: 3, skipped: 2, dropped: 1 });
});

test("STASHJANITOR1 discovery: ~/Developer repos, fleet-watch repos and ~/.claude, one entry per stash list; OMP_KIT_STASH_REPOS replaces them", () => {
	const { root } = world();
	const home = join(root, "home");
	const dev = join(home, "Developer");
	mkdirSync(join(dev, "plain"), { recursive: true });
	const main = makeRepo(dev, "app");
	git(main, ["worktree", "add", "-q", "-b", "side", join(dev, "app-worktree")]);
	const fleet = makeRepo(root, "fleet-repo");
	const claude = makeRepo(home, ".claude");
	const config = join(home, ".config", "omp-kit", "fleet-watch.json");
	mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
	writeFileSync(config, JSON.stringify({ sessions: [{ session: "one", repo: fleet }, { session: "two", repo: main }] }));

	const saved = { ...process.env };
	try {
		Object.assign(process.env, HERMETIC, { OMP_KIT_FLEET_WATCH_CONFIG: config });
		delete process.env.OMP_KIT_STASH_REPOS;
		expect(janitor.discoverStashRepos(home)).toEqual([main, fleet, claude]);
		process.env.OMP_KIT_STASH_REPOS = [fleet, join(dev, "plain")].join(delimiter);
		expect(janitor.discoverStashRepos(home)).toEqual([fleet, join(dev, "plain")]);
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
		Object.assign(process.env, saved);
	}
});

test("STASHKEEP1 a ref that cannot be created, an empty diff and a manifest that cannot be appended each keep the stash while another repo is archived and dropped", async () => {
	const { root, state } = world();
	const badRef = makeRepo(root, "bad-ref"), badDiff = makeRepo(root, "bad-diff"), badManifest = makeRepo(root, "bad-manifest"), good = makeRepo(root, "good");
	const kept = { [badRef]: stash(badRef, "old work", 45), [badDiff]: stash(badDiff, "old work", 45), [badManifest]: stash(badManifest, "old work", 45) };
	const goodSha = stash(good, "old work", 45);
	// refs/stash-backup/<date> as a ref: the nested refs/stash-backup/<date>/000 cannot be created beside it.
	git(badRef, ["update-ref", `refs/stash-backup/${DATE}`, "HEAD"]);
	// The date directory holds the manifest. The bad-manifest repo's diff directory exists already, so only the
	// manifest row fails while the directory is read-only.
	const dateDir = join(state, "stash-archive", DATE);
	mkdirSync(janitor.stashArchiveRepoDir(state, DATE, badManifest), { recursive: true, mode: 0o700 });
	const runner: StashJanitor.StashRunner = async (argv, options) => {
		if (argv[2] === badManifest) chmodSync(dateDir, 0o500);
		if (argv[2] === good) chmodSync(dateDir, 0o700);
		const result = await hermetic(argv, options);
		return argv[2] === badDiff && argv.includes("show") ? { ...result, stdout: new Uint8Array() } : result;
	};
	const report = await janitor.runStashJanitor({ home: root, repos: [badRef, badDiff, badManifest, good], nowMs: NOW, apply: true, stateDir: state, runner });

	const reasons = ["backup-ref-failed", "diff-unavailable", "manifest-append-failed"];
	for (const [at, repo] of [badRef, badDiff, badManifest].entries()) {
		const sha = kept[repo] ?? "";
		expect(stashList(repo).map(entry => entry.sha)).toEqual([sha]);
		expect(manifestEvents(state, sha)).not.toContain("dropped");
		expect(report.repos[at]).toMatchObject({ old: 1, dropped: 0, kept: 1, stashes_after: 1 });
		expect(report.repos[at]?.failed?.map(failure => [failure.sha, failure.reason])).toEqual([[sha, reasons[at] ?? ""]]);
	}
	expect(existsSync(join(janitor.stashArchiveRepoDir(state, DATE, badManifest), "000.diff"))).toBe(true);
	expect(manifestEvents(state, kept[badManifest] ?? "")).toEqual([]);
	expect(stashList(good)).toEqual([]);
	expect(manifestEvents(state, goodSha)).toEqual(["archive", "dropped"]);
	expect(report.repos[3]).toMatchObject({ old: 1, archived: 1, dropped: 1, kept: 0, stashes_after: 0 });
	expect(report.repos[3]?.failed).toBeUndefined();
	expect(report.totals).toMatchObject({ failed: 3, dropped: 1, kept: 3 });
});

/** A runner that runs a real `git stash push -m concurrent` in `repo` just before the janitor's first drop. */
function pushBeforeFirstDrop(repo: string): StashJanitor.StashRunner {
	let pushed = false;
	return (argv, options) => {
		if (!pushed && argv.includes("drop")) {
			pushed = true;
			writeFileSync(join(repo, "a.txt"), "seed\nconcurrent line\n");
			git(repo, ["stash", "push", "-qm", "concurrent"]);
		}
		return hermetic(argv, options);
	};
}

test("STASHRACE1 a push between the listing and the drop of the only stash: the pushed stash git dropped is stored back under its own message", async () => {
	const { root, state } = world();
	const repo = makeRepo(root, "race-top");
	const oldSha = stash(repo, "old work", 45);
	const report = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, apply: true, stateDir: state, runner: pushBeforeFirstDrop(repo) });

	const after = stashList(repo);
	expect(after.map(entry => entry.message).sort()).toEqual(["On main: concurrent", "On main: old work"]);
	expect(after.find(entry => entry.message === "On main: old work")?.sha).toBe(oldSha);
	const pushedSha = after.find(entry => entry.message === "On main: concurrent")?.sha ?? "";
	expect(git(repo, ["stash", "show", "-p", pushedSha])).toContain("+concurrent line");
	expect(manifestEvents(state, oldSha)).toEqual(["archive"]);
	expect(report.repos[0]).toMatchObject({ old: 1, archived: 1, dropped: 0, kept: 1, stashes_after: 2 });
	expect(report.repos[0]?.failed?.map(failure => [failure.sha, failure.reason])).toEqual([[oldSha, "drop-index-shifted"]]);
});

test("STASHRACE1 a push shifts the old stash's index onto a newer stash: that stash is stored back with the message it had, not the old stash's", async () => {
	const { root, state } = world();
	const repo = makeRepo(root, "race-shift");
	const oldSha = stash(repo, "old work", 45);
	const newSha = stash(repo, "new work", 1);
	const report = await janitor.runStashJanitor({ home: root, repos: [repo], nowMs: NOW, apply: true, stateDir: state, runner: pushBeforeFirstDrop(repo) });

	const after = stashList(repo);
	expect(after.length).toBe(3);
	expect(after.find(entry => entry.sha === newSha)?.message).toBe("On main: new work");
	expect(after.find(entry => entry.sha === oldSha)?.message).toBe("On main: old work");
	expect(after.some(entry => entry.message === "On main: concurrent")).toBe(true);
	expect(manifestEvents(state, oldSha)).toEqual(["archive"]);
	expect(manifestEvents(state, newSha)).toEqual(["restored"]);
	expect(report.repos[0]).toMatchObject({ old: 1, dropped: 0, kept: 1, stashes_after: 3 });
	expect(report.repos[0]?.failed?.map(failure => failure.reason)).toEqual(["drop-index-shifted"]);
});
