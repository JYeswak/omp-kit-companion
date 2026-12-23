import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { configure, fixture, invoke } from "./heavy-fixtures.ts";
import { hostPreflight, releaseShellArg } from "./release-local-fixture.ts";

afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const HELPER = process.env.RELEASE_LOAD_WAIT ?? join(ROOT, "scripts/release-load-wait.sh");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test.concurrent("RELEASELANE1: a due cut on the release lane admits under the planted killer load", async () => {
	// ompkit-1i33x: autocut started 0.2.209 twice with a main-role PASS on the tree and both cuts died in the
	// preflight probe: `deferred: LOAD1 98.26 exceeds 80.00 (32 cores x 2.5) (--no-wait)` and `LOAD1 155.30 ...`.
	// Admission is load-independent since ompkit-x9msas.40 (ordinary work admits at any load, pinned by
	// RELPRIORITY1), so the release lane must admit at those exact killer loads; release-local.sh probes with
	// `--lane release` and tolerates a LOAD1 deferral from an older installed binary, while any other refusal
	// still stops the cut.
	const root = fixture();
	configure(root, { slots: 1 });
	for (const load1 of ["98.26", "155.30"]) {
		const release = await invoke(root, ["heavy", "--lane", "release", "--no-wait", "--label", "release-preflight", "--", "printf", "admitted"], { OMP_KIT_HEAVY_FAKE_LOAD1: load1 });
		expect(release.code, release.stderr).toBe(0);
		expect(release.stdout).toBe("admitted");
	}
}, fixtureDeadlineS(30) * 1000);

