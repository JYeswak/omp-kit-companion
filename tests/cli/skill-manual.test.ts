import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { YAML } from "bun";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { SKILLS_COMMAND, skillsManualCommand } from "../../src/skills-cli.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import {
	SkillManualError, currentManualSkills, planManual, readProfileConfig, scanSkillUsage, setManualSkills, verifyPlan,
} from "../../src/skill-manual.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { skillConfigFixtureOmp, yamlSkillConfigOmp } from "./profile-fixture.ts";

const entry = realpathSync(resolve(import.meta.dir, "../../src/cli.ts"));
let base = "";
let cleanup: () => void = () => {};
beforeEach(() => {
	const tmp = ownedTmp("skill-manual");
	cleanup = tmp.cleanup;
	base = realpathSync(tmp.path);
});
afterEach(() => cleanup());

const NAMES = ["ab-testing", "accounts-payable", "agent-memory", "how-we-work", "ovnfs", "twenty-create-app", "twenty-publish-app", "agents/jeff-planning-enhanced"];

test("one negation pattern hides exactly the non-core skills, including ones installed tomorrow", () => {
	const plan = planManual(NAMES, ["ovnfs", "how-we-work"]);
	expect(plan.patterns).toEqual(["!(how-we-work|ovnfs)", "*/*"]);
	expect(plan.core).toEqual(["how-we-work", "ovnfs"]);
	expect(plan.hidden).toEqual(["ab-testing", "accounts-payable", "agent-memory", "agents/jeff-planning-enhanced", "twenty-create-app", "twenty-publish-app"]);
	const globs = plan.patterns.map(pattern => new Bun.Glob(pattern));
	expect(globs.some(glob => glob.match("a-skill-added-next-week"))).toBe(true);
	expect(globs.some(glob => glob.match("ovnfs"))).toBe(false);
	expect(globs.some(glob => glob.match("how-we-work"))).toBe(false);
});

test("a namespaced core skill keeps the other aliases hidden by name instead of the namespace glob", () => {
	const plan = planManual([...NAMES, "plug/other"], ["ovnfs", "agents/jeff-planning-enhanced"]);
	expect(plan.patterns).toEqual(["!(ovnfs)", "plug/other"]);
	expect(plan.hidden).not.toContain("agents/jeff-planning-enhanced");
	expect(plan.hidden).toContain("plug/other");
});

test("a core with nothing real, or with glob metacharacters, is refused instead of written", () => {
	expect(() => planManual(NAMES, ["nope"])).toThrow(SkillManualError);
	expect(() => planManual([...NAMES, "odd(name)"], ["odd(name)"])).toThrow(/metacharacters/);
	expect(planManual(NAMES, ["ovnfs", "typo-name"]).unknown_core).toEqual(["typo-name"]);
});

const CONFIG = [
	"# profile for the claude seat",
	"modelRoles: {}",
	"skills:",
	"  # keep these",
	"  includeSkills:",
	"    - a",
	"    - b",
	"advisor:",
	"  enabled: false",
	"",
].join("\n");

test("manualSkills is added to an existing skills block without touching any other line", () => {
	const out = setManualSkills(CONFIG, ["!(a)", "*/*"]);
	expect(YAML.parse(out)).toEqual({ ...(YAML.parse(CONFIG) as object), skills: { includeSkills: ["a", "b"], manualSkills: ["!(a)", "*/*"] } });
	for (const line of CONFIG.split("\n")) expect(out.split("\n")).toContain(line);
	expect(out).toContain('  manualSkills:\n    - "!(a)"\n    - "*/*"');
});

test("manualSkills creates the skills block when absent, and replaces an existing block or flow list", () => {
	expect(YAML.parse(setManualSkills("advisor:\n  enabled: false\n", ["x"]))).toEqual({ advisor: { enabled: false }, skills: { manualSkills: ["x"] } });
	expect(YAML.parse(setManualSkills("", ["x"]))).toEqual({ skills: { manualSkills: ["x"] } });
	const withBlock = setManualSkills(CONFIG, ["old-1", "old-2"]);
	const replaced = setManualSkills(withBlock, ["new"]);
	expect((YAML.parse(replaced) as { skills: { manualSkills: string[] } }).skills.manualSkills).toEqual(["new"]);
	expect(replaced).not.toContain("old-1");
	expect(setManualSkills("skills:\n  manualSkills: [p, q]\n  includeSkills: [a]\nz: 1\n", ["r"])).toBe('skills:\n  includeSkills: [a]\n  manualSkills:\n    - "r"\nz: 1\n');
	const four = "skills:\n    includeSkills:\n        - a\nz: 1\n";
	expect(YAML.parse(setManualSkills(four, ["r"]))).toEqual({ skills: { includeSkills: ["a"], manualSkills: ["r"] }, z: 1 });
});

