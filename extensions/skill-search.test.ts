import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { privateLock } from "../src/kitlib/lock.ts";
import { resetSkillFindMemory } from "../src/skill-find.ts";
import skillSearch from "./skill-search.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../tests/cli/fixture-process.ts";
import { skillConfigFixtureOmp } from "../tests/cli/profile-fixture.ts";

type Tool = {
  name: string; description: string; approval: string; loadMode: string; readsSkillUris: boolean;
  execute: (id: string, params: { query: string; limit?: number }, signal?: AbortSignal, onUpdate?: unknown, ctx?: { sessionManager?: { getSessionId?: () => string } }) => Promise<{ content: { type: string; text: string }[]; details: Record<string, unknown> }>;
};

const chain: unknown = new Proxy(function () {}, { get: () => chain, apply: () => chain });
let tool: Tool;
let base = "";
let cleanup: () => void = () => {};
const saved: Record<string, string | undefined> = {};

function fakeOmp(rows: unknown[]): string {
  const path = join(base, "omp-fake");
  writeFileSync(path, `#!/bin/sh\nprintf '%s' '${JSON.stringify({ skills: rows })}'\n`);
  chmodSync(path, 0o755);
  return path;
}

function listed(name: string, description: string): unknown {
  const dir = join(base, "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n# ${name}\n`);
  return { name, description, filePath: join(dir, "SKILL.md"), baseDir: dir, source: "agents:user", hide: true };
}

beforeEach(() => {
  const tmp = ownedTmp("skill-search-ext");
  cleanup = tmp.cleanup;
  base = realpathSync(tmp.path);
  for (const key of ["OMP_KIT_OMP", "XDG_CACHE_HOME", "XDG_STATE_HOME", "HOME", "OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR", "OLLAMA_HOST"]) saved[key] = process.env[key];
  delete process.env.OMP_PROFILE;
  delete process.env.PI_PROFILE;
  delete process.env.PI_CODING_AGENT_DIR;
  process.env.HOME = join(base, "home");
  process.env.XDG_CACHE_HOME = join(base, "cache");
  process.env.XDG_STATE_HOME = join(base, "state");
  process.env.OLLAMA_HOST = "127.0.0.1:1";
  resetSkillFindMemory();
  let registered: Tool | undefined;
  skillSearch({ zod: chain, registerTool: (definition: Tool) => { registered = definition; } } as never);
  tool = registered!;
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  cleanup();
});

test("registers one essential, read-only skill_search tool that reads skill URIs", () => {
  expect(tool.name).toBe("skill_search");
  expect(tool.loadMode).toBe("essential");
  expect(tool.approval).toBe("read");
  expect(tool.readsSkillUris).toBe(true);
  expect(tool.description.split("\n")[0]).toContain("Find an installed skill");
});

test("canary logging is off by default and confined to the opted-in profile", async () => {
  process.env.OMP_KIT_OMP = fakeOmp([listed("ovnfs", "Isolated copy-on-write checkouts of any folder or git repository")]);
  const state = join(base, "state", "omp-kit"), log = join(state, "skill-search", "queries.jsonl");
  const agent = join(process.env.HOME!, ".omp", "profiles", "canary", "agent");
  mkdirSync(agent, { recursive: true });
  const config = join(agent, "config.yml");
  writeFileSync(config, 'skills:\n  manualSkills: # omp-kit log-queries\n    - "!(ovnfs)"\n');
  const query = "isolated checkout of a git repository";
  const ctx = { sessionManager: { getSessionId: () => "sess-42" } };
  process.env.OMP_PROFILE = "other";
  await tool.execute("4", { query }, undefined, undefined, ctx);
  expect(existsSync(log)).toBe(false);
  process.env.OMP_PROFILE = "canary";
  await tool.execute("5", { query }, undefined, undefined, ctx);
  const rows = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ profile: "canary", session: "sess-42", query, mode: "bm25", fallback: "EMBED_UNREACHABLE", top: [{ name: "ovnfs" }] });
  expect(Object.keys(rows[0]).sort()).toEqual(["fallback", "mode", "profile", "query", "session", "top", "ts"]);
  writeFileSync(config, 'skills:\n  manualSkills:\n    - "!(ovnfs)"\n');
  await tool.execute("6", { query }, undefined, undefined, ctx);
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
});

