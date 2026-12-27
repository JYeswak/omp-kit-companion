// Coverage: scripts/fresh-gate.sh (RELEASEONGREEN1 fast-only mode),
// scripts/check-commit-gate.sh, scripts/pre-push-gate.sh, src/pr.ts, src/land.ts (read-only),
// src/land-gate-verdict.ts (fast-only token binding).
// RELEASEONGREEN1 (ompkit-x9msas.115, J-2026-12-21-27): publish/commit run
// fast checks only; every test tier moves to GitHub Actions. The commit hook,
// `omp-kit pr open` and land all carry FRESH_GATE_FAST_ONLY=1; land queue
// successors (exactParentCandidateGate, OMP_KIT_LAND_GATE_ORIGIN=land) flip
// the same mode repo-side with no src/land.ts change. The gate honors it by
// skipping harness-gate and focused while keeping every fast check, and the
// fast-only run emits a typed `fast-only` completion that is never recorded
// as full proof. Every other consumer runs the full gate: default unchanged.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp";
import {
	gateVerdictFromRun, VERDICT_SCHEMA,
	type GateVerdictKey,
} from "../../src/land-gate-verdict.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process";
import { gateFunctions } from "./fresh-gate.helpers";
import { retestReparentedCandidate, type ReviewedPatch } from "../../src/land-reparent.ts";

const root = resolve(import.meta.dir, "../..");
const scratchRoot = resolve(root, "var/agent-tmp");
// Fixture root: the runner-provided TMPDIR, not the repo scratch. The repo
// scratch sits on an NFS mount where git init and git config wedge (measured:
// APFS 156 ms, NFS never returns), while plain file writes are instant. The
// runner TMPDIR is local disk; every fixture is still an ownedTmp tree removed
// in a finally.
const runRoot = process.env.TMPDIR ?? scratchRoot;
const decoder = new TextDecoder();

// Minimal hermetic env after tests/cli/fresh-gate-staged.test.ts: a bare
// inherited environment hangs git init on this host's global git config, so
// fixtures neutralize it and route temp files into their owned scratch dir.
// The Board reservation member documents OMP_KIT_BIN for tests: the fixture
// owns no reservations, so the backend lookup stands down and the remaining
// fast members judge. Reservation wiring itself is covered by the member's
// own suite.
function fixtureGitEnv(scratchDir: string): Record<string, string | undefined> {
	return {
		OMP_KIT_BIN: "true",
		// Minimal PATH: an inherited tool PATH can carry shims that never
		// exit under `bun test` (a directly spawned git hangs; the same git
		// as a shell child with this PATH finishes in milliseconds). Include
		// the running Bun binary's directory so hosted Linux shards (where bun
		// is outside /opt/homebrew) can run the compile fixture.
		PATH: `${resolve(process.execPath, "..")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
		HOME: root,
		TMPDIR: scratchDir,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture",
		GIT_COMMITTER_EMAIL: "fixture@example.invalid",
	};
}

function sh(result: { rc: number | null; stdout: Uint8Array; stderr: Uint8Array }): { rc: number | null; out: string } {
	return { rc: result.rc, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

// Fixture git runs through a shell batch file, never a direct spawn: on this
// host a directly spawned Xcode-shimmed git never exits under `bun test`,
// while the same git as a shell child finishes in milliseconds. The batch
// takes only argv; every repo mutation in these tests goes through it.
function writeGitBatch(dir: string): string {
	const batch = join(dir, "git-batch.sh");
	writeFileSync(batch, `set -eu
op="$1"; shift
case "$op" in
	# No git init: it wedges on this host's NFS checkout mount (APFS: 156 ms,
	# NFS: never returns), while a hand-built skeleton plus config and commit
	# finishes in milliseconds (proven same-host). HEAD is written by the
	# test caller between skeleton and cfgcommit.
	skeleton) d="$1"; mkdir -p "$d/.git/objects" "$d/.git/refs/heads" ;;
	# No git config either: it wedges on this host's NFS mount while the
	# GIT_AUTHOR_* / GIT_COMMITTER_* environment (set by the test caller)
	# already satisfies authorship for every commit below.
	cfgcommit) d="$1"; git -C "$d" commit -q --allow-empty -m init ;;
	update-ref) d="$1"; ref="$2"; val="$3"; git -C "$d" update-ref "$ref" "$val" ;;
	add) d="$1"; shift; git -C "$d" add -- "$@" ;;
	commitm) d="$1"; msg="$2"; git -C "$d" commit -q -m "$msg" ;;
	revparse) d="$1"; shift; git -C "$d" rev-parse "$@" ;;
	reset) d="$1"; shift; git -C "$d" reset "$@" ;;
	*) echo "unknown git op: $op" >&2; exit 2 ;;
