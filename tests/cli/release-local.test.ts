import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);
import { attestStage, downloadStage, helperScript, releaseStage, stagePrelude } from "./release-local-fixture.ts";
import { startGithubApi } from "./github-api-fixture.ts";
import { fixture as releaseFixture, gitFixtureEnv, legacyReleaseReadme, originMain, publishEvidence, showMain } from "./release-fixture.ts";

// LOCAL-RELEASE-V1 (ompkit-v66l.27.11, docs/release-signing.md): enabling release.yml must never start the
// expensive pipeline. Its default mode publishes with attest-local, then may dispatch the advisory long tier.
const ROOT = join(import.meta.dir, "..", "..");
// Host preflights own their deployment policy; caller PATH cannot override the
// real release policy. Only transport/admission are fixtures in these tests.
function hostPreflight(work: string): string {
	const root = join(work, "release-root"), scripts = join(root, "scripts");
	mkdirSync(scripts, { recursive: true });
	for (const file of ["release-local.sh", "release-preflight.sh", "kitlib-tmp.sh"])
		cpSync(join(ROOT, "scripts", file), join(scripts, file));
	writeFileSync(join(scripts, "fixed-env.sh"), 'PATH="$RELEASE_TEST_BIN:$PATH"\nLANG=C\nLC_ALL=C\nexport PATH LANG LC_ALL\n# Host preflight fixture owns its tool policy; environment isolation is tested in fixed-env.test.ts.\nfixed_env_exec() { shift; exec "$@"; }\n');
	symlinkSync(join(ROOT, "skills"), join(root, "skills"), "dir");
	return join(scripts, "release-local.sh");
}
type Job = { if?: string; needs?: string | string[]; "continue-on-error"?: boolean; permissions?: Record<string, string>; steps?: { name?: string; run?: string; uses?: string; with?: Record<string, unknown> }[] };
type Workflow = { on: Record<string, { inputs?: Record<string, { default?: unknown; options?: string[] }> } | null>; jobs: Record<string, Job> };
const release = Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8")) as Workflow;

test("release.yml has only a manual trigger and defaults to local-attest", () => {
	expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
	const mode = release.on.workflow_dispatch!.inputs!.mode!;
	expect(mode.default).toBe("local-attest");
	expect(mode.options).toEqual(["local-attest", "ci-pipeline"]);
});

test("every pipeline job requires the explicit ci-pipeline mode; attest-local requires local-attest", () => {
	const jobs = Object.entries(release.jobs);
	expect(jobs.length).toBeGreaterThan(5);
	for (const [name, job] of jobs) {
		if (name === "attest-local") expect(job.if).toStartWith("inputs.mode == 'local-attest' &&");
		else if (name === "dispatch-long") {
			expect(job.if).toStartWith("inputs.mode == 'local-attest' && needs.attest-local.result == 'success'");
			expect(job.needs).toBe("attest-local");
			expect(job["continue-on-error"]).toBe(true);
			expect(job.permissions).toEqual({ contents: "read", actions: "write" });
		} else expect(job.if ?? "").toContain("inputs.mode == 'ci-pipeline' &&");
	}
	// The negative control: a job without the gate fails the same check.
	expect("github.event.repository.private == false").not.toContain("inputs.mode == 'ci-pipeline' &&");
});

test("attest-local verifies the draft and the consumer policy before it publishes", () => {
	const steps = release.jobs["attest-local"]!.steps!;
	const scripts = steps.map(step => step.run ?? "").join("\n");
	expect(scripts).toContain('[[ "$GITHUB_REF" == "refs/tags/v$VERSION" ]]');
	expect(scripts).toContain("sha256sum --strict -c SHA256SUMS");
	expect(scripts).toContain("mkdir dist sbom"); // v0.2.56's attest-local died on ENOENT writing sbom/ (run 39205018538)
	expect(scripts).toContain("--signer-workflow \"$GITHUB_REPOSITORY/.github/workflows/release.yml\"");
	expect(scripts).not.toContain("--clobber");
	const order = steps.map(step => step.uses?.split("@")[0] ?? (step.run?.includes("--draft=false") ? "publish" : step.name?.startsWith("Verify every archive") ? "consumer-verify" : "run"));
	expect(order.indexOf("actions/attest-build-provenance")).toBeLessThan(order.indexOf("consumer-verify"));
	expect(order.indexOf("consumer-verify")).toBeLessThan(order.indexOf("publish"));
});

test("the train's release.yml dispatches pass mode=ci-pipeline", () => {
	const reuse = readFileSync(join(ROOT, "scripts/release_reuse.py"), "utf8");
	expect(reuse).toContain('RELEASE_PIPELINE_MODE = "ci-pipeline"');
	const dispatches = reuse.split("\n").filter(line => line.includes("_native_dispatch(") && line.includes('"release.yml"'));
	expect(dispatches.length).toBe(3);
	expect(reuse.split('"mode": RELEASE_PIPELINE_MODE').length - 1).toBe(3);
	const train = readFileSync(join(ROOT, ".github/workflows/release-train.yml"), "utf8");
	for (const line of train.split("\n").filter(line => line.includes("gh workflow run release.yml"))) expect(line).toContain("-f mode=ci-pipeline");
});

test("release-local.sh dry run never pushes or reaches a GitHub write", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	// The dry-run branch may open with comment lines (a shellcheck directive for its `ls`) before its say.
	const dryExit = script.search(/if \[ "\$DRY_RUN" = 1 \]; then\n(?:\t#[^\n]*\n)*\tsay "dry run/);
	expect(dryExit).toBeGreaterThan(0);
	for (const write of ["push --porcelain origin", "gh release create", "gh workflow run release.yml"])
		expect(script.indexOf(write)).toBeGreaterThan(dryExit);
	expect(script.split("\n").filter(line => line.includes(" push ") && line.includes("--force"))).toEqual([]);
	expect(script).not.toContain("-f mode=ci-pipeline");
	expect(Bun.spawnSync(["bash", "-n", join(ROOT, "scripts/release-local.sh")]).exitCode).toBe(0);
});

test("NOTARYCLOCK1 reports the only Apple submission, including refusal and timeout", () => {
	const stage = releaseStage('ditto -c -k --keepParent "$WORK/signed"', 'bounded 600 python3 "$SRC/scripts/devid_release.py" verify --qualified-archive');
	const receipt = releaseStage("receipt() {", 'if [ "$DRY_RUN" = 1 ]; then');
	const id = "93c3b1c0-65df-4ce1-ad55-565c39cb924b";
	function observe(status: string | null, vendorExit: number, script = stage) {
		const work = ownedTmp("notary-clock");
		try {
			const report = status === null ? "" : JSON.stringify({ id, status });
			const result = runFixture(["bash", "-c", `${stagePrelude}
NOTARY_PROFILE=fixture-profile; KEYCHAIN=fixture-keychain
SOURCE=fixture-source; BASE_TAG=v0.0.0; STARTED=100; TAG_PUSH_SECONDS=''; INSTALLED=0
printf '100\\n' >"$WORK/clock"
date() {
	read -r tick <"$WORK/clock"
	printf '%s\\n' "$((tick + 1))" >"$WORK/clock"
	printf '%s\\n' "$tick"
}
ditto() { :; }
bounded() {
	printf '%s\\n' "$*" >>"$WORK/calls"
	if [ "$3" = notarytool ] && [ "$4" = submit ]; then
		printf '%s' "$FIXTURE_VENDOR_REPORT"
		return "$FIXTURE_VENDOR_EXIT"
	fi
	[ "$3" = notarytool ] && [ "$4" = log ]
}
kitlib_tmp() { printf -v "$1" '%s' "$WORK"; }
mkdir -p "$DIST"; printf 'abc  fake.tar.gz\\n' >"$DIST/SHA256SUMS"
${script}
${receipt}
receipt dry-run
`, "notary-fixture", work.path], {
				cwd: work.path,
				env: { ...process.env, FIXTURE_VENDOR_REPORT: report, FIXTURE_VENDOR_EXIT: String(vendorExit) },
				floor_s: 15,
			});
			const calls = readFileSync(join(work.path, "calls"), "utf8").trimEnd().split("\n");
			expect(calls.filter(call => call.includes(" notarytool submit "))).toEqual([
				`2100 xcrun notarytool submit ${join(work.path, "notarize.zip")} --keychain-profile fixture-profile --keychain fixture-keychain --wait --timeout 30m --output-format json`,
			]);
			expect(calls.some(call => call.includes(" notarytool log "))).toBe(status === "Invalid");
			const stdout = new TextDecoder().decode(result.stdout);
			const line = stdout.split("\n").find(value => value.startsWith("== notary-roundtrip "));
			const outcome = line ? JSON.parse(line.slice("== notary-roundtrip ".length)) : null;
			const receiptPath = join(work.path, "release-local-v0.0.0-dry-run.json");
			expect(existsSync(receiptPath)).toBe(status === "Accepted");
			if (status === "Accepted") {
				const actual = JSON.parse(readFileSync(receiptPath, "utf8"));
				expect(actual.notarization_roundtrip_seconds).toBe(outcome?.elapsed_s);
				expect(actual.notarization_submission).toBe(id);
			}
			return { rc: result.rc, outcome, stdout };
		} finally {
			work.cleanup();
		}
	}
	for (const [status, vendorExit] of [["Accepted", 0], ["Invalid", 1], [null, 124]] as const) {
		const result = observe(status, vendorExit);
		expect(result.rc).toBe(status === "Accepted" ? 0 : 4);
		expect(result.outcome).toEqual({ submission: status === null ? null : id, status, rc: vendorExit, elapsed_s: 1 });
		expect(result.stdout).toContain("substep sign.notary-roundtrip took 1s start=100 end=101");
	}
	const plant = observe("Accepted", 0, stage.replace("substep sign.notary-roundtrip\n", ""));
	expect(plant.outcome?.elapsed_s).toBe(0);
	expect(plant.stdout).not.toContain("substep sign.notary-roundtrip took 1s");
}, fixtureDeadlineS(15) * 1_000);

test("release-local runs the bundled TTSR selftest after coverage, and its removal is RED", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	const gate = script.indexOf('stage rule-gate');
	const selftest = script.indexOf('ttsr-harness.ts" --selftest', gate);
	expect(gate).toBeGreaterThanOrEqual(0);
	expect(selftest).toBeGreaterThan(gate);
	expect(script.slice(gate, selftest)).toContain('ttsr-harness.ts" --gate-json');
	expect(script.slice(selftest)).toContain('die "ttsr-harness --selftest failed');

	// Planted negative: removing the selftest invocation must fail this contract.
	const mutant = script.replace(/\nbounded 600 bun "\$SRC\/scripts\/ttsr-harness\.ts" --selftest[^]*?say "rule selftest PASS"\n/, "\n");
	expect(mutant).not.toContain('ttsr-harness.ts" --selftest');
	expect(mutant.slice(gate)).not.toContain('die "ttsr-harness --selftest failed');
});

