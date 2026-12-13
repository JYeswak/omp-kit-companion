// Coverage: scripts/release-verdict-start.py, scripts/release-verdict.sh.
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { privateLock } from "../../src/kitlib/lock.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { exactParentSetup, expectUnpublished } from "./land-exact-parent.helpers.ts";
import { cliPath, command, commandEnvironment, git, remoteHead, repoRoot, responseCode, stringEnvironment } from "./private-index-land.helpers.ts";

afterAll(cleanupAllOwnedTmp);
const kit = resolve(import.meta.dir, "../..");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
type Wake = { rc: number | null; read: () => string };

// The worker under test: scripts/release-verdict-start.py unless RELEASE_VERDICT_START_SCRIPT names another copy.
const startScript = process.env.RELEASE_VERDICT_START_SCRIPT ?? "scripts/release-verdict-start.py";

// `plant` rewrites one copied producer file before the base commit so a test can reinstate a removed branch.
function fixture(plant?: { path: string; from: string; to: string }) {
	const dir = ownedTmp("land-qualification").path;
	const work = join(dir, "work"), origin = join(dir, "origin.git"), bin = join(dir, "bin"), store = join(dir, "store");
	mkdirSync(work); mkdirSync(bin); mkdirSync(store);
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
		XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"), TMPDIR: dir,
		PATH: `${bin}:${process.env.PATH}`, FULL_SUITE_VERDICT_CACHE_DIR: store, FULL_SUITE_REMOTE: "0",
		OMP_KIT_RELEASE_VERDICT_QUIET_S: "0", OMP_KIT_RELEASE_VERDICT: "1",
	};
	const run = (args: string[], changes = {}) => runFixture(args, { cwd: work, env: { ...env, ...changes }, floor_s: 45 });
	const checked = (args: string[]) => {
		const result = run(args);
		expect(result.rc, text(result.stdout) + text(result.stderr)).toBe(0);
		return text(result.stdout);
	};
	const git = (...args: string[]) => checked(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture",
		"-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args]);
	const closure = checked(["python3", "-B", join(kit, "scripts/suite-metrics.py"), "judging-files"]).split("\n");
	for (const path of [...closure, "scripts/gate-ci-only.tsv", "scripts/release-verdict-start.py", "scripts/release-verdict.sh",
		"scripts/kitlib_io.py", "scripts/kitlib_jsonl.py", "src/paths.ts"]) {
		mkdirSync(dirname(join(work, path)), { recursive: true });
		// RELEASE_VERDICT_START_SCRIPT swaps in another copy of the worker (the planted box runs the parent's).
		copyFileSync(join(kit, path === "scripts/release-verdict-start.py" ? startScript : path), join(work, path));
	}
	if (plant) {
		const file = join(work, plant.path), source = readFileSync(file, "utf8");
		// The plant must apply exactly once, or the mutant would silently be the real code.
		expect(source.split(plant.from)).toHaveLength(2);
		writeFileSync(file, source.replace(plant.from, () => plant.to));
	}
	const manifestSha = createHash("sha256").update(readFileSync(join(work, ".github/release-test-tiers.json"))).digest("hex");
	const pass = { result: "PASS", long_tier_manifest_sha256: manifestSha };
	mkdirSync(join(work, "tests/cli"), { recursive: true });
	// This nested judge uses a declared local slot; remote placement is tested separately.
	const suite = "tests/cli/br-create-guard-lockfd.test.sh";
	writeFileSync(join(work, suite), "#!/bin/sh\necho fixture-judged\n");
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
printf '%s\\n' "$4" >> heavy-starts
i=0
while [ -e hold-judge ] && [ "$i" -lt ${holdCapIterations} ]; do
  sleep .1
  i=$((i+1))
done
[ ! -e hold-judge ] || exit 75
exec "$@"
`, { mode: 0o700 });
	writeFileSync(join(bin, "vb"), '#!/bin/sh\nprintf "%s\\t" "$@" >> board-posts\nprintf "\\n" >> board-posts\n', { mode: 0o700 });
	git("init", "-q", "--template=", "-b", "main");
	git("init", "-q", "--template=", "--bare", "-b", "main", origin);
	git("remote", "add", "origin", origin);
	const commit = (name: string, author?: string) => {
		git("add", "--", "tests", "scripts", "src", ".github");
		git("commit", "--allow-empty", "-qm", name, ...(author ? ["-m", `Bead: ompkit-hjqsz\nAgent: ${author}`] : []));
		return git("rev-parse", "HEAD");
	};
	const base = commit("base");
	const publish = (sha: string) => git("push", "-q", "origin", `${sha}:refs/heads/main`);
	publish(base);
	const producer = (sha: string, ...args: string[]) => ["sh", "scripts/release-verdict.sh", "--commit", sha, "--no-fetch", ...args];
	const evidence = (sha: string) => JSON.parse(checked(producer(sha, "--readback")).split("\n").at(-1)!);
	const dbPath = join(work, ".git/omp-kit/release-qualification/requests-v1.sqlite3");
	const rows = () => {
		const db = new Database(dbPath, { readonly: true });
		try { return db.query("SELECT sha, done, overdue FROM requests ORDER BY id").all(); } finally { db.close(); }
	};
	const read = (name: string) => existsSync(join(work, name)) ? readFileSync(join(work, name), "utf8") : "";
	let launch = 0;
	const start = (...args: string[]): Wake => {
		const file = `qualification-${++launch}.log`;
		const result = run(["sh", "-c", 'log=$1; shift; exec "$@" </dev/null >"$log" 2>&1', "sh", file,
			"python3", "-B", "scripts/release-verdict-start.py", work, ...args]);
		return { rc: result.rc, read: () => read(file) };
	};
	return { work, store, suite, git, commit, base, publish, producer, evidence, checked, dbPath, rows, start, read, manifestSha, pass, env };
}

// The reconciler owns a separate OS session; use its output as the
// completion signal. Bun fake timers cannot drive that subprocess.
async function until(predicate: () => boolean, diagnostic: () => string) {
	const deadline = Date.now() + fixtureDeadlineS(45) * 1000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(diagnostic());
		await Bun.sleep(50);
	}
}

const done = (sha: string, overdue = 0) => ({ sha, done: 1, overdue });
const finished = (attempt: Wake) =>
	until(() => attempt.read().includes("reconciliation finished"), attempt.read);

test("QUALRECONCILE1: CI polling durably requests missed main once while its worker is busy", async () => {
	const f = fixture();
	f.checked(f.producer(f.base));
	writeFileSync(join(f.work, f.suite), "#!/bin/sh\necho missed-main-was-qualified\n");
	const head = f.commit("missed main");
	f.publish(head);
	expect(existsSync(f.dbPath)).toBe(false);
 	const remote = "https://github.com/JYeswak/omp-kit-companion.git";
 	const rewrite = `url.${f.git("remote", "get-url", "origin")}.insteadOf`;
 	f.git("config", rewrite, remote);
 	f.git("remote", "set-url", "origin", remote);
 	const home = dirname(f.work);
	const config = join(home, "fleet-watch.json");
	writeFileSync(config, JSON.stringify({ sessions: [{ repo: f.work }] }));
 	const env = { ...f.env, HOME: home, OMP_KIT_FLEET_WATCH_CONFIG: config,
 		OMP_KIT_CI_REPOS: "", OMP_KIT_LOAD_OVERRIDE: "0/1",
 		OMP_KIT_GITHUB_API: "http://127.0.0.1:1", GITHUB_TOKEN: "fixture-only" };
 	const tick = () => runFixtureAsync([process.execPath, cliPath, "service", "run", "ci-poller", "--json"], { cwd: f.work, env });
 	const log = ".git/omp-kit/release-verdict.log";
 	// The configured slug is enrolled, but Git would fetch a different origin after rewriting it.
 	const refused = await tick();
 	expect(refused.rc, text(refused.stderr)).toBe(0);
 	expect(JSON.parse(text(refused.stdout)).data.release_qualification).toBe("UNAVAILABLE");
 	expect(f.read(log)).toBe("");
 	expect(existsSync(f.dbPath)).toBe(false);
 	f.git("config", "--unset", rewrite);
 	// Keep Git's effective SSH identity while sending upload-pack only to the real local fixture.
 	const ssh = join(home, "fixture-ssh");
 	writeFileSync(ssh, '#!/bin/sh\nexec git upload-pack "$(dirname "$0")/origin.git"\n', { mode: 0o700 });
 	f.git("config", "core.sshCommand", JSON.stringify(ssh));
 	f.git("config", "ssh.variant", "simple");
 	f.git("remote", "set-url", "origin", "git@attested.invalid:github.com/JYeswak/omp-kit-companion.git");
 	const wrongHost = await tick();
 	expect(wrongHost.rc, text(wrongHost.stderr)).toBe(0);
 	expect(JSON.parse(text(wrongHost.stdout)).data.release_qualification).toBe("UNAVAILABLE");
 	expect(f.read(log)).toBe("");
 	expect(existsSync(f.dbPath)).toBe(false);
 	f.git("remote", "set-url", "origin", "git@github.com:JYeswak/omp-kit-companion.git");
 	// Hold the real worker lock, independently of the new request. Both service
	// runs must leave work for its holder without launching another judge.
	const holder = await privateLock({ namespace: "release-qualification", name: "worker" },
		{ state_dir: dirname(f.dbPath), deadline_s: 0 });
 	try {
 		for (let attempt = 0; attempt < 2; attempt++) {
 			const before = f.read(log).length;
 			const result = await tick();
			expect(result.rc, text(result.stderr)).toBe(0);
			expect(JSON.parse(text(result.stdout)).data.release_qualification).toBe("REQUESTED");
			const read = () => f.read(log).slice(before);
			await until(() => read().includes("reconciliation deferred: worker held"), read);
			expect(f.rows()).toEqual([{ sha: head, done: 0, overdue: 0 }]);
			expect(f.read("heavy-starts")).toBe("");
		}
	} finally {
		holder.release();
	}
}, fixtureDeadlineS(90) * 1000);

// A late hint: `first` is no longer the hosted tip when its wake runs, because `second` already landed.
function twoFastLands(plant?: { path: string; from: string; to: string }) {
	const f = fixture(plant);
	f.checked(f.producer(f.base));
	writeFileSync(join(f.work, f.suite), "#!/bin/sh\necho first-tree-judged\n");
	const first = f.commit("first");
	writeFileSync(join(f.work, f.suite), "#!/bin/sh\necho second-tree-judged\n");
	const second = f.commit("second");
	f.publish(first); f.publish(second);
	return { f, first, second, wake: f.start(first, f.base) }; // The pre-push hint arrived too late to see first at the tip.
}

test("two fast lands: the PASS tip covers the older request, which is settled without its own suite run", async () => {
	const { f, first, second, wake } = twoFastLands();
	expect(wake.rc).toBe(0);
	await finished(wake);
	// BATCHQUAL1 (J-2026-12-06-07): one run settles the batch. The older request is settled as covered by the
	// tip, so it has no record of its own and is never a release-cut candidate (require-pass answers MISS).
	expect(f.rows()).toEqual([done(first), done(second)]);
	expect(f.evidence(second)).toEqual(f.pass);
	expect(f.evidence(first)).toBeNull();
	expect(wake.read()).toContain(`covered by ${second}: ${first}`);
	expect(f.read("heavy-starts").trim().split("\n")).toEqual([second]);

	const same = f.commit("same verified tree, new commit");
	f.git("switch", "-q", "-c", "side");
	const side = f.commit("second-parent-only");
	f.git("switch", "-q", "main");
	f.git("merge", "--no-ff", "-m", "merge side", side);
	const merge = f.git("rev-parse", "HEAD");
	f.publish(merge);
	const privateSha = f.commit("not on hosted main");
	await finished(f.start("--reconcile"));
	expect(f.rows()).toEqual([done(first), done(second), done(same), done(merge)]);
	expect(f.rows()).not.toContainEqual(expect.objectContaining({ sha: side }));
	expect(f.rows()).not.toContainEqual(expect.objectContaining({ sha: privateSha }));
	// The second wake judges the new tip (merge) and covers `same`; nothing re-runs the first batch.
	expect(f.read("heavy-starts").trim().split("\n")).toEqual([second, merge]);
	expect(f.evidence(merge)).toEqual(f.pass);
	// `same` shares `second`'s tree, so the store answers with that record: coverage and tree reuse both hold.
	expect(f.evidence(same)).toEqual(f.pass);
	// Two records: the two tips that actually ran a suite.
	expect(readdirSync(f.store).filter(name => name.endsWith(".json"))).toHaveLength(2);
}, fixtureDeadlineS(180) * 1000);

// Before ompkit-hjqsz the detached child fetched hosted main after its quiet interval and, when the tip was no longer
// the hinted sha, logged "superseded" and exited without qualifying the hinted sha. Reinstate exactly that branch.
test("planted: restoring the superseded-head drop loses a verdict", async () => {
	const { f, first, second, wake } = twoFastLands({
		path: "scripts/release-verdict-start.py",
		// MAINFIX1: the anchor moved when release-verdict-start.py started logging its skip (the two
		// `if not rows:` lines became a log call plus `return 1`), so the plant matched nothing and this
		// test refused every land whose selection included it. Anchor on the line that follows the block.
		from: '    with closing(sqlite3.connect(state / "requests-v1.sqlite3", timeout=60)) as db:',
		to: '    if expected is not None and rows[0][0] != expected:\n'
			+ '        log(f"{expected} superseded by {rows[0][0]}")\n        return 0\n'
			+ '    with closing(sqlite3.connect(state / "requests-v1.sqlite3", timeout=60)) as db:',
	});
	expect(wake.rc).toBe(0);
	await until(() => wake.read().includes(`${first} superseded by ${second}`), wake.read);
	// The mutant misbehaves: no request, no judge start, and `first` has no stored verdict, where the real code stores both.
	expect(existsSync(f.dbPath)).toBe(false);
	expect(f.read("heavy-starts")).toBe("");
	expect(f.evidence(first)).toBeNull();
	expect(wake.read()).not.toContain("reconciliation finished");
}, fixtureDeadlineS(180) * 1000);

// The held judge's cap, in 0.1 s loop iterations. The hold is always released in `finally`, so the cap only bounds an
// orphaned stub; it must never expire during a run, or the held judge exits 75 and the posts reorder (ompkit-moa7n).
// It must be a whole number: the stub compares it with the shell's `[ -lt ]`, and a fractional load-scaled value
// ("integer expression expected") makes the loop end at once, so the judge was never held under load.
// VERDICT_TEST_HOLD_CAP_S plants the old short cap and VERDICT_TEST_BACKDATE_DELAY_S delays the backdate, to show the
// strict order assertion catches an expired hold.
const holdCapIterations = Math.ceil(Number(process.env.VERDICT_TEST_HOLD_CAP_S ?? fixtureDeadlineS(600)) * 10);
const backdateDelayMs = Number(process.env.VERDICT_TEST_BACKDATE_DELAY_S ?? 0) * 1000;

test("verified FAIL mentions the author once; overdue is separate and missing author falls back to the channel", async () => {
	const f = fixture();
	writeFileSync(join(f.work, f.suite), "#!/bin/sh\necho fixture red\nexit 7\n");
	const red = f.commit("attributed red", "LandingSeat");
	f.publish(red);
	await finished(f.start(red, f.base));
	const evidence = f.evidence(red);
	expect(evidence).toEqual({ result: "FAIL", file: f.suite, log: expect.any(String), long_tier_manifest_sha256: f.manifestSha });
	expect(readFileSync(evidence.log, "utf8")).toContain("fixture red");
	const missing = f.commit("unattributed red with identical tree");
	// Use a distinct tree for the request that must wait without a terminal record.
	writeFileSync(join(f.work, f.suite), "#!/bin/sh\necho another red\nexit 8\n");
	const held = f.commit("unattributed overdue");
	f.publish(held);
	const hold = join(f.work, "hold-judge");
	writeFileSync(hold, "");
	const wake = f.start("--reconcile");
	try {
		await until(() => f.read("heavy-starts").includes(held), wake.read);
		// Real delay on purpose (planted box only, 0 by default): the held judge runs in a separate OS session, so fake timers cannot stand in.
		if (backdateDelayMs > 0) await Bun.sleep(backdateDelayMs);
		// Backdate the existing persisted request, not the production due threshold.
		const db = new Database(f.dbPath);
		try { db.run("UPDATE requests SET created=0 WHERE sha=?", [held]); } finally { db.close(); }
		await until(() => f.read("board-posts").includes(`${held} PENDING/OVERDUE`), wake.read);
		expect(f.evidence(held)).toBeNull();
	} finally {
		unlinkSync(hold);
		await finished(wake);
	}
	await finished(f.start("--reconcile"));
	const posts = f.read("board-posts").trim().split("\n").map(line => line.split("\t"));
	// BATCHQUAL1: one suite run settles the batch, so the culprit's post is the batch's verdict and the tip
	// is recorded without a second post. Four posts would mean the tip was re-judged after it was settled.
	expect(posts.map(row => row[0])).toEqual(["post", "post", "post"]);
	expect(posts.map(row => row[1])).toEqual(["omp-kit", "omp-kit", "omp-kit"]);
	// Depth-independent: a shallow root fits the whole log path in the
	// 600-char post; a deep one carries the store pointer instead.
	const fullPost = `@[local:user:josh+landingseat] VERDICT ${red} FAIL. First failing file: ${f.suite}. Log: ${evidence.log}`;
	const logName = evidence.log.split("/").at(-1)!;
	const expectedPost = fullPost.length <= 600 ? fullPost
		: `@[local:user:josh+landingseat] VERDICT ${red} FAIL. First failing file: ${f.suite}. Log: ${logName} in the release-verdict store`;
	expect(posts[0]![2]).toBe(expectedPost);
	expect(posts[0]![2]!.length).toBeLessThanOrEqual(600);
	// Newest first: `held` (the tip) is judged before the older `missing` request, and its overdue post comes while it is held.
	expect(posts[1]![2]).toBe(`VERDICT ${held} PENDING/OVERDUE. No verified terminal main-suite verdict after 60 minutes.`);
	// The red tip is bisected: `missing` (its tree reused from the identical `red` tree) is the culprit, and its
	// verdict is the batch's post. The tip is settled silently in that same wake, so no later FAIL post exists
	// for `held`: a tip that was settled is never re-judged.
	expect(posts[2]![2]!.startsWith(`VERDICT ${missing} FAIL. First failing file: ${f.suite}.`)).toBe(true);
	expect(posts.some(row => row[2]!.startsWith(`VERDICT ${held} FAIL.`))).toBe(false);
	const keys = posts.map(row => row[row.indexOf("--idempotency-key") + 1]);
	expect(keys).toEqual([`land-qualification:${red}:FAIL`, `land-qualification:${held}:PENDING/OVERDUE`,
		`land-qualification:${missing}:FAIL`]);
	expect(new Set(keys).size).toBe(keys.length);
	expect(f.rows()).toEqual([done(red), done(missing), done(held, 1)]);
}, fixtureDeadlineS(180) * 1000);

// A backlog of pending requests: the hosted tip is qualified first, then older ones from newest to oldest, and every
// request still ends with its own stored verdict (hjqsz's no-superseded-drop guarantee).
test("three pending requests: the worker starts only the tip, which covers the older two", async () => {
	const f = fixture();
	f.checked(f.producer(f.base));
	const shas: string[] = [];
	for (const name of ["oldest", "middle", "newest"]) {
		// A distinct tree per request, so none reuses another's verdict and each needs its own judge start.
		writeFileSync(join(f.work, f.suite), `#!/bin/sh\necho ${name}-tree-judged\n`);
		shas.push(f.commit(name));
	}
	const [oldest, middle, newest] = shas as [string, string, string];
	for (const sha of shas) f.publish(sha);
	const wake = f.start(newest, f.base); // The hint spans base..newest: all three are pending at once.
	expect(wake.rc).toBe(0);
	await finished(wake);
	expect(f.read("heavy-starts").trim().split("\n")).toEqual([newest]);
	expect(f.rows()).toEqual([done(oldest), done(middle), done(newest)]);
	expect(f.evidence(newest)).toEqual(f.pass);
	// Covered requests hold no record, so none of them can be cut as a release: require-pass answers MISS.
	expect(f.evidence(middle)).toBeNull();
	expect(f.evidence(oldest)).toBeNull();
}, fixtureDeadlineS(180) * 1000);

