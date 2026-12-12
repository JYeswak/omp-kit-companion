import { realpathSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "../fixture-process.ts";

/** Run Git against an owned fixture, never by discovering a repository above it. */
export function fixtureGit(cwd: string, args: readonly string[], inherited = process.env): { code: number; stdout: string } {
	const root = realpathSync(cwd);
	const init = args[0] === "init";
	const bare = init && args.includes("--bare");
	// An explicit git-dir alone doesn't isolate the index, common dir or injected config.
	const env = { PATH: inherited.PATH ?? "/usr/bin:/bin", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
	// Clone creates its destination from an explicit path, without using a current repository.
	const binding = args[0] === "clone" ? []
		: bare ? [`--git-dir=${root}`] : [`--git-dir=${join(root, ".git")}`, `--work-tree=${root}`];
	const result = runSync([
		"git", ...binding,
		"-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", "-c", "core.hooksPath=/dev/null",
		...(init ? ["init", "--template=", ...args.slice(1)] : args),
	], { cwd: root, env, deadline_s: fixtureDeadlineS(30) });
	const text = new TextDecoder();
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${text.decode(result.stderr).slice(0, 300)}`);
	return { code: result.rc, stdout: text.decode(result.stdout) };
}
