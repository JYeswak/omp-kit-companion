// Coverage: scripts/release-verdict-start.py drain() batching and bisect (BATCHQUAL1 ompkit-xnnjm, J-2026-12-06-07).
// One suite run settles a whole batch: a PASS tip covers the older requests, a FAIL tip is bisected to the
// commit that broke it, and only that commit is posted.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);
const kit = resolve(import.meta.dir, "../..");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
const startScript = process.env.RELEASE_VERDICT_START_SCRIPT ?? "scripts/release-verdict-start.py";

// The fixture: 5 first-parent commits, a producer that answers PASS or FAIL per commit from a file the test
// writes, and a `vb` double that records every post instead of reaching the Board.
async function fixture(failingFrom: number | null, options: { onlyTip?: boolean; unjudgeable?: number[]; plantedNoProgress?: boolean; skipWake?: boolean } = {}) {
	const dir = realpathSync(ownedTmp("verdict-batch").path);
	const work = join(dir, "work"), origin = join(dir, "origin.git"), bin = join(dir, "bin"), scripts = join(work, "scripts");
	for (const path of [work, bin, scripts]) mkdirSync(path, { recursive: true });
	for (const file of ["pysafe.py", "kitlib_run.py", "kitlib_lock.py", "full-suite-verdict-store.py"])
		copyFileSync(join(kit, "scripts", file), join(scripts, file));
	let startSource = readFileSync(resolve(kit, startScript), "utf8");
	if (options.plantedNoProgress) {
		const undetached = startSource.replace("    detach()\n    priority = os.getpriority", "    pass  # planted: stay in the bounded fixture process group\n    priority = os.getpriority");
		const planted = undetached.replace("if not progressed:\n", "if False:  # planted: missing no-progress release branch\n");
		if (undetached === startSource || planted === undetached) throw new Error("planted no-progress mutation did not apply");
		startSource = planted;
	}
	writeFileSync(join(scripts, "release-verdict-start.py"), startSource, { mode: 0o700 });
	// Written again once the shas exist: commits from this index on fail, modelling one commit that broke main.
	writeFileSync(join(work, "failing"), failingFrom === null ? "" : "PENDING\n");
	writeFileSync(join(work, "judged"), "");
	writeFileSync(join(work, "unjudgeable"), (options.unjudgeable ?? []).map((index) => "").join(""));
	// The producer: judges --commit from the failing list, answers --readback from the per-sha verdict file.
	writeFileSync(join(scripts, "release-verdict.sh"), `#!/bin/sh
printf '%s\\n' "$*" >> "$RELEASE_VERDICT_REPO/judged"
sha=""
previous=""
for argument in "$@"; do
  [ "$previous" = "--commit" ] && sha=$argument
  previous=$argument
done
case " $* " in
  *" --stored-trees "*) ;;
  *" --readback "*)
    if grep -qx "$sha" "$RELEASE_VERDICT_REPO/unjudgeable" 2>/dev/null; then echo null; exit 0; fi
    verdict="$RELEASE_VERDICT_REPO/verdict-$sha"
    if [ -f "$verdict" ]; then printf '{"result":"%s","file":"tests/fixture.test.ts","log":"%s.log"}\\n' "$(cat "$verdict")" "$verdict"; else echo null; fi ;;
  *" --commit "*)
    if grep -qx "$sha" "$RELEASE_VERDICT_REPO/unjudgeable" 2>/dev/null; then exit 0; fi
    if grep -qx "$sha" "$RELEASE_VERDICT_REPO/failing"; then echo FAIL > "$RELEASE_VERDICT_REPO/verdict-$sha"; else echo PASS > "$RELEASE_VERDICT_REPO/verdict-$sha"; fi
    : > "$RELEASE_VERDICT_REPO/verdict-$sha.log" ;;
esac
`, { mode: 0o700 });
	// omp-kit heavy -- ... <command>: the one-token shim runs the command the judge wrapped.
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
`, { mode: 0o700 });
	// vb post: record the message instead of posting it.
	writeFileSync(join(bin, "vb"), `#!/bin/sh
printf '%s\\n' "$*" >> "$RELEASE_VERDICT_REPO/posts"
`, { mode: 0o700 });
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
		XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"),
		PATH: `${bin}:${process.env.PATH}`, RELEASE_VERDICT_REPO: work,
		OMP_KIT_RELEASE_VERDICT_QUIET_S: "0",
	};
	const run = (args: string[]) => runFixture(args, { cwd: work, env, floor_s: 60 });
	const checked = (args: string[]) => {
		const result = run(args);
		expect(result.rc, text(result.stdout) + text(result.stderr)).toBe(0);
		return text(result.stdout);
	};
	const git = (...args: string[]) => checked(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture",
		"-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args]);
	git("init", "-q", "--template=", "-b", "main");
	git("init", "-q", "--template=", "--bare", "-b", "main", origin);
	git("remote", "add", "origin", origin);
	git("add", "--", "scripts");
	git("commit", "-qm", "c0");
	const shas: string[] = [];
	for (const n of [1, 2, 3, 4, 5]) {
		writeFileSync(join(work, "note.txt"), `c${n}\n`);
		git("add", "--", "note.txt");
		git("commit", "-qm", `c${n}`, "-m", `Agent: Fixture`);
		shas.push(git("rev-parse", "HEAD"));
	}
	git("push", "-q", "origin", "main:refs/heads/main");
	if (failingFrom !== null) writeFileSync(join(work, "failing"), shas.slice(failingFrom).join("\n") + "\n");
	if (options.unjudgeable) writeFileSync(join(work, "unjudgeable"), options.unjudgeable.map((index) => shas[index]).join("\n") + "\n");
	// The batch under test: five landed commits already open, the frontier on the newest. The worker's own
	// bootstrap qualifies only a tip, so the batch is seeded here exactly as five lands would leave it.
	const state = join(work, ".git/omp-kit/release-qualification");
	// The worker's private lock refuses a permissive directory, so the fixture's state dir is 0700 like its own.
	mkdirSync(state, { recursive: true, mode: 0o700 });
	chmodSync(join(work, ".git/omp-kit"), 0o700);
	chmodSync(state, 0o700);
	const db = new Database(join(state, "requests-v1.sqlite3"), { create: true });
	db.exec(`CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL,
  owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)));
