import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import fleetGuard, { type GuardRewrite } from "../../extensions/fleet-guard.ts";
import { check as checkDurability } from "../../src/fleet-guard/durability.ts";
import type { FleetGuardBlock, FleetGuardEvent } from "../../src/fleet-guard/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { literalRepoRedirects, repoRootWriteCensus } from "../../src/repo-writer.ts";
import { inspectOwnership, liveOwnershipIo } from "../../src/ownership-doctor.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

function fixture(root?: string, privateRepo = false) {
	const temp = ownedTmp("repo-writer-test", { root });
	const home = realpathSync(temp.path);
	const repo = join(home, "project");
	mkdirSync(join(repo, ".omp"), { recursive: true });
	const git = (...args: string[]) => {
		const result = runFixture(["git", ...args], { cwd: repo });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	};
	const separate = join(home, "gitdir");
	git("init", "-q", "--template=", ...(privateRepo ? ["--separate-git-dir", separate] : []));
	if (privateRepo) {
		const alternates = join(home, "objects");
		mkdirSync(alternates);
		writeFileSync(join(separate, "objects/info/alternates"), alternates + "\n");
	}
	writeFileSync(join(repo, ".omp", "fleet.json"), '{"enabled":true}\n');
	writeFileSync(join(repo, ".gitignore"), ".rg-ignored.txt\n");
	writeFileSync(join(repo, "tracked.txt"), "versioned");
	git("add", "--", ".gitignore", ".omp/fleet.json", "tracked.txt");
	return { home, repo, cleanup: temp.cleanup };
}

