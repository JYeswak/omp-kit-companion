import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { resolveBoardScope } from "../src/fleet-guard/board-reservations.ts";
import type * as Real from "./commit-autocomplete";

// The specifier is runtime-selected on purpose: scripts/plant-parent.sh points COMMIT_AUTOCOMPLETE_MODULE at the
// parent's copy, so the planted-negative run judges the parent module and not this checkout's.
const { parseCommit, planAutocomplete, reservationProjectKey, supersededCommits } = (await import(
	process.env.COMMIT_AUTOCOMPLETE_MODULE ?? "./commit-autocomplete"
)) as typeof Real;
type Exec = Real.Exec;

const base = ownedTmp("commit-autocomplete").path;
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function git(repo: string, ...args: string[]): Promise<string> {
	const r = await run(["git", "-c", "user.name=t", "-c", "user.email=t@x", ...args], { cwd: repo, deadline_s: 60 });
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return new TextDecoder().decode(r.stdout);
}

const exec: Exec = async (argv, cwd) => {
	const r = await run(argv, { cwd, deadline_s: 60 });
	return { code: r.rc ?? 1, stdout: new TextDecoder().decode(r.stdout) };
};

/** The Board tasks `omp-kit reserve <path> --reason <bead>` writes: channel res/<project>, labels {path, holder,
 * exclusive}, task text `reserve <path>\n\n<reason>` and a claimed lease. */
type FakeHold = { id: string; channel: string; path: string; holder: string; exclusive: string; text: string; until: number };

interface FakeBoard { url: string; holds: FakeHold[]; close: () => void; queries: () => number }

function makeBoard(): FakeBoard {
	const holds: FakeHold[] = [];
	let queries = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(req) {
			const url = new URL(req.url);
			if (req.headers.get("authorization") !== "Bearer board-test-token") return new Response("unauthorized", { status: 401 });
			if (url.pathname !== "/api/board/tasks" || url.searchParams.get("state") !== "claimed") return new Response("missing", { status: 404 });
			queries += 1;
			const channel = url.searchParams.get("channel") ?? "";
			const rows = holds.filter(h => h.channel === channel).map(h => ({
				message: { id: h.id, text: h.text, labels: { path: h.path, holder: h.holder, exclusive: h.exclusive }, task: { state: "claimed", claim: { until: new Date(h.until).toISOString() } } },
			}));
			return Response.json({ tasks: rows, cursor: String(rows.length) });
		},
	});
	return {
		url: `http://127.0.0.1:${String(server.port)}/api/board`, holds, close: () => void server.stop(true), queries: () => queries,
	};
}

function reserveHold(board: FakeBoard, channel: string, path: string, holder: string, bead: string, until: number): void {
	board.holds.push({ id: String(++holdId), channel, path, holder, exclusive: "1", text: `reserve ${path}\n\n${bead}`, until });
}
let holdId = 500;

test("parseCommit: plain git commit statements only", () => {
	expect(parseCommit('git commit --only -m "feat: x [test]" -- a')?.args[0]).toBe("--only");
	expect(parseCommit("cd /r && AGENT_NAME=y git commit -m x")?.prefix).toBe("cd /r && AGENT_NAME=y ");
	for (const c of ["git commit -m x | cat", "git commit -m x; echo done", "echo git commit", "git log"]) expect(parseCommit(c)).toBeNull();
});

