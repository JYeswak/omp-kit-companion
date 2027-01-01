import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "..", "..");
const scratchRoot = join(ROOT, "var", "agent-tmp");
const temp = ownedTmp("release-verdict-exact", { root: scratchRoot });
afterAll(() => temp.cleanup());

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function git(repo: string, env: Record<string, string>, ...args: string[]): string {
	const result = runSync(["git", "-C", repo, ...args], { cwd: repo, env, deadline_s: fixtureDeadlineS(20) });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${text(result.stderr)}`);
	return text(result.stdout).trim();
}

test("AUTOCUTENTRY1 exact starter commits the chosen tree before returning and judges it, not the newer hosted head", async () => {
	const home = join(temp.path, "exact");
	const repo = join(home, "repo");
	const origin = join(home, "origin.git");
	const bin = join(home, "bin");
	const scripts = join(repo, "scripts");
	mkdirSync(scripts, { recursive: true });
	mkdirSync(bin, { recursive: true });
	for (const name of ["release-verdict-start.py", "kitlib_run.py", "kitlib_lock.py", "pysafe.py"]) {
		copyFileSync(join(ROOT, "scripts", name), join(scripts, name));
	}
	const judgeLog = join(home, "judge.log");
	const workerLog = join(home, "worker.log");
	writeFileSync(join(scripts, "release-verdict.sh"), `#!/bin/sh
printf '%s\\n' "$*" >> "$JUDGE_LOG"
exit 1
`, { mode: 0o755 });
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
[ "$#" -gt 0 ] && shift
exec "$@"
`, { mode: 0o755 });
	writeFileSync(join(home, ".gitconfig"), "");
	const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: home, TMPDIR: join(home, "tmp"),
		LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
		GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
		PATH: `${bin}:${process.env.PATH ?? ""}`, JUDGE_LOG: judgeLog,
		OMP_KIT_RELEASE_VERDICT_EXACT: "1", OMP_KIT_RELEASE_VERDICT_QUIET_S: "0" };
	mkdirSync(join(home, "tmp"), { recursive: true });
	git(repo, env, "init", "-q", "--bare", origin);
	git(repo, env, "init", "-q", "-b", "main");
	git(repo, env, "remote", "add", "origin", origin);
	writeFileSync(join(repo, "base.txt"), "base\n");
	git(repo, env, "add", "-A");
	git(repo, env, "commit", "-q", "-m", "base", "--no-verify");
	const base = git(repo, env, "rev-parse", "HEAD");
	writeFileSync(join(repo, "chosen.txt"), "chosen\n");
	git(repo, env, "add", "-A");
	git(repo, env, "commit", "-q", "-m", "chosen", "--no-verify");
	const chosen = git(repo, env, "rev-parse", "HEAD");
	const chosenTree = git(repo, env, "rev-parse", `${chosen}^{tree}`);
	writeFileSync(join(repo, "newer.txt"), "newer red or fresh head\n");
	git(repo, env, "add", "-A");
	git(repo, env, "commit", "-q", "-m", "newer", "--no-verify");
	const newer = git(repo, env, "rev-parse", "HEAD");
	git(repo, env, "push", "-q", "origin", "main");

	const invoke = (tree: string) => runSync(["sh", "-c",
		'log=$1; shift; exec "$@" </dev/null >>"$log" 2>&1',
		"sh", workerLog, "python3", "-B", join(scripts, "release-verdict-start.py"), repo, chosen, base, "omp-kit-autocut"], {
		cwd: repo, env: { ...env, OMP_KIT_RELEASE_VERDICT_EXACT_TREE: tree }, deadline_s: fixtureDeadlineS(40),
	});

	const mismatch = invoke(git(repo, env, "rev-parse", `${base}^{tree}`));
	expect(mismatch.rc).toBe(1);
	const requests = join(repo, ".git", "omp-kit", "release-qualification", "requests-v1.sqlite3");
	expect(existsSync(requests)
		? (new Database(requests, { readonly: true }).query("SELECT sha FROM requests").all() as unknown[])
		: []).toEqual([]);

	const started = invoke(chosenTree);
	expect(started.rc, text(started.stderr)).toBe(0);
	// The exact request is durable before the starter returns its dispatch acknowledgment.
	const read = new Database(requests, { readonly: true });
	try {
		expect(read.query("SELECT sha FROM requests ORDER BY id").all()).toEqual([{ sha: chosen }]);
		expect(read.query("SELECT sha FROM frontier WHERE id=1").get()).toEqual({ sha: chosen });
	} finally { read.close(); }

	const deadline = Date.now() + fixtureDeadlineS(20) * 1000;
	let log = "";
	while (Date.now() < deadline) {
		log = existsSync(workerLog) ? readFileSync(workerLog, "utf8") : "";
		if (log.includes("no progressable requests remain")) break;
		await Bun.sleep(50);
	}
	expect(log, log).toContain(`qualification started for ${chosen}`);
	const judged = readFileSync(judgeLog, "utf8");
	expect(judged, judged).toContain(`--commit ${chosen} --no-fetch`);
	expect(judged, judged).not.toContain(newer);
}, fixtureDeadlineS(120) * 1000);
