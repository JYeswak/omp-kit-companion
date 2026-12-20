import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunResult } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { nativeBr } from "./lib/native-br.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const TEST_BUDGET_MS = fixtureDeadlineS(20) * 1_000;

afterAll(cleanupAllOwnedTmp);
const ROOT = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();
const AUTHOR = "FxAuthor";
const BUILDER = "FxBuilder";
const OTHER = "FxPeerOther";
const OBSERVER = "FxObserver";
const SAME = "FxPeerSame";
const SHA = "a7f7182".padEnd(40, "0");
const BLOCKS = new Map([[AUTHOR, 41], [BUILDER, 42], [SAME, 43], [OTHER, 44], [OBSERVER, 45]]);
const ROUTER = process.env.REVIEW_ROUTE_UNDER_TEST ?? join(ROOT, "scripts/review-route.py");

const ROSTER = {
	sessions: {
		fx: {
			director: "FxObserver",
			seats: {
				FxAuthor: { role: "builder", profile: "codex", model: "openai-codex/gpt-6.2-sol" },
				FxBuilder: { role: "builder", profile: "codex", model: "openai-codex/gpt-6.2-sol" },
				FxPeerSame: { role: "builder", profile: "codex", model: "openai-codex/gpt-6.2-sol" },
				FxPeerOther: { role: "grader", profile: "claude", model: "anthropic/claude-sonnet-5-5" },
				FxObserver: { role: "director", profile: "codex", model: "openai-codex/gpt-6.2-sol" },
			},
		},
	},
};

