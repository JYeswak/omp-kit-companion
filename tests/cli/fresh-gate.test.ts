import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeBundledHarness } from "./release-manifest-fixture.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { copyTreeSync } from "./fixture-copy.ts";
import { AMPLE, SKIP_BUDGET, candidateRepo, gate, gateFunctions, root, scratchRoot } from "./fresh-gate.helpers.ts";

function fixture(): string {
	const dir = ownedTmp("fresh-gate-test", { root: scratchRoot }).path;
	writeFileSync(join(dir, ".owner"), `pid=${process.pid}\nlabel=fresh-gate-test\nrepo=${root}\ncreated=${new Date().toISOString()}\n`);
	mkdirSync(join(dir, "rules"));
	mkdirSync(join(dir, "scripts"));
	for (const name of ["rules/bash-glob-silenced.md", "scripts/build-manifest.sh", "scripts/rule-class.ts"]) {
		copyTreeSync(join(root, name), join(dir, name));
	}
	writeBundledHarness(dir);
	return dir;
}


test.each([0, 1, 76])("ADMISSIONCLOCK1 preserves phase outcomes without an orphan timing ledger (rc %i)", (stageRc) => {
	const scratch = ownedTmp("admission-clock", { root: scratchRoot });
	try {
		const source = readFileSync(join(root, "scripts/fresh-gate.sh"), "utf8");
		const probe = join(scratch.path, "probe.sh");
		const roster = ["manifest", "file-budget-policy", "cli-compile", "cli-boot", "notes", "readme", "staged"];
		writeFileSync(probe, `set -eu
${gateFunctions(source, ["fail", "run_step", "phase_needed", "run_admission"])}
leaf() { printf 'ran %s\\n' "$1"; }
gate_manifest() { leaf manifest; }
gate_file_budget_policy() { leaf file-budget-policy; }
gate_cli_compile() { leaf cli-compile; }
gate_cli_boot() { leaf cli-boot; }
gate_notes() { leaf notes; }
gate_readme() { leaf readme; }
gate_staged() { leaf staged; return "$STAGE_RC"; }
capsule_stage() { printf 'capsule %s: ' "$1" >&2; cat "$2" >&2; }
if [ "$ADMISSION" = 1 ]; then run_admission; else run_step staged gate_staged; fi
`);
		const execute = (admission: boolean) => {
			const work = join(scratch.path, admission ? "admission" : "ordinary");
			mkdirSync(work);
			const result = runSync(["/bin/sh", probe], { env: {
				...process.env, WORK: work, ADMISSION: admission ? "1" : "0",
				CHANGED: "src/land.ts", COMMIT: "candidate", BASE: "parent", STAGE_RC: String(stageRc),
			}, deadline_s: fixtureDeadlineS(10) });
			const ledger = join(work, "gate-phases.jsonl");
			return { rc: result.rc, stdout: Buffer.from(result.stdout).toString(),
				stderr: Buffer.from(result.stderr).toString(),
				records: existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").map((row) => JSON.parse(row)) : [] };
		};
		const ordinary = execute(false);
		expect(ordinary.rc).toBe(stageRc);
		expect(ordinary.records).toEqual([expect.objectContaining({
			stage: "staged", rc: stageRc, phase_basis: "wall-partition", wall_ms: expect.any(Number),
		})]);
		const admission = execute(true);
		expect(admission.rc).toBe(stageRc === 0 ? 0 : 1);
		const stageOutput = stageRc === 0 ? "GREEN staged\n" : "";
		expect(admission.stdout).toBe(
			roster.slice(0, -1).map((name) => `== ${name}\nran ${name}\nGREEN ${name}\n`).join("") +
			`== staged\nran staged\n${stageOutput}` +
			(stageRc === 0 ? "FRESH-GATE: ADMISSION PASS commit=candidate base=parent\n" : ""),
		);
		expect(admission.stderr).toBe(stageRc === 0 ? "" :
			`${stageRc === 76 ? "UNQUALIFIED" : "RED"} staged producer_rc=${stageRc}\ncapsule staged: ran staged\n` +
			"FRESH-GATE: RED: required admission check staged refused the candidate\n");
		expect(admission.records).toEqual([]);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1_000);

test("PUSHCHECK1 a failed fast phase prints its terminal line with the phase and a durable log path, and the log exists", () => {
	const scratch = ownedTmp("pushcheck-gate", { root: scratchRoot });
	try {
		const source = readFileSync(join(root, "scripts/fresh-gate.sh"), "utf8");
		const helper = gateFunctions(readFileSync(join(root, "scripts/fresh-gate-phase-log.sh"), "utf8"), ["retain_phase_log", "failed_phase_terminal"]);
		const probe = join(scratch.path, "probe.sh");
		const logs = join(scratch.path, "logs");
		const work = join(scratch.path, "work");
		writeFileSync(probe, `set -eu
${helper}${gateFunctions(source, ["run_gate"])}
SCRIPT_DIR=$1
WORK=$2
mkdir -p "$WORK" "$SCRIPT_DIR/scripts"
printf 'print("{}")\\n' > "$SCRIPT_DIR/suite-metrics.py"
COMMIT=0123456789abcdef
FAST_ONLY=1
gate_judge_id=stub
disk_pressure_flag() { :; }
phase_needed() { [ "$1" = staged ]; }
run_step() { label=$1; printf 'phase %s failed without verdict\\n' "$label" > "$WORK/$label.log"; return 2; }
judge_budget() { :; }
record_run() { :; }
gate_manifest() { :; }
gate_file_budget_policy() { :; }
gate_cli_compile() { :; }
gate_cli_boot() { :; }
gate_harness() { :; }
gate_notes() { :; }
gate_readme() { :; }
gate_staged() { :; }
gate_focused() { :; }
rc=0
run_gate || rc=$?
exit "$rc"
`);
		const result = runSync(["/bin/sh", probe, scratch.path, work], { env: {
			...process.env, ROOT: scratch.path, FRESH_GATE_REPO: scratch.path, FRESH_GATE_LOG_DIR: logs,
		}, deadline_s: fixtureDeadlineS(15) });
		const out = Buffer.from(result.stdout).toString() + Buffer.from(result.stderr).toString();
		expect(result.rc, out).toBe(2);
		const line = out.split("\n").find((row) => row.startsWith("FRESH-GATE: RED: phase=staged "));
		expect(line, out).toBeDefined();
		const logPath = /log=(\S+)/.exec(line ?? "")?.[1];
		expect(logPath, out).toBeDefined();
		expect(existsSync(logPath ?? ""), `log missing: ${logPath ?? ""}\n${out}`).toBe(true);
		expect(readFileSync(logPath ?? "", "utf8")).toContain("phase staged failed without verdict");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

// Manifest tests isolate manifest behavior from compile/harness work.
// The test-local Bun shim supplies fixture classifications, then stops at the
// first downstream Bun command; regex-budget.test.ts exercises RX1 by default.
// A healthy sbh stand-in keeps the host's disk pressure out of them: under real pressure the gate's
// pressure flag first du-scans the caller checkout's var/agent-tmp (2.8 s for its first 200 owners on
// 2026-10-30), which pushed a direct run past bun's 5 s default. SAVEFIRST1 below proves the flag
// itself with its own sbh stand-in.
function manifestTestEnv(dir: string): Record<string, string> {
	// Full-suite exports have no predecessor history. Give this manifest-only
	// fixture its own real baseline so the next gate phase reaches the Bun
	// stop marker without weakening production's missing-baseline refusal.
	const repo = candidateRepo({ dir, env: {} });
	mkdirSync(join(repo, ".github"));
	copyTreeSync(join(root, ".github/test-budget.json"), join(repo, ".github/test-budget.json"));
	const identity = ["-c", "user.name=fresh-gate test", "-c", "user.email=fresh-gate@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"];
	for (const args of [["add", ".github/test-budget.json"], [...identity, "commit", "-q", "-m", "[test] manifest budget baseline"], [...identity, "commit", "-q", "--allow-empty", "-m", "[test] manifest candidate"]]) {
		const result = runSync(["git", "-C", repo, ...args], { deadline_s: 10 });
		if (result.rc !== 0) throw new Error(`manifest budget baseline: ${new TextDecoder().decode(result.stderr)}`);
	}
	const fakeBin = join(dir, "bin");
	mkdirSync(fakeBin);
	const fakeBun = join(fakeBin, "bun");
	writeFileSync(fakeBun, `#!/bin/sh
case "$*" in
  *scripts/rule-class.ts*) printf 'bash-glob-silenced\\ttripwire\\n' ;;
  *)
    echo "fresh-gate.test: stopped after manifest verification" >&2
    exit 99
    ;;
esac
`);
	chmodSync(fakeBun, 0o755);
	writeFileSync(join(fakeBin, "sbh"), "#!/bin/sh\nexit 0\n");
	chmodSync(join(fakeBin, "sbh"), 0o755);
	return { ...SKIP_BUDGET, PATH: `${fakeBin}:${process.env.PATH ?? ""}`, FRESH_GATE_REPO: repo };
}
// FIXEDENV1: the gate pins PATH from its own scripts/fixed-env.sh, so a caller PATH cannot select tools.
// The manifest cases run a fixture-owned copy of the gate whose policy puts the fixture bin first;
// production policy is unchanged and fixed-env.test.ts proves callers cannot override it.
function pinnedGate(dir: string): string {
	const copy = join(dir, "gate-copy");
	// OVNFSCOPY2 (ompkit-b2b9b): Bun's recursive cpSync from an ovnfs checkout throws ENOTSUP at the
	// first nested subdirectory (copyfile scripts/__pycache__), so copy entry by entry with plain
	// reads and writes like OVNFSCOPY1's copyTreeSync.
	copyTreeSync(join(root, "scripts"), join(copy, "scripts"));
	copyTreeSync(join(root, ".github"), join(copy, ".github")); // the gate reads its test budget beside scripts/
	const judging = runSync(["python3", "-B", "-m", "suite-metrics", "judging-files"], {
		env: { ...process.env, PYTHONPATH: join(root, "scripts") }, deadline_s: fixtureDeadlineS(10),
	});
	if (judging.rc !== 0 || judging.timed_out || judging.killed || judging.truncated)
		throw new Error(`manifest judging inputs: ${new TextDecoder().decode(judging.stderr)}`);
	for (const name of new TextDecoder().decode(judging.stdout).trim().split("\n")) {
		const target = join(copy, name);
		if (existsSync(target)) continue; // scripts/ and .github/ were already copied, not linked.
		mkdirSync(join(target, ".."), { recursive: true });
		copyTreeSync(join(root, name), target);
	}
	const policy = readFileSync(join(root, "scripts/fixed-env.sh"), "utf8");
	// TOOL1 left fixed-env.sh with two PATH assignments: the pinned tool order, then the Studio test-role
	// prepend that runs when $HOME/.local/share/omp-kit/test-role/active/bin exists. Rewriting only the
	// first let a real role bin on a worker shadow the fixture's fake bun, so the gate never reached the
	// fixture's stop marker. The fixture copy puts its own bin first in EVERY assignment, which owns the
	// role seam without touching production policy.
	const assignments = policy.match(/^[ \t]*PATH="/gm) ?? [];
	if (assignments.length === 0) throw new Error("fixed-env.sh PATH line moved");
	if (!policy.includes('test-role/active/bin')) throw new Error("fixed-env.sh test-role PATH line moved");
	writeFileSync(join(copy, "scripts/fixed-env.sh"), policy.replace(/^([ \t]*)PATH="/gm, `$1PATH="${join(dir, "bin")}:`));
	return join(copy, "scripts/fresh-gate.sh");
}



function run(script: string, args: string[], extraEnv: Record<string, string> = {}) {
	return Bun.spawnSync(["sh", script, ...args], { cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...extraEnv } });
}

test("fresh gate refuses an edited rule with a stale manifest", () => {
	const dir = fixture();
	try {
		const rule = join(dir, "rules/bash-glob-silenced.md");
		writeFileSync(join(dir, "MANIFEST.tsv"), "name\tsha256\tclass\tpack\n");
		writeFileSync(rule, readFileSync(rule, "utf8") + "\nStale manifest plant.\n");
		const env = manifestTestEnv(dir);
		const result = run(pinnedGate(dir), ["--archive-dir", dir, "--changed-file", "rules/bash-glob-silenced.md"], env);
		const output = result.stdout.toString() + result.stderr.toString();
		expect(result.exitCode).not.toBe(0);
		expect(output).toContain("build-manifest --check: FAIL");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(60) * 1_000);


test("fresh gate validates the package-time manifest for rule-only edits", () => {
	const dir = fixture();
	try {
		const rule = join(dir, "rules/bash-glob-silenced.md");
		const editedRule = readFileSync(rule, "utf8") + "\nPackage-time manifest plant.\n";
		writeFileSync(rule, editedRule);
		const env = manifestTestEnv(dir);
		const result = run(pinnedGate(dir), ["--archive-dir", dir, "--changed-file", "rules/bash-glob-silenced.md"], env);
		const output = result.stdout.toString() + result.stderr.toString();
		expect(result.exitCode).not.toBe(0);
		expect(output).toContain("GREEN manifest");
		expect(output).toContain("fresh-gate.test: stopped after manifest verification");
		const expectedHash = createHash("sha256").update(editedRule).digest("hex");
		expect(readFileSync(join(dir, "MANIFEST.tsv"), "utf8")).toContain(`bash-glob-silenced\t${expectedHash}\ttripwire\t`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(60) * 1_000);

test("archive manifest preserves glob order, exact rule hashes, pack tolerance and the first invalid class", () => {
	const tmp = ownedTmp("archive-manifest", { root: scratchRoot, bead: "ompkit-92dci" });
	try {
		const dir = tmp.path;
		mkdirSync(join(dir, "rules"));
		mkdirSync(join(dir, "bin"));
		const ruleBytes = ["alpha\r\n", "zulu\n"];
		const names = ["alpha rule", "zulu"];
		for (const [i, name] of names.entries()) writeFileSync(join(dir, "rules", `${name}.md`), ruleBytes[i]!);
		const bun = join(dir, "bin", "bun");
		writeFileSync(bun, "#!/bin/sh\nprintf '%s\\n' \"$CLASSES\"\n", { mode: 0o755 });
		const probe = join(dir, "probe.sh");
		writeFileSync(probe, `set -eu\n${gateFunctions(readFileSync(gate, "utf8"), ["gate_manifest"])}\ngate_manifest\n`);
		const valid = "zulu\talways\nalpha rule\ttripwire";
		const runManifest = (CLASSES: string) => run(probe, [], {
			ARCHIVE_DIR: dir, WORK: dir, PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, CLASSES, LC_ALL: "C",
		});
		const manifest = join(dir, "MANIFEST.tsv");
		const expected = names.map((name, i) => `${name}\t${createHash("sha256").update(ruleBytes[i]!).digest("hex")}\t${i ? "always" : "tripwire"}`);
		const generated = runManifest(valid);
		expect(generated.exitCode).toBe(0);
		const rows = readFileSync(manifest, "utf8").trimEnd().split("\n");
		expect(rows).toEqual(["name\tsha256\tclass\tpack", ...expected.map(row => `${row}\t${rows[1]?.split("\t")[3]}`)]);
		expect(rows[1]?.split("\t")[3]).toMatch(/^uncommitted-\d{4}-\d{2}-\d{2}$/);
		const packed = `${rows[0]}\n${expected.map(row => `${row}\texisting-pack`).join("\n")}\n`;
		writeFileSync(manifest, packed);
		expect(runManifest(valid).exitCode).toBe(0);
		expect(readFileSync(manifest, "utf8")).toBe(packed);
		const bad = runManifest("zulu\tbad\nalpha rule\tbad");
		expect(bad.exitCode).toBe(1);
		expect(bad.stderr.toString()).toBe("manifest generation: FAIL: no valid class for alpha rule (got 'bad')\n");
		const missing = runManifest("zulu\talways");
		expect(missing.exitCode).toBe(1);
		expect(missing.stderr.toString()).toBe("manifest generation: FAIL: no valid class for alpha rule (got '')\n");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1_000);

test("scratch skip prints NOT JUDGED while other skips keep SKIPPED", () => {
	const script = readFileSync(gate, "utf8");
	const start = script.indexOf("print_budget_skip() {");
	expect(start).toBeGreaterThan(-1);
	const end = script.indexOf("\n}\n", start);
	expect(end).toBeGreaterThan(start);
	const fn = script.slice(start, end + 3);
	const probe = join(scratchRoot, `skip-probe-${process.pid}.sh`);
	writeFileSync(probe, fn + "\nprint_budget_skip\n");
	try {
		const scratch = Bun.spawnSync(["sh", probe], { env: { ...process.env, FRESH_GATE_SKIP_REGEX: "scratch measurement ref; main pushes still judged" }, stdout: "pipe", stderr: "pipe" });
		expect(scratch.exitCode).toBe(0);
		expect(scratch.stdout.toString()).toContain("regex-budget: NOT JUDGED (scratch measurement ref; main pushes still judged)");
		const other = Bun.spawnSync(["sh", probe], { env: { ...process.env, FRESH_GATE_SKIP_REGEX: "manifest fixture does not assess regex cost" }, stdout: "pipe", stderr: "pipe" });
		expect(other.stdout.toString()).toContain("focused regex-budget: SKIPPED");
		expect(other.stdout.toString()).not.toContain("NOT JUDGED");
	} finally {
		rmSync(probe, { force: true });
	}
});

test("focused selection skips deleted suites, fails a closed deleted shell entry point, and still runs modified ones", () => {
	const script = readFileSync(gate, "utf8");
	const dir = fixture();
	try {
		mkdirSync(join(dir, "tests/cli"), { recursive: true });
		writeFileSync(join(dir, "tests/cli/kept.test.ts"), "");
		writeFileSync(join(dir, "scripts/kept.sh"), "#!/bin/sh\n");
		writeFileSync(join(dir, "MANIFEST.tsv"), "name\tsha256\tclass\tpack\n");
	const fakeBin = join(dir, "bin");
	mkdirSync(fakeBin);
	writeFileSync(join(fakeBin, "shellcheck"), "#!/bin/sh\n[ -e \"$1\" ] || { echo \"shellcheck: missing $1\" >&2; exit 2; }\necho \"SHELLCHECK $1\"\n");
	chmodSync(join(fakeBin, "shellcheck"), 0o755);
	writeFileSync(join(fakeBin, "docker"), "#!/bin/sh\n# fake docker: emulate the no-bind-mount pinned runner (create/cp/start/rm, never run -v).\necho \"$*\" >> \"$DOCKER_ARGV_LOG\"\nif [ \"$1\" = \"image\" ]; then echo \"fake image present\"; exit 0; fi\nif [ \"$1\" = \"pull\" ]; then echo \"fake pull ok\"; exit 0; fi\nif [ \"$1\" = \"create\" ]; then\n  file=\"\"\n  for arg in \"$@\"; do case \"$arg\" in /archive/*) file=\"$arg\" ;; esac; done\n  echo \"$file\" > \"$DOCKER_STATE_FILE\"\n  echo \"fakecid001\"\n  exit 0\nfi\nif [ \"$1\" = \"cp\" ]; then exit 0; fi\nif [ \"$1\" = \"start\" ]; then\n  echo \"DOCKER-SHELLCHECK $(cat \"$DOCKER_STATE_FILE\")\"\n  exit 0\nfi\nif [ \"$1\" = \"rm\" ]; then exit 0; fi\necho \"fake docker: unexpected $*\" >&2; exit 2\n");
	chmodSync(join(fakeBin, "docker"), 0o755);
		const probe = join(dir, "focused-probe.sh");
		// The real selector and gate_focused; only the bun test run is a stand-in that checks its argv exists.
		writeFileSync(probe, `run_affected_tests() { for f in "$@"; do [ -e "$ARCHIVE_DIR/$f" ] || { echo "bun test: missing $f" >&2; return 1; }; echo "RAN $f"; done; }\n${gateFunctions(script, ["select_affected_tests", "test_workers", "changed_code", "deleted_code", "expand_changed_with_importers", "apply_ci_only", "record_run", "gate_focused"])}gate_focused\n`);
		const focused = (changed: string) => Bun.spawnSync(["sh", probe], {
			env: { ...process.env, ...SKIP_BUDGET, PATH: `${fakeBin}:${process.env.PATH ?? ""}`, ARCHIVE_DIR: dir, SCRIPT_DIR: join(root, "scripts"), CHANGED: changed, FRESH_GATE_LEDGER: "", WORK: dir, DOCKER_ARGV_LOG: join(dir, "docker-argv.log"), DOCKER_STATE_FILE: join(dir, "docker-state") },
			stdout: "pipe", stderr: "pipe",
		});
		const deleted = focused("tests/cli/gone.test.ts\nscripts/gone.sh");
		const deletedOut = deleted.stdout.toString() + deleted.stderr.toString();
		// ompkit-1ra0d.66: a deleted shell entry point with no tip importer and
		// no covering rule fails closed instead of passing untested.
		expect(deleted.exitCode).toBe(1);
		expect(deletedOut).not.toContain("missing");
		expect(deletedOut).toContain("focused: tests/cli/gone.test.ts deleted in range; not run");
		expect(deletedOut).toContain("focused suites: none selected for changed paths");
		expect(deletedOut).toContain("FRESH-GATE: REFUSED reason=NO_AFFECTED_TESTS code=scripts/gone.sh:");
		const mixed = focused("tests/cli/gone.test.ts\ntests/cli/kept.test.ts\nscripts/gone.sh\nscripts/kept.sh");
		const mixedOut = mixed.stdout.toString() + mixed.stderr.toString();
		expect(mixed.exitCode).toBe(0);
		expect(mixedOut).toContain("RAN tests/cli/kept.test.ts");
	expect(mixedOut).toContain("DOCKER-SHELLCHECK /archive/scripts/kept.sh");
		// DOCKERMOUNTWEDGE1: the verdict must arrive without any bind mount.
		const argvLog = readFileSync(join(dir, "docker-argv.log"), "utf8");
		expect(argvLog).toContain("create ");
		expect(argvLog).toContain("start ");
		expect(argvLog).toContain("rm -f fakecid001");
		expect(argvLog).not.toContain(" -v ");
		expect(mixedOut).not.toContain("RAN tests/cli/gone.test.ts");
		expect(mixedOut).not.toContain("missing");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

test("focused shellcheck refuses an A && B || C guard through the pinned runner", () => {
	const script = readFileSync(gate, "utf8");
	const dir = fixture();
	try {
		writeFileSync(join(dir, "scripts/bad.sh"), "#!/bin/sh\nset -u\nx=\"${1:-}\"\ny=\"${2:-}\"\n[ -n \"$x\" ] && [ -n \"$y\" ] || { echo \"need x and y\" >&2; exit 2; }\n");
		writeFileSync(join(dir, "scripts/good.sh"), "#!/bin/sh\nexit 0\n");
		// good.sh is product code: a suite that names it keeps the push from NO_AFFECTED_TESTS.
		mkdirSync(join(dir, "tests/cli"), { recursive: true });
		writeFileSync(join(dir, "tests/cli/good.test.sh"), "#!/bin/sh\nsh \"$ROOT/scripts/good.sh\"\n");
		writeFileSync(join(dir, "MANIFEST.tsv"), "name\tsha256\tclass\tpack\n");
		const fakeBin = join(dir, "bin");
		mkdirSync(fakeBin);
		writeFileSync(join(fakeBin, "shellcheck"), "#!/bin/sh\necho \"SHELLCHECK $1\"\n");
		chmodSync(join(fakeBin, "shellcheck"), 0o755);
		writeFileSync(join(fakeBin, "docker"), "#!/bin/sh\n# fake docker: emulate pinned v0.9.0, which refuses A && B || C (SC2015) where newer builds stay silent.\necho \"$*\" >> \"$DOCKER_ARGV_LOG\"\nif [ \"$1\" = \"image\" ]; then echo \"fake image present\"; exit 0; fi\nif [ \"$1\" = \"pull\" ]; then echo \"fake pull ok\"; exit 0; fi\nif [ \"$1\" = \"create\" ]; then\n  file=\"\"\n  for arg in \"$@\"; do case \"$arg\" in /archive/*) file=\"$arg\" ;; esac; done\n  echo \"$file\" > \"$DOCKER_STATE_FILE\"\n  echo \"fakecid002\"\n  exit 0\nfi\nif [ \"$1\" = \"cp\" ]; then exit 0; fi\nif [ \"$1\" = \"start\" ]; then\n  file=\"$(cat \"$DOCKER_STATE_FILE\")\"\n  real=\"$FAKE_ARCHIVE${file#/archive}\"\n  if grep -q '|| {' \"$real\" 2>/dev/null; then echo \"DOCKER-SHELLCHECK $file: SC2015 (info): A && B || C is not if-then-else\" >&2; exit 1; fi\n  echo \"DOCKER-SHELLCHECK $file: clean\"\n  exit 0\nfi\nif [ \"$1\" = \"rm\" ]; then exit 0; fi\necho \"fake docker: unexpected $*\" >&2; exit 2\n");
		chmodSync(join(fakeBin, "docker"), 0o755);
		const probe = join(dir, "focused-probe.sh");
		writeFileSync(probe, `set -e\nprint_budget_skip() { echo "BUDGET-SKIP"; }\nrun_affected_tests() { for f in "$@"; do [ -e "$ARCHIVE_DIR/$f" ] || { echo "bun test: missing $f" >&2; return 1; }; echo "RAN $f"; done; }\n${gateFunctions(script, ["select_affected_tests", "test_workers", "changed_code", "deleted_code", "expand_changed_with_importers", "apply_ci_only", "record_run", "gate_focused"])}gate_focused\n`);
		const focused = (changed: string) => Bun.spawnSync(["sh", probe], {
			env: { ...process.env, ...SKIP_BUDGET, PATH: `${fakeBin}:${process.env.PATH ?? ""}`, ARCHIVE_DIR: dir, FAKE_ARCHIVE: dir, SCRIPT_DIR: join(root, "scripts"), CHANGED: changed, FRESH_GATE_LEDGER: "", WORK: dir, DOCKER_ARGV_LOG: join(dir, "docker-argv.log"), DOCKER_STATE_FILE: join(dir, "docker-state") },
			stdout: "pipe", stderr: "pipe",
		});
		const bad = focused("scripts/bad.sh");
		const badOut = bad.stdout.toString() + bad.stderr.toString();
		expect(bad.exitCode).not.toBe(0);
		expect(badOut).toContain("SC2015");
		const good = focused("scripts/good.sh");
		expect(good.exitCode).toBe(0);
		expect(good.stdout.toString()).toContain("DOCKER-SHELLCHECK /archive/scripts/good.sh: clean");
		// DOCKERMOUNTWEDGE1: the refusal must arrive without any bind mount.
		const argvLog2 = readFileSync(join(dir, "docker-argv.log"), "utf8");
		expect(argvLog2).toContain("create ");
		expect(argvLog2).toContain("rm -f fakecid002");
		expect(argvLog2).not.toContain(" -v ");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);


test("fresh gate selftest refuses a deleted CLI boot check", () => {
	const dir = fixture();
	try {
		const mutant = join(dir, "scripts/fresh-gate-mutant.sh");
		const source = readFileSync(gate, "utf8");
		const deleted = source.replace(/\ngate_cli_boot\(\) \{[\s\S]*?\n\}\n/, "\n");
		expect(deleted).not.toBe(source);
		writeFileSync(mutant, deleted);
		copyTreeSync(join(root, "scripts/fixed-env.sh"), join(dir, "scripts/fixed-env.sh")); // FIXEDENV1: the gate sources its sibling policy
		copyTreeSync(join(root, "scripts/fresh-gate-phase-log.sh"), join(dir, "scripts/fresh-gate-phase-log.sh")); // PHASELOG1: the gate sources its phase-log sibling too
		chmodSync(mutant, 0o755);
		const result = run(mutant, ["--selftest"]);
		const output = result.stdout.toString() + result.stderr.toString();
		expect(result.exitCode).not.toBe(0);
		expect(output).toContain("gate_cli_boot");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("fresh gate selftest refuses a deleted gate function", () => {
	const dir = fixture();
	try {
		const mutant = join(dir, "scripts/fresh-gate-mutant.sh");
		const source = readFileSync(gate, "utf8");
		const deleted = source.replace(/\ngate_harness\(\) \{[\s\S]*?\n\}\n/, "\n");
		expect(deleted).not.toBe(source);
		writeFileSync(mutant, deleted);
		copyTreeSync(join(root, "scripts/fixed-env.sh"), join(dir, "scripts/fixed-env.sh")); // FIXEDENV1: the gate sources its sibling policy
		copyTreeSync(join(root, "scripts/fresh-gate-phase-log.sh"), join(dir, "scripts/fresh-gate-phase-log.sh")); // PHASELOG1: the gate sources its phase-log sibling too
		chmodSync(mutant, 0o755);
		const result = run(mutant, ["--selftest"]);
		const output = result.stdout.toString() + result.stderr.toString();
		expect(result.exitCode).not.toBe(0);
		expect(output).toContain("gate_harness");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ---- SAVEFIRST1 (ompkit-774u.16): sbh pressure flags a save, physical bytes decide it ----------------
// The gate's real functions run against the real `omp-kit heavy` with private config/state; only sbh
// is a stand-in, and pressure below the physical floor comes from a real small filesystem.

// ---- CIGATE1 (ompkit-v66l.27.1): the push runs the tests its diff affects, or refuses ---------------
// The real selector, disk floor, heavy and bun test run against a small exact-tree fixture; src is the
// checkout's (heavy runs from it), the code under test lives in lib/ so the fixture owns its edits.


test("CIGATE1 shards: K is a quarter of the cores, 2..8, or an explicit positive override", () => {
	const source = readFileSync(gate, "utf8");
	const dir = ownedTmp("fresh-gate-workers", { root: scratchRoot }).path;
	try {
		const probe = join(dir, "probe.sh");
		writeFileSync(probe, `${gateFunctions(source, ["test_workers"])}test_workers\n`);
		const k = (override: string) => Bun.spawnSync(["sh", probe], { env: { ...process.env, FRESH_GATE_TEST_WORKERS: override }, stdout: "pipe" }).stdout.toString().trim();
		const cores = Number(Bun.spawnSync(["getconf", "_NPROCESSORS_ONLN"], { stdout: "pipe" }).stdout.toString().trim());
		// GATEWIDTH2 (ompkit-ohu7f): the clamp was 4, tuned for 8-core laptops; on the 32-core Studio the
		// focused stage was 244 s of a 255 s gate at 4 workers. What this row must keep catching is an
		// unbounded, zero or ignored width - not the number 4 itself.
		expect(k("")).toBe(String(Math.min(8, Math.max(2, Math.floor(cores / 4)))));
		expect(k("0")).toBe(k(""));
		expect(k("x3")).toBe(k(""));
		expect(k("5")).toBe("5");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});



test("CIGATE1: the disk floor reads statfs and refuses unreadable space with a typed reason", () => {
	const floor = (dir: string) => Bun.spawnSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", join(root, "scripts/gate-disk-floor.ts"), dir], { stdout: "pipe", stderr: "pipe" });
	const missing = floor(join(scratchRoot, `no-such-dir-${process.pid}`));
	expect(missing.exitCode).toBe(69);
	expect(missing.stderr.toString()).toContain("FRESH-GATE: REFUSED reason=DISK_OBSERVER_UNAVAILABLE observer=statfs");
	const here = floor(root);
	if (AMPLE) {
		expect(here.exitCode).toBe(0);
		expect(here.stdout.toString()).toContain("disk-floor: OK free_bytes=");
	} else {
		expect(here.exitCode).toBe(1);
		expect(here.stderr.toString()).toContain("reason=DISK_BELOW_FLOOR need=10G");
	}
});





test("hecp: fresh-gate preserves an explicit case root and forces no location default", () => {
	const script = readFileSync(gate, "utf8");
	const start = script.indexOf("setup_case_env() {");
	expect(start).toBeGreaterThan(-1);
	const end = script.indexOf("\n}\n", start);
	expect(end).toBeGreaterThan(start);
	const fn = script.slice(start, end + 3);
	mkdirSync(scratchRoot, { recursive: true });
	const probe = join(scratchRoot, `hecp-case-env-${process.pid}.sh`);
	writeFileSync(probe, fn + "\nsetup_case_env\n" + "if [ -n \"${OMP_KIT_CASE_CWD+set}\" ]; then printf \"CASE_CWD=%s\\n\" \"$OMP_KIT_CASE_CWD\"; else printf \"CASE_CWD_UNSET\\n\"; fi\n");
	try {
		// An explicit caller override (e.g. pre-push-gate) passes through untouched.
		const explicit = Bun.spawnSync(["sh", probe], { env: { ...process.env, OMP_KIT_CASE_CWD: "/caller/repo" }, stdout: "pipe", stderr: "pipe" });
		expect(explicit.exitCode).toBe(0);
		expect(explicit.stdout.toString()).toContain("CASE_CWD=/caller/repo");
		// Without an override no location-dependent default is forced: the harness
		// hermetic root applies, so the verdict cannot depend on where the archive
		// was extracted.
		const cleanEnv: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) {
			if (value !== undefined && key !== "OMP_KIT_CASE_CWD") cleanEnv[key] = value;
		}
		const implicit = Bun.spawnSync(["sh", probe], { cwd: scratchRoot, env: cleanEnv, stdout: "pipe", stderr: "pipe" });
		expect(implicit.exitCode).toBe(0);
		expect(implicit.stdout.toString()).toContain("CASE_CWD_UNSET");
	} finally {
		rmSync(probe, { force: true });
	}
});

afterAll(() => cleanupAllOwnedTmp());
