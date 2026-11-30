import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { privateLock } from "../../src/kitlib/lock.ts";
import { LOG_BYTES_MAX, canaryReport, type CanaryReport, fallbackCode, logSkillSearch, queryLogPath, readSearchLog, scanSessionReads, type SearchRow } from "../../src/skill-canary.ts";
import { SKILLS_COMMAND, skillsCanaryCommand } from "../../src/skills-cli.ts";
import { renderPlain, scrubPaths, type FindResult } from "../../src/skill-find.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

let base = "";
let cleanup: () => void = () => {};
beforeEach(() => {
	const tmp = ownedTmp("skill-canary");
	cleanup = tmp.cleanup;
	base = realpathSync(tmp.path);
});
afterEach(() => cleanup());

const result = (names: string[], mode: "bm25" | "hybrid" = "hybrid"): FindResult => ({
	query: "q", strong: true, mode,
	hits: names.map((name, i) => ({ name, description: `${name} description that must not be logged`, uri: `skill://${name}`, score: 10 - i, confidence: 0.5 })),
});

function canaryEnv(profile = "canary") {
	const home = join(base, "home");
	const agent = join(home, ".omp", "profiles", profile, "agent");
	mkdirSync(agent, { recursive: true });
	writeFileSync(join(agent, "config.yml"), 'skills:\n  manualSkills: # omp-kit log-queries\n    - "!(core-skill)"\n');
	return { ...process.env, HOME: home, OMP_PROFILE: profile, PI_CODING_AGENT_DIR: undefined, XDG_STATE_HOME: join(base, "state") };
}

test("a skill_search call logs the query, top-5 names with scores, fallback code, time and session, and nothing else", async () => {
	const env = canaryEnv();
	await logSkillSearch("verify a tracker bead", result(["a", "b", "c", "d", "e", "f"]), "EMBED_TIMEOUT: no answer within 150 ms (see /Users/x/.cache/y/z)", "sess-1", env, new Date("2026-11-29T10:00:00Z"));
	const path = queryLogPath(env);
	expect(path).toBe(join(base, "state", "omp-kit", "skill-search", "queries.jsonl"));
	expect(statSync(path).mode & 0o777).toBe(0o600);
	const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
	expect(rows).toEqual([{
		ts: "2026-11-29T10:00:00.000Z", profile: "canary", session: "sess-1", query: "verify a tracker bead", mode: "hybrid", fallback: "EMBED_TIMEOUT",
		top: [{ name: "a", score: 10 }, { name: "b", score: 9 }, { name: "c", score: 8 }, { name: "d", score: 7 }, { name: "e", score: 6 }],
	}]);
	expect(readFileSync(path, "utf8")).not.toContain("description");
	expect(fallbackCode("disabled by --bm25")).toBe("disabled by --bm25");
	expect(fallbackCode(undefined)).toBeNull();
	expect(readSearchLog(env, 0)).toHaveLength(1);
	expect(readSearchLog(env, Date.parse("2026-12-01T00:00:00Z"))).toHaveLength(0);
});

test("persisted queries replace absolute paths and credential shapes before writing", async () => {
	const env = canaryEnv();
	const token = "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789";
	await logSkillSearch("check /Users/example/Private Client Space/confidential.yaml", result(["a"]), undefined, "s1", env);
	await logSkillSearch(`check ${token}`, result(["a"]), undefined, "s2", env);
	await logSkillSearch('connect with api_key="synthetic marker"', result(["a"]), undefined, "s3", env);
	await logSkillSearch("check /Users/example/Private Case/client.txt DUMMY_REVIEW_VALUE_NEVER_A_REAL_SECRET", result(["a"]), undefined, "s4", env);
	const raw = readFileSync(queryLogPath(env), "utf8");
	expect(raw.includes(token)).toBe(false);
	expect(raw.includes("synthetic marker")).toBe(false);
	expect(raw).not.toContain("Client Space");
	expect(raw).not.toContain("confidential.yaml");
	expect(raw).not.toContain("Case/client.txt");
	expect(raw).not.toContain("DUMMY_REVIEW_VALUE");
	expect(readSearchLog(env).map(row => row.query)).toEqual(["check <path>", "<redacted>", "<redacted>", "check <path>"]);
});

test("an existing query log is forced to mode 0600 before appending", async () => {
	const env = canaryEnv();
	await logSkillSearch("first", result(["a"]), undefined, "s1", env);
	const path = queryLogPath(env);
	chmodSync(path, 0o644);
	await logSkillSearch("second", result(["a"]), undefined, "s2", env);
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(readSearchLog(env)).toHaveLength(2);
});