test("a store path too long for the 600-char post becomes a resolvable pointer, never a cut path", () => {
	const f = fixture();
	const red = f.commit("attributed red under a deep store", "LandingSeat");
	// Grow the store path until the whole message exceeds the 600-char Board
	// cap from this root, however shallow (a fixed depth fit at 594 on CI).
	const name = `${"a".repeat(40)}.main.${"b".repeat(64)}.log`;
	const prefix = `@[local:user:josh+landingseat] VERDICT ${red} FAIL. First failing file: ${f.suite}. Log: `;
	let deep = f.store;
	while (`${prefix}${join(deep, name)}`.length <= 600) deep = join(deep, "d".repeat(150));
	mkdirSync(deep, { recursive: true });
	const logPath = join(deep, name);
	writeFileSync(logPath, "fixture red\n");
	const harness = [
		"import importlib.util, sys",
		"from pathlib import Path",
		'spec = importlib.util.spec_from_file_location("rvstart", "scripts/release-verdict-start.py")',
		"mod = importlib.util.module_from_spec(spec)",
		'sys.path.insert(0, "scripts")',
		"import kitlib_run",
		"mod.run = kitlib_run.run",
		"mod.RunResult = kitlib_run.RunResult",
		"spec.loader.exec_module(mod)",
		'evidence = {"result": "FAIL", "file": sys.argv[3], "log": sys.argv[4]}',
		"ok = mod.notify(Path(sys.argv[1]), sys.argv[2], None, evidence)",
		'print("NOTIFY_OK" if ok else "NOTIFY_NOT_CONFIRMED")',
	].join("\n");
	const out = f.checked(["python3", "-B", "-c", harness, f.work, red, f.suite, logPath]);
	expect(out).toContain("NOTIFY_OK");
	const post = f.read("board-posts").trim().split("\n").map(line => line.split("\t"))[0]![2]!;
	const full = `@[local:user:josh+landingseat] VERDICT ${red} FAIL. First failing file: ${f.suite}. Log: ${logPath}`;
	expect(full.length).toBeGreaterThan(600);
	expect(post.length).toBeLessThanOrEqual(600);
	expect(post).toBe(`@[local:user:josh+landingseat] VERDICT ${red} FAIL. First failing file: ${f.suite}. Log: ${name} in the release-verdict store`);
	expect(post.endsWith(".log in the release-verdict store")).toBe(true);
	expect(post).not.toContain(logPath);
	expect(post).not.toContain(logPath.slice(0, 270));
	// The pointer resolves: the named file exists in the store with the judged output.
	const found: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const child = join(dir, entry.name);
			if (entry.isDirectory()) walk(child);
			else if (entry.name === name) found.push(child);
		}
	};
	walk(f.store);
	expect(found).toHaveLength(1);
	expect(readFileSync(found[0]!, "utf8")).toContain("fixture red");
}, fixtureDeadlineS(180) * 1000);

