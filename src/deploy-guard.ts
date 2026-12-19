/**
 * DEPLOYGUARD1 (ompkit-r1brg5): the deploy guard's one predicate.
 *
 * A shell call that runs `wrangler pages deploy` or `wrangler deploy` in a project that carries
 * `frontend.foundations.json` at its root is refused before it executes. `omp-kit site publish`
 * (SITEPUBLISH1, J-2026-12-18-36) is the only deploy path: it runs wrangler only after the
 * owner-approved story, the picked direction, every review of the exact page, and the site and
 * frontend checks pass.
 *
 * The one bypass is FRONTENDGATE1's break-glass: a `Frontend-Gate-Break-Glass: J-YYYY-MM-DD-NN`
 * line recorded on the bead the seat owns. A project without `frontend.foundations.json` and
 * non-deploy wrangler commands (dev, login, list, --version, --dry-run) pass unchanged.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { commandName, executedShellCommands } from "./fleet-guard/git.ts";

export const DEPLOY_GUARD_CODE = "DEPLOY_REFUSED";
export const FRONTEND_FOUNDATIONS_FILE = "frontend.foundations.json";
export const FRONTEND_BREAK_GLASS_MARKER = "Frontend-Gate-Break-Glass:";
const JOSHUA_DECISION = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;
const TRACKER_READ_TIMEOUT_MS = 10_000;
const MAX_BREAK_GLASS_BEADS = 3;
const FOUNDATIONS_WALK_LIMIT = 64;
const OWNED_STATUSES: Record<string, true> = { in_progress: true, rework: true };
const PACKAGE_RUNNERS: Record<string, true> = { npx: true, bunx: true, pnpx: true };
const EXEC_VERBS: Record<string, true> = { exec: true, dlx: true, x: true };
const VALUE_FLAGS: Record<string, true> = { "--config": true, "-c": true, "--cwd": true, "--env": true, "-e": true, "--profile": true };

export interface DeployGuardExecResult {
	stdout: string;
	stderr?: string;
	code: number;
	killed?: boolean;
}

export type DeployGuardExec = (
	command: string,
	args: string[],
	options?: { cwd?: string; timeout?: number },
) => Promise<DeployGuardExecResult>;

export interface DeployGuardEvent {
	toolName?: unknown;
	input?: unknown;
}

export interface DeployGuardOptions {
	sessionCwd: string;
	exec?: DeployGuardExec;
	env?: Record<string, string | undefined>;
	owner?: string | null;
}

export interface DeployGuardRefusal {
	block: true;
	reason: string;
}

function inputOf(event: DeployGuardEvent): Record<string, unknown> | null {
	return event.input !== null && typeof event.input === "object" && !Array.isArray(event.input)
		? event.input as Record<string, unknown>
		: null;
}

/** The words after `wrangler`, whether it runs directly or through npx, bunx, pnpm/yarn/npm exec, or bun x. */
export function wranglerArgs(words: readonly string[]): string[] | null {
	const executable = commandName(words[0] ?? "");
	if (executable === "wrangler") return words.slice(1);
	const runner = PACKAGE_RUNNERS[executable] === true;
	if (!runner && executable !== "npm" && executable !== "pnpm" && executable !== "yarn" && executable !== "bun") return null;
	let index = 1;
	while (index < words.length && words[index]!.startsWith("-")) index += 1;
	if (!runner) {
		const verb = words[index];
		if (verb === undefined || EXEC_VERBS[verb] !== true) return null;
		index += 1;
	}
	while (index < words.length && words[index]!.startsWith("-")) index += 1;
	return commandName(words[index] ?? "") === "wrangler" ? words.slice(index + 1) : null;
}

