// Affected-test source dependencies: src/land.ts, scripts/fresh-gate.sh
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { gate, gateFunctions } from "./fresh-gate.helpers.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead, scratch, templateBare } from "./private-index-land.helpers.ts";

// The module is runtime-selected: a planted box sets LAND_MODULE to an older copy of src/land.ts (the parent commit's),
// so this one test file can run against either implementation. A static import cannot express that.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

/** `ovnfs new --name N --rev R` as a git clone of the calling repository detached at R (no cpSync: the suite also runs in an
 * ovnfs NFS checkout, where copyfile fails ENOTSUP), keeping the same origin; `rm N` removes it. */
function writeOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		'case "$1" in',
		"  new)",
		'    shift; name=""; rev=""',
		'    while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2 ;; --rev) rev="$2"; shift 2 ;; *) shift ;; esac; done',
		'    dest="$OVNFS_COPY_ROOT/$name"',
		'    git clone -q --no-hardlinks "$PWD" "$dest" || exit 1',
		'    git -C "$dest" remote set-url origin "$(git remote get-url origin)" || exit 1',
		'    git -C "$dest" checkout -q --detach "$rev" || exit 1',
		'    printf "%s\\n" "$dest" ;;',
		"  rm)",
		'    rm -rf "$OVNFS_COPY_ROOT/$2" ;;',
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

/** A work clone of a bare origin cloned from the suite's template (its base commit already pushed), with one reviewed commit
 * built directly on the origin tip on a side branch. The parent ships no gate, so land runs the working tree's stand-in. */
function setup(gateLog: string) {
	const id = globalThis.fixtureNumber++;
	const bare = join(scratch, `notes-base-origin-${id}.git`);
	const work = join(scratch, `notes-base-work-${id}`);
	git(scratch, ["clone", "-q", "--bare", "--no-hardlinks", templateBare, bare]);
	git(scratch, ["clone", "-q", "--no-hardlinks", bare, work]);
	mkdirSync(join(work, ".git", "info"), { recursive: true });
	writeFileSync(join(work, ".git", "info", "exclude"), "/var/agent-tmp/\n", { flag: "a" });
	git(work, ["rm", "-qf", "--ignore-unmatch", "--", "scripts/fresh-gate.sh"]);
	git(work, ["commit", "--allow-empty", "-m", "feat(gate): the parent ships no gate [test]"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	// The working tree's stand-in gate logs its arguments and answers GREEN for the candidate ($2).
	mkdirSync(join(work, "scripts"), { recursive: true });
	mkdirSync(join(work, "var", "agent-tmp"), { recursive: true });
	writeFileSync(join(work, "scripts", "fresh-gate.sh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(gateLog)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\n`);
	const base = remoteHead(work);
	git(work, ["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "reviewed.txt"), "reviewed bytes\n");
	git(work, ["add", "--", "reviewed.txt"]);
	git(work, ["commit", "-m", "feat(land): reviewed exact-parent commit [test]"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	const fakeBin = join(scratch, `notes-base-bin-${id}`);
	mkdirSync(fakeBin);
	writeOvnfs(fakeBin);
	const copyRoot = join(scratch, `notes-base-co-${id}`);
	mkdirSync(copyRoot);
	const hold = [{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	return { work, base, reviewed, fakeBin, hold, env: { OVNFS_COPY_ROOT: copyRoot } };
}

/** Run landCommand in this process from `cwd` under exactly `env`, restoring cwd and every variable afterwards. */
async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

test("LANDNOTESBASE1 exact-parent runs the candidate's gate with the verified parent as --base, never an empty base", async () => {
	const gateLog = join(scratch, `notes-base-gate-${globalThis.fixtureNumber++}.log`);
	writeFileSync(gateLog, "");
	const fixture = setup(gateLog);
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	const result = await landIn(fixture.work, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.data.overall).toBe("PUSHED");
	expect(remoteHead(fixture.work)).toBe(fixture.reviewed);
	// The gate ran once, on the exact candidate, with the exact parent land verified as its base, so the notes stage
	// checks parent..candidate only instead of guessing a base from the newest local tag.
	expect(readFileSync(gateLog, "utf8").trim().split("\n")).toEqual([`--commit ${fixture.reviewed} --base ${fixture.base}`]);
	expect(git(fixture.work, ["rev-parse", `${fixture.reviewed}^`]).trim()).toBe(fixture.base);
});

// A rename commit with --base: `git diff --name-only BASE COMMIT` folds the rename into its destination and drops the
// source path (e023277a omitted extensions/kit-write-ledger.ts, af1e794a extensions/kit-sdk-lifecycle.test.ts), so
// deleted_code and importer expansion missed the tests of the moved file. The base range must list what diff-tree lists.
test("LANDNOTESBASE2 the --base changed-file set keeps a renamed commit's source path, as diff-tree does", () => {
	const source = readFileSync(gate, "utf8");
	const repo = join(scratch, `changed-base-${globalThis.fixtureNumber++}`);
	mkdirSync(repo);
	git(repo, ["init", "-q", "--initial-branch=main"]);
	const body = Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};\n`).join("");
	mkdirSync(join(repo, "extensions"));
	writeFileSync(join(repo, "extensions/old-name.ts"), body);
	writeFileSync(join(repo, "extensions/untouched.ts"), "export {};\n");
	git(repo, ["add", "."]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "base"]);
	const base = git(repo, ["rev-parse", "HEAD"]).trim();
	git(repo, ["mv", "extensions/old-name.ts", "extensions/new-name.ts"]);
	git(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "rename"]);
	const commit = git(repo, ["rev-parse", "HEAD"]).trim();
	const probe = join(repo, ".probe.sh");
	const changed = (script: string, baseArg: string) => {
		writeFileSync(probe, `set -eu\n${gateFunctions(script, ["commit_changed_files"])}commit_changed_files "$1" "$2" "$3"\n`);
		const result = runFixture(["sh", probe, repo, baseArg, commit], { cwd: repo, floor_s: 30 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		return new TextDecoder().decode(result.stdout).trim().split("\n").sort();
	};
	const expected = ["extensions/new-name.ts", "extensions/old-name.ts"];
	expect(changed(source, "")).toEqual(expected);
	expect(changed(source, base)).toEqual(expected);
	// Mutant: default rename detection drops the source, the gap this guards.
	const mutant = source.replace("diff --no-renames --name-only", "diff --name-only");
	expect(mutant).not.toBe(source);
	expect(changed(mutant, base)).toEqual(["extensions/new-name.ts"]);
});
