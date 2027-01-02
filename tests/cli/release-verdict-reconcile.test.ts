// Coverage: scripts/release-verdict-start.py, src/release-reconcile.ts, src/service-run.ts (QUALRECONCILE1 ompkit-fzt5w).
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);
const kit = resolve(import.meta.dir, "../..");
const cli = resolve(kit, "src/cli.ts");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
const startScript = process.env.RELEASE_VERDICT_START_SCRIPT ?? "scripts/release-verdict-start.py";
const RELEASE_REPO = "JYeswak/omp-kit-companion";

function writeBoard(bin: string, boardPath: string, attemptsPath: string): void {
	const source = [
		"#!/usr/bin/env python3",
		"import json, pathlib, sys",
		"argv = sys.argv[1:]",
		"if len(argv) < 3 or argv[0] != 'post': sys.exit(64)",
		"message, key = argv[2], None",
		"for i, arg in enumerate(argv):",
		"    if arg == '--idempotency-key' and i + 1 < len(argv): key = argv[i + 1]",
		`board = pathlib.Path(${JSON.stringify(boardPath)})`,
		`attempts = pathlib.Path(${JSON.stringify(attemptsPath)})`,
		"record = json.loads(board.read_text()) if board.exists() else {'posts': [], 'by_key': {}}",
		"record['attempts'] = int(record.get('attempts', 0)) + 1",
		"with attempts.open('a') as handle: handle.write(json.dumps({'key': key, 'body': message}) + '\\n')",
		"seen = record['by_key'].get(key)",
		"if seen is not None and seen != message:",
		"    sys.stderr.write('board: that id was already used for a different write\\n')",
		"    sys.exit(1)",
		"if seen is None:",
		"    record['by_key'][key] = message",
		"    record['posts'].append({'key': key, 'body': message, 'id': len(record['posts']) + 1})",
		"board.write_text(json.dumps(record))",
		"print(json.dumps({'ok': True, 'id': record['by_key'].get(key) and len(record['posts'])}))",
	].join("\n");
	writeFileSync(join(bin, "vb"), source + "\n", { mode: 0o700 });
}

function writeHeavy(bin: string, work: string): void {
	writeFileSync(join(bin, "omp-kit"), [
		"#!/bin/sh",
		`if [ -f ${JSON.stringify(join(work, "refuse"))} ]; then cat ${JSON.stringify(join(work, "refuse"))} >&2; exit 75; fi`,
		'while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done',
		"shift",
		'exec "$@"',
	].join("\n") + "\n", { mode: 0o700 });
}

function fakeProducer(work: string, mode: "fail-varying" | "real-suite", store: string, dir: string): void {
	const body = mode === "fail-varying" ? [
		"#!/bin/sh",
		`work=${JSON.stringify(work)}`,
		'case " $* " in',
		'  *" --stored-trees "*) exit 0 ;;',
		'  *" --readback "*)',
		'    if [ -f "$work/retained/verdict" ]; then',
		'      n=$(cat "$work/retained/verdict")',
		'      printf \'{"result":"FAIL","file":"tests/fixture.test.ts","log":"%s/retained/run-%s.log"}\\n\' "$work" "$n"',
		"    else echo null; fi; exit 0 ;;",
		'  *" --commit "*)',
		'    n=0; [ -f "$work/retained/count" ] && n=$(cat "$work/retained/count"); n=$((n+1))',
		'    mkdir -p "$work/retained"; printf "%s\\n" "$n" > "$work/retained/count"',
		'    printf "retained output %s\\n" "$n" > "$work/retained/run-$n.log"',
		'    printf "%s\\n" "$n" > "$work/retained/verdict"; exit 1 ;;',
		"esac",
		"exit 0",
	].join("\n") : [
		"#!/bin/sh",
		`work=${JSON.stringify(work)}`,
		`store=${JSON.stringify(store)}`,
		`kit=${JSON.stringify(kit)}`,
		`home=${JSON.stringify(dir)}`,
		'sha=""; previous=""',
		'for argument in "$@"; do [ "$previous" = "--commit" ] && sha=$argument; previous=$argument; done',
		'case " $* " in',
		'  *" --stored-trees "*) exit 0 ;;',
		'  *" --readback "*)',
		'    tree=$(git -C "$work" rev-parse "${sha}^{tree}") || exit 0',
		'    exec python3 -B "$work/scripts/readback.py" "$store" "$tree" ;;',
		'  *" --commit "*)',
		'    exec env HOME="$home" FULL_SUITE_REMOTE=0 sh "$kit/scripts/full-suite-verdict.sh" --repo "$work" --commit "$sha" --judge-role main --cache-dir "$store" ;;',
		"esac",
		"exit 0",
	].join("\n");
	writeFileSync(join(work, "scripts", "release-verdict.sh"), body + "\n", { mode: 0o700 });
}

