/** LIVECLOSEFLEET1: read-only allowlist and fleet discovery for live readback. */
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { run } from "./kitlib/run.ts";
import { shellTokens } from "./fleet-guard/scratch.ts";
import { readUserFleetRepos, type UserFleetRepo } from "./fleet-user-config.ts";
import type { LiveReadbackInput, VerifyResult } from "./verify.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const LIVE_READBACK_LABEL = "live-readback";

function realOrLexical(path: string): string {
	const tail: string[] = [];
	let at = resolve(path);
	for (;;) {
		if (existsSync(at)) {
			try { return join(realpathSync(at), ...tail.reverse()); } catch { return resolve(path); }
		}
		const up = dirname(at);
		if (up === at) return resolve(path);
		tail.push(basename(at));
		at = up;
	}
}

export interface ReadOnlyReplayVerdict { allowed: boolean; reason: string }

const SHELL_OPERATORS = new Set([";", "&", "|", "(", ")", "<", ">", "<<", ">>", "<<<", "<<-", "<>", "<&", ">&", ">|", "&>", "&>>", ">>|"]);

function shellWords(command: string): { ok: true; words: string[] } | { ok: false; reason: string } {
	if (command.includes("\n") || command.includes("\r")) return { ok: false, reason: "multi-line shell command" };
	const words: string[] = [];
	for (const token of shellTokens(command)) {
		if (!token.quoted && (SHELL_OPERATORS.has(token.text) || /^(?:\d*)(?:>{1,2}\|?|<>)$/.test(token.text)))
			return { ok: false, reason: `shell operator ${JSON.stringify(token.text)}` };
		if (!token.quoted && token.text.startsWith("#")) return { ok: false, reason: "shell comment" };
		words.push(token.text);
	}
	return words.length > 0 ? { ok: true, words } : { ok: false, reason: "empty command" };
}

function firstOperand(words: readonly string[], start: number, valueFlags: ReadonlySet<string>): string | null {
	for (let index = start; index < words.length; index++) {
		const word = words[index]!;
		if (word === "--") return words.slice(index + 1).find(candidate => !candidate.startsWith("-")) ?? null;
		if (word.startsWith("-")) {
			if (valueFlags.has(word)) index += 1;
			continue;
		}
		return word;
	}
	return null;
}

function brAllowlisted(words: readonly string[]): ReadOnlyReplayVerdict {
	const verb = firstOperand(words, 1, new Set(["--db", "--actor", "--lock-timeout"]));
	if (verb === "show" || verb === "list") return { allowed: true, reason: "br read-only verb" };
	if (verb === "comments") {
		const rest = words.slice(words.indexOf("comments") + 1);
		if (rest.includes("add")) return { allowed: false, reason: "br comments add writes a comment" };
		return { allowed: true, reason: "br comments read" };
	}
	return { allowed: false, reason: `br verb ${JSON.stringify(verb)} is not on the read-only allowlist` };
}

function ghAllowlisted(words: readonly string[]): ReadOnlyReplayVerdict {
	const command = firstOperand(words, 1, new Set(["--hostname", "--config"]));
	if (command !== "run") return { allowed: false, reason: `gh command ${JSON.stringify(command)} is not on the read-only allowlist` };
	const index = words.indexOf("run") + 1;
	const subcommand = firstOperand(words, index, new Set(["--repo", "-R"]));
	if (subcommand === "list" || subcommand === "view") return { allowed: true, reason: `gh run ${subcommand} is read-only` };
	return { allowed: false, reason: `gh run subcommand ${JSON.stringify(subcommand)} is not on the read-only allowlist` };
}

function gitAllowlisted(words: readonly string[]): ReadOnlyReplayVerdict {
	let index = 1;
	while (index < words.length) {
		const word = words[index]!;
		if (!word.startsWith("-")) break;
		if (word === "-C") { index += 2; continue; }
		if (word === "--no-pager" || word.startsWith("--git-dir=") || word.startsWith("--work-tree=")) { index += 1; continue; }
		return { allowed: false, reason: `git global option ${JSON.stringify(word)} is not on the read-only allowlist` };
	}
	const verb = words[index];
	if (verb !== "log" && verb !== "show") return { allowed: false, reason: `git verb ${JSON.stringify(verb)} is not on the read-only allowlist` };
	for (const word of words.slice(index + 1)) {
		if (/^--output(?:=|$)/.test(word) || word === "-o") return { allowed: false, reason: "git output file write is not read-only" };
	}
	return { allowed: true, reason: `git ${verb} is read-only` };
}