test("the kill switch removes only the manualSkills block, and the empty skills key with it", () => {
	const withBlock = setManualSkills(CONFIG, ["a"]);
	expect(setManualSkills(withBlock, null)).toBe(CONFIG);
	const only = setManualSkills("z: 1\n", ["a"]);
	expect(setManualSkills(only, null)).toBe("z: 1\n");
	expect(setManualSkills("z: 1\n", null)).toBe("z: 1\n");
	expect(currentManualSkills(withBlock)).toEqual(["a"]);
	expect(currentManualSkills("z: 1\n")).toEqual([]);
});

test("a shape the editor cannot prove is refused rather than guessed", () => {
	expect(() => setManualSkills("skills: {includeSkills: [a]}\n", ["x"])).toThrow(/block mapping/);
	expect(() => setManualSkills("- a\n- b\n", ["x"])).toThrow(SkillManualError);
	expect(() => setManualSkills("key: [unclosed\n", ["x"])).toThrow();
});

function session(path: string, lines: unknown[]): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, lines.map(line => JSON.stringify(line)).join("\n") + "\n");
}
const call = (name: string, args: unknown, tool = "read") => ({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t", name: tool, arguments: args }] } });

test("usage counts distinct sessions whose own tool calls read a skill, not mentions in results or prompts", () => {
	const root = join(base, "sessions");
	session(join(root, "p1", "one.jsonl"), [call("read", { path: "skill://alpha" }), call("read", { path: "skill://alpha/references/x.md" }), call("read", { path: "skill://beta" })]);
	session(join(root, "p1", "two.jsonl"), [call("read", { path: "skill://alpha" }), call("bash", { command: "cat /home/u/.agents/skills/gamma/SKILL.md" }),
		{ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "see skill://delta" }] } },
		{ type: "message", message: { role: "user", content: [{ type: "text", text: "use skill://delta please" }] } }]);
	session(join(root, "p1", "sub", "deep", "three.jsonl"), [call("read", { path: "skill://alpha" }), call("read", { path: "skill://unknown-skill" })]);
	const scan = scanSkillUsage([root], 30, new Set(["alpha", "beta", "gamma", "delta"]));
	expect(scan.usage).toEqual([
		{ name: "alpha", sessions: 3, reads: 4 },
		{ name: "beta", sessions: 1, reads: 1 },
		{ name: "gamma", sessions: 1, reads: 1 },
	]);
	expect(scan.files_scanned).toBe(3);
	expect(scan.truncated).toBe(false);
});

test("usage honours the day window by file mtime", () => {
	const root = join(base, "sessions");
	const old = join(root, "old.jsonl");
	session(old, [call("read", { path: "skill://alpha" })]);
	const past = new Date(Date.now() - 40 * 86_400_000);
	utimesSync(old, past, past);
	session(join(root, "new.jsonl"), [call("read", { path: "skill://beta" })]);
	expect(scanSkillUsage([root], 7, new Set(["alpha", "beta"])).usage.map(item => item.name)).toEqual(["beta"]);
	expect(scanSkillUsage([root], 60, new Set(["alpha", "beta"])).usage.map(item => item.name).sort()).toEqual(["alpha", "beta"]);
});

test("a profile config must be a real file and must not be shadowed by another file that sets manualSkills", () => {
	const dir = join(base, ".omp", "profiles", "p", "agent");
	mkdirSync(dir, { recursive: true });
	expect(() => readProfileConfig(base, "p")).toThrow(/does not exist/);
	writeFileSync(join(dir, "real.yml"), "a: 1\n");
	symlinkSync(join(dir, "real.yml"), join(dir, "config.yml"));
	expect(() => readProfileConfig(base, "p")).toThrow(/not a regular file/);
	utimesSync(join(dir, "real.yml"), new Date(), new Date());
});