test("lock contention never queues a retry behind the holder", async () => {
	const env = canaryEnv();
	await logSkillSearch("seed", result(["a"]), undefined, "s1", env);
	const path = queryLogPath(env);
	const lock = await privateLock({ namespace: "kitlib-jsonl", path }, { deadline_s: fixtureDeadlineS(), state_dir: join(env.XDG_STATE_HOME, "omp-kit") });
	const pending = logSkillSearch("contended", result(["a"]), undefined, "s2", env);
	try {
		const { promise: nextTick, resolve } = Promise.withResolvers<string>();
		setImmediate(() => resolve("waited"));
		expect(await Promise.race([pending, nextTick])).toBe("dropped");
	} finally {
		lock.release();
		await pending;
	}
});

test("logging never fails a search: an unwritable state dir and a full log are both silent", async () => {
	const blocked = join(base, "blocked");
	writeFileSync(blocked, "a file where the state dir should be");
	await expect(logSkillSearch("q", result(["a"]), undefined, "s", { ...canaryEnv(), XDG_STATE_HOME: blocked })).resolves.toBe("dropped");
	const env = { ...canaryEnv(), XDG_STATE_HOME: join(base, "state2") };
	mkdirSync(join(base, "state2", "omp-kit", "skill-search"), { recursive: true, mode: 0o700 });
	writeFileSync(queryLogPath(env), `${"x".repeat(LOG_BYTES_MAX + 10)}\n`, { mode: 0o600 });
	const before = statSync(queryLogPath(env)).size;
	await logSkillSearch("q", result(["a"]), undefined, "s", env);
	expect(statSync(queryLogPath(env)).size).toBe(before);
});

const T0 = Date.now() - 3_600_000;
const iso = (offsetS: number): string => new Date(T0 + offsetS * 1000).toISOString();
const search = (session: string, at: number, top: string[], fallback: string | null = null): SearchRow => ({ ts: iso(at), profile: "canary", session, query: `q${at}`, top: top.map((name, i) => ({ name, score: 5 - i })), mode: "hybrid", fallback });
const readOf = (name: string, at: number) => ({ name, ms: T0 + at * 1000 });

test("the report counts searches per session, unanswered searches, hidden reads via search vs by name, and unsearched hidden reads", () => {
	const hidden = new Set(["alpha", "beta", "gamma"]);
	const searches = [
		search("S1", 0, ["alpha", "beta"]), search("S1", 10, ["gamma"], "EMBED_TIMEOUT"), search("S3", 5, ["alpha"]),
	];
	const transcripts = [
		{ session: "S1", reads: [readOf("alpha", 1), readOf("beta", 3), readOf("core-skill", 4)] },
		{ session: "S2", reads: [readOf("gamma", 2), readOf("gamma", 9)] },
	];
	expect(canaryReport(searches, transcripts, hidden)).toEqual({
		searches: 3, sessions_with_search: 2, searches_per_session: { mean: 1.5, max: 2 },
		searches_without_read: { count: 2, rate: 0.67 }, fallbacks: { EMBED_TIMEOUT: 1 }, hidden_skills: 3,
		hidden_reads: { via_search: 2, by_name: 2 },
		hidden_reads_without_any_search: [{ name: "gamma", reads: 2, sessions: 1 }],
		log_sessions_without_transcript: 1,
	});
});

test("a read before the search, or after the next search, does not convert it; a read by name in a searching session is not a possible miss", () => {
	const rows = [search("S", 10, ["alpha"]), search("S", 20, ["beta"])];
	const report = canaryReport(rows, [{ session: "S", reads: [readOf("alpha", 5), readOf("alpha", 25), readOf("gamma", 30)] }], new Set(["alpha", "gamma"]));
	expect(report.searches_without_read.count).toBe(2);
	expect(report.hidden_reads).toEqual({ via_search: 1, by_name: 2 });
	expect(report.hidden_reads_without_any_search).toEqual([]);
});

