// AFFECTED-SCAN: scripts/release-verdict-start.py
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { incarnation, isDead, probeIncarnation, safePid } from "../../src/kitlib/proc.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { fixtureGit } from "./lib/fixture-git.ts";
import { reapVerdictFixtureWorkers, verdictFixtureWorkers, waitForVerdictFixture } from "./release-verdict-fixture.ts";

const source = resolve(import.meta.dir, "../..");

async function startWorker(repo: string, dueReadback = false) {
	const scripts = join(repo, "scripts"), bin = join(repo, "bin");
	const log = `${repo}.log`, judgeStarted = `${repo}.judge-started`, judgeRelease = `${repo}.done`;
	mkdirSync(scripts, { recursive: true });
	mkdirSync(bin);
	for (const file of ["kitlib_run.py", "kitlib_lock.py", "pysafe.py"]) {
		copyFileSync(join(source, "scripts", file), join(scripts, file));
	}
	const worker = join(scripts, "release-verdict-start.py");
	copyFileSync(resolve(source, process.env.RELEASE_VERDICT_START_SCRIPT ?? "scripts/release-verdict-start.py"), worker);
	writeFileSync(join(bin, "omp-kit"), '#!/bin/sh\nwhile [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n', { mode: 0o700 });
	const readbackEntered = `${repo}.readback-entered`, readbackRelease = `${repo}.readback-release`;
	const readbackError = `${repo}.readback-error`;
	if (dueReadback) writeFileSync(join(bin, "git"), `#!/bin/sh
if [ "$#" -eq 5 ] && [ "$1" = -C ] && [ "$2" = "$VERDICT_REPO" ] &&
   [ "$3" = rev-parse ] && [ "$4" = --path-format=absolute ] && [ "$5" = --git-common-dir ] &&
   [ -s "$VERDICT_JUDGE_STARTED" ] && [ ! -e "$VERDICT_READBACK_ENTERED" ]; then
    : > "$VERDICT_READBACK_ENTERED"
    i=0
    while [ ! -e "$VERDICT_READBACK_RELEASE" ] && [ "$i" -lt 200 ]; do sleep .05; i=$((i+1)); done
    [ -e "$VERDICT_READBACK_RELEASE" ] || exit 124
    # With the repo still present, fail the same Git call without removing it.
    if [ -e "$VERDICT_REPO/.git" ]; then
        : > "$VERDICT_READBACK_ERROR"
        exit 79
    fi
fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });
	writeFileSync(join(scripts, "release-verdict.sh"), `#!/bin/sh
case " $* " in
  *" --stored-trees "*) exit 0 ;;
  *" --readback "*) if [ -e "$VERDICT_JUDGE_RELEASE" ]; then echo '{"result":"PASS"}'; else echo null; fi; exit 0 ;;