// ---- the command, end to end: dry run, apply with a receipt, verification against what OMP reports, undo ----

function fakeOmp(reported: unknown): string {
	const path = join(base, `omp-${Math.random().toString(36).slice(2)}`);
	writeFileSync(path, `#!/bin/sh\ncase "$1" in config) printf '%s' '${JSON.stringify({ key: "skills.manualSkills", value: reported })}';; *) exit 9;; esac\n`);
	chmodSync(path, 0o755);
	return path;
}

function fixtureHome(): { home: string; config: string; skills: string } {
	const home = join(base, "home");
	const dir = join(home, ".omp", "profiles", "claude", "agent");
	const skills = join(base, "store");
	mkdirSync(dir, { recursive: true });
	mkdirSync(join(base, "state", "omp-kit"), { recursive: true, mode: 0o700 });
	chmodSync(join(base, "state", "omp-kit"), 0o700);
	for (const name of ["ovnfs", "how-we-work", "ab-testing", "sbh"]) {
		mkdirSync(join(skills, name), { recursive: true });
		writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} description that is a few words long\n---\n# ${name}\n`);
	}
	writeFileSync(join(dir, "config.yml"), CONFIG);
	return { home, config: join(dir, "config.yml"), skills };
}

function request(flags: Record<string, string | true>): ParsedCommand {
	const manual = SKILLS_COMMAND.subcommands!.find(command => command.name === "manual")!;
	return { command: manual, parent: SKILLS_COMMAND, flags: new Map(Object.entries(flags)), json: true, robot: false };
}