/** True for `deploy` and `pages deploy`; help, version and dry runs never deploy. */
export function isDeployCommand(args: readonly string[]): boolean {
	if (args.some((arg) => arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v" || arg === "--dry-run")) return false;
	let index = 0;
	while (index < args.length && args[index]!.startsWith("-")) index += VALUE_FLAGS[args[index]!] === true ? 2 : 1;
	const first = args[index];
	if (first === "deploy") return true;
	if (first !== "pages") return false;
	index += 1;
	while (index < args.length && args[index]!.startsWith("-")) index += 1;
	return args[index] === "deploy";
}

/** The nearest ancestor holding frontend.foundations.json, stopping at a project's own .git boundary. */
export function foundationsRoot(start: string): string | null {
	let dir = resolve(start);
	for (let depth = 0; depth < FOUNDATIONS_WALK_LIMIT; depth += 1) {
		if (existsSync(join(dir, FRONTEND_FOUNDATIONS_FILE))) return dir;
		if (existsSync(join(dir, ".git"))) return null;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
	return null;
}

/** A `Frontend-Gate-Break-Glass: J-...` line anywhere in a parsed tracker record. */
export function breakGlassDecisionId(value: unknown): string | null {
	let found: string | null = null;
	const visit = (entry: unknown): void => {
		if (found !== null) return;
		if (typeof entry === "string") {
			for (const line of entry.replace(/\\n/g, "\n").split("\n")) {
				const match = line.trim().match(/^Frontend-Gate-Break-Glass:\s*(\S+)$/);
				if (match !== null && JOSHUA_DECISION.test(match[1] as string)) {
					found = match[1] as string;
					return;
				}
			}
			return;
		}
		if (Array.isArray(entry)) {
			for (const item of entry) visit(item);
			return;
		}
		if (entry !== null && typeof entry === "object") {
			for (const item of Object.values(entry as Record<string, unknown>)) visit(item);
		}
	};
	visit(value);
	return found;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

async function trackerRead(exec: DeployGuardExec, args: string[], cwd: string): Promise<unknown> {
	let result: DeployGuardExecResult;
	try {
		result = await exec("br", args, { cwd, timeout: TRACKER_READ_TIMEOUT_MS });
	} catch {
		return undefined;
	}
	if (result.killed === true || result.code !== 0) return undefined;
	return parseJson(result.stdout);
}

/** The first break-glass decision id on an owned bead, or null (unreadable records simply offer no bypass). */
export async function recordedBreakGlass(exec: DeployGuardExec, owner: string, cwd: string): Promise<string | null> {
	const list = await trackerRead(exec, ["list", "--assignee", owner, "--limit", "0", "--json", "--no-auto-import", "--no-auto-flush"], cwd);
	const rows = Array.isArray(list) ? list : list !== null && typeof list === "object" ? (list as Record<string, unknown>).issues : undefined;
	if (!Array.isArray(rows)) return null;
	const ids: string[] = [];
	for (const row of rows) {
		if (row === null || typeof row !== "object") continue;
		const record = row as Record<string, unknown>;
		const id = record.id;
		const status = record.status;
		const assignee = record.assignee;
		if (typeof id !== "string" || id === "" || typeof status !== "string" || OWNED_STATUSES[status] !== true) continue;
		if (typeof assignee === "string" && assignee.trim().toLowerCase() !== owner.trim().toLowerCase()) continue;
		const listed = breakGlassDecisionId(record);
		if (listed !== null) return listed;
		ids.push(id);
	}
	for (const id of ids.slice(0, MAX_BREAK_GLASS_BEADS)) {
		const shown = await trackerRead(exec, ["show", id, "--json"], cwd);
		const found = breakGlassDecisionId(shown);
		if (found !== null) return found;
	}
	return null;
}

function cdTarget(words: readonly string[], current: string, env: Record<string, string | undefined> | undefined): string {
	const target = words.slice(1).find((word) => !word.startsWith("-"));
	if (target === undefined) return current;
	const home = env?.HOME ?? homedir();
	const expanded = target === "~" ? home : target.startsWith("~/") ? join(home, target.slice(2)) : target;
	return resolve(current, expanded);
}

function deploySpelling(args: readonly string[]): string {
	const words = args.filter((arg) => !arg.startsWith("-"));
	return words[0] === "pages" && words[1] === "deploy" ? "wrangler pages deploy" : "wrangler deploy";
}

function refusal(root: string, args: readonly string[]): DeployGuardRefusal {
	return {
		block: true,
		reason: `kit-flywheel-guard ${DEPLOY_GUARD_CODE}: \`${deploySpelling(args)}\` is refused in ${root}, which carries ${FRONTEND_FOUNDATIONS_FILE}. `
			+ "`omp-kit site publish <dist> --project <pages-project> [--preview]` is the only deploy path (SITEPUBLISH1, J-2026-12-18-36): it runs wrangler only after the owner-approved story, "
			+ "a picked direction, every review of the exact page, and the site and frontend checks pass. "
			+ `A break-glass needs a \`${FRONTEND_BREAK_GLASS_MARKER} J-YYYY-MM-DD-NN\` line recorded on the bead you own (FRONTENDGATE1). Nothing was deployed.`,
	};
}

/** The deploy guard verdict for one tool call: a refusal, or undefined when the call may run. */
export async function checkWranglerDeploy(event: DeployGuardEvent, options: DeployGuardOptions): Promise<DeployGuardRefusal | undefined> {
	if (event.toolName !== "bash") return undefined;
	const input = inputOf(event);
	const command = input?.command;
	if (typeof command !== "string" || command.trim() === "") return undefined;
	const inspection = executedShellCommands(command);
	if ("refusal" in inspection) {
		return /(^|[\s"'/])wrangler(\s|$)/.test(command)
			? { block: true, reason: `kit-flywheel-guard ${DEPLOY_GUARD_CODE}: this shell call names wrangler but its text cannot be inspected (${inspection.refusal}); nothing ran. Use \`omp-kit site publish\`.` }
			: undefined;
	}
	const home = options.env?.HOME ?? homedir();
	const rawCwd = typeof input?.cwd === "string" && input.cwd.trim() !== "" ? input.cwd.trim() : ".";
	const toolCwd = rawCwd === "~" ? home : rawCwd.startsWith("~/") ? join(home, rawCwd.slice(2)) : rawCwd;
	let cwd = resolve(options.sessionCwd, toolCwd);
	for (const executed of inspection.commands) {
		const words = executed.words;
		if (commandName(words[0] ?? "") === "cd") {
			cwd = cdTarget(words, cwd, options.env);
			continue;
		}
		const args = wranglerArgs(words);
		if (args === null || !isDeployCommand(args)) continue;
		const root = foundationsRoot(cwd);
		if (root === null) continue;
		if (options.exec !== undefined && typeof options.owner === "string" && options.owner.trim() !== "") {
			const breakGlass = await recordedBreakGlass(options.exec, options.owner, cwd);
			if (breakGlass !== null) return undefined;
		}
		return refusal(root, args);
	}
	return undefined;
}
