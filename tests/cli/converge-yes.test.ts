import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const cli = resolve(import.meta.dir, "../../src/cli.ts");
const decoder = new TextDecoder();

test.each([
	{ name: "applies with explicit consent", yes: true },
	{ name: "refuses without explicit consent", yes: false },
])("converge $name", ({ yes }) => {
	const scratch = ownedTmp("converge-yes");
	try {
		const repo = join(scratch.path, "repo");
		mkdirSync(repo);
		const env = {
			PATH: process.env.PATH,
			HOME: scratch.path,
			TMPDIR: scratch.path,
			GIT_CEILING_DIRECTORIES: scratch.path,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
		};
		const options = { cwd: repo, env };
		const git = (...args: string[]): string => {
			const result = runFixture(["git", ...args], options);
			if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${decoder.decode(result.stderr)}`);
			return decoder.decode(result.stdout).trim();
		};
		const commit = (file: string, content: string): string => {
			writeFileSync(join(repo, file), content);
			git("add", "--", file);
			git("commit", "-qm", file);
			return git("rev-parse", "HEAD");
		};
		git("init", "-q", "--template=", "-b", "main");
		// Converge strips GIT_* overrides before Git creates the merge commit.
		git("config", "--local", "user.useConfigOnly", "true");
		git("config", "--local", "user.name", "Fixture");
		git("config", "--local", "user.email", "fixture@example.invalid");
		commit("base.txt", "common base\n");
		git("switch", "-qc", "upstream");
		const upstream = commit("remote.txt", "incoming change\n");
		git("update-ref", "refs/remotes/origin/main", upstream);
		git("switch", "-q", "main");
		const local = commit("local.txt", "local change\n");

		const result = runFixture([process.execPath, "--no-env-file", cli,
			"converge", "--repo", repo, "--no-fetch", "--apply", ...(yes ? ["--yes"] : []), "--json"], options);
		const output = decoder.decode(result.stdout);
		expect(result.rc, output || decoder.decode(result.stderr)).toBe(yes ? 0 : 2);
		if (yes) {
			expect(JSON.parse(output)).toMatchObject({ data: { state: "MERGED", applied: true, pushed: false } });
			expect(git("show", "-s", "--format=%P", "refs/heads/main")).toBe(`${local} ${upstream}`);
			expect(readFileSync(join(repo, "remote.txt"), "utf8")).toBe("incoming change\n");
		} else {
			expect(JSON.parse(output).errors?.[0]?.code).toBe("CONSENT_REQUIRED");
			expect(git("rev-parse", "refs/heads/main")).toBe(local);
			expect(existsSync(join(repo, "remote.txt"))).toBe(false);
		}
		expect(readFileSync(join(repo, "local.txt"), "utf8")).toBe("local change\n");
		expect(git("status", "--porcelain")).toBe("");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(15) * 1000);