esac
printf '%s\\n' "$$" > "$VERDICT_JUDGE_STARTED"
i=0
while [ "$i" -lt ${Math.ceil(fixtureDeadlineS(30) * 10)} ] && [ ! -e "$VERDICT_JUDGE_RELEASE" ]; do sleep .1; i=$((i+1)); done
[ -e "$VERDICT_JUDGE_RELEASE" ]
`, { mode: 0o700 });
	fixtureGit(repo, ["init", "-q", "-b", "main"]);
	fixtureGit(repo, ["commit", "-q", "--allow-empty", "-m", "fixture"]);
	fixtureGit(repo, ["remote", "add", "origin", "."]);
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
	const launch = runFixture(["sh", "-c", 'log=$1; shift; exec "$@" </dev/null >"$log" 2>&1', "sh", log,
		"python3", "-B", worker, repo, "--reconcile"], { cwd: repo, env: { ...env,
			PATH: `${bin}:${process.env.PATH ?? ""}`, XDG_STATE_HOME: join(repo, "state"),
			GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: repo,
			VERDICT_JUDGE_STARTED: judgeStarted, VERDICT_JUDGE_RELEASE: judgeRelease, VERDICT_REPO: repo,
			VERDICT_READBACK_ENTERED: readbackEntered, VERDICT_READBACK_RELEASE: readbackRelease,
			VERDICT_READBACK_ERROR: readbackError,
		}, floor_s: 15 });
	expect(launch.rc).toBe(0);
	const { owner, judge } = await waitForVerdictFixture(async () => {
		if (!existsSync(judgeStarted)) return undefined;
		const pid = Number(readFileSync(judgeStarted, "utf8"));
		if (!pid) return undefined;
		const workers = await verdictFixtureWorkers(repo);
		const owner = workers.length === 1 ? workers[0] : undefined;
		const judge = await incarnation(safePid(pid));
		return owner && judge ? { owner, judge } : undefined;
	}, `fixture judge never entered its bounded wait: ${repo}`);
	return { owner, judge, log, judgeRelease, readbackEntered, readbackRelease, readbackError };
}

test("VERDICTLEAK1: a removed Git root kills only its detached worker, before teardown", async () => {
	const arena = ownedTmp("verdict-worker-lifetime");
	const fixture = realpathSync(arena.path);
	const repo = join(fixture, "repo"), peerRepo = join(fixture, "repo-peer");
	try {
		const [target, peer] = await Promise.all([startWorker(repo), startWorker(peerRepo)]);
		expect((await probeIncarnation(target.owner)).state).toBe("live");
		expect((await probeIncarnation(peer.owner)).state).toBe("live");
		renameSync(join(repo, ".git"), join(fixture, "retired-git"));
		await waitForVerdictFixture(async () => isDead(await probeIncarnation(target.owner)) ? true : undefined,
			"VERDICTLEAK1_WORKER_SURVIVED_ROOT_REMOVAL");
		expect(readFileSync(target.log, "utf8")).toContain("repo root gone, exiting");
		await waitForVerdictFixture(async () => isDead(await probeIncarnation(target.judge)) ? true : undefined,
			"detached worker exited but left its running judge behind");
		await reapVerdictFixtureWorkers([repo]);
		expect((await probeIncarnation(peer.owner)).state).toBe("live");
		expect(existsSync(join(peerRepo, ".git"))).toBe(true);
		// Reap a live fixture, without touching an identical worker in another owned root.
		const cleanupRepo = join(fixture, "repo-cleanup");
		try {
			const cleanup = await startWorker(cleanupRepo);
			await reapVerdictFixtureWorkers([cleanupRepo]);
			expect(isDead(await probeIncarnation(cleanup.owner))).toBe(true);
			expect((await probeIncarnation(peer.owner)).state).toBe("live");
			expect((await probeIncarnation(peer.judge)).state).toBe("live");
		} finally { await reapVerdictFixtureWorkers([cleanupRepo]); }
		writeFileSync(peer.judgeRelease, "");
		await waitForVerdictFixture(async () => isDead(await probeIncarnation(peer.owner)) ? true : undefined,
			"protected peer did not finish after its own release");
		expect(readFileSync(peer.log, "utf8")).toContain("reconciliation finished");
	} finally {
		await reapVerdictFixtureWorkers([repo, peerRepo]);
		arena.cleanup();
	}
}, fixtureDeadlineS(35) * 1_000);

for (const removeRoot of [true, false]) {
	test(`VERDICTLEAK1: due-readback ${removeRoot ? "retires its judge after root loss" : "preserves Git errors on an intact root"}`, async () => {
		const arena = ownedTmp("verdict-due-readback");
		const fixture = realpathSync(arena.path);
		const repo = join(fixture, "repo"), peerRepo = join(fixture, "repo-peer");
		try {
			const target = await startWorker(repo, true);
			const peer = removeRoot ? await startWorker(peerRepo) : undefined;
			// Move a real, pending request into the overdue window only after the judge starts.
			const db = new Database(join(repo, ".git/omp-kit/release-qualification/requests-v1.sqlite3"));
			try { expect(db.run("UPDATE requests SET created=0 WHERE done=0 AND overdue=0").changes).toBe(1); }
			finally { db.close(); }
			await waitForVerdictFixture(async () => existsSync(target.readbackEntered) ? true : undefined,
				"worker did not enter the due-readback Git call");
			expect((await probeIncarnation(target.judge)).state).toBe("live");
			if (removeRoot) renameSync(join(repo, ".git"), join(fixture, "retired-git"));
			writeFileSync(target.readbackRelease, "");
			if (removeRoot) {
				await waitForVerdictFixture(async () => isDead(await probeIncarnation(target.owner)) ? true : undefined,
					"VERDICTLEAK1_DUE_READBACK_JOINED_ITS_LIVE_JUDGE");
				await waitForVerdictFixture(async () => isDead(await probeIncarnation(target.judge)) ? true : undefined,
					"due-readback exit left its owned judge behind");
				expect(readFileSync(target.log, "utf8")).toContain("repo root gone, exiting");
				if (!peer) throw new Error("protected peer not started");
				expect((await probeIncarnation(peer.owner)).state).toBe("live");
				expect((await probeIncarnation(peer.judge)).state).toBe("live");
			} else {
				await waitForVerdictFixture(async () => existsSync(target.readbackError) ? true : undefined,
					"fixture Git did not take its intact-root error branch");
				expect((await probeIncarnation(target.judge)).state).toBe("live");
				writeFileSync(target.judgeRelease, "");
				await waitForVerdictFixture(async () => isDead(await probeIncarnation(target.owner)) ? true : undefined,
					"intact-root error never propagated after the judge settled");
				const log = readFileSync(target.log, "utf8");
				expect(log).toContain("git rev-parse failed (rc=79, timeout=False)");
				expect(log).not.toContain("repo root gone, exiting");
				expect(log).not.toContain("reconciliation finished");
			}
		} finally {
			await reapVerdictFixtureWorkers([repo, peerRepo]);
			arena.cleanup();
		}
	}, fixtureDeadlineS(40) * 1_000);
}