CREATE INDEX IF NOT EXISTS open_requests ON requests(id) WHERE done=0;`);
	const created = Math.floor(Date.now() / 1000);
	const seeded = options.onlyTip ? shas.slice(-1) : shas;
	for (const sha of seeded) db.run("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, ?)", [sha, created]);
	db.run("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)", [shas[shas.length - 1]]);
	db.close();
	const log = join(dir, "qualification.log");
	// One wake: launch the worker and wait for its own completion line. A test may call this again with a changed
	// world, which is how a bound that must survive a wake is proved.
	const read = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : "";
	const wakeArgs = ["sh", "-c", 'log=$1; shift; exec "$@" </dev/null >>"$log" 2>&1', "sh", log,
		"python3", "-B", "scripts/release-verdict-start.py", work, "--reconcile"];
	const runWake = async (): Promise<void> => {
		// FLAKEWAKE1: the offset must be taken BEFORE the launch. A worker that finishes in a millisecond of the
		// launch (wake 2 here, with its records already on disk) appends its completion line before `seen` is read,
		// and the wait then watches empty text forever - measured 2026-12-10: 136 s per failure against a 60 s wait.
		const seen = read(log).length;
		const launched = run(wakeArgs);
		expect(launched.rc).toBe(0);
		const until = Date.now() + fixtureDeadlineS(60) * 1000;
		while (!/reconciliation finished|cannot list the existing verdict store/.test(read(log).slice(seen))) {
			if (Date.now() > until) throw new Error(`worker did not finish:\n${read(log)}\n${read(join(work, "judged"))}`);
			await Bun.sleep(50);
		}
	};
	if (!options.skipWake) await runWake();
	const openRows = (): string[] => {
		const db = new Database(join(state, "requests-v1.sqlite3"), { readonly: true });
		try {
			return (db.query("SELECT sha FROM requests WHERE done=0 ORDER BY id").all() as { sha: string }[]).map((row) => row.sha);
		} finally {
			db.close();
		}
	};
	return { shas, runWake, runWakeForeground: (floorS: number) => runFixtureAsync(wakeArgs, { cwd: work, env, floor_s: floorS }),
		work, log: read(log), judged: read(join(work, "judged")).trim().split("\n").filter(Boolean),
		posts: read(join(work, "posts")).trim().split("\n").filter(Boolean), openRows,
		postsNow: () => read(join(work, "posts")).trim().split("\n").filter(Boolean),
		logNow: () => read(log) };
}

const commitsJudged = (judged: string[]) => judged.filter((line) => line.includes("--commit") && !line.includes("--readback")).length;

test("a PASS tip judges only the tip and settles the older requests as covered", async () => {
	const f = await fixture(null);
	expect(commitsJudged(f.judged)).toBe(1);
	expect(f.judged[0]).toContain(f.shas[4]);
	for (const sha of f.shas.slice(0, 4)) expect(f.log).toContain(`covered by ${f.shas[4]}: ${sha}`);
	expect(f.posts).toHaveLength(0);
}, fixtureDeadlineS(90) * 1000);

test("a FAIL tip judges the tip then bisects to the culprit and posts only that commit", async () => {
	// Commit 2 broke main: commit 1 passes, commits 2-5 fail.
	const broken = await fixture(1);
	expect(commitsJudged(broken.judged)).toBeLessThanOrEqual(Math.ceil(Math.log2(5)) + 1);
	// The one post names the culprit. (The culprit *key* is a best-effort record write: this fixture has no
	// real verdict store record to carry it, so the batch's verdict is the notification, as the code says.)
	expect(broken.log, broken.judged.join(" | ")).toContain(`Board delivered ${broken.shas[1]} FAIL`);
	expect(broken.log).toContain("settled after bisect");
	expect(broken.posts).toHaveLength(1);
	expect(broken.posts[0]).toContain(broken.shas[1]);
	expect(broken.posts[0]).toContain("FAIL");
	for (const sha of broken.shas.filter((sha) => sha !== broken.shas[1])) {
		expect(broken.posts.join("\n")).not.toContain(`VERDICT ${sha} FAIL`);
	}
}, fixtureDeadlineS(120) * 1000);

test("a lone red tip is posted once and claims no culprit, because nothing was narrowed", async () => {
	// Only the tip is open: the batch has nothing to bisect, and the old behaviour (one post) must survive.
	const f = await fixture(0, { onlyTip: true });
	expect(commitsJudged(f.judged)).toBe(1);
	expect(f.posts).toHaveLength(1);
	expect(f.posts[0]).toContain(f.shas[4]);
	expect(f.log).not.toContain("culprit");
	expect(f.openRows()).toHaveLength(0);
}, fixtureDeadlineS(90) * 1000);

test("an unjudgeable midpoint leaves the batch open with no verdict instead of settling it", async () => {
	// Commit 2 broke main (1 passes, 2-5 fail). Mark the first midpoint unjudgeable: its judge produces no
	// verdict, so the bisect cannot narrow. The batch must stay durable and post nothing.
	const f = await fixture(1, { unjudgeable: [2] });
	expect(f.posts).toHaveLength(0);
	expect(f.log).toContain("batch left open");
	expect(f.openRows().length).toBeGreaterThan(0);
}, fixtureDeadlineS(120) * 1000);

test("the culprit key lands on a real FAIL record, validated by the store before it replaces it", async () => {
	// A real record from the real producer: one bun test that fails, judged by full-suite-verdict.sh. This is the
	// half the fake-producer fixtures cannot cover — attach_culprit's writer against the store's own validation.
	const dir = realpathSync(ownedTmp("culprit-record").path);
	const repo = join(dir, "repo"), scripts = join(repo, "scripts"), cache = join(dir, "cache");
	const bunBin = join(dir, ".bun", "bin");
	for (const path of [join(repo, "tests/cli"), scripts, cache, bunBin]) mkdirSync(path, { recursive: true });
	// The judge rebuilds PATH from the fixture HOME, not the setup-bun action's HOME.
	symlinkSync(realpathSync(process.execPath), join(bunBin, "bun"));
	copyFileSync(join(kit, "scripts", "kitlib-tmp.sh"), join(scripts, "kitlib-tmp.sh"));
	writeFileSync(join(repo, "tests/cli/fixture.test.ts"), [
		'import { expect, test } from "bun:test";',
		'test("fixture: a red the record can name", () => { expect(1).toBe(2); });',
		"",
	].join("\n"));
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir, HOME: dir,
		XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"),
		FULL_SUITE_REMOTE: "0",
	};
	const run = (args: string[]) => runFixture(args, { cwd: repo, env, floor_s: fixtureDeadlineS(120) });
	const git = (...args: string[]) => {
		const out = run(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args]);
		expect(out.rc, text(out.stderr)).toBe(0);
		return text(out.stdout);
	};
	git("init", "-q", "--template=", "-b", "main");
	git("add", "-A");
	git("commit", "-qm", "fixture: red suite [test]");
	const tree = git("rev-parse", "HEAD^{tree}");
	// The real producer records the FAIL (and reruns the failure once, RELFLAKE1).
	const judged = runFixture(["sh", join(kit, "scripts", "full-suite-verdict.sh"), "--repo", repo, "--commit", "HEAD",
		"--judge-role", "main", "--cache-dir", cache], { cwd: repo, env, floor_s: fixtureDeadlineS(300) });
	const judgment = text(judged.stdout) + "\n" + text(judged.stderr);
	expect(judged.rc, judgment).not.toBe(0);
	expect(judgment).toContain(`FULL-SUITE: VERDICT FAIL tree=${tree} role=main `);
	const culprit = runFixture(["python3", "-B", join(kit, "scripts", "full-suite-verdict-store.py"), "culprit",
		"--repo", repo, "--tree", tree, "--role", "main", "--judge-root", kit,
		"--sha", git("rev-parse", "HEAD"), "--author", "Fixture",
		"--failing-file", "tests/cli/fixture.test.ts", "--cache-dir", cache],
		{ cwd: repo, env, floor_s: fixtureDeadlineS(120) });
	expect(culprit.rc, text(culprit.stdout) + text(culprit.stderr)).toBe(0);
	// The record now carries the attribution, and the store still calls the record valid.
	const listed = runFixture(["python3", "-B", join(kit, "scripts", "full-suite-verdict-store.py"), "list",
		"--repo", repo, "--judge-root", kit, "--tree", tree, "--cache-dir", cache],
		{ cwd: repo, env, floor_s: fixtureDeadlineS(120) });
	expect(listed.rc, text(listed.stdout) + text(listed.stderr)).toBe(0);
	const rows = (JSON.parse(text(listed.stdout)) as { records?: { integrity?: string; record?: string }[] }).records ?? [];
	expect(rows).toHaveLength(1);
	expect(rows[0]!.integrity).toBe("VALID");
	const record = JSON.parse(readFileSync(join(cache, rows[0]!.record!), "utf8")) as {
		culprit?: { method?: string; failing_files?: string[]; sha?: string };
	};
	expect(record.culprit?.method).toBe("bisect");
	expect(record.culprit?.failing_files).toEqual(["tests/cli/fixture.test.ts"]);
}, fixtureDeadlineS(420) * 1000);

test("a FAIL midpoint stays open, so the next wake keeps the first-FAIL bound and blames the real culprit", async () => {
	// True culprit c2 (index 1): c1 passes, c2-c5 fail. Wake 1 judges c2 FAIL, then cannot judge c1, so the batch
	// stays open. If wake 1 had settled c2, wake 2 would build its window from c3 and blame c3.
	const f = await fixture(1, { unjudgeable: [0] });
	expect(f.postsNow()).toHaveLength(0);
	expect(f.openRows()).toContain(f.shas[1]);
	// Wake 2: c1 is judgeable again.
	writeFileSync(join(f.work, "unjudgeable"), "");
	await f.runWake();
	const posts = f.postsNow();
	expect(posts).toHaveLength(1);
	expect(posts[0]).toContain(f.shas[1]);
	expect(posts[0]).toContain("FAIL");
	expect(posts[0]).not.toContain(f.shas[2]);
}, fixtureDeadlineS(180) * 1000);

test("WORKERHOLD1 a wake that cannot progress releases the lock and logs why, and the next wake judges and posts", async () => {
	// The frontier tip itself produces no verdict: the wake cannot progress and must release the lock at once
	// with one reason line instead of spinning until 3*RUN_S. Once the tip is judgeable again, wake 2 judges and
	// posts the culprit without re-judging a settled tip.
	const f = await fixture(1, { unjudgeable: [4] });
	expect(f.logNow()).toContain("no progressable requests remain");
	expect(f.logNow()).toContain("releasing worker lock");
	expect(f.postsNow()).toHaveLength(0);
	expect(f.openRows()).toContain(f.shas[4]);
	writeFileSync(join(f.work, "unjudgeable"), "");
	await f.runWake();
	const posts = f.postsNow();
	expect(posts).toHaveLength(1);
	expect(posts[0]).toContain(f.shas[1]);
	expect(posts[0]).toContain("FAIL");
	expect(posts[0]).not.toContain(f.shas[2]);
}, fixtureDeadlineS(180) * 1000);

test("WORKERHOLD1 planted missing no-progress release times out", async () => {
	// Removing the release-on-no-progress branch makes the same unjudgeable-tip wake spin under the worker lock
	// again. The planted mutant stays in the fixture's process group so the bounded run kills it when it times
	// out, proving the branch is what ends the wake deterministically without leaving a survivor.
	const f = await fixture(1, { unjudgeable: [4], plantedNoProgress: true, skipWake: true });
	let message = "";
	try {
		const result = await f.runWakeForeground(10);
		message = `mutant wake finished early rc=${result.rc}\n${f.logNow()}`;
	} catch (error) {
		message = String(error);
	}
	expect(message).toContain("TIMEOUT_UNDER_LOAD");
	expect(f.logNow()).toContain(`qualification started for ${f.shas[4]}`);
	expect(f.logNow()).not.toContain("no progressable requests");
}, fixtureDeadlineS(60) * 1000);
