import { afterAll, expect, test } from "bun:test";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { join } from "node:path";
import { createFlywheelHost, toolCall, type ExecCall } from "../fleet-guard/kit-flywheel-host.ts";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { priorArtForTitle } from "../../extensions/prior-art.ts";

// INTAKEPRIOR1: intake prior-art probes resolve the bead repo dir first and
// never probe from the session cwd. A `cd repo && br create` issued from a
// bare parent must read the repo tracker and git history, and every verdict
// names the absolute dir it probed.

const base = ownedTmp("intake-prior-dir").path;
afterAll(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
function bareParent(): string {
	const dir = join(base, `parent-${process.pid}-${++seq}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function writeIssues(dir: string): void {
	mkdirSync(join(dir, ".beads"), { recursive: true });
	const rows = [
		{ id: "RELFAST1", title: "Rerun failing suite files to catch the flake culprit", status: "open", assignee: null },
	];
	writeFileSync(join(dir, ".beads", "issues.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
}

function writeDecisions(dir: string): string {
	const decisions = join(dir, "decisions");
	mkdirSync(decisions, { recursive: true });
	writeFileSync(join(decisions, "chat.jsonl"), JSON.stringify({
		id: "J-2026-11-07-08",
		text: "no kit machinery for reruns: record failing files instead of whole-suite reruns",
	}) + "\n");
	return decisions;
}

/** `br show <id>` answers from the project tracker; everything else fails. */
const brResponder = (root: string) => async (call: ExecCall) => {
	if (call.command === "git") {
		const ran = await runFixtureAsync([call.command, ...call.args], { cwd: call.options?.cwd ?? root, env: process.env as Record<string, string>, floor_s: fixtureDeadlineS() });
		const decoder = new TextDecoder();
		return { stdout: decoder.decode(ran.stdout), stderr: decoder.decode(ran.stderr), code: ran.rc ?? 1 };
	}
	if (call.command === "tmux") return { stdout: "", stderr: "no server", code: 1 };
	if (call.args[0] === "show") {
		const text = readFileSync(join(root, ".beads", "issues.jsonl"), "utf8");
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			const row = JSON.parse(line) as { id?: unknown; title?: unknown };
			if (row.id === call.args[1]) return { stdout: JSON.stringify([row]), stderr: "", code: 0 };
		}
		return { stdout: JSON.stringify({ error: { message: "Issue not found" } }), stderr: "", code: 3 };
	}
	if (call.args[0] === "list") return { stdout: JSON.stringify({ issues: [] }), stderr: "", code: 0 };
	throw new Error(`unexpected command: ${call.command} ${call.args.join(" ")}`);
};

async function gitFixture(dir: string, message: string, file: string): Promise<void> {
	const env = { ...process.env as Record<string, string>, GIT_CEILING_DIRECTORIES: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const run = (args: string[]) => runFixtureAsync(["git", ...args], { cwd: dir, env, floor_s: fixtureDeadlineS() });
	expect((await run(["init", "-q"])).rc).toBe(0);
	expect((await run(["config", "user.email", "test@example.com"])).rc).toBe(0);
	expect((await run(["config", "user.name", "Test"])).rc).toBe(0);
	writeFileSync(join(dir, file), "fixture\n");
	expect((await run(["add", "."])).rc).toBe(0);
	const committed = await run(["commit", "-qm", message]);
	expect(committed.rc, committed.stderr).toBe(0);
}

const CLAIM_TITLE = "rerun only the failing suite files once and record flake culprit";

test("INTAKEPRIOR1 planted: create after cd probes the repo, not the session cwd", async () => {
	const parent = bareParent();
	const proj = join(parent, "proj");
	mkdirSync(proj, { recursive: true });
	writeIssues(proj);
	const decisions = writeDecisions(proj);
	await gitFixture(proj, "refactor(release): delete failure culprit bisection", "close.ts");
	const h = await createFlywheelHost(base, { env: { OMP_KIT_DECISIONS_DIR: decisions } as Record<string, string>, respond: brResponder(proj) });
	const result = await toolCall(h, parent, `cd proj && br create --title '${CLAIM_TITLE}' -t task`);
	expect(result?.block).not.toBe(true);
	const context = result?.additionalContext ?? "";
	expect(context).toContain("PRIOR ART for");
	expect(context).toContain(`(repo ${proj})`);
	// Tracker and git both read from the repo: the pre-fix code probed the
	// bare parent and reported both as unavailable.
	expect(context).toContain("RELFAST1");
	expect(context).toContain("delete failure culprit bisection");
	expect(context).not.toContain("tracker unreadable");
}, fixtureDeadlineS(60) * 1000);

test("INTAKEPRIOR1 planted negative: an unavailable probe still names the dir it tried", async () => {
	const dir = bareParent();
	const art = await priorArtForTitle("some unrelated title with no matches anywhere", dir, {
		exec: async () => ({ stdout: "", stderr: "no", code: 128 }),
		env: {},
		home: dir,
	}, { deadlineMs: 5000 });
	expect(art).not.toBeNull();
	expect(art!).toContain(`(repo ${dir})`);
	expect(art!).toContain(`tracker unreadable (${join(dir, ".beads", "issues.jsonl")})`);
	expect(art!).toContain(`git log exited 128 (repo ${dir})`);
});

test("INTAKEPRIOR1 planted: create with explicit --db probes the tracker beside the database file", async () => {
	const parent = bareParent();
	const proj = join(parent, "proj");
	mkdirSync(proj, { recursive: true });
	writeIssues(proj);
	const decisions = writeDecisions(proj);
	await gitFixture(proj, "refactor(release): delete failure culprit bisection", "close.ts");
	const h = await createFlywheelHost(base, { env: { OMP_KIT_DECISIONS_DIR: decisions } as Record<string, string>, respond: brResponder(proj) });
	const result = await toolCall(h, parent, `cd proj && br create --db .beads/beads.db --title '${CLAIM_TITLE}' -t task`);
	expect(result?.block).not.toBe(true);
	const context = result?.additionalContext ?? "";
	expect(context).toContain("PRIOR ART for");
	// The tracker lives beside the database file, not under <dbdir>/.beads.
	expect(context).toContain(`(repo ${join(proj, ".beads")})`);
	expect(context).toContain("RELFAST1");
	expect(context).not.toContain("tracker unreadable");
}, fixtureDeadlineS(60) * 1000);

test("INTAKEPRIOR1 planted: global --db before the subcommand still probes the tracker beside it", async () => {
	const parent = bareParent();
	const proj = join(parent, "proj");
	mkdirSync(proj, { recursive: true });
	writeIssues(proj);
	const decisions = writeDecisions(proj);
	await gitFixture(proj, "refactor(release): delete failure culprit bisection", "close.ts");
	const h = await createFlywheelHost(base, { env: { OMP_KIT_DECISIONS_DIR: decisions } as Record<string, string>, respond: brResponder(proj) });
	const result = await toolCall(h, parent, `cd proj && br --db .beads/beads.db create --title '${CLAIM_TITLE}' -t task`);
	expect(result?.block).not.toBe(true);
	const context = result?.additionalContext ?? "";
	expect(context).toContain("PRIOR ART for");
	expect(context).toContain(`(repo ${join(proj, ".beads")})`);
	expect(context).toContain("RELFAST1");
	expect(context).not.toContain("tracker unreadable");
}, fixtureDeadlineS(60) * 1000);