test("release gate refuses a kit rule with its fire fixture removed", () => {
	const work = realpathSync(ownedTmp("kitpost-gate", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const cases = join(ROOT, "cases", "cases.tsv");
	const mutated = join(work, "cases.tsv");
	try {
		cpSync(cases, mutated);
		const rows = readFileSync(mutated, "utf8").split("\n").map(row => row.endsWith("\r") ? row.slice(0, -1) : row);
		const target = "bash-pipe-exit\tfire\t";
		const index = rows.findIndex(row => row.startsWith(target));
		if (index < 0) throw new Error("KITPOST fixture is missing its fire row");
		rows.splice(index, 1);
		writeFileSync(mutated, rows.join("\n"));
		const run = (casesPath: string) => Bun.spawnSync(["bun", "scripts/ttsr-harness.ts", "--gate-json",
			"--rules", join(ROOT, "rules"), "--cases", casesPath], {
			// No HOME-derived OMP_SRC: rule-class.ts resolves the launcher's exact-version package itself
			// (beside the launcher, bun global, or the OMP_KIT_OMP_SRC_CACHE source cache under the scrub).
			cwd: ROOT, env: { ...process.env },
			stdout: "pipe", stderr: "pipe",
		});
		const control = run(cases);
		expect(control.exitCode, control.stderr.toString()).toBe(0);
		const negative = run(mutated);
		expect(negative.exitCode).not.toBe(0);
		expect(negative.stdout.toString() + negative.stderr.toString()).toContain("COVERAGE bash-pipe-exit");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
});

// RELFAILFAST1 (ompkit-fp72.120.16.104, Joshua J-2026-11-03-34): heavy admission is asked in preflight, in seconds,
// instead of waiting for packaged qualification work to time out. Stubs: gh (authenticated), omp-kit (admission),
// git (records the fetch and fails it, so a passing probe stops right after preflight's next step).
test.skipIf(process.platform !== "darwin")("RELFAILFAST1 preflight refuses at once when heavy work cannot be admitted", async () => {
	const work = realpathSync(ownedTmp("relfailfast", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin");
	mkdirSync(bin);
	const executable = hostPreflight(work);
	const stub = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
	stub("gh", "exit 0");
	stub("git", `echo called >> "${join(work, "git-called")}"; exit 1`);
	// Stub admission: 75 = heavy refuses under any observer (statfs below the 10 GiB floor); "sbh" = only the sbh
	// observer reports pressure, so the statfs-observed probe must admit (ompkit-fp72.120.16.155). Like `omp-kit heavy`,
	// the stub answers at once only with --no-wait; without it, it waits for admission (here: never).
	const attempt = async (admission: 0 | 75 | "sbh") => {
		stub("omp-kit", `printf '%s\\n' "$*" >> "${join(work, "kit-args")}"
case " $* " in *" --no-wait "*) ;; *) exec sleep 300 ;; esac
${admission === 75 ? "echo 'heavy: waiting: disk low: statfs 4 GiB free, floor 10 GiB' >&2; exit 75"
			: admission === "sbh" ? `[ "$OMP_KIT_DISK_OBSERVER" = statfs ] && exit 0; echo 'heavy: waiting: disk low: sbh check --need 10G reports pressure' >&2; exit 75`
			: "exit 0"}`);
		rmSync(join(work, "git-called"), { force: true });
		const started = Date.now();
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
		const result = await run(["bash", executable, "--dry-run", "--version", "9.9.9"], {
			deadline_s: fixtureDeadlineS(60), cwd: ROOT, env: { ...env, RELEASE_TEST_BIN: bin, TMPDIR: work },
		});
		return { rc: result.rc, err: new TextDecoder().decode(result.stderr), ms: Date.now() - started, gitCalled: existsSync(join(work, "git-called")) };
	};
	try {
		const held = await attempt(75);
		expect(held.rc, held.err).toBe(4);
		expect(held.err).toContain("heavy work cannot be admitted now");
		expect(held.err).toContain("disk low");
		expect(held.gitCalled).toBe(false);
		expect(readFileSync(join(work, "kit-args"), "utf8")).toContain("heavy --no-wait --label release-preflight -- true");
		// "In seconds": preflight's probe is `bounded 60 omp-kit heavy --no-wait`, so a probe that waited for admission
		// ends only at that 60 s deadline. The limit is the 10 s floor scaled for load (at most 40 s), always under it.
		expect(held.ms).toBeLessThan(fixtureDeadlineS(10) * 1_000);
		// Control: with admission available, preflight passes the probe and reaches its next step (the stubbed fetch).
		const admitted = await attempt(0);
		expect(admitted.rc, admitted.err).toBe(4);
		expect(admitted.err).toContain("git fetch origin main failed");
		expect(admitted.gitCalled).toBe(true);
		// Planted: sbh reports pressure while statfs is above the floor; qualification observes statfs, so admit.
		const sbhOnly = await attempt("sbh");
		expect(sbhOnly.rc, sbhOnly.err).toBe(4);
		expect(sbhOnly.err).not.toContain("heavy work cannot be admitted now");
		expect(sbhOnly.err).toContain("git fetch origin main failed");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
// Three release-local preflights run back to back (stubbed admission, git and gh); bun's 5 s default is too tight under load.
}, fixtureDeadlineS(60) * 1_000);

 // RELPENDINGLOOP1 (ompkit-1ra0d.183): a previous install's pending recovery receipt no longer refuses the
 // release outright. Preflight reuses the updater's own proof (`update --reconcile`, which re-verifies the
 // recorded postimage before clearing the receipt) and proceeds only on its RECONCILED verdict; an
 // unproven receipt keeps the RELPENDING1 refusal with no new refusal code. Same stubs as RELFAILFAST1; the
 // fixture HOME's default state root (XDG_STATE_HOME unset) is the one omp-kit update reads. The kit stub
 // emulates --reconcile: it clears the fixture pending file only when the postimages "verify" (no sentinel),
 // and refuses with the receipt intact when they do not (sentinel present). Never a real release: the stubbed
 // fetch fails.
 test.skipIf(process.platform !== "darwin")("RELPENDINGLOOP1 preflight reconciles a proven pending receipt, refuses an unproven one", async () => {
 	const work = realpathSync(ownedTmp("relpending", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
 	const bin = join(work, "bin");
 	const home = join(work, "home");
 	const prefix = join(work, "prefix");
 	const stateRoot = join(home, ".local/state/omp-kit");
 	const pending = join(stateRoot, "kit-update.pending.json");
 	const id = "4f2daa9e-2326-4d40-be66-6d9f65b1df5e";
 	mkdirSync(bin); mkdirSync(join(prefix, "bin"), { recursive: true }); mkdirSync(stateRoot, { recursive: true });
 	const executable = hostPreflight(work);
 	const stub = (path: string, body: string) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };
 	stub(join(bin, "gh"), "exit 0");
 	stub(join(bin, "omp-kit"), "exit 0");
 	stub(join(prefix, "bin/omp-kit"), `echo "called $*" >> "${join(work, "kit-called")}"
 if [ "$1" = "update" ] && [ "$2" = "--reconcile" ]; then
 	if [ -e "${join(work, "reconcile-refuse")}" ]; then
 		echo '{"ok":false,"data":{"overall":"FAIL","scope":"kit","action":"REFUSED","receipt_id":"'"$3"'"}}'
 		exit 1
 	fi
 	rm -f "${pending}"
 	echo '{"ok":true,"data":{"overall":"OK","scope":"kit","action":"RECONCILED","receipt_id":"'"$3"'","active_version":"0.2.88"}}'
 	exit 0
 fi
 exit 0`);
 	stub(join(bin, "git"), `echo called >> "${join(work, "git-called")}"; exit 1`);
 	const attempt = async () => {
 		rmSync(join(work, "git-called"), { force: true });
 		rmSync(join(work, "kit-called"), { force: true });
 		const env: Record<string, string> = {};
 		for (const [name, value] of Object.entries(process.env)) if (value !== undefined && name !== "XDG_STATE_HOME") env[name] = value;
 		const started = Date.now();
 		const result = await run(["bash", executable, "--version", "9.9.9"], {
 			deadline_s: fixtureDeadlineS(60), cwd: ROOT,
 			env: { ...env, HOME: home, RELEASE_TEST_BIN: bin, TMPDIR: work, OMP_KIT_INSTALL_PREFIX: prefix },
 		});
 		return { rc: result.rc, out: new TextDecoder().decode(result.stdout), err: new TextDecoder().decode(result.stderr),
 			ms: Date.now() - started, gitCalled: existsSync(join(work, "git-called")),
 			kitCalled: existsSync(join(work, "kit-called")) ? readFileSync(join(work, "kit-called"), "utf8") : "" };
 	};
 	const receipt = JSON.stringify({ scope: "kit", identitySha256: "0".repeat(64), kitVersion: "0.2.88", ompVersion: null, channel: null, id, state: "PENDING" });
 	try {
 		// Proven: the updater's proof verifies the postimage, so the release proceeds past the pending check.
 		writeFileSync(pending, receipt, { mode: 0o600 });
 		const proven = await attempt();
 		expect(proven.rc, proven.err).toBe(4);
 		expect(proven.out).toContain(`reconciled pending kit update receipt ${id}; its postimages verify`);
 		expect(proven.err).not.toContain("RELPENDING1");
 		expect(proven.kitCalled).toContain(`update --reconcile ${id} --yes --json`);
 		expect(existsSync(pending)).toBe(false);
 		expect(proven.err).toContain("git fetch origin main failed");
 		expect(proven.gitCalled).toBe(true);
 		expect(proven.out).not.toContain("stage source");
 		expect(proven.out).not.toContain("stage build");
 		// Planted: the proof does not verify, so the existing RELPENDING1 refusal fires and nothing is cleared.
 		writeFileSync(pending, receipt, { mode: 0o600 });
 		writeFileSync(join(work, "reconcile-refuse"), "refuse\n");
 		const held = await attempt();
 		expect(held.rc, held.err).toBe(4);
 		expect(held.err).toContain(`RELPENDING1: a previous kit update left pending recovery receipt ${id}`);
 		expect(held.err).toContain(`omp-kit update --reconcile ${id} --yes`);
 		expect(held.err).toContain("reconcile only a false PARTIAL whose postimages verify");
 		expect(held.out).not.toContain("stage source");
 		expect(held.out).not.toContain("stage build");
 		expect(held.gitCalled).toBe(false);
 		expect(held.kitCalled).toContain(`update --reconcile ${id} --yes --json`);
 		expect(readFileSync(pending, "utf8")).toBe(receipt);
 		expect(held.ms).toBeLessThan(fixtureDeadlineS(10) * 1_000);
 		// Planted: an unreadable receipt still refuses before any reconcile attempt, and says so.
 		rmSync(join(work, "reconcile-refuse"));
 		writeFileSync(pending, "{ truncated", { mode: 0o600 });
 		const unreadable = await attempt();
 		expect(unreadable.rc, unreadable.err).toBe(4);
 		expect(unreadable.err).toContain(`RELPENDING1: pending kit update receipt ${pending} is unreadable`);
 		expect(unreadable.err).toContain("omp-kit update --reconcile <id> --yes");
 		expect(unreadable.gitCalled).toBe(false);
 		expect(unreadable.kitCalled).not.toContain("--reconcile");
 		// Control: no pending receipt; preflight passes the check and reaches its next step (the stubbed fetch).
 		rmSync(pending);
 		const clear = await attempt();
 		expect(clear.rc, clear.err).toBe(4);
 		expect(clear.err).not.toContain("RELPENDING1");
 		expect(clear.err).toContain("git fetch origin main failed");
 		expect(clear.gitCalled).toBe(true);
 	} finally {
 		rmSync(work, { recursive: true, force: true });
 	}
 }, fixtureDeadlineS(60) * 1_000);

function initFixtureRepo(work: string, env: Record<string, string>): string {
	const repo = join(work, "repo");
	const result = runFixture(["git", "init", "-q", repo], { cwd: work, env, floor_s: 30 });
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return repo;
}
const qualification = releaseStage('require_main_verdict "$source_tree"\n', "substep source.spawn-smoke");

function expectSubstepTiming(output: string, name: string): void {
	const prefix = `== substep ${name}`;
	const start = output.split("\n").find(line => line.startsWith(`${prefix} start=`));
	const end = output.split("\n").find(line => line.startsWith(`${prefix} took `));
	expect(start, output).toBeDefined();
	expect(end, output).toBeDefined();
	const fields = end!.split(" ");
	const started = Number(fields[5]!.slice("start=".length));
	const ended = Number(fields[6]!.slice("end=".length));
	expect(Number.isInteger(started)).toBe(true);
	expect(Number.isInteger(ended)).toBe(true);
	expect(ended - started).toBe(Number(fields[4]!.slice(0, -1)));
	expect(start).toBe(`${prefix} start=${started}`);
}

test("release source archive reports its wall-clock interval around the exact commit export", async () => {
	const work = realpathSync(ownedTmp("release-export-timing", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = gitFixtureEnv(work);
	const repo = initFixtureRepo(work, env);
	writeFileSync(join(repo, "payload"), "committed release bytes\n");
	try {
		for (const args of [["add", "payload"], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
			"commit", "-qm", "fixture release"]]) {
			const result = runFixture(["git", "-C", repo, ...args], { cwd: repo, env, floor_s: 10 });
			expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		}
		const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK/repo"; SRC="$WORK/export"; SOURCE=HEAD
mkdir "$SRC"
${releaseStage("substep source.archive", 'bounded 30 sh "$ROOT/scripts/release-preflight.sh" export')}
`, "release-export-timing", work], { cwd: ROOT, env, floor_s: 10 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(readFileSync(join(work, "export/payload"), "utf8")).toBe("committed release bytes\n");
		expectSubstepTiming(new TextDecoder().decode(result.stdout), "source.archive");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEPREP1 refuses bad notes before package or signing work", () => {
	const f = releaseFixture("release-early-notes", "1.2.4");
	mkdirSync(join(f.repo, "src"));
	writeFileSync(join(f.repo, "src/feature.ts"), "export const feature = true;\n");
	writeFileSync(join(f.repo, ".gitattributes"), "package.json export-subst\n");
	writeFileSync(join(f.repo, ".bun-version"), `${Bun.version}\n`);
	writeFileSync(join(f.repo, "package.json"), '{"name":"fixture","version":"1.2.4","source_revision":"$Format:%H$"}\n');
	f.git(f.repo, "add", ".");
	f.git(f.repo, "commit", "-qm", "Fixture change missing release notes", "-m", "Bead: ompkit-earlynotes");
	const bad = f.git(f.repo, "rev-parse", "HEAD");
	const fragment = "changelog.d/earlynotes.md";
	writeFileSync(join(f.repo, fragment), "### Fixed\n\n- Include the covered fixture change.\n");
	f.git(f.repo, "add", fragment);
	f.git(f.repo, "commit", "-qm", "Cover the existing change");
	const good = f.git(f.repo, "rev-parse", "HEAD");
	function attempt(label: string, source: string) {
		const work = join(f.work, label);
		mkdirSync(work);
		const result = runFixture(["/bin/bash", "-c", `${stagePrelude}
ROOT=$2; SOURCE=$3; VERSION=1.2.4; BASE_TAG=v1.2.3
require_main_verdict() { [ "$1" = "$(git -C "$ROOT" rev-parse "$SOURCE^{tree}")" ]; }
${releaseStage("stage source\n", "substep source.spawn-smoke")}
printf 'PASSED_NOTES_BEFORE_SPAWN\\n'
`, "release-early-notes", work, f.repo, source], { cwd: f.repo, env: f.env, floor_s: 12 });
		const decode = new TextDecoder();
		return { code: result.rc, out: decode.decode(result.stdout), err: decode.decode(result.stderr), notes: join(work, "release-notes.md") };
	}
	const rejected = attempt("bad", bad);
	expect(rejected.code, rejected.out + rejected.err).toBe(4);
	expect(rejected.err).toContain(`has no changelog fragment: ${fragment}`);
	expect(rejected.out).not.toContain("PASSED_NOTES_BEFORE_SPAWN");
	expect(existsSync(rejected.notes)).toBe(false);
	const accepted = attempt("good", good);
	expect(accepted.code, accepted.err).toBe(0);
	expect(accepted.out).toContain("PASSED_NOTES_BEFORE_SPAWN");
	expect(readFileSync(accepted.notes, "utf8")).toContain("- Include the covered fixture change.");
}, fixtureDeadlineS(20) * 1_000);

test("release signing preflight reports its wall-clock interval without exposing keychain inputs", async () => {
	const work = realpathSync(ownedTmp("release-signing-timing", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin");
	mkdirSync(bin);
	const sha = "A".repeat(40);
	const stub = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755);
	};
	stub("python3", "exit 0");
	stub("openssl", "exit 0");
	stub("xcrun", "printf '{}\\n'");
	stub("security", `case "$1" in
find-identity) printf '1) ${sha} "Fixture Authority"\\n' ;;
find-certificate) printf 'SHA-1 hash: ${sha}\\n-----BEGIN CERTIFICATE-----\\nfixture\\n-----END CERTIFICATE-----\\n' ;;
*) exit 2 ;;
esac`);
	writeFileSync(join(work, "keychain"), "");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK"; KEYCHAIN="$WORK/keychain"; KEYCHAIN_PASSWORD="$WORK/private-password-input"
AUTHORITY="Fixture Authority"; NOTARY_PROFILE=fixture; OMP_KIT_DEVID_SHA1=${sha}
${releaseStage("substep verdict.signing-preflight", "# -------------------------------------------------------------------------------------------------- 2. build")}
`, "release-signing-timing", work], {
			cwd: ROOT, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` }, floor_s: 10,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const stdout = new TextDecoder().decode(result.stdout);
		expectSubstepTiming(stdout, "verdict.signing-preflight");
		expect(stdout + new TextDecoder().decode(result.stderr)).not.toContain("private-password-input");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);
const packageTargets = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
const unsignedBuild = releaseStage("stage build\n", 'for platform in "${SHIP[@]}"; do\n\tpython3 -I');
const packageAdmission = releaseStage("substep source.spawn-smoke", "substep verdict.signing-preflight");
const releaseCleanup = releaseStage("cleanup() {", "kitlib_tmp_atexit cleanup");
const buildFixtureScript = `${stagePrelude}
ROOT=$2; SRC="$WORK/src"
export WORK ROOT
SHIP=(${packageTargets.join(" ")})
PACKAGE_PENDING=0
CHILD=''
UNLOCKED=0
${releaseCleanup}
trap cleanup EXIT
trap 'exit 143' TERM
${packageAdmission}
${unsignedBuild}
printf 'PACKAGES_JOINED\\n'
`;

function packageFanoutFixture(mode: "overlap" | "refusal" | "cancel" | "disk") {
	const tmp = ownedTmp("release-pack-fanout", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") });
	const work = realpathSync(tmp.path);
	for (const dir of ["bin", "ready", "terminated", "src/scripts", "tmp"]) mkdirSync(join(work, dir), { recursive: true });
	writeFileSync(join(work, "bin/bun"), `#!/bin/sh
[ "$*" != "$WORK/src/scripts/spawn-smoke.ts" ] || exit 0
[ "$*" = "run --no-env-file --config=/dev/null $ROOT/src/cli.ts disk-admit --bytes 3221225472 --path $WORK" ] || exit 12
[ "$PACK_MODE" != disk ] || exit 10
`, { mode: 0o755 });
	writeFileSync(join(work, "src/scripts/package-release.sh"), `#!/bin/sh
set -eu
[ "$1" = --version ] && [ "$3" = --platform ] && [ "$5" = --out ]
target=$4; out=$6
trap 'printf "TERM\\n" >"$WORK/terminated/$target"; exit 143' TERM
printf '%s\\n' "$$" >"$WORK/ready/$target"
i=0
while ! [ -s "$WORK/ready/darwin-arm64-none" ] || ! [ -s "$WORK/ready/linux-arm64-gnu" ] || ! [ -s "$WORK/ready/linux-x64-gnu" ]; do
	i=$((i + 1)); [ "$i" -lt 100 ] || { echo 'package peers never reached the overlap barrier' >&2; exit 8; }
	sleep .02
done
[ "$TMPDIR" = "$WORK/tmp/$target" ]
if [ "$PACK_MODE" = refusal ] && [ "$target" = darwin-arm64-none ]; then
	echo "fixture refused $target" >&2; exit 9
fi
if [ "$PACK_MODE" != overlap ]; then
	i=0
	while [ "$i" -lt 100 ]; do i=$((i + 1)); sleep .02; done
	exit 10
fi
filename="omp-kit-v$2-$target.tar.gz"
printf 'unsigned %s %s\\n' "$2" "$target" >"$out/$filename"
sha=$(shasum -a 256 "$out/$filename"); sha=\${sha%% *}
printf '{"filename":"%s","sha256":"%s"}\\n' "$filename" "$sha"
`);
	const env = { ...process.env, PATH: `${join(work, "bin")}:${process.env.PATH ?? ""}`, PACK_MODE: mode };
	return { tmp, work, native: ["/bin/bash", "-c", buildFixtureScript, "release-pack", work, ROOT], env };
}

test("RELPACKFANOUT1-overlap starts every platform before the join and writes one ordered index", async () => {
	const { tmp, work, native, env } = packageFanoutFixture("overlap");
	try {
		const result = await runFixtureAsync(native, { cwd: work, env, floor_s: 10 });
		const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(0);
		const assets: Record<string, { filename: string; sha256: string }> = {};
		for (const platform of packageTargets) {
			const filename = `omp-kit-v0.0.0-${platform}.tar.gz`;
			const bytes = `unsigned 0.0.0 ${platform}\n`;
			expect(readFileSync(join(work, "build", platform, filename), "utf8")).toBe(bytes);
			assets[platform] = { filename, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
		}
		expect(readFileSync(join(work, "unsigned/release-index.json"), "utf8")).toBe(
			JSON.stringify({ assets, schema_version: 1, source_tag: "v0.0.0", version: "0.0.0" }) + "\n");
		expect(stdout.split("\n").filter(line => line.startsWith("== built ")).map(line => line.split(" ")[2])).toEqual(packageTargets);
		expect(stdout).toContain("PACKAGES_JOINED");
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS(20) * 1_000);

test("RELPACKFANOUT1-refusal refuses a failed target and drains owned workers on TERM", async () => {
	for (const mode of ["refusal", "cancel", "disk"] as const) {
		const { tmp, work, native, env } = packageFanoutFixture(mode);
		try {
			const argv = mode !== "cancel" ? native : ["/bin/bash", "-c", `
"$@" &
publisher=$!
i=0
while ! [ -s "$5/ready/darwin-arm64-none" ] || ! [ -s "$5/ready/linux-arm64-gnu" ] || ! [ -s "$5/ready/linux-x64-gnu" ]; do
	i=$((i + 1)); if [ "$i" -ge 100 ]; then wait "$publisher"; exit 8; fi
	sleep .02
done
kill -TERM "$publisher"
wait "$publisher"
`, "release-pack-cancel", ...native];
			const result = await runFixtureAsync(argv, { cwd: work, env, floor_s: 10 });
			const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
			expect(result.rc, `${mode}: ${stderr}`).toBe(mode === "cancel" ? 143 : 4);
			if (mode === "refusal") {
				expect(stderr).toContain("fixture refused darwin-arm64-none");
				expect(stderr).toContain("package-release failed for darwin-arm64-none (rc=9)");
			}
			expect(stdout).not.toContain("PACKAGES_JOINED");
			expect(existsSync(join(work, "unsigned/release-index.json"))).toBe(false);
			if (mode === "disk") {
				expect(stderr).toContain("disk admission refused for unsigned packages");
				expect(readdirSync(join(work, "ready"))).toEqual([]);
				continue;
			}
			for (const platform of packageTargets) {
				const pid = Number(readFileSync(join(work, "ready", platform), "utf8"));
				expect(pid).toBeGreaterThan(1);
				expect(() => process.kill(pid, 0)).toThrow("ESRCH");
				if (mode === "cancel" || platform !== packageTargets[0])
					expect(readFileSync(join(work, "terminated", platform), "utf8")).toBe("TERM\n");
			}
		} finally { tmp.cleanup(); }
	}
}, fixtureDeadlineS(25) * 1_000);

for (const verdict of ["PASS", "flakes", "MISS", "FAIL", "RUNTIME_MISMATCH", "rc0-not-pass"] as const) {
	test(`release qualification ${verdict} reads the exact-source main verdict without starting a suite`, async () => {
		const work = realpathSync(ownedTmp("release-verdict-read", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		const env = gitFixtureEnv(work);
		const repo = initFixtureRepo(work, env);
		const scriptDir = join(repo, "scripts"), judge = join(work, "export"), bin = join(work, "bin");
		for (const dir of [scriptDir, join(judge, "scripts"), bin]) mkdirSync(dir, { recursive: true });
		cpSync(join(ROOT, "scripts/release-preflight.sh"), join(scriptDir, "release-preflight.sh"));
		writeFileSync(join(judge, "scripts/fixed-env.sh"), ":\n");
		writeFileSync(join(scriptDir, "release-verdict.sh"), 'printf "suite started\\n" >"$RELEASE_TEST_WORK/producer"\nexit 4\n');
		const mismatch = "RUNTIME_MISMATCH stored env-aaaa current env-bbbb (stored PASS)";
		writeFileSync(join(bin, "python3"), `#!/bin/sh
case "$1" in -B) shift 2 ;; esac
printf '%s\\n' "$*" >>"$RELEASE_TEST_WORK/reads"
if [ "$2" = flakes ]; then
  [ "$RELEASE_TEST_VERDICT" != flakes ] || printf 'tests/cli/once_test.py\\n'
  exit 0
fi
case "$RELEASE_TEST_VERDICT" in
  PASS|flakes) echo PASS ;;
  rc0-not-pass) echo MISS ;;
  RUNTIME_MISMATCH) echo ${JSON.stringify(mismatch)}; exit 1 ;;
  *) echo "$RELEASE_TEST_VERDICT"; exit 1 ;;
esac
`);
		chmodSync(join(bin, "python3"), 0o755);
		try {
			const source = "0123456789012345678901234567890123456789";
			const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK/repo"; SRC="$WORK/export"; SOURCE=${source}; source_tree=exact-tree
${qualification}
substep ''`, "release-verdict-test", work], {
				cwd: ROOT, env: { ...env, PATH: `${bin}:${env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_VERDICT: verdict }, floor_s: 10,
			});
			const stdout = new TextDecoder().decode(result.stdout);
			const stderr = new TextDecoder().decode(result.stderr);
			expect(existsSync(join(work, "producer")), stderr).toBe(false);
			const reads = readFileSync(join(work, "reads"), "utf8").trim().split("\n");
			const pass = verdict === "PASS" || verdict === "flakes";
			expect(result.rc, stderr).toBe(pass ? 0 : 4);
			expect(reads.map(line => line.split(" ")[1])).toEqual(pass ? ["require-pass", "flakes"] : ["require-pass"]);
			for (const read of reads) {
				expect(read).toContain(`--repo ${repo} --tree exact-tree --role main`);
				expect(read).toContain(`--judge-root ${judge} --suite-root ${judge}`);
			}
			if (pass) {
				expect(stdout).toContain("full-suite verdict exact-tree: PASS (main role)");
				expectSubstepTiming(stdout, "verdict.readback");
			} else {
				expect(stderr).toContain(`NOT_QUALIFIED: source ${source}`);
				expect(stderr).toContain(verdict === "RUNTIME_MISMATCH" ? mismatch : verdict === "rc0-not-pass" ? "MISS" : verdict);
			}
			if (verdict === "flakes") expect(stdout).toContain("== full-suite flake: tests/cli/once_test.py (passed on single rerun)");
			else expect(stdout).not.toContain("full-suite flake:");
		} finally { rmSync(work, { recursive: true, force: true }); }
	}, fixtureDeadlineS(30) * 1_000);
}

for (const failure of ["none", "http", "bytes"] as const) {
	test(`public release downloads ${failure === "none" ? "overlap without rejecting valid bytes" : "refuse " + failure + " failures"}`, async () => {
		const work = realpathSync(ownedTmp("release-download", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		const dist = join(work, "dist");
		const bin = join(work, "bin");
		mkdirSync(dist); mkdirSync(bin);
		const names = ["release-index.json", ...["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"].map(platform => `omp-kit-v0.0.0-${platform}.tar.gz`)];
		const payloads = new Map(names.map(name => [name, `published bytes for ${name}\n`]));
		payloads.set("SHA256SUMS", names.map(name => `${new Bun.CryptoHasher("sha256").update(payloads.get(name)!).digest("hex")}  ${name}\n`).join(""));
		for (const [name, bytes] of payloads) writeFileSync(join(dist, name), bytes);
		const broken = names[2]!;
		const archives = new Set<string>();
		const { promise: allArchivesStarted, resolve: releaseDownloads } = Promise.withResolvers<void>();
		const server = Bun.serve({
			hostname: "127.0.0.1", port: Number(process.env.KIT_TEST_LOOPBACK_PORT ?? 0),
			async fetch(request) {
				const name = new URL(request.url).pathname.split("/").at(-1)!;
				if (name.endsWith(".tar.gz")) {
					archives.add(name);
					if (archives.size === 3) releaseDownloads();
					// A serial implementation cannot pass this control. No timing assertion
					// or arbitrary sleep: all three archive requests must coexist.
					if (failure === "none") await allArchivesStarted;
				}
				if (failure === "http" && name === broken) return new Response("missing", { status: 404 });
				return new Response(failure === "bytes" && name === broken ? "tampered" : payloads.get(name));
			},
		});
		const curl = Bun.which("curl");
		if (!curl) throw new Error("curl is required for the release download contract");
		writeFileSync(join(bin, "curl"), `#!/bin/bash
args=()
for arg do
	case "$arg" in
		https://github.com/*) args+=("$RELEASE_TEST_URL/\${arg#https://github.com/}") ;;
		*) args+=("$arg") ;;
	esac
done
exec ${JSON.stringify(curl)} "\${args[@]}"
`);
		chmodSync(join(bin, "curl"), 0o755);
		try {
			const result = await runFixtureAsync(["bash", "-c", stagePrelude + downloadStage, "release-download-test", work], {
				cwd: ROOT, env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_URL: server.url.origin }, floor_s: 10,
			});
			const stdout = new TextDecoder().decode(result.stdout);
			const stderr = new TextDecoder().decode(result.stderr);
			if (failure === "none") {
				expect(result.rc, stderr).toBe(0);
				expect(archives.size).toBe(3);
				for (const [name, bytes] of payloads) expect(readFileSync(join(work, "public", name), "utf8"), name).toBe(bytes);
				for (const name of payloads.keys()) expect(stdout).toContain(`public download ${name} took `);
			} else {
				expect(result.rc, stderr).toBe(4);
				expect(stderr).toContain(failure === "http" ? `public download of ${broken} failed (curl 22)` : `public ${broken} differs from the locally signed bytes`);
			}
		} finally {
			releaseDownloads();
			server.stop(true);
			rmSync(work, { recursive: true, force: true });
		}
	}, fixtureDeadlineS(20) * 1_000);
}

for (const mode of ["advisory-pending", "advisory-cancelled", "publisher-failed", "publisher-missing", "foreign-source"]) {
	test(`attestation completion waits only for the correct publisher: ${mode}`, async () => {
		const work = realpathSync(ownedTmp("release-poll", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		const bin = join(work, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$*" in
	"workflow run release.yml --repo fixture/release --ref v0.0.0 -f version=0.0.0 -f mode=local-attest -f base_tag=v0.0.1") exit 0 ;;
	"run list "*) echo 123 ;;
	*"--log-failed"*) echo "runner failed" ;;
	*"--job 321 --log"*) echo "PUBLISHED draft=false" ;;
	"run view "*)
		if [ ! -f "$RELEASE_TEST_WORK/polled" ]; then
			touch "$RELEASE_TEST_WORK/polled"
			job_status=in_progress; job_conclusion=''; run_status=in_progress; run_conclusion=''
		else
			job_status=completed; job_conclusion=success; run_status=completed; run_conclusion=cancelled
			case "$RELEASE_TEST_MODE" in
				advisory-pending) run_status=in_progress; run_conclusion='' ;;
				publisher-failed) job_conclusion=failure; run_status=in_progress; run_conclusion='' ;;
				publisher-missing) run_conclusion=success ;;
			esac
		fi
		name=attest-local; head="$RELEASE_TEST_SOURCE"
		case "$RELEASE_TEST_MODE:$job_status" in
			publisher-missing:completed) name=dispatch-long ;;
			foreign-source:completed) head=foreign ;;
		esac
		printf '{"headBranch":"v0.0.0","headSha":"%s","status":"%s","conclusion":"%s","jobs":[{"name":"%s","databaseId":321,"status":"%s","conclusion":"%s"}]}\\n' "$head" "$run_status" "$run_conclusion" "$name" "$job_status" "$job_conclusion" ;;
	*) exit 99 ;;
esac
`);
		writeFileSync(join(bin, "sleep"), '#!/bin/sh\nprintf "%s\\n" "$1" >>"$RELEASE_TEST_WORK/sleeps"\n');
		chmodSync(join(bin, "gh"), 0o755); chmodSync(join(bin, "sleep"), 0o755);
		try {
			const source = "a".repeat(40);
			const result = await runFixtureAsync(["bash", "-c", stagePrelude + "BASE_TAG=v0.0.1\nSOURCE=$RELEASE_TEST_SOURCE\n" + attestStage, "release-poll-test", work], {
				cwd: ROOT, env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_MODE: mode, RELEASE_TEST_SOURCE: source }, floor_s: 10,
			});
			const stderr = new TextDecoder().decode(result.stderr);
			expect(readFileSync(join(work, "sleeps"), "utf8")).toBe("3\n");
			expect(result.rc, stderr).toBe(mode.startsWith("advisory-") ? 0 : 4);
			if (mode === "publisher-failed") expect(stderr).toContain("attest-local run 123 ended: completed failure");
			if (mode === "publisher-missing") expect(stderr).toContain("without an authoritative attest-local job");
			if (mode === "foreign-source") expect(stderr).toContain("wrong publication source");
			if (mode.startsWith("advisory-")) expect(new TextDecoder().decode(result.stdout)).toContain("PUBLISHED draft=false");
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}, fixtureDeadlineS(20) * 1_000);
}