test("real CLI opt-in keeps colon-prefixed and home-relative paths out of the query log", async () => {
  const home = process.env.HOME!;
  const agent = join(home, ".omp", "profiles", "canary", "agent");
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, "config.yml"), "modelRoles: {}\n");
  const row = listed("ovnfs", "Isolated copy-on-write checkouts of any folder or git repository");
  const env = { ...process.env, XDG_CONFIG_HOME: join(base, "xdg-config"), XDG_DATA_HOME: join(base, "xdg-data") };
  const omp = await skillConfigFixtureOmp(base, "canary", env);
  const applied = await runFixtureAsync([
    process.execPath, join(import.meta.dir, "../src/cli.ts"), "skills", "manual", "--profile", "canary",
    "--root", join(base, "skills"), "--core", "ovnfs", "--log-queries", "--apply", "--yes", "--json",
  ], { cwd: base, env: { ...env, OMP_KIT_OMP: omp } });
  expect(applied.rc, Buffer.from(applied.stdout).toString()).toBe(0);
  process.env.OMP_PROFILE = "canary";
  process.env.OMP_KIT_OMP = fakeOmp([row]);
  const ctx = { sessionManager: { getSessionId: () => "sess-privacy" } };
  await tool.execute("1", { query: "isolate path:/Users/example/Private Case/client.txt" }, undefined, undefined, ctx);
  await tool.execute("2", { query: "isolate ~/Private Projects/canary.txt" }, undefined, undefined, ctx);
  await tool.execute("3", { query: "compare skill://ovnfs and https://example.invalid/guide" }, undefined, undefined, ctx);
  const log = readFileSync(join(base, "state", "omp-kit", "skill-search", "queries.jsonl"), "utf8");
  expect(log).not.toContain("Private Case");
  expect(log).not.toContain("Private Projects");
  expect(log.trim().split("\n").map(line => JSON.parse(line).query)).toEqual([
    "isolate path:<path>", "isolate <path>", "compare skill://ovnfs and https://example.invalid/guide",
  ]);
}, fixtureDeadlineS(10) * 1000);

test("a held log lock drops and counts a row without waiting for the lock holder", async () => {
  process.env.OMP_KIT_OMP = fakeOmp([listed("ovnfs", "Isolated copy-on-write checkouts of any folder or git repository")]);
  process.env.OMP_PROFILE = "canary";
  const agent = join(process.env.HOME!, ".omp", "profiles", "canary", "agent");
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, "config.yml"), 'skills:\n  manualSkills: # omp-kit log-queries\n    - "!(ovnfs)"\n');
  const state = join(base, "state", "omp-kit"), path = join(state, "skill-search", "queries.jsonl");
  const query = "isolated checkout of a git repository";
  const ctx = { sessionManager: { getSessionId: () => "sess-43" } };
  await tool.execute("1", { query }, undefined, undefined, ctx);
  chmodSync(path, 0o644);
  const lock = await privateLock({ namespace: "kitlib-jsonl", path }, { deadline_s: 0, state_dir: state });
  try {
    const outcome = await tool.execute("2", { query }, undefined, undefined, ctx);
    expect(outcome.content[0]?.text).toContain("skill://ovnfs");
    expect(outcome.details.query_log_dropped).toBe(1);
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(1);
  } finally {
    lock.release();
  }
  const outcome = await tool.execute("3", { query }, undefined, undefined, ctx);
  expect(outcome.details.query_log_dropped).toBe(1);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
});
test("finds a skill the catalog hides: every hit carries its skill:// URI", async () => {
  process.env.OMP_KIT_OMP = fakeOmp([
    listed("ovnfs", "Isolated copy-on-write checkouts of any folder or git repository"),
    listed("sbh", "Disk full, low space, ballast, pressure level"),
  ]);
  const result = await tool.execute("1", { query: "isolated checkout of a git repository" });
  expect(result.content[0]?.text).toContain("skill://ovnfs");
  expect(result.content[0]?.text).toContain("Read the best match with: read skill://NAME");
  expect(result.details).toMatchObject({ strong: true, stale: false, skills: 2 });
});

test("a task nothing covers is reported as no strong match", async () => {
  process.env.OMP_KIT_OMP = fakeOmp([listed("sbh", "Disk full, low space, ballast, pressure level")]);
  const result = await tool.execute("2", { query: "tune a piano string tension" });
  expect(result.content[0]?.text).toContain("no strong match");
  expect(result.details).toMatchObject({ strong: false });
});

test("an unusable discovery is an error the agent can read, not an empty answer", async () => {
  const broken = join(base, "omp-broken");
  writeFileSync(broken, "#!/bin/sh\nexit 3\n");
  chmodSync(broken, 0o755);
  process.env.OMP_KIT_OMP = broken;
  await expect(tool.execute("3", { query: "anything at all" })).rejects.toThrow(/DISCOVERY_FAILED/);
});