function curlAllowlisted(words: readonly string[]): ReadOnlyReplayVerdict {
	const forbiddenLong = /^--(?:request|data|form|upload-file|output|remote-name|user|netrc|cookie|config|dump-header|trace|libcurl|create-file-mode)(?:-|=|$)/;
	const forbiddenShort = /^-[^-]*[XdoOuTbKFcD]/;
	for (let index = 1; index < words.length; index++) {
		const word = words[index]!;
		if (forbiddenLong.test(word)) return { allowed: false, reason: `curl option ${JSON.stringify(word)} can write or authenticate` };
		if (word.startsWith("-") && !word.startsWith("--") && forbiddenShort.test(word))
			return { allowed: false, reason: `curl option ${JSON.stringify(word)} can write or authenticate` };
		if (word === "-H" || word === "--header") {
			const value = words[index + 1] ?? "";
			if (/authorization|cookie|token|secret|api[-_]?key|bearer/i.test(value))
				return { allowed: false, reason: "credential-bearing curl header" };
			index += 1;
			continue;
		}
		if (/^--header=/.test(word) && /authorization|cookie|token|secret|api[-_]?key|bearer/i.test(word))
			return { allowed: false, reason: "credential-bearing curl header" };
		if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*@/.test(word))
			return { allowed: false, reason: "curl URL carries credentials" };
	}
	return { allowed: true, reason: "credential-free curl GET" };
}

function doctorAllowlisted(words: readonly string[]): ReadOnlyReplayVerdict {
	if (!words.includes("--json")) return { allowed: false, reason: "doctor requires --json" };
	return { allowed: true, reason: "read-only doctor --json" };
}

/** Exact argv-prefix allowlist for fleet live readbacks; the command is run as argv, never through a shell. */
export function readOnlyReplayAllowed(command: string): ReadOnlyReplayVerdict {
	const parsed = shellWords(command);
	if (!parsed.ok) return { allowed: false, reason: parsed.reason };
	const words = parsed.words;
	const name = basename(words[0]!);
	if (name === "br") return brAllowlisted(words);
	if (name === "gh") return ghAllowlisted(words);
	if (name === "git") return gitAllowlisted(words);
	if (name === "curl") return curlAllowlisted(words);
	if (name === "doctor") return doctorAllowlisted(words);
	if (name === "omp-kit") {
		if (words[1] === "doctor") return doctorAllowlisted(words.slice(1));
		return { allowed: false, reason: `omp-kit ${JSON.stringify(words[1])} is not on the read-only allowlist` };
	}
	return { allowed: false, reason: `command ${JSON.stringify(name)} is not on the read-only allowlist` };
}

export interface FleetLiveReadbackTarget { bead: string; repo: string; trackerRepo?: string }
export interface ReadbackBound { cwd: string; env: Record<string, string> }
export type ReadbackInput = Omit<LiveReadbackInput, "bead">;
export type BindLiveTracker = (input: ReadbackInput) => Promise<ReadbackBound | string>;

interface DiscoveredReadback { target: FleetLiveReadbackTarget; bound: ReadbackBound }
interface FleetReadbackConfig { fleet: boolean; repos: { name: string; repo: string; trackerRepo?: string }[]; error?: string }

function fleetTrackerRepo(tracker: string): string {
	const parent = dirname(tracker);
	if (basename(parent) === ".beads") return dirname(parent);
	if (basename(tracker) === ".beads") return parent;
	return tracker;
}

function resolveFleetReadbackRepos(input: ReadbackInput): FleetReadbackConfig {
	const env = { ...process.env, ...(input.env ?? {}) } as NodeJS.ProcessEnv;
	const home = typeof env.HOME === "string" && isAbsolute(env.HOME) ? env.HOME : homedir();
	let rows: UserFleetRepo[];
	try {
		rows = readUserFleetRepos(home, resolve(import.meta.dir, ".."), env);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { fleet: false, repos: [], error: `FLEET_CONFIG_INVALID: ${why}; no live readback was attempted.` };
	}
	if (rows.length === 0) return { fleet: false, repos: [] };
	const explicit = typeof env.OMP_KIT_FLEET_CONFIG === "string" && env.OMP_KIT_FLEET_CONFIG !== "";
	const candidates = new Set([input.repo, input.trackerRepo].filter((path): path is string => typeof path === "string").map(realOrLexical));
	const member = rows.some(row => {
		const trackerRepo = row.tracker === null ? row.path : fleetTrackerRepo(row.tracker);
		return [row.path, trackerRepo, ...(row.tracker === null ? [] : [row.tracker])].some(path => candidates.has(realOrLexical(path)));
	});
	// An ambient user overlay must not hijack a single-tracker fixture or another repository; the
	// current repository inherits fleet scope only when it is itself in the configured fleet.
	if (!explicit && !member) return { fleet: false, repos: [] };
	return { fleet: true, repos: rows.map(row => ({ name: row.name, repo: row.path, ...(row.tracker === null ? {} : { trackerRepo: fleetTrackerRepo(row.tracker) }) })) };
}