esac
`);
	return batch;
}

function git(batch: string, cwd: string, env: Record<string, string | undefined>, op: string, target: string, ...args: string[]): string {
	const result = runFixture(["sh", batch, op, target, ...args], { cwd, env, floor_s: 60, label: `git ${op}` });
	const out = sh(result).out;
	expect(result.rc, out).toBe(0);
	return decoder.decode(result.stdout).trim();
}

function initRepo(dir: string, env: Record<string, string | undefined>): { repo: string; batch: string } {
	const batch = writeGitBatch(dir);
	const repo = join(dir, "repo");
	git(batch, dir, env, "skeleton", repo);
	writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
	git(batch, dir, env, "cfgcommit", repo);
	return { repo, batch };
}

// Moved-main fixture for the re-parent rerun: tip is the old tip, candidate
// the reviewed commit, moved the peer-advanced tip (a disjoint new file, so
// the reviewed hunk keeps its bytes), successor the patch-identical child of
// moved, and changed a child of moved with a different hunk. Reset returns to
// a known commit between branches because the batch has no checkout operation.
function movedMainFixture(dir: string, env: Record<string, string | undefined>): {
	repo: string; tip: string; candidate: string; moved: string; successor: string; changed: string;
} {
	const { repo, batch } = initRepo(dir, env);
	const lines = ["line01", "line02", "line03", "line04", "line05"];
	writeFileSync(join(repo, "file.txt"), `${lines.join("\n")}\n`);
	git(batch, dir, env, "add", repo, "file.txt");
	git(batch, dir, env, "commitm", repo, "base [test]");
	const tip = git(batch, dir, env, "revparse", repo, "HEAD");
	const reviewed = [...lines];
	reviewed[2] = "line03 reviewed";
	writeFileSync(join(repo, "file.txt"), `${reviewed.join("\n")}\n`);
	git(batch, dir, env, "add", repo, "file.txt");
	git(batch, dir, env, "commitm", repo, "reviewed [test]");
	const candidate = git(batch, dir, env, "revparse", repo, "HEAD");
	git(batch, dir, env, "reset", repo, "--hard", tip);
	writeFileSync(join(repo, "other.txt"), "peer\n");
	git(batch, dir, env, "add", repo, "other.txt");
	git(batch, dir, env, "commitm", repo, "peer [test]");
	const moved = git(batch, dir, env, "revparse", repo, "HEAD");
	writeFileSync(join(repo, "file.txt"), `${reviewed.join("\n")}\n`);
	git(batch, dir, env, "add", repo, "file.txt");
	git(batch, dir, env, "commitm", repo, "reviewed [test]");
	const successor = git(batch, dir, env, "revparse", repo, "HEAD");
	git(batch, dir, env, "reset", repo, "--hard", moved);
	const altered = [...lines];
	altered[2] = "line03 changed";
	writeFileSync(join(repo, "file.txt"), `${altered.join("\n")}\n`);
	git(batch, dir, env, "add", repo, "file.txt");
	git(batch, dir, env, "commitm", repo, "reviewed [test]");
	const changed = git(batch, dir, env, "revparse", repo, "HEAD");
	return { repo, tip, candidate, moved, successor, changed };
}

test("commit skips test tiers", () => {
	const scratch = ownedTmp("releaseongreen-commit", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		const { repo, batch } = initRepo(dir, env);
		const head = git(batch, dir, env, "revparse", repo, "HEAD");
		git(batch, dir, env, "update-ref", repo, "refs/remotes/origin/main", head);
		const hooks = join(repo, ".git", "hooks", "hooks.d", "pre-push");
		mkdirSync(hooks, { recursive: true });
		// The installed push gate stands in for the test tiers: it records
		// whether the commit caller bound the fast-only mode, then passes, so
		// a GREEN here proves the commit path asked for fast checks only.
		const record = join(dir, "gate.env");
		const fakeGate = join(hooks, "40-omp-kit-fresh-gate");
		writeFileSync(fakeGate, `#!/bin/sh\nprintf 'FAST_ONLY=%s\\n' "\${FRESH_GATE_FAST_ONLY:-unset}" >> "${record}"\ncat >> "${record}"\nprintf 'FRESH-GATE: GREEN commit=fake fast-only\\n'\nexit 0\n`);
		chmodSync(fakeGate, 0o755);
		writeFileSync(join(repo, "file.txt"), "change\n");
		git(batch, dir, env, "add", repo, "file.txt");
		const msg = join(dir, "MSG");
		writeFileSync(msg, "test: fixture commit [test]\n\nBead: ompkit-x9msas.115\n");
		const started = Date.now();
		const result = runFixture(["sh", join(root, "scripts", "check-commit-gate.sh"), "--prepare", msg, "--files", "file.txt"], {
			cwd: repo, env, floor_s: 180, label: "check-commit-gate --prepare",
		});
		const seconds = (Date.now() - started) / 1000;
		const out = sh(result).out;
		expect(result.rc, out).toBe(0);
		expect(out).toContain("commit-gate: GREEN");
		const seen = readFileSync(record, "utf8");
		expect(seen).toContain("FAST_ONLY=1");
		expect(seconds).toBeLessThan(fixtureDeadlineS(180));
		const callsAfterPrepare = seen.trim().split("\n").length;
		// The commit-msg side verifies the fast prepare record and accepts
		// the commit without invoking the push gate again: no full
		// prepare-fresh-gate run is needed at commit time.
		const verify = runFixture(["sh", join(root, "scripts", "check-commit-gate.sh"), msg], {
			cwd: repo, env, floor_s: 180, label: "check-commit-gate verify-only",
		});
		const vout = sh(verify).out;
		expect(verify.rc, vout).toBe(0);
		expect(vout).toContain("commit-gate: VERIFIED prepared tree");
		expect(readFileSync(record, "utf8").trim().split("\n").length).toBe(callsAfterPrepare);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);

