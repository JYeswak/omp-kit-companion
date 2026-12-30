// Affected-test source dependencies: src/land.ts src/canon-handback.ts src/commands.ts src/cli.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, fixture, git, landArgs, remoteHead } from "./private-index-land.helpers.ts";
import { checkoutSetup, ovnfsEnv, writeFakeOvnfs } from "./land-checkout.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(120) * 1000)));

type HandbackFn = (request: ParsedCommand) => Promise<CliResult>;
const land = (await import(process.env.LAND_REBASE_MODULE ?? "../../src/land.ts")) as typeof LandModule & { canonHandbackCommand?: HandbackFn };

function request(name: string, flags: [string, string | true][]): ParsedCommand {
	const command = COMMANDS.find((entry) => entry.name === name);
	if (command === undefined) throw new Error(`${name} is not registered`);
	return { command, flags: new Map(flags), json: true, robot: false };
}

async function withCwdAndEnv<T>(cwd: string, env: NodeJS.ProcessEnv | null, run: () => Promise<T>): Promise<T> {
	const beforeCwd = process.cwd();
	const saved = { ...process.env };
	try {
		if (env !== null) {
			for (const key of Object.keys(process.env)) delete process.env[key];
			for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
		}
		process.chdir(cwd);
		return await run();
	} finally {
		process.chdir(beforeCwd);
		if (env !== null) {
			for (const key of Object.keys(process.env)) delete process.env[key];
			Object.assign(process.env, saved);
		}
	}
}

function sha256(file: string): string {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Intercept the switch subprocess so a foreign write lands after the manifest and before cleanup. */
function writeRaceGitWrapper(fakeBin: string): void {
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("git is not on PATH");
	const script = [
		"#!/bin/sh",
		'case " $* " in',
		'  *" switch "*"--force"*) printf \'changed after manifest\\n\' > "$CANON_RACE_TARGET" ;;',
		"esac",
		`exec ${JSON.stringify(realGit)} "$@"`,
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "git"), script, { mode: 0o755 });
}

/** The canonical fixture left on a foreign branch with a staged path that overlaps main and a branch commit. */
function foreignBranchFixture(): { work: string; fakeBin: string; branchHead: string; baseHead: string } {
	const { work, fakeBin } = fixture();
	const baseHead = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "-c", "o4-fresh"]);
	writeFileSync(join(work, "peer.txt"), "branch peer committed\n");
	git(work, ["add", "--", "peer.txt"]);
	git(work, ["commit", "-q", "-m", "branch peer work [test]"]);
	const branchHead = git(work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(work, "peer.txt"), "branch peer staged foreign\n");
	git(work, ["add", "--", "peer.txt"]);
	writeFileSync(join(work, "untouched.txt"), "untouched foreign work\n");
	mkdirSync(join(work, "foreign-notes"), { recursive: true });
	writeFileSync(join(work, "foreign-notes", "todo.txt"), "foreign untracked work\n");
	return { work, fakeBin, branchHead, baseHead };
}

test("CANONHAND1 control: checkpoint covers foreign paths before main returns and the following land publishes the exact candidate", async () => {
	const f = foreignBranchFixture();
	expect(typeof land.canonHandbackCommand).toBe("function");
	expect(git(f.work, ["symbolic-ref", "--quiet", "HEAD"]).trim()).toBe("refs/heads/o4-fresh");
	const handed = await withCwdAndEnv(f.work, null, () =>
		land.canonHandbackCommand!(request("canon-handback", [["--apply", true], ["--yes", true]])));
	expect(handed.code, JSON.stringify(handed)).toBe(0);
	const data = handed.data as {
		overall: string; before: string; after: string; preserved_paths: string[]; branch_committed_paths: string[];
		checkpoint: { dir: string; manifest_sha256: string };
	};
	expect(data.overall).toBe("HANDED_BACK");
	expect(data.preserved_paths).toEqual(["foreign-notes/todo.txt", "peer.txt", "untouched.txt"]);
	expect(data.branch_committed_paths).toContain("peer.txt");
	expect(data.before).toBe(f.branchHead);
	expect(data.after).toBe(f.baseHead);
	expect(git(f.work, ["symbolic-ref", "--quiet", "HEAD"]).trim()).toBe("refs/heads/main");
	expect(git(f.work, ["rev-parse", "HEAD"]).trim()).toBe(f.baseHead);

	const cp = data.checkpoint;
	expect(existsSync(join(cp.dir, "manifest.json"))).toBe(true);
	expect(sha256(join(cp.dir, "manifest.json"))).toBe(cp.manifest_sha256);
	const manifest = JSON.parse(readFileSync(join(cp.dir, "manifest.json"), "utf8")) as {
		artifacts: Record<string, { file: string; sha256: string; bytes: number }>;
		preserved_paths: string[];
		paths: { path: string; kind: string; artifacts: string[] }[];
	};
	for (const [key, artifact] of Object.entries(manifest.artifacts)) {
		expect(sha256(join(cp.dir, artifact.file)), key).toBe(artifact.sha256);
		expect(readFileSync(join(cp.dir, artifact.file)).length, key).toBe(artifact.bytes);
	}
	expect(manifest.preserved_paths).toEqual(data.preserved_paths);
	const stagedPeer = manifest.paths.find((row) => row.path === "peer.txt" && row.kind === "staged");
	expect(stagedPeer?.artifacts).toEqual(["index", "staged_patch"]);
	expect(readFileSync(join(cp.dir, "staged.patch"), "utf8")).toContain("branch peer staged foreign");
	expect(readFileSync(join(cp.dir, "unstaged.patch"), "utf8")).toContain("untouched foreign work");
	expect(readFileSync(join(cp.dir, "untracked.list"), "utf8").split("\0")).toContain("foreign-notes/todo.txt");
	expect(git(f.work, ["rev-parse", "refs/heads/o4-fresh"]).trim()).toBe(f.branchHead);
	expect(git(f.work, ["show", "o4-fresh:peer.txt"])).toBe("branch peer committed\n");
	expect(git(f.work, ["status", "--porcelain"])).toBe("");
	expect(readFileSync(join(f.work, "peer.txt"), "utf8")).toBe("peer baseline\n");
	expect(existsSync(join(f.work, "foreign-notes", "todo.txt"))).toBe(false);

	writeFileSync(join(f.work, "owned.txt"), "candidate owned content\n");
	const setup = checkoutSetup(f.work, []);
	writeFakeOvnfs(f.fakeBin);
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const landed = command(f.work, landArgs("owned.txt"), hold, { amDir: f.fakeBin, gitEnv: ovnfsEnv(setup) });
	expect(landed.status, JSON.stringify(landed.body)).toBe(0);
	expect((landed.body.data as { overall: string }).overall).toBe("PUSHED");
	const published = remoteHead(f.work);
	expect(git(f.work, ["show", `${published}:owned.txt`])).toBe("candidate owned content\n");
	expect(git(f.work, ["diff", "--name-only", `${published}^`, published]).trim()).toBe("owned.txt");
	expect(git(f.work, ["show", `${published}:peer.txt`])).toBe("peer baseline\n");
});