function baseFixture(label: string, mode: "fail-varying" | "real-suite") {
	const dir = realpathSync(ownedTmp(label).path);
	const work = join(dir, "work"), origin = join(dir, "origin.git"), bin = join(dir, "bin"), store = join(dir, "store"), scripts = join(work, "scripts");
	for (const path of [work, bin, store, scripts, join(dir, ".bun/bin")]) mkdirSync(path, { recursive: true });
	symlinkSync(realpathSync(process.execPath), join(dir, ".bun/bin/bun"));
	for (const file of ["pysafe.py", "kitlib_run.py", "kitlib_lock.py", "full-suite-verdict-store.py"])
		copyFileSync(join(kit, "scripts", file), join(scripts, file));
	copyFileSync(resolve(kit, startScript), join(scripts, "release-verdict-start.py"));
	writeFileSync(join(scripts, "kitlib-tmp.sh"), readFileSync(join(kit, "scripts", "kitlib-tmp.sh")));
	writeHeavy(bin, work);
	const boardPath = join(work, "board.json"), attemptsPath = join(work, "board-attempts.jsonl");
	writeBoard(bin, boardPath, attemptsPath);
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
		HOME: dir, XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"), TMPDIR: dir,
		PATH: `${bin}:${process.env.PATH}`, FULL_SUITE_VERDICT_CACHE_DIR: store, FULL_SUITE_REMOTE: "0",
		OMP_KIT_RELEASE_VERDICT_QUIET_S: "0", OMP_KIT_RELEASE_VERDICT: "1",
	};
	const run = (args: string[], changes = {}) => runFixture(args, { cwd: work, env: { ...env, ...changes }, floor_s: fixtureDeadlineS(120) });
	const checked = (args: string[]) => {
		const result = run(args);
		expect(result.rc, text(result.stdout) + text(result.stderr)).toBe(0);
		return text(result.stdout);
	};
	const git = (...args: string[]) => checked(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture",
		"-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args]);
	if (mode === "real-suite") {
		mkdirSync(join(work, "tests/cli"), { recursive: true });
		writeFileSync(join(work, "tests/cli/fixture.test.ts"), [
			'import { expect, test } from "bun:test";',
			'test("fixture: green exact-tree pass", () => { expect(1).toBe(1); });',
			"",
		].join("\n"));
		writeFileSync(join(scripts, "readback.py"), [
			"import json, pathlib, sys",
			"store, tree = pathlib.Path(sys.argv[1]), sys.argv[2]",
			'for path in sorted(store.glob(f"{tree}.main.*.json")):',
			"    try: doc = json.loads(path.read_text())",
			"    except Exception: continue",
			'    if doc.get("tree") != tree or doc.get("judge_role") != "main": continue',
			'    verdict = doc.get("verdict")',
			'    if verdict not in ("PASS", "FAIL"): continue',
			'    out = {"result": verdict}',
			'    if verdict == "FAIL":',
			'        out["log"] = str(path.with_suffix(".log"))',
			'        out["file"] = next((row.get("path") for row in doc.get("evidence", {}).get("files", []) if row.get("rc") != 0), None)',
			"    print(json.dumps(out)); sys.exit(0)",
			'print("null")',
		].join("\n") + "\n");
	}
	fakeProducer(work, mode, store, dir);
	git("init", "-q", "--template=", "-b", "main");
	git("init", "-q", "--template=", "--bare", "-b", "main", origin);
	git("remote", "add", "origin", origin);
	git("add", "--", "scripts", ...(mode === "real-suite" ? ["tests"] : []));
	git("commit", "-qm", "fixture base");
	git("push", "-q", "origin", "main:refs/heads/main");
	const head = git("rev-parse", "HEAD");
	const dbPath = join(work, ".git/omp-kit/release-qualification/requests-v1.sqlite3");
	const rows = () => {
		const db = new Database(dbPath, { readonly: true });
		try { return db.query("SELECT sha, done, overdue, reason FROM requests ORDER BY id").all() as { sha: string; done: number; overdue: number; reason: string | null }[]; } finally { db.close(); }
	};
	const setCreated = (sha: string, created: number) => {
		const db = new Database(dbPath);
		try { db.run("UPDATE requests SET created=? WHERE sha=?", [created, sha]); } finally { db.close(); }
	};
	const board = () => existsSync(boardPath) ? JSON.parse(readFileSync(boardPath, "utf8")) as { posts: { key: string; body: string; id: number }[]; by_key: Record<string, string>; attempts: number } : { posts: [], by_key: {}, attempts: 0 };
	const attempts = () => existsSync(attemptsPath) ? readFileSync(attemptsPath, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as { key: string; body: string }) : [];
	return { dir, work, origin, store, env, run, checked, git, head, dbPath, rows, setCreated, board, attempts };
}

