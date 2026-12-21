import { afterAll, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { ROOT, decode, fixture } from "./release-fixture.ts";
afterAll(cleanupAllOwnedTmp);

// NEXTVERHOOK1 (ompkit-jx8bw): advance_from_hosted_main installs the hooks in its fresh clone of hosted main with the
// clone's own scripts. v0.2.168 published, then all three attempts died on "install-pre-push-gate: unexpected argument":
// the installer refuses a positional argument in install mode, and the advance tests stubbed both installers.
// Here the installers are the shipped scripts. The advance's own function is cut out of the script under test and run
// against a fixture origin; only the runner it hands the clone to afterwards is replaced, so the run ends at that handoff.
// The planted run selects the parent commit's script through RELEASE_LOCAL_SCRIPT.
const script = readFileSync(resolve(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh")), "utf8");

function cut(start: string, end: string): string {
	const first = script.indexOf(start);
	const last = script.indexOf(end, first + start.length);
	if (first < 0 || last < 0) throw new Error(`release-local boundary missing: ${start} / ${end}`);
	return script.slice(first, last + end.length);
}

test("the advance installs both hook chains in its fresh clone with the real installers and reaches the runner", () => {
	const f = fixture("advance-installers", "1.2.4");
	// The clone runs the installers from its own scripts/, so the hosted main carries the shipped scripts tree.
	cpSync(join(ROOT, "scripts"), join(f.repo, "scripts"), { recursive: true, force: true });
	mkdirSync(join(f.repo, "src"), { recursive: true });
	for (const name of ["cc-credential-shapes.v1.json", "secret-output-policy.v1.json"]) copyFileSync(join(ROOT, "src", name), join(f.repo, "src", name));
	f.git(f.repo, "add", "scripts", "src");
	f.git(f.repo, "commit", "-qm", "ship the real installers");
	f.git(f.repo, "push", "-q", "origin", "main");

	const driver = join(f.work, "advance-driver.sh");
	writeFileSync(driver, `# The advance hands its clone to this same file as the runner: record the handoff and stop.
case "\${1:-}" in
	--advance-only) printf 'RUNNER %s\\n' "\${OMP_KIT_RELEASE_LOCAL_ROOT:-}" >>"\${TMPDIR:?}/runner.log"; exit 0 ;;
esac
set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
ROOT=$1; WORK=$2; CHILD=''; LIMIT_PROCESS_TREE="$ROOT/scripts/limit-process-tree.sh"
${cut("bounded() {", "\n}\n")}
VERSION=1.2.4
${cut("advance_from_hosted_main() {", "\n}\n")}
advance_from_hosted_main
`);
	const result = runFixture(["bash", driver, f.repo, f.work],
		{ cwd: f.repo, env: { ...f.env, GIT_CEILING_DIRECTORIES: f.work }, floor_s: 240 });
	const output = decode(result.stdout) + decode(result.stderr);
	expect(output).not.toContain("unexpected argument");
	expect(result.rc, output).toBe(0);

	const clone = join(f.work, "advance.1");
	expect(readFileSync(join(f.work, "runner.log"), "utf8")).toBe(`RUNNER ${clone}\n`);
	// Both installers wrote into the clone's own hooks, not the fixture repo's.
	expect(existsSync(join(clone, ".git/hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"))).toBe(true);
	expect(existsSync(join(clone, ".git/hooks/hooks.d/commit-msg/55-omp-kit-commit-gate"))).toBe(true);
	expect(existsSync(join(f.repo, ".git/hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"))).toBe(false);
}, fixtureDeadlineS(240) * 1_000);

// The advance commit runs the commit-gate, whose pre-push-gate staging makes its archive dir under the clone's
// var/agent-tmp. /var/ is gitignored, so a fresh clone of hosted main has none: every attempt died with
// "mkdtemp failed ... No such file or directory", "pre-push-gate: cannot stage archive", NEXT_VERSION_COMMIT_REFUSED.
// RELEASE_LOCAL_GATE_SCRIPT selects pre-push-gate.sh so a planted run can use the parent's.
const gateSource = readFileSync(resolve(process.env.RELEASE_LOCAL_GATE_SCRIPT ?? join(ROOT, "scripts/pre-push-gate.sh")), "utf8");

test("the pre-push gate stages its owned archive dir in a fresh clone that has no var/", () => {
	const f = fixture("gate-fresh-clone", "1.2.4");
	const clone = join(f.work, "fresh-clone");
	expect(f.git(f.work, "clone", "-q", f.origin, clone)).toBe("");
	expect(existsSync(join(clone, "var"))).toBe(false);

	const first = gateSource.indexOf("owned_dir() {");
	const last = gateSource.indexOf("\n}\n", first);
	if (first < 0 || last < 0) throw new Error("pre-push-gate owned_dir boundary missing");
	const driver = join(f.work, "owned-dir-driver.sh");
	writeFileSync(driver, `set -eu\nROOT=$1\n${gateSource.slice(first, last + 3)}\nowned_dir pre-push-gate\n`);
	const result = runFixture(["sh", driver, clone],
		{ cwd: clone, env: { ...f.env, GIT_CEILING_DIRECTORIES: f.work }, floor_s: 60 });
	const output = decode(result.stdout) + decode(result.stderr);
	expect(result.rc, output).toBe(0);

	const made = readdirSync(join(clone, "var/agent-tmp"));
	expect(made).toHaveLength(1);
	expect(made[0]).toStartWith("pre-push-gate.");
	expect(existsSync(join(clone, "var/agent-tmp", made[0]!, ".owner"))).toBe(true);
	expect(existsSync(join(clone, "var/agent-tmp", made[0]!, "tree"))).toBe(true);
}, fixtureDeadlineS(60) * 1_000);

// OVNFSARCHIVE1 (ompkit-z0ck6): an ovnfs checkout has a .git FILE and its var/agent-tmp is on a mount
// with no exclusive rename, so owned_dir must stage on the local gate-work fallback instead. The
// driver is the same slice as above, run against a .git file with OMP_KIT_GATE_WORK_ROOT set.
test("the pre-push gate stages its archive on the local fallback when .git is a file", () => {
	const f = fixture("gate-git-file", "1.2.4");
	const checkout = join(f.work, "ovnfs-shaped");
	const fallback = join(f.work, "gate-work");
	mkdirSync(checkout, { recursive: true });
	writeFileSync(join(checkout, ".git"), "gitdir: /nonexistent/ovnfs\n");

	const first = gateSource.indexOf("owned_dir() {");
	const last = gateSource.indexOf("\n}\n", first);
	if (first < 0 || last < 0) throw new Error("pre-push-gate owned_dir boundary missing");
	const driver = join(f.work, "owned-dir-driver-gitfile.sh");
	writeFileSync(driver, `set -eu\nROOT=$1\n${gateSource.slice(first, last + 3)}\nowned_dir pre-push-gate\n`);
	const result = runFixture(["sh", driver, checkout],
		{ cwd: checkout, env: { ...f.env, GIT_CEILING_DIRECTORIES: f.work, OMP_KIT_GATE_WORK_ROOT: fallback }, floor_s: 60 });
	const output = decode(result.stdout) + decode(result.stderr);
	expect(result.rc, output).toBe(0);

	const made = readdirSync(fallback).filter(name => name.startsWith("pre-push-gate."));
	expect(made, output).toHaveLength(1);
	expect(existsSync(join(fallback, made[0]!, ".owner"))).toBe(true);
	expect(existsSync(join(fallback, made[0]!, "tree"))).toBe(true);
}, fixtureDeadlineS(60) * 1_000);
