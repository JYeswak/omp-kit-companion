import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { landCommand } from "../../src/land.ts";
import { authorizeSourceAct } from "../../src/source-authority.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
const fixtures: string[] = [];
function fixture() { const base = ownedTmp("source-act", { root: resolve(import.meta.dir, "../../var/agent-tmp") }).path; fixtures.push(base); const canonical = join(base, "product"), frozen = join(base, "frozen"); for (const root of [canonical, frozen]) { mkdirSync(join(root, "src"), { recursive: true }); writeFileSync(join(root, "src", "entry.ts"), "export const ok = true;\n"); } return { canonical, frozen }; }
afterEach(() => { for (const path of fixtures.splice(0)) rmSync(path, { recursive: true, force: true }); });
function freshGitRepo(): string {
	const base = ownedTmp("source-act", { root: resolve(import.meta.dir, "../../var/agent-tmp") }).path;
	fixtures.push(base);
	const repo = join(realpathSync(base), "fresh-repo");
	mkdirSync(repo, { recursive: true });
	const env: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_CONFIG_GLOBAL = "/dev/null";
	env.GIT_CEILING_DIRECTORIES = realpathSync(base);
	const inited = runFixture(["git", "init", "-q", "-b", "main"], { cwd: repo, env, floor_s: fixtureDeadlineS() });
	if (inited.rc !== 0) throw new Error(`git init failed: ${new TextDecoder().decode(inited.stderr)}`);
	return repo;
}
async function landIn(cwd: string, flags: [string, string | true][]): Promise<CliResult> {
	const before = process.cwd();
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await landCommand(request);
	} finally {
		process.chdir(before);
	}
}
test("frozen copy refuses product build and canonical source passes", () => { const f = fixture(); expect(() => authorizeSourceAct({ canonicalRoot: f.canonical, frozenRoots: [f.frozen] }, { path: join(f.frozen, "src"), act: "build" })).toThrow(/SOURCE_ROOT_MISMATCH/); expect(authorizeSourceAct({ canonicalRoot: f.canonical }, { path: join(f.canonical, "src"), act: "build" }).status).toBe("ALLOWED"); });
test("symlink alias resolves to canonical product root", () => { const f = fixture(); const alias = join(f.canonical, "alias"); symlinkSync(f.canonical, alias); expect(authorizeSourceAct({ canonicalRoot: f.canonical }, { path: join(alias, "src"), act: "edit" }).path).toBe(join(f.canonical, "src")); });
test("tracker and unpinned grade exports refuse delivery claims", () => { const f = fixture(); expect(() => authorizeSourceAct({ canonicalRoot: f.canonical }, { path: f.canonical, act: "publish", disposition: "tracker" })).toThrow(/SOURCE_ACT_NOT_PRODUCT/); expect(() => authorizeSourceAct({ canonicalRoot: f.canonical }, { path: f.canonical, act: "publish", disposition: "grade-export", readOnly: false })).toThrow(/SOURCE_GRADE_EXPORT_NOT_READONLY/); });
test("missing private root allows publish from a fresh git repo", () => { const repo = freshGitRepo(); expect(authorizeSourceAct({ canonicalRoot: repo, privateRoots: [join(repo, "var", "agent-tmp")] }, { path: repo, act: "publish" }).status).toBe("ALLOWED"); });
test("path inside an existing private root is still refused", () => { const repo = freshGitRepo(); const privateDir = join(repo, "var", "agent-tmp"); mkdirSync(privateDir, { recursive: true }); const inside = join(privateDir, "note.txt"); writeFileSync(inside, "private\n"); expect(() => authorizeSourceAct({ canonicalRoot: repo, privateRoots: [privateDir] }, { path: inside, act: "publish" })).toThrow(/SOURCE_ACT_NOT_PRODUCT:private-control/); });
test("private root that exists as a file refuses", () => { const repo = freshGitRepo(); const privateFile = join(repo, "var", "agent-tmp"); mkdirSync(join(repo, "var"), { recursive: true }); writeFileSync(privateFile, "not a dir\n"); expect(() => authorizeSourceAct({ canonicalRoot: repo, privateRoots: [privateFile] }, { path: repo, act: "publish" })).toThrow(/SOURCE_AUTHORITY_INVALID/); });
test("landCommand gets past source authority in a fresh repo with no private root", async () => {
	const repo = freshGitRepo();
	const result = await landIn(repo, [["--apply", true], ["--yes", true]]);
	expect(result.errors?.[0]?.code).toBe("LAND_PATHS_REQUIRED");
}, fixtureDeadlineS(60) * 1000);