test("dry run is the default: it reports the plan and the catalog saving and writes nothing", async () => {
	const { home, config, skills } = fixtureHome();
	const before = readFileSync(config, "utf8");
	const result = await skillsManualCommand(request({ "--profile": "claude", "--core": "ovnfs,how-we-work", "--root": skills }), { ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state") });
	expect(result.code).toBe(0);
	const data = result.data as Record<string, any>;
	expect(data).toMatchObject({ action: "PLAN", profile: "claude", total: 4, hidden: 1, receipt_id: null });
	expect(data.patterns).toEqual(["!(how-we-work|ovnfs|sbh)"]);
	expect(data.catalog_after.skills).toBe(3);
	expect(data.catalog_before.skills).toBe(4);
	expect(data.catalog_after.bytes).toBeLessThan(data.catalog_before.bytes);
	expect(readFileSync(config, "utf8")).toBe(before);
});

test("apply writes through a receipt only after OMP reports the written list; --remove then restores the original bytes", async () => {
	const { home, config, skills } = fixtureHome();
	const original = readFileSync(config, "utf8");
	const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state") };
	const applied = await skillsManualCommand(request({ "--profile": "claude", "--core": "ovnfs,how-we-work", "--root": skills, "--apply": true, "--yes": true }),
		{ ...env, OMP_KIT_OMP: fakeOmp(["!(how-we-work|ovnfs|sbh)"]) });
	expect(applied.code).toBe(0);
	expect((applied.data as { action: string; receipt_id: string }).action).toBe("APPLIED");
	expect(YAML.parse(readFileSync(config, "utf8")).skills.manualSkills).toEqual(["!(how-we-work|ovnfs|sbh)"]);
	const removed = await skillsManualCommand(request({ "--profile": "claude", "--remove": true, "--root": skills, "--apply": true, "--yes": true }),
		{ ...env, OMP_KIT_OMP: fakeOmp([]) });
	expect((removed.data as { action: string }).action).toBe("APPLIED");
	expect(readFileSync(config, "utf8")).toBe(original);
	const again = await skillsManualCommand(request({ "--profile": "claude", "--remove": true, "--root": skills, "--apply": true, "--yes": true }), { ...env, OMP_KIT_OMP: fakeOmp([]) });
	expect((again.data as { action: string }).action).toBe("NO_CHANGE");
});

test("a write OMP does not report back is undone and refused, leaving the original config byte for byte", async () => {
	const { home, config, skills } = fixtureHome();
	const original = readFileSync(config, "utf8");
	const result = await skillsManualCommand(request({ "--profile": "claude", "--core": "ovnfs", "--root": skills, "--apply": true, "--yes": true }),
		{ ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state"), OMP_KIT_OMP: fakeOmp([]) });
	expect(result.code).toBe(3);
	expect(result.errors?.[0]?.code).toBe("EFFECT_UNVERIFIED");
	expect(readFileSync(config, "utf8")).toBe(original);
});

test("the core is an explicit operator decision: no default, exactly one source", async () => {
	const { home, skills } = fixtureHome();
	const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state") };
	expect((await skillsManualCommand(request({ "--profile": "claude", "--root": skills }), env)).errors?.[0]?.code).toBe("CORE_REQUIRED");
	expect((await skillsManualCommand(request({ "--profile": "claude", "--root": skills, "--core": "ovnfs", "--core-file": "/x" }), env)).errors?.[0]?.code).toBe("CORE_REQUIRED");
	expect((await skillsManualCommand(request({ "--profile": "claude", "--root": skills, "--core": "nonexistent" }), env)).errors?.[0]?.code).toBe("CORE_EMPTY");
	expect((await skillsManualCommand(request({ "--profile": "../x", "--root": skills, "--core": "ovnfs" }), env)).errors?.[0]?.code).toBe("SKILLS_USAGE");
});

test("the registered command dry-runs through the real CLI entry and refuses --apply without --yes", async () => {
	const { home, skills } = fixtureHome();
	const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state") };
	const dry = await runFixtureAsync([process.execPath, entry, "skills", "manual", "--profile", "claude", "--core", "ovnfs", "--root", skills, "--json"], { cwd: base, env });
	expect(dry.rc).toBe(0);
	expect(JSON.parse(Buffer.from(dry.stdout).toString()).data.action).toBe("PLAN");
	const noConsent = await runFixtureAsync([process.execPath, entry, "skills", "manual", "--profile", "claude", "--core", "ovnfs", "--root", skills, "--apply", "--json"], { cwd: base, env });
	expect(JSON.parse(Buffer.from(noConsent.stdout).toString()).errors[0].code).toBe("CONSENT_REQUIRED");
	expect(lstatSync(join(home, ".omp", "profiles", "claude", "agent", "config.yml")).isFile()).toBe(true);
	expect(readFileSync(join(home, ".omp", "profiles", "claude", "agent", "config.yml"), "utf8")).toBe(CONFIG);
});

// ---- must-keep, the plan self-check, and the apply/remove path through the real CLI entry ----

test("verifyPlan is the self-check: a pattern that leaks a core skill or misses a non-core skill is a refusal", () => {
	const all = ["a", "b", "c"];
	expect(verifyPlan(all, ["a"], ["!(a)"])).toEqual(["b", "c"]);
	expect(() => verifyPlan(all, ["a"], ["*"])).toThrow(/hides core: a/);
	expect(() => verifyPlan(all, ["a"], ["b"])).toThrow(/misses: c/);
	expect(() => verifyPlan(all, ["a"], [])).toThrow(SkillManualError);
	// A two-level alias is outside `*/*`: planManual must refuse the plan rather than write one that leaves it listed.
	expect(() => planManual(["x", "p/q/r"], ["x"])).toThrow(/misses: p\/q\/r/);
});

test("the shipped must-keep list is merged into every plan, even --top 1 from history", async () => {
	const { home, skills } = fixtureHome();
	// Joshua's must-keep policy is independent of the constant used to build the plan.
	const expected = [
		"how-we-work", "secret-emission-discipline", "dcg", "sbh", "ovnfs", "fleet-board", "verification-before-completion",
		"omp-kit-guide", "omp-kit-native", "zeststream-tmp", "beads-br", "commit",
	];
	for (const name of [...expected, "not-a-core-skill"]) {
		mkdirSync(join(skills, name), { recursive: true });
		writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} fixture\n---\n`);
	}
	const sessions = join(home, ".omp", "profiles", "claude", "agent", "sessions", "p");
	session(join(sessions, "s.jsonl"), [call("read", { path: "skill://ab-testing" }), call("read", { path: "skill://ab-testing" })]);
	const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state") };
	const result = await skillsManualCommand(request({ "--profile": "claude", "--from-history": "30", "--top": "1", "--root": skills }), env);
	expect(result.code).toBe(0);
	const data = result.data as { core: string[]; patterns: string[]; must_keep: string[] };
	expect(data.must_keep).toEqual(expected);
	expect(data.core).toEqual(["ab-testing", ...expected].sort());
	const hide = data.patterns.map(pattern => new Bun.Glob(pattern));
	for (const name of expected) expect(hide.some(pattern => pattern.match(name))).toBe(false);
	expect(hide.some(pattern => pattern.match("not-a-core-skill"))).toBe(true);
});

test("--must-keep FILE replaces the default; an empty file means none; a relative path is refused", async () => {
	const { home, skills } = fixtureHome();
	const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(base, "state") };
	const only = join(base, "keep.txt");
	writeFileSync(only, "# the one that matters\nab-testing\n");
	const replaced = await skillsManualCommand(request({ "--profile": "claude", "--core": "ovnfs", "--must-keep": only, "--root": skills }), env);
	expect((replaced.data as { core: string[] }).core).toEqual(["ab-testing", "ovnfs"]);
	const empty = join(base, "none.txt");
	writeFileSync(empty, "");
	const none = await skillsManualCommand(request({ "--profile": "claude", "--core": "ovnfs", "--must-keep": empty, "--root": skills }), env);
	expect((none.data as { core: string[] }).core).toEqual(["ovnfs"]);
	expect((await skillsManualCommand(request({ "--profile": "claude", "--core": "ovnfs", "--must-keep": "keep.txt", "--root": skills }), env)).errors?.[0]?.code).toBe("SKILLS_USAGE");
});

/** Explicit scratch HOME and XDG directories, even when using a real OMP. */
function cliEnv(home: string): Record<string, string | undefined> {
	return { ...process.env, HOME: home, XDG_CONFIG_HOME: join(base, "xdg-config"), XDG_DATA_HOME: join(base, "xdg-data"),
		XDG_STATE_HOME: join(base, "state"), XDG_CACHE_HOME: join(base, "cache"), OMP_PROFILE: undefined, PI_PROFILE: undefined, PI_CODING_AGENT_DIR: undefined };
}

type ReadbackEnv = Record<string, string | undefined> & { OMP_KIT_OMP: string };

async function cliEnvWithReadback(home: string): Promise<ReadbackEnv> {
	const env = cliEnv(home);
	return { ...env, OMP_KIT_OMP: await skillConfigFixtureOmp(base, "claude", env) };
}

async function ompReports(home: string, env: ReadbackEnv): Promise<unknown> {
	const result = await runFixtureAsync([env.OMP_KIT_OMP, "config", "get", "skills.manualSkills", "--json"], { cwd: home, env: { ...env, OMP_PROFILE: "claude" } });
	expect(result.rc).toBe(0);
	const parsed: unknown = JSON.parse(Buffer.from(result.stdout).toString());
	if (!parsed || typeof parsed !== "object" || !("value" in parsed)) throw new Error("OMP did not return a config value");
	return parsed.value;
}

test("--apply --yes and --remove --apply --yes work through the real CLI entry, verified by omp config get", async () => {
	const { home, config, skills } = fixtureHome();
	const env = await cliEnvWithReadback(home);
	const names = join(base, "core.txt");
	writeFileSync(names, "ab-testing\n");
	const apply = await runFixtureAsync([process.execPath, entry, "skills", "manual", "--profile", "claude", "--core-file", names, "--root", skills, "--apply", "--yes", "--json"], { cwd: base, env, floor_s: 60 });
	expect({ rc: apply.rc, err: Buffer.from(apply.stderr).toString() }).toEqual({ rc: 0, err: "" });
	const applied = JSON.parse(Buffer.from(apply.stdout).toString()).data;
	expect(applied).toMatchObject({ action: "APPLIED", hidden: 0 });
	expect(YAML.parse(readFileSync(config, "utf8")).skills.manualSkills).toEqual(["!(ab-testing|how-we-work|ovnfs|sbh)"]);
	expect(await ompReports(home, env)).toEqual(["!(ab-testing|how-we-work|ovnfs|sbh)"]);
	const remove = await runFixtureAsync([process.execPath, entry, "skills", "manual", "--profile", "claude", "--remove", "--root", skills, "--apply", "--yes", "--json"], { cwd: base, env, floor_s: 60 });
	expect(remove.rc).toBe(0);
	expect(JSON.parse(Buffer.from(remove.stdout).toString()).data.action).toBe("APPLIED");
	expect(readFileSync(config, "utf8")).toBe(CONFIG);
	expect(await ompReports(home, env)).toEqual([]);
});

for (const [label, original] of [
	["no trailing newline", "modelRoles: {}"],
	["CRLF with an existing skills mapping", "# profile\r\nskills:\r\n  includeSkills: [a]\r\n  # keep this\r\n"],
	["empty existing skills block", "skills: # keep this comment\n# another comment"],
	["explicit YAML document with a keep-chomp scalar", "---\nnotes: |+\n  café\n\n...\n"],
] as const) {
	test(`real CLI restores the original config bytes: ${label}`, async () => {
		const { home, config, skills } = fixtureHome();
		const bytes = Buffer.from(original);
		writeFileSync(config, bytes);
		const env = await cliEnvWithReadback(home);
		const args = [process.execPath, entry, "skills", "manual", "--profile", "claude", "--root", skills, "--apply", "--yes", "--json"];
		const apply = await runFixtureAsync([...args, "--core", "ovnfs"], { cwd: base, env, floor_s: 60 });
		expect(apply.rc).toBe(0);
		expect(JSON.parse(Buffer.from(apply.stdout).toString()).data.action).toBe("APPLIED");
		expect(await ompReports(home, env)).toEqual(["!(how-we-work|ovnfs|sbh)"]);
		const remove = await runFixtureAsync([...args, "--remove"], { cwd: base, env, floor_s: 60 });
		expect(remove.rc).toBe(0);
		expect(await ompReports(home, env)).toEqual([]);
		expect(readFileSync(config)).toEqual(bytes);
	});
}

test("real CLI only opts the chosen profile into logging and --remove clears it", async () => {
	const { home, config, skills } = fixtureHome();
	const env = await cliEnvWithReadback(home);
	const args = [process.execPath, entry, "skills", "manual", "--profile", "claude", "--root", skills, "--apply", "--yes", "--json"];
	const apply = await runFixtureAsync([...args, "--core", "ovnfs", "--log-queries"], { cwd: base, env, floor_s: 60 });
	expect(apply.rc).toBe(0);
	expect(await ompReports(home, env)).toEqual(["!(how-we-work|ovnfs|sbh)"]);
	expect(readFileSync(config, "utf8")).toContain("manualSkills: # omp-kit log-queries");
	const remove = await runFixtureAsync([...args, "--remove"], { cwd: base, env, floor_s: 60 });
	expect(remove.rc).toBe(0);
	expect(readFileSync(config, "utf8")).toBe(CONFIG);
});

for (const discovery of ["empty", "failed"] as const) {
	test(`real CLI kill switch clears logging with ${discovery} discovery`, async () => {
		const { home, config, skills } = fixtureHome();
		const env = await cliEnvWithReadback(home);
		const args = [process.execPath, entry, "skills", "manual", "--profile", "claude", "--apply", "--yes", "--json"];
		const apply = await runFixtureAsync([...args, "--root", skills, "--core", "ovnfs", "--log-queries"], { cwd: base, env });
		expect(apply.rc, Buffer.from(apply.stdout).toString()).toBe(0);
		expect(readFileSync(config, "utf8")).toContain("manualSkills: # omp-kit log-queries");
		const empty = join(base, "empty");
		mkdirSync(empty);
		const shim = join(base, "omp-discovery-down");
		writeFileSync(shim, '#!/bin/sh\nif [ "$1" = skill ]; then exit 73; fi\nexec "$FIXTURE_REAL_OMP" "$@"\n', { mode: 0o700 });
		const remove = await runFixtureAsync([...args, "--remove", ...(discovery === "empty" ? ["--root", empty] : [])], {
			cwd: base, env: discovery === "empty" ? env : { ...env, OMP_KIT_OMP: shim, FIXTURE_REAL_OMP: env.OMP_KIT_OMP },
		});
		const response = JSON.parse(Buffer.from(remove.stdout).toString());
		expect(remove.rc, JSON.stringify(response.errors)).toBe(0);
		expect(response.data).toMatchObject({ action: "APPLIED", log_queries: false });
		expect(readFileSync(config, "utf8")).toBe(CONFIG);
		expect(await ompReports(home, env)).toEqual([]);
	}, fixtureDeadlineS(10) * 1000);
}

for (const readback of ["unavailable", "inherited"] as const) {
	test(`real CLI kill switch keeps logging off when native readback is ${readback}`, async () => {
		const { home, config, skills } = fixtureHome();
		const env = await cliEnvWithReadback(home);
		const args = [process.execPath, entry, "skills", "manual", "--profile", "claude", "--apply", "--yes", "--json"];
		const apply = await runFixtureAsync([...args, "--root", skills, "--core", "ovnfs", "--log-queries"], { cwd: base, env });
		expect(apply.rc).toBe(0);
		expect(readFileSync(config, "utf8")).toContain("manualSkills: # omp-kit log-queries");
		const shim = join(base, "omp-readback");
		writeFileSync(shim, readback === "unavailable" ? "#!/bin/sh\nexit 73\n" : "#!/bin/sh\nprintf '%s\\n' '{\"value\":[\"inherited\"]}'\n", { mode: 0o700 });
		const remove = await runFixtureAsync([...args, "--root", skills, "--remove"], { cwd: base, env: { ...env, OMP_KIT_OMP: shim } });
		const response = JSON.parse(Buffer.from(remove.stdout).toString());
		expect(readFileSync(config)).toEqual(Buffer.from(CONFIG));
		expect(remove.rc).toBe(3);
		expect(response.errors[0].code).toBe("EFFECT_UNVERIFIED");
		expect(response.data).toMatchObject({ action: "APPLIED", log_queries: false, receipt_id: expect.any(String) });
		expect(response.meta.verification).toBe("UNVERIFIED");
	}, fixtureDeadlineS(10) * 1000);
}

test("real CLI refuses an unsupported OMP before writing config or a receipt", async () => {
	const { home, config, skills } = fixtureHome();
	const original = readFileSync(config);
	const inode = lstatSync(config).ino;
	const state = join(base, "state", "omp-kit");
	const before = readdirSync(state).sort();
	const shim = join(base, "omp-without-manual-skills");
	writeFileSync(shim, '#!/bin/sh\nprintf "%s\\n\\n%s\\n" "Unknown setting: skills.manualSkills" "Run omp config list to see available keys" >&2\nexit 1\n', { mode: 0o700 });
	const result = await runFixtureAsync([process.execPath, entry, "skills", "manual", "--profile", "claude", "--root", skills,
		"--core", "ovnfs", "--log-queries", "--apply", "--yes", "--json"], { cwd: base, env: { ...cliEnv(home), OMP_KIT_OMP: shim } });
	expect(result.rc).toBe(3);
	expect(JSON.parse(Buffer.from(result.stdout).toString()).errors[0]).toMatchObject({ code: "OMP_UNSUPPORTED", remediation: expect.stringContaining("18.17.0") });
	expect(readFileSync(config)).toEqual(original);
	expect(lstatSync(config).ino).toBe(inode);
	expect(readdirSync(state).sort()).toEqual(before);
}, fixtureDeadlineS(10) * 1000);

test("real CLI rolls back when the profile-YAML readback drops the written list", async () => {
	const { home, config, skills } = fixtureHome();
	const env = { ...cliEnv(home), OMP_KIT_OMP: yamlSkillConfigOmp(base, "claude", true) };
	const result = await runFixtureAsync([process.execPath, entry, "skills", "manual", "--profile", "claude", "--root", skills,
		"--core", "ovnfs", "--log-queries", "--apply", "--yes", "--json"], { cwd: base, env });
	expect(result.rc).toBe(3);
	expect(JSON.parse(Buffer.from(result.stdout).toString()).errors[0].code).toBe("EFFECT_UNVERIFIED");
	expect(readFileSync(config)).toEqual(Buffer.from(CONFIG));
}, fixtureDeadlineS(10) * 1000);