test("publish skips test tiers", () => {
	const scratch = ownedTmp("releaseongreen-publish", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		// PRGATEDROP1: `pr open` no longer runs a local gate at all - hosted CI on the
		// pushed commit is the pre-land gate (J-2026-12-21-27) - so the old assertion
		// that src/pr.ts binds fast-only is replaced by the contract that it runs no
		// gate and records the note instead. The commit/push callers that still gate
		// keep binding the fast-only mode at their call site.
		const prSrc = readFileSync(join(root, "src/pr.ts"), "utf8");
		expect(prSrc).not.toContain("scripts/fresh-gate.sh");
		expect(prSrc).toContain("Local fast gate is not a publication gate");
		for (const path of ["scripts/pre-push-gate.sh", "scripts/check-commit-gate.sh"]) {
			expect(readFileSync(join(root, path), "utf8")).toContain("FRESH_GATE_FAST_ONLY");
		}
		// The gate honors it: extract the real run_gate/phase_needed dispatch
		// and run it with stubbed phase bodies (the dispatch under test is
		// which phases run, not what each phase checks). Fast phases pass;
		// the two test tiers record the call and fail loudly, as a test tier
		// would. FAST_ONLY mirrors the product init line verbatim; the
		// --fast-only flag case is pinned by the source assertion below.
		const gateSrc = readFileSync(join(root, "scripts", "fresh-gate.sh"), "utf8");
		expect(gateSrc).toContain("--fast-only)");
		expect(gateSrc).toContain("FAST_ONLY=${FRESH_GATE_FAST_ONLY:-0}");
		const harness = join(dir, "harness.sh");
		writeFileSync(harness, `set -eu
SCRIPT_DIR="${join(root, "scripts")}"
FAST_ONLY=\${FRESH_GATE_FAST_ONLY:-0}
${gateFunctions(gateSrc, ["phase_needed", "run_gate"])}
record_phase() {
	printf '%s\\n' "$1" >> "$WORK/ran"
	case "$1" in
		gate_harness|gate_focused) echo "TEST-TIER STUB RAN: $1" >&2; return 1 ;;
	esac
	return 0
}
gate_manifest() { record_phase gate_manifest; }
gate_file_budget_policy() { record_phase gate_file_budget_policy; }
gate_cli_compile() { record_phase gate_cli_compile; }
gate_cli_boot() { record_phase gate_cli_boot; }
gate_harness() { record_phase gate_harness; }
gate_notes() { record_phase gate_notes; }
gate_readme() { record_phase gate_readme; }
gate_staged() { record_phase gate_staged; }
gate_focused() { record_phase gate_focused; }
run_step() { label="$1"; shift; "$@"; }
record_run() { return 0; }
judge_budget() { return 0; }
disk_pressure_flag() { return 0; }
WORK="${dir}/work"
mkdir -p "$WORK"
COMMIT=dummy
BASE=dummy
# A src path keeps both test tiers (harness-gate, focused) genuinely needed,
# so the default run engages them and the fast-only run must skip them.
CHANGED="src/cli.ts tests/cli/loud-stub.test.ts"
ADMISSION=0
run_gate
`);
		const runHarness = (gateEnv: Record<string, string | undefined>): { rc: number | null; out: string } => {
			const result = runFixture(["sh", harness], {
				cwd: dir, env: gateEnv, floor_s: 120, label: "fast-only harness",
			});
			return sh(result);
		};
		// Default: the test tiers engage and fail loudly (this is the red the
		// parent commit produces: it has no fast-only mode to bind).
		const loud = runHarness(env);
		expect(loud.out).toContain("TEST-TIER STUB RAN: gate_harness");
		expect(loud.rc).not.toBe(0);
		// Env form: both tiers are skipped, every fast phase runs, GREEN.
		const fast = runHarness({ ...env, FRESH_GATE_FAST_ONLY: "1" });
		expect(fast.rc, fast.out).toBe(0);
		expect(fast.out).toContain("SKIP harness-gate: fast-only");
		expect(fast.out).toContain("SKIP focused: fast-only");
		expect(fast.out).not.toContain("TEST-TIER STUB RAN");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);

test("fast checks still refuse", () => {
	const scratch = ownedTmp("releaseongreen-fast", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		// A type error breaks the build: the real gate_cli_compile
		// (extracted from the real gate, ADMISSION=1 so it runs bare)
		// refuses a candidate whose src tree no longer resolves, and builds
		// the clean control.
		const gateSrc = readFileSync(join(root, "scripts", "fresh-gate.sh"), "utf8");
		const lib = join(dir, "lib.sh");
		writeFileSync(lib, `set -eu
SCRIPT_DIR="${join(root, "scripts")}"
ADMISSION=1
${gateFunctions(gateSrc, ["gate_cli_compile"])}
WORK="$1"
mkdir -p "$WORK"
ARCHIVE_DIR="$2"
out="$3"
COMMIT=dummy
BASE=dummy
if gate_cli_compile >"$out" 2>&1; then echo COMPILE_RC=0 >>"$out"; else echo COMPILE_RC=$? >>"$out"; fi
`);
		const compileCase = (name: string, cliTs: string): string => {
			const archive = join(dir, name);
			mkdirSync(join(archive, "src"), { recursive: true });
			writeFileSync(join(archive, "src", "cli.ts"), cliTs);
			const out = join(dir, `${name}.log`);
			const work = join(dir, `${name}.work`);
			const result = runFixture(["sh", lib, work, archive, out], {
				cwd: dir, env, floor_s: 120, label: `cli-compile ${name}`,
			});
			expect(result.rc, sh(result).out).toBe(0);
			return readFileSync(out, "utf8");
		};
		const brokenLog = compileCase("broken", 'import { missing } from "./missing-module.ts";\nconsole.log(missing);\n');
		expect(brokenLog).toMatch(/^COMPILE_RC=1$/m);
		expect(brokenLog).not.toMatch(/^COMPILE_RC=(?:0|127|1\d\d)$/m);
		expect(brokenLog).not.toContain("bun: not found");
		expect(brokenLog).toContain("missing-module.ts");
		const cleanLog = compileCase("clean", 'console.log("clean");\n');
		expect(cleanLog).toMatch(/^COMPILE_RC=0$/m);

		// A planted secret blocks the commit: the real pre-commit scan
		// refuses when its doctor reports a staged vault value (the stub
		// doctor mirrors that contract: exit 1 on the planted canary).
		const { repo: scanRepo, batch: scanBatch } = initRepo(dir, env);
		const doctor = join(dir, "stub-doctor.sh");
		writeFileSync(doctor, `#!/bin/sh\nif git diff --cached --no-renames | grep -q "PLANTED_SECRET_CANARY"; then exit 1; fi\nexit 0\n`);
		chmodSync(doctor, 0o755);
		const scanEnv = { ...env, OMP_KIT_BIN: doctor };
		writeFileSync(join(scanRepo, "leak.txt"), "token=PLANTED_SECRET_CANARY\n");
		git(scanBatch, dir, env, "add", scanRepo, "leak.txt");
		const startedScan = Date.now();
		const scan = runFixture(["sh", join(root, "scripts", "pre-commit-secret-scan.sh")], {
			cwd: scanRepo, env: scanEnv, floor_s: 60, label: "secret scan planted",
		});
		expect(sh(scan).out).toContain("BLOCKED");
		expect(scan.rc).toBe(1);
		expect((Date.now() - startedScan) / 1000).toBeLessThan(fixtureDeadlineS(60));

		// An oversized module is refused: the real staged member rejects a
		// staged source file over the cap and passes the small control.
		const { repo: sizeRepo, batch: sizeBatch } = initRepo(dir, env);
		const bigLines = Array.from({ length: 900 }, (_, i) => `export const v${i} = ${i};`).join("\n");
		writeFileSync(join(sizeRepo, "big.ts"), `${bigLines}\n`);
		git(sizeBatch, dir, env, "add", sizeRepo, "big.ts");
		const startedSize = Date.now();
		const big = runFixture(["sh", join(root, "scripts", "check-staged-module-size.sh")], {
			cwd: sizeRepo, env, floor_s: 60, label: "module size oversized",
		});
		expect(big.rc).toBe(1);
		expect(sh(big).out).toContain("REFUSED");
		expect((Date.now() - startedSize) / 1000).toBeLessThan(fixtureDeadlineS(60));
		git(sizeBatch, dir, env, "reset", sizeRepo, "-q", "HEAD", "--", "big.ts");
		writeFileSync(join(sizeRepo, "small.ts"), 'export const ok = 1;\n');
		git(sizeBatch, dir, env, "add", sizeRepo, "small.ts");
		const small = runFixture(["sh", join(root, "scripts", "check-staged-module-size.sh")], {
			cwd: sizeRepo, env, floor_s: 60, label: "module size small",
		});
		expect(small.rc, sh(small).out).toBe(0);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);
test("queue successor skips test tiers", () => {
	const scratch = ownedTmp("releaseongreen-land", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		// Land queue successors (exactParentCandidateGate) reach the gate as
		// `--admission --commit --base` with OMP_KIT_LAND_GATE_ORIGIN=land
		// and no fast env: the repo-side init line must flip those runs to
		// fast-only with no src/land.ts change. The harness evaluates the
		// verbatim product init line, then runs the real run_gate dispatch
		// with stubbed phase bodies (tiers fail loudly if called).
		const gateSrc = readFileSync(join(root, "scripts", "fresh-gate.sh"), "utf8");
		expect(gateSrc).toContain("OMP_KIT_LAND_GATE_ORIGIN");
		const initLine = gateSrc.split("\n").find((l: string) => l.includes("FAST_ONLY=${FRESH_GATE_FAST_ONLY:-0}"));
		expect(initLine).toBeDefined();
		// Interpolated values land verbatim (only literal template text is
		// escape-processed), so the product line needs no escaping here.
		const harnessInit = initLine!;
		const harness = join(dir, "harness.sh");
		writeFileSync(harness, `set -eu
SCRIPT_DIR="${join(root, "scripts")}"
${harnessInit}
# Land passes --admission; flag parsing is existing behavior, mirrored here after init.
ADMISSION=1
${gateFunctions(gateSrc, ["phase_needed", "run_gate"])}
record_phase() {
	printf '%s\\n' "$1" >> "$WORK/ran"
	case "$1" in
		gate_harness|gate_focused) echo "TEST-TIER STUB RAN: $1" >&2; return 1 ;;
	esac
	return 0
}
gate_manifest() { record_phase gate_manifest; }
gate_file_budget_policy() { record_phase gate_file_budget_policy; }
gate_cli_compile() { record_phase gate_cli_compile; }
gate_cli_boot() { record_phase gate_cli_boot; }
gate_harness() { record_phase gate_harness; }
gate_notes() { record_phase gate_notes; }
gate_readme() { record_phase gate_readme; }
gate_staged() { record_phase gate_staged; }
gate_focused() { record_phase gate_focused; }
run_step() { label="$1"; shift; "$@"; }
record_run() { return 0; }
judge_budget() { return 0; }
disk_pressure_flag() { return 0; }
WORK="${dir}/work"
mkdir -p "$WORK"
COMMIT=dummy
BASE=dummy
# A src path keeps both test tiers (harness-gate, focused) genuinely needed,
# so the default run engages them and the land-origin run must skip them.
CHANGED="src/cli.ts tests/cli/loud-stub.test.ts"
run_gate
`);
		const runHarness = (gateEnv: Record<string, string | undefined>): { rc: number | null; out: string } => {
			const result = runFixture(["sh", harness], {
				cwd: dir, env: gateEnv, floor_s: 120, label: "land-origin harness",
			});
			return sh(result);
		};
		// Land origin, no fast env: both tiers skipped, GREEN.
		const land = runHarness({ ...env, OMP_KIT_LAND_GATE_ORIGIN: "land" });
		expect(land.rc, land.out).toBe(0);
		expect(land.out).toContain("SKIP harness-gate: fast-only");
		expect(land.out).toContain("SKIP focused: fast-only");
		expect(land.out).not.toContain("TEST-TIER STUB RAN");
		// Control: no origin, no fast env: the tiers engage and fail loudly.
		const loud = runHarness(env);
		expect(loud.out).toContain("TEST-TIER STUB RAN: gate_harness");
		expect(loud.rc).not.toBe(0);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);
test("fast-only GREEN is not full proof", () => {
	const scratch = ownedTmp("releaseongreen-verdict", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		// A fast-only GREEN admits the publication it was run for but must never be
		// recorded as a full PASS; a called full-GREEN control must still record.
		// The harness runs the real run_gate dispatch plus the real judge_budget
		// token (not stubbed), with a focused-path CHANGED file so both test
		// tiers are genuinely engaged unless fast-only skips them. Tier bodies
		// pass or fail loudly per STUB_TIERS.
		const gateSrc = readFileSync(join(root, "scripts", "fresh-gate.sh"), "utf8");
		expect(gateSrc).toContain("green_completion=\"fast-only\"");
		const initLine = gateSrc.split("\n").find((l: string) => l.includes("FAST_ONLY=${FRESH_GATE_FAST_ONLY:-0}"));
		expect(initLine).toBeDefined();
		const harnessInit = initLine!;
		const harness = join(dir, "harness.sh");
		writeFileSync(harness, `set -eu
SCRIPT_DIR="${join(root, "scripts")}"
${harnessInit}
${gateFunctions(gateSrc, ["phase_needed", "run_gate", "judge_budget"])}
fail() { echo "FAIL: $*" >&2; return 1; }
record_phase() {
	printf '%s\\n' "$1" >> "$WORK/ran"
	case "$1" in
		gate_harness|gate_focused)
			if [ "\${STUB_TIERS:-fail}" = pass ]; then echo "TEST-TIER ENGAGED: $1" >&2; return 0; fi
			echo "TEST-TIER STUB RAN: $1" >&2; return 1 ;;
	esac
	return 0
}
gate_manifest() { record_phase gate_manifest; }
gate_file_budget_policy() { record_phase gate_file_budget_policy; }
gate_cli_compile() { record_phase gate_cli_compile; }
gate_cli_boot() { record_phase gate_cli_boot; }
gate_harness() { record_phase gate_harness; }
gate_notes() { record_phase gate_notes; }
gate_readme() { record_phase gate_readme; }
gate_staged() { record_phase gate_staged; }
gate_focused() { record_phase gate_focused; }
run_step() { label="$1"; shift; "$@"; }
record_run() { return 0; }
disk_pressure_flag() { return 0; }
WORK="${dir}/work"
mkdir -p "$WORK"
COMMIT=dummy
BASE=dummy
CHANGED="src/cli.ts tests/cli/loud-stub.test.ts"
run_gate
`);
		const runHarness = (gateEnv: Record<string, string | undefined>): { rc: number | null; out: string } => {
			const result = runFixture(["sh", harness], {
				cwd: dir, env: gateEnv, floor_s: 120, label: "verdict harness",
			});
			return sh(result);
		};
		const linesOf = (out: string): { green: string | undefined; completion: string | undefined } => ({
			green: out.split("\n").find((l) => l.startsWith("FRESH-GATE: GREEN commit=dummy")),
			completion: out.split("\n").find((l) => l.startsWith("FRESH-GATE: COMPLETION ")),
		});
		const keyFor = (): GateVerdictKey => ({
			schema: VERDICT_SCHEMA, candidate: "dummy",
			tree: "b".repeat(40), base: "c".repeat(40),
			judge: "d".repeat(64), selection: "e".repeat(64), runtime: "f".repeat(64),
			hostClass: "test",
		});
		// Fast-only run: GREEN with the fast-only token; no full-proof record.
		const fast = runHarness({ ...env, FRESH_GATE_FAST_ONLY: "1", STUB_TIERS: "fail" });
		expect(fast.rc, fast.out).toBe(0);
		expect(fast.out).toContain("SKIP harness-gate: fast-only");
		const fastLines = linesOf(fast.out);
		expect(fastLines.green).toBeDefined();
		expect(fastLines.completion).toMatch(/^FRESH-GATE: COMPLETION fast-only ci=\S+$/);
		expect(gateVerdictFromRun({
			key: keyFor(), greenLine: fastLines.green, completionLine: fastLines.completion,
			candidate: "dummy", elapsedMs: 1,
		})).toBeNull();
		// Called full-GREEN control: tiers genuinely run and pass; the exact
		// complete token records a reusable full PASS.
		const full = runHarness({ ...env, STUB_TIERS: "pass" });
		expect(full.rc, full.out).toBe(0);
		expect(full.out).toContain("TEST-TIER ENGAGED: gate_harness");
		expect(full.out).toContain("TEST-TIER ENGAGED: gate_focused");
		const fullLines = linesOf(full.out);
		expect(fullLines.green).toBeDefined();
		expect(fullLines.completion).toMatch(/^FRESH-GATE: COMPLETION complete ci=\S+$/);
		expect(gateVerdictFromRun({
			key: keyFor(), greenLine: fullLines.green, completionLine: fullLines.completion,
			candidate: "dummy", elapsedMs: 1,
		})).not.toBeNull();
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);

test("publish skips test tiers on moved main", async () => {
	const scratch = ownedTmp("releaseongreen-reparent", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		// Source gate: the re-parent rerun binds the fast-only mode and can
		// never spawn a test tier. The planted negative is the exact defect
		// Peach observed as land's child: a direct `bun test` rerun.
		const reparentSrc = readFileSync(join(root, "src/land-reparent.ts"), "utf8");
		expect(reparentSrc).toContain("fast-only");
		expect(reparentSrc).not.toContain('"bun", "test"');
		const { repo, tip, candidate, moved, successor } = movedMainFixture(dir, env);
		// No subprocess seam remains for a test tier: the module spawns no
		// `bun test` child (source gate above) and no remote runner. The
		// behavioral proof that nothing executes lives in the real-land
		// publish test in tests/pipeline/land-reparent.test.ts, which logs
		// every `bun` invocation through a PATH shim.
		const rec = await retestReparentedCandidate(repo, moved, successor, { parent: tip, commit: candidate });
		expect(rec.status, rec.detail).toBe("PASS");
		expect(rec.ran).toBe(0);
		expect(rec.detail).toContain("fast-only");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);

test("publish skips test tiers, refuses a changed diff", async () => {
	const scratch = ownedTmp("releaseongreen-reparent-changed", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		const { repo, tip, candidate, moved, changed } = movedMainFixture(dir, env);
		const rec = await retestReparentedCandidate(repo, moved, changed, { parent: tip, commit: candidate });
		expect(rec.status, rec.detail).toBe("FAIL");
		expect(rec.detail).toContain("does not carry the reviewed patch");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);

test("publish skips test tiers, missing reviewed binding refuses", async () => {
	const scratch = ownedTmp("releaseongreen-reparent-unbound", { root: runRoot });
	const dir = scratch.path;
	const env = fixtureGitEnv(dir);
	try {
		// Counter-check: the reviewed binding is required, so a call site
		// that omits it fails closed instead of claiming an unverified PASS.
		const { repo, moved, successor } = movedMainFixture(dir, env);
		const rec = await retestReparentedCandidate(repo, moved, successor, undefined as unknown as ReviewedPatch);
		expect(rec.status, rec.detail).toBe("FAIL");
		expect(rec.detail).toContain("missing the reviewed patch binding");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);