// J-2026-12-19-70: load is diagnostic only and never blocks, delays or refuses a release. Only real capacity
// admission (disk, locks, slots, observer errors) refuses the cut. The helper harness mirrors release-local.sh's
// capacity-admission caller lines: source helper, release_lane_probe, then the caller's own die on admit_rc.
function probeHarness(label: string) {
	const work = realpathSync(ownedTmp(label, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin"), calls = join(work, "calls"), outFile = join(work, "probe.out");
	const argsFile = join(work, "args"), observerFile = join(work, "observer");
	mkdirSync(bin);
	const stub = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
	// A stub python3 that always says the machine load is above the retired 3.75x ceiling, and a stub sleep
	// that fails: any load polling or sleeping in the release path fails this harness.
	stub("python3", `printf 'python3 %s\\n' "$*" >> ${releaseShellArg(calls)}\nexit 1`);
	stub("sleep", `printf 'sleep %s\\n' "$*" >> ${releaseShellArg(calls)}\nexit 1`);
	stub("omp-kit", `printf '%s' "$OMP_KIT_DISK_OBSERVER" > ${releaseShellArg(observerFile)}
printf '%s' "$*" > ${releaseShellArg(argsFile)}
cat "$FAKE_OUT" >&2
exit "$FAKE_RC"`);
	const harness = join(work, "probe.sh");
	writeFileSync(harness, `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
bounded() { shift; "$@"; }
. ${releaseShellArg(HELPER)}
release_lane_probe
[ "$admit_rc" -eq 0 ] || die "heavy admission probe failed (rc $admit_rc): $(printf '%s' "$admit_out" | tail -n 3)"
printf 'admit_rc=%s\\n' "$admit_rc"
`);
	const attempt = (rc: number, output: string) => {
		writeFileSync(outFile, `${output}\n`);
		rmSync(calls, { force: true }); rmSync(argsFile, { force: true }); rmSync(observerFile, { force: true });
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
		const result = runFixture(["bash", harness], {
			cwd: ROOT, floor_s: 10,
			env: { ...env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, TMPDIR: work, FAKE_RC: String(rc), FAKE_OUT: outFile },
		});
		return {
			rc: result.rc, out: decode(result.stdout), err: decode(result.stderr),
			calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
			args: existsSync(argsFile) ? readFileSync(argsFile, "utf8") : "",
			observer: existsSync(observerFile) ? readFileSync(observerFile, "utf8") : "",
		};
	};
	return { work, attempt, cleanup: () => rmSync(work, { recursive: true, force: true }) };
}

test("RELEASELANE1: high diagnostic load with capacity green admits with no wait or die", () => {
	const probe = probeHarness("releaselane1-high-load");
	try {
		for (const load1 of ["98.26", "155.30"]) {
			const admitted = probe.attempt(0, `LOAD_DIAGNOSIS load1=${load1} ncpu=32 causes=none`);
			expect(admitted.rc, admitted.err).toBe(0);
			expect(admitted.out).toContain("admit_rc=0");
			expect(admitted.err).toBe("");
			expect(admitted.err).not.toContain("refused");
			expect(admitted.calls).not.toContain("python3");
			expect(admitted.calls).not.toContain("sleep");
			expect(admitted.args).toBe("heavy --lane release --no-wait --label release-preflight -- true");
			expect(admitted.observer).toBe("statfs");
		}
	} finally { probe.cleanup(); }
}, fixtureDeadlineS(15) * 1000);

test("RELEASELANE1: a legacy LOAD1-only rc 75 reports the load and admits the cut", () => {
	const probe = probeHarness("releaselane1-legacy-load");
	try {
		const cases = [
			`RESOURCE_DEFERRED: LOAD1 98.26 exceeds 80.00 (32 cores x 2.5) (--no-wait)\ndeferred: LOAD1 98.26 exceeds 80.00 (32 cores x 2.5) (--no-wait)`,
			`RESOURCE_DEFERRED: LOAD1 155.30 exceeds 80.00 (32 cores × 2.5) (--no-wait)\ndeferred: LOAD1 155.30 exceeds 80.00 (32 cores × 2.5) (--no-wait)`,
			`RESOURCE_DEFERRED: LOAD1 130.00 reaches release ceiling 120.00 (--no-wait)\ndeferred: LOAD1 130.00 reaches release ceiling 120.00 (--no-wait)`,
		];
		for (const output of cases) {
			const load = output.match(/LOAD1 [0-9.]+/)![0];
			const admitted = probe.attempt(75, output);
			expect(admitted.rc, admitted.err).toBe(0);
			expect(admitted.out).toContain("admit_rc=0");
			const lines = admitted.err.trimEnd().split("\n");
			expect(lines).toHaveLength(1);
			expect(lines[0]).toStartWith("release-local: load reported, not gated: ");
			expect(lines[0]).toContain(load);
			expect(admitted.err).not.toContain("refused");
			expect(admitted.calls).not.toContain("python3");
			expect(admitted.calls).not.toContain("sleep");
			expect(admitted.args).toBe("heavy --lane release --no-wait --label release-preflight -- true");
			expect(admitted.observer).toBe("statfs");
		}
	} finally { probe.cleanup(); }
}, fixtureDeadlineS(15) * 1000);

test("RELEASELANE1: disk, mixed legacy load+disk, other rc 75 and probe errors still refuse the cut", () => {
	const probe = probeHarness("releaselane1-refusals");
	try {
		const refusals = [
			{ tail: "disk low", output: `RESOURCE_DEFERRED: disk low (statfs): 9.0% free below floor 10.0% (--no-wait)\ndeferred: disk low (statfs): 9.0% free below floor 10.0% (--no-wait)` },
			{ tail: "disk low", output: `RESOURCE_DEFERRED: LOAD1 98.26 exceeds 80.00 (32 cores × 2.5) (--no-wait)\ndeferred: disk low (statfs): 9.0% free below floor 10.0% (--no-wait)` },
			{ tail: "slot is occupied", output: `RESOURCE_DEFERRED: lane release: all 1 slot is occupied (--no-wait)\ndeferred: lane release: all 1 slot is occupied (--no-wait)` },
		];
		for (const refusal of refusals) {
			const refused = probe.attempt(75, refusal.output);
			expect(refused.rc).toBe(4);
			expect(refused.out).not.toContain("admit_rc=0");
			expect(refused.err).toContain("heavy work cannot be admitted now; fix this first:");
			expect(refused.err).toContain(refusal.tail);
			expect(refused.err).not.toContain("load reported, not gated:");
		}
		const failed = probe.attempt(1, "RESOURCE_DEFERRED: disk state unknown; no command was run");
		expect(failed.rc).toBe(4);
		expect(failed.out).not.toContain("admit_rc=0");
		expect(failed.err).toContain("heavy admission probe failed (rc 1):");
		expect(failed.err).toContain("disk state unknown");
		expect(failed.err).not.toContain("load reported, not gated:");
	} finally { probe.cleanup(); }
}, fixtureDeadlineS(15) * 1000);

// Bead ompkit-hostedred1-4f89r9 (close criterion: hosted core suites green on every main commit): external
// precondition, not a failure. The real preflight at scripts/release-local.sh:840 refuses every host whose
// `uname -s` is not Darwin ("the local release runs on macOS (it signs and notarizes the darwin archive)"), a
// production guard this fixture keeps and executes; on Linux the closure never reaches the release_lane_probe it
// asserts. The sibling preflight closures RELFAILFAST1 (release-local-chain.test.ts:43) and RELPENDINGLOOP1
// (release-local.test.ts:273) carry the same Darwin gate. Re-enable when release-local.sh admits a non-Darwin host;
// until then the test runs green on the hosted macOS core job and is skipped on Linux.
test.skipIf(process.platform !== "darwin")("RELEASELANE1: the release-local fixture closure runs the real helper and continues past legacy LOAD1", () => {
	const work = realpathSync(ownedTmp("releaselane1-fixture", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin"), outFile = join(work, "probe.out"), kitArgs = join(work, "kit-args");
	const observerFile = join(work, "observer"), gitCalled = join(work, "git-called");
	try {
		mkdirSync(bin);
		const executable = hostPreflight(work), scripts = join(work, "release-root", "scripts");
		// The closure carries the real helper release-local.sh sources at its capacity-admission probe.
		expect(existsSync(join(scripts, "release-load-wait.sh"))).toBe(true);
		expect(readFileSync(join(scripts, "release-local.sh"), "utf8")).toContain('. "$ROOT/scripts/release-load-wait.sh"');
		const stub = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
		stub("gh", "exit 0");
		stub("git", `printf 'called' >> ${releaseShellArg(gitCalled)}\nexit 1`);
		stub("omp-kit", `printf '%s' "$OMP_KIT_DISK_OBSERVER" > ${releaseShellArg(observerFile)}
printf '%s' "$*" > ${releaseShellArg(kitArgs)}
cat "$FAKE_OUT" >&2
exit "$FAKE_RC"`);
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
		const runCut = (rc: number, output: string) => {
			writeFileSync(outFile, `${output}\n`);
			rmSync(gitCalled, { force: true }); rmSync(kitArgs, { force: true }); rmSync(observerFile, { force: true });
			// Planted negative: point the fixture's helper copy at the parent's script when plant-parent sets it.
			if (process.env.RELEASE_LOAD_WAIT) cpSync(process.env.RELEASE_LOAD_WAIT, join(scripts, "release-load-wait.sh"));
			const result = runFixture(["bash", executable, "--dry-run", "--version", "9.9.9"], {
				cwd: ROOT, floor_s: 60,
				env: { ...env, RELEASE_TEST_BIN: bin, TMPDIR: work, FAKE_RC: String(rc), FAKE_OUT: outFile },
			});
			return {
				rc: result.rc, err: decode(result.stderr), out: decode(result.stdout),
				gitCalled: existsSync(gitCalled),
				args: existsSync(kitArgs) ? readFileSync(kitArgs, "utf8") : "",
				observer: existsSync(observerFile) ? readFileSync(observerFile, "utf8") : "",
			};
		};
		const legacy = runCut(75, "RESOURCE_DEFERRED: LOAD1 98.26 exceeds 80.00 (32 cores x 2.5) (--no-wait)\ndeferred: LOAD1 98.26 exceeds 80.00 (32 cores x 2.5) (--no-wait)");
		expect(legacy.rc, legacy.err).toBe(4);
		expect(legacy.err).toContain("git fetch origin main failed");
		expect(legacy.err).toContain("release-local: load reported, not gated: LOAD1 98.26");
		expect(legacy.err).not.toContain("heavy work cannot be admitted now");
		expect(legacy.err.match(/release-local: load reported, not gated:/g)).toHaveLength(1);
		expect(legacy.gitCalled).toBe(true);
		expect(legacy.args).toBe("heavy --lane release --no-wait --label release-preflight -- true");
		expect(legacy.observer).toBe("statfs");
		const disk = runCut(75, "RESOURCE_DEFERRED: disk low (statfs): 9.0% free below floor 10.0% (--no-wait)\ndeferred: disk low (statfs): 9.0% free below floor 10.0% (--no-wait)");
		expect(disk.rc).toBe(4);
		expect(disk.err).toContain("heavy work cannot be admitted now; fix this first:");
		expect(disk.err).toContain("disk low");
		expect(disk.err).not.toContain("load reported, not gated:");
		expect(disk.gitCalled).toBe(false);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(120) * 1000);

test("RELEASELANE1: release-local.sh and release-load-wait.sh parse under sh and bash", () => {
	// macOS /bin/sh is bash 3.2, which refuses process substitution in release-local.sh; the sh on the
	// caller's PATH is the modern bash the `sh -n scripts/release-local.sh` gate runs.
	const work = realpathSync(ownedTmp("releaselane1-parse", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin");
	try {
		mkdirSync(bin);
		symlinkSync(Bun.which("bash") ?? "bash", join(bin, "sh"));
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
		const local = runFixture(["sh", "-n", join(ROOT, "scripts", "release-local.sh")], {
			cwd: ROOT, floor_s: 10, env: { ...env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` },
		});
		expect(local.rc, decode(local.stderr)).toBe(0);
		const helper = runFixture(["bash", "-n", HELPER], { cwd: ROOT, floor_s: 10 });
		expect(helper.rc, decode(helper.stderr)).toBe(0);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(15) * 1000);
