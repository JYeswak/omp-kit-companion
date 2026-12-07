// MINESTATUS1 (ompkit-6r8a3): skill-mine never reports a blind run as OK. An
// enabled source that ends UNAVAILABLE, or a run that mined 0 sessions and 0
// repositories, reads overall DEGRADED with envelope ok false and exit 1, and
// still returns what it did mine. A source excluded by --source never counts.
// Planted negative: the parent's any-source-OK rule reads these runs as OK
// (sh scripts/plant-parent.sh src/skill-mine.ts SKILLMINE_MODULE -- bun test ...).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { SkillMineOptions, SkillMineReport } from "../../src/skill-mine.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// Runtime-selected module: the planted-negative box points SKILLMINE_MODULE at the parent's copy.
const { runSkillMine } = await import(process.env.SKILLMINE_MODULE ?? "../../src/skill-mine.ts") as {
	runSkillMine: (options: SkillMineOptions) => Promise<SkillMineReport>;
};

afterAll(cleanupAllOwnedTmp);

const repo = resolve(import.meta.dir, "../..");
const scratchParent = join(repo, "var", "agent-tmp");
mkdirSync(scratchParent, { recursive: true });

function put(path: string, content: string, mode = 0o644): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content, { mode });
	if (mode === 0o755) chmodSync(path, 0o755);
}

const CASS_SH = `#!/bin/sh
here="$(dirname "$0")"
if [ "$1" = "sessions" ]; then cat "$here/../cassdata/sessions.json"; exit 0; fi
if [ "$1" = "export" ]; then cat "$here/../cassdata/exports/$(basename "$2").json"; exit 0; fi
echo "unexpected cass argv: $*" >&2; exit 2
`;
// Agent Mail is absent in the fixture world: the live-root probe never reaches a host `am`.
const AM_SH = "#!/bin/sh\nexit 1\n";

interface Fixture {
	proj: string; mail: string; skills: string; sink: string;
	options: SkillMineOptions;
	env: Record<string, string>;
}