function statusOf(node: unknown): string {
	if (node && typeof node === "object" && "status" in node && typeof node.status === "string") return node.status;
	throw new Error("native tracker returned no status");
}
function textOf(node: unknown): string {
	if (node && typeof node === "object" && "text" in node && typeof node.text === "string") return node.text;
	return "";
}
async function fixture(agents: string[], loads: string[] = [], options: { refusedPane?: string; beforeHandoff?: boolean } = {}) {
	const repo = ownedTmp("review-route-native").path;
	const bin = join(repo, "bin");
	mkdirSync(bin);
	const backend = nativeBr();
	const python = Bun.which("python3");
	if (!python) throw new Error("review route fixture requires python3");
	const mailLog = join(repo, "mail.log"), sendLog = join(repo, "send.log");
	const env: Record<string, string> = {
		HOME: repo, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0",
		GIT_CEILING_DIRECTORIES: repo,
		PATH: `${bin}:${process.env.PATH ?? ""}`, AGENT_NAME: BUILDER,
		OMP_KIT_FLEET_ROSTER: join(repo, "roster.json"),
		REVIEW_ROUTE_SESSION: "fx",
		AM_FIXTURE_AGENTS: JSON.stringify(agents),
		AM_MAIL_LOG: mailLog,
		FX_SEND_LOG: sendLog,
		FX_REFUSED_PANE: options.refusedPane ?? "",
	};
	const db = join(repo, ".beads/beads.db");
	const checked = async (argv: string[]) => {
		const result = await runFixtureAsync(argv, { cwd: repo, env });
		if (result.rc !== 0 || result.truncated) throw new Error(`${argv.join(" ")}: ${result.rc}\n${output(result)}`);
		return decoder.decode(result.stdout).trim();
	};
	const br = (...args: string[]) => checked([backend, "--db", db, "--no-auto-import", "--no-auto-flush", ...args]);
	await br("init", "--prefix", "rr", "--actor", BUILDER);
	const roster = structuredClone(ROSTER);
	for (const [name, seat] of Object.entries(roster.sessions.fx.seats)) {
		if (agents.includes(name)) Object.assign(seat, { block: BLOCKS.get(name) });
	}
	writeFileSync(join(repo, "roster.json"), JSON.stringify(roster));
	// Keep the parent plant offline and catch any attempted retired send.
	writeFileSync(join(bin, "am"), `#!${process.execPath}
const fs = require("node:fs");
const a = process.argv.slice(2);
if (a[0] === "agents" && a[1] === "list") console.log(process.env.AM_FIXTURE_AGENTS);
else if (a[0] === "file_reservations" && a[1] === "conflicts") console.log("No conflicts detected.");
else if (a[0] === "mail" && a[1] === "send") { fs.appendFileSync(process.env.AM_MAIL_LOG, a.join("\\n") + "\\n---\\n"); console.log("sent"); }
else process.exit(9);
`, { mode: 0o755 });
	// Native delivery is the external boundary; the real router owns the tracker receipt.
	writeFileSync(join(bin, "omp-kit"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] !== "send" || !args.includes("--json")) process.exit(9);
const [, session, pane, message] = args;
fs.appendFileSync(process.env.FX_SEND_LOG, JSON.stringify({ session, pane, message }) + "\\n");
if (pane === process.env.FX_REFUSED_PANE) {
	console.log(JSON.stringify({ ok: false, data: {}, errors: [{ code: "NO_SEAT", message: "no fresh kit-seat heartbeat" }] }));
	process.exit(2);
}
console.log(JSON.stringify({ ok: true, data: { overall: "OK", status: "OK", session, pane, sends: 1 }, errors: [] }));
`, { mode: 0o755 });
	const records = [
		{ id: "rr-main", assignee: BUILDER },
		{ id: "rr-self", assignee: AUTHOR },
		...loads.map((assignee, index) => ({ id: `rr-load${index}`, assignee })),
	].map(row => ({
		...row, title: "Review handoff fixture", issue_type: "task", priority: 2,
		created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", created_by: AUTHOR,
		status: options.beforeHandoff && row.id === "rr-main" ? "in_progress" : "in_review",
		description: "WHAT: Route a review handoff. WHY: wake the reviewer.",
		acceptance_criteria: [
			"- [x] [a] [build] control: reviewed payload exists `test -f review-payload` -> rc 0",
			"- [x] [b] [build] planted: missing payload refuses `test -f absent-review-payload` -> rc 1",
		].join("\n"),
		dependencies: [], comments: [],
	}));
	writeFileSync(join(repo, ".beads/issues.jsonl"), records.map(record => JSON.stringify(record)).join("\n") + "\n");
	await br("sync", "--import-only", "--actor", BUILDER);
	const state = async (id: string) => {
		const parsed: unknown = JSON.parse(await br("show", id, "--json"));
		return statusOf(Array.isArray(parsed) ? parsed[0] : parsed);
	};
	const comments = async (id: string): Promise<string[]> => {
		const parsed: unknown = JSON.parse(await br("comments", "list", id, "--json"));
		const rows: unknown[] = Array.isArray(parsed) ? parsed : [];
		return rows.map(textOf);
	};
	const route = (id: string, actor = BUILDER, path = env.PATH) => runFixtureAsync([python, "-B", ROUTER, "route", "--bead", id, "--db", db,
		"--project", repo, "--actor", actor, "--tcomment", `DONE ${repo}@${SHA}: review handoff`, "--real-br", backend], { cwd: repo, env: { ...env, PATH: path } });
	const handoff = async () => {
		writeFileSync(join(repo, "review-payload"), "reviewed bytes\n");
		await checked(["git", "init", "-q"]);
		await checked(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example",
			"commit", "--allow-empty", "-q", "-m", "owned review handoff fixture"]);
		const commit = await checked(["git", "rev-parse", "HEAD"]);
		mkdirSync(join(repo, ".git/omp-kit"));
		writeFileSync(join(repo, ".git/omp-kit/fresh-gate-runs.jsonl"),
			JSON.stringify({ version: 2, commit, rc: 0, evidence: { complete: true } }) + "\n");
		const result = await runFixtureAsync(["sh", join(ROOT, "scripts/br-shim.sh"), "--db", db,
			"update", "rr-main", "--status", "in_review", "--transition-comment",
			`DONE ${repo}@${commit}: review handoff\nLesson: review handoffs name their receiver`],
			{ cwd: repo, env: { ...env, BR_REAL: backend }, floor_s: 30 });
		return { commit, result };
	};
	return { repo, state, comments, route, handoff, mailLog, sendLog };
}

function output(result: RunResult): string {
	return decoder.decode(result.stdout) + decoder.decode(result.stderr);
}

function logText(logPath: string): string {
	try { return readFileSync(logPath, "utf8"); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}

function wakes(logPath: string): Array<{ session: string; pane: string; message: string }> {
	return logText(logPath).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}

test("REVIEWROUTE the real review transition wakes a different-family non-author with the exact verify command", async () => {
	const f = await fixture([AUTHOR, BUILDER, SAME, OTHER, OBSERVER], [OTHER], { beforeHandoff: true });
	expect(await f.state("rr-main")).toBe("in_progress");
	const { commit, result } = await f.handoff();
	expect(result.rc, output(result)).toBe(0);
	expect(await f.state("rr-main")).toBe("in_review");
	const expected = `omp-kit verify rr-main --export ${commit} --project ${f.repo} --actor FxPeerOther --family anthropic`;
	expect(await f.comments("rr-main")).toContain(`REVIEWROUTE FxPeerOther: ${expected}`);
	expect(wakes(f.sendLog)).toEqual([{ session: "fx", pane: "tern:44", message: `FxPeerOther: ${expected}` }]);
	expect(logText(f.mailLog)).toBe("");
}, fixtureDeadlineS(45) * 1_000);

test("REVIEWROUTE planted author-as-reviewer negative: the least-loaded author is never chosen", async () => {
	const f = await fixture([AUTHOR, SAME], [SAME, SAME]);
	const result = await f.route("rr-self", AUTHOR);
	expect(result.rc, output(result)).toBe(0);
	const texts = await f.comments("rr-self");
	const routed = texts.filter(text => text.startsWith("REVIEWROUTE FxPeerSame:"));
	expect(routed.length).toBe(1);
	expect(texts.some(text => text.includes(`REVIEWROUTE ${AUTHOR}:`))).toBe(false);
	expect(wakes(f.sendLog).map(wake => wake.pane)).toEqual(["tern:43"]);
}, TEST_BUDGET_MS);

test("REVIEWROUTE planted out-of-project negative: a foreign live seat is never chosen", async () => {
	const f = await fixture([BUILDER, "FxForeign", SAME, OBSERVER], [OBSERVER]);
	const result = await f.route("rr-main");
	expect(result.rc, output(result)).toBe(0);
	const texts = await f.comments("rr-main");
	expect(texts.some(text => text.startsWith("REVIEWROUTE FxPeerSame:"))).toBe(true);
	expect(texts.some(text => text.includes("REVIEWROUTE FxForeign"))).toBe(false);
	expect(wakes(f.sendLog).map(wake => wake.pane)).toEqual(["tern:43"]);
}, TEST_BUDGET_MS);

test("REVIEWROUTE reports a named undelivered wake for an unregistered observer", async () => {
	const f = await fixture([BUILDER]);
	const result = await f.route("rr-main");
	expect(result.rc, output(result)).toBe(0);
	const receipt = decoder.decode(result.stdout).trim();
	expect(receipt).toContain("REVIEWROUTE PENDING rr-main: REVIEW_WAKE_UNDELIVERED target=FxObserver code=NO_SEAT");
	expect(await f.comments("rr-main")).toContain(receipt);
	expect(await f.state("rr-main")).toBe("in_review");
	expect(wakes(f.sendLog)).toEqual([]);
	expect(logText(f.mailLog)).toBe("");
}, TEST_BUDGET_MS);

test("REVIEWROUTE records an undelivered wake when the registered reviewer has no fresh heartbeat", async () => {
	const f = await fixture([BUILDER, OTHER], [], { refusedPane: "tern:44" });
	const result = await f.route("rr-main");
	expect(result.rc, output(result)).toBe(0);
	expect(await f.state("rr-main")).toBe("in_review");
	expect(await f.comments("rr-main")).toContain(
		"REVIEWROUTE PENDING rr-main: REVIEW_WAKE_UNDELIVERED target=FxPeerOther code=NO_SEAT: no fresh kit-seat heartbeat",
	);
	expect(wakes(f.sendLog).map(wake => wake.pane)).toEqual(["tern:44"]);
	expect(logText(f.mailLog)).toBe("");
}, TEST_BUDGET_MS);

test("REVIEWROUTE records a named undelivered wake when omp-kit cannot start", async () => {
	const f = await fixture([BUILDER, OTHER]);
	const result = await f.route("rr-main", BUILDER, f.repo);
	expect(result.rc, output(result)).toBe(0);
	const receipt = decoder.decode(result.stdout).trim();
	expect(receipt).toContain("REVIEWROUTE PENDING rr-main: REVIEW_WAKE_UNDELIVERED target=FxPeerOther code=NATIVE_START_FAILED");
	expect(await f.comments("rr-main")).toContain(receipt);
	expect(await f.state("rr-main")).toBe("in_review");
}, TEST_BUDGET_MS);