test("CANONHAND1 planted: a blocked checkpoint refuses naming every uncovered path and leaves HEAD on the branch", async () => {
	const f = foreignBranchFixture();
	expect(typeof land.canonHandbackCommand).toBe("function");
	writeFileSync(join(f.work, ".git", "omp-kit"), "not a directory\n");
	const handed = await withCwdAndEnv(f.work, null, () =>
		land.canonHandbackCommand!(request("canon-handback", [["--apply", true], ["--yes", true]])));
	expect(handed.code).toBe(1);
	const error = (handed.errors as { code?: string; message?: string }[] | undefined)?.[0];
	expect(error?.code).toBe("CANON_HANDBACK_UNCOVERED");
	expect(error?.message ?? "").toContain("foreign-notes/todo.txt");
	expect(error?.message ?? "").toContain("peer.txt");
	expect(error?.message ?? "").toContain("untouched.txt");
	const data = handed.data as { overall: string; uncovered_path: string | null; uncovered_paths: string[]; preserved_paths: string[] };
	expect(data.overall).toBe("REFUSED");
	expect(data.uncovered_path).toBe("foreign-notes/todo.txt");
	expect(data.uncovered_paths).toEqual(["foreign-notes/todo.txt", "peer.txt", "untouched.txt"]);
	expect(data.preserved_paths).toEqual(data.uncovered_paths);
	expect(git(f.work, ["symbolic-ref", "--quiet", "HEAD"]).trim()).toBe("refs/heads/o4-fresh");
	expect(git(f.work, ["rev-parse", "HEAD"]).trim()).toBe(f.branchHead);
	expect(git(f.work, ["diff", "--cached", "--name-only"]).trim()).toBe("peer.txt");
	expect(readFileSync(join(f.work, "peer.txt"), "utf8")).toBe("branch peer staged foreign\n");
	expect(readFileSync(join(f.work, "untouched.txt"), "utf8")).toBe("untouched foreign work\n");
	expect(readFileSync(join(f.work, "foreign-notes", "todo.txt"), "utf8")).toBe("foreign untracked work\n");
});

test("CANONHAND1 rework: untracked bytes changed after checkpoint and before cleanup refuse and remain on disk", async () => {
	const f = foreignBranchFixture();
	expect(typeof land.canonHandbackCommand).toBe("function");
	writeRaceGitWrapper(f.fakeBin);
	const target = join(f.work, "foreign-notes", "todo.txt");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: `${f.fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
		CANON_RACE_TARGET: target,
	};
	const handed = await withCwdAndEnv(f.work, env, () =>
		land.canonHandbackCommand!(request("canon-handback", [["--apply", true], ["--yes", true]])));
	expect(handed.code).toBe(1);
	const error = (handed.errors as { code?: string; message?: string }[] | undefined)?.[0];
	expect(error?.code).toBe("CANON_HANDBACK_UNTRACKED_CHANGED");
	expect(error?.message ?? "").toContain("foreign-notes/todo.txt");
	const data = handed.data as { overall: string; uncovered_path: string | null; checkpoint: { dir: string } | null };
	expect(data.overall).toBe("REFUSED");
	expect(data.uncovered_path).toBe("foreign-notes/todo.txt");
	expect(data.checkpoint).not.toBeNull();
	expect(existsSync(join(data.checkpoint!.dir, "manifest.json"))).toBe(true);
	expect(readFileSync(target, "utf8")).toBe("changed after manifest\n");
});