/** One project with cass sessions (two by default) and one mail teaching thread; `git` makes the project a repository. */
function makeFixture(label: string, shape: { git: boolean; sessions?: number }): Fixture {
	const root = ownedTmp(label, { root: scratchParent }).path;
	const home = join(root, "home");
	const bin = join(root, "bin");
	const proj = join(root, "proj");
	const tmp = join(root, "t");
	for (const dir of [home, proj, tmp]) mkdirSync(dir, { recursive: true });
	put(join(bin, "cass"), CASS_SH, 0o755);
	put(join(bin, "am"), AM_SH, 0o755);

	const names = ["sess-1", "sess-2"].slice(0, shape.sessions ?? 2);
	put(join(root, "cassdata", "sessions.json"), `${JSON.stringify(names.map(name => ({ source_path: name, workspace: proj })))}\n`);
	for (const name of names) {
		put(join(root, "cassdata", "exports", `${name}.json`), `${JSON.stringify([{ role: "user", text: "hello" }])}\n`);
	}

	const mail = join(root, "mail");
	const front = (id: string, subject: string) =>
		`{"id":"${id}","from":"a","to":"b","subject":"${subject}","thread_id":"t-release","created":"2026-11-05T10:00:00Z","project":"bravo-delta","importance":"normal","ack_required":false}`;
	put(join(mail, "projects", "bravo-delta", "messages", "2026", "11", "01__how-to__m1.md"),
		`---json ${front("m1", "How to cut a release")} ---\nHere is the drill:\n1. Run \`br create --title x\` to file the bead.\n2. Run \`br close --reason evidence\` after landing.\n`);
	put(join(mail, "projects", "bravo-delta", "messages", "2026", "11", "02__re-how-to__m2.md"),
		`---json ${front("m2", "Re: How to cut a release")} ---\nWorked, thanks. One addition: pass \`br close --reason evidence\` explicitly.\n`);

	const skills = join(root, "skills");
	mkdirSync(skills, { recursive: true });

	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	const pathValue = [bin, ...(process.env.PATH ?? "").split(delimiter)].join(delimiter);
	Object.assign(env, { HOME: home, TMPDIR: tmp, GIT_CEILING_DIRECTORIES: root, PATH: pathValue });
	if (shape.git) {
		const git = (argv: string[], extra: Record<string, string> = {}): void => {
			const ran = runFixture(["git", ...argv], { cwd: proj, env: { ...env, ...extra }, floor_s: fixtureDeadlineS() });
			expect(ran.rc).toBe(0);
		};
		const date = "2026-11-03T12:00:00Z";
		git(["init", "-b", "main", "-q", proj]);
		put(join(proj, "README.md"), "base\n");
		git(["add", "-A"]);
		git(["-c", "user.name=Skill Mine", "-c", "user.email=skill-mine@example.com", "commit", "--no-gpg-sign", "-q", "-m", "docs: readme base"],
			{ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
	}

	const sink = join(root, "sink", "candidates.jsonl");
	const options: SkillMineOptions = {
		since: "21d", mailArchive: mail, skillsDirs: [skills], sink,
		home, pathValue, cwd: proj, stateDir: join(home, ".local", "state", "omp-kit"),
		now: Date.parse("2026-11-10T00:00:00Z"),
	};
	return { proj, mail, skills, sink, options, env };
}

/** `omp-kit skill-mine --json` in the fixture world: exit status and parsed envelope. */
function cliRun(f: Fixture): { rc: number | null; envelope: { ok: boolean; errors?: unknown[]; data: SkillMineReport } } {
	// The fixture mail is dated 2026-11-05; a rolling window would expire it.
	const out = runFixture([process.execPath, resolve(repo, "src", "cli.ts"), "skill-mine", "--since", "2026-11-01T00:00:00Z",
		"--mail-archive", f.mail, "--skills-dir", f.skills, "--sink", f.sink, "--json"],
		{ cwd: f.proj, env: f.env, floor_s: 30 });
	return { rc: out.rc, envelope: JSON.parse(new TextDecoder().decode(out.stdout)) };
}

const workflowsOf = (report: { candidates: { workflow: string }[] }): string[] => report.candidates.map(candidate => candidate.workflow);

test("MINESTATUS1: git unavailable is DEGRADED, ok false and exit 1, with the mail candidates kept", async () => {
	const f = makeFixture("skill-mine-status-nogit", { git: false });
	const report = await runSkillMine(f.options);
	expect(report.sources.cass.status).toBe("OK");
	expect(report.sources.mail.status).toBe("OK");
	expect(report.sources.git.status).toBe("UNAVAILABLE");
	expect(report.sources.git.reason).toContain("no git repositories resolved");
	expect(report.overall).toBe("DEGRADED");
	// Only the verdict changes: what the working sources mined is returned and written.
	expect(workflowsOf(report)).toEqual(["mail-cut-release"]);
	expect(readFileSync(f.sink, "utf8").trim().split("\n")).toHaveLength(1);

	const cli = makeFixture("skill-mine-status-nogit-cli", { git: false });
	const { rc, envelope } = cliRun(cli);
	expect(envelope.errors ?? []).toEqual([]);
	expect(envelope.data.sources.git.status).toBe("UNAVAILABLE");
	expect(envelope.data.overall).toBe("DEGRADED");
	expect(envelope.ok).toBe(false);
	expect(rc).toBe(1);
	expect(workflowsOf(envelope.data)).toEqual(["mail-cut-release"]);
	expect(readFileSync(cli.sink, "utf8").trim().split("\n")).toHaveLength(1);
}, fixtureDeadlineS(30) * 1000);

test("MINESTATUS1: an excluded source does not degrade; nothing mined is DEGRADED; a healthy run is OK with exit 0", async () => {
	// The same repository-less project, with git excluded by --source: every enabled source is OK.
	const excluded = makeFixture("skill-mine-status-excluded", { git: false });
	const scoped = await runSkillMine({ ...excluded.options, sources: ["cass", "mail"] });
	expect(scoped.sources.git.status).toBe("UNAVAILABLE");
	expect(scoped.sources.git.reason).toContain("skipped by --source cass,mail");
	expect(scoped.coverage.sessions_mined).toBe(2);
	expect(scoped.overall).toBe("OK");

	// Every enabled source answers, but the window holds 0 sessions and 0 repositories.
	const empty = makeFixture("skill-mine-status-empty", { git: false, sessions: 0 });
	const blind = await runSkillMine({ ...empty.options, sources: ["cass", "mail"] });
	expect(blind.sources.cass.status).toBe("OK");
	expect(blind.sources.mail.status).toBe("OK");
	expect(blind.coverage.sessions_mined).toBe(0);
	expect(blind.coverage.git.repos).toBe(0);
	expect(blind.overall).toBe("DEGRADED");
	expect(workflowsOf(blind)).toEqual(["mail-cut-release"]);

	// No enabled source OK stays UNVERIFIED.
	const none = await runSkillMine({ ...makeFixture("skill-mine-status-none", { git: false }).options, sources: ["git"] });
	expect(none.sources.git.status).toBe("UNAVAILABLE");
	expect(none.overall).toBe("UNVERIFIED");

	// All three default sources healthy: OK, envelope ok true, exit 0.
	const healthy = makeFixture("skill-mine-status-healthy", { git: true });
	const { rc, envelope } = cliRun(healthy);
	expect(envelope.errors ?? []).toEqual([]);
	expect(envelope.data.sources.cass.status).toBe("OK");
	expect(envelope.data.sources.mail.status).toBe("OK");
	expect(envelope.data.sources.git.status).toBe("OK");
	expect(envelope.data.coverage.sessions_mined).toBe(2);
	expect(envelope.data.coverage.git.repos).toBe(1);
	expect(envelope.data.overall).toBe("OK");
	expect(envelope.ok).toBe(true);
	expect(rc).toBe(0);
}, fixtureDeadlineS(30) * 1000);