test("invalid publication wait refuses before starting the reconciler", () => {
	const result = runFixture(["python3", "-B", "scripts/release-verdict-start.py", kit, "--reconcile"],
		{ cwd: kit, env: { ...process.env, OMP_KIT_RELEASE_VERDICT_QUIET_S: "90000" } });
	expect(result.rc).toBe(1);
	expect(text(result.stderr)).toContain("quiet interval must be 0..86400 seconds");
});

test("the qualification and goal-wake paths contain no Agent Mail call or subscription", () => {
	const result = runFixture(["grep", "-En", "callAgentMail|AGENT_MAIL|release-verdict-mail|send_message",
		"scripts/release-verdict-start.py", "scripts/release-verdict.sh", "extensions/kit-goal-keepalive.ts", "src/land.ts"],
		{ cwd: kit });
	expect(result.rc, text(result.stdout) + text(result.stderr)).toBe(1);
});

const requiredFiles = ["tests/cli/kitlib-lock.test.ts", "tests/cli/operator-snapshot.test.ts"];
const quickAdmission = `# omp-kit land-admission v1
[ "$1" = --admission ] && [ "$2" = --commit ] && [ "$4" = --base ] || exit 2
printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" "$5"`;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function qualificationFixture(mode: "pass" | "red" | "missing", inline = false) {
	const f = exactParentSetup(null, quickAdmission);
	const state = join(f.work, ".git", "omp-kit");
	const journal = join(state, "release-qualification", "requests-v1.sqlite3");
	const log = join(state, "release-verdict.log");
	const entered = join(state, "qualifier-held");
	const released = join(state, "qualifier-released");
	mkdirSync(state, { recursive: true, mode: 0o700 });
	const fifo = join(state, "qualifier-resume");
	expect(runFixture(["mkfifo", fifo], { cwd: f.work, floor_s: 5 }).rc).toBe(0);
	const shell = (name: string) => `'${name.replaceAll("'", "'\\''")}'`;
	// External effects only: this command admits the existing producer after a fixture rendezvous.
	// The producer, scheduler, Git refs, immutable archive, assertions and verdict store are all real.
	writeFileSync(join(f.fakeBin, "omp-kit"), `#!/bin/sh
set -eu
[ "$1" = heavy ] || exit 89
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
printf '%s\\n' "$*" >> ${shell(entered)}
IFS= read -r permit < ${shell(fifo)}
[ "$permit" = proceed ] || exit 90
: > ${shell(released)}
exec "$@"
`, { mode: 0o700 });
	writeFileSync(join(f.fakeBin, "vb"), "#!/bin/sh\nexit 0\n", { mode: 0o700 }); // Never contact an external Board.
	const absentWorker = join(f.fakeBin, "fixture-unreachable");
	writeFileSync(absentWorker, "#!/bin/sh\nexit 255\n", { mode: 0o700 });

	if (inline) {
		// The old inline path uses the parent's archived judge, not the post-push starter.
		git(f.work, ["switch", "-q", "-c", "inline-parent", f.base]);
		writeFileSync(join(f.work, "scripts/full-suite-verdict.sh"), `#!/bin/sh
set -eu
case " $* " in *" --judge-role base "*) ;; *) exit 88 ;; esac
printf '%s\\n' "$*" > ${shell(entered)}
IFS= read -r permit < ${shell(fifo)}
[ "$permit" = proceed ] || exit 90
exit 75
`);
		git(f.work, ["add", "--", "scripts/full-suite-verdict.sh"]);
		git(f.work, ["commit", "-qm", "test: plant an entered inline judge"]);
		git(f.work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
		f.base = remoteHead(f.work);
	}
	// Build one genuine shared-runtime change on the hosted base, not on the fixture's unpushed local tip.
	git(f.work, ["switch", "-q", "-c", "qualification-fixture", f.base]);
	const launcher = ["scripts/release-verdict-start.py", "scripts/release-verdict.sh"];
	const scripts = [...launcher, "scripts/commit-preflight.py", "scripts/omp-compat.json", ".bun-version", ".github/workflows/ci.yml"];
	mkdirSync(join(f.work, ".github", "workflows"), { recursive: true });
	for (const path of scripts) copyFileSync(join(repoRoot, path), join(f.work, path));
	appendFileSync(join(f.work, "scripts/pysafe.py"), "\n# Exact shared-runtime qualification fixture.\n");
	git(f.work, ["rm", "-q", "--", "tests/cli/land-suite.test.sh"]);
	for (const path of requiredFiles) {
		const red = mode === "red" && path === requiredFiles[0];
		writeFileSync(join(f.work, path), `import { test, expect } from "bun:test";\ntest("qualification ${path}", () => expect(${red ? 2 : 1}).toBe(1));\n`);
	}
	if (mode === "missing") writeFileSync(join(f.work, "tests/cli/remote-qualification.test.sh"), "#!/bin/sh\nexit 0\n");
	git(f.work, ["add", "--", ...scripts, "scripts/pysafe.py", "tests/cli"]);
	git(f.work, ["commit", "-qm", "fix: qualify an exact shared runtime [test]"]);
	const reviewed = git(f.work, ["rev-parse", "HEAD"]).trim();
	const paths = git(f.work, ["diff", "--name-only", f.base, reviewed]).trim().split("\n");
	git(f.work, ["switch", "-q", "main"]);
	// The reconciler is installed software at the coordinator, not the candidate's working-tree state.
	for (const path of launcher) copyFileSync(join(repoRoot, path), join(f.work, path));
	appendFileSync(join(f.work, ".git", "info", "exclude"), `\n${launcher.join("\n")}\n`);
	const env = {
		...f.env, PRE_PUSH_FULL_SUITE: "release", OMP_KIT_RELEASE_VERDICT: "1", OMP_KIT_RELEASE_VERDICT_QUIET_S: "0",
		OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_LEASE_DIR: join(state, "suite-lease"),
		FULL_SUITE_JOBS: "2", FULL_SUITE_REMOTE: mode === "missing" ? "1" : "0",
		FULL_SUITE_REMOTE_WORKERS: "omp-suite@fixture-unreachable", FULL_SUITE_REMOTE_SSH: absentWorker,
	};
	const options = { amDir: f.fakeBin, gitEnv: env };
	const holds = paths.map(path => ({ agent: "DarkFern", path, exclusive: true, remaining_seconds: 3600 }));
	const argv = ["--exact-parent", reviewed, "--apply", "--yes"];
	const toolEnv = stringEnvironment(commandEnvironment(f.work, holds, options));
	const readLog = () => existsSync(log) ? readFileSync(log, "utf8") : "";
	const readback = (sha: string) => {
		const child = runFixture(["sh", "scripts/release-verdict.sh", "--commit", sha, "--no-fetch", "--readback"],
			{ cwd: f.work, env: toolEnv, floor_s: 15 });
		expect(child.rc, decode(child.stderr)).toBe(0);
		return JSON.parse(decode(child.stdout).trim().split("\n").at(-1)!);
	};
	const rows = () => {
		const db = new Database(journal, { readonly: true });
		try { return db.query("SELECT sha, owner, done FROM requests ORDER BY id").all(); } finally { db.close(); }
	};
	return { f, state, fifo, entered, released, readLog, readback, rows, env, options, holds, argv, reviewed, toolEnv };
}


async function publishWithHeldQualifier(mode: "pass" | "red") {
	const q = qualificationFixture(mode);
	const fd = openSync(q.fifo, "r+");
	try {
		const started = performance.now();
		const land = command(q.f.work, q.argv, q.holds, q.options);
		const wallMs = performance.now() - started;
		expect(land.status, JSON.stringify(land.body)).toBe(0);
		expect(land.body.data).toMatchObject({ overall: "PUSHED", pushed_sha: q.reviewed, release_qualification: "SCHEDULED" });
		expect(remoteHead(q.f.work)).toBe(q.reviewed);
		await until(() => existsSync(q.entered), q.readLog);
		expect(readFileSync(q.entered, "utf8").trim().split("\n")).toHaveLength(1);
		expect(existsSync(q.released)).toBe(false);
		expect(q.rows()).toEqual([{ sha: q.reviewed, owner: "DarkFern", done: 0 }]);
		expect(q.readback(q.reviewed)).toBeNull();
		console.log(`FULLSUITELAND1 land_ms=${Math.round(wallMs)} sha=${q.reviewed}`);
	} finally {
		try {
			writeSync(fd, "proceed\n");
			if (existsSync(join(q.state, "release-verdict.log"))) {
				await until(() => q.readLog().includes("reconciliation finished"), q.readLog);
			}
		} finally { closeSync(fd); }
	}
	expect(remoteHead(q.f.work)).toBe(q.reviewed);
	return q;
}

let positiveQualification: ReturnType<typeof publishWithHeldQualifier> | undefined;

test("FULLSUITELAND1_PUBLICATION does not wait for qualification", async () => {
	const deferred = qualificationFixture("pass");
	const result = command(deferred.f.work, deferred.argv, deferred.holds,
		{ ...deferred.options, gitEnv: { ...deferred.env, OMP_KIT_RELEASE_VERDICT: "" } });
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	expect(result.body.data).toMatchObject({
		overall: "PUSHED", pushed_sha: deferred.reviewed, release_qualification: "DEFERRED_TO_RELEASE",
	});
	expect(remoteHead(deferred.f.work)).toBe(deferred.reviewed);
	expect(existsSync(deferred.entered)).toBe(false);
	const q = await (positiveQualification ??= publishWithHeldQualifier("pass"));
	expect(q.rows()).toEqual([{ sha: q.reviewed, owner: "DarkFern", done: 1 }]);
	console.log("FULLSUITELAND1_PUBLICATION=verified");
}, fixtureDeadlineS(40) * 1000);

function requireReleasePass(q: Awaited<NonNullable<typeof positiveQualification>>, sha: string, role: "main" | "base" = "main") {
	const tree = git(q.f.work, ["rev-parse", `${sha}^{tree}`]).trim();
	const archived = join(q.state, `judge-${tree}`);
	if (!existsSync(archived)) {
		const tar = `${archived}.tar`;
		git(q.f.work, ["archive", "--format=tar", "--output", tar, sha]);
		mkdirSync(archived);
		const unpacked = runFixture(["tar", "-xf", tar, "-C", archived], { cwd: q.f.work, floor_s: 10 });
		expect(unpacked.rc, decode(unpacked.stderr)).toBe(0);
	}
	const result = runFixture(["python3", "-B", join(archived, "scripts", "full-suite-verdict-store.py"), "require-pass",
		"--repo", q.f.work, "--tree", tree, "--role", role, "--judge-root", archived, "--suite-root", archived],
		{ cwd: q.f.work, env: q.toolEnv, floor_s: 10 });
	return { rc: result.rc, verdict: decode(result.stdout).trim(), log: decode(result.stderr) };
}

test("FULLSUITELAND1_QUALIFICATION signs only complete exact main evidence", async () => {
	const pass = await (positiveQualification ??= publishWithHeldQualifier("pass"));
	const evidence = pass.readback(pass.reviewed);
	expect(evidence).toMatchObject({ result: "PASS" });
	expect(pass.readback(pass.f.base)).toBeNull();
	expect(requireReleasePass(pass, pass.reviewed)).toMatchObject({ rc: 0, verdict: "PASS" });
	expect(requireReleasePass(pass, pass.f.base)).toMatchObject({ rc: 1, verdict: "MISS" });
	expect(requireReleasePass(pass, pass.reviewed, "base")).toMatchObject({ rc: 1, verdict: "MISS" });
	const tree = git(pass.f.work, ["rev-parse", `${pass.reviewed}^{tree}`]).trim();
	const cache = pass.toolEnv.FULL_SUITE_VERDICT_CACHE_DIR!;
	const matching = readdirSync(cache).filter(file => file.startsWith(`${tree}.main.`) && file.endsWith(".json"));
	expect(matching).toHaveLength(1);
	const receipt = join(cache, matching[0]!);
	const raw = readFileSync(receipt, "utf8");
	const record = JSON.parse(raw);
	expect(record.evidence.declared_files.slice().sort()).toEqual(requiredFiles);
	expect(record.evidence.files.map((row: { path: string; rc: number }) => [row.path, row.rc]).sort()).toEqual(requiredFiles.map(path => [path, 0]));
	record.evidence.files.pop();
	try {
		writeFileSync(receipt, JSON.stringify(record));
		expect(requireReleasePass(pass, pass.reviewed)).toMatchObject({ rc: 1, verdict: "MISS" });
	} finally { writeFileSync(receipt, raw); }
	expect(requireReleasePass(pass, pass.reviewed)).toMatchObject({ rc: 0, verdict: "PASS" });
	const red = await publishWithHeldQualifier("red");
	expect(red.readback(red.reviewed)).toMatchObject({ result: "FAIL", file: requiredFiles[0] });
	expect(requireReleasePass(red, red.reviewed)).toMatchObject({ rc: 1, verdict: "FAIL" });
	expect(red.readLog()).toContain(`qualification ${requiredFiles[0]}`);
	const missing = qualificationFixture("missing");
	const land = command(missing.f.work, missing.argv, missing.holds,
		{ ...missing.options, gitEnv: { ...missing.env, OMP_KIT_RELEASE_VERDICT: "" } });
	expect(land.status, JSON.stringify(land.body)).toBe(0);
	const result = runFixture(["sh", "scripts/release-verdict.sh", "--commit", missing.reviewed, "--no-fetch"],
		{ cwd: missing.f.work, env: missing.toolEnv, floor_s: 15 });
	expect(result.rc, decode(result.stdout) + decode(result.stderr)).toBe(75);
	expect(decode(result.stdout) + decode(result.stderr)).toContain("RELEASE_WORKER_UNAVAILABLE");
	expect(missing.readback(missing.reviewed)).toBeNull();
	const prerequisite = runFixture(["sh", "scripts/release-verdict.sh", "--commit", missing.reviewed, "--no-fetch"],
		{ cwd: missing.f.work, env: { ...missing.toolEnv, FULL_SUITE_JOBS: "00" }, floor_s: 15 });
	const refusal = decode(prerequisite.stdout) + decode(prerequisite.stderr);
	expect(prerequisite.rc, refusal).toBe(1);
	expect(refusal).toContain("FULL_SUITE_PREFLIGHT_CONFIG");
	expect(refusal).not.toContain("FULL-SUITE: REMOTE: shards started");
	expect(requireReleasePass(missing, missing.reviewed)).toMatchObject({ rc: 1, verdict: "MISS" });
	expect(remoteHead(missing.f.work)).toBe(missing.reviewed);
	console.log("FULLSUITELAND1_QUALIFICATION=verified");
}, fixtureDeadlineS(75) * 1000);

test("FULLSUITELAND1_INLINE_PLANT fails closed before the inline suite slot", async () => {
	const q = qualificationFixture("pass", true);
	const options = { ...q.options, gitEnv: { ...q.env, PRE_PUSH_FULL_SUITE: "push", OMP_KIT_RELEASE_VERDICT: "0" } };
	const land = command(q.f.work, q.argv, q.holds, options);
	expect(responseCode(land.body)).toBe("LAND_FULL_SUITE_UNRUN");
	expect(remoteHead(q.f.work)).toBe(q.f.base);
	expectUnpublished(q.f, q.reviewed);
	const assertInlineNeverEntered = () => {
		if (existsSync(q.entered)) throw new Error("INLINE_SUITE_ENTERED_BEFORE_PUBLICATION");
	};
	assertInlineNeverEntered();
	const preload = join(q.state, "legacy-inline.ts");
	writeFileSync(preload, `import { readFileSync } from "node:fs";
Bun.plugin({ name: "inline-suite-plant", setup(build) {
	build.onLoad({ filter: /land\\.ts$/ }, ({ path }) => {
		const source = readFileSync(path, "utf8");
		if (path !== ${JSON.stringify(join(repoRoot, "src", "land.ts"))}) return { contents: source, loader: "ts" };
		const old = 'input.admissionDeadlineAt !== undefined && process.env.PRE_PUSH_FULL_SUITE === "push"';
		if (source.split(old).length !== 2) throw new Error("inline mutation anchor is not unique");
		process.stderr.write("INLINE_PLANT_SELECTED\\n");
		return { contents: source.replace(old, "false"), loader: "ts" };
	});
} });`);
	const fd = openSync(q.fifo, "r+");
	const mutant = runFixtureAsync([process.execPath, "--preload", preload, cliPath, "land", ...q.argv, "--json"], {
		cwd: q.f.work, env: stringEnvironment(commandEnvironment(q.f.work, q.holds, options)), floor_s: 25,
	});
	let completed: Awaited<typeof mutant> | undefined;
	void mutant.then(result => { completed = result; });
	try {
		await until(() => existsSync(q.entered) || completed !== undefined, () => "obsolete inline command did not enter or exit");
		expect(existsSync(q.entered), completed ? decode(completed.stdout) + decode(completed.stderr) : "").toBe(true);
		expect(readFileSync(q.entered, "utf8")).toContain(`--commit ${q.reviewed} --judge-role base`);
		expect(remoteHead(q.f.work)).toBe(q.f.base);
		expect(assertInlineNeverEntered).toThrow("INLINE_SUITE_ENTERED_BEFORE_PUBLICATION");
	} finally {
		writeSync(fd, "proceed\n");
		await mutant;
		closeSync(fd);
	}
	expect((await mutant).rc).not.toBe(0);
	expectUnpublished(q.f, q.reviewed);
	console.log("FULLSUITELAND1_INLINE_PLANT=fired");
}, fixtureDeadlineS(40) * 1000);