test("a commit covered by the seat's live Board reservation lands with the Bead trailer, a scaffolded fragment and the Supersedes block; planted: an uncovered staged path refuses with every finding and completes nothing", async () => {
	const board = makeBoard();
	try {
		const repo = join(base, "repo");
		mkdirSync(join(repo, "changelog.d"), { recursive: true });
		await git(repo, "init", "-q");
		writeFileSync(join(repo, "src.txt"), "one\ntwo\nthree\n");
		writeFileSync(join(repo, "changelog.d", ".keep"), "");
		await git(repo, "add", "-A");
		await git(repo, "commit", "-q", "-m", "root [test]");
		const first = (await git(repo, "rev-parse", "HEAD")).trim();
		writeFileSync(join(repo, "src.txt"), "one\nTWO\nthree\n");
		writeFileSync(join(repo, "other.txt"), "x\n");
		await git(repo, "add", "src.txt", "other.txt");
		const channel = (await resolveBoardScope(realpathSync(repo))).channel;
		const now = Date.now();
		const env = { BOARD_URL: board.url, BOARD_TOKEN: "board-test-token" };
		reserveHold(board, channel, "src.txt", "Seat", "ompkit-ab12c FIXTURE1", now + 3600_000);
		const planted = await planAutocomplete({ command: 'git commit -m "feat: change two [test]"', repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env, home: base });
		expect(planted?.findings.map(f => f.code)).toEqual(["PATH_UNRESERVED"]);
		expect(planted?.findings[0]?.detail).toContain("other.txt");
		expect(planted?.findings[0]?.fix).toEqual(["git", "restore", "--staged", "--", "other.txt"]);
		expect(planted?.completed).toEqual([]);
		expect(planted?.command).toBe('git commit -m "feat: change two [test]"');
		expect(existsSync(join(repo, "changelog.d", "ab12c.md"))).toBe(false);
		// cover the second path too: everything completes from the Board holds alone
		reserveHold(board, channel, "other.txt", "Seat", "ompkit-ab12c", now + 3600_000);
		const plan = await planAutocomplete({ command: 'git commit -m "feat: change two [test]"', repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env, home: base, beadTitle: () => "FIXTURE1: the fixture" });
		expect(plan?.findings).toEqual([]);
		expect(plan?.bead).toBe("ompkit-ab12c");
		expect(plan?.completed.map(c => c.what)).toEqual(["bead-trailer", "fragment", "supersedes"]);
		expect(plan?.command).toBe(`git commit -m "feat: change two [test]" --trailer Bead=ompkit-ab12c --trailer Supersedes=${first}`);
		expect(readFileSync(join(repo, "changelog.d", "ab12c.md"), "utf8")).toContain("- ompkit-ab12c (FIXTURE1): feat: change two.");
		expect(await git(repo, "diff", "--cached", "--name-only")).toContain("changelog.d/ab12c.md");
		// the completed command lands first attempt with the trailers in the commit. Run it from a script file, never
		// `sh -c` with a dynamic payload (the staged pysafe gate refuses that).
		const planScript = join(base, "commit-plan.sh");
		writeFileSync(planScript, `${plan!.command}\n`);
		const r = await run(["/bin/sh", planScript], { cwd: repo, deadline_s: 60, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@x" } });
		expect(r.rc).toBe(0);
		const body = await git(repo, "log", "-1", "--format=%B");
		expect(body).toContain("Bead: ompkit-ab12c");
		expect(body).toContain(`Supersedes: ${first}`);
		// planted: an existing Bead trailer and an existing Supersedes are not duplicated
		writeFileSync(join(repo, "src.txt"), "one\nTWO\nTHREE\n");
		await git(repo, "add", "src.txt");
		const again = await planAutocomplete({ command: `git commit -m "feat: three [test]" --trailer Bead=ompkit-ab12c --trailer Supersedes=${first}`, repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env, home: base });
		expect(again?.completed.map(c => c.what)).toEqual([]);
		expect(again?.command).toBe(`git commit -m "feat: three [test]" --trailer Bead=ompkit-ab12c --trailer Supersedes=${first}`);
		// planted: two covering holds naming two beads is BEAD_AMBIGUOUS, never a guess
		reserveHold(board, channel, "src.txt", "Seat", "ompkit-zz99z", now + 3600_000);
		const amb = await planAutocomplete({ command: 'git commit -m "x [test]"', repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env, home: base });
		expect(amb?.findings.map(f => f.code)).toEqual(["BEAD_AMBIGUOUS"]);
		// planted: a lapsed Board hold covers nothing
		board.holds.length = 0;
		reserveHold(board, channel, "src.txt", "Seat", "ompkit-ab12c", now - 1);
		expect((await planAutocomplete({ command: 'git commit -m "x [test]"', repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env, home: base }))?.findings.map(f => f.code)).toEqual(["PATH_UNRESERVED"]);
		expect(await supersededCommits(exec, repo)).toEqual([first]);
		expect(board.queries()).toBeGreaterThan(0);
	} finally {
		board.close();
	}
});

test("a path held on the Board by another seat still refuses PATH_UNRESERVED, and an unreadable Board refuses without claiming the path is unreserved", async () => {
	const board = makeBoard();
	try {
		const repo = join(base, "other-seat");
		mkdirSync(repo, { recursive: true });
		await git(repo, "init", "-q");
		writeFileSync(join(repo, "src.txt"), "one\n");
		await git(repo, "add", "src.txt");
		const channel = (await resolveBoardScope(realpathSync(repo))).channel;
		const now = Date.now();
		reserveHold(board, channel, "src.txt", "OtherSeat", "ompkit-ab12c", now + 3600_000);
		const env = { BOARD_URL: board.url, BOARD_TOKEN: "board-test-token" };
		const held = await planAutocomplete({ command: 'git commit -m "x [test]"', repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env, home: base });
		expect(held?.findings.map(f => f.code)).toEqual(["PATH_UNRESERVED"]);
		expect(held?.findings[0]?.detail).toContain("src.txt");
		// The Board is down: the gate says the reservation source is unreadable, never that the path is unreserved.
		const down = await planAutocomplete({ command: 'git commit -m "x [test]"', repo, agent: "Seat", projectKey: repo, nowMs: now, exec, env: { BOARD_URL: "http://127.0.0.1:1/api/board", BOARD_TOKEN: "t" }, home: base });
		expect(down?.findings.map(f => f.code)).toEqual(["RESERVATIONS_UNREADABLE"]);
		expect(down?.completed).toEqual([]);
	} finally {
		board.close();
	}
});

test("WORKTREEKEY1: in a linked worktree a path reserved under the canonical repo key is covered and an unreserved one still refuses; planted: a reservation keyed to the worktree path covers nothing", async () => {
	const board = makeBoard();
	try {
		const canonical = join(base, "canon");
		mkdirSync(canonical, { recursive: true });
		await git(canonical, "init", "-q", "-b", "main");
		writeFileSync(join(canonical, "src.txt"), "one\n");
		await git(canonical, "add", "src.txt");
		await git(canonical, "commit", "-q", "-m", "root [test]");
		const linked = join(base, "canon.builder");
		await git(canonical, "worktree", "add", "-q", "-b", "builder", linked);
		const canonicalReal = realpathSync(canonical), linkedReal = realpathSync(linked);
		// The canonical checkout keeps its own toplevel; the linked worktree resolves to the canonical repo.
		expect(await reservationProjectKey(exec, canonical, canonicalReal)).toBe(canonicalReal);
		expect(await reservationProjectKey(exec, linked, linkedReal)).toBe(canonicalReal);
		writeFileSync(join(linked, "src.txt"), "ONE\n");
		writeFileSync(join(linked, "other.txt"), "x\n");
		await git(linked, "add", "src.txt", "other.txt");
		const now = Date.now();
		const canonicalChannel = (await resolveBoardScope(canonicalReal)).channel;
		reserveHold(board, canonicalChannel, "src.txt", "Seat", "ompkit-ab12c", now + 3600_000);
		const env = { BOARD_URL: board.url, BOARD_TOKEN: "board-test-token" };
		const key = await reservationProjectKey(exec, linked, linkedReal);
		const plan = await planAutocomplete({ command: 'git commit -m "x [test]"', repo: linkedReal, agent: "Seat", projectKey: key, nowMs: now, exec, env, home: base });
		expect(plan?.findings.map(f => f.code)).toEqual(["PATH_UNRESERVED"]);
		expect(plan?.findings[0]?.detail).toContain("other.txt");
		// planted: holds on a foreign channel carry nothing for this project's key - the read is per res/<project>
		board.holds.length = 0;
		reserveHold(board, "res/another-project", "src.txt", "Seat", "ompkit-ab12c", now + 3600_000);
		reserveHold(board, "res/another-project", "other.txt", "Seat", "ompkit-ab12c", now + 3600_000);
		const foreignChannel = await planAutocomplete({ command: 'git commit -m "x [test]"', repo: linkedReal, agent: "Seat", projectKey: key, nowMs: now, exec, env, home: base });
		expect(foreignChannel?.findings.map(f => f.code)).toEqual(["PATH_UNRESERVED", "PATH_UNRESERVED"]);
	} finally {
		board.close();
	}
});