test("REPOWRITER1-census: correlate only unique completed redirects and leave every path alone", () => {
	const f = fixture();
	try {
		const names = [".rg-done.txt", ".rg-failed.txt", ".rg-stale.txt", ".rg-conflict.txt", ".rg-unseen.txt", ".rg-async.txt", ".rg-rival-failed.txt", ".rg-rival-pending.txt",
			".rg-rival-async.txt", ".rg-journal-duplicate.txt", ".rg-ignored.txt"];
		const written = Date.now() - 10_000;
		for (const name of names) {
			const path = join(f.repo, name);
			writeFileSync(path, "specimen: " + name);
			const when = new Date(name === ".rg-stale.txt" ? written - 60_000 : written);
			utimesSync(path, when, when);
		}
		const sessions = join(f.home, ".omp", "profiles", "fixture", "agent", "sessions", "project");
		mkdirSync(sessions, { recursive: true });
		const journal = (id: string, cwd: string, commands: readonly [string, string, boolean, ("running" | "pending" | "before-start" | "bad-clock")?][], suffix = "") => {
			const rows = [{ type: "title", updatedAt: new Date(written - 2500).toISOString() }, { type: "session", id, cwd, timestamp: new Date(written - 2000).toISOString() }, ...commands.flatMap(([call, command, failed, state]) => [
				{ type: "message", timestamp: new Date(written - 1000).toISOString(), message: { role: "assistant", content: [{ type: "toolCall", name: "bash", id: call, arguments: { command } }] } },
				...(state === "pending" ? [] : [{ type: "message", timestamp: new Date(written + (state === "before-start" ? -1007 : state === "bad-clock" ? -8000 : 1000)).toISOString(), message: { role: "toolResult", toolCallId: call, toolName: "bash", isError: failed, details: { exitCode: failed ? 1 : 0, ...(state === "running" ? { async: { state } } : {}) } } }]),
			])];
			writeFileSync(join(sessions, "session_" + id + suffix + ".jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
		};
		const first = "11111111-1111-4111-8111-111111111111";
		journal(first, f.repo, [
			["call_native|fc_provider", "printf done > .rg-done.txt", false],
			["failed", "false > .rg-failed.txt", true],
			["stale", "printf later > .rg-stale.txt", false],
			["conflict", "printf a > .rg-conflict.txt", false],
			["async-start", "printf queued > .rg-async.txt", false, "running"],
			["overlap1", "printf done > .rg-rival-failed.txt", false],
			["overlap2", "printf done > .rg-rival-pending.txt", false],
			["overlap3", "printf done > .rg-rival-async.txt", false],
			["duplicated", "printf done > .rg-journal-duplicate.txt", false],
			["tracked", "printf tracked > tracked.txt", false],
			["refused-before-start", "false > .rg-no-file.txt", true, "before-start"],
		]);
		journal("22222222-2222-4222-8222-222222222222", f.repo, [
			["conflict", "printf b > .rg-conflict.txt", false],
			["failed-overlap", "false > .rg-rival-failed.txt", true],
			["pending-overlap", "printf pending > .rg-rival-pending.txt", false, "pending"],
			["async-overlap", "printf running > .rg-rival-async.txt", false, "running"],
		]);
		journal(first, f.repo, [["duplicated", "printf done > .rg-journal-duplicate.txt", false]], "-copy");
		journal("33333333-3333-4333-8333-333333333333", f.home, [["elsewhere", "printf elsewhere > .rg-unseen.txt", false]]);
		const { files, partial } = repoRootWriteCensus([f.repo], f.home);
		expect(partial).toBe(false);
		const rows = new Map(files.map(row => [basename(row.path), row]));
		expect([...rows.keys()].sort()).toEqual(names.filter(name => name !== ".rg-ignored.txt").sort());
		expect(rows.get(".rg-done.txt")).toMatchObject({ repo: f.repo, status: "MATCHED", session: first, call: "call_native|fc_provider" });
		for (const name of [".rg-failed.txt", ".rg-stale.txt", ".rg-conflict.txt", ".rg-unseen.txt", ".rg-async.txt",
			".rg-rival-failed.txt", ".rg-rival-pending.txt", ".rg-rival-async.txt", ".rg-journal-duplicate.txt"]) {
			expect(rows.get(name)).toMatchObject({ status: "UNKNOWN", session: null, call: null });
		}
		for (const name of names) expect(readFileSync(join(f.repo, name), "utf8")).toBe("specimen: " + name);
		expect(readFileSync(join(f.repo, "tracked.txt"), "utf8")).toBe("versioned");
		const finding = inspectOwnership({ ...liveOwnershipIo({ HOME: f.home }), repoRoots: () => [f.repo] }, [])
			.find(row => row.component === "OWNERSHIP:repo-root-writers");
		expect(finding).toMatchObject({ status: "DEGRADED", evidence: { matched: 1, unknown: 9 } });
		journal(first, f.repo, [["bad-clock", "false > .rg-broken-time.txt", true, "bad-clock"]], "-bad-clock");
		const incomplete = repoRootWriteCensus([f.repo], f.home);
		expect(incomplete.partial).toBe(true);
		expect(incomplete.files.find(row => basename(row.path) === ".rg-done.txt")?.status).toBe("UNKNOWN");
	} finally { f.cleanup(); }
}, fixtureDeadlineS(15) * 1000);

test("REPOWRITER1-warn: suggest an owned home without blocking or opening the redirect", async () => {
	const f = fixture();
	try {
		const warnings: string[] = [];
		const ctx = { cwd: f.repo, warn: (message: string) => { warnings.push(message); } };
		const check = (command: string) => checkDurability({ toolName: "bash", input: { command } }, ctx);
		expect(await check("printf data > .rg-would-write.txt")).toBeUndefined();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("fleet-guard REPOWRITER1:");
		expect(warnings[0]).toContain("omp-kit scratch new");
		expect(warnings[0]).not.toContain("printf data");
		expect(existsSync(join(f.repo, ".rg-would-write.txt"))).toBe(false);
		for (const command of ["printf tracked > tracked.txt", "printf ignored > .rg-ignored.txt",
			"printf owned > var/agent-tmp/session/log.txt", "cat .rg-would-write.txt", "printf '> .rg-quoted.txt'"]) {
			expect(await check(command)).toBeUndefined();
		}
		expect(warnings).toHaveLength(1);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(15) * 1000);


test("REPOWRITER1-warn: installed extension path returns advisory model context and UI notification", async () => {
	const root = join(import.meta.dir, "../../var/agent-tmp");
	mkdirSync(root, { recursive: true });
	const f = fixture(root, true);
	try {
		const notices: string[] = [];
		type Call = (event: FleetGuardEvent, context: { cwd: string; ui: { notify: (message: string) => void } }) =>
			Promise<FleetGuardBlock | GuardRewrite | undefined>;
		const handlers: Call[] = [];
		// Activate the tool-call path via a marker repair, not the legacy seat-start discovery.
		const policy = join(f.repo, ".omp/fleet.json");
		writeFileSync(policy, '{"enabled":true,"fixture":true}\n');
		await fleetGuard({ setLabel() {}, on(event: string, handler: (...args: never[]) => unknown) {
			if (event === "tool_call") handlers.push(handler as Call);
		} }, { cwd: f.repo, env: {} });
		writeFileSync(policy, '{"enabled":true}\n');
		const result = await handlers[0]!({ toolName: "bash", input: { command: "printf body > .rg-visible.txt" } },
			{ cwd: f.repo, ui: { notify: (message) => { notices.push(message); } } });
		expect(result).toMatchObject({ additionalContext: expect.stringContaining("fleet-guard REPOWRITER1:") });
		expect(result).not.toHaveProperty("block");
		expect(notices).toHaveLength(1);
		expect(notices[0]).toContain("omp-kit scratch new");
		expect(existsSync(join(f.repo, ".rg-visible.txt"))).toBe(false);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(15) * 1000);


test("REPOWRITER1-census: the native lexer resolves only admitted literal redirection grammar", () => {
	const f = fixture();
	try {
		const sub = join(f.repo, "sub");
		mkdirSync(sub);
		expect(literalRepoRedirects("cd .. && printf hello > '.rg quoted.txt'", sub)).toEqual([join(f.repo, ".rg quoted.txt")]);
		expect(literalRepoRedirects("cat > .rg-heredoc.txt <<'EOF'\ntext > .rg-not-output\nEOF", f.repo)).toEqual([join(f.repo, ".rg-heredoc.txt")]);
		for (const command of ["printf literal\\>text", "cd computed; printf data > .rg-bad.txt", "(printf hello > .rg-bad.txt)",
			"printf hello > .rg-bad.txt &&", "printf 'unterminated > .rg-bad.txt", "printf hello > '$HOME/.rg-bad.txt'"]) {
			expect(literalRepoRedirects(command, f.repo)).toEqual([]);
		}
	} finally { f.cleanup(); }
}, fixtureDeadlineS(15) * 1000);
