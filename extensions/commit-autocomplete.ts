/**
 * commit-autocomplete (AUTOCOMPLETE1, ompkit-fp72.135.3.17; plan section 23.3 primitive 2 and section 26 W4;
 * AUTOCOMPLETEBOARD1, ompkit-3bzfg).
 *
 * On a `git commit` the kit already holds every fact the commit-msg chain demands: the seat's live Board
 * reservation names the bead (`reserve <path>\n\n<reason>` task text, the store `omp-kit reserve` writes under
 * res/<project>`), blame names the commits a staged change rewrites, and the bead title is in the tracker.
 * Shingo: mistake-proof at the source. This module computes those completions from the Board holds, the index
 * and blame; the guard's `tool_call` hook applies them to the raw command and reports each as
 * `AUTO_COMPLETED:<what>`. What cannot be completed (a staged path no reservation covers, no bead in the
 * reservation reason, an unreadable Board) is one finding with its remedy; nothing is guessed. Agent Mail's
 * storage.sqlite3 is retired (J-2026-11-24-09) and is never read.
 *
 * Library module: no extension entrypoint; imported by kit-flywheel-guard.ts.
 */
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { boardClientFromEnv } from "../src/board-events.ts";
import { resolveBoardScope } from "../src/fleet-guard/board-reservations.ts";
import type { Finding } from "../src/kitlib/findings.ts";

export interface Completion { what: "bead-trailer" | "fragment" | "supersedes"; detail: string }
export interface AutocompletePlan { command: string; completed: Completion[]; findings: Finding[]; bead: string | null }

export type Exec = (argv: string[], cwd: string) => Promise<{ code: number; stdout: string }>;

/** Parses a `git commit` bash command into {prefix, flags, message, paths}; null when it is not a plain commit. */
export function parseCommit(command: string): { prefix: string; args: string[] } | null {
	// Intended: a single `git commit ...` statement (optionally after `cd X &&` / env assignments), no pipes or
	// further statements, so patching the message is a textual append. Anything else is left alone.
	const m = /^((?:cd\s+\S+\s*&&\s*)?(?:[A-Z_][A-Z0-9_]*=\S*\s+)*)git\s+commit\b([^|;&]*)$/.exec(command.trim());
	if (!m) return null;
	return { prefix: m[1] ?? "", args: m[2]!.trim().split(/\s+/).filter(Boolean) };
}

const BEAD_RE = /\b([a-z][a-z0-9]*-[a-z0-9][a-z0-9.-]*[a-z0-9])\b/;

/** One live Board hold, with the bead its reserve reason names (`reserve <path>\n\n<reason>`). */
export interface BoardHold { path: string; holder: string; exclusive: boolean; until: number; bead: string | null }
export type BoardHoldsRead = { ok: true; holds: BoardHold[] } | { ok: false; why: string };

function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

const BOARD_PAGE = 500;
const BOARD_TIMEOUT_MS = 10_000;

/**
 * Read the live (unexpired, claimed) holds in the project's Board channel res/<project>, the one backend
 * `omp-kit reserve`/`release`/`land` use. A malformed row, a failed page or a non-advancing cursor is an
 * unreadable inventory, never an empty one: the caller refuses instead of reporting every path unreserved.
 */
export async function boardHolds(projectKey: string, nowMs: number, home: string, env: Readonly<Record<string, string | undefined>>): Promise<BoardHoldsRead> {
	const client = boardClientFromEnv(home, env);
	if (client === null) return { ok: false, why: "no loopback Board credential (BOARD_URL and BOARD_TOKEN, or a ~/.config/board/local/*.json file)" };
	const scope = await resolveBoardScope(projectKey);
	const holds: BoardHold[] = [];
	let after: string | undefined;
	for (;;) {
		const url = new URL(`${client.url}/tasks`);
		url.searchParams.set("channel", scope.channel);
		url.searchParams.set("state", "claimed");
		url.searchParams.set("limit", String(BOARD_PAGE));
		if (after !== undefined) url.searchParams.set("after", after);
		let page: Record<string, unknown> | null;
		try {
			const response = await fetch(url, {
				headers: { authorization: `Bearer ${client.token}`, "x-board-profile": "reservations", accept: "application/json" },
				redirect: "error",
				signal: AbortSignal.timeout(BOARD_TIMEOUT_MS),
			});
			if (!response.ok) return { ok: false, why: `Board /tasks answered HTTP ${response.status}` };
			page = record(await response.json());
		} catch (error) {
			return { ok: false, why: `the Board did not answer: ${error instanceof Error ? error.message : String(error)}` };
		}
		if (page === null || !Array.isArray(page.tasks)) return { ok: false, why: "the Board returned no task list" };
		const tasks = page.tasks as unknown[];
		for (const value of tasks) {
			const outer = record(value);
			const message = record(outer?.message) ?? outer;
			const task = record(message?.task) ?? record(outer?.task);
			const labels = record(message?.labels) ?? record(outer?.labels);
			const id = typeof message?.id === "string" ? message.id : typeof outer?.id === "string" ? outer.id : "";
			const path = typeof labels?.path === "string" ? labels.path : "";
			const holder = typeof labels?.holder === "string" ? labels.holder : "";
			const untilRaw = record(task?.claim)?.until;
			const until = typeof untilRaw === "string" ? Date.parse(untilRaw) : Number.NaN;
			if (id === "" || path === "" || holder === "" || !Number.isFinite(until))
				return { ok: false, why: `malformed Board task row${id === "" ? "" : ` ${id}`}: the reservation inventory is incomplete` };
			if (until <= nowMs) continue;
			// The shared scratch channel qualifies paths with the project scope key; report this project's paths bare.
			if (scope.key !== undefined) {
				if (!path.startsWith(scope.key + "/")) continue;
			}
			const qualified = scope.key !== undefined ? path.slice(scope.key.length + 1) : path;
			// `omp-kit reserve` writes the task text as `reserve <path>\n\n<reason>`; the reason names the bead.
			const text = typeof message?.text === "string" ? message.text : "";
			const reasonAt = text.indexOf("\n\n");
			const reason = reasonAt === -1 ? null : text.slice(reasonAt + 2);
			holds.push({ path: qualified, holder, exclusive: labels?.exclusive === "1", until, bead: reason === null ? null : (BEAD_RE.exec(reason)?.[1] ?? null) });
		}
		if (tasks.length < BOARD_PAGE) break;
		const cursor = page.cursor;
		if (typeof cursor !== "string" || cursor === "" || cursor === after) return { ok: false, why: "the Board listing did not advance past a full page" };
		after = cursor;
	}
	return { ok: true, holds };
}

