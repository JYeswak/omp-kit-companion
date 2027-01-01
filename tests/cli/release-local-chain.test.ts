import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);
import { catchUpPackage, catchUpRepo, helperScript, hostPreflight, release, releaseStage, stagePrelude } from "./release-local-fixture.ts";
import { startGithubApi } from "./github-api-fixture.ts";
import { gitFixtureEnv } from "./release-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");

const hostedSource = "a".repeat(40);
for (const [mode, expected] of [
	["green", "CI_GREEN"], ["red", "conclusion=failure"], ["missing", "no exact main run"],
	["running", "status=in_progress"], ["wrong-sha", "no exact main run"],
	["unreachable", "could not read GitHub"], ["wrong-event", "no exact main run"], ["red-release-only", "CI_GREEN"],
	["recover", "CI_GREEN"],
] as const) {
	test(`hosted release qualification: ${mode}`, () => {
		const work = ownedTmp("hosted-release-verdict");
		try {
			const gitEnv = gitFixtureEnv(work.path);
			const gh = join(work.path, "gh");
			const proof = join(work.path, "suite-started");
			writeFileSync(gh, `#!/bin/sh
[ "$1 $2" = "run list" ] || exit 91
while [ "$#" -gt 0 ]; do
	if [ "$1" = --workflow ]; then workflow=$2; break; fi
	shift
done
sha=$TEST_SHA
status=completed conclusion=success event=push id=10
case "$workflow" in
ci.yml)
	if [ "$TEST_MODE" = recover ] && [ ! -e "$TEST_STATE" ]; then : > "$TEST_STATE"; echo '[]'; exit 0; fi ;;
ci-long.yml)
	id=20
	case "$TEST_MODE" in
	red) conclusion=failure ;;
	missing) echo '[]'; exit 0 ;;
	running) status=in_progress conclusion='' ;;
	wrong-sha) sha=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb ;;
	unreachable) exit 1 ;;
	wrong-event) event=workflow_dispatch ;;
	esac ;;
release.yml) id=30 event=workflow_dispatch conclusion=failure ;;
*) exit 92 ;;
esac
jq -cn --argjson id "$id" --arg sha "$sha" --arg status "$status" --arg conclusion "$conclusion" --arg event "$event" \
	'[{databaseId:$id,headSha:$sha,headBranch:"main",status:$status,conclusion:$conclusion,event:$event}]'
`, { mode: 0o755 });
			for (const name of ["bun", "python3", "python"]) {
				writeFileSync(join(work.path, name), '#!/bin/sh\nprintf "started\\n" > "$TEST_SUITE_MARKER"\nexit 93\n', { mode: 0o755 });
			}
			writeFileSync(join(work.path, "sleep"), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$TEST_SLEEP_LOG"\n', { mode: 0o755 });
			const result = runSync(["sh", join(ROOT, "scripts/release-preflight.sh"), "ci", "fixture/release", hostedSource], {
				cwd: ROOT, env: { ...gitEnv, PATH: `${work.path}:${gitEnv.PATH ?? ""}`, TEST_SHA: hostedSource, TEST_MODE: mode, TEST_SUITE_MARKER: proof, TEST_STATE: join(work.path, "gh-state"), TEST_SLEEP_LOG: join(work.path, "sleep.log") },
				deadline_s: fixtureDeadlineS(5),
			});
			const out = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
			const shouldPass = mode === "green" || mode === "red-release-only" || mode === "recover";
			expect(result.rc, out).toBe(shouldPass ? 0 : mode === "running" ? 75 : 1);
			expect(out).toContain(expected);
			const sleepLog = existsSync(join(work.path, "sleep.log")) ? readFileSync(join(work.path, "sleep.log"), "utf8").trim().split("\n").filter(Boolean) : [];
			const expectedSleeps = mode === "recover" ? 1 : ["missing", "wrong-sha", "wrong-event", "unreachable"].includes(mode) ? 4 : 0;
			expect(sleepLog.length, out).toBe(expectedSleeps);
			if (mode === "recover") expect(sleepLog).toEqual(["5"]);
			if (expectedSleeps === 4) expect(sleepLog).toEqual(["5", "10", "15", "20"]);
			if (shouldPass) {
				expect(out).toContain("workflow=ci.yml");
				expect(out).toContain("workflow=ci-long.yml");
				expect(out).not.toContain("workflow=release.yml");
			}
			expect(existsSync(proof)).toBe(false);
		} finally { work.cleanup(); }
	}, fixtureDeadlineS(10) * 1000);
}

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
		// No HOME-derived OMP_SRC: rule-class.ts resolves the launcher's exact-version package itself
		// (beside the launcher, bun global, or the OMP_KIT_OMP_SRC_CACHE source cache under the scrub).
		const control = runSync(["bun", "scripts/ttsr-harness.ts", "--gate-json",
			"--rules", join(ROOT, "rules"), "--cases", cases], { deadline_s: fixtureDeadlineS(60), cwd: ROOT });
		expect(control.rc, new TextDecoder().decode(control.stderr)).toBe(0);
		const negative = runSync(["bun", "scripts/ttsr-harness.ts", "--gate-json",
			"--rules", join(ROOT, "rules"), "--cases", mutated], { deadline_s: fixtureDeadlineS(60), cwd: ROOT });
		expect(negative.rc).not.toBe(0);
		expect(new TextDecoder().decode(negative.stdout) + new TextDecoder().decode(negative.stderr)).toContain("COVERAGE bash-pipe-exit");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(15) * 1_000);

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
		// RELEASELANE1: the probe names the release lane, whose bound is the one a due cut admits on.
		expect(readFileSync(join(work, "kit-args"), "utf8")).toContain("heavy --lane release --no-wait --label release-preflight -- true");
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
			const barriers = [...digests.values()].map(digest => `start-${digest}`).sort();
			// The mandatory verifier checks the signed index before it fetches any archive bundle (release.yml's
			// shared &verify_tagged_provenance body), so an index refusal precedes every fetch: no barrier is
			// created, and the index is the only subject the stub was ever asked to verify.
			expect(readdirSync(work).filter(name => name.startsWith("start-")).sort(), stdout + stderr)
				.toEqual(failure === "index" ? [] : barriers);
			if (failure === "index") {
				expect(readFileSync(join(work, "verified"), "utf8").trim().split("\n"), stdout + stderr).toEqual(["dist/release-index.json"]);
			}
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
	for (const line of ["OMP_KIT_RELEASE_LOCAL_COPIED", "release-local-copy", 'exec /bin/sh "$_rlc_helper" --release-runner -- /bin/bash "$_rlc_copy"',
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
	'run list --repo example/repo --workflow ci.yml --commit '*) printf '[{"databaseId":7,"headSha":"%s","headBranch":"main","status":"in_progress","conclusion":null,"event":"push"}]\\n' "$RED_SHA" ;;
	*) exit 97 ;;
esac
`, { mode: 0o755 });
	writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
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
	for (const gate of ["product_beads", '"$ROOT/scripts/release-preflight.sh" ci "$REPO"', "floor_gate ||"])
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
