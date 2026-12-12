// Coverage: scripts/release-verdict-start.py (producer_env scratch ownership, ompkit-5vjxr).
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { reapVerdictFixtureWorkers } from "./release-verdict-fixture.ts";

const verdictRepos = new Set<string>();
afterAll(async () => {
	await reapVerdictFixtureWorkers(verdictRepos);
	cleanupAllOwnedTmp();
});
const kit = resolve(import.meta.dir, "../..");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trim();
// The worker under test: scripts/release-verdict-start.py unless RELEASE_VERDICT_START_SCRIPT names another copy.
const startScript = process.env.RELEASE_VERDICT_START_SCRIPT ?? "scripts/release-verdict-start.py";

test("the detached qualifier runs its producer in its own scratch, not the caller's removed TMPDIR", async () => {
	const dir = realpathSync(ownedTmp("qualifier-scratch").path);
	const work = join(dir, "work"), origin = join(dir, "origin.git"), bin = join(dir, "bin");
	verdictRepos.add(work);
	const callerTmp = join(dir, "caller-tmp"), scripts = join(work, "scripts");
	for (const path of [work, bin, callerTmp, scripts]) mkdirSync(path, { recursive: true });
	for (const file of ["pysafe.py", "kitlib_run.py", "kitlib_lock.py"]) copyFileSync(join(kit, "scripts", file), join(scripts, file));
	copyFileSync(resolve(kit, startScript), join(scripts, "release-verdict-start.py"));
	// The stand-in producer: waits for `go`, records what the starter handed it, and judges PASS on `--commit`.
	writeFileSync(join(scripts, "release-verdict.sh"), `#!/bin/sh
i=0
while [ ! -e "$RELEASE_VERDICT_REPO/go" ] && [ "$i" -lt 600 ]; do sleep .1; i=$((i+1)); done
printf '%s|TMPDIR=%s|TMP=%s|TEMP=%s|dir=%s\\n' "$*" "$TMPDIR" "\${TMP-unset}" "\${TEMP-unset}" \\
  "$([ -d "$TMPDIR" ] && echo present || echo missing)" >> "$RELEASE_VERDICT_REPO/producer-calls"
case " $* " in
  *" --stored-trees "*) ;;
  *" --readback "*) if [ -e "$RELEASE_VERDICT_REPO/verdict" ]; then echo '{"result":"PASS"}'; else echo null; fi ;;
  *" --commit "*) [ -d "$TMPDIR" ] || exit 9; : > "$RELEASE_VERDICT_REPO/verdict" ;;
esac
`, { mode: 0o700 });
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
`, { mode: 0o700 });
	const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
		XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"),
		TMPDIR: callerTmp, TMP: callerTmp, TEMP: callerTmp, PATH: `${bin}:${process.env.PATH}`,
		OMP_KIT_RELEASE_VERDICT_QUIET_S: "0",
	};
	const run = (args: string[]) => runFixture(args, { cwd: work, env, floor_s: 45 });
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
	git("commit", "-qm", "base");
	git("push", "-q", "origin", "main:refs/heads/main");

	const log = join(dir, "qualification.log");
	const launched = run(["sh", "-c", 'log=$1; shift; exec "$@" </dev/null >"$log" 2>&1', "sh", log,
		"python3", "-B", "scripts/release-verdict-start.py", work, "--reconcile"]);
	expect(launched.rc).toBe(0);
	// The caller's scratch is released (as a cut does) before the detached worker runs its first producer call.
	rmSync(callerTmp, { recursive: true, force: true });
	writeFileSync(join(work, "go"), "");
	const read = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : "";
	const deadline = Date.now() + fixtureDeadlineS(45) * 1000;
	// A detached OS-session worker: its log is the only completion signal, so poll it (fake timers cannot drive it).
	// A producer failure is terminal too: the worker would otherwise retry quietly until its one-hour overdue check.
	const ended = () => /reconciliation finished|qualification did not complete/.test(read(log));
	while (!ended()) {
		if (Date.now() > deadline) throw new Error(`qualifier did not finish:\n${read(log)}\n${read(join(work, "producer-calls"))}`);
		await Bun.sleep(50);
	}
	expect(read(log), `${read(join(work, "producer-calls"))}`).toContain("reconciliation finished");
	const scratch = join(work, ".git/omp-kit/release-qualification/tmp");
	expect(statSync(scratch).isDirectory()).toBe(true);
	expect(statSync(scratch).mode & 0o077).toBe(0);
	const calls = read(join(work, "producer-calls")).trim().split("\n");
	expect(calls.length).toBeGreaterThanOrEqual(3); // --stored-trees, --readback, --commit, --readback
	for (const call of calls) expect(call).toEndWith(`|TMPDIR=${scratch}|TMP=unset|TEMP=unset|dir=present`);
	expect(read(log)).toContain("qualification finished");
	expect(read(log)).toContain("PASS");
});