async function listOpenReadbacks(bound: ReadbackBound): Promise<{ ok: true; ids: string[] } | { ok: false; detail: string }> {
	const listed = await run(["br", "list", "--db", join(bound.cwd, ".beads", "beads.db"), "--status", "open", "--label", LIVE_READBACK_LABEL, "--limit", "0", "--json", "--no-auto-import", "--no-auto-flush"], { cwd: bound.cwd, deadline_s: 60, env: bound.env, max_output_bytes: 16 * 1024 * 1024 });
	if (listed.timed_out || listed.killed || listed.truncated || listed.total_truncated)
		return { ok: false, detail: "Incomplete native tracker listing; no live readback was attempted." };
	let doc: unknown = null;
	try { doc = JSON.parse(text(listed.stdout)); } catch { /* reported below */ }
	const rows: unknown = doc !== null && typeof doc === "object" && "issues" in doc ? doc.issues : doc;
	if (listed.rc !== 0 || !Array.isArray(rows)) return { ok: false, detail: `br list rc ${listed.rc}: ${text(listed.stderr).slice(0, 200)}; unmet prerequisite: readable tracker` };
	return { ok: true, ids: rows.map(row => row !== null && typeof row === "object" && "id" in row && typeof row.id === "string" ? row.id : "").filter(id => id !== "").sort() };
}

async function discoverReadbackItems(input: ReadbackInput, bind: BindLiveTracker): Promise<{ ok: boolean; fleet: boolean; items: DiscoveredReadback[]; log: string }> {
	const config = resolveFleetReadbackRepos(input);
	if (config.error !== undefined) return { ok: false, fleet: false, items: [], log: config.error };
	if (!config.fleet) {
		const bound = await bind(input);
		if (typeof bound === "string") return { ok: false, fleet: false, items: [], log: `TRACKER_UNBOUND: ${bound}` };
		const listed = await listOpenReadbacks(bound);
		if (!listed.ok) return { ok: false, fleet: false, items: [], log: listed.detail };
		const trackerRepo = input.trackerRepo;
		return { ok: true, fleet: false, items: listed.ids.map(bead => ({ target: { bead, repo: input.repo, ...(trackerRepo === undefined ? {} : { trackerRepo }) }, bound })), log: "" };
	}
	const items: DiscoveredReadback[] = [];
	const lines: string[] = [];
	let ok = true;
	const { trackerRepo: _callerTracker, ...fleetBase } = input;
	for (const repo of config.repos) {
		const bound = await bind({ ...fleetBase, repo: repo.repo, ...(repo.trackerRepo === undefined ? {} : { trackerRepo: repo.trackerRepo }) });
		if (typeof bound === "string") {
			ok = false;
			lines.push(`FLEET_REPO_UNBOUND ${repo.name} ${repo.repo}: ${bound}`);
			continue;
		}
		const listed = await listOpenReadbacks(bound);
		if (!listed.ok) {
			ok = false;
			lines.push(`FLEET_REPO_LIST_FAILED ${repo.name} ${repo.repo}: ${listed.detail}`);
			continue;
		}
		lines.push(`${repo.name} ${repo.repo} open_readbacks=${listed.ids.length}`);
		for (const bead of listed.ids)
			items.push({ target: { bead, repo: repo.repo, ...(repo.trackerRepo === undefined ? {} : { trackerRepo: repo.trackerRepo }) }, bound });
	}
	return { ok, fleet: true, items, log: lines.join("\n") };
}

export async function discoverFleetLiveReadbacks(input: ReadbackInput, bind: BindLiveTracker): Promise<{ ok: boolean; fleet: boolean; targets: FleetLiveReadbackTarget[]; log: string }> {
	const discovered = await discoverReadbackItems(input, bind);
	return { ok: discovered.ok, fleet: discovered.fleet, targets: discovered.items.map(item => item.target), log: discovered.log };
}

export interface FleetReadbackHooks { bind: BindLiveTracker; visit: (input: LiveReadbackInput, bound: ReadbackBound) => Promise<VerifyResult> }

export async function runFleetLiveReadback(input: ReadbackInput, hooks: FleetReadbackHooks): Promise<{ ok: boolean; visited: string[]; results: VerifyResult[]; log: string }> {
	const discovered = await discoverReadbackItems(input, hooks.bind);
	if (discovered.items.length === 0) return { ok: discovered.ok, visited: [], results: [], log: discovered.log };
	const { trackerRepo: _callerTracker, ...baseInput } = input;
	const visited: string[] = [];
	const results: VerifyResult[] = [];
	for (const item of discovered.items) {
		visited.push(item.target.bead);
		const targetInput: ReadbackInput = {
			...baseInput,
			repo: item.target.repo,
			...(item.target.trackerRepo === undefined ? {} : { trackerRepo: item.target.trackerRepo }),
			...(discovered.fleet ? { readOnlyAllowlist: true } : {}),
		};
		results.push(await hooks.visit({ ...targetInput, bead: item.target.bead }, item.bound));
	}
	const ok = discovered.ok && results.every(r => r.ok);
	const resultLine = (result: VerifyResult): string => {
		if (result.code !== "NOT_ALLOWLISTED") return `${result.bead} ${result.code}`;
		const detail = result.log.split("\n").filter(line => line.startsWith("NOT_ALLOWLISTED ")).pop() ?? "";
		return `${result.bead} ${result.code}${detail === "" ? "" : ` ${detail}`}`;
	};
	const log = discovered.fleet
		? [discovered.log, ...results.map(resultLine)].filter(line => line !== "").join("\n")
		: results.map(resultLine).join("\n");
	return { ok, visited, results, log };
}
