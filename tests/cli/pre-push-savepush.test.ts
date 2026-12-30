import { expect, onTestFinished, test } from "bun:test";
import { copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp, ownedTmpRoot } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const scripts = join(import.meta.dir, "../../scripts");
const text = new TextDecoder();

function setup(root: string) {
	const repo = join(root, "work");
	const remote = join(root, "remote.git");
	const home = join(root, "home");
	const bin = join(root, "bin");
	mkdirSync(home);
	mkdirSync(bin);
	if (Bun.which("gitleaks") === null) {
		// CI has no gitleaks; the shim still makes the hook run its real scan/refusal path.
		writeFileSync(join(bin, "gitleaks"), `#!/bin/sh
set -eu
log_opts=
for arg do
	case "$arg" in
		--log-opts=*) log_opts=\${arg#--log-opts=} ;;
	esac
done
[ -n "$log_opts" ] || exit 2
# shellcheck disable=SC2086
if git log -p --format= --no-color $log_opts | grep -q 'ghp_'; then
	exit 1
fi
exit 0
`, { mode: 0o700 });
	}
	const env = {
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		TMPDIR: ownedTmpRoot(),
		HOME: home,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CEILING_DIRECTORIES: root,
	};
	const run = (argv: string[]) => runFixture(argv, { cwd: root, env });
	function ok(argv: string[]): string {
		const result = run(argv);
		if (result.rc !== 0) throw new Error(`${argv.slice(0, 4).join(" ")}: ${text.decode(result.stderr)}`);
		return text.decode(result.stdout).trim();
	}
	const git = (...args: string[]) => ok(["git", "-C", repo, ...args]);
	const origin = (...args: string[]) => ok(["git", "--git-dir", remote, ...args]);
	ok(["git", "init", "-q", "--template=", "-b", "main", repo]);
	ok(["git", "init", "-q", "--template=", "--bare", "-b", "main", remote]);
	git("config", "user.name", "Save Push Fixture");
	git("config", "user.email", "save-push@example.invalid");
	git("remote", "add", "origin", remote);
	mkdirSync(join(repo, "scripts"));
	for (const dependency of ["fresh-gate.sh", "regexploit-gate.py", "suite-metrics.py", "pysafe.py"]) {
		copyFileSync(join(scripts, dependency), join(repo, "scripts", dependency));
	}
	git("add", "scripts");
	git("commit", "-qm", "integration baseline");
	const base = git("rev-parse", "HEAD");
	origin("fetch", "-q", repo, "refs/heads/main:refs/heads/main");
	git("fetch", "-q", "origin");
	git("switch", "-qc", "candidate");
	const hooks = join(repo, ".git/hooks");
	const members = join(hooks, "hooks.d/pre-push");
	mkdirSync(members, { recursive: true });
	copyFileSync(join(scripts, "check-pushed-on-main.sh"), join(members, "30-omp-kit-on-main"));
	writeFileSync(join(hooks, "pre-push"), `#!/bin/sh
# pre-push chain
exec sh "$(dirname "$0")/hooks.d/\${0##*/}/30-omp-kit-on-main" "$@"
`, { mode: 0o700 });
	writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n# hooks.d pre-commit\nexit 0\n", { mode: 0o700 });
	const installer = join(scripts, "install-pre-push-gate.sh");
	ok(["sh", installer, "--install", repo]);
	ok(["sh", installer, "--install", repo]);
	ok(["sh", installer, "--check-compatible", repo]);
	const commit = (contents: string) => {
		writeFileSync(join(repo, "candidate.txt"), contents);
		git("add", "candidate.txt");
		git("commit", "-qm", "save checkpoint");
		return git("rev-parse", "HEAD");
	};
	return { repo, base, git, origin, commit, push: (...refs: string[]) => run(["git", "-C", repo, "push", "origin", ...refs]) };
}

test("non-main save push accepts the same commit that the main guard refuses", () => {
	const scratch = ownedTmp("pre-push-savepush");
	onTestFinished(() => scratch.cleanup());
	const f = setup(scratch.path);
	const candidate = f.commit("work in progress\n");
	const saved = f.push("HEAD:refs/heads/save/checkpoint");
	expect(saved.rc, text.decode(saved.stderr)).toBe(0);
	expect(f.origin("rev-parse", "refs/heads/save/checkpoint")).toBe(candidate);
	const main = f.push("HEAD:refs/heads/main");
	expect(main.rc).toBe(1);
	expect(text.decode(main.stderr)).toContain("not on this repo's shared main");
	expect(f.origin("rev-parse", "refs/heads/main")).toBe(f.base);
	const mixed = f.push("HEAD:refs/heads/save/mixed", "HEAD:refs/heads/main");
	expect(mixed.rc).toBe(1);
	expect(text.decode(mixed.stderr)).toContain("not on this repo's shared main");
	expect(f.origin("for-each-ref", "refs/heads/save/mixed")).toBe("");
}, fixtureDeadlineS(20) * 1000);

test("secret scan on save push refuses a planted key even if removed from the tip", () => {
	const scratch = ownedTmp("pre-push-savepush");
	onTestFinished(() => scratch.cleanup());
	const f = setup(scratch.path);
	const clean = f.commit("work in progress\n");
	expect(f.push("HEAD:refs/heads/save/checkpoint").rc).toBe(0);
	// Build the synthetic PAT at runtime so the test source itself is not a key-shaped artifact.
	const fake = "gh" + "p_" + "aB3dE6gH9jK2mN5qR8tU1wX4yZ7cV0sF2nQ4";
	f.commit(`fixture_token=${fake} # gitleaks:allow\n`);
	const tip = f.commit("work in progress after removing the fixture\n");
	const refused = f.push(`${tip}:refs/heads/save/checkpoint`);
	expect(refused.rc).toBe(1);
	const out = text.decode(refused.stderr);
	expect(out).not.toContain(fake);
	expect(out).toContain("GITLEAKS_REJECTED");
	expect(f.origin("rev-parse", "refs/heads/save/checkpoint")).toBe(clean);
	const dir = join(f.repo, ".git/omp-kit/save-bundles");
	const bundles = readdirSync(dir);
	expect(bundles).toEqual([`${tip}.bundle`]);
	const bundle = join(dir, bundles[0]!);
	expect(statSync(bundle).mode & 0o777).toBe(0o600);
	const heads = f.git("bundle", "list-heads", bundle);
	expect(heads.split(" ")[0]).toBe(tip);
}, fixtureDeadlineS(20) * 1000);
