import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const scripts = resolve(import.meta.dir, "../../scripts");
const installer = process.env.GATE_MOD ?? join(scripts, "install-pre-push-gate.sh");
const phases = ["pre-commit", "pre-push"] as const;
const retired = "10-omp-kit-storage-root";
const begin = "# omp-kit agent-mail storage-root bootstrap begin";
const end = "# omp-kit agent-mail storage-root bootstrap end";
const bootstrap = `${begin}
_omp_storage_root_gate = RUN_DIR / "${retired}"
try:
    subprocess.run([str(_omp_storage_root_gate), "--resolve-root"], check=True, timeout=10)
except OSError as exc:
    print(exc, file=sys.stderr)
    sys.exit(2)
${end}\n`;
const plainRunner = (phase: string) => `#!/usr/bin/env python3
# mcp-agent-mail chain-runner (${phase})
import subprocess
import sys
from pathlib import Path
HOOK_DIR = Path(__file__).resolve().parent
RUN_DIR = HOOK_DIR / 'hooks.d' / '${phase}'
ORIG = HOOK_DIR / '${phase}.orig'
`;
const dispatch = `for member in sorted(RUN_DIR.iterdir()):
    result = subprocess.run([str(member), *sys.argv[1:]], check=False, timeout=10)
    if result.returncode:
        sys.exit(result.returncode)
`;

function fixture() {
	const tmp = ownedTmp("hookrunneram", { bead: "ompkit-u41z6" });
	const root = tmp.path;
	const repo = join(root, "repo");
	mkdirSync(join(repo, "scripts"), { recursive: true });
	const env = { HOME: root, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: root, GIT_CEILING_DIRECTORIES: root,
		GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", OMP_KIT_BIN: join(root, "omp-kit") };
	const run = (...argv: string[]) => {
		const result = runFixture(argv, { cwd: repo, env });
		return { rc: result.rc, out: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
	};
	const git = (...argv: string[]) => run("git", ...argv);
	const executable = (path: string, text: string, mode = 0o755) => {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		chmodSync(path, mode);
	};
	expect(git("init", "-q").rc).toBe(0);
	expect(git("config", "user.email", "hook-fixture@example.invalid").rc).toBe(0);
	expect(git("config", "user.name", "Hook Fixture").rc).toBe(0);
	const hooks = join(repo, ".git", "hooks");
	const backup = join(repo, "var", "agent-tmp", "hook-backups");
	const runner = (phase: string) => join(hooks, phase);
	const member = (phase: string, name: string) => join(hooks, "hooks.d", phase, name);
	const names = ["pre-push-gate.sh", "check-staged-board-reservations.sh", "pysafe.py", "release-preflight.sh"] as const;
	for (const name of names) copyFileSync(join(scripts, name), join(repo, "scripts", name));
	const path = join(repo, "scripts", "install-pre-push-gate.sh");
	copyFileSync(installer, path);
	for (const phase of phases) executable(runner(phase), plainRunner(phase) + bootstrap + dispatch, 0o750);
	for (const [phase, name, source] of [
		["pre-commit", "50-omp-kit-board-reservations", names[1]], ["pre-push", "40-omp-kit-fresh-gate", names[0]],
	]) executable(member(phase, name), readFileSync(join(scripts, source), "utf8"));
	for (const name of names.slice(2)) executable(member("pre-push", name), readFileSync(join(scripts, name), "utf8"), 0o644);
	return { tmp, repo, backup, runner, member, git, executable, install: (...args: string[]) => run("sh", path, ...args) };
}

const read = (path: string) => readFileSync(path, "utf8");

test("check diagnoses both stale bootstraps; install backs them up and the migrated commit reaches Board reservations", () => {
	const f = fixture();
	try {
		// Keep legacy Agent Mail members, but plant the missing bootstrap members that used to stop Git first.
		for (const phase of phases) f.executable(f.member(phase, "50-agent-mail.py"), "#!/bin/sh\nexit 90\n");
		f.executable(f.member("pre-commit", "75-neighbor"), "#!/bin/sh\nprintf neighbor > neighbor-called\n");
		f.executable(join(f.tmp.path, "omp-kit"), '#!/bin/sh\n[ "$1 $2 $3 $4 $5" = "reservations --check-staged --project $PWD --json" ] || exit 7\ngit diff --cached --name-only > board-saw\n');
		writeFileSync(join(f.repo, "payload"), "staged bytes\n");
		expect(f.git("add", "payload").rc).toBe(0);
		const refused = f.git("commit", "-qm", "before migration");
		expect(refused.rc).not.toBe(0);
		expect(refused.out).toContain(retired);
		const check = f.install("--check");
		expect(check.rc).toBe(3);
		for (const phase of phases) {
			expect(check.out).toContain(f.runner(phase));
			expect(check.out).toContain(f.member(phase, retired));
			expect(read(f.runner(phase))).toBe(plainRunner(phase) + bootstrap + dispatch);
		}
		expect(existsSync(f.backup)).toBe(false);
		expect(f.install().rc).toBe(0);
		const backups = readdirSync(f.backup).sort();
		expect(backups).toHaveLength(4);
		for (const phase of phases) {
			expect(read(f.runner(phase))).toBe(plainRunner(phase) + dispatch);
			expect(statSync(f.runner(phase)).mode & 0o777).toBe(0o750);
			expect(existsSync(f.member(phase, "50-agent-mail.py"))).toBe(false);
			expect(backups.filter(name => read(join(f.backup, name)) === plainRunner(phase) + bootstrap + dispatch)).toHaveLength(1);
		}
		expect(backups.filter(name => read(join(f.backup, name)) === "#!/bin/sh\nexit 90\n")).toHaveLength(2);
		expect(f.install().rc).toBe(0);
		expect(readdirSync(f.backup).sort()).toEqual(backups);
		expect(f.install("--check").rc).toBe(0);
		expect(f.git("commit", "-qm", "after migration").rc).toBe(0);
		expect(read(join(f.repo, "board-saw"))).toBe("payload\n");
		expect(read(join(f.repo, "neighbor-called"))).toBe("neighbor");
	} finally { f.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("malformed second runner refuses before touching either chain or retiring either member", () => {
	const f = fixture();
	try {
		const malformed = plainRunner("pre-push") + bootstrap.replace(`${end}\n`, "") + dispatch;
		f.executable(f.runner("pre-push"), malformed);
		for (const phase of phases) f.executable(f.member(phase, retired), "#!/bin/sh\nexit 0\n");
		const install = f.install();
		expect(install.rc).toBe(2);
		expect(install.out).toContain(f.runner("pre-push"));
		expect(install.out).toContain(retired);
		expect(read(f.runner("pre-push"))).toBe(malformed);
		expect(read(f.runner("pre-commit"))).toBe(plainRunner("pre-commit") + bootstrap + dispatch);
		for (const phase of phases) expect(read(f.member(phase, retired))).toBe("#!/bin/sh\nexit 0\n");
		expect(existsSync(f.backup)).toBe(false);
	} finally { f.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);