test("local-attest rejects an unbound published base before GitHub access", () => {
	const preflight = release.jobs["attest-local"]!.steps!.find(step => step.name?.startsWith("Require the tag ref"))!.run!;
	const command = 'gh() { printf "unexpected GitHub access\\n"; return 99; }\n' + preflight;
	const result = runFixture(["bash", "-c", command], { cwd: ROOT, env: { ...process.env,
		VERSION: "0.2.162", GITHUB_REF: "refs/tags/v0.2.162", BASE_TAG: "" }, floor_s: 10 });
	const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
	expect(result.rc, output).toBe(4);
	expect(output).toContain("allocated base_tag");
	expect(output).not.toContain("unexpected GitHub access");
});

// CHANGELOGCATCHUP1 (ompkit-fp72.120.16.231): releases cut without a promote get their notes back one tag at a time,
// from each tag's own bytes, and a refused install no longer skips the next-version advance.
function catchUpRepo(label: string) {
	const work = realpathSync(ownedTmp(label, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = { ...gitFixtureEnv(work), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", AGENT_NAME: "ReleaseFixture" };
	const repo = join(work, "repo");
	const git = (cwd: string, args: string[], extra: Record<string, string> = {}) => {
		const result = runFixture(["git", "-C", cwd, ...args], { cwd, env: { ...env, ...extra }, floor_s: 30 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	};
	return { work, env, repo, git };
}
const catchUpPackage = (version: string) => `{\n  "name": "fixture",\n  "version": "${version}",\n  "omp": {\n    "version": "${version}"\n  }\n}\n`;

test("CHANGELOGCATCHUP1 catch-up gives each tag its own section, holding exactly its own fragments at cut-time bytes", () => {
	const { work, env, repo, git } = catchUpRepo("catchup-sections");
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	const fragment = (name: string, text: string) => writeFileSync(join(repo, "changelog.d", name), text);
	// Each release is a commit on main with its own committer date; release-local pushes lightweight tags.
	const release = (version: string, date: string) => {
		writeFileSync(join(repo, "package.json"), catchUpPackage(version));
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-qm", `release ${version}`], { GIT_COMMITTER_DATE: `${date}T12:00:00Z`, GIT_AUTHOR_DATE: `${date}T12:00:00Z` });
		git(repo, ["tag", `v${version}`]);
	};
	try {
		git(work, ["init", "-q", "-b", "main", repo]);
		writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n\n### Changed\n\n- Base release.\n");
		release("1.0.0", "2026-01-01");
		fragment("a.md", "- A one.\n");
		fragment("gone.md", "- Shipped in 1.0.1, then deleted.\n");
		release("1.0.1", "2026-01-02");
		fragment("a.md", "- A one.\n- A two, appended for 1.0.2.\n");
		fragment("b.md", "### Fixed\n\n- B one.\n  - B detail.\n");
		rmSync(join(repo, "changelog.d/gone.md"));
		release("1.0.2", "2026-01-03");
		fragment("c.md", "### Removed\n\n- C one.\n");
		release("1.0.3", "2026-01-05");
		// After the last cut: an edit to a shipped fragment and a new fragment are committed; a peer's edit is not.
		fragment("a.md", "- A one, edited after its cut.\n- A two, appended for 1.0.2.\n");
		// Planted (fp72.120.16.214, 46804c8e7f): a continuation line of an entry shipped in 1.0.2, rewritten in place.
		fragment("b.md", "### Fixed\n\n- B one.\n  - B detail, rewritten after the 1.0.3 cut.\n");
		fragment("later.md", "- Landed after 1.0.3.\n");
		git(repo, ["add", "-A"]); git(repo, ["commit", "-qm", "later work"]);
		const peerC = "### Removed\n\n- C one, a peer's uncommitted edit.\n";
		fragment("c.md", peerC);
		fragment("peer.md", "- A peer's untracked fragment.\n");
		const head = git(repo, ["rev-parse", "HEAD"]);
		const out = join(work, "out");
		mkdirSync(out);
		const catchUp = (...args: string[]) => runFixture(["sh", join(ROOT, "scripts/release-notes.sh"), "catch-up", ...args], { cwd: repo, env, floor_s: 60 });
		const result = catchUp("--base-tag", "v1.0.0", "--through-tag", "v1.0.3", "--next-version", "1.0.4", "--output", out);
		const stdout = new TextDecoder().decode(result.stdout);
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const changelog = readFileSync(join(out, "CHANGELOG.md"), "utf8");
		expect(changelog).toBe(`# Changelog

## [Unreleased]

## [1.0.3] - 2026-01-05

### Removed

- C one.

## [1.0.2] - 2026-01-03

### Changed

- A two, appended for 1.0.2.

### Fixed

- B one.
  - B detail.

## [1.0.1] - 2026-01-02

### Changed

- A one.
- Shipped in 1.0.1, then deleted.

## [1.0.0] - 2026-01-01

### Changed

- Base release.
`);
		// Fully released head fragments are listed for deletion; a fragment with an entry edited after its cut, or
		// added after the last tag, or with a line rewritten after its cut, keeps them for the next release.
		expect(readFileSync(join(out, "delete.txt"), "utf8")).toBe("changelog.d/c.md\n");
		expect(readFileSync(join(out, "keep.txt"), "utf8")).toBe("changelog.d/a.md\t1 unreleased entry\nchangelog.d/b.md\t1 unreleased entry\nchangelog.d/later.md\t1 unreleased entry\n");
		expect(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).version).toBe("1.0.4");
		expect(stdout).toContain("CATCHUP version=1.0.2 date=2026-01-03");
		expect(stdout).toContain("fragments=2 new_fragments=1 extended_fragments=1 entries=2");
		expect(stdout).toContain(`CATCHUP_TOTAL head=${head} versions=3 sections=3 entries=5 folded_fragments=4 folded_absent_at_head=1 delete=1 keep=3 package_version=1.0.3->1.0.4`);
		// Only git objects were read and nothing in the checkout changed.
		expect(readFileSync(join(repo, "changelog.d/c.md"), "utf8")).toBe(peerC);
		expect(readFileSync(join(repo, "CHANGELOG.md"), "utf8")).toContain("## [Unreleased]\n\n## [1.0.0]");
		expect(git(repo, ["status", "--porcelain"])).toBe("M changelog.d/c.md\n?? changelog.d/peer.md");
		// A report-only run writes nothing; a second run never overwrites the first output.
		expect(catchUp("--base-tag", "v1.0.0", "--through-tag", "v1.0.3").rc).toBe(0);
		expect(catchUp("--base-tag", "v1.0.0", "--through-tag", "v1.0.3", "--output", out).rc).not.toBe(0);
		// Planted: a base that is not the CHANGELOG's newest section would re-promote released notes; refused.
		const rebase = catchUp("--base-tag", "v1.0.1", "--through-tag", "v1.0.3");
		expect(rebase.rc).not.toBe(0);
		expect(new TextDecoder().decode(rebase.stderr)).toContain("must end at ## [1.0.1] (its newest released section is 1.0.0)");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(90) * 1_000);

for (const scenario of ["advance-ok", "advance-failed", "install-partial"] as const) {
	test(`verified release ${scenario} keeps install and guarded hosted-main advance independent`, () => {
		const f = releaseFixture(`nextver-${scenario}`, "1.2.4");
		const { work, repo } = f;
		const source = originMain(f);
		f.git(repo, "tag", "v1.2.4", source);
		f.git(repo, "push", "-q", "origin", "v1.2.4");
		writeFileSync(join(repo, "changelog.d/later.md"), "### Added\n\n- Landed after the tag.\n");
		publishEvidence(f);
		const prefix = join(work, "kit"), installMark = join(work, "installed");
		const trace = join(work, "hooks-ran");
		// The cutter is the module under test: plant-parent.sh points RELEASE_LOCAL_MODULE at the parent's script.
		for (const name of ["pysafe.py", "kitlib_io.py"])
			cpSync(join(ROOT, "scripts", name), join(repo, "scripts", name));
		cpSync(process.env.RELEASE_LOCAL_MODULE ?? join(ROOT, "scripts", "release-local.sh"), join(repo, "scripts", "release-local.sh"));
		// Bootstrap a fixture pre-commit hook in every fresh clone, then let real Git run it for the real stock
		// metadata commit. The advance is published by land (NEXTVERAUTO1), so no clone pushes and the pre-push
		// installer has nothing to install. No hooks are copied from the caller.
		const hookFile = join(work, "pre-commit");
		writeFileSync(hookFile, `#!/bin/sh\ngit rev-parse HEAD >>${JSON.stringify(trace)}\n`);
		chmodSync(hookFile, 0o755);
		writeFileSync(join(repo, "scripts/install-commit-msg-bead.sh"), `#!/bin/sh\ncp -p ${JSON.stringify(hookFile)} "$1/.git/hooks/pre-commit"\n`);
		writeFileSync(join(repo, "scripts/install-pre-push-gate.sh"), "#!/bin/sh\nexit 0\n");
		// The land stub publishes like land does, but only once the install has started: the advance must neither
		// wait for the install to finish nor block it. advance-failed refuses once; the release must still install.
		const landStub = join(work, "land-stub");
		writeFileSync(landStub, `#!/bin/sh
[ "$1" = --exact-parent ] && [ "$3" = --apply ] && [ "$4" = --yes ] || exit 97
for _ in $(seq ${Math.ceil(fixtureDeadlineS(5) * 10)}); do
  if [ -f ${JSON.stringify(installMark)} ]; then
    echo push >>${JSON.stringify(trace)}
${scenario === "advance-failed" ? "    echo 'LAND_PUBLICATION_REFUSED: fixture refusal' >&2\n    exit 1" : '    git push -q origin "$2:refs/heads/main"\n    exit $?'}
  fi
  sleep 0.1
done
echo "advance deadlocked with install" >&2
exit 9
`);
		chmodSync(landStub, 0o755);
		f.git(repo, "add", "changelog.d/later.md", "scripts/install-commit-msg-bead.sh", "scripts/install-pre-push-gate.sh");
		f.git(repo, "commit", "-qm", "land fixture hook providers after the tagged source");
		f.git(repo, "push", "-q", "origin", "main");
		const before = originMain(f);
		mkdirSync(join(prefix, "bin"), { recursive: true });
		writeFileSync(join(prefix, "bin/omp-kit"), `#!/bin/sh
case "$1" in
update)
  [ "$(git -C ${JSON.stringify(f.origin)} rev-parse main)" = ${before} ] || exit 7
  [ "$5" = 1.2.4 ] || exit 8
  : >${JSON.stringify(installMark)}
  ${scenario === "install-partial"
		? `echo '{"ok":false,"data":{"action":"PARTIAL","overall":"FAIL"},"errors":[{"code":"PENDING_RECOVERY"}]}'; exit 1`
		: `echo '{"ok":true,"data":{"action":"UPDATED","active_version":"1.2.4"}}'`} ;;
apply) echo '{"ok":true}' ;;
--version) echo 'omp-kit 1.2.4' ;;
*) exit 99 ;;
esac
`);
		chmodSync(join(prefix, "bin/omp-kit"), 0o755);
		const align = join(prefix, "releases/1.2.4/skills/fleet-restart/scripts");
		mkdirSync(align, { recursive: true });
		writeFileSync(join(align, "fleet_restart.py"), `print('{"ok":true,"version":"1.2.4","stale":[],"links":[{"ok":true}]}')\n`);
		const fixture = join(work, "verified.sh");
		writeFileSync(fixture, `set -euo pipefail
if [ "\${1:-}" = --advance-only ]; then exec /bin/bash "$FIXTURE_CUTTER" "$@"; fi
${releaseStage("ADVANCE_PENDING=0\n", "\nDRY_RUN=0")}
ROOT=$1; WORK=$2; STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; CHILD=''
. "$ROOT/scripts/kitlib-tmp.sh"
${helperScript}
receipt() { printf 'fixture receipt: %s\\n' "$1"; }
VERSION=1.2.4; SOURCE=${source}; INSTALL=1; INSTALLED=0; INSTALL_PREFIX=${JSON.stringify(prefix)}
URL=fixture; RUN_ID=fixture
PUB="$WORK/public"; mkdir "$PUB"; DARWIN="omp-kit-v$VERSION-darwin-arm64-none.tar.gz"; : >"$PUB/release-index.json"; : >"$PUB/$DARWIN"
${releaseStage("RELEASED_AT=$(date +%s)\n", '\nelse receipt released "$URL" "$RUN_ID"; fi')}
else receipt released "$URL" "$RUN_ID"; fi
`);
		const result = runFixture(["bash", fixture, repo, work], { cwd: repo, env: { ...f.env, TMPDIR: work,
			AGENT_NAME: "ReleaseFixture", RELEASE_LAND_CMD: landStub, RELEASE_RESERVE_CMD: "true", RELEASE_RELEASE_CMD: "true", FIXTURE_CUTTER: join(repo, "scripts/release-local.sh") }, floor_s: 60 });
		const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stdout + stderr).toBe(scenario === "install-partial" ? 4 : 0);
		expect(existsSync(installMark)).toBe(true);
		expect(f.git(repo, "rev-parse", "HEAD")).toBe(before);
		if (scenario === "install-partial") {
			expect(stderr).toContain("install update failed (rc 1)");
			const remedy = /not installed \(refusal above\); install it with: (\S+) update --apply --yes --version 1\.2\.4 --index (\/\S+) --archive (\/\S+)$/m.exec(stderr);
			expect(remedy?.[1]).toBe(`${prefix}/bin/omp-kit`);
			for (const asset of [remedy![2]!, remedy![3]!]) expect(existsSync(asset)).toBe(true);
			expect(stdout).not.toContain("fixture receipt: installed");
		} else {
			expect(stdout).toContain("installed 1.2.4; every profile link aligned");
			expect(stdout).toContain("fixture receipt: installed");
		}
		const pkg = JSON.parse(showMain(f, "package.json"));
		const receiptPath = /ADVANCE_RECEIPT: (\S+)/.exec(stderr)?.[1];
		expect(receiptPath, stderr).toBeDefined();
		const receipt = JSON.parse(readFileSync(receiptPath!, "utf8"));
		if (scenario === "advance-failed") {
			// Land refuses once: the advance is reported as its own failure (exit 5, never retried), install is untouched.
			expect(stderr).toContain("ADVANCE_FAILED: v1.2.4 (rc 5)");
			expect(stderr).toContain("NEXT_VERSION_LAND_REFUSED");
			expect(stderr).not.toContain("advance deadlocked with install");
			expect(originMain(f)).toBe(before);
			expect([pkg.version, pkg.omp.version]).toEqual(["1.2.4", "1.2.4"]);
			expect(readFileSync(trace, "utf8")).toBe(`${before}\npush\n`);
			expect(receipt).toMatchObject({ phase: "advance", version: "1.2.4", advanced: false, advance_rc: 5, next_version: null, advance_sha: null, failure_code: "NEXT_VERSION_LAND_REFUSED", installed: true });
		} else {
			expect(stderr).toContain("ADVANCE_OK: v1.2.4");
			expect(readFileSync(trace, "utf8")).toBe(`${before}\npush\n`);
			expect(f.git(f.origin, "rev-parse", "main^")).toBe(before);
			expect([pkg.version, pkg.omp.version]).toEqual(["1.2.5", "1.2.5"]);
			expect(showMain(f, "CHANGELOG.md")).toContain("## [1.2.4] - ");
			expect(showMain(f, "CHANGELOG.md")).toContain("- Shipped in the tagged source.");
			expect(f.git(f.origin, "ls-tree", "-r", "--name-only", "main", "--", "changelog.d")).toBe("changelog.d/later.md");
			// NEXTVER1: the publish receipt carries the advance as read back from hosted main, so it never rests on exit status alone.
			expect(receipt).toMatchObject({ phase: "advance", version: "1.2.4", source_sha: source, advanced: true, advance_rc: 0, next_version: "1.2.5", advance_sha: originMain(f), failure_code: null, installed: scenario !== "install-partial" });
		}
	}, fixtureDeadlineS(90) * 1_000);
}

// ADVANCEREF1 (ompkit-fp72.120.16.235): the next-version advance promotes the fragments' SOURCE bytes. A fragment changed
// after the cut keeps only what it gained (v0.2.90: 774u.50.1 rewritten in b55c98c0dc), and an unchanged one is deleted.
test("ADVANCEREF1 the advance promotes SOURCE's fragment bytes and keeps only post-cut entries", () => {
	const { work, env, repo, git } = catchUpRepo("advanceref");
	const origin = join(work, "origin.git");
	try {
		git(work, ["init", "-q", "--bare", "-b", "main", origin]);
		git(work, ["init", "-q", "-b", "main", repo]);
		for (const dir of ["scripts", "changelog.d"]) mkdirSync(join(repo, dir), { recursive: true });
		for (const name of ["release-notes.sh", "release-notes.ts", "stamp-release-line.sh", "kitlib-tmp.sh"]) cpSync(join(ROOT, "scripts", name), join(repo, "scripts", name));
		writeFileSync(join(repo, "README.md"), legacyReleaseReadme("1.2.4"));
		// Planted (e1aec02f60): companion's .gitattributes marks package.json export-subst, so an archive expands this field.
		writeFileSync(join(repo, ".gitattributes"), "package.json export-subst\n");
		writeFileSync(join(repo, "package.json"), catchUpPackage("1.2.4").replace('"name": "fixture",', '"name": "fixture",\n  "source_revision": "$Format:%H$",'));
		writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n\n### Changed\n\n- Base release.\n");
		writeFileSync(join(repo, "changelog.d/same.md"), "### Fixed\n\n- Unchanged since the cut.\n");
		writeFileSync(join(repo, "changelog.d/edited.md"), "### Changed\n\n- Shipped text.\n  - Shipped detail.\n- Also shipped.\n");
		git(repo, ["add", "."]); git(repo, ["commit", "-qm", "release 1.2.4"]);
		git(repo, ["remote", "add", "origin", origin]);
		git(repo, ["push", "-q", "origin", "main"]);
		const source = git(repo, ["rev-parse", "HEAD"]);
		git(repo, ["tag", "v1.2.4"]); git(repo, ["push", "-q", "origin", "v1.2.4"]);
		// Landed between the cut and the advance: a continuation line rewritten in place, and one new bullet.
		writeFileSync(join(repo, "changelog.d/edited.md"), "### Changed\n\n- Shipped text.\n  - Shipped detail, rewritten after the cut.\n- Also shipped.\n- Added after the cut.\n");
		git(repo, ["add", "."]); git(repo, ["commit", "-qm", "post-cut edit"]); git(repo, ["push", "-q", "origin", "main"]);
		const fixture = join(work, "advance.sh");
		writeFileSync(fixture, `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
ROOT=$1; WORK=$2; STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; CHILD=''
${helperScript}
${releaseStage("# NEXTVERSION1 (ompkit-d8qic", "\n# VERSIONSRC1")}
VERSION=1.2.4; SOURCE=${source}; INSTALLED=1; INSTALL_PREFIX=${JSON.stringify(join(work, "kit"))}
advance_next_version
`);
		const result = runFixture(["bash", fixture, repo, work], { cwd: repo, env: { ...env, TMPDIR: work, README_GATE: join(work, "no-readme-update-gate") }, floor_s: 180 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const show = (path: string) => git(origin, ["show", `refs/heads/main:${path}`]);
		expect(JSON.parse(show("package.json")).version).toBe("1.2.5");
		expect(show("package.json")).toContain('"source_revision": "$Format:%H$",');
		// [1.2.4] holds exactly the shipped text.
		const changelog = show("CHANGELOG.md");
		const section = changelog.slice(changelog.indexOf("## [1.2.4] - "), changelog.indexOf("## [1.2.3]"));
		expect(section.slice(section.indexOf("\n"))).toBe("\n\n### Changed\n\n- Shipped text.\n  - Shipped detail.\n- Also shipped.\n\n### Fixed\n\n- Unchanged since the cut.\n\n");
		expect(changelog).not.toContain("after the cut");
		// The unchanged fragment is deleted; the changed one keeps its heading and only its post-cut entries.
		expect(git(origin, ["ls-tree", "-r", "--name-only", "refs/heads/main", "--", "changelog.d"])).toBe("changelog.d/edited.md");
		expect(show("changelog.d/edited.md")).toBe("### Changed\n\n- Shipped text.\n  - Shipped detail, rewritten after the cut.\n- Added after the cut.");
		expect(git(repo, ["status", "--porcelain"])).toBe("");
		expect(git(repo, ["rev-parse", "HEAD"])).toBe(git(origin, ["rev-parse", "refs/heads/main"]));
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(180) * 1_000);

// Real production advance + real stale-worktree hook. Dirty post-cut fragments
// are outside the write set; dirty shipped fragments and metadata remain owned.
for (const dirty of [null, "changelog.d/later.md", "package.json", "changelog.d/shipped.md"] as const) {
	test(`release advance supersedes version lines ${dirty ? `with dirty ${dirty}` : "through the installed stale-worktree gate"}`, () => {
		const { work, env, repo, git } = catchUpRepo("advance-supersedes");
		const origin = join(work, "origin.git");
		try {
			git(work, ["init", "-q", "--bare", "-b", "main", origin]);
			git(work, ["init", "-q", "-b", "main", repo]);
			for (const dir of ["scripts", "changelog.d"]) mkdirSync(join(repo, dir), { recursive: true });
			for (const name of ["release-notes.sh", "release-notes.ts", "stamp-release-line.sh", "kitlib-tmp.sh"]) cpSync(join(ROOT, "scripts", name), join(repo, "scripts", name));
			writeFileSync(join(repo, "README.md"), "<!-- kit-release:start -->\nCurrent release: v1.2.2\n<!-- kit-release:end -->\n");
			writeFileSync(join(repo, "package.json"), catchUpPackage("1.2.3"));
			writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n");
			writeFileSync(join(repo, "changelog.d/shipped.md"), "### Fixed\n\n- Shipped fix.\n");
			git(repo, ["add", "."]); git(repo, ["commit", "-qm", "fixture base"]);
			writeFileSync(join(repo, "package.json"), catchUpPackage("1.2.4"));
			git(repo, ["add", "package.json"]); git(repo, ["commit", "-qm", "previous package bump", "-m", "Bead: ompkit-previous-package"]);
			writeFileSync(join(repo, "README.md"), "<!-- kit-release:start -->\nCurrent release: v1.2.3\n<!-- kit-release:end -->\n");
			git(repo, ["add", "README.md"]); git(repo, ["commit", "-qm", "previous README bump", "-m", "Bead: ompkit-previous-readme"]);
			const source = git(repo, ["rev-parse", "HEAD"]);
			git(repo, ["remote", "add", "origin", origin]); git(repo, ["push", "-q", "origin", "main"]);
			writeFileSync(join(repo, "changelog.d/later.md"), "- Post-cut work.\n");
			git(repo, ["add", "changelog.d/later.md"]); git(repo, ["commit", "-qm", "post-cut work", "-m", "Bead: ompkit-later"]);
			git(repo, ["push", "-q", "origin", "main"]);
			const before = git(repo, ["rev-parse", "HEAD"]);
			const original = Object.fromEntries(["package.json", "README.md", "CHANGELOG.md", "changelog.d/shipped.md", "changelog.d/later.md"].map(path => [path, readFileSync(join(repo, path), "utf8")]));
			if (dirty) writeFileSync(join(repo, dirty), original[dirty] + "peer dirty bytes\n");
			writeFileSync(join(repo, ".git/hooks/commit-msg"), `#!/bin/sh\nexec sh ${JSON.stringify(join(ROOT, "scripts/check-stale-worktree.sh"))} "$1"\n`);
			chmodSync(join(repo, ".git/hooks/commit-msg"), 0o755);
			const fixture = join(work, "advance.sh");
			writeFileSync(fixture, `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
ROOT=$1; WORK=$2; STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; CHILD=''
${helperScript}
${releaseStage("# NEXTVERSION1 (ompkit-d8qic", "\n# VERSIONSRC1")}
VERSION=1.2.4; SOURCE=${source}; INSTALLED=1; INSTALL_PREFIX=${JSON.stringify(join(work, "kit"))}
advance_next_version
`);
			const result = runFixture(["bash", fixture, repo, work], { cwd: repo, env: { ...env, TMPDIR: work }, floor_s: 180 });
			const stderr = new TextDecoder().decode(result.stderr);
			if (dirty && dirty !== "changelog.d/later.md") {
				expect(result.rc, stderr).toBe(4);
				expect(stderr).toContain("NEXT_VERSION_PATHS_DIRTY");
				expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
				for (const [path, bytes] of Object.entries(original)) expect(readFileSync(join(repo, path), "utf8")).toBe(bytes + (path === dirty ? "peer dirty bytes\n" : ""));
			} else {
				expect(result.rc, stderr).toBe(0);
				expect(JSON.parse(git(origin, ["show", "main:package.json"])).version).toBe("1.2.5");
				expect(git(origin, ["show", "main:README.md"])).toBe("<!-- kit-release:start -->\nCurrent release: v1.2.4\n<!-- kit-release:end -->");
				expect(git(origin, ["show", "main:CHANGELOG.md"])).toContain("- Shipped fix.");
				expect(existsSync(join(repo, "changelog.d/shipped.md"))).toBe(false);
				expect(readFileSync(join(repo, "changelog.d/later.md"), "utf8")).toBe(original["changelog.d/later.md"] + (dirty ? "peer dirty bytes\n" : ""));
				expect(git(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]).split("\n").sort()).toEqual(["CHANGELOG.md", "README.md", "changelog.d/shipped.md", "package.json"]);
			}
		} finally { rmSync(work, { recursive: true, force: true }); }
	}, fixtureDeadlineS(180) * 1_000);
}

// RELREMEDY2 (ompkit-fp72.120.16.274): the recorded 0.2.93 updater result (verbatim, lists only `omp-kit undo <id> --yes`)
// must reconcile through the live-writer class filter release-local.sh actually runs.
{
	const source = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	const liveWriter = /^RELREMEDY_LIVE_WRITER='([^']*)'$/m.exec(source)![1]!;
	const helpers = /^RELREMEDY_JQ='([^']*)'$/m.exec(source)![1]!;
	const classFilter = /\t\t\tclass_filter='(\.data as \$d \| \$d\.receipt_id[^']*)'/.exec(source)![1]!;
	const recorded = readFileSync(join(ROOT, "tests/fixtures/release-local/0.2.93-install-update.json"), "utf8");
	const home = "/Users/fixture";
	const classify = async (json: string, filter = classFilter) => {
		const result = await run(["jq", "-er", "--arg", "v", "0.2.93", "--arg", "home", home, "--arg", "root", `${home}/.local/state/omp-kit`,
			"--arg", "rx", liveWriter, `${helpers} ${filter}`], { deadline_s: fixtureDeadlineS(30), cwd: ROOT, stdin: json });
		return { rc: result.rc, id: new TextDecoder().decode(result.stdout).trim() };
	};
	test("RELREMEDY2 planted: the recorded 0.2.93 updater PARTIAL reconciles in the live-writer class", async () => {
		expect(JSON.parse(recorded).commands).toEqual(["omp-kit undo ba04340e-a087-4fbd-aa17-1288061f263b --yes"]);
		expect(await classify(recorded)).toEqual({ rc: 0, id: "ba04340e-a087-4fbd-aa17-1288061f263b" });
	});
	test("RELREMEDY2 control: the recorded PARTIAL plus a foreign changed operator path refuses", async () => {
		const foreign = JSON.parse(recorded);
		foreign.data.postcheck_detail.changed_operator_paths = ["~/.omp/agent/config.yml"];
		foreign.data.postcheck_detail.failures.push("Operator file changed during isolated test: ~/.omp/agent/config.yml");
		expect((await classify(JSON.stringify(foreign))).rc).not.toBe(0);
	});
	test("RELREMEDY2 mutant: restoring the commands-list condition refuses the recorded PARTIAL", async () => {
		const mutant = classFilter.replace(/\)\) \| \$id$/, ') and\n(.commands | index("omp-kit update --reconcile " + $id + " --yes") != null)) | $id');
		expect(mutant).not.toBe(classFilter);
		expect((await classify(recorded, mutant)).rc).not.toBe(0);
	});
}