/** The live exclusive holds of `agent`: path patterns with the bead each reason names. */
export function liveReservations(holds: readonly BoardHold[], agent: string, nowMs: number): { pattern: string; bead: string | null }[] {
	return holds.filter((hold) => hold.exclusive && hold.until > nowMs && hold.holder === agent)
		.map((hold) => ({ pattern: hold.path, bead: hold.bead }));
}

/** The canonical project key reservations live under (J-2026-11-07-01, ompkit-1ra0d.42).
 * In a linked worktree `--show-toplevel` is the worktree, so the key is the parent of git's absolute common
 * dir; in a canonical checkout that parent is the toplevel itself. A bare or unusual layout keeps the toplevel. */
export async function reservationProjectKey(exec: Exec, repo: string, toplevel: string): Promise<string> {
	const common = await exec(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], repo);
	const dir = common.code === 0 ? common.stdout.trim() : "";
	return dir !== "" && basename(dir) === ".git" ? dirname(dir) : toplevel;
}

function covers(pattern: string, path: string): boolean {
	if (pattern === path) return true;
	if (!pattern.includes("*")) return path.startsWith(pattern.replace(/\/?$/, "/"));
	const re = new RegExp("^" + pattern.split("**").map(part => part.split("*").map(s => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*") + "$");
	return re.test(path);
}

/** Commits blamed for every removed line of the staged diff (the stale-worktree check's Supersedes set). */
export async function supersededCommits(exec: Exec, repo: string): Promise<string[]> {
	const diff = await exec(["git", "diff", "--cached", "-U0"], repo);
	if (diff.code !== 0) return [];
	const shas = new Set<string>();
	let file: string | null = null;
	for (const line of diff.stdout.split("\n")) {
		if (line.startsWith("+++ b/")) { file = line.slice(6); continue; }
		const m = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
		if (!m || !file) continue;
		const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
		if (n === 0) continue;
		const blame = await exec(["git", "blame", "-l", "-L", `${start},${start + n - 1}`, "HEAD", "--", file], repo);
		if (blame.code !== 0) continue;
		for (const row of blame.stdout.split("\n")) {
			// `-l` prints the full sha; a boundary (root) commit is marked `^` and its sha is then 39 chars wide.
			const m = /^\^?([0-9a-f]{39,40})\b/.exec(row);
			if (!m) continue;
			const sha = m[1]!.length === 40 ? m[1]! : ((await exec(["git", "rev-parse", m[1]!], repo)).stdout.trim() || m[1]!);
			if (/^[0-9a-f]{40}$/.test(sha)) shas.add(sha);
		}
	}
	return [...shas].sort();
}

export interface PlanInput {
	command: string;
	repo: string;
	agent: string | null;
	/** Canonical project key (reservationProjectKey): the Board channel derives from it. */
	projectKey: string;
	nowMs: number;
	exec: Exec;
	/** Retired Agent Mail store path. Accepted so the existing guard caller keeps its shape; never read (J-2026-11-24-09). */
	storagePath?: string | null;
	/** Home whose Board credential is read; defaults to the seat's homedir. */
	home?: string;
	/** Environment whose BOARD_URL/BOARD_TOKEN override the home credential; defaults to process.env. */
	env?: Readonly<Record<string, string | undefined>>;
	/** The bead title, for the fragment scaffold; null leaves the scaffold with the subject only. */
	beadTitle?: (bead: string) => string | null;
}

/** The completed command, what was completed, and the findings that block completion. Pure except for the Board read and the fragment file. */
export async function planAutocomplete(input: PlanInput): Promise<AutocompletePlan | null> {
	const parsed = parseCommit(input.command);
	if (!parsed) return null;
	const findings: Finding[] = [];
	const completed: Completion[] = [];
	const push = (code: string, detail: string, remedy: string, fix: string[] | null = null) => findings.push({ gate: "commit-autocomplete", code, detail, remedy, fix, blocking: true });
	const staged = await input.exec(["git", "diff", "--cached", "--name-only"], input.repo);
	const paths = staged.code === 0 ? staged.stdout.split("\n").filter(Boolean) : [];
	if (paths.length === 0) return { command: input.command, completed, findings, bead: null };
	if (!input.agent) { push("NO_SEAT_IDENTITY", "no AGENT_NAME for this seat", "export AGENT_NAME=<you> so the reservation can be read"); return { command: input.command, completed, findings, bead: null }; }
	// AUTOCOMPLETEBOARD1: the live reservations are the Board holds `omp-kit reserve` writes. An unreadable
	// Board is its own refusal, never a list of PATH_UNRESERVED that would send the seat to reserve again.
	const read = await boardHolds(input.projectKey, input.nowMs, input.home ?? homedir(), input.env ?? process.env);
	if (!read.ok) { push("RESERVATIONS_UNREADABLE", `the Board reservation read failed: ${read.why}`, "start the Board (or point BOARD_URL/BOARD_TOKEN at it) and retry; nothing was completed"); return { command: input.command, completed, findings, bead: null }; }
	const holds = liveReservations(read.holds, input.agent, input.nowMs);
	const uncovered = paths.filter(p => !holds.some(h => covers(h.pattern, p)));
	for (const p of uncovered) push("PATH_UNRESERVED", `${p} is staged but no live reservation of ${input.agent} covers it`, "reserve the path first (omp-kit reserve <path> --reason <bead>) or unstage it", ["git", "restore", "--staged", "--", p]);
	const beads = [...new Set(holds.filter(h => paths.some(p => covers(h.pattern, p))).map(h => h.bead).filter((b): b is string => b !== null))];
	let bead: string | null = null;
	if (beads.length === 1) bead = beads[0]!;
	else if (beads.length > 1) push("BEAD_AMBIGUOUS", `the covering reservations name ${beads.join(", ")}`, "commit one bead's paths at a time, or pass the trailer yourself");
	else if (uncovered.length === 0) push("BEAD_UNKNOWN", "the covering reservations name no bead in their reason", "reserve with --reason <bead id> or add the Bead: trailer yourself");
	if (findings.length > 0) return { command: input.command, completed, findings, bead };
	// Only `-m` commits are completed (the trailers are appended as `--trailer` flags, so the message words are
	// never parsed); a message file or editor commit is left to the hooks. Presence checks read the raw command.
	if (!/\s-m\s/.test(input.command) && !/\s--message[= ]/.test(input.command)) return { command: input.command, completed, findings, bead };
	const text = input.command;
	let suffix = "";
	if (!/Bead[:=]\s*\S+/.test(text)) { suffix += ` --trailer Bead=${bead}`; completed.push({ what: "bead-trailer", detail: `Bead: ${bead} from reservation reason` }); }
	const fragment = join(input.repo, "changelog.d", `${bead!.replace(/^ompkit-/, "")}.md`);
	if (existsSync(join(input.repo, "changelog.d")) && !existsSync(fragment) && !paths.some(p => p.startsWith("changelog.d/"))) {
		const subject = (/-m\s+(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(text)?.slice(1).find(Boolean) ?? "change").replace(/\s*\[(test|live|pending|selftest)\]\s*$/, "");
		const title = input.beadTitle?.(bead!) ?? null;
		writeFileSync(fragment, `### Changed\n- ${bead} (${title ? title.split(":")[0] : "bead"}): ${subject}. (scaffolded by AUTOCOMPLETE1; complete before publish)\n`);
		await input.exec(["git", "add", "--", `changelog.d/${bead!.replace(/^ompkit-/, "")}.md`], input.repo);
		completed.push({ what: "fragment", detail: `changelog.d/${bead!.replace(/^ompkit-/, "")}.md scaffolded and staged; a draft, not release notes` });
	}
	const superseded = (await supersededCommits(input.exec, input.repo)).filter(s => !new RegExp(`Supersedes[:=]\\s*${s.slice(0, 7)}`).test(text));
	if (superseded.length > 0) {
		// Supersedes is an attestation (plan 23.2); it is appended only with the shas listed in the result so the
		// committer sees exactly what it attests to, and only when every sha is on HEAD's history (blame on HEAD).
		suffix += superseded.map(s => ` --trailer Supersedes=${s}`).join("");
		completed.push({ what: "supersedes", detail: `Supersedes: ${superseded.map(s => s.slice(0, 10)).join(", ")} (from git blame of the removed lines; verify they are rewrites, not stale reverts)` });
	}
	return { command: suffix ? `${input.command}${suffix}` : input.command, completed, findings, bead };
}