function reconcileForeground(f: ReturnType<typeof baseFixture>, changes = {}) {
	return f.run(["python3", "-B", join(f.work, "scripts/release-verdict-start.py"), f.work, "--reconcile"],
		{ OMP_KIT_RELEASE_VERDICT_FOREGROUND: "1", ...changes });
}

test("QUALRECONCILE1 control: one reconcile over a green-CI main commit creates one durable request with a Board body and settles it", async () => {
	const f = baseFixture("verdict-reconcile-poll", "fail-varying");
	const ssh = join(f.dir, "fixture-ssh");
	writeFileSync(ssh, `#!/bin/sh\nexec git upload-pack ${JSON.stringify(f.origin)}\n`, { mode: 0o700 });
	f.git("config", "core.sshCommand", JSON.stringify(ssh));
	f.git("config", "ssh.variant", "simple");
	f.git("remote", "set-url", "origin", `git@github.com:${RELEASE_REPO}.git`);
	const fleet = join(f.dir, "fleet-watch.json");
	writeFileSync(fleet, JSON.stringify({ sessions: [{ repo: f.work }] }));
	const now = new Date().toISOString();
	mkdirSync(join(f.dir, "state/omp-kit"), { recursive: true, mode: 0o700 });
	chmodSync(join(f.dir, "state/omp-kit"), 0o700);
	writeFileSync(join(f.dir, "state/omp-kit/ci-runs.json"), JSON.stringify({ version: 1, repos: { [RELEASE_REPO]: {
		etag: null, fetched_at: now, last_checked_at: now, source: "seed", backoff_until_ms: null,
		runs: [{ id: 1, name: "ci", branch: "main", sha: f.head, status: "completed", conclusion: "success",
			created_at: now, updated_at: now, fetched_at: now, source: "seed" }],
	} } }));
	const env = { ...f.env, OMP_KIT_FLEET_WATCH_CONFIG: fleet, OMP_KIT_CI_REPOS: "",
		OMP_KIT_GITHUB_API: "http://127.0.0.1:1", GITHUB_TOKEN: "fixture-only", OMP_KIT_LOAD_OVERRIDE: "0/1",
		OMP_KIT_RELEASE_VERDICT_FOREGROUND: "1" };
	const tick = await runFixtureAsync([process.execPath, cli, "service", "run", "ci-poller", "--json"],
		{ cwd: f.work, env, floor_s: fixtureDeadlineS(90) });
	expect(tick.rc, text(tick.stdout) + text(tick.stderr)).toBe(0);
	const payload = JSON.parse(text(tick.stdout)) as { data: { release_qualification: { status: string; request?: { done: boolean }; verdict?: { result: string } } } };
	expect(payload.data.release_qualification.status).toBe("SETTLED");
	expect(payload.data.release_qualification.request?.done).toBe(true);
	expect(payload.data.release_qualification.verdict?.result).toBe("FAIL");
	const rows = f.rows();
	expect(rows).toEqual([{ sha: f.head, done: 1, overdue: 0, reason: null }]);
	const posted = f.board();
	expect(posted.posts).toHaveLength(1);
	expect(posted.posts[0]!.key).toBe(`land-qualification:${f.head}:FAIL`);
	expect(posted.posts[0]!.body.startsWith(`VERDICT ${f.head} FAIL. First failing file: tests/fixture.test.ts.`)).toBe(true);
	expect(posted.posts[0]!.body.length).toBeLessThanOrEqual(600);
}, fixtureDeadlineS(120) * 1000);