function session(path: string, id: string | null, rows: unknown[]): void {
	mkdirSync(join(path, ".."), { recursive: true });
	const header = id === null ? [] : [JSON.stringify({ type: "session", id })];
	writeFileSync(path, [...header, ...rows.map(row => JSON.stringify(row))].join("\n") + "\n");
}
const readRow = (name: string, at: number, tool = "read") => ({ timestamp: iso(at), type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t", name: tool, arguments: { path: `skill://${name}` } }] } });

test("session reads carry the session header id and transcript timestamps, bounded by the window", () => {
	const root = join(base, "sessions");
	session(join(root, "p", "a.jsonl"), "HEADER-ID", [readRow("alpha", 1), readRow("beta", -86_400 * 40), { timestamp: iso(2), type: "message", message: { role: "toolResult", content: [{ type: "text", text: "skill://beta" }] } }]);
	session(join(root, "p", "b.jsonl"), null, [readRow("alpha", 3)]);
	const scan = scanSessionReads([root], T0 - 86_400_000, new Set(["alpha", "beta"]));
	expect(scan.sessions).toEqual([{ session: "HEADER-ID", reads: [{ name: "alpha", ms: T0 + 1000 }] }, { session: "b", reads: [{ name: "alpha", ms: T0 + 3000 }] }]);
});

function fakeOmp(reported: unknown): string {
	const path = join(base, "omp-fake");
	writeFileSync(path, `#!/bin/sh\ncase "$1" in config) printf '%s' '${JSON.stringify({ key: "skills.manualSkills", value: reported })}';; *) exit 9;; esac\n`);
	chmodSync(path, 0o755);
	return path;
}

test("canary-report joins the query log with a profile's transcripts through the command", async () => {
	const env = { ...canaryEnv(), OMP_KIT_OMP: fakeOmp(["!(core-skill)"]) };
	const home = env.HOME;
	const skills = join(base, "store");
	for (const name of ["alpha", "beta", "core-skill"]) {
		mkdirSync(join(skills, name), { recursive: true });
		writeFileSync(join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} words\n---\n# ${name}\n`);
	}
	const log = queryLogPath(env);
	mkdirSync(join(log, ".."), { recursive: true });
	const queries = [
		search("S1", 0, ["alpha"]), search("S1", 60, ["alpha"], "EMBED_UNREACHABLE"),
		search("EMPTY", 0, ["alpha"]), search("MISSING", 0, ["alpha"]),
		{ ...search("FOREIGN", 0, ["alpha"]), profile: "other" },
		{ ...search("LEGACY", 0, ["alpha"]), profile: undefined },
	];
	writeFileSync(log, queries.map(row => JSON.stringify(row)).join("\n") + "\n");
	session(join(home, ".omp", "profiles", "canary", "agent", "sessions", "p", "s1.jsonl"), "S1", [readRow("alpha", 5), readRow("beta", 100)]);
	const empty = join(home, ".omp", "profiles", "canary", "agent", "sessions", "p", "empty.jsonl");
	session(empty, "EMPTY", []);
	const old = new Date(T0 - 40 * 86_400_000);
	utimesSync(empty, old, old);
	session(join(home, ".omp", "profiles", "other", "agent", "sessions", "p", "foreign.jsonl"), "FOREIGN", []);
	const manual = SKILLS_COMMAND.subcommands!.find(command => command.name === "canary-report")!;
	const request: ParsedCommand = { command: manual, parent: SKILLS_COMMAND, flags: new Map([["--profile", "canary"], ["--root", skills], ["--since", "7"]]), json: true, robot: false };
	const out = await skillsCanaryCommand(request, env);
	expect(out.code).toBe(0);
	const data = out.data as { report: CanaryReport; text: string };
	expect(data.report).toMatchObject({
		searches: 4, sessions_with_search: 3, hidden_skills: 2, fallbacks: { EMBED_UNREACHABLE: 1 }, log_sessions_without_transcript: 1,
		hidden_reads: { via_search: 1, by_name: 1 }, hidden_reads_without_any_search: [],
	});
	expect(data.report.searches_without_read).toEqual({ count: 3, rate: 0.75 });
	expect(data.text).toContain("4 searches in 3 sessions");
});

test("warnings and fallback notes never carry home, cache or state paths", () => {
	expect(scrubPaths("EPERM: open '/Users/josh/.cache/omp-kit/skill-find/index-v1-claude.json' failed; A/B test; a/b/c")).toBe("EPERM: open '<path>' failed; A/B test; a/b/c");
	expect(scrubPaths("/x/".repeat(50_000) + "!").length).toBeGreaterThan(0);
	const status = { skills: 1, source: "rebuilt" as const, reason: "no-cache", age_s: 0, stale: true, excluded_hidden: 0, cache_path: "/Users/josh/.cache/x.json", warning: "index cache not written: EACCES /Users/josh/Library/Application Support/Private Cache/x.json" };
	const text = renderPlain(result(["a"]), status, { used: false, ms: 1, note: "EMBED_FAILED: boom at /Users/josh/.local/state/Private Project/omp-kit/y" });
	expect(text).not.toContain("/Users/josh");
	expect(text).not.toContain("Support/Private Cache/x.json");
	expect(text).not.toContain("Project/omp-kit/y");
	expect(scrubPaths('open "/Users/example/Private Project/file.txt" failed')).toBe('open "<path>" failed');
	expect(scrubPaths("open /private.txt")).toBe("open <path>");
	expect(scrubPaths("open file:///home/example/project and notes")).toBe("open <path>");
	expect(scrubPaths("open C:\\Users\\example\\Private Project\\file.txt")).toBe("open <path>");
	expect(text).toContain("warning: index cache not written: EACCES <path>");
	expect(text).toContain("embeddings not used (EMBED_FAILED: boom at <path>)");
	const reviewerPath = "/Users/example/Private Case/client.txt";
	const reviewerText = renderPlain(result(["a"]), { ...status, warning: `EACCES: open '${reviewerPath}'` }, { used: false, ms: 1, note: `EMBED_FAILED: open '${reviewerPath}'` });
	expect(reviewerText).not.toContain("Case/client.txt");
	expect(reviewerText).toContain("warning: EACCES: open '<path>'");
	expect(reviewerText).toContain("embeddings not used (EMBED_FAILED: open '<path>')");
});