// RELFAST1: run the real checksum + fetch + embedded consumer-verifier stage.
// Only gh's authority transport is a fixture; all three fetches must reach the
// barrier before any returns, so the serial implementation cannot pass.
for (const surface of ["public", "attest-local"] as const) {
for (const failure of (surface === "public" ? ["none", "fetch", "verify"] : ["none", "fetch", "verify", "index"]) as readonly string[]) {
	test(`RELFAST1 ${surface} chains overlap and ${failure === "none" ? "all verify" : failure + " failure refuses the stage"}`, async () => {
		const work = realpathSync(ownedTmp("release-chains", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		// The consumer verifier reads the tag's commit from the public API itself; gh here only fetches the bundle (operator tooling).
		const api = startGithubApi({ version: "0.0.0" });
		const bin = join(work, "bin");
		const dist = join(work, "dist");
		const pub = join(work, "public");
		const platforms = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
		for (const dir of [bin, dist, pub]) mkdirSync(dir);
		const digests = new Map<string, string>();
		for (const platform of platforms) {
			const bytes = Buffer.from(platform);
			const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
			digests.set(platform, digest);
			writeFileSync(join(dist, `omp-kit-v0.0.0-${platform}.tar.gz`), bytes);
		}
		writeFileSync(join(dist, "SHA256SUMS"), platforms.map(platform => `${digests.get(platform)}  omp-kit-v0.0.0-${platform}.tar.gz\n`).join(""));
		writeFileSync(join(dist, "release-index.json"), "{}\n");
		for (const name of readdirSync(dist)) cpSync(join(dist, name), join(pub, name));
		symlinkSync(join(ROOT, "scripts"), join(work, "scripts"));
		symlinkSync(join(ROOT, "installer"), join(work, "installer"));
		writeFileSync(join(bin, "gh"), `#!${process.execPath}
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
const root = process.env.RELEASE_CHAIN_WORK, args = process.argv.slice(2);
if (args[0] === "api" && args.some(a => a.includes("/attestations/"))) {
  const digest = args.find(a => a.includes("/attestations/")).split("?")[0].split(":").pop();
  writeFileSync(join(root, "start-" + digest), "");
  const deadline = Date.now() + 5000;
  while (readdirSync(root).filter(n => n.startsWith("start-")).length !== 3) {
    if (Date.now() >= deadline) { console.error("serial fetch: overlap barrier timed out"); process.exit(19); }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  if (process.env.RELEASE_CHAIN_FAILURE === "fetch" && digest === "${digests.get("linux-arm64-gnu")}") process.exit(17);
  if (args.includes("--slurp")) {
    if (args.includes("--jq")) process.exit(21);
    console.log(JSON.stringify([{attestations:[{bundle:{verificationMaterial:{tlogEntries:[{logIndex:"1"}]}}}]}]));
  } else console.log("{}");
  process.exit(0);
}
if (args[0] === "attestation" && args[1] === "verify") {
  appendFileSync(join(root, "verified"), args[2] + "\\n");
  if (process.env.RELEASE_CHAIN_FAILURE === "index" && args[2] === "dist/release-index.json") { console.error("index attestation refused"); process.exit(20); }
  if (process.env.RELEASE_CHAIN_FAILURE === "verify" && args[2].includes("linux-arm64-gnu")) process.exit(18);
  if (args.includes("--format")) {
    if (args[args.indexOf("--format") + 1] !== "json" || args[args.indexOf("--jq") + 1] !== "map(.attestation.bundle)"
        || args[args.indexOf("--source-ref") + 1] !== "refs/tags/v0.0.0") process.exit(22);
    console.log(JSON.stringify(readFileSync(args[args.indexOf("--bundle") + 1], "utf8").trim().split("\\n").map(line => JSON.parse(line))));
  }
  process.exit(0);
}
process.exit(99);
`);
		chmodSync(join(bin, "gh"), 0o755);
		const fixture = join(work, "verify.sh");
		const workflowVerification = release.jobs["attest-local"]!.steps!.find(step => step.name?.startsWith("Verify every archive"))!.run!;
		writeFileSync(fixture, surface === "attest-local" ? `${stagePrelude}
export GITHUB_REPOSITORY="$REPO" GITHUB_SHA=${"a".repeat(40)}
cd "$WORK"
${workflowVerification}
echo VERIFIED_ALL
` : `${stagePrelude}
ROOT=$2; PUB="$WORK/public"; SHIP=(${platforms.join(" ")})
SRC="$WORK/legacy-source"; mkdir -p "$SRC/.github/workflows"
touch "$SRC/.github/workflows/release.yml"
ln -s "$ROOT/installer" "$SRC/installer"
stage verify
${releaseStage("substep verify.public-bytes-and-checksums", "substep verify.gatekeeper")}
stage readback
echo VERIFIED_ALL
`);
		try {
			const result = await runFixtureAsync(["bash", fixture, work, ROOT], { cwd: ROOT,
				env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH}`, RELEASE_CHAIN_WORK: work, RELEASE_CHAIN_FAILURE: failure, OMP_KIT_GITHUB_API: api.url }, floor_s: 45 });
			const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
			expect(readdirSync(work).filter(name => name.startsWith("start-")).sort(), stdout + stderr).toEqual([...digests.values()].map(digest => `start-${digest}`).sort());
			expect(result.rc, stdout + stderr).toBe(failure === "none" ? 0 : failure === "index" ? 20 : 4);
			if (failure === "none") {
				expect(stdout).toContain("VERIFIED_ALL");
				for (const platform of platforms) expect(stdout).toContain(`CONSUMER_VERIFY=ok platform=${platform} sha256=${digests.get(platform)}`);
			} else {
				expect(stdout).not.toContain("VERIFIED_ALL");
				expect(stderr).toContain(failure === "fetch" ? "no attestation bundle for linux-arm64-gnu" : failure === "index" ? "index attestation refused" : "the consumer verifier refuses linux-arm64-gnu");
			}
		} finally { api.stop(); rmSync(work, { recursive: true, force: true }); }
	}, fixtureDeadlineS(60) * 1_000);
}
}
// RELSCRIPTCOPY1 (ompkit-1ra0d.187): a landing that rewrites scripts/release-local.sh while a release
// runs must not change the running release. At startup the script copies itself into its owned scratch
// and re-execs the copy exactly once (marker), preserving argv and exit status, so the running release
// never reads the checkout's file again.
const RELCOPY_PAD_LINES = 2048;
function relcopyFixture(withCopy: boolean): string {
	const copy = withCopy ? [
		'if [ -z "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then',
		'\tif [ -n "${TMPDIR:-}" ] && [ -d "${TMPDIR:-}" ]; then',
		'\t\t_rlc_dir="$TMPDIR/release-local-copy"',
		'\t\t/bin/mkdir -p "$_rlc_dir"',
		'\t\t_rlc_copy="$_rlc_dir/release-local.sh"',
		'\t\t/bin/cp -p "${BASH_SOURCE[0]}" "$_rlc_copy"',
		'\t\tOMP_KIT_RELEASE_LOCAL_COPIED=1 exec /bin/bash "$_rlc_copy" ${1+"$@"}',
		'\tfi',
		'fi',
		'unset _rlc_dir _rlc_copy || true',
	].join("\n") + "\n" : "";
	// The padding after the barrier keeps the tail unread: bash only pulls more of the file
	// when the parser needs the next command.
	let script = `#!/usr/bin/env bash\nset -euo pipefail\n${copy}touch "$1"\nwhile [ ! -f "$2" ]; do sleep 0.05; done\n`;
	for (let i = 0; i < RELCOPY_PAD_LINES; i++) script += `# pad ${i} ` + "x".repeat(100) + "\n";
	script += 'echo "behavior: original"\necho "self: ${BASH_SOURCE[0]}"\n';
	return script;
}
async function relcopyRun(withCopy: boolean): Promise<{ rc: number; stdout: string }> {
	const work = realpathSync(ownedTmp(withCopy ? "release-copy" : "release-nocopy", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const fixture = join(work, "release-local.sh");
		writeFileSync(fixture, relcopyFixture(withCopy));
		chmodSync(fixture, 0o755);
		const ready = join(work, "ready");
		const release = join(work, "rewritten");
		const started = runFixtureAsync(["bash", fixture, ready, release], { cwd: ROOT, env: { ...process.env, TMPDIR: work }, floor_s: 30 });
		try {
			// Polling a real subprocess's ready file: fake timers cannot advance the fixture, and there is
			// no awaitable signal for file creation, so poll on a short interval under a fixtureDeadlineS bound.
			const limit = performance.now() + fixtureDeadlineS(30) * 1_000;
			while (!existsSync(ready)) {
				if (performance.now() > limit) throw new Error("RELSCRIPTCOPY1 fixture never reached its marked point");
				await Bun.sleep(50);
			}
			// A concurrent landing rewrites the checkout file mid-run: mutated body plus a syntax error.
			writeFileSync(fixture, '#!/usr/bin/env bash\necho "behavior: MUTATED"\nif (\n');
		} finally {
			writeFileSync(release, "");
			await started;
		}
		const result = await started;
		return { rc: result.rc, stdout: new TextDecoder().decode(result.stdout) };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
test("RELSCRIPTCOPY1 release-local.sh re-execs an owned scratch copy at startup", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	for (const line of ["OMP_KIT_RELEASE_LOCAL_COPIED", "release-local-copy", 'exec /bin/bash "$_rlc_copy"',
		'"${BASH_SOURCE[0]}"', "OMP_KIT_RELEASE_LOCAL_ROOT"]) expect(script).toContain(line);
	expect(script.indexOf("OMP_KIT_RELEASE_LOCAL_COPIED")).toBeLessThan(script.indexOf("REPO="));
	expect(runFixture(["bash", "-n", join(ROOT, "scripts/release-local.sh")], { cwd: ROOT, floor_s: 30 }).rc).toBe(0);
});
test("RELSCRIPTCOPY1 a mid-run checkout rewrite keeps the running copy on its original behavior", async () => {
	const { rc, stdout } = await relcopyRun(true);
	expect(rc).toBe(0);
	expect(stdout).toContain("behavior: original");
	expect(stdout).not.toContain("behavior: MUTATED");
	const self = stdout.split("\n").find(line => line.startsWith("self: ")) ?? "";
	expect(self).toContain("release-local-copy");
}, fixtureDeadlineS(30) * 1_000);
test("RELSCRIPTCOPY1 planted negative: without the re-exec the mid-run rewrite breaks the run", async () => {
	const { stdout } = await relcopyRun(false);
	expect(stdout).not.toContain("behavior: original");
}, fixtureDeadlineS(30) * 1_000);

// EMERGENCYCUT1: one owner-signed, count-only permit reaches the normal release gate. Every binding failure, and every
// other gate (CI, full-suite verdict, signing, draft integrity), still refuses before a tag or a publication.
function emergencyFixture(work: string) {
	const env = { ...gitFixtureEnv(work), GITHUB_ACTOR: "fixture-owner", OMP_KIT_EMERGENCY_DIR: join(work, "emergency") };
	const sh = (argv: string[], over: Record<string, string> = {}) => {
		const result = runFixture(argv, { cwd: work, env: { ...env, ...over }, floor_s: 30 });
		const text = new TextDecoder();
		return { rc: result.rc, out: text.decode(result.stdout), err: text.decode(result.stderr) };
	};
	const repo = join(work, "floor-repo");
	mkdirSync(repo);
	const git = (...args: string[]) => {
		const result = sh(["git", "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args]);
		if (result.rc !== 0) throw new Error(result.err);
		return result.out.trim();
	};
	git("init", "-q");
	writeFileSync(join(repo, "package.json"), '{"version":"0.2.31"}\n');
	git("add", "package.json");
	git("commit", "-qm", "published stable base");
	git("tag", "v0.2.31");
	// Only release metadata since the tag: zero product beads against a floor of one.
	mkdirSync(join(repo, "changelog.d"));
	writeFileSync(join(repo, "package.json"), '{"version":"0.2.32"}\n');
	writeFileSync(join(repo, "changelog.d/ompkit-meta.md"), "### Changed\n- Prepared the next version.\n");
	git("add", "package.json", "changelog.d/ompkit-meta.md");
	git("commit", "-qm", "prepare next version", "-m", "Bead: ompkit-meta");
	const base = git("rev-parse", "v0.2.31^{commit}"), source = git("rev-parse", "HEAD");
	const bin = join(work, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$*" in
	'api --paginate --slurp repos/example/repo/releases?per_page=100') printf '[[{"tag_name":"v0.2.31","draft":false,"prerelease":false}]]\\n' ;;
	'run list --repo example/repo --workflow ci.yml --commit '*) printf '[{"databaseId":7,"headSha":"%s","status":"in_progress","conclusion":null,"event":"push"}]\\n' "$RED_SHA" ;;
	*) exit 97 ;;
esac
`, { mode: 0o755 });
	for (const name of ["owner", "rogue"]) sh(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(work, name)]);
	mkdirSync(join(work, "emergency/example__repo"), { recursive: true });
	writeFileSync(join(work, "emergency/signers"), `omp-kit-owner namespaces="omp-kit-emergency-release" ${readFileSync(join(work, "owner.pub"), "utf8")}`);
	const iso = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
	const permitPath = join(work, "emergency/example__repo/v0.2.32.json");
	const install = (over: Record<string, unknown> = {}, key = "owner") => {
		writeFileSync(permitPath, JSON.stringify({ schema: 1, repository: "example/repo", version: "0.2.32", base_tag: "v0.2.31", base_sha: base,
			source_sha: source, product_beads: 0, reason: "owner-approved early cut J-fixture-2", actors: ["fixture-owner"],
			issued_at: iso(-60), expires_at: iso(3600), ...over }));
		const signed = sh(["bash", "-c", 'jq -cS . "$1" | ssh-keygen -q -Y sign -f "$2" -n omp-kit-emergency-release > "$1.sig"', "sign", permitPath, join(work, key)]);
		expect(signed.rc, signed.err).toBe(0);
	};
	const preflight = (...args: string[]) => sh(["sh", join(ROOT, "scripts/release-preflight.sh"), ...args], { PATH: `${bin}:${process.env.PATH}`, RED_SHA: source });
	return { repo, base, source, sh, install, iso, preflight, permitPath };
}

test("EMERGENCYCUT1 the exact owner permit admits a count-only cut for the local pre-tag, signer and hosted checks; nothing else does", () => {
	const work = realpathSync(ownedTmp("emergencycut", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const f = emergencyFixture(work);
		const floor = ["current_product_beads", "example/repo", f.repo, f.source, "v0.2.31"];
		const local = ["product_beads", f.repo, "v0.2.31", f.source, "example/repo"];
		const refused = (args: string[], needle: string) => {
			const result = f.preflight(...args);
			expect(result.rc, result.out + result.err).toBe(4);
			expect(result.out + result.err).toContain(needle);
			expect(result.out).not.toContain("emergency_permit");
		};
		// No permit: the ordinary count refusal stands for every caller.
		refused(floor, "RELEASE_PRODUCT_FLOOR: 0/1");
		f.install();
		// A caller that names no repository (autocut, readiness) never consumes the permit.
		refused(["product_beads", f.repo, "v0.2.31", f.source], "RELEASE_PRODUCT_FLOOR: 0/1");
		for (const args of [floor, local]) {
			const admitted = f.preflight(...args);
			expect(admitted.rc, admitted.err).toBe(0);
			const body = JSON.parse(admitted.out.trim());
			expect(body).toMatchObject({ count: 0, minimum: 1, remaining: 1, source_sha: f.source });
			expect(body.emergency_permit.sha256).toMatch(/^[0-9a-f]{64}$/);
			expect(admitted.err).toContain("EMERGENCY_ADMISSION: 0 of 1");
		}
		// Planted: each binding the permit names, wrong in turn, refuses with that binding named.
		const wrong: [string, Record<string, unknown>][] = [
			["repository", { repository: "other/repo" }], ["version", { version: "0.2.33" }],
			["source_sha", { source_sha: f.base }], ["base_tag", { base_tag: "v0.2.30" }], ["base_sha", { base_sha: f.source }],
			["actor", { actors: ["another-actor"] }], ["window", { issued_at: f.iso(-7200), expires_at: f.iso(-3600) }],
			["window", { expires_at: f.iso(300_000) }], ["product_beads", { product_beads: 4 }], ["fields", { admin: true }],
		];
		for (const [binding, over] of wrong) {
			f.install(over);
			refused(floor, `permit does not bind this release: ${binding}`);
			refused(local, "EMERGENCY_PERMIT_REFUSED");
		}
		f.install({}, "rogue");
		refused(floor, "not the owner signature");
		f.install();
		writeFileSync(f.permitPath, readFileSync(f.permitPath, "utf8").replace("owner-approved", "edited-after-signing"));
		refused(floor, "not the owner signature");
		// A valid permit is not a general skip: CI stays its own gate, and a moved base refuses.
		f.install();
		const ci = f.preflight("ci", "example/repo", f.source);
		expect(ci.rc).toBe(1);
		expect(ci.out).toContain("CI_NOT_GREEN");
		refused(["current_product_beads", "example/repo", f.repo, f.source, "v0.2.30"], "RELEASE_PRODUCT_BASE_MOVED");
		// The draft stays bound to the permit that admitted it.
		const admitted = f.preflight(...floor).out.trim();
		const marker = f.preflight("emergency_marker", admitted).out.trim();
		expect(marker).toMatch(/^Emergency release permit: sha256:[0-9a-f]{64}$/);
		const draft = (body: string) => { writeFileSync(join(work, "draft.json"), JSON.stringify([{ body }])); return f.preflight("emergency_draft", admitted, join(work, "draft.json")); };
		expect(draft(`Notes.\n\n${marker}\n`).rc).toBe(0);
		expect(draft("Notes.").rc).toBe(4);
		expect(draft(`Notes.\n\nEmergency release permit: sha256:${"0".repeat(64)}\n`).out + draft("x").err).toContain("EMERGENCY_DRAFT_CHANGED");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(60) * 1_000);

test("EMERGENCYCUT1 the local cutter and hosted publication consume the permit only on an explicit manual path", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	// Pre-tag count check names the repository only for --emergency-cut; both current-floor gates share one function.
	expect(script).toContain('[ "${EMERGENCY:-0}" = 0 ] || EMERGENCY_REPO=$REPO');
	expect(script).toContain('product_beads "$ROOT" "$BASE_TAG" "$SOURCE" "$EMERGENCY_REPO"');
	expect(script.split("\nfloor_gate ||").length - 1).toBe(2);
	expect(script).not.toContain('release-preflight.sh" current_product_beads "$REPO" "$ROOT" "$SOURCE" "$BASE_TAG" "${HOTFIX_DECISION:-}" ||');
	// The floor and CI gates precede the tag push; the permit digest enters the draft body and is re-read before attest.
	const push = script.indexOf('push --porcelain origin "$SOURCE:refs/tags/v$VERSION"');
	expect(push).toBeGreaterThan(0);
	for (const gate of ["product_beads", '"$ROOT/scripts/release-preflight.sh" ci "$REPO"', "floor_gate ||", "require_main_verdict"])
	{
		expect(script.indexOf(gate), gate).toBeGreaterThan(0);
		expect(script.indexOf(gate), gate).toBeLessThan(push);
	}
	expect(script).toContain('printf \'\\n\\n%s\\n\' "$EMERGENCY_MARKER" >>"$WORK/release-notes.md"');
	expect(script.indexOf("emergency_draft")).toBeGreaterThan(push);
	expect(script.indexOf("emergency_draft")).toBeLessThan(script.indexOf("gh workflow run release.yml"));
	// Hosted: the permit comes only from admin-only repository variables, never a dispatch input, before every floor check.
	expect(Object.keys(release.on.workflow_dispatch!.inputs!).filter(name => /emergency|permit/i.test(name))).toEqual([]);
	for (const jobName of ["validate-tag", "attest-local"]) {
		const steps = release.jobs[jobName]!.steps!;
		const install = steps.findIndex(step => (step.run ?? "").includes("emergency_install"));
		const floor = steps.findIndex(step => (step.run ?? "").includes("current_product_beads"));
		expect(install, jobName).toBeGreaterThan(-1);
		expect(install, jobName).toBeLessThan(floor);
	}
	const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
	expect(workflow).toContain("${{ vars.EMERGENCY_RELEASE_PERMIT }}");
	expect(workflow).not.toMatch(/secrets\.EMERGENCY|inputs\.[a-z_]*(emergency|permit)/i);
	const publish = release.jobs["attest-local"]!.steps!.find(step => (step.run ?? "").includes("--draft=false"))!.run!;
	expect(publish.indexOf("emergency_draft")).toBeGreaterThan(-1);
	expect(publish.indexOf("emergency_draft")).toBeLessThan(publish.indexOf("--draft=false"));
});

test("EMERGENCYCUT1 --emergency-cut is refused without the exact version, or for a dry run, --next or an advance", () => {
	const work = realpathSync(ownedTmp("emergencycut-args", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const executable = hostPreflight(work);
		const attempt = (...args: string[]) => {
			const result = runFixture(["bash", executable, ...args], { cwd: ROOT, env: { ...gitFixtureEnv(work), RELEASE_TEST_BIN: work, TMPDIR: work }, floor_s: 30 });
			return { rc: result.rc, err: new TextDecoder().decode(result.stderr) };
		};
		for (const args of [["--emergency-cut"], ["--emergency-cut", "--next"], ["--emergency-cut", "--version", "9.9.9", "--dry-run"]]) {
			const result = attempt(...args);
			expect(result.rc, result.err).toBe(2);
			expect(result.err).toContain("--emergency-cut needs the exact --version");
		}
		const advance = attempt("--emergency-cut", "--advance-only", "--version", "9.9.9");
		expect(advance.rc, advance.err).toBe(2);
		expect(advance.err).toContain("--emergency-cut applies to publishing");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);