test("QUALRECONCILE1 planted: two reconcile runs whose retained output differs post once with a stable body", () => {
	const f = baseFixture("verdict-reconcile-stable", "fail-varying");
	const first = reconcileForeground(f);
	expect(first.rc, text(first.stdout) + text(first.stderr)).toBe(0);
	expect(text(first.stdout)).toContain("qualification finished");
	expect(f.rows()).toEqual([{ sha: f.head, done: 1, overdue: 0, reason: null }]);
	expect(f.board().posts).toHaveLength(1);
	const tree = f.git("rev-parse", `${f.head}^{tree}`);
	const stable = `VERDICT ${f.head} FAIL. First failing file: tests/fixture.test.ts. Log: ${tree}.main.*.log in the release-verdict store`;
	// Remove the retained verdict so the second reconcile re-judges the same sha and retains different output.
	rmSync(join(f.work, "retained/verdict"));
	const second = reconcileForeground(f);
	expect(second.rc, text(second.stdout) + text(second.stderr)).toBe(0);
	expect(text(second.stdout)).toContain("qualification finished");
	expect(text(second.stdout)).not.toContain("Board delivery not confirmed");
	const attempts = f.attempts();
	expect(attempts).toHaveLength(2);
	expect(attempts[0]!.key).toBe(attempts[1]!.key);
	expect(attempts[0]!.body).toBe(stable);
	expect(attempts[1]!.body).toBe(stable);
	expect(f.board().posts).toHaveLength(1);
	expect(f.attempts()[1]!.body).not.toMatch(/run-[12]\.log/);
}, fixtureDeadlineS(120) * 1000);

test("QUALRECONCILE1 control: a delivered request is settled with a stored main-role verdict, and a refused execution leaves a typed reason instead of an overdue row", () => {
	const f = baseFixture("verdict-reconcile-exec", "real-suite");
	const passed = reconcileForeground(f);
	expect(passed.rc, text(passed.stdout) + text(passed.stderr)).toBe(0);
	expect(text(passed.stdout)).toContain(`qualification finished for ${f.head} PASS`);
	expect(f.rows()).toEqual([{ sha: f.head, done: 1, overdue: 0, reason: null }]);
	const tree = f.git("rev-parse", `${f.head}^{tree}`);
	const listed = f.run(["python3", "-B", join(kit, "scripts/full-suite-verdict-store.py"), "list",
		"--repo", f.work, "--judge-root", kit, "--tree", tree, "--cache-dir", f.store]);
	expect(listed.rc, text(listed.stdout) + text(listed.stderr)).toBe(0);
	const records = (JSON.parse(text(listed.stdout)) as { records?: { integrity?: string; verdict?: string; record?: string }[] }).records ?? [];
	expect(records).toHaveLength(1);
	expect(records[0]).toMatchObject({ integrity: "VALID", verdict: "PASS" });
	const record = JSON.parse(readFileSync(join(f.store, records[0]!.record!), "utf8")) as { judge_role?: string; tree?: string; verdict?: string };
	expect(record).toMatchObject({ judge_role: "main", tree, verdict: "PASS" });

	const refused = baseFixture("verdict-reconcile-refused", "real-suite");
	writeFileSync(join(refused.work, "refuse"), "RESOURCE_DEFERRED: all 2 heavy-work slots are occupied\n");
	const refusal = reconcileForeground(refused);
	expect(refusal.rc, text(refusal.stdout) + text(refusal.stderr)).toBe(0);
	expect(text(refusal.stdout)).toContain("qualification refused");
	const firstRows = refused.rows();
	expect(firstRows).toEqual([{ sha: refused.head, done: 0, overdue: 0, reason: expect.stringMatching(/^ADMISSION_REFUSED:/) }]);
	refused.setCreated(refused.head, 0);
	writeFileSync(join(refused.work, "refuse"), "suite-lease: REFUSED SUITE_LEASE_QUEUE_FULL 3 request(s) already wait\n");
	const retried = reconcileForeground(refused);
	expect(retried.rc, text(retried.stdout) + text(retried.stderr)).toBe(0);
	const rows = refused.rows();
	expect(rows).toHaveLength(1);
	expect(rows[0]!.done).toBe(0);
	expect(rows[0]!.overdue).toBe(0);
	expect(rows[0]!.reason).toMatch(/^LEASE_REFUSED:/);
	expect(refused.board().posts).toHaveLength(0);
	expect(refused.attempts()).toHaveLength(0);
}, fixtureDeadlineS(240) * 1000);
