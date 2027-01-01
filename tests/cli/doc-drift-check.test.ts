// DOCDRIFTROOT1 (ompkit-xpx4mr): the doc-drift registry surface imports scripts/,
// so REGISTRY_ROOTS must carry the exact tracked scripts inputs or the archived tree
// cannot load the command registry.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const SCRIPT = join(REPO_ROOT, "scripts/doc-drift-check.sh");
const OLD_ROOTS = "src extensions skills package.json tsconfig.json bunfig.toml";
const FIXED_ROOTS = `${OLD_ROOTS} scripts/kitlib-manifest-pack.txt scripts/readme-check.ts`;

function childEnv(root: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value !== "string") continue;
		if (key.startsWith("GIT_") && key !== "GIT_CEILING_DIRECTORIES" && key !== "GIT_TERMINAL_PROMPT") continue;
		env[key] = value;
	}
	env.GIT_CEILING_DIRECTORIES = root;
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_CONFIG_GLOBAL = "/dev/null";
	env.OMP_KIT_GATE_WORK_ROOT = join(root, "gate-work");
	env.TMPDIR = root;
	return env;
}

function git(args: string[], cwd: string, env: Record<string, string>): RunResult {
	const result = runFixture(["git", ...args], { cwd, env, floor_s: 30, label: `git ${args[0] ?? ""}` });
	expect(result.rc, `${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`).toBe(0);
	return result;
}

function sh(args: string[], cwd: string, env: Record<string, string>): RunResult {
	return runFixture(["sh", ...args], { cwd, env, floor_s: 30, label: `sh ${args[0] ?? ""}` });
}

test("DOCDRIFTROOT1 scripts input roots load registry imports and old roots fail", () => {
	const tmp = ownedTmp("docdrift-script-roots");
	const root = tmp.path;
	try {
		const env = childEnv(root);
		const repo = join(root, "repo");
		mkdirSync(join(repo, "src"), { recursive: true });
		mkdirSync(join(repo, "scripts"), { recursive: true });
		mkdirSync(join(repo, "docs"), { recursive: true });
		writeFileSync(join(repo, "scripts/readme-check.ts"), "export const README_SCRIPT = true;\n");
		writeFileSync(join(repo, "scripts/kitlib-manifest-pack.txt"), "manifest-pack fixture\n");
		const registry = [
			'import { README_SCRIPT } from "../scripts/readme-check.ts";',
			'import manifest from "../scripts/kitlib-manifest-pack.txt";',
			"export const COMMANDS = [",
			'  { name: "status", usage: `status ${README_SCRIPT} ${String(manifest).length}`, flags: [] },',
			"];",
			"",
		].join("\n");
		writeFileSync(join(repo, "src/commands.ts"), registry);
		writeFileSync(join(repo, "docs/usage.md"), "# fixture\n");
		git(["init", "-q"], repo, env);
		git(["config", "user.email", "test@example.invalid"], repo, env);
		git(["config", "user.name", "worker-1"], repo, env);
		git(["add", "-A"], repo, env);
		git(["commit", "-qm", "[test] base fixture"], repo, env);

		// A registry-input change that leaves the command surface identical.
		writeFileSync(join(repo, "src/commands.ts"), `${registry}// head-only comment\n`);
		git(["add", "-A"], repo, env);
		git(["commit", "-qm", "[test] head fixture"], repo, env);

		const fixed = sh([SCRIPT, "HEAD~1", "HEAD", repo], repo, env);
		expect(fixed.rc, `fixed roots: ${new TextDecoder().decode(fixed.stderr)}`).toBe(0);
		expect(new TextDecoder().decode(fixed.stdout)).toContain("OK (no surface change)");

		const oldDir = join(root, "old-roots");
		mkdirSync(oldDir, { recursive: true });
		const candidate = readFileSync(SCRIPT, "utf8");
		const oldScript = candidate.replace(`REGISTRY_ROOTS="${FIXED_ROOTS}"`, `REGISTRY_ROOTS="${OLD_ROOTS}"`);
		expect(oldScript).not.toBe(candidate);
		writeFileSync(join(oldDir, "doc-drift-check.sh"), oldScript);
		symlinkSync(join(REPO_ROOT, "scripts/pysafe.py"), join(oldDir, "pysafe.py"));
		symlinkSync(join(REPO_ROOT, "scripts/kitlib-tmp.sh"), join(oldDir, "kitlib-tmp.sh"));

		const old = sh([join(oldDir, "doc-drift-check.sh"), "HEAD~1", "HEAD", repo], repo, env);
		expect(old.rc).toBe(2);
		expect(new TextDecoder().decode(old.stderr)).toContain("DOC_DRIFT_SURFACE_UNREADABLE");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);
