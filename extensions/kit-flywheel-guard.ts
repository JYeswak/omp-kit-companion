import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { PullRefusal } from "../src/fleet-watch";
import { ccSpool } from "../src/cc-spool.ts";
import { holderVerdict, readLivenessSourcesAsync } from "../src/holder-liveness.ts";
import type { HolderVerdict } from "../src/holder-liveness.ts";
import { gateFromReason, observeNativeToolModel, recordGateEvent, trackerAct, type NativeToolAttribution } from "./gate-events";
import { recordNativeToolAttempt, type NativeToolAttemptInput } from "../src/native-tool-attempts.ts";
import { CANDIDATE_PR_CLOSED_MARK, parseOpenCandidatePr } from "../src/pr-review-state.ts";
import { parseCommit, planAutocomplete, reservationProjectKey } from "./commit-autocomplete";
import { renderEnvelope } from "../src/kitlib/findings.ts"; import { wipLimitForTracker } from "../src/kitlib/wip-limit.ts";
import { agentMailStorageRoot } from "../src/holder-liveness.ts";
import { projectAgentBrShimPath } from "../src/gate-plane.ts";
import { captureMineReplay } from "../src/mine-replay.ts";
import type { MineReplay } from "../src/mine-replay.ts";
import { resolveCustodyScript } from "../src/custody.ts";
import { classifyMineResult, budgetLedgerGate } from "../src/mine-cause.ts";
import { briefCacheDir, briefHandbackRefusal, briefHasCommitPreflight, completeTaskBrief, isBuildBriefTask, isVerifyOnlyBriefTask, type BriefCompletion } from "../src/brief.ts";
import { parseBoxes } from "../src/verify.ts";
import { doneBinding, selfReplayCheck } from "../src/self-replay-receipt.ts"; import { nonAuthorReplayRoute } from "../src/approval-binding.ts";
import { mintNativeSpawn, nativeIdentity, type NativeContext } from "./native-identity.ts";
import { claimTitle, parseBrCreates, priorArtForClaim, priorArtForTitle } from "./prior-art.ts";
import { checkNativeClose } from "../src/native-close.ts";
import { run as runFrontendProbe } from "../src/kitlib/run.ts"; import { readOnlyBrArgs } from "../src/kitlib/br-read.ts";
import { checkDesignArtifacts, DESIGN_EXPORT, DESIGN_LOOK, DESIGN_SCREENSHOT, FrontendShellObserver, isUiLabelList, nearestFrontendDir, readPassingFrontend, UI_FILE } from "../src/frontend-looks.ts";
import { isGrillReady, shapeGrillReadyTools } from "../src/grill-ready.ts"; import { checkWranglerDeploy } from "../src/deploy-guard.ts";
import { shellCommands, shellCommandsWithExpansions, shellExpansionStarts } from "./shell-command.ts";
export { shellCommands };
interface SpawnModelIdentity { provider: string; id: string }

/**
 * kit-flywheel-guard: lifecycle invariants enforced at the act.
 *
 * COMPACTION_REREAD (Anti-Pattern "not re-reading AGENTS.md after compaction";
 * Kernel invariant 7). OMP emits `session_compact` once a compaction entry is
 * committed; the guard does the reread itself in that handler, with its own
 * bounded `br list` reads, and injects one context message naming the AGENTS.md
 * nearest the session cwd (resolved now, via `nearestAgentsMd`), the seat's
 * held beads (each as id and status, with the title when the row has one, from
 * the existing owned-bead query on the session cwd's tracker and every tracker
 * the session has touched; `none held` when the queries return nothing), and
 * any tracker it could not read (by path, with the exit code or timeout). A
 * failed tracker is reported, never fatal.
 *
 * The gate never blocks for COMPACTION_REREAD: every `tool_call` verdict is
 * computed without it, so a seat is never halted after a compaction, whether
 * or not it holds a bead (ompkit-j27dd: an unreadable remembered tracker used
 * to veto an empty session list and stall a bead-less seat). `isMutatingCall`
 * stays exported for its other consumers (kit-save-guard) and their tests.
 *
 * Only applicable trackers are queried: AGENTS discovery ends at the nearest
 * Git boundary; bead queries need executable br and a local/ancestor .beads
 * or explicit BEADS_DB/BEADS_DIR. Absent prerequisites mean nothing to report.
 *
 * Fail-open stays only where it already is: the self-close check keeps its
 * fail-open behaviour; the compaction summary's own errors land in the message
 * as unreadable trackers, so a failure is visible but never fatal.
 *
 * SELF_CLOSE_REFUSED (Kernel invariant 9, no self-certification). A bash call
 * that runs `br close <id>` or `bd close <id>` is blocked when the bead's
 * assignee (read-only `br show <id> --json` in the call's cwd) is one of the
 * caller's identities: `--actor`/`--agent-name` on the command, BR_ACTOR /
 * BR_AGENT_NAME / AGENT_NAME, or the Agent Mail pane identity file for
 * $TMUX_PANE. Unknown caller identities and missing assignees allow the call
 * with a warning; failed or unparseable `br show` results refuse the close
 * under SELF_CLOSE_REFUSED (fail-closed self-certification, ompkit-xa5s.13).
 * The bead filer and DONE-first commenters are refused too, except that a
 * caller who only filed a bead assigned to a different seat may record its
 * close on a non-author verification record naming an export sha and every
 * acceptance box, with the verifier family in the reason (AGENTCLOSE1).
 *
 * CLAIM_REFUSED: native claim/start prechecks name the current holder or
 * unreadable prerequisite. br --claim remains the atomic award; an actor
 * flag selects that native actor, never grants authority or transfers custody.
 *
 * BEAD_LINT_REFUSED (LINTEVERY1, ompkit-nskhp): `br create` and `br update`
 * bash calls run the release-shipped bead-lint helpers (scripts/br-create-lint.py,
 * scripts/br-update-lint.py) before the command executes; exit 4 refuses with
 * the failing check names and the WHAT:/WHY: template. A helper that cannot
 * run warns BEAD_LINT_UNVERIFIED and allows (the helpers' fail-open contract).
 */

export interface FlywheelExecResult {
	stdout: string;
	stderr?: string;
	code: number;
	killed?: boolean;
}

export interface FlywheelExecOptions {
	cwd?: string;
	timeout?: number;
}

export type FlywheelExec = (command: string, args: string[], options?: FlywheelExecOptions) => Promise<FlywheelExecResult>;

export interface FlywheelContext {
	cwd: string;
	isIdle?(): boolean;
	ui?: { notify(message: string, type?: "info" | "warning" | "error"): void };
	sessionManager?: {
		getEntries?(): readonly unknown[]; getBranch?(): readonly unknown[]; getSessionId?(): string; getSessionFile?(): string | undefined;
		getLeafId?(): string | null; getEntry?(id: string): unknown;
	};
	agent?: NativeContext["agent"];
	model?: SpawnModelIdentity;
	models?: { resolve(patterns: string): SpawnModelIdentity | undefined };
}

export interface FlywheelToolCallEvent {
	type?: "tool_call";
	toolCallId?: unknown;
	toolName?: unknown;
	input?: unknown;
}

/** Result side of a tool call. Same shape omp exposes (cf. kit-save-guard's
 * SaveGuardToolExecutionEndEvent): `isError` marks failure, `result` carries
 * the tool-specific details envelope. */
export interface FlywheelToolExecutionEndEvent {
	type?: "tool_execution_end";
	toolCallId?: unknown;
	toolName?: unknown;
	result?: unknown;
	isError?: unknown;
}

export interface FlywheelToolResultEvent {
	toolName: string;
	input: Record<string, unknown>;
	content: { type: string; text?: string }[];
	details?: unknown;
	isError?: boolean;
}

export interface FlywheelToolCallResult {
	block?: boolean;
	reason?: string;
	additionalContext?: string;
	/** A revised tool input the host runs instead of the original (omp tool_call input patch). */
	input?: Record<string, unknown>;
}

export interface FlywheelMessage {
	customType: string;
	content: string;
	display: boolean;
	details?: unknown;
}

export interface FlywheelBeforeSubagentSpawnEvent {
	type: "before_subagent_spawn";
	agent: string;
	invocationKind: "task" | "eval";
	patterns: string[];
	spawnKey?: string;
}

/** The slice of omp's ExtensionAPI this guard touches. */
export interface FlywheelGuardApi {
	on(event: "session_compact", handler: (event: { type: "session_compact" }, ctx: FlywheelContext) => unknown): void;
	on(event: "session_start", handler: (event: { type: "session_start" }, ctx: FlywheelContext) => unknown): void;
	on(event: "session_switch", handler: (event: { type: "session_switch" }, ctx: FlywheelContext) => unknown): void;
	on(event: "assistant_message", handler: (event: { message: { content: { type: string; text?: string }[] } }, ctx: FlywheelContext) => unknown): void;
	on(event: "tool_call", handler: (event: FlywheelToolCallEvent, ctx: FlywheelContext) => unknown): void;
	on(event: "tool_execution_end", handler: (event: FlywheelToolExecutionEndEvent, ctx: FlywheelContext) => unknown): void;
	on(event: "tool_execution_start", handler: (event: { toolCallId?: unknown; toolName?: unknown }, ctx: FlywheelContext) => unknown): void;
	on(event: "tool_result", handler: (event: FlywheelToolResultEvent, ctx: FlywheelContext) => unknown): void;
	getAllTools?(): readonly { name: string }[];
	getActiveTools?(): readonly string[];
	setActiveTools?(tools: readonly string[]): unknown;
	registerTool?: ExtensionAPI["registerTool"];
	zod?: ExtensionAPI["zod"];
	sendMessage(message: FlywheelMessage, options?: { triggerTurn?: boolean; deliverAs?: "nextTurn" | "aside" }): void;
	exec: FlywheelExec;
}

export interface FlywheelGuardDeps {
	env?: Record<string, string | undefined>;
	home?: string;
	/** Explicit operator roster; otherwise OMP_KIT_FLEET_ROSTER, then the XDG config default. */
	rosterPath?: string;
	/** Directory of the bead-lint helpers; defaults to the loaded release's scripts/ (BEAD_LINT_SCRIPTS_DIR). */
	lintScriptsDir?: string;
	/**
	 * Test clock seam. When set, the observed clock for native tool-attempt attribution is frozen to this
	 * value instead of Date.now(), so a test's source timestamp and its unbound observed clock land in the
	 * same 600 s window regardless of when the suite runs. Production leaves it unset and reads Date.now.
	 */
	clock?: () => number;
}

/** Measured read budget: p99 10.67 s (n=25 saturated; n=15 ramp 1.35-2.37 s), headroom 2.06x, 22000 ms; RELTIMEOUT1 ompkit-oy36d 5.5 s at ceiling 3 s; wallclock: p99=10.67s headroom=2.06x. */
export const FLYWHEEL_EXEC_TIMEOUT_MS = 22000, TRACKER_READ_TIMEOUT = "TRACKER_READ_TIMEOUT";

/**
 * RELTIMEOUT1 (ompkit-oy36d): releasing a live claim verifies the bead first, and that read is the one
 * write that must not fail for lack of a tracker answer. Under ordinary fleet load a plain `br show` was
 * measured at 5.5 s while this guard's read ceiling was 3 s, so the release was
 * refused as "cannot verify <bead> before parking" although the bead was perfectly readable. The release
 * read therefore gets its own deadline, one retry, and a refusal that names the timeout.
 */
export const RELEASE_READ_TIMEOUT_MS = 15000;
export const RELEASE_READ_ATTEMPTS = 2;
export const RELEASE_READ_TIMEOUT = "RELEASE_READ_TIMEOUT";
const SELF_REPLAY_GATE = "SELFREPLAYGATE1";
export const COMPACTION_REREAD = "COMPACTION_REREAD";
export const SELF_CLOSE_REFUSED = "SELF_CLOSE_REFUSED";
export const CLOSE_UNRESOLVED_ID = "CLOSE_UNRESOLVED_ID";
export const SCRATCH_DISPOSAL_NOTICE = "SCRATCH_DISPOSAL_NOTICE";
export const EXPORT_INDEX_REFUSED = "EXPORT_INDEX_REFUSED";
export const RELEASE_NOTICE = "RELEASE_NOTICE";

const IDENTITY_ENV = ["BR_ACTOR", "BR_AGENT_NAME", "AGENT_NAME"] as const;
/** br 0.7.4 global/close/update options that consume a value. */
const BR_VALUE_FLAGS: Record<string, true> = {
	"--db": true, "--actor": true, "--lock-timeout": true, "-r": true, "--reason": true,
	"--transition-comment": true, "--session": true, "--agent-name": true, "--harness": true,
	"--model": true, "--bypass-reason": true, "--title": true, "-d": true, "--description": true,
	"--body": true, "--description-file": true, "--design": true, "--acceptance-criteria": true,
	"--acceptance": true, "--acceptance-file": true, "--prerequisites": true, "--check-acceptance": true, "--uncheck-acceptance": true,
	"--add-acceptance": true, "--notes": true, "--append-notes": true, "-s": true, "--status": true,
	"-p": true, "--priority": true, "-t": true, "--type": true, "--assignee": true, "--owner": true,
	"--if-unchanged": true, "--due": true, "--defer": true, "--estimate": true, "--add-label": true,
	"--remove-label": true, "--set-labels": true, "--labels": true, "--parent": true,
	"--external-ref": true, "--source-repo": true, "--source-repo-path": true, "--agent-context": true,
	"-m": true, "--message": true, "--content": true, "--file": true, "--author": true, "-l": true, "--label": true,
};
const WRAPPERS: Record<string, true> = { env: true, command: true, exec: true, nohup: true, time: true, builtin: true };
/** Shell block openers whose body is a normal command (`for ...; do <cmd>; done`, `if ...; then <cmd>; fi`, `{ <cmd>; }`, `! <cmd>`): the guard reads through them so a nested br/bd is still checked (ompkit-l2e1t). */
const SHELL_BLOCK_WORDS: Record<string, true> = { do: true, then: true, else: true, "{": true, "!": true };

/** Only a verified absence is not applicable; discovery failures stay fail-closed. */
function rereadPathExists(path: string): boolean {
	try {
		lstatSync(path);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return false;
		throw error;
	}
}

export function nearestAgentsMd(cwd: string): string | null {
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		const candidate = join(dir, "AGENTS.md");
		if (rereadPathExists(candidate)) return candidate;
		// A nested stock repository does not inherit the toolkit checkout's rules.
		if (rereadPathExists(join(dir, ".git")) || dirname(dir) === dir) return null;
	}
}

/** The operator-setup producer of the recent owner-rules digest (J-2026-11-17-56). Detected, never required:
 * a stock install has no such file and gets the plain reminder. Unreadable discovery is also "absent",
 * since the reminder is advisory and must never fail a compaction. */
const OWNER_RULES_PRODUCER = [".claude", "skills", "omp-kit-chief", "scripts", "chief_tick.py"];
const OWNER_RULES_DAYS = 3;

export function ownerRulesDigestCommand(home: string): string | null {
	const script = join(home, ...OWNER_RULES_PRODUCER);
	try {
		if (!rereadPathExists(script)) return null;
	} catch {
		return null;
	}
	return `python3 '${script.replaceAll("'", "'\\''")}' rules --days ${OWNER_RULES_DAYS}`;
}

function trackerRereadApplies(cwd: string, env: Record<string, string | undefined>): boolean {
	let hasBr = false;
	for (const directory of (env.PATH ?? "").split(delimiter)) {
		const candidate = resolve(cwd, directory || ".", "br");
		try {
			if (!statSync(candidate).isFile()) continue;
			accessSync(candidate, constants.X_OK);
			hasBr = true;
			break;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "ELOOP") continue;
			throw error;
		}
	}
	if (!hasBr) return false;
	// An explicitly selected tracker remains applicable even when it is broken.
	if (env.BEADS_DB?.trim() || env.BEADS_DIR?.trim()) return true;
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		if (rereadPathExists(join(dir, ".beads"))) return true;
		if (dirname(dir) === dir) return false;
	}
}

/** The user-level contract OMP's `.agents` provider loads in every session
 * (`<home>/.agents/AGENTS.md`). Detected, never required: a stock install has
 * no such file and gets the plain reminder. Unreadable discovery is also
 * "absent", since the reminder is advisory and must never fail a compaction. */
export function userContractPath(home: string): string | null {
	const candidate = join(home, ".agents", "AGENTS.md");
	try {
		if (!rereadPathExists(candidate)) return null;
	} catch {
		return null;
	}
	return candidate;
}

/** One compaction summary, delivered by the `session_compact` handler after it
 * runs its own bounded `br list` reads. Held beads render as id and status
 * (title when the row has one); unreadable trackers render by path with their
 * exit code or timeout. Never fatal: failures are lines, not blocks. */
function compactionSummaryMessage(summary: {
	agentsPath: string | null;
	userContract: string | null;
	cwd: string;
	identities: string[];
	held: ReadonlyMap<string, { status: string; title: string | null }>;
	failures: readonly { path: string; why: string }[];
	ownerRulesCommand: string | null;
}): string {
	const lines = [
		"<system-reminder>",
		`kit-flywheel-guard ${COMPACTION_REREAD}: the context was just compacted and the summary does not carry the rules.`,
	];
	if (summary.userContract !== null) {
		lines.push(`User contract: ${summary.userContract} (loaded in every session; re-read it before continuing).`);
	}
	lines.push(
		summary.agentsPath !== null
			? `AGENTS.md: ${summary.agentsPath} (re-read it before continuing).`
			: `AGENTS.md: none found above ${summary.cwd}.`,
	);
	if (summary.ownerRulesCommand !== null) {
		lines.push(`Owner rules, last ${OWNER_RULES_DAYS * 24} h (J-2026-11-17-56): run \`${summary.ownerRulesCommand}\` after AGENTS.md and before your next mutation.`);
	}
	if (summary.identities.length === 0) {
		lines.push("Held beads: none held (seat identity unknown, so the guard ran no bead query).");
	} else if (summary.held.size === 0) {
		lines.push(`Held beads (${summary.identities.join(", ")}): none held.`);
	} else {
		lines.push(`Held beads (${summary.identities.join(", ")}):`);
		for (const [id, bead] of summary.held) {
			lines.push(`- ${id} (${bead.status}${bead.title !== null ? `; ${bead.title}` : ""})`);
		}
	}
	if (summary.failures.length > 0) {
		lines.push("Unreadable trackers:");
		for (const failure of summary.failures) lines.push(`- ${failure.path} (${failure.why})`);
	}
	lines.push(
		summary.userContract !== null
			? "Before continuing: read the files above and confirm each held bead with `br show <id> --json`."
			: "Before continuing: read the AGENTS.md above and confirm each held bead with `br show <id> --json`.",
	);
	lines.push("</system-reminder>");
	return lines.join("\n");
}

const BR_REREAD_MUTATING_VERBS: Record<string, true> = { update: true, close: true, comments: true };
const GIT_DIR_FLAGS: Record<string, true> = { "-C": true, "--git-dir": true, "--work-tree": true };
const BEAD_OWNED_STATUSES: Record<string, true> = { in_progress: true, rework: true };
const READ_CONTENT_KEYS = ["content", "text", "output", "stdout"] as const;

/** First positional word, skipping flags and (for known flags) their values. */
function firstVerb(words: string[], valueFlags: Record<string, true>): string | null {
	for (let at = 0; at < words.length; at += 1) {
		const word = words[at]!;
		if (!word.startsWith("-") || word === "-") return word.toLowerCase();
		const name = word.split("=")[0]!;
		if (valueFlags[name] === true && !word.includes("=")) at += 1;
	}
	return null;
}

function simpleExecutable(words: string[]): { exe: string; raw: string; rest: string[] } | null {
	let at = 0;
	while (at < words.length && (isAssignment(words[at]!) || WRAPPERS[words[at]!.toLowerCase()] === true)) at += 1;
	const first = words[at];
	if (first === undefined) return null;
	return { exe: first.slice(first.lastIndexOf("/") + 1).toLowerCase(), raw: first, rest: words.slice(at + 1) };
}

const UBS_TOOL_ROUTE = "kit-tool-route-ubs: Run `ubs --files <changed>` before saving; it scans changed files for bugs. Skill: `ubs`.";

function needsUbsReminder(command: string, ctx: FlywheelContext): boolean {
	if (!command.includes("commit") && !command.includes("land")) return false;
	const saving = shellCommands(command).some(words => {
		const parsed = simpleExecutable(words);
		return parsed !== null && !parsed.rest.some(word => word === "-h" || word === "--help" || word === "--dry-run")
			&& ((parsed.exe === "git" && firstVerb(parsed.rest, GIT_DIR_FLAGS) === "commit")
				|| (parsed.exe === "omp-kit" && parsed.rest[0] === "land"));
	});
	if (!saving) return false;
	const branch = ctx.sessionManager?.getBranch?.();
	if (!branch) return false; // Unknown history is not evidence that the check was omitted.
	// Read active ancestry only on a save. A quoted mention, detached start, or
	// successful enclosing shell after a skipped command is not a completed UBS scan.
	const successful = new Set<string>();
	for (let at = branch.length - 1; at >= 0; at--) {
		const entry = branch[at];
		if (field(entry, "type") !== "message") continue;
		const message = field(entry, "message"), role = field(message, "role");
		if (role === "toolResult" && field(message, "toolName") === "bash") {
			const id = field(message, "toolCallId"), details = field(message, "details");
			if (typeof id === "string" && field(message, "isError") === false && details !== undefined
				&& field(details, "async") === undefined && !resultFailed(message)) successful.add(id);
		} else if (role === "assistant" && successful.size > 0) {
			const parts = field(message, "content");
			if (Array.isArray(parts)) for (const part of parts) {
				const id = field(part, "id");
				if (field(part, "type") !== "toolCall" || field(part, "name") !== "bash" || typeof id !== "string" || !successful.delete(id)) continue;
				const invoked = field(field(part, "arguments"), "command");
				if (typeof invoked !== "string" || /[;&|<>\r\n`$]/.test(invoked)) continue;
				const [words] = shellCommands(invoked);
				if (!words) continue;
				const ubs = simpleExecutable(words);
				if (ubs?.exe === "ubs" && !["serve", "daemon", "doctor", "explain", "sessions", "robot-docs"].includes(ubs.rest[0] ?? "")
					&& !ubs.rest.some(word => ["-h", "--help", "--version", "--list-categories", "--update", "--update-modules"].includes(word)
						|| word === "--schema" || word.startsWith("--schema="))) return false;
			}
			successful.clear();
		}
	}
	return true;
}

/**
 * Pure classifier for the compaction reread gate: edit/write always mutate;
 * bash mutates when any simple command runs `br|bd update|close|comments`
 * or `git commit|push` (compound commands included; obfuscated invocations
 * can evade the regex, accepted: guard against forgetting, not a boundary).
 */
export function isMutatingCall(event: FlywheelToolCallEvent): boolean {
	const tool = typeof event.toolName === "string" ? event.toolName.toLowerCase() : "";
	if (tool === "edit" || tool === "write") return true;
	if (tool !== "bash") return false;
	const command = field(event.input, "command");
	if (typeof command !== "string" || command.trim() === "") return false;
	for (const words of shellCommands(command)) {
		const parsed = simpleExecutable(words);
		if (parsed === null) continue;
		if (parsed.exe === "br" || parsed.exe === "bd") {
			const verb = firstVerb(parsed.rest, BR_VALUE_FLAGS);
			if (verb !== null && BR_REREAD_MUTATING_VERBS[verb] === true) return true;
		} else if (parsed.exe === "git") {
			const sub = firstVerb(parsed.rest, GIT_DIR_FLAGS);
			if (sub === "commit" || sub === "push") return true;
		}
	}
	return false;
}

/** A non-zero exit code anywhere in a result envelope: the command itself failed. */
function resultFailed(result: unknown): boolean {
	const record = typeof result === "object" && result !== null ? result as Record<string, unknown> : null;
	for (const source of [field(record, "details"), record]) {
		for (const key of ["code", "exitCode"]) {
			const code = field(source, key);
			if (typeof code === "number" && code !== 0) return true;
		}
	}
	return false;
}

/** Preserve the producer status when present, rather than synthesizing a refusal code. */
function replayExitCode(result: unknown): number | undefined {
	for (const source of [result, field(result, "details")]) {
		for (const key of ["exit_code", "exitCode", "rc", "code"]) {
			const value = field(source, key);
			if (typeof value === "number" && Number.isInteger(value)) return value;
			if (typeof value === "string" && value.trim() !== "" && Number.isInteger(Number(value))) return Number(value);
		}
	}
	return undefined;
}

/** One `br|bd` invocation in a bash command, with the directory it runs in (null: a `cd` the guard cannot resolve). */
interface BrInvocation {
	bin: string;
	rest: string[];
	cwd: string | null;
	db?: string;
}

/**
 * `br|bd` invocations in a bash command. Each runs in `cwd` (the tool's
 * effective cwd) as moved by any earlier `cd DIR` in the same command; a
 * `cd` the guard cannot resolve literally (expansions, flags, no argument)
 * leaves later invocations with a null cwd, which never confirms or clears.
 */
function brInvocations(command: string, cwd: string, home: string): BrInvocation[] {
	const found: BrInvocation[] = [];
	let at: string | null = cwd;
	for (const words of shellCommands(command)) {
		if (words[0] === "cd") {
			const dir = words[1];
			at = words.length === 2 && at !== null && dir !== undefined && dir !== "" && !dir.startsWith("-")
				&& !dir.includes("$") && !dir.includes("`") ? resolve(at, expandHome(dir, home)) : null;
			continue;
		}
		const parsed = simpleExecutable(words);
		if (parsed === null || (parsed.exe !== "br" && parsed.exe !== "bd")) continue;
		let db: string | undefined;
		for (let i = 0; i < parsed.rest.length; i += 1) {
			const word = parsed.rest[i]!;
			if (word === "--db") db = parsed.rest[i + 1];
			else if (word.startsWith("--db=")) db = word.slice("--db=".length);
		}
		found.push({ bin: parsed.raw, rest: parsed.rest, cwd: at, ...(db ? { db } : {}) });
	}
	return found;
}

/** A tracker an invocation reaches: its key (the `--db` file or the nearest `.beads` root) and how to read it. */
export interface TrackerRef {
	key: string;
	bin: string;
	cwd: string;
	db?: string;
}

function trackerOf(call: BrInvocation, env: Record<string, string | undefined>): TrackerRef | null {
	if (call.cwd === null) return null;
	const ref = { bin: call.bin, cwd: call.cwd, ...(call.db ? { db: call.db } : {}) };
	if (call.db) return { key: `db:${resolve(call.cwd, call.db)}`, ...ref };
	const explicit = env.BEADS_DB?.trim() || env.BEADS_DIR?.trim();
	if (explicit) return { key: `env:${resolve(call.cwd, explicit)}`, ...ref };
	for (let dir = resolve(call.cwd); ; dir = dirname(dir)) {
		if (rereadPathExists(join(dir, ".beads"))) return { key: `root:${dir}`, ...ref };
		if (dirname(dir) === dir) return null;
	}
}

/** Trackers reached by a command's br invocations (deduplicated by key). */
export function commandTrackers(command: string, cwd: string, home: string, env: Record<string, string | undefined>): TrackerRef[] {
	const refs = new Map<string, TrackerRef>();
	for (const call of brInvocations(command, cwd, home)) {
		const ref = trackerOf(call, env);
		if (ref !== null && !refs.has(ref.key)) refs.set(ref.key, ref);
	}
	return [...refs.values()];
}

/** The tracker the session cwd belongs to (the `--db` file or the nearest
 * `.beads` root); null when no tracker applies, so there is nothing to query. */
function trackerRefForCwd(cwd: string, env: Record<string, string | undefined>): TrackerRef | null {
	if (!trackerRereadApplies(cwd, env)) return null;
	return trackerOf({ bin: "br", rest: [], cwd }, env);
}

// Filter holding states after `br list`: stock br rejects `--status rework` if the tracker
// has not declared it, which would refuse every claim on that tracker (ompkit-lxo83).
function ownedListArgs(tracker: TrackerRef, name: string): string[] {
	return ["list", "--assignee", name, "--limit", "0", "--json", "--no-auto-import", "--no-auto-flush", ...(tracker.db ? ["--db", tracker.db] : [])];
}

/** One owned (in_progress/rework) bead row: id and status, title when the row has one. */
export interface OwnedBeadRow {
	id: string;
	status: string;
	title: string | null;
}

type OwnedBeadRevision = OwnedBeadRow & { updatedAt: string | null };
type OwnedBeadRows = { ok: true; rows: OwnedBeadRevision[] } | { ok: false; why: string };

/** Read bounded owned rows; report tracker failures to compaction instead of throwing. */
async function readOwnedBeads(exec: FlywheelExec, tracker: TrackerRef, name: string, timeoutMs: number = FLYWHEEL_EXEC_TIMEOUT_MS): Promise<OwnedBeadRows> {
	const args = ownedListArgs(tracker, name);
	let result: FlywheelExecResult;
	try {
		result = await exec(tracker.bin, args, { cwd: tracker.cwd, timeout: timeoutMs });
	} catch (error) {
		return { ok: false, why: `could not run (${error instanceof Error ? error.message : String(error)})` };
	}
	if (result.killed === true) return { ok: false, why: `timed out after ${timeoutMs} ms` };
	if (result.code !== 0) {
		const stderr = typeof result.stderr === "string" ? result.stderr.trim().split("\n", 1)[0]!.slice(0, 160) : "";
		return { ok: false, why: `exit code ${result.code}${stderr !== "" ? `: ${stderr}` : ""}` };
	}
	let issues: unknown;
	try {
		const parsed: unknown = JSON.parse(result.stdout);
		issues = Array.isArray(parsed) ? parsed : field(parsed, "issues");
		if (!Array.isArray(issues)) throw new Error("no issues array");
	} catch {
		return { ok: false, why: "unparseable output (exit code 0)" };
	}
	const rows: OwnedBeadRevision[] = [];
	for (const row of issues) {
		const status = field(row, "status");
		const assignee = field(row, "assignee");
		const id = field(row, "id");
		if (typeof status !== "string" || BEAD_OWNED_STATUSES[status] !== true) continue;
		if (typeof assignee !== "string" || assignee.trim().toLowerCase() !== name.trim().toLowerCase()) continue;
		if (typeof id !== "string" || id === "") continue;
		const title = field(row, "title");
		const updatedAt = field(row, "updated_at");
		rows.push({ id, status, title: typeof title === "string" && title !== "" ? title : null,
			updatedAt: typeof updatedAt === "string" && updatedAt !== "" ? updatedAt : null });
	}
	return { ok: true, rows };
}

export interface RereadCall {
	toolName: string;
	input: unknown;
	cwd: string;
}

export interface TrackerRequest {
	bin: string;
	ids: string[];
	cwd: string;
	db?: string;
	/** Identities this command line itself claims (flags and inline env assignments). */
	identities: string[];
	operation: "close" | "claim" | "start" | "block" | "release" | "review" | "custody" | "design-record" | "label";
	/** Labels this command adds or sets (comma-split). */
	addLabels: string[]; removeLabels?: string[]; replacesLabels?: boolean;
	/** Effective command-line BR_ACTOR/--actor selection, not --agent-name attribution. */
	actor: string | null;
	/** `--assignee` value: null when omitted, "" when explicitly cleared. */
	assignee: string | null;
	/** `--if-unchanged` expected revision: null when the write is unguarded. */
	ifUnchanged: string | null;
	/** `--transition-comment` text bound atomically to the status change; null when omitted. */
	transitionComment: string | null;
	/** Requested `--status` value, lowercased; null when no status flag. */
	status: string | null;
	/** `--reason` text; null when omitted. Receipt evidence ids are parsed from it. */
	reason: string | null;
	/** Raw argv words after wrapper/inline-env stripping, for the refusal ledger. */
	argv: string[];
	force: boolean;
	designRecord?: { text: string; file: string | null };
}

function expandHome(path: string, home: string): string {
	if (path === "~" || path === "$HOME" || path === "${HOME}") return home;
	for (const prefix of ["~/", "$HOME/", "${HOME}/"]) if (path.startsWith(prefix)) return join(home, path.slice(prefix.length));
	return path;
}

function isAssignment(word: string): boolean {
	const eq = word.indexOf("=");
	if (eq <= 0) return false;
	for (let index = 0; index < eq; index += 1) {
		const code = word.charCodeAt(index);
		const alpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
		if (!alpha && !(index > 0 && code >= 48 && code <= 57)) return false;
	}
	return true;
}

/** Shells whose `-c <script>` string is parsed too, so a wrapped `sh -c "br ..."` is not a bypass (ompkit-fp72.131 AC7). */
const SHELL_WRAPPERS: Record<string, true> = { sh: true, bash: true, zsh: true, dash: true };
const MAX_SHELL_DEPTH = 3;

/** The script string of a `sh -c <script>` (or `-lc`, `-ec`, ...) argv, or undefined. */
function shellScript(argv: string[]): string | undefined {
	const flag = argv.findIndex((word, index) => index > 0 && /^-[A-Za-z]*c$/.test(word));
	return flag > 0 ? argv[flag + 1] : undefined;
}

/** One `br`/`bd` argv a bash command runs, with its cwd and the identities its own words claim. */
interface BrCommandLine {
	argv: string[];
	/** Per-word active expansion state; absent outside the bead-lint parse path. */
	expansionFlags?: boolean[];
	cwd: string;
	/** Identities from inline env assignments (IDENTITY_ENV), outer `sh -c` wrappers first. */
	identities: string[];
	/** Inline `BR_ACTOR=` assignment, innermost wins. */
	inlineActor: string | null;
	/** Literal environment overrides, including `env -u`, inherited by nested shells. */
	environment: Record<string, string | undefined>;
}

/** Selected executable argv with cwd and inline environment; nested `sh -c` strings are followed. */
function brCommandLines(command: string, cwd: string, home: string, depth = 0, trackExpansions = false,
	bins: readonly string[] = ["br", "bd"], inheritedEnvironment: Record<string, string | undefined> = {}): BrCommandLine[] {
	const lines: BrCommandLine[] = [];
	let current = cwd;
	const currentEnvironment = { ...inheritedEnvironment };
	const parsed = trackExpansions ? shellCommandsWithExpansions(command) : undefined;
	const commands = parsed?.commands ?? shellCommands(command);
	for (let commandIndex = 0; commandIndex < commands.length; commandIndex += 1) {
		const raw = commands[commandIndex]!;
		const rawExpansionFlags = parsed?.expansionFlags[commandIndex];
		const identities: string[] = [];
		let inlineActor: string | null = null;
		const environment = { ...currentEnvironment };
		let at = 0;
		while (at < raw.length) {
			const word = raw[at]!;
			if (isAssignment(word)) {
				const eq = word.indexOf("=");
				const name = word.slice(0, eq);
				environment[name] = word.slice(eq + 1);
				if ((IDENTITY_ENV as readonly string[]).includes(name) && word.length > eq + 1) identities.push(word.slice(eq + 1));
				if (name === "BR_ACTOR") inlineActor = word.slice(eq + 1);
				at += 1;
			} else if (word === "env") {
				at += 1;
				while (at < raw.length && raw[at]!.startsWith("-")) {
					const flag = raw[at++]!;
					if (flag === "--") break;
					if (flag === "-u" || flag === "--unset") environment[raw[at++] ?? ""] = undefined;
					else if (flag.startsWith("--unset=")) environment[flag.slice(8)] = undefined;
					else if (flag === "-i" || flag === "--ignore-environment") {
						for (const key of new Set([...Object.keys(process.env), ...Object.keys(environment)])) environment[key] = undefined;
					}
				}
		} else if (WRAPPERS[word] === true || SHELL_BLOCK_WORDS[word] === true) at += 1;
		else break;
	}
	let argv = raw.slice(at);
	let expansionFlags = rawExpansionFlags?.slice(at);
	// SELFCLOSEVAR1 (ompkit-l2e1t): a br/bd nested in `xargs` runs at runtime, so parse the nested argv.
	if (basename(argv[0] ?? "") === "xargs") {
		const nested = argv.findIndex((word, index) => index > 0 && bins.includes(basename(word)));
		if (nested < 0) continue;
		argv = argv.slice(nested);
		expansionFlags = expansionFlags?.slice(nested);
	}
		if (argv.length === 0) continue;
		if (argv[0] === "export") {
			for (const word of argv.slice(1)) if (isAssignment(word)) {
				const eq = word.indexOf("=");
				currentEnvironment[word.slice(0, eq)] = word.slice(eq + 1);
			}
			continue;
		}
		if (argv[0] === "unset") {
			for (const name of argv.slice(1)) currentEnvironment[name] = undefined;
			continue;
		}
		if (argv[0] === "cd") {
			const target = argv[1];
			if (target === undefined) current = home;
			else if (target !== "-") current = resolve(current, expandHome(target, home));
			continue;
		}
		const name = basename(argv[0]!);
		if (SHELL_WRAPPERS[name] === true && depth < MAX_SHELL_DEPTH) {
			const script = shellScript(argv);
			if (script !== undefined) {
				for (const nested of brCommandLines(script, current, home, depth + 1, trackExpansions, bins, environment)) {
					lines.push({ ...nested, identities: [...identities, ...nested.identities], inlineActor: nested.inlineActor ?? inlineActor });
				}
			}
			continue;
		}
		if (bins.includes(name)) lines.push({ argv, cwd: current, identities, inlineActor, environment, ...(expansionFlags === undefined ? {} : { expansionFlags }) });
	}
	return lines;
}

const INDEX_REF_GIT_COMMANDS: Record<string, true> = {
	"read-tree": true, "update-index": true, add: true, rm: true, mv: true, commit: true, reset: true,
	checkout: true, switch: true, restore: true, stash: true, "update-ref": true, "symbolic-ref": true,
	branch: true, tag: true, merge: true, rebase: true, "cherry-pick": true, revert: true, am: true,
	apply: true, fetch: true, pull: true, push: true, worktree: true, notes: true, reflog: true, "pack-refs": true,
};

/** Several git verbs list state by default; those forms must not need isolation. */
function changesGitIndexOrRefs(verb: string, args: string[]): boolean {
	if (INDEX_REF_GIT_COMMANDS[verb] !== true) return false;
	if (verb === "restore") return args.some(arg => arg === "--staged" || (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("S")));
	if (verb === "apply") return args.includes("--index") || args.includes("--cached");
	if (verb === "stash") return args[0] !== "list" && args[0] !== "show";
	if (verb === "worktree") return args[0] !== "list";
	if (verb === "reflog") return args.some(arg => ["delete", "drop", "expire", "write"].includes(arg));
	if (verb === "notes") return args.some(arg => ["add", "append", "copy", "edit", "merge", "prune", "remove"].includes(arg));
	if (verb === "symbolic-ref") return args.includes("--delete") || args.includes("-d") || args.filter(arg => !arg.startsWith("-")).length > 1;
	if (verb === "branch" || verb === "tag") {
		if (args.some(arg => ["--delete", "-d", "-D", "--move", "-m", "-M", "--copy", "-c", "-C", "--force", "-f"].includes(arg))) return true;
		if (args.some(arg => ["--list", "-l", "--show-current", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"].includes(arg))) return false;
		return args.some(arg => !arg.startsWith("-"));
	}
	return true;
}

function withinDirectory(path: string, root: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/** Innermost owned scratch boundary, also when fixtures/exported checkouts nest. */
function scratchBoundary(cwd: string): string | undefined {
	const parts = resolve(cwd).split(sep);
	for (let at = parts.length - 3; at >= 0; at -= 1) {
		if (parts[at] === "var" && parts[at + 1] === "agent-tmp" && parts[at + 2]) return parts.slice(0, at + 3).join(sep);
	}
	return undefined;
}

/** EXPORTINDEX1: ask git where it would write, never run the mutating command. */
export async function checkExportIndex(event: FlywheelToolCallEvent, deps: TrackerMutationDeps): Promise<FlywheelToolCallResult | undefined> {
	if (event.toolName !== "bash") return undefined;
	const command = field(event.input, "command");
	if (typeof command !== "string") return undefined;
	const cwd = field(event.input, "cwd");
	const callCwd = typeof cwd === "string" && cwd.trim() ? resolve(deps.sessionCwd, expandHome(cwd.trim(), deps.home)) : deps.sessionCwd;
	for (const line of brCommandLines(command, callCwd, deps.home, 0, false, ["git"])) {
		let gitCwd = line.cwd;
		let at = 1;
		for (; at < line.argv.length; at += 1) {
			const word = line.argv[at]!;
			if (!word.startsWith("-")) break;
			if (word === "-C") gitCwd = resolve(gitCwd, expandHome(line.argv[++at] ?? "", deps.home));
			else if (word.startsWith("-C")) gitCwd = resolve(gitCwd, expandHome(word.slice(2), deps.home));
			else if (["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"].includes(word)) at += 1;
		}
		const verb = line.argv[at];
		if (!verb || !changesGitIndexOrRefs(verb, line.argv.slice(at + 1)) || line.argv.includes("--help")) continue;
		const lexicalRoot = scratchBoundary(gitCwd);
		// CDMISSING1: `ovnfs new X && cd X && git update-index` names a cwd an earlier part of the same command
		// creates. realpathSync threw ENOENT and the whole call was refused LOOKUP_REFUSED (53 in 7 d); judge the
		// path through its nearest existing ancestor instead, so a cwd outside every scratch boundary passes.
		const actualCwd = canonicalPath(gitCwd);
		const root = scratchBoundary(actualCwd) ?? (lexicalRoot === undefined ? undefined : canonicalPath(lexicalRoot));
		if (root === undefined) continue;
		if (!existsSync(gitCwd)) return {
			block: true,
			reason: `kit-flywheel-guard ${EXPORT_INDEX_REFUSED}: git ${verb} runs in ${gitCwd} inside scratch, which does not exist yet, so its repository cannot be judged before execution. `
				+ "Create the directory in an earlier call, then run the git command; no command ran.",
		};
		const dynamicEnvironment = Object.entries(line.environment).some(([key, value]) =>
			key.startsWith("GIT_") && value !== undefined && (shellExpands(value) || value.startsWith("~")));
		if (dynamicEnvironment || line.argv.slice(1, at).some(word => shellExpands(word) || word.includes("=~"))) return {
			block: true,
			reason: `kit-flywheel-guard ${EXPORT_INDEX_REFUSED}: git ${verb} has shell-expanded repository options that cannot be resolved before execution. `
				+ "Use literal paths and isolate the export with its own git init or GIT_CEILING_DIRECTORIES; no command ran.",
		};
		const environment = { ...deps.env, ...line.environment };
		const keys = new Set([...Object.keys(process.env), ...Object.keys(environment)].filter(key => key.startsWith("GIT_")));
		const envArgs = [...keys].flatMap(key => environment[key] === undefined ? ["-u", key] : []);
		for (const key of keys) if (environment[key] !== undefined) envArgs.push(`${key}=${environment[key]}`);
		const probe = await deps.exec("env", [...envArgs, line.argv[0]!, ...line.argv.slice(1, at), "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
			{ cwd: line.cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
		// A ceiling that prevents discovery is safe: the command cannot reach any outer index.
		if (probe.code !== 0 && !probe.killed && (probe.stderr ?? "").includes("not a git repository")) continue;
		let isolated = false;
		if (probe.code === 0 && !probe.killed && probe.stdout.trim()) {
			const dirs = probe.stdout.trim().split("\n");
			isolated = dirs.length === 2 && dirs.every(dir => withinDirectory(realpathSync(resolve(gitCwd, dir)), root));
			const index = environment.GIT_INDEX_FILE;
			if (index) {
				const indexPath = resolve(gitCwd, index);
				if (!withinDirectory(join(realpathSync(dirname(indexPath)), basename(indexPath)), root)) isolated = false;
			}
		}
		if (!isolated) return {
			block: true,
			reason: `kit-flywheel-guard ${EXPORT_INDEX_REFUSED}: git ${verb} from ${gitCwd} would use an outside or unverifiable repository/index. `
				+ "No command ran; the shared index and refs were not changed. Use `omp-kit scratch new --export <sha>`; "
				+ "for a manual export unset GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE, set GIT_CEILING_DIRECTORIES=<export parent>, "
				+ "then run `git -C <export> init -q` separately before index-changing commands.",
		};
	}
	return undefined;
}

export const CLONE_NOTICE = "CLONE_NOTICE";
const CLONE_GUARD_ALTERNATIVES = "For read-only work use `omp-kit scratch new --export <sha>`; for a test that needs commits build a synthetic fixture with `git init` inside scratch (a clone whose source is a fixture in the same scratch is allowed); otherwise report UNVERIFIED and name the command that would verify.";
/** `git clone` options that take the next word as their value. */
const CLONE_VALUE_FLAGS: Record<string, true> = {
	"--reference": true, "--reference-if-able": true, "-o": true, "--origin": true, "-b": true, "--branch": true,
	"-u": true, "--upload-pack": true, "--template": true, "-c": true, "--config": true, "--depth": true,
	"--shallow-since": true, "--shallow-exclude": true, "--separate-git-dir": true, "-j": true, "--jobs": true,
	"--filter": true, "--server-option": true, "--bundle-uri": true, "--ref-format": true,
};

/** Real path through the nearest existing ancestor, so a destination that does not exist yet still canonicalizes. */
function canonicalPath(path: string): string {
	let head = resolve(path);
	const tail: string[] = [];
	for (;;) {
		try { return join(realpathSync(head), ...tail.reverse()); } catch { /* not created yet */ }
		const parent = dirname(head);
		if (parent === head) return resolve(path);
		tail.push(basename(head));
		head = parent;
	}
}

/**
 * `host/path` for a network remote, so `git@host:o/r`, `ssh://git@host:22/o/r.git` and
 * `https://Host/o/r` compare equal: host lowercased, user and port dropped, `.git` and slashes
 * trimmed. Undefined for a local path. Plain scans, no backtracking regex.
 */
export function normalizeRemoteUrl(url: string): string | undefined {
	const text = url.trim();
	let host: string;
	let path: string;
	const scheme = text.indexOf("://");
	if (scheme > 0) {
		if (text.slice(0, scheme).toLowerCase() === "file") return undefined;
		const rest = text.slice(scheme + 3);
		const slash = rest.indexOf("/");
		if (slash <= 0) return undefined;
		host = rest.slice(0, slash);
		path = rest.slice(slash + 1);
		const colon = host.indexOf(":", host.lastIndexOf("@") + 1);
		if (colon >= 0) host = host.slice(0, colon);
	} else {
		const colon = text.indexOf(":");
		if (colon <= 0 || text.slice(0, colon).includes("/")) return undefined;
		host = text.slice(0, colon);
		path = text.slice(colon + 1);
	}
	host = host.slice(host.lastIndexOf("@") + 1).toLowerCase();
	let start = 0;
	let end = path.length;
	while (start < end && path[start] === "/") start += 1;
	while (end > start && path[end - 1] === "/") end -= 1;
	if (path.slice(start, end).endsWith(".git")) end -= 4;
	while (end > start && path[end - 1] === "/") end -= 1;
	return host && end > start ? `${host}/${path.slice(start, end)}` : undefined;
}

/** `remote "origin"` url from a checkout's git config (following a `.git` file and commondir), or undefined. */
function checkoutOrigin(checkout: string): string | undefined {
	try {
		let gitDir = join(checkout, ".git");
		if (statSync(gitDir).isFile()) {
			const pointer = readFileSync(gitDir, "utf8").trim();
			if (!pointer.startsWith("gitdir:")) return undefined;
			gitDir = resolve(checkout, pointer.slice("gitdir:".length).trim());
		}
		const common = join(gitDir, "commondir");
		if (existsSync(common)) gitDir = resolve(gitDir, readFileSync(common, "utf8").trim());
		let inOrigin = false;
		for (const raw of readFileSync(join(gitDir, "config"), "utf8").split("\n")) {
			const line = raw.trim();
			if (line.startsWith("[")) { inOrigin = line === '[remote "origin"]'; continue; }
			const eq = line.indexOf("=");
			if (inOrigin && eq > 0 && line.slice(0, eq).trim() === "url") return line.slice(eq + 1).trim();
		}
	} catch { /* unreadable checkout: no origin */ }
	return undefined;
}

/** Most checkouts whose origins are compared, and the per-process cache of normalized origins by parent directory. */
const CLONE_FLEET_REPO_CAP = 16;
const cloneFleetOrigins = new Map<string, Set<string>>();

/**
 * Normalized origins of the fleet checkouts around `from`: the first checkout found walking up from
 * `from` that is not inside `scratchRoot`, plus the git checkouts beside it (capped, cached per
 * process). Built only when a network clone targets scratch.
 */
function fleetOrigins(from: string, scratchRoot: string): Set<string> {
	let top: string | undefined;
	for (let dir = resolve(from); ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git")) && !withinDirectory(dir, scratchRoot)) { top = dir; break; }
		if (dirname(dir) === dir) break;
	}
	if (top === undefined) return new Set();
	const parent = dirname(top);
	const cached = cloneFleetOrigins.get(parent);
	if (cached) return cached;
	const origins = new Set<string>();
	const checkouts = [top];
	let names: string[] = [];
	try { names = readdirSync(parent).sort(); } catch { /* unreadable parent: the cwd repo alone */ }
	for (const name of names) {
		if (checkouts.length >= CLONE_FLEET_REPO_CAP) break;
		const dir = join(parent, name);
		if (dir !== top && existsSync(join(dir, ".git"))) checkouts.push(dir);
	}
	for (const checkout of checkouts) {
		const origin = checkoutOrigin(checkout);
		const normalized = origin === undefined ? undefined : normalizeRemoteUrl(origin);
		if (normalized !== undefined) origins.add(normalized);
	}
	cloneFleetOrigins.set(parent, origins);
	return origins;
}

/**
 * CLONE_NOTICE (ompkit-fp72.120.16.232, demoted GATEDEMOTE1): a repository copied into scratch is a second history,
 * which the fleet discourages like a worktree, but the copy is reversible (delete it) so the guard warns instead
 * of refusing. Note `git clone` (any flags: --shared, --reference, --local, --mirror...) and `git fetch`/`pull` of
 * a literal local path when the destination resolves inside a `<repo>/var/agent-tmp/<dir>` scratch and the source
 * is not inside that same scratch. A network clone of external code (R45 prior-art reading) is admitted unless its
 * URL normalizes to a fleet checkout's origin. `git init` fixtures and clones of a fixture made in the same scratch
 * stay admitted. Wrapped forms (cd, env, sh -c) are followed the way EXPORTINDEX1 follows them; nothing runs here.
 */
export function checkCloneScratch(event: FlywheelToolCallEvent, deps: { env: Record<string, string | undefined>; home: string; sessionCwd: string }): FlywheelToolCallResult | undefined {
	if (event.toolName !== "bash") return undefined;
	const command = field(event.input, "command");
	if (typeof command !== "string") return undefined;
	const cwd = field(event.input, "cwd");
	const callCwd = typeof cwd === "string" && cwd.trim() ? resolve(deps.sessionCwd, expandHome(cwd.trim(), deps.home)) : deps.sessionCwd;
	for (const line of brCommandLines(command, callCwd, deps.home, 0, false, ["git"])) {
		let gitCwd = line.cwd;
		let at = 1;
		for (; at < line.argv.length; at += 1) {
			const word = line.argv[at]!;
			if (!word.startsWith("-")) break;
			if (word === "-C") gitCwd = resolve(gitCwd, expandHome(line.argv[++at] ?? "", deps.home));
			else if (word.startsWith("-C")) gitCwd = resolve(gitCwd, expandHome(word.slice(2), deps.home));
			else if (["-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"].includes(word)) at += 1;
		}
		const verb = line.argv[at];
		if ((verb !== "clone" && verb !== "fetch" && verb !== "pull") || line.argv.includes("--help")) continue;
		const environment = { ...deps.env, ...line.environment };
		const literal = (word: string): string | undefined => {
			const text = word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, braced: string | undefined, bare: string | undefined) => environment[braced ?? bare ?? ""] ?? whole);
			return shellExpands(text) ? undefined : text;
		};
		const positionals: string[] = [];
		for (let index = at + 1; index < line.argv.length; index += 1) {
			const word = line.argv[index]!;
			if (word === "--") { positionals.push(...line.argv.slice(index + 1)); break; }
			if (word.startsWith("-")) { if (verb === "clone" && CLONE_VALUE_FLAGS[word] === true) index += 1; continue; }
			positionals.push(word);
		}
		const [sourceWord, destinationWord] = positionals;
		if (sourceWord === undefined) continue;
		const source = literal(sourceWord);
		/** A local source path, or null for a network URL or remote name. */
		const localSource = (text: string): string | null => {
			if (/^file:\/\//i.test(text)) return text.slice("file://".length);
			if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) return null;
			if (/^[^/]*:/.test(text) && !text.startsWith(".") && !text.startsWith("~")) return null;
			if (verb !== "clone" && !text.includes("/") && !text.startsWith("~")) return null;
			return resolve(gitCwd, expandHome(text, deps.home));
		};
		let destination: string | undefined;
		if (verb === "clone") {
			const text = destinationWord === undefined ? (source === undefined ? undefined : basename(source).replace(/\.git$/, "")) : literal(destinationWord);
			destination = text === undefined ? undefined : resolve(gitCwd, expandHome(text, deps.home));
		} else destination = gitCwd;
		const root = destination === undefined ? undefined : scratchBoundary(canonicalPath(destination)) ?? scratchBoundary(destination);
		if (destination === undefined || source === undefined) {
			if (verb !== "clone") continue;
			// The destination's literal prefix (or the cwd for an implied destination) decides whether scratch is reachable.
			const cut = destinationWord?.search(/[$`]/) ?? -1;
			const prefix = destinationWord === undefined ? gitCwd : resolve(gitCwd, expandHome(cut < 0 ? destinationWord : destinationWord.slice(0, cut), deps.home));
			const mentionsScratch = [sourceWord, destinationWord ?? ""].some(word => word.includes("agent-tmp") || word.includes("TMPDIR"));
			if (root === undefined && !mentionsScratch && scratchBoundary(canonicalPath(prefix)) === undefined) continue;
			return {
				additionalContext: `kit-flywheel-guard ${CLONE_NOTICE}: git clone has a shell-expanded source or destination that cannot be resolved before execution, and it may copy a repository into scratch. The command proceeded; use literal paths, or: ${CLONE_GUARD_ALTERNATIVES}`,
			};
		}
		if (root === undefined) continue;
		const local = localSource(source!);
		if (verb !== "clone" && local === null) continue;
		if (local !== null && (withinDirectory(canonicalPath(local), root) || withinDirectory(local, root))) continue;
		if (local === null) {
			const remote = normalizeRemoteUrl(source!);
			if (remote === undefined || !fleetOrigins(gitCwd, root).has(remote)) continue;
			return {
				additionalContext: `kit-flywheel-guard ${CLONE_NOTICE}: git clone of ${source} into ${destination} copies a fleet repository (its remote matches a fleet checkout's origin) into scratch (${root}): a second history, which the fleet discourages like a worktree. The command proceeded; ${CLONE_GUARD_ALTERNATIVES}`,
			};
		}
		return {
			additionalContext: `kit-flywheel-guard ${CLONE_NOTICE}: git ${verb} of ${source} into ${destination} copies a repository into scratch (${root}): a second history, which the fleet discourages like a worktree. The command proceeded; ${CLONE_GUARD_ALTERNATIVES}`,
		};
	}
	return undefined;
}

/** Supported close/claim/start/block/release/review mutations, plus bare custody writes (`update --assignee` without a classified status), with the cwd selected by leading cd commands; `sh -c` strings are followed. */
export function trackerRequests(command: string, cwd: string, home: string): TrackerRequest[] {
	const requests: TrackerRequest[] = [];
	for (const line of brCommandLines(command, cwd, home)) {
		const { argv, inlineActor } = line;
		const identities = [...line.identities];
		let db: string | undefined;
		let subcommand: string | undefined;
		let actor: string | null = null;
		let assignee: string | null = null;
		let status: string | null = null;
		let reason: string | null = null;
		let comment: string | null = null;
		let commentFile: string | null = null;
		const addLabels: string[] = []; const removeLabels: string[] = []; let replacesLabels = false, hasRemoveLabelFlag = false;
		let claim = false;
		let force = false;
		let readOnly = false;
		let ifUnchanged: string | null = null;
		let transitionComment: string | null = null;
		const ids: string[] = [];
		let optionsDone = false;
		for (let index = 1; index < argv.length; index += 1) {
			const word = argv[index]!;
			if (!optionsDone && word === "--") {
				optionsDone = true;
				continue;
			}
			if (!optionsDone && word.startsWith("-") && word.length > 1) {
				const eq = word.indexOf("=");
				const flag = eq > 0 ? word.slice(0, eq) : word;
				if (flag === "--help" || flag === "-h" || flag === "--version" || flag === "-V") { readOnly = true; continue; }
				if (flag === "--claim") { claim = true; continue; }
				const addingComment = subcommand === "comments" && ids[0] === "add";
				if (flag === "--force" || (flag === "-f" && !addingComment)) { force = true; continue; }
				const value = eq > 0 ? word.slice(eq + 1) : BR_VALUE_FLAGS[flag] === true || (flag === "-f" && addingComment) ? argv[++index] : undefined;
				if (value === undefined) continue;
				if (flag === "--actor" || flag === "--agent-name") identities.push(value);
				if (flag === "--db") db = expandHome(value, home);
				if (flag === "--actor") actor = value;
				if (flag === "--assignee") assignee = value;
				if (flag === "--if-unchanged") ifUnchanged = value;
				if (flag === "--transition-comment") transitionComment = value;
				if (flag === "--status" || flag === "-s") status = value;
				if (flag === "--reason") reason = value;
				if (addingComment && (flag === "-m" || flag === "--message" || flag === "--content")) comment = value;
				if (addingComment && (flag === "-f" || flag === "--file")) commentFile = value;
				if (flag === "--add-label" || flag === "--remove-label" || flag === "--set-labels" || flag === "--labels" || flag === "-l" || flag === "--label") { const labels = value.split(",").map(label => label.trim()).filter(label => label !== ""); if (flag === "--remove-label" || ((flag === "-l" || flag === "--label") && ids[0] === "remove")) { hasRemoveLabelFlag = true; removeLabels.push(...labels); } else { addLabels.push(...labels); if (flag === "--set-labels" || flag === "--labels") replacesLabels = true; } }
				continue;
			}
			if (subcommand === undefined) subcommand = word;
			else ids.push(word);
		}
		if (subcommand === "label" && (ids[0] === "add" || ids[0] === "remove" || ids[0] === "rename")) { const action = ids.shift(); if (action === "rename") { const old = ids.shift(), next = ids.shift(); if (old) removeLabels.push(old); if (next) addLabels.push(next); ids.length = 0; } else if (action === "remove" && !hasRemoveLabelFlag) removeLabels.push(...ids.splice(1)); subcommand = "update"; } if (readOnly) continue;
		if (subcommand === "comments" && ids[0] === "add" && ids[1]) {
			const text = comment ?? ids.slice(2).join(" ");
			if (commentFile !== null || VERIFY_RECORD_HEAD.test(text.trimStart()) || shellExpands(text)) {
				requests.push({ bin: argv[0]!, ids: [ids[1]], cwd: line.cwd, db, identities, operation: "design-record",
					actor: actor ?? inlineActor, assignee, ifUnchanged, transitionComment, status: null, reason: null, argv, force, addLabels, removeLabels, replacesLabels,
					designRecord: { text, file: commentFile } });
			}
			continue;
		}
		const nativeStatus = status?.toLowerCase();
		const operation = subcommand === "close" ? "close"
			: subcommand === "update" && nativeStatus === "closed" ? "close"
			: subcommand === "update" && nativeStatus === "blocked" ? "block"
				: subcommand === "update" && claim ? "claim"
					: subcommand === "update" && (nativeStatus === "in_progress" || nativeStatus === "inprogress") ? "start"
						: subcommand === "update" && (nativeStatus === "in_review" || nativeStatus === "inreview") ? "review"
							: subcommand === "update" && nativeStatus === "open" ? "release"
								: subcommand === "reopen" ? "release"
									: subcommand === "update" && assignee !== null ? "custody" : subcommand === "update" && (replacesLabels || removeLabels.length > 0) ? "label" : null;
		if (operation === null) continue;
		requests.push({ bin: argv[0]!, ids, cwd: line.cwd, db, identities, operation, actor: actor ?? inlineActor, assignee, ifUnchanged, transitionComment, status: nativeStatus ?? null, reason, argv, force, addLabels, removeLabels, replacesLabels });
	}
	return requests;
}

function sanitizePane(pane: string): string {
	const stripped = pane.startsWith("%") ? pane.slice(1) : pane;
	let out = "";
	for (const ch of stripped) out += /[A-Za-z0-9_-]/.test(ch) ? ch : ch === ":" ? "-" : "_";
	return out.length > 0 ? out : "unknown";
}

/** Read one property of an untrusted JSON/event value; undefined unless it is an object carrying `key`. */
function field(value: unknown, key: string): unknown {
	return value !== null && typeof value === "object" && key in value ? (value as Record<string, unknown>)[key] : undefined;
}

function readIdentityFile(path: string): string | null {
	try {
		if (!lstatSync(path).isFile()) return null;
		const text = readFileSync(path, "utf8").trim();
		if (text.startsWith("{")) {
			const name = field(JSON.parse(text), "name");
			return typeof name === "string" && name.trim() ? name.trim() : null;
		}
		const first = text.split("\n")[0]?.trim() ?? "";
		return first.length > 0 ? first : null;
	} catch {
		return null;
	}
}

/**
 * Agent Mail pane identity, same file contract as mcp_agent_mail_rust
 * pane_identity.rs: ~/.config/agent-mail/identity/<sha1(project)[:12]>/<pane key>,
 * composite `session:window:pane` key first, then the bare $TMUX_PANE.
 */
export async function paneIdentities(exec: FlywheelExec, env: Record<string, string | undefined>, home: string,
	projectKeys: readonly string[]): Promise<string[]> {
	const pane = env.TMUX_PANE?.trim();
	if (!pane) return [];
	const keys: string[] = [];
	try {
		const composite = await exec("tmux", ["display-message", "-p", "-t", pane, "#{session_name}:#{window_index}:#{pane_index}"],
			{ timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
		const value = composite.stdout.trim();
		if (composite.code === 0 && value.includes(":")) keys.push(sanitizePane(value));
	} catch { /* no tmux: bare key only */ }
	keys.push(sanitizePane(pane));
	const names: string[] = [];
	for (const project of new Set(projectKeys)) {
		const hash = createHash("sha1").update(project).digest("hex").slice(0, 12);
		for (const key of keys) {
			const name = readIdentityFile(join(home, ".config", "agent-mail", "identity", hash, key));
			if (name && !names.includes(name)) names.push(name);
		}
	}
	return names;
}

export type BeadState = { ok: true; id: string; status: string; assignee: string | null; updatedAt: string | null; /** SELFREPLAYGATE1: the acceptance text, read for the in_review hand-over only. */ acceptance?: string; /** REVIEWSTATE1: comment texts, read for the release guard only. */ comments?: string[] } | { ok: false; why: string; /** RELTIMEOUT1: the read was killed at its deadline, which is retryable and not a refusal of the bead. */ timedOut?: boolean };
type BeadStateWithAuthorship = BeadState & {
	ui?: boolean;
	authorship?: { known: boolean; createdBy: string | null; doneAuthors: string[]; comments: { author: string; text: string; createdAt: number }[]; acceptance: string | null };
};

function isDoneFirstComment(text: string): boolean {
	const first = text.trimStart();
	if (first.slice(0, 4).toUpperCase() !== "DONE") return false;
	const boundary = first[4];
	return boundary === undefined || boundary === ":" || boundary.trim() === "";
}

export async function readBeadState(exec: FlywheelExec, request: Pick<TrackerRequest, "bin" | "cwd" | "db" | "operation">, id: string, timeoutMs: number = FLYWHEEL_EXEC_TIMEOUT_MS): Promise<BeadStateWithAuthorship> {
	const args = readOnlyBrArgs(["show", id, "--json", ...(request.db ? ["--db", request.db] : [])]);
	let result: FlywheelExecResult;
	try {
		result = await exec(request.bin, args, { cwd: request.cwd, timeout: timeoutMs });
	} catch (error) {
		return { ok: false, why: `\`${request.bin} show ${id}\` could not run (${error instanceof Error ? error.message : String(error)})` };
	}
	if (result.code !== 0 || result.killed) {
		// br --json reports errors as {"error":{"message":...}} on stdout; stderr carries tracing logs.
		let detail = "";
		try {
			const message = field(field(JSON.parse(result.stdout), "error"), "message");
			if (typeof message === "string") detail = message.slice(0, 200);
		} catch { /* not br's error envelope */ }
		if (!detail) detail = (result.stderr ?? "").trim().split("\n").at(-1)?.slice(0, 200) ?? "";
		return { ok: false, why: `\`${request.bin} show ${id}\` exited ${result.killed ? `after timeout (${timeoutMs} ms)` : result.code}${detail ? `: ${detail}` : ""}`, ...(result.killed ? { timedOut: true } : {}) };
	}
	try {
		const parsed: unknown = JSON.parse(result.stdout);
		const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
		const row = rows.find(item => field(item, "id") === id) ?? (rows.length === 1 ? rows[0] : undefined);
		const canonical = field(row, "id");
		const status = field(row, "status");
		const assignee = field(row, "assignee");
		if (typeof canonical !== "string" || canonical === "" || typeof status !== "string"
			|| (assignee !== undefined && assignee !== null && typeof assignee !== "string")) {
			return { ok: false, why: `${id} returned no qualified native issue/owner record` };
		}
		const owner = typeof assignee === "string" ? assignee.trim() : "";
		const commentTexts = field(row, "comments");
		let authorship: BeadStateWithAuthorship["authorship"];
		const labels = field(row, "labels");
		if ((request.operation === "close" || request.operation === "design-record" || request.operation === "label") &&
			labels !== undefined && (!Array.isArray(labels) || labels.some(label => typeof label !== "string"))) {
			return { ok: false, why: `${id} returned unreadable labels` };
		}
		if (request.operation === "design-record" || request.operation === "label") return { ok: true, id: canonical, status, assignee: owner || null, updatedAt: null, ui: isUiLabelList(labels) };
		const readLabelsForClose = request.operation === "close" && isUiLabelList(labels);
		if (request.operation === "close") {
			const rawCreator = field(row, "created_by");
			let rawComments = field(row, "comments");
			const createdBy = typeof rawCreator === "string" && rawCreator.trim() !== "" ? rawCreator.trim() : null;
			const doneAuthors: string[] = [];
			const comments: { author: string; text: string; createdAt: number }[] = [];
			const rawAcceptance = field(row, "acceptance_criteria");
			let known = rawCreator === null || createdBy !== null;
			// Native show omits empty comments. Prove authorship through its comments endpoint,
			// never by assuming an absent field means that no implementation author exists.
			if (known && (rawComments === undefined || rawComments === null)) {
				try {
					const listed = await exec(request.bin,
						["comments", "list", canonical, "--json", "--no-auto-import", "--no-auto-flush", ...(request.db ? ["--db", request.db] : [])],
						{ cwd: request.cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
					if (listed.code === 0 && !listed.killed) rawComments = JSON.parse(listed.stdout);
				} catch {
					known = false;
				}
			}
			known = known && Array.isArray(rawComments);
			if (Array.isArray(rawComments)) {
				for (const comment of rawComments) {
					const author = field(comment, "author");
					const text = field(comment, "text");
					if (typeof author !== "string" || author.trim() === "" || typeof text !== "string") {
						known = false;
						continue;
					}
					if (isDoneFirstComment(text)) doneAuthors.push(author.trim());
					const at = field(comment, "created_at");
					comments.push({ author: author.trim(), text, createdAt: typeof at === "string" ? Date.parse(at) : NaN });
				}
			}
			authorship = { known, createdBy, doneAuthors, comments, acceptance: typeof rawAcceptance === "string" ? rawAcceptance : null };
		}
		const revised = field(row, "updated_at");
		if (authorship !== undefined) {
			return {
				ok: true,
				id: canonical,
				status,
				assignee: owner === "" ? null : owner,
				ui: readLabelsForClose,
				authorship,
				updatedAt: typeof revised === "string" ? revised : null,
			};
		}
		const plain = { ok: true as const, id: canonical, status, assignee: owner === "" ? null : owner, updatedAt: typeof revised === "string" ? revised : null, comments: Array.isArray(commentTexts) ? commentTexts.flatMap((comment) => { const text = field(comment, "text"); return typeof text === "string" ? [text] : []; }) : undefined };
		if (request.operation === "review") { const criteria = field(row, "acceptance_criteria"); return { ...plain, acceptance: typeof criteria === "string" ? criteria : "" }; }
		return plain;
	} catch {
		return { ok: false, why: `\`${request.bin} show ${id} --json\` returned unparseable output` };
	}
}
/** TRACKERREAD1 (ompkit-9zdqgz.1): ONE attempt at the measured budget, shared with the caller's other read (2 x 22 s passed omp's ~30 s handler limit). Only a TIMED OUT read warns and yields null; every other failure - not found, non-zero exit, unparseable output - is a definite answer, returned for the caller to refuse. */
async function readBeadStateWithWarning(exec: FlywheelExec, request: Pick<TrackerRequest, "bin" | "cwd" | "db" | "operation">, id: string, notes: string[], timeoutMs: number = FLYWHEEL_EXEC_TIMEOUT_MS): Promise<BeadStateWithAuthorship | null> {
	const started = Date.now(), last = await readBeadState(exec, request, id, timeoutMs);
	if (last.ok || last.timedOut !== true) return last;
	notes.push(`kit-flywheel-guard ${TRACKER_READ_TIMEOUT}: ${id} did not answer within budget ${timeoutMs} ms (elapsed ${Math.round(Date.now() - started)} ms); proceeding with a warning.`); return null;
}

const FINITE_SERVICE_VERBS: Record<string, true> = {
	build: true, check: true, clippy: true, compile: true, lint: true,
	test: true, typecheck: true, validate: true, verify: true, vet: true,
};
const FINITE_SERVICE_RUNNERS: Record<string, true> = {
jest: true, mocha: true, pytest: true, ruff: true, shellcheck: true, tsc: true, vitest: true,
};

function serviceCommandIsFinite(command: string): boolean {
	for (const words of shellCommands(command)) {
		let executableIndex = 0;
		while (executableIndex < words.length && (isAssignment(words[executableIndex]!) || WRAPPERS[words[executableIndex]!.toLowerCase()])) executableIndex += 1;
		const executable = words[executableIndex];
		if (!executable) continue;
		const name = executable.slice(executable.lastIndexOf("/") + 1).toLowerCase();
		const args = words.slice(executableIndex + 1).map(word => word.toLowerCase());
		if (args.includes("--watch") || args.includes("--watchall") || args.includes("-w")) continue;
		if (FINITE_SERVICE_RUNNERS[name] === true) return true;
		if (name === "bun" && (args[0] === "test" || args[0] === "run" && FINITE_SERVICE_VERBS[args[1] ?? ""] === true)) return true;
		if ((name === "npm" || name === "pnpm" || name === "yarn") &&
			(args[0] === "test" || args[0] === "run" && FINITE_SERVICE_VERBS[args[1] ?? ""] === true)) return true;
		if ((name === "cargo" || name === "go" || name === "make") && FINITE_SERVICE_VERBS[args[0] ?? ""] === true) return true;
	}
	return false;
}

function hasServiceReadiness(ready: unknown): boolean {
	const log = field(ready, "log");
	const port = field(ready, "port");
	return typeof log === "string" && log.trim().length > 0
		|| typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

/** Server-side attribution for a refused Bash admission. `job` is the native
tool-call id; `owner` is the session env identity (BR_ACTOR/BR_AGENT_NAME/
AGENT_NAME), never a tool-input claim, so another agent cannot spoof it. */
export interface BashAdmissionAttribution {
	job: string | null;
	owner: string | null;
}

/** Owning-session cancellation route named in every deadline refusal. The
guard itself issues no kill: only the owning OMP session may end its job
through native async-job control (observed asyncState cancelled); a peer
session must never kill or spoof it. */
const ADMISSION_CANCEL_ROUTE =
	"cancel only from the owning OMP session through its native async-job control; the guard performs no kill and no other session may end this job";

function bashAdmissionRefusal(code: string, command: string, detail: string, next: string, attribution: BashAdmissionAttribution, deadline: number | "unknown" | null): FlywheelToolCallResult {
	const executable = shellCommands(command)[0]?.[0]?.split("/").at(-1) ?? "unknown";
	const digest = createHash("sha256").update(command).digest("hex");
	return {
		block: true,
		reason: JSON.stringify({
			guard: "kit-flywheel-guard",
			code,
			job: attribution.job,
			owner: attribution.owner,
			command: { executable, sha256: digest },
			deadline,
			detail,
			next,
			cancel: ADMISSION_CANCEL_ROUTE,
		}),
	};
}

/** Session owner for deadline diagnostics: first present server-side env
identity; tool input never names the owner. */
export function admissionOwner(env: Record<string, string | undefined>): string | null {
	for (const name of IDENTITY_ENV) {
		const value = env[name]?.trim();
		if (value) return value;
	}
	return null;
}

/** Operator roster membership for the native child policy. */
function rosterRoles(parsed: unknown): { sessions: Record<string, unknown>; chiefs: string[] } {
	const rows = field(parsed, "sessions");
	if (rows === null || typeof rows !== "object" || Array.isArray(rows)) throw new Error("sessions is not an object");
	const chiefRow = field(parsed, "chiefs");
	const peers = field(chiefRow, "peers");
	return { sessions: rows as Record<string, unknown>,
		chiefs: [field(chiefRow, "lead"), ...(Array.isArray(peers) ? peers : [])].filter((name): name is string => typeof name === "string") };
}

function orchestrationSeat(name: string, sessions: Record<string, unknown>, chiefs: readonly string[]): boolean {
	if (chiefs.some(chief => chief.toLowerCase() === name.toLowerCase())) return true;
	return Object.values(sessions).some(session => {
		const seats = field(session, "seats");
		if (seats === null || typeof seats !== "object" || Array.isArray(seats)) return false;
		const seat = Object.entries(seats).find(([seatName]) => seatName.toLowerCase() === name.toLowerCase())?.[1];
		return field(seat, "role") === "director";
	});
}


/** CHIEFNOASK1 (ompkit-dtbokv, J-2026-12-18-18): the chief seat cannot block its
 * own pane on Joshua with the blocking `ask` tool (it froze the chief ~9 h on
 * 2026-12-13 and ~7.5 h on 2026-12-18). A skill line did not prevent the second
 * freeze, so the guard refuses in code (AGENTS.md rule 9). GRILLREADY1 lets a
 * recorded per-session marker allow the ask again; other seats always pass. */
export const CHIEF_NO_BLOCKING_ASK = "CHIEF_NO_BLOCKING_ASK";

export function checkChiefAsk(event: FlywheelToolCallEvent, owner: string | null, chiefs: readonly string[] | null, grillReady = false): FlywheelToolCallResult | undefined {
	if (typeof event.toolName !== "string" || event.toolName.toLowerCase() !== "ask") return undefined;
	if (grillReady) return undefined;
	if (owner === null || chiefs === null) return undefined;
	const isChief = chiefs.some(chief => chief.toLowerCase() === owner.toLowerCase());
	if (!isChief) return undefined;
	return {
		block: true,
		reason: `kit-flywheel-guard ${CHIEF_NO_BLOCKING_ASK}: ${owner} may not call the blocking ask tool (J-2026-12-18-18). `
			+ "Create a decisions task with the effect, recommendation, default and deadline, "
			+ "write the question in the chat reply, and keep ticking. Nothing was asked.",
	};
}

/** DEADLINEAUTO1 (ompkit-1ra0d.177): the kit's chosen policy default a `timeout: 0`
bash call is patched to. OMP's own default for finite Bash commands is 300 seconds;
the kit admits the call at 3600 seconds instead of refusing. */
export const FINITE_JOB_DEFAULT_TIMEOUT_S = 3600;

 /** Refuse finite Bash work that explicitly disables the OMP deadline. `owner`
 is the server-side session identity; the native tool-call id attributes the
 job. Tool input never supplies either, so a peer cannot spoof ownership. */
export function checkBashAdmission(event: FlywheelToolCallEvent, owner: string | null = null): FlywheelToolCallResult | undefined {
	if (event.toolName !== "bash") return undefined;
	const command = field(event.input, "command");
	if (typeof command !== "string" || command.trim().length === 0) return undefined;
	const attribution: BashAdmissionAttribution = {
		job: typeof event.toolCallId === "string" ? event.toolCallId : null,
		owner,
	};
	const name = field(event.input, "name");
	const service = typeof name === "string" && name.trim().length > 0;
	const async = field(event.input, "async") === true;
	const timeout = field(event.input, "timeout");
	const givenDeadline = typeof timeout === "number" ? timeout : timeout === undefined ? null : "unknown" as const;
	if (service) {
		// GUARDNAME1 (ompkit-4w68n): `name` alone makes a call a long-lived service. A finite command that carries it
		// (codex seats label calls with it) needs `name` dropped, not readiness added (CopperTrout, 2026-10-22).
		const finiteFirst = "this call sets name, which runs it as a long-lived service; for finite work drop name";
		if (async || timeout !== undefined) return bashAdmissionRefusal(
			"SERVICE_MODE_CONFLICT", command, "named services use readiness and lifecycle, not finite async or timeout fields",
			`${finiteFirst} (then async and timeout are allowed); for a real service remove async and timeout and provide a readiness condition`,
			attribution, givenDeadline,
		);
		if (serviceCommandIsFinite(command)) return bashAdmissionRefusal(
			"FINITE_SUITE_AS_SERVICE", command, "a recognized finite build, test, or validation command cannot use unbounded service mode",
			"run finite work with its native positive deadline; reserve named services for long-lived commands",
			attribution, null,
		);
		if (!hasServiceReadiness(field(event.input, "ready"))) return bashAdmissionRefusal(
			"SERVICE_READINESS_REQUIRED", command, "a named service needs a log or port readiness condition and native lifecycle",
			`${finiteFirst}; for a real service provide ready.log or a valid ready.port`,
			attribution, null,
		);
		return undefined;
	}
	if (timeout === undefined) return undefined; // OMP 18.11.1 defaults finite Bash commands to 300 seconds.
	if (typeof timeout !== "number" || !Number.isFinite(timeout)) return bashAdmissionRefusal(
		"FINITE_JOB_DEADLINE_UNKNOWN", command, "the effective finite-command deadline cannot be determined",
		"pass a positive numeric timeout or omit it to use OMP's bounded default",
		attribution, "unknown",
	);
	if (timeout === 0) {
		const raw = event.input;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bashAdmissionRefusal(
			"FINITE_JOB_DEADLINE_UNKNOWN", command, "a timeout-zero call with no patchable input object cannot be bounded",
			"pass the timeout in a normal tool input object or omit it to use OMP's bounded default",
			attribution, "unknown",
		);
		return { input: { ...(raw as Record<string, unknown>), timeout: FINITE_JOB_DEFAULT_TIMEOUT_S }, additionalContext: `kit-flywheel-guard DEADLINEAUTO1: timeout 0 disables the finite-command deadline, so the input was patched to the kit default of ${FINITE_JOB_DEFAULT_TIMEOUT_S} s and the call was admitted; for a real long-lived job use named service mode (a name with ready.log or a ready.port) instead of timeout 0.` };
	}
	return undefined;
}

export const TRACKER_DB_UNEXPANDED = "TRACKER_DB_UNEXPANDED";

/**
 * DBLITERAL2 (ompkit-nxlx1): every check below that reads the tracker before a br mutation runs its own
 * `br show --db <value>` with the --db word exactly as written. For `D=...; br ... --db $D` that word is the literal
 * `$D`, so the guard's own br created an empty database named `$D` in the cwd: the writer of all four `$DB*` and
 * `$D*` recurrences in omp-kit (2026-10-31 to 11-02). A --db holding a shell expansion is refused here, before any
 * tracker read, so the guard never runs br with it.
 */
export function checkTrackerDbLiteral(event: FlywheelToolCallEvent): FlywheelToolCallResult | undefined {
	if (event.toolName !== "bash") return undefined;
	const command = field(event.input, "command");
	if (typeof command !== "string") return undefined;
	for (const words of shellCommands(command)) {
		const parsed = simpleExecutable(words);
		if (parsed === null || (parsed.exe !== "br" && parsed.exe !== "bd")) continue;
		for (let i = 0; i < parsed.rest.length; i += 1) {
			const word = parsed.rest[i]!;
			// The shell splitter drops a command-substitution word, so `--db` followed by nothing is an expansion too.
			const dropped = word === "--db" && parsed.rest[i + 1] === undefined;
			const value = word === "--db" ? (parsed.rest[i + 1] ?? "<expansion>") : word.startsWith("--db=") ? word.slice("--db=".length) : undefined;
			if (value !== undefined && (dropped || value.includes("$") || value.includes("`"))) {
				return { block: true, reason: `kit-flywheel-guard ${TRACKER_DB_UNEXPANDED}: \`${parsed.exe} --db ${value}\` names the tracker with a shell expansion the guard cannot read; ` +
					"its tracker checks would run br on that literal text and create a database of that name. Pass the literal path " +
					"(for example --db /abs/path/.beads/beads.db). Nothing was changed." };
			}
		}
	}
	return undefined;
}

export interface TrackerMutationDeps {
	exec: FlywheelExec;
	env: Record<string, string | undefined>;
	home: string;
	sessionCwd: string;
	/** STALEDEF1: holder liveness read at the act; absent means a third-party reclaim is never proven safe. */
	holderLiveness?: (holder: string, nowMs: number) => Promise<HolderVerdict>;
	/** SCRATCHSIBLING1: the omp session of the agent whose tool call this is (a background agent's own), for SCRATCH_OWED. */
	callerSession?: string;
	nativeContext?: NativeContext;
}

/** Production liveness: the same seat, Agent Mail and reservation sources `drain stale-claims` reads. */
export function execHolderLiveness(exec: FlywheelExec, env: Record<string, string | undefined>, home: string): (holder: string, nowMs: number) => Promise<HolderVerdict> {
	return async (holder, nowMs) => {
		const sources = await readLivenessSourcesAsync({
			home, env,
			run: async argv => {
				try {
					const result = await exec(argv[0]!, argv.slice(1), { timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
					return { code: result.killed ? null : result.code, stdout: result.stdout, stderr: result.stderr ?? "" };
				} catch (error) {
					return { code: null, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
				}
			},
		}, nowMs);
		return holderVerdict(holder, sources, nowMs);
	};
}

function refuseClaim(refusal: PullRefusal): FlywheelToolCallResult {
	return { block: true, reason: JSON.stringify({ guard: "kit-flywheel-guard", code: "CLAIM_REFUSED", refusal }) };
}

function claimReleaseRemedy(holdings: readonly OwnedBeadRevision[], request: TrackerRequest): string {
	const selected = holdings.find(row => row.updatedAt !== null);
	if (!selected?.updatedAt) return "read a held bead's current revision before attempting a release";
	const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;
	// Strict rework has no edge to open. Clearing only custody leaves it available
	// for a future claim without losing the review feedback or original acceptance.
	const status = selected.status === "in_progress" ? " --status open" : "";
	const db = request.db === undefined ? "" : ` --db ${quote(request.db)}`;
	const actor = request.actor === null ? "" : ` --actor ${quote(request.actor)}`;
	return `release ${selected.id} (br update ${quote(selected.id)}${status} --assignee "" --if-unchanged ${quote(selected.updatedAt)}${db}${actor})`;
}

/** Native claim semantics are separate from non-author close identity policy. */
async function checkNativeClaim(request: TrackerRequest, deps: TrackerMutationDeps, notes: string[]): Promise<FlywheelToolCallResult | undefined> {
	const actor = (request.actor ?? deps.env.BR_ACTOR)?.trim() ?? null;
	if (actor === null || actor === "") return refuseClaim({
		class: "unsupported_native", bead: request.ids[0] ?? null, actor: "UNKNOWN native actor",
		next: "select the actual native --actor or BR_ACTOR before claiming; --agent-name is attribution only",
	});
	if (request.ids.length === 0) return refuseClaim({
		class: "unsupported_native", bead: null, actor,
		next: "name an explicit native issue id; a last-touched record is not a bound ownership claim",
	});
	if (request.force || request.assignee !== null) return refuseClaim({
		class: "unsupported_native", bead: request.ids[0] ?? null, actor: "UNKNOWN director",
		next: "use a normal atomic --claim, not a forced or manual assignment/start; route any qualified custody transfer through its owner",
	});
	const db = request.db ?? deps.env.BEADS_DB;
	const bound = db ? { ...request, db: resolve(request.cwd, db) } : request;
	const claimDeadline = Date.now() + FLYWHEEL_EXEC_TIMEOUT_MS; // CLAIMBUDGET1 (ompkit-9zdqgz.1): the bead read and the held-beads list share one measured 22 s budget.
	for (const id of request.ids) {
		const found = await readBeadStateWithWarning(deps.exec, bound, id, notes, Math.max(1, claimDeadline - Date.now()));
		if (found === null) continue; else if (!found.ok) return refuseClaim({ class: "tool_read_failure", bead: id, actor: "UNKNOWN native controller", next: `restore the native lookup for ${id} before claiming: ${found.why}` });
		// CLAIMCASE1 (ompkit-nx77d): use the same case-insensitive ownership as list and release.
		if (found.assignee !== null && found.assignee.toLowerCase() !== actor.toLowerCase()) return refuseClaim({
			class: "unsafe_custody", bead: found.id, actor: found.assignee,
			next: `${found.assignee} retains ${found.id}; read fresh native ready work instead of taking another holder's claim`,
		});
		if (found.status === "closed" || found.status === "tombstone") return refuseClaim({
			class: "unsafe_custody", bead: found.id, actor: "UNKNOWN director",
			next: `${found.id} is ${found.status}; consult the original disposition, do not reopen it to acquire work`,
		});
		if (request.operation === "claim" && found.status === "blocked") return refuseClaim({
			class: "unsafe_custody", bead: found.id, actor,
			next: `${found.id} is blocked; resolve its actual prerequisite before claiming`,
		});
		if (request.operation === "start" && found.assignee === null) return refuseClaim({
			class: "unsupported_native", bead: found.id, actor,
			next: `use br update ${found.id} --claim --actor ${actor}; a status update alone does not atomically award ownership`,
		});
	}
	if (request.operation === "claim") {
		const held = claimDeadline > Date.now() ? await readOwnedBeads(deps.exec, { ...bound, key: bound.db ?? bound.cwd }, actor, claimDeadline - Date.now()) : { ok: false as const, why: `timed out after ${FLYWHEEL_EXEC_TIMEOUT_MS} ms shared with the bead read` };
		if (!held.ok) { if (!held.why.startsWith("timed out after")) return refuseClaim({ class: "tool_read_failure", bead: request.ids[0] ?? null, actor, next: `the guard could not list active claims for ${actor}; restore the native lookup before claiming another bead` }); notes.push(`kit-flywheel-guard ${TRACKER_READ_TIMEOUT}: ${actor} active claims list failed (${held.why}); proceeding with a warning.`); }
		// WIPLIMIT1 (ompkit-5kon1): refuse only the (limit+1)th distinct holding; rework counts toward the limit.
		const others = (held.ok ? held.rows : []).filter(row => !request.ids.some(wanted => wanted.toLowerCase() === row.id.toLowerCase()));
		const limit = await wipLimitForTracker(bound.db ?? bound.cwd, deps.env);
		if (others.length >= limit) return refuseClaim({ class: "unsafe_custody", bead: request.ids[0] ?? null, actor,
			next: `${actor} already holds ${others.length} active bead(s) (limit ${limit}): ${others.slice(0, 8).map(row => row.id).join(", ")}; ${claimReleaseRemedy(others, bound)} or land held work before claiming another implementation` });
	}
	return undefined;
}

export const BLOCK_NOTICE = "BLOCK_NOTICE";
/** A human-gate comment must name the effect only Joshua can perform: `HUMAN-GATE: <effect>`, at least 16 characters. */
const HUMAN_GATE_COMMENT = /human-gate:\s*\S[\s\S]{14,}/i;

/** GATEDEMOTE1: blocked/orphan findings are one reversible-act notice; the act proceeds. */
function blockNotice(id: string, why: string, next: string): FlywheelToolCallResult {
	return { additionalContext: `kit-flywheel-guard ${BLOCK_NOTICE}: ${id} ${why}. ${next} The act proceeded.` };
}

type TrackerRead = { ok: true; value: unknown } | { ok: false; why: string; stdout: string; spawned: boolean };

async function execJson(exec: FlywheelExec, request: TrackerRequest, args: string[]): Promise<TrackerRead> {
	let result: FlywheelExecResult;
	try {
		result = await exec(request.bin, [...readOnlyBrArgs(args), ...(request.db ? ["--db", request.db] : [])], { cwd: request.cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
	} catch (error) {
		return { ok: false, why: `\`${request.bin} ${args.join(" ")}\` could not run (${error instanceof Error ? error.message : String(error)})`, stdout: "", spawned: false };
	}
	if (result.code !== 0 || result.killed) return { ok: false, why: `\`${request.bin} ${args.join(" ")}\` exited ${result.killed ? "after timeout" : result.code}`, stdout: result.stdout, spawned: true };
	try {
		return { ok: true, value: JSON.parse(result.stdout) };
	} catch {
		return { ok: false, why: `\`${request.bin} ${args.join(" ")}\` returned unparseable output`, stdout: result.stdout, spawned: true };
	}
}

/**
 * BLOCKEDADMIT1 AC5 (stock-runner parity, J-2026-10-17-16): with no br binary on the seat, or outside a
 * fleet-protocol tracker (br 0.7.4 NOT_INITIALIZED), the block check stands down and the seat sees the
 * tool's own error. A live tracker that cannot answer (timeout, unparseable output, or a bead missing
 * from it) is noted, not refused: the update proceeds.
 */
function trackerIsStock(result: Extract<TrackerRead, { ok: false }>): boolean {
	if (!result.spawned) return true;
	try {
		return field(field(JSON.parse(result.stdout), "error"), "code") === "NOT_INITIALIZED";
	} catch {
		return false;
	}
}

/**
 * BLOCKEDADMIT1: status=blocked wants an open blocks edge to a bead that is not closed, or the human-gate
 * label backed by a comment that names the effect only Joshua can perform. A wait on a role's decision is an
 * assigned bead, not a blocked one. Reads are native `show`/`dep list`; an unreadable bead is noted, not refused.
 * GATEDEMOTE1: every finding below is a BLOCK_NOTICE and the update proceeds.
 */
async function checkBlockedHasFix(request: TrackerRequest, deps: TrackerMutationDeps): Promise<FlywheelToolCallResult | undefined> {
	const notes: string[] = [];
	for (const id of request.ids) {
		const shown = await execJson(deps.exec, request, ["show", id, "--json"]);
		if (!shown.ok) {
			if (trackerIsStock(shown)) continue;
			notes.push(blockNotice(id, `cannot be checked for a blocking fix (${shown.why})`, "Restore the native lookup, then retry.").additionalContext!);
			continue;
		}
		const edges = await execJson(deps.exec, request, ["dep", "list", id, "--json"]);
		if (!edges.ok) {
			notes.push(blockNotice(id, `cannot be checked for a blocking fix (${edges.why})`, "Restore the native lookup, then retry.").additionalContext!);
			continue;
		}
		const rows: unknown[] = Array.isArray(edges.value) ? edges.value : [];
		const open = rows.some(row => field(row, "type") === "blocks" && typeof field(row, "status") === "string"
			&& field(row, "status") !== "closed" && field(row, "status") !== "tombstone");
		if (open) continue;
		const bead = Array.isArray(shown.value) ? shown.value[0] : shown.value;
		const labels = field(bead, "labels");
		const labelled = request.addLabels.includes("human-gate") || (Array.isArray(labels) && labels.includes("human-gate"));
		const comments = field(bead, "comments");
		const named = Array.isArray(comments) && comments.some(comment => {
			const text = field(comment, "text");
			return typeof text === "string" && HUMAN_GATE_COMMENT.test(text);
		});
		if (labelled && named) continue;
		if (labelled) {
			notes.push(blockNotice(id, "carries human-gate but no comment names the effect only Joshua can perform",
				"Add a comment `HUMAN-GATE: <the credential, account, payment or legal act only Joshua can do>` first.").additionalContext!);
			continue;
		}
		notes.push(blockNotice(id, "has no open blocks edge to a fix",
			`Run \`br dep add ${id} <fix bead>\` (an open bead, never an epic you are under) first, or, if only Joshua can perform the effect, add a \`HUMAN-GATE: <effect>\` comment and the human-gate label. A decision owed by a director, chief or owner is an assigned bead with the decision as its next action, not a blocked one.`).additionalContext!);
	}
	return notes.length === 0 ? undefined : { additionalContext: notes.join(" ") };
}

const MAX_DEPENDENTS_CHECKED = 20;

/**
 * BLOCKEDADMIT1 AC4: closing a bead should not strand a blocked bead whose only open blocker it was. The same command
 * should release that bead (`br update <id> --status open`) or the bead should keep another open blocks edge. Unreadable
 * dependents are skipped (the close itself was already checked); at most MAX_DEPENDENTS_CHECKED are read.
 * GATEDEMOTE1: stranding is the same reversible BLOCK_NOTICE as a missing fix edge; the close proceeds.
 */
async function checkCloseOrphansDependents(request: TrackerRequest, id: string, released: ReadonlySet<string>, deps: TrackerMutationDeps): Promise<FlywheelToolCallResult | undefined> {
	const shown = await execJson(deps.exec, request, ["show", id, "--json"]);
	if (!shown.ok) return undefined;
	const bead = Array.isArray(shown.value) ? shown.value[0] : shown.value;
	const dependents = field(bead, "dependents");
	if (!Array.isArray(dependents)) return undefined;
	const waiting = dependents
		.filter(row => field(row, "dependency_type") === "blocks" && field(row, "status") === "blocked")
		.map(row => field(row, "id"))
		.filter((dependent): dependent is string => typeof dependent === "string" && !released.has(dependent))
		.slice(0, MAX_DEPENDENTS_CHECKED);
	const orphaned: string[] = [];
	for (const dependent of waiting) {
		const edges = await execJson(deps.exec, request, ["dep", "list", dependent, "--json"]);
		if (!edges.ok || !Array.isArray(edges.value)) continue;
		const stillBlocked = edges.value.some(row => field(row, "type") === "blocks" && field(row, "depends_on_id") !== id
			&& typeof field(row, "status") === "string" && field(row, "status") !== "closed" && field(row, "status") !== "tombstone");
		if (!stillBlocked) orphaned.push(dependent);
	}
	if (orphaned.length === 0) return undefined;
	return blockNotice(id, `closing it would leave blocked ${orphaned.join(", ")} with no open blocker`,
		`Release them in the same command first (${orphaned.map(bead => `br update ${bead} --status open`).join(" && ")} && br close ${id} ...) or add another open blocks edge.`);
}

const SCRATCH_MINE_TIMEOUT_MS = 20_000;
const MAX_OWED_LISTED = 5;

/**
 * SCRATCHBIN1 census (ompkit-774u.15, Joshua scope 2026-10-20): at the caller's `in_review` or `close`, name
 * which scratch dirs it still owns unreleased. `omp-kit scratch mine --at <point>` lists only the caller's own dirs
 * (owner agent and held session, or its pid), excludes the live session dir, and logs one flag row for the false-flag
 * audit. Positive owed is a notice (GATEDEMOTE1: handing off with unbinned dirs is reversible); a missing or failing
 * omp-kit yields no note and never blocks, so a broken measuring tool cannot deadlock a seat.
 * SCRATCHSIBLING1 (ompkit-fp72.120.16.214): this runs in the seat's omp process, whose environment is not the calling
 * agent's, so the tool call's own session is handed over as `--session`: a background agent is told about its own
 * dirs only, never the lead's or a sibling's live ones. The command stays `omp-kit scratch mine`, one argv shape.
 */
export async function scratchOwedNote(exec: FlywheelExec, cwd: string, point: "review" | "close", session?: string): Promise<string | null> {
	let result: FlywheelExecResult;
	try {
		result = await exec("omp-kit", ["scratch", "mine", "--at", point, ...(session ? ["--session", session] : []), "--json"],
			{ cwd, timeout: SCRATCH_MINE_TIMEOUT_MS });
	} catch {
		return null;
	}
	if (result.code !== 0 || result.killed) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.stdout);
	} catch {
		return null;
	}
	const dirs = field(field(parsed, "data"), "dirs");
	if (!Array.isArray(dirs)) return null;
	const owed = dirs.filter(row => !(field(row, "label") === "omp" && field(row, "bin") === "throwaway")
		&& (field(row, "state") === "unreleased" || field(row, "state") === "hold-expired") && typeof field(row, "dir") === "string");
	if (owed.length === 0) return null;
	const listed = owed.slice(0, MAX_OWED_LISTED).map(row => `${String(field(row, "dir"))} (${String(field(row, "state"))}, bin ${String(field(row, "bin"))})`);
	const more = owed.length > listed.length ? ` and ${owed.length - listed.length} more` : "";
	return `kit-flywheel-guard SCRATCH_OWED: you still own ${owed.length} scratch dir(s) you have not binned: ${listed.join("; ")}${more}. `
		+ "Release each with `omp-kit scratch release DIR --bin throwaway|evidence|promote [--ref file:PATH|bead:ID]` before you hand the work off. The close/hand-off proceeded; the dirs stay yours until released.";
}

export const PARTIAL_RELEASE_REFUSED = "PARTIAL_RELEASE_REFUSED";

function refuseRelease(request: TrackerRequest, detail: string): FlywheelToolCallResult {
	return {
		block: true,
		reason: `kit-flywheel-guard ${PARTIAL_RELEASE_REFUSED}: ${detail} argv \`${request.argv.join(" ")}\`. Nothing was changed.`,
	};
}

/**
 * GATEDEMOTE1: the holder's own proven non-atomic parking shape is a reversible act, so it is a
 * RELEASE_NOTICE and the release proceeds. Unknown state (below) and third-party custody takes
 * stay PARTIAL_RELEASE_REFUSED: unknown state and write-ownership conflicts.
 */
function releaseNotice(request: TrackerRequest, detail: string): FlywheelToolCallResult {
	return {
		additionalContext: `kit-flywheel-guard ${RELEASE_NOTICE}: ${detail} argv \`${request.argv.join(" ")}\`. The release proceeded.`,
	};
}

/**
 * RELTIMEOUT1: the release read retries once at RELEASE_READ_TIMEOUT_MS, and a read that still times out
 * is named RELEASE_READ_TIMEOUT rather than being reported as an unverifiable bead. A definite answer
 * (not found, malformed record, exit code) is never retried: only a killed read is retryable.
 */
export async function readBeadStateForRelease(exec: FlywheelExec, request: Pick<TrackerRequest, "bin" | "cwd" | "db" | "operation">, id: string): Promise<BeadStateWithAuthorship> {
	let last: BeadStateWithAuthorship | undefined;
	for (let attempt = 1; attempt <= RELEASE_READ_ATTEMPTS; attempt += 1) {
		last = await readBeadState(exec, request, id, RELEASE_READ_TIMEOUT_MS);
		if (last.ok || last.timedOut !== true) return last;
	}
	const lastWhy = last !== undefined && !last.ok ? last.why : "no attempt";
	return {
		ok: false,
		why: `${RELEASE_READ_TIMEOUT}: ${id} did not answer within ${RELEASE_READ_TIMEOUT_MS} ms on each of ${RELEASE_READ_ATTEMPTS} attempts (last: ${lastWhy})`,
		timedOut: true,
	};
}

export const REVIEW_CANDIDATE_OPEN = "REVIEW_CANDIDATE_OPEN"; // REVIEWSTATE1: parking a bead with an open candidate PR back to open is refused.
/** DRAIN1: park a held claim by setting open and clearing its assignee under CAS.
 * REVIEWSTATE1: refuse parking an open candidate PR; allow already-open repairs. */
async function checkRelease(request: TrackerRequest, deps: TrackerMutationDeps): Promise<FlywheelToolCallResult | undefined> {
	if (request.ids.length === 0) return refuseRelease(request, "name an explicit bead id; a last-touched release cannot be verified as atomic.");
	const actor = (request.actor ?? deps.env.BR_ACTOR)?.trim() || null;
	for (const id of request.ids) {
		const found = await readBeadStateForRelease(deps.exec, request, id);
		if (!found.ok) return refuseRelease(request, `cannot verify ${id} before parking: ${found.why}.`);
		const candidate = found.status === "open" || found.status === "closed" || found.comments === undefined ? null : parseOpenCandidatePr(found.comments);
		if (candidate !== null) return { block: true, reason: `kit-flywheel-guard ${REVIEW_CANDIDATE_OPEN}: ${found.id} has open candidate pull request #${candidate.number}${candidate.url === null ? "" : ` (${candidate.url})`}; parking it back to open would re-offer finished work for a rebuild. Review and land the pull request, or close it and record \`br comments add ${found.id} "${CANDIDATE_PR_CLOSED_MARK} #${candidate.number}"\`. Nothing was changed.` };
		const live = (found.status === "in_progress" || found.status === "rework") && found.assignee !== null;
		if (!live) continue;
		const before = `${found.id} is ${found.status}/${found.assignee} at revision ${found.updatedAt ?? "unknown"}`;
		if (actor === null || actor.toLowerCase() !== found.assignee.toLowerCase()) {
			const blocker = await deadHolderReclaimBlocker(request, found.assignee, found.updatedAt, deps);
			if (blocker === null) continue;
			return refuseRelease(request, `${before}: only the holder parks a live claim; a third-party half-park is refused, route the transfer through ${found.assignee}. A third-party reclaim passes only for a dead holder: ${blocker}`);
		}
		if (request.assignee !== "") return releaseNotice(request, `${before}: parking should clear the assignee atomically (--assignee ""); omitting it preserves a stale owner on an open bead.`);
		if (request.ifUnchanged === null) return releaseNotice(request, `${before}: parking should name the seen revision (--if-unchanged ${found.updatedAt ?? "<updated_at>"}); an unguarded write can discard the other writer's revision.`);
	}
	return undefined;
}

/**
 * Reclaim an orphan in one revision-guarded write. A recent tracker touch is not
 * live-holder evidence: the current seat, mail activity and reservation sources
 * decide. Missing or unreadable liveness never authorizes third-party custody.
 */
async function deadHolderReclaimBlocker(request: TrackerRequest, holder: string, updatedAt: string | null, deps: TrackerMutationDeps): Promise<string | null> {
	if (request.assignee !== "") return 'the reclaim must clear the assignee (--assignee "").';
	if (request.ifUnchanged === null) return `the reclaim must name the seen revision (--if-unchanged ${updatedAt ?? "<updated_at>"}).`;
	if (request.transitionComment === null || request.transitionComment.trim() === "") return "the reclaim must record why in the same write (--transition-comment).";
	const nowMs = Date.now();
	if (deps.holderLiveness === undefined) return `${holder}'s liveness was not checked.`;
	let verdict: HolderVerdict;
	try { verdict = await deps.holderLiveness(holder, nowMs); }
	catch (error) { return `${holder}'s liveness could not be read (${error instanceof Error ? error.message : String(error)}).`; }
	if (verdict.liveness === "DEAD") return null;
	return `${holder} is ${verdict.liveness} (${verdict.evidence.join("; ")}).`;
}

/** DRAIN1 (ompkit-kdbz.1.1 AC2): clearing custody alone strands in_progress work (ompkit-fp72.95).
 * GATEDEMOTE1 warns the holder, but refuses third-party or unverifiable custody writes.
 * A guarded rework release preserves its claimable status; ownerless repairs also pass. */
async function checkCustody(request: TrackerRequest, deps: TrackerMutationDeps): Promise<FlywheelToolCallResult | undefined> {
	if (request.ids.length === 0) return refuseRelease(request, "name an explicit bead id; an id-less custody write cannot be verified as atomic.");
	const actor = (request.actor ?? deps.env.BR_ACTOR)?.trim() || null;
	for (const id of request.ids) {
		const found = await readBeadState(deps.exec, request, id);
		if (!found.ok) return refuseRelease(request, `cannot verify ${id} before the custody write: ${found.why}.`);
		const live = (found.status === "in_progress" || found.status === "rework") && found.assignee !== null;
		if (!live) continue;
		const before = `${found.id} is ${found.status}/${found.assignee} at revision ${found.updatedAt ?? "unknown"}`;
		if (actor === null || actor.toLowerCase() !== found.assignee.toLowerCase()) {
			return refuseRelease(request, `${before}: only the holder changes custody of a live claim; a third-party custody write is refused, route the transfer through ${found.assignee}.`);
		}
		if (request.assignee === "") {
			if (found.status === "rework" && request.status === null) {
				if (request.ifUnchanged !== null) continue;
				return releaseNotice(request, `${before}: releasing rework should name the seen revision (--if-unchanged ${found.updatedAt ?? "<updated_at>"}) and keep the rework status.`);
			}
			return releaseNotice(request, `${before}: clearing the assignee without parking the status leaves an ownerless ${found.status} bead; park atomically (br update ${found.id} --status open --assignee "" --if-unchanged ${found.updatedAt ?? "<updated_at>"}) instead.`);
		}
		return releaseNotice(request, `${before}: reassigning a live claim outside claim/park splits custody from the one-active check; the holder parks atomically (br update ${found.id} --status open --assignee "" --if-unchanged ${found.updatedAt ?? "<updated_at>"}) and the next worker claims with --claim instead.`);
	}
	return undefined;
}

// --- CC4b guard receipts (bead ompkit-fp72.120.16.7.2) ---------------------------
//
// A non-author `br close`/`bd close` (or `update --status closed`) that the guard
// allows is proven at the write boundary with a bead.status receipt
// (observation 'receipt') from the `closeguard` producer: from_status is the
// pre-close status the guard already read, actor/verifier is the caller (a
// non-author closer is the verifier, Q20), evidence holds ev_ ids parsed from
// --reason. A planted self-close refused under SELF_CLOSE_REFUSED is recorded
// as action.result outcome=refused instead; no receipt with to_status closed
// is ever emitted for it. Spool failure never blocks the close; an inert
// spool (no fleet state) stays silent and raises U-coverage downstream.
export const CLOSEGUARD_PRODUCER = "closeguard";
export const SPOOL_WRITE_FAILED = "CC_SPOOL_WRITE_FAILED";

/** Evidence ids (`ev_` + alphanumerics, e.g. ev_d2d42c18) cited in a close --reason. */
export function parseEvidenceIds(reason: string | null | undefined): string[] {
	if (typeof reason !== "string" || reason === "") return [];
	return [...new Set(reason.match(/\bev_[A-Za-z0-9]+\b/g) ?? [])];
}

/**
 * Caller identity for a receipt: explicit --actor/BR_ACTOR first, then
 * command-line attribution, env, and Agent Mail pane identity. Null when the
 * caller is unresolved (the receipt carries actor/verifier null and the
 * ingester raises U-source; closes made outside omp stay U-source too).
 */
export function resolveCloseActor(request: Pick<TrackerRequest, "actor" | "identities">,
	envIdentities: readonly string[], pane: readonly string[]): string | null {
	for (const candidate of [request.actor, request.identities[0], envIdentities[0], pane[0]]) {
		if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
	}
	return null;
}

/** One attempted close observed at tool_call time, with pre-close state. */
export interface CloseAttempt {
	id: string;
	fromStatus: string | null;
	assignee: string | null;
	actor: string | null;
	evidence: string[];
	bin: string;
	db?: string;
	cwd: string;
	reason: string | null;
}

async function gitToplevel(exec: FlywheelExec, cwd: string): Promise<string | null> {
	try {
		const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
		if (result.code !== 0 || result.killed) return null;
		const top = result.stdout.trim();
		return top === "" ? null : top;
	} catch {
		return null;
	}
}

export interface CloseGuardEmit {
	exec: FlywheelExec;
	notify?: (message: string, kind?: string) => void;
	clock?: () => number;
}

function closeguardSpool() {
	try {
		return ccSpool(CLOSEGUARD_PRODUCER);
	} catch {
		return null;
	}
}

/**
 * Emit one bead.status receipt per allowed close. Never throws and never
 * blocks: an inert spool returns 0 silently, a failed append notifies
 * CC_SPOOL_WRITE_FAILED. Position keys the receipt to its tool call and bead
 * (`<repo>:<id>:<toolCallId>:closed`): the bead text's `position=toolCallId`
 * alone would collide when one call closes several beads (the envelope id
 * hashes producer/position/type only), so the bead id joins the key.
 */
/**
 * The CC envelope bead grammar (omp-kit scripts/cc/cclib.py CODE_CHARS, 1..64 chars). A close
 * token outside it (an unexpanded `$b`, a reason sentence parsed as an id) is not a bead id:
 * putting it in ctx.bead dead-letters the whole record (CLOSEGUARDBEAD1, ompkit-5vi6p).
 */
export const CC_BEAD_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export async function emitCloseReceipts(env: CloseGuardEmit, attempts: readonly CloseAttempt[],
	toolCallId: string): Promise<{ emitted: number; failed: number }> {
	const spool = closeguardSpool();
	if (spool === null) return { emitted: 0, failed: 0 };
	const now = (env.clock ?? Date.now)();
	const repos = new Map<string, string | null>();
	const built: Array<Record<string, unknown>> = [];
	for (const attempt of attempts) {
		if (attempt.fromStatus === null) continue;
		let repo = repos.get(attempt.cwd);
		if (repo === undefined) {
			repo = await gitToplevel(env.exec, attempt.cwd);
			repos.set(attempt.cwd, repo);
		}
		if (repo === null) {
			env.notify?.(`kit-flywheel-guard: receipt skipped for ${attempt.id}: repo unresolved (not a git checkout); the close stands without a receipt.`, "warning");
			continue;
		}
		if (!CC_BEAD_RE.test(attempt.id)) {
			env.notify?.(`kit-flywheel-guard: receipt skipped: ${JSON.stringify(attempt.id.slice(0, 80))} is not a bead id; the close stands without a receipt.`, "warning");
			continue;
		}
		try {
			built.push(spool.envelope("bead.status", {
				from_status: attempt.fromStatus,
				to_status: "closed",
				assignee: attempt.assignee,
				actor: attempt.actor,
				verifier: attempt.actor,
				evidence: attempt.evidence.length > 0 ? attempt.evidence : null,
				observation: "receipt",
			}, {
				key: `${repo}:${attempt.id}:${toolCallId}:closed`,
				timeMs: now,
				ctx: { repo, bead: attempt.id },
			}));
		} catch (error) {
			env.notify?.(`kit-flywheel-guard ${SPOOL_WRITE_FAILED}: receipt for ${attempt.id} could not be built (${error instanceof Error ? error.message : String(error)}); the close stands.`, "warning");
		}
	}
	if (built.length === 0) return { emitted: 0, failed: 0 };
	const written = spool.append(built);
	if (written < built.length) {
		env.notify?.(`kit-flywheel-guard ${SPOOL_WRITE_FAILED}: spool append wrote ${written}/${built.length} closeguard receipt(s); the close stands.`, "warning");
	}
	return { emitted: written, failed: built.length - written };
}

/**
 * Record each refused self-close as action.result outcome=refused (code
 * SELF_CLOSE_REFUSED) with the bead and caller in ctx. Never throws.
 */
export async function emitRefusedCloseRecords(env: CloseGuardEmit, attempts: readonly CloseAttempt[],
	toolCallId: string, durationMs: number): Promise<number> {
	const spool = closeguardSpool();
	if (spool === null || attempts.length === 0) return 0;
	const now = (env.clock ?? Date.now)();
	const repos = new Map<string, string | null>();
	const built: Array<Record<string, unknown>> = [];
	for (const attempt of attempts) {
		let repo = repos.get(attempt.cwd);
		if (repo === undefined) {
			repo = await gitToplevel(env.exec, attempt.cwd);
			repos.set(attempt.cwd, repo);
		}
		try {
			built.push(spool.envelope("action.result", {
				action_id: (`refused-${toolCallId}-${attempt.id}`.replace(/[^A-Za-z0-9_.-]/g, "-").replace(/^\.+/, "").slice(0, 64) || "unknown"),
				outcome: "refused",
				code: SELF_CLOSE_REFUSED,
				duration_ms: Math.max(0, Math.floor(durationMs)),
			}, {
				key: `${attempt.id}:${toolCallId}:refused`,
				timeMs: now,
				ctx: { ...(repo === null ? {} : { repo }), ...(CC_BEAD_RE.test(attempt.id) ? { bead: attempt.id } : {}), ...(attempt.actor === null ? {} : { agent: attempt.actor }) },
			}));
		} catch (error) {
			env.notify?.(`kit-flywheel-guard ${SPOOL_WRITE_FAILED}: refused-close record for ${attempt.id} could not be built (${error instanceof Error ? error.message : String(error)}).`, "warning");
		}
	}
	if (built.length === 0) return 0;
	const written = spool.append(built);
	if (written < built.length) {
		env.notify?.(`kit-flywheel-guard ${SPOOL_WRITE_FAILED}: spool append wrote ${written}/${built.length} refused-close record(s).`, "warning");
	}
	return written;
}

export const BEAD_LINT_REFUSED = "BEAD_LINT_REFUSED";
export const BEAD_LINT_UNVERIFIED = "BEAD_LINT_UNVERIFIED";
export const BEAD_LINT_UNEVALUABLE = "BEAD_LINT_UNEVALUABLE";
/** The loaded release's scripts/: this module ships at <release>/extensions/, the lint at <release>/scripts/. */
export const BEAD_LINT_SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
/** One lint run reads the whole tracker once (0.3 s measured on a 3k-bead tracker); the ceiling only bounds a hung read. */
export const BEAD_LINT_TIMEOUT_MS = 20_000;
/** Gated br verbs: the shipped helper and its env prefix (`<prefix>_REAL/_PROJECT/_DB`). */
const BEAD_LINT_GATES: Record<string, { script: string; env: string }> = {
	create: { script: "br-create-lint.py", env: "BR_CREATE" },
	update: { script: "br-update-lint.py", env: "BR_UPDATE" },
};
const BEAD_LINT_HINT = "Fix the named checks: the description carries `WHAT:` and `WHY:` lines (a bug also needs `## Steps to Reproduce`, an epic `## Success Criteria`); "
	+ "acceptance is `- [ ]` boxes omp-kit verify can replay, with at least one planted negative (plant/refuse/reject/mutant); at least one label. "
	+ "Each box: one scope letter, one phase (build, landed, live or after), then the backticked replay command verify runs in an exact export, "
	+ "immediately followed by -> and the expected outcome (rc N, N pass 0 fail, prints <text> or contains <text>); quote an obligation's own commands with single quotes. "
	+ "Template: write a file whose text has a `WHAT: <the change>` line and a `WHY: <the measured reason>` line, then "
	+ "br create \"<title>\" -t task -l <label> --description-file <that file> "
	+ "--acceptance \"$(cat <<'EOF'\n- [ ] [a] [build] <positive behavior>; planted negative: <bad input> is refused. `<replay command>` -> 0 fail\nEOF\n)\" "
	+ "(a quoted heredoc keeps the backticks intact through the shell).";

export interface BeadLintDeps {
	exec: FlywheelExec;
	home: string;
	sessionCwd: string;
	/** Directory holding br-create-lint.py / br-update-lint.py; defaults to the loaded release's scripts/. */
	scriptsDir?: string;
}

/** The `--db` a br argv selects, or null for br's own discovery. */
function brDbArg(args: string[], home: string): string | null {
	for (let index = 0; index < args.length; index += 1) {
		const word = args[index]!;
		if (word === "--db" && index + 1 < args.length) return expandHome(args[index + 1]!, home);
		if (word.startsWith("--db=")) return expandHome(word.slice("--db=".length), home);
	}
	return null;
}

/** br-update-lint.py's content flags; matching a superset only spawns the helper, which decides. */
const BEAD_LINT_UPDATE_FLAGS: Record<string, true> = {
	"--title": true, "-d": true, "--description": true, "--body": true, "--description-file": true,
	"--acceptance-criteria": true, "--acceptance": true, "--add-acceptance": true, "--set-labels": true,
	"--add-label": true, "--remove-label": true, "-t": true, "--type": true,
};
// Status decides whether an edit is authoring or a lifecycle mutation; lint only literal values.
const BEAD_LINT_UPDATE_INPUTS: Record<string, true> = { ...BEAD_LINT_UPDATE_FLAGS, "--status": true, "-s": true, "--actor": true };

/** Flags whose values `br create` lint reads: the update content flags plus labels and dependency edges. */
const BEAD_LINT_CREATE_FLAGS: Record<string, true> = { ...BEAD_LINT_UPDATE_FLAGS, "-l": true, "--labels": true, "--deps": true, "--parent": true, "--acceptance-file": true };

/** True when bash would rewrite `text` at run time: a backtick, or `$` opening a parameter, `${`, `$(`, `$'` or `$"`. */
function shellExpands(text: string): boolean {
	for (let at = 0; at < text.length; at += 1) {
		if (shellExpansionStarts(text, at)) return true;
	}
	return false;
}

const HEREDOC_OPENER = "$(cat <<";

/**
 * The literal text bash passes for one tokenized word: the word itself when
 * nothing in it expands, the body of a `$(cat <<'EOF' ... EOF)` substitution
 * (any delimiter; an unquoted delimiter only when the body has no `$`, backtick
 * or backslash), else null: the guard cannot know the value before it runs.
 */
function staticShellValue(word: string, expansionSeen = false): string | null {
	if (!word.startsWith(HEREDOC_OPENER) || !word.endsWith(")")) return expansionSeen || shellExpands(word) ? null : word;
	const text = word.slice(HEREDOC_OPENER.length, -1);
	const firstBreak = text.indexOf("\n");
	if (firstBreak < 0) return null;
	const head = text.slice(0, firstBreak).trim();
	const quoted = head.length >= 2 && (head[0] === "'" || head[0] === "\"") && head.at(-1) === head[0];
	const delimiter = quoted ? head.slice(1, -1) : head;
	if (delimiter === "") return null;
	for (let at = 0; at < delimiter.length; at += 1) {
		const code = delimiter.charCodeAt(at);
		if (!((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95)) return null;
	}
	const lines = text.slice(firstBreak + 1).split("\n");
	while (lines.length > 0 && lines.at(-1) === "") lines.pop();
	if (lines.at(-1) !== delimiter || lines.indexOf(delimiter) !== lines.length - 1) return null;
	let body = lines.slice(0, -1).join("\n");
	while (body.endsWith("\n")) body = body.slice(0, -1);
	if (!quoted && (shellExpands(body) || body.includes("\\"))) return null;
	return body;
}

/** `args` with every lint-read flag value replaced by the literal bash would pass, or the first value the guard cannot evaluate. */
function staticLintArgs(args: string[], lintFlags: Record<string, true>, expansionFlags: boolean[]): { args: string[] } | { problem: string } {
	const out = [...args];
	for (let index = 0; index < out.length; index += 1) {
		const word = out[index]!;
		if (!word.startsWith("-") || word === "-") continue;
		const eq = word.indexOf("=");
		const name = eq > 0 ? word.slice(0, eq) : word;
		const short = !word.startsWith("--") && eq < 0 && word.length > 2 ? word.slice(0, 2) : null;
		if (lintFlags[name] !== true && (short === null || lintFlags[short] !== true)) {
			if (eq < 0 && BR_VALUE_FLAGS[name] === true) index += 1;
			continue;
		}
		const [at, prefix, value] = eq > 0 ? [index, `${name}=`, word.slice(eq + 1)]
			: short !== null && lintFlags[name] !== true ? [index, short, word.slice(2)]
				: [index + 1, "", out[index + 1]];
		if (value === undefined) return { problem: `passes ${name} with no value (a backtick substitution ends the word)` };
		const literal = expansionFlags[at] === true ? staticShellValue(value, true) : value;
		if (literal === null) return { problem: `passes ${short ?? name} a value the shell expands at run time ($VAR, $(...), backticks, $'...')` };
		if (name === "--description-file" && literal === "-") return { problem: "reads --description-file from stdin" };
		out[at] = prefix + literal;
		index = at;
	}
	return { args: out };
}

/**
 * The argv br-update-lint.py gets: positionals first, so its argparse binds
 * `update <id>` wherever global flags sit (`br --actor A update ...`); `--db`
 * travels via env. Null when neither content nor a review move needs lint; a bare claim or
 * activation is the native custody gate's to judge.
 */
function updateLintArgv(args: string[]): string[] | null {
	const positional: string[] = [];
	const flags: string[] = [];
	let content = false;
	for (let index = 0; index < args.length; index += 1) {
		const word = args[index]!;
		if (!word.startsWith("-") || word === "-") {
			positional.push(word);
			continue;
		}
		const eq = word.indexOf("=");
		const name = eq > 0 ? word.slice(0, eq) : word;
		const value = eq > 0 ? word.slice(eq + 1) : BR_VALUE_FLAGS[name] === true ? args[++index] : undefined;
		if (BEAD_LINT_UPDATE_FLAGS[name] === true || (!word.startsWith("--") && BEAD_LINT_UPDATE_FLAGS[word.slice(0, 2)] === true)) content = true;
		const status = name === "--status" || name === "-s" ? value
			: word.startsWith("-s") && !word.startsWith("--") ? word.slice(2) : undefined;
		if (status === "in_review") content = true;
		if (name === "--db") continue;
		flags.push(word);
		if (eq < 0 && value !== undefined) flags.push(value);
	}
	return content ? [...positional, ...flags] : null;
}


/**
 * LINTEVERY1 (ompkit-nskhp): a bash call running `br create` or `br update`
 * is evaluated by the release-shipped bead-lint helper before it runs, in
 * every session that loads this extension (no PATH shim needed). Exit 4
 * refuses naming the failing checks; any other outcome (helper missing,
 * python missing, tracker unreadable, timeout) warns BEAD_LINT_UNVERIFIED
 * and allows, the helpers' own fail-open contract. A lint-read value the shell
 * would rewrite at run time ($VAR, $(...), backticks) cannot be linted before
 * it runs and is refused BEAD_LINT_UNEVALUABLE, so expansion is no bypass;
 * `$(cat <<'EOF' ... EOF)` bodies are read literally.
 */
export async function checkBeadLint(event: FlywheelToolCallEvent, deps: BeadLintDeps): Promise<FlywheelToolCallResult | undefined> {
	if (event.toolName !== "bash") return undefined;
	const command = field(event.input, "command");
	if (typeof command !== "string") return undefined;
	const cwd = field(event.input, "cwd");
	const callCwd = typeof cwd === "string" && cwd.trim()
		? resolve(deps.sessionCwd, expandHome(cwd.trim(), deps.home))
		: deps.sessionCwd;
	const scriptsDir = deps.scriptsDir ?? BEAD_LINT_SCRIPTS_DIR;
	const warnings: string[] = [];
	const advisories: string[] = [];
	for (const line of brCommandLines(command, callCwd, deps.home, 0, true)) {
		if (basename(line.argv[0]!) !== "br") continue;
		const args = line.argv.slice(1);
		if (args.some(word => word === "--help" || word === "-h")) continue;
		const verb = firstVerb(args, BR_VALUE_FLAGS);
		const gate = verb === null ? undefined : BEAD_LINT_GATES[verb];
		if (gate === undefined) continue;
		const statics = staticLintArgs(args, verb === "update" ? BEAD_LINT_UPDATE_INPUTS : BEAD_LINT_CREATE_FLAGS, line.expansionFlags?.slice(1) ?? []);
		if ("problem" in statics) {
			return {
				block: true,
				reason: `kit-flywheel-guard ${BEAD_LINT_UNEVALUABLE}: \`br ${verb}\` ${statics.problem}, so bead-lint cannot read it before the command runs. `
					+ "Use a single-quoted shell literal; encode apostrophes as `'\\''`. Nothing was changed.",
			};
		}
		const helperArgs = verb === "update" ? updateLintArgv(statics.args) : statics.args;
		if (helperArgs === null) continue;
		const script = join(scriptsDir, gate.script);
		if (!existsSync(script)) {
			warnings.push(`br ${verb} lint helper missing at ${script}`);
			continue;
		}
		const db = brDbArg(args, deps.home);
		const env = [`${gate.env}_REAL=${line.argv[0]!}`, `${gate.env}_PROJECT=${line.cwd}`, ...(db === null ? [] : [`${gate.env}_DB=${db}`])];
		let result: FlywheelExecResult;
		try {
			result = await deps.exec("env", [...env, "python3", script, ...helperArgs], { cwd: line.cwd, timeout: BEAD_LINT_TIMEOUT_MS });
		} catch (error) {
			warnings.push(`br ${verb} lint could not run (${error instanceof Error ? error.message : String(error)})`);
			continue;
		}
		const detail = (result.stderr ?? "").trim() || result.stdout.trim();
		if (result.killed === true) {
			warnings.push(`br ${verb} lint timed out after ${BEAD_LINT_TIMEOUT_MS} ms`);
			continue;
		}
		if (result.code === 0) {
			const prefix = "br-shim: ";
			for (const line of (result.stderr ?? "").split("\n")) {
				if (line.startsWith(`${prefix}ASSERTION_LIKE_SUFFIX `)) advisories.push(line.slice(prefix.length));
			}
			continue;
		}
		if (result.code === 4) {
			const from = detail.indexOf("LINT_REFUSED ");
			const to = from < 0 ? -1 : detail.indexOf(": this ", from);
			const checks = from >= 0 && to > from ? detail.slice(from + "LINT_REFUSED ".length, to) : "unnamed";
			return {
				block: true,
				reason: `kit-flywheel-guard ${BEAD_LINT_REFUSED}: \`br ${verb}\` would leave a bead failing bead-lint checks ${checks}. `
					+ `${detail} ${BEAD_LINT_HINT} Nothing was changed.`,
			};
		}
		warnings.push(`br ${verb} lint rc=${result.code}: ${detail.slice(0, 300)}`);
	}
	if (warnings.length > 0) advisories.push(`${BEAD_LINT_UNVERIFIED}: ${warnings.join("; ")}. The command was allowed without the bead-lint gate.`);
	return advisories.length === 0 ? undefined : { additionalContext: `kit-flywheel-guard ${advisories.join("; ")}` };
}

/** A close-authorship verdict; an AGENTCLOSE1 admit carries its record's timestamp for the later rework-event check. */
type CloseAuthorVerdict = FlywheelToolCallResult & { recordAt?: number };

function closeAuthorRefusal(found: BeadStateWithAuthorship, identities: readonly string[], reason: string | null): CloseAuthorVerdict | undefined {
	if (!found.ok || identities.length === 0) return undefined;
	const authorship = found.authorship;
	if (authorship === undefined || !authorship.known) {
		return {
			block: true,
			reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: cannot verify authorship of ${found.id}: creator or comments data is missing or malformed. `
				+ "No self-certification on an unverified close (Flywheel Kernel invariant 9): resolve the native lookup "
				+ "and let an independent verifier run the close; no close was executed.",
		};
	}
	const selfAuthor = identities.find(name => {
		const normalized = name.toLowerCase();
		return authorship.createdBy?.toLowerCase() === normalized
			|| authorship.doneAuthors.some(author => author.toLowerCase() === normalized);
	});
	if (selfAuthor === undefined) return undefined;
	const normalized = selfAuthor.toLowerCase();
	const roles: string[] = [];
	if (authorship.createdBy?.toLowerCase() === normalized) roles.push("the bead filer");
	if (authorship.doneAuthors.some(author => author.toLowerCase() === normalized)) roles.push("a DONE-first comment author");
	// AGENTCLOSE1 (ompkit-fp72.120.16.124, C3 J-2026-11-03-49): filing a bead is not implementing it. A caller who
	// is only the filer may record the close on a non-author verification record when a different seat is assigned.
	// The assignee and DONE authors stay refused; an unassigned bead has no known implementer and stays refused.
	let detail = "";
	if (roles.length === 1 && roles[0] === "the bead filer") {
		const assignee = found.assignee?.trim() ?? "";
		if (assignee === "") detail = " It has no assignee, so its implementer is unknown and a filer close cannot be admitted.";
		else if (found.status.trim().toLowerCase() === "rework") detail = " It is in rework, which withdraws any earlier verification record.";
		else if (!identities.some(name => name.toLowerCase() === assignee.toLowerCase())) {
			const record = verifierRecord(authorship, assignee, identities);
			const family = verifierFamily(reason);
			const cited = record.ok && reasonCites(reason, record.verifier);
			if (record.ok && family !== null && cited) {
				return {
					additionalContext: `kit-flywheel-guard AGENTCLOSE1: ${found.id} filer ${selfAuthor} recorded this close on the non-author verification record by ${record.verifier} (posted by ${record.author}) on export ${record.sha} (verifier family: ${family}); implementer ${assignee} did not close it.`,
					recordAt: record.at,
				};
			}
			detail = !record.ok
				? ` ${record.why} A filer may record the close only on a non-author verification record that is the newest verification comment: an \`omp-kit verify\` comment, or a PASS/VERIFIED comment by someone other than ${assignee} and the DONE authors that names \`export <sha>\` and every acceptance box ([a], [b], ...) with no FAIL, REWORK or PENDING result. A record you posted yourself must name a distinct verifier as \`by <Name>\` (not you, ${assignee} or a DONE author; FILERCLOSE1).`
				: ` A verification record by ${record.verifier} is present, but the close reason must cite ${record.verifier} and disclose the verifier family (\`family: <name>\` or \`<name> family\`).`;
		}
	}
	return {
		block: true,
		reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: ${found.id} ${selfAuthor} is ${roles.join(" and ")}, which is you.${detail} `
			+ "No self-certification (Flywheel Kernel invariant 9): report DONE with evidence (commit sha, exact commands, exit codes) "
			+ "and let the director or an independent verifier run the close.",
	};
}

const VERIFY_RECORD_HEAD = /^(?:PASS|VERIFIED|CLOSED\s+\S+\s+by)\b/;
/**
 * CLOSEVERDICTQUOTE1 (ompkit-wthzu): a line that states a verdict, or undefined for prose. A verdict line starts
 * with the word itself, optionally after a bullet or a box tag (`- FAIL`, `[x] FAIL ... -> rc 1`), or carries it
 * after `VERDICT:`. Only such a line decides; a FAIL/REWORK token inside a quoted history entry (`- #17041
 * (OrangeRiver 2026-11-22): real-host FAIL`) is evidence, which is what GUARDPLANTED1 already does for a plant.
 * The words are uppercase only, matching VERIFY_RECORD_NOT_PASS: a lowercase `Environment:` or `pending` line is
 * prose, and counting it as a stated refusal would press seats to hide it. `anchored` marks the lines that can
 * grant a positive - a `VERDICT:` line, a bullet, or a box tag - so an incidental `PASS` word on a later line
 * cannot make an ordinary comment verification-shaped.
 */
function verdictLine(line: string): { word: string; negative: boolean; anchored: boolean } | undefined {
	const match = /^(?:([-*])[ \t]+)?(?:(\[[A-Za-z0-9]{1,3}\][ \t]+))?(VERDICT:[ \t]*)?(FAIL(?:ED)?|REWORK|PENDING|ENVIRONMENT|UNVERIFIED|PASS|VERIFIED)\b/
		.exec(line.trim());
	if (!match) return undefined;
	const word = match[4]!;
	return { word, negative: word !== "PASS" && word !== "VERIFIED", anchored: match[1] !== undefined || match[2] !== undefined || match[3] !== undefined };
}
const VERIFY_RECORD_EXPORT = /\bexport(?:ed)?[ \t]+(?:sha[ \t]+)?([0-9a-f]{7,40})\b/;
/** Comment and reason texts are tracker data; matching reads at most this many UTF-16 units of each. */
const VERIFY_RECORD_MAX_TEXT = 65_536;
const VERIFY_RECORD_NOT_PASS = /\b(?:FAIL(?:ED)?|REWORK|PENDING|ENVIRONMENT|UNVERIFIED)\b/;
// GUARDPLANTED1: a known specimen's quote is not a verdict. Its entire labeled
// clause is also not authority. The incident used shell-escaped apostrophes.
const VERIFY_PLANT_RESULT = /(^|;)([ \t]*(?:planted|mutant)(?:[ \t]+(?:defect|negative|output))?(?:[ \t]*:[ \t]*|[ \t][^;\r\n]{0,256}?[ \t]+->[ \t]+))(?:'(?:[^'\r\n]|'"'"')*'|"(?:[^"\\\r\n]|\\[^\r\n])*")(?=$|[ \t,;.])/gim;
const READINESS_CONTEXT = "FRONTEND_CHECK_REQUIRED ";
const readinessRulePath = fileURLToPath(new URL("../rules/kit-frontend-readiness.md", import.meta.url));
function readReadinessRule() {
	const [, header, body] = readFileSync(readinessRulePath, "utf8").split(/^---[ \t]*$/m);
	// The installed rule is the source; regex-engineering proof is in its native corpus and live cases.
	const condition = new RegExp(header!.match(/^[ \t]+- '(.*)'$/m)![1]!, "i");
	return { condition, notice: body!.trim().split("\n\n")[0]! };
}
/** `by [lowercase descriptors] <Name>`: an agent name starts uppercase, so "by the lead" names no one. */
const VERIFY_RECORD_BY = /\bby[ \t]+(?:[a-z][a-z-]{0,31}[ \t]+){0,3}([A-Z][A-Za-z0-9_-]{0,63})/g;
const ACCEPTANCE_CHECKLIST_LINE = /^- \[[ xX]\] +\S/;

/**
 * AGENTCLOSE1: the newest verification-shaped comment decides. Shaped means a PASS/VERIFIED/`CLOSED <id> by` head,
 * or a FAIL/FAILED/REWORK/PENDING/ENVIRONMENT/UNVERIFIED word together with an acceptance box tag or an export sha;
 * a newer negative withdraws any older PASS. The deciding comment qualifies only when it passes every acceptance
 * box on an exact export sha. FILERCLOSE1 (ompkit-l5746) exists because a filer closed its own bead on its own
 * judgment, so a record the closer posted (a lead's background agents post as the lead) counts only when it names
 * a distinct verifier `by <Name>`: not a closer identity, the assignee or a DONE author. Otherwise the poster is
 * the verifier. The assignee's and DONE authors' comments are not verification and are passed over.
 */
function verifierRecord(authorship: NonNullable<BeadStateWithAuthorship["authorship"]>, assignee: string,
	closers: readonly string[]): { ok: true; author: string; verifier: string; sha: string; at: number; screenshot: string | null; look?: string } | { ok: false; why: string } {
	const acceptance = authorship.acceptance ?? "";
	const boxes = parseBoxes(acceptance);
	const checklist = acceptance.split("\n").filter(line => ACCEPTANCE_CHECKLIST_LINE.test(line.trim())).length;
	// Every checklist line must carry a box tag the record can name; an untagged line cannot be shown passed.
	if (boxes.length === 0 || boxes.length !== checklist) return { ok: false, why: "Its acceptance has untagged or no checklist boxes, so no record can name every box." };
	const tags = boxes.map(box => `[${box.letter ?? box.index}]`);
	const authors = new Set([assignee, ...authorship.doneAuthors].map(name => name.toLowerCase()));
	const closerSet = new Set(closers.map(name => name.toLowerCase()));
	const excluded = new Set([...authors, ...closerSet]);
	for (const comment of [...authorship.comments].reverse()) {
		if (authors.has(comment.author.toLowerCase())) continue;
		const label = `The newest verification comment (by ${comment.author})`;
		// An oversize comment cannot be judged, so it cannot be passed over either.
		if (comment.text.length > VERIFY_RECORD_MAX_TEXT) return { ok: false, why: `${label} is too long to judge.` };
		const raw = comment.text.trimStart();
		const verdictText = raw.replace(VERIFY_PLANT_RESULT, "$1$2<quoted fixture output>");
		const text = verdictText === raw ? raw : raw.replace(VERIFY_PLANT_RESULT, "$1<fixture evidence>");
		const sha = VERIFY_RECORD_EXPORT.exec(text)?.[1];
		// CLOSEVERDICTQUOTE1: a stated verdict line always decides, and a stated negative wins over a stated
		// positive. A FAIL token elsewhere still counts unless it sits in a quoted history entry - a bullet that
		// names an earlier comment (`- #17041 (OrangeRiver 2026-11-22): real-host FAIL`). Only that labelled shape
		// is evidence; a malformed or unlabelled quotation keeps the older whole-text verdict, and a comment with
		// no stated verdict is judged by it alone.
		const verdicts = text.split("\n").map(verdictLine).filter((entry) => entry !== undefined);
		const statedNegative = verdicts.find((entry) => entry.negative);
		const statedPositive = verdicts.some((entry) => !entry.negative && entry.anchored);
		// A history entry is the documented shape only: a bullet naming an earlier comment AND its author/date,
		// `- #17041 (OrangeRiver 2026-11-22): ...`. A bare `- #999 [b] FAIL rc 1` is not that shape, so its FAIL
		// still refuses - a numbered list or a forged reference cannot launder a real failure.
		const historyEntry = /^[ \t]*[-*][ \t]+#[0-9]+[ \t]+\([^)]+\):/;
		const prose = verdictText.split("\n").filter((line) => !historyEntry.test(line)).join("\n");
		const negative = statedNegative?.word ?? VERIFY_RECORD_NOT_PASS.exec(prose)?.[0];
		const positive = VERIFY_RECORD_HEAD.test(text) || statedPositive;
		// A genuine negative still withdraws the previous PASS when the raw comment
		// associates it with this verification. Specimen data can never grant authority.
		if (!positive && (negative === undefined || (!VERIFY_RECORD_EXPORT.test(raw) && !tags.some(tag => raw.includes(tag))))) continue;
		if (negative !== undefined) return { ok: false, why: `${label} reports ${negative}: ${JSON.stringify(verdictText.slice(0, 120))}; it withdraws any older PASS.` };
		if (sha === undefined || !tags.every(tag => text.includes(tag))) return { ok: false, why: `${label} does not name \`export <sha>\` and every box ${tags.join(" ")}.` };
		let verifier: string | undefined = comment.author;
		if (closerSet.has(comment.author.toLowerCase())) {
			verifier = [...text.matchAll(VERIFY_RECORD_BY)].map(match => match[1]!).find(name => !excluded.has(name.toLowerCase()));
			if (verifier === undefined) return { ok: false, why: `${label} was posted by you and names no distinct verifier.` };
		}
		return { ok: true, author: comment.author, verifier, sha, at: comment.createdAt,
			screenshot: DESIGN_SCREENSHOT.exec(text)?.[1] ?? null, look: DESIGN_LOOK.exec(text)?.[1] };
	}
	return { ok: false, why: "It has no verification record." };
}

async function frontendCloseRefusal(found: Extract<BeadStateWithAuthorship, { ok: true }>, identities: readonly string[],
	request: TrackerRequest, deps: TrackerMutationDeps): Promise<string | null> {
	const a = found.authorship;
	if (!found.assignee || !a?.known || found.status === "rework") return "no current independent design verification record";
	const filer = identities.some(name => name.toLowerCase() === a.createdBy?.toLowerCase());
	const record = verifierRecord(a, found.assignee, filer ? identities : []);
	if (!record.ok) return record.why;
	const reasonSha = VERIFY_RECORD_EXPORT.exec(request.reason ?? request.transitionComment ?? "")?.[1];
	if (reasonSha && !record.sha.startsWith(reasonSha) && !reasonSha.startsWith(record.sha)) {
		return "the close cites a different export from the design verification record";
	}
	const withdrawn = await reworkAfterRecord(found.id, record.at, request, deps);
	if (withdrawn !== null) return withdrawn;
	return checkDesignArtifacts(request.cwd, reasonSha && reasonSha.length > record.sha.length ? reasonSha : record.sha,
		record.screenshot, record.look, [found.assignee, ...a.doneAuthors]);
}

/**
 * AGENTCLOSE1: a status transition to rework after the record withdraws it. Reads the tracker's status_changed
 * events read-only; an unreadable record time, database or event log refuses (fail closed). Returns the refusal
 * detail, or null when no rework transition follows the record.
 */
async function reworkAfterRecord(id: string, recordAt: number, request: TrackerRequest, deps: TrackerMutationDeps): Promise<string | null> {
	if (!Number.isFinite(recordAt)) return "its verification record has no readable created_at, so a later rework transition cannot be ruled out";
	try {
		let db = request.db;
		if (!db) {
			const info = await deps.exec(request.bin, ["info", "--json", "--no-auto-import", "--no-auto-flush"], { cwd: request.cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
			if (info.code !== 0 || info.killed) return "tracker discovery for the rework-event check failed";
			db = field(JSON.parse(info.stdout), "database_path") as string;
		}
		if (typeof db !== "string" || !db) return "tracker database path for the rework-event check is unavailable";
		const sql = `SELECT created_at FROM events WHERE issue_id='${id.replace(/'/g, "''")}' AND event_type='status_changed' AND new_value='rework'`;
		const events = await deps.exec("sqlite3", ["-readonly", db, sql], { cwd: request.cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS });
		if (events.code !== 0 || events.killed) return "the rework-event lookup failed";
		const stamps = events.stdout.split("\n").map(line => line.trim()).filter(Boolean).map(stamp => ({ stamp, time: Date.parse(stamp) }));
		const unreadable = stamps.find(entry => !Number.isFinite(entry.time));
		if (unreadable !== undefined) return `a rework event has an unreadable time ${JSON.stringify(unreadable.stamp)}`;
		const later = stamps.find(entry => entry.time > recordAt);
		return later === undefined ? null : `it moved to rework at ${later.stamp}, after its verification record, which withdraws that record`;
	} catch (error) {
		return `the rework-event check failed (${error instanceof Error ? error.message : String(error)})`;
	}
}

/** AGENTCLOSE1: the close reason names the verifier as a whole word (case-insensitive). */
function reasonCites(reason: string | null, verifier: string): boolean {
	if (reason === null || reason.length > VERIFY_RECORD_MAX_TEXT) return false;
	const wanted = verifier.toLowerCase();
	return reason.split(/[^A-Za-z0-9_-]+/).some(word => word.toLowerCase() === wanted);
}

/** AGENTCLOSE1: the verifier family the close reason discloses, or null when it names none (or "unknown"). */
function verifierFamily(reason: string | null): string | null {
	if (reason === null || reason.length > VERIFY_RECORD_MAX_TEXT) return null;
	const match = /\bfamily[ \t]*[:=][ \t]*([A-Za-z][\w.-]{0,63})/i.exec(reason) ?? /\b([A-Za-z][\w-]{0,63})[ \t]+family\b/i.exec(reason);
	const family = match?.[1];
	return family === undefined || /^(?:unknown|the|a|no)$/i.test(family) ? null : family;
}

// NARROWCLOSE1: explicit incomplete-check clauses cannot qualify a close.
// The optional negation consumes "no UNVERIFIED boxes" / "zero tests skipped"
// as a unit, so absence of incomplete evidence is not itself a refusal.
const INCOMPLETE_CLOSE_STATUS = /\b(?:(no|zero|0|without)\s+(?:(?:acceptance\s+)?(?:boxes|cases|tests)\s+)?)?(?:unverified|skipped|untested|unrun|not\s+(?:run|tested|executed)|carried\s+as\s+(?:a\s+)?limit)\b/gi;

function incompleteCloseClause(reason: string | null): string | null {
	if (reason === null) return null;
	for (const clause of reason.split(";")) {
		for (const status of clause.matchAll(INCOMPLETE_CLOSE_STATUS)) {
			if (status[1] === undefined) return clause.trim();
		}
	}
	return null;
}


/** The `br update` flags that rewrite acceptance text (the tick flags only mark boxes and are not edits). */
const ACCEPTANCE_EDIT_FLAGS = ["--acceptance-criteria", "--acceptance", "--add-acceptance"];

/**
 * SELFREPLAYGATE1 (ompkit-gh3sj): `br update <bead> --status in_review` needs the assignee's passing `--self-replay` receipt for the
 * bead's current acceptance boxes. The guard only reads the receipt and never runs a replay. An id it cannot resolve, a missing id,
 * an unreadable bead record and an acceptance rewrite in the same call all refuse: none of them can be matched to a receipt.
 */
async function checkSelfReplayReceipt(request: TrackerRequest, deps: TrackerMutationDeps, notes: string[]): Promise<FlywheelToolCallResult | undefined> {
	const refuse = (why: string): FlywheelToolCallResult => ({ block: true, reason: `kit-flywheel-guard ${SELF_REPLAY_GATE}: ${why} No status change was made.` });
	if (request.argv.some(word => ACCEPTANCE_EDIT_FLAGS.some(flag => word === flag || word.startsWith(`${flag}=`)))) {
		return refuse("an acceptance edit in the same `br update` as --status in_review cannot be matched to a self-replay receipt: edit acceptance, self-replay, then move (run the acceptance edit alone, `omp-kit verify <bead> --export <sha> --self-replay`, then `br update <bead> --status in_review`).");
	}
	if (request.ids.length === 0) return refuse("`br update --status in_review` names no bead id, so no self-replay receipt can be checked: name one literal bead id per call.");
	const db = request.db ?? deps.env.BEADS_DB;
	const bound = db ? { ...request, db: resolve(request.cwd, db) } : request;
	const stateEnv = { ...deps.env, HOME: deps.env.HOME ?? deps.home };
	const done = doneBinding(request.transitionComment);
	for (const id of request.ids) {
		if (shellExpands(id) || id.includes("{}")) {
			return refuse(`cannot check the self-replay receipt of unresolvable bead id '${id}' (a shell expansion, loop variable, command substitution or xargs placeholder hides the real id): run one literal \`br update <bead> --status in_review\` per bead.`);
		}
		const found = await readBeadStateWithWarning(deps.exec, bound, id, notes);
		if (found === null) continue;
		if (!found.ok || found.acceptance === undefined) return refuse(`cannot read ${id} to check its self-replay receipt (${found.ok ? "no acceptance in the record" : found.why}); retry once the tracker answers, the gate does not skip an unreadable bead.`);
		const tracker = bound.db !== undefined ? (basename(dirname(bound.db)) === ".beads" ? dirname(dirname(bound.db)) : dirname(bound.db)) : bound.cwd;
		const trackerFlag = resolve(tracker) === resolve(deps.sessionCwd) ? "" : ` --tracker ${tracker}`;
		const command = (sha: string | null) => `omp-kit verify ${found.id} --export ${sha ?? "<sha>"} --self-replay${trackerFlag}`;
		const check = selfReplayCheck(stateEnv, found.id, found.assignee, found.acceptance, parseBoxes, command, done);
		if ("refusal" in check) { const route = found.status === "rework" ? nonAuthorReplayRoute({ env: stateEnv, repo: bound.cwd, tracker: resolve(bound.cwd, bound.db ?? join(".beads", "beads.db")), bead: found.id, assignee: found.assignee, boxes: parseBoxes(found.acceptance), done, trackerFlag, why: check.refusal }) : null; if (route === null) return refuse(check.refusal); if (route.ok) { notes.push(route.note); continue; } return refuse(route.refusal); }
		if (check.receipt !== null) notes.push(`kit-flywheel-guard ${SELF_REPLAY_GATE}: ${found.id} admitted on the self-replay receipt of export ${check.receipt.export} (${check.receipt.time}).`);
	}
	return undefined;
}

export async function checkTrackerMutations(event: FlywheelToolCallEvent, deps: TrackerMutationDeps, attempts: CloseAttempt[] = []): Promise<FlywheelToolCallResult | undefined> {
	if (event.toolName !== "bash") return undefined;
	const command = field(event.input, "command");
	const cwd = field(event.input, "cwd");
	if (typeof command !== "string") return undefined;
	const callCwd = typeof cwd === "string" && cwd.trim()
		? resolve(deps.sessionCwd, expandHome(cwd.trim(), deps.home))
		: deps.sessionCwd;
	const requests = trackerRequests(command, callCwd, deps.home);
	const creations = parseBrCreates(command);
	if (requests.length === 0 && creations.length === 0) return undefined;
	const hasClose = requests.some(request => request.operation === "close");
	const child = hasClose && deps.nativeContext?.agent?.kind === "sub";
	const native = child ? nativeIdentity(deps.nativeContext!) : null;
	if (child && !native) return { block: true, reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: native child identity is unbound; no parent identity or actor flag can authorize this close.` };
	const envIdentities = native ? [native.id] : hasClose ? IDENTITY_ENV.map(name => deps.env[name]?.trim()).filter((value): value is string => Boolean(value)) : [];
	const pane = hasClose && !native ? await paneIdentities(deps.exec, deps.env, deps.home, [deps.sessionCwd, callCwd, ...requests.map(r => r.cwd)]) : [];
	const warnings: string[] = [];
	const released = new Set(requests.filter(request => request.operation === "release").flatMap(request => request.ids));
	const closeNotes: string[] = [];
	for (const request of requests) {
		if (request.operation === "label" && request.ids.length === 0 && (request.removeLabels ?? []).some(label => label === "ui" || label === "frontend") && !isUiLabelList(request.addLabels)) return { block: true, reason: `kit-flywheel-guard DESIGNGATE1: renaming the ui/frontend label away would shed the exact-build UI evidence gate; keep a gating label and close through the design check. No label update was executed.` }; if (request.replacesLabels === true || (request.removeLabels?.length ?? 0) > 0) for (const id of request.ids) { const found = await readBeadState(deps.exec, request, id); if (!found.ok) return { block: true, reason: `kit-flywheel-guard DESIGNGATE1: cannot read labels for ${id}: ${found.why}. No label update was executed.` };
			if (found.ui && ((request.removeLabels ?? []).some(label => label === "ui" || label === "frontend") || (request.replacesLabels === true && !isUiLabelList(request.addLabels)))) return { block: true, reason: `kit-flywheel-guard DESIGNGATE1: ${found.id}: removing or replacing the ui/frontend label would shed the exact-build UI evidence gate; keep the label and close through the design check. No label update was executed.` }; } if (request.operation === "label") continue;
		if (request.operation === "design-record") {
			const id = request.ids[0]!;
			const refuse = (reason: string) => ({ block: true, reason: `kit-flywheel-guard DESIGNGATE1: ${id}: ${reason}. No verification record was written.` });
			if (shellExpands(id)) return refuse("the bead id cannot be resolved before execution");
			const bead = await readBeadState(deps.exec, request, id);
			if (!bead.ok) return refuse(bead.why);
			if (!bead.ui) continue;
			const record = request.designRecord!;
			let text = record.text;
			if (record.file !== null) {
				try {
					const path = resolve(request.cwd, expandHome(record.file, deps.home));
					const info = lstatSync(path);
					if (!info.isFile() || info.size > VERIFY_RECORD_MAX_TEXT) return refuse("use a readable regular verification record file within the size limit");
					text = readFileSync(path, "utf8");
				} catch { return refuse("the verification record file is unreadable"); }
			} else if (shellExpands(text)) return refuse("use a literal verification record, not a shell expansion");
			if (!VERIFY_RECORD_HEAD.test(text.trimStart())) continue;
			const sha = DESIGN_EXPORT.exec(text)?.[1];
			if (!sha) return refuse("the design record must name `export <sha>`");
			const finding = await checkDesignArtifacts(request.cwd, sha, DESIGN_SCREENSHOT.exec(text)?.[1] ?? null,
				DESIGN_LOOK.exec(text)?.[1], [bead.assignee ?? "", ...(bead.authorship?.doneAuthors ?? [])]);
			if (finding !== null) return refuse(finding);
			continue;
		}
		if (request.operation === "release") {
			const refusal = await checkRelease(request, deps);
			if (refusal !== undefined) return refusal;
			continue;
		}
		if (request.operation === "custody") {
			const refusal = await checkCustody(request, deps);
			if (refusal !== undefined) return refusal;
			continue;
		}
		if (request.operation === "block") {
			const refusal = await checkBlockedHasFix(request, deps);
			if (refusal !== undefined) return refusal;
			continue;
		}
		if (request.operation === "review") {
			const refusal = await checkSelfReplayReceipt(request, deps, closeNotes);
			if (refusal !== undefined) return refusal;
			continue;
		}
		if (request.operation !== "close") {
			const refusal = await checkNativeClaim(request, deps, closeNotes);
			if (refusal !== undefined) return refusal;
			continue;
		}
		for (const id of request.ids) {
			// SELFCLOSEVAR1 (ompkit-l2e1t): an id the guard cannot resolve names no bead to verify.
			if (shellExpands(id) || id.includes("{}")) {
				// The refusal is still recorded (CLOSEGUARDBEAD1): a missing
				// refused-close record dead-letters downstream.
				attempts.push({ id, fromStatus: null, assignee: null, actor: resolveCloseActor(request, envIdentities, pane), evidence: parseEvidenceIds(request.reason), bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
				return {
					block: true,
				reason: `kit-flywheel-guard ${CLOSE_UNRESOLVED_ID}: cannot verify authorship of unresolvable bead id '${id}' (a shell expansion, loop variable, command substitution or xargs placeholder hides the real id): run one literal br close per bead, or omp-kit verify <bead> --export <sha>. No close was executed.`,
				};
			}
		}
		const incomplete = incompleteCloseClause(request.reason);
		if (incomplete !== null) {
			return {
				block: true,
				reason: `kit-flywheel-guard NARROW_CLOSE_REFUSED: ${request.ids.join(", ") || "last-touched bead"}: ${incomplete}. `
					+ "Replay every original acceptance case before closing; no close was executed.",
			};
		}
		const identities = native ? [native.id] : [...new Set([...request.identities, ...envIdentities, ...pane])];
		if (native && (request.actor !== native.id || request.db !== undefined || request.ids.length === 0)) {
			return { block: true, reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: native closes must name a bead and --actor ${native.id} in the pregraded tracker, without a database override.` };
		}
		if (request.ids.length === 0) {
			return { block: true, reason: `kit-flywheel-guard ${CLOSE_UNRESOLVED_ID}: an implicit last-touched close cannot establish UI labels or exact-build evidence. Name a literal bead id; no close was executed.` };
		}
		for (const id of request.ids) {
			const found = await readBeadState(deps.exec, request, id); // SELFCLOSEREAD1 (ompkit-9zdqgz.1): a close never uses the warn-and-proceed helper; only the budget changed.
			const actor = resolveCloseActor(request, envIdentities, pane);
			const evidence = parseEvidenceIds(request.reason);
			if (!found.ok) {
				// ompkit-xa5s.13: a probe that errors (garbled args, exit != 0,
				// unparseable output) fails closed as a self-certification
				// failure, never as a skip. LOOKUP_REFUSED stays for the outer
				// lifecycle catch below; the close path refuses invariant 9.
				attempts.push({ id, fromStatus: null, assignee: null, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
				return {
					block: true,
					reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: cannot verify authorship of ${id}: ${found.why}. `
						+ "No self-certification on an unverified close (Flywheel Kernel invariant 9): resolve the native lookup "
						+ "and let an independent verifier run the close; no close was executed.",
				};
			}
			const orphaned = await checkCloseOrphansDependents(request, id, released, deps);
			if (orphaned !== undefined) return orphaned;
			const assignee = found.assignee?.trim();
			if (found.ui || isUiLabelList(request.addLabels)) {
				const refusal = await frontendCloseRefusal(found, identities, request, deps);
				if (refusal !== null) {
					attempts.push({ id: found.id, fromStatus: found.status, assignee: assignee ?? null, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
					return { block: true, reason: `kit-flywheel-guard DESIGNGATE1: ${found.id}: ${refusal}. Verify each look with \`omp-kit frontend check --all\` in the decisions directory at the cited export, then provide the independent design record. No close was executed.` };
				}
			}
			if (native) {
				try {
					if (!assignee || !found.authorship?.known || found.status === "rework") throw new Error("native close needs known implementation ownership and a non-rework bead");
					await checkNativeClose(deps.nativeContext!, { id: found.id, assignee, acceptance: found.authorship.acceptance, comments: found.authorship.comments }, request.cwd, request.reason, deps.exec);
					const verdict = verifierRecord(found.authorship, assignee, []);
					if (!verdict.ok) throw new Error(verdict.why);
					if (verdict.verifier !== native.id || verifierFamily(request.reason) === null) throw new Error("close must cite this child's PASS and disclose its verifier family");
					const withdrawn = await reworkAfterRecord(found.id, verdict.at, request, deps);
					if (withdrawn !== null) throw new Error(withdrawn);
				} catch (error) {
					return { block: true, reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: ${error instanceof Error ? error.message : String(error)}; no native close was executed.` };
				}
			}
			const authorRefusal = native ? undefined : closeAuthorRefusal(found, identities, request.reason);
			if (!assignee) {
				if (authorRefusal?.block === true) {
					attempts.push({ id: found.id, fromStatus: found.status, assignee: null, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
					return authorRefusal;
				}
				warnings.push(`self-close check skipped: ${id} has no assignee`);
				attempts.push({ id: found.id, fromStatus: found.status, assignee: null, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
				continue;
			}
			if (identities.length === 0) {
				warnings.push(`self-close check skipped for ${id}: caller identity unknown (no --actor/--agent-name, BR_ACTOR, BR_AGENT_NAME, AGENT_NAME, or Agent Mail pane identity for TMUX_PANE)`);
				attempts.push({ id: found.id, fromStatus: found.status, assignee, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
				continue;
			}
			const self = identities.find(name => name.toLowerCase() === assignee.toLowerCase());
			if (self !== undefined) {
				attempts.push({ id: found.id, fromStatus: found.status, assignee, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
				return {
					block: true,
					reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: ${found.id} is assigned to ${assignee}, which is you. `
						+ "No self-certification (Flywheel Kernel invariant 9): report DONE with evidence (commit sha, exact commands, exit codes) "
						+ "and let the director or an independent verifier run the close.",
				};
			}
			if (authorRefusal?.block === true) {
				attempts.push({ id: found.id, fromStatus: found.status, assignee, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
				return authorRefusal;
			}
			if (authorRefusal?.recordAt !== undefined) {
				const withdrawn = await reworkAfterRecord(found.id, authorRefusal.recordAt, request, deps);
				if (withdrawn !== null) {
					attempts.push({ id: found.id, fromStatus: found.status, assignee, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
					return {
						block: true,
						reason: `kit-flywheel-guard ${SELF_CLOSE_REFUSED}: ${found.id}: you are the bead filer, and the filer close cannot be admitted: ${withdrawn}. `
							+ "No self-certification (Flywheel Kernel invariant 9): get a fresh non-author verification record and let an independent verifier run the close; no close was executed.",
					};
				}
			}
			if (authorRefusal?.additionalContext) closeNotes.push(authorRefusal.additionalContext);
			attempts.push({ id: found.id, fromStatus: found.status, assignee, actor, evidence, bin: request.bin, db: request.db, cwd: request.cwd, reason: request.reason });
		}
	}
	const parts: string[] = [...closeNotes];
	if (warnings.length > 0) parts.push(`kit-flywheel-guard: ${warnings.join("; ")}. The close was allowed; do not close a bead you implemented.`);
	// PRIORART2: on admitted claims and creates, attach prior art that reads
	// like the decision at hand (decisions, tracker, deleted work). Never
	// blocks: every lookup failure lands as an unavailable line instead.
	try {
		const priorDeps = { exec: deps.exec, env: deps.env, home: deps.home };
		for (const request of requests) {
			if (request.operation !== "claim" || request.ids.length === 0) continue;
			const id = request.ids[0]!;
			const repoDir = request.db !== undefined ? dirname(request.db) : request.cwd;
			const title = claimTitle(repoDir, request.db, id);
			// Same --db rule as creates: the tracker lives beside the database file.
			const claimDb = request.db !== undefined ? resolve(request.cwd, expandHome(request.db, deps.home)) : undefined;
			const art = await priorArtForClaim(repoDir, id, title, priorDeps, claimDb !== undefined ? { issuesPath: join(dirname(claimDb), "issues.jsonl") } : {});
			if (art !== null) parts.push(art);
		}
		// INTAKEPRIOR1: creates probe the repo dir at each `br create` site
		// (leading `cd` segments honored, like the mutation path above), never
		// the session cwd: `cd repo && br create` from a bare parent probes the repo.
		for (const line of brCommandLines(command, callCwd, deps.home)) {
			const bin = line.argv[0]!.toLowerCase().split("/").pop() ?? "";
			if (bin !== "br") continue;
			// Subcommand: first positional word (global flags like --db and their values skipped).
			if (firstVerb(line.argv.slice(1), BR_VALUE_FLAGS) !== "create") continue;
			let title: string | undefined;
			for (let k = 1; k < line.argv.length; k++) {
				if (line.argv[k] === "--title" && k + 1 < line.argv.length) { title = line.argv[k + 1]; break; }
				if (line.argv[k]!.startsWith("--title=")) { title = line.argv[k]!.slice("--title=".length); break; }
			}
			if (title === undefined || title.trim() === "") continue;
			// An explicit --db names the database file; its tracker lives beside it, so the probe reads that path instead of <dir>/.beads.
			const selectedDb = brDbArg(line.argv, deps.home);
			const dbPath = selectedDb !== null ? resolve(line.cwd, selectedDb) : undefined;
			const repoDir = dbPath !== undefined ? dirname(dbPath) : line.cwd;
			const art = await priorArtForTitle(title, repoDir, priorDeps, dbPath !== undefined ? { issuesPath: join(repoDir, "issues.jsonl") } : {});
			if (art !== null) parts.push(art);
		}
	} catch {
		parts.push("PRIOR ART unavailable: lookup failed; proceeding without it.");
	}
	if (requests.some(request => request.operation === "review" || request.operation === "close")) {
		const owed = await scratchOwedNote(deps.exec, deps.sessionCwd, hasClose ? "close" : "review", deps.callerSession);
		if (owed !== null) {
			const prefix = parts.length > 0 ? `${parts.join(" ")} ` : "";
			return { additionalContext: `${prefix}kit-flywheel-guard ${SCRATCH_DISPOSAL_NOTICE}: bead close/hand-off with undisposed scratch owed. ${owed}` };
		}
	}
	return parts.length === 0 ? undefined : { additionalContext: parts.join(" ") };
}

export default async function kitFlywheelGuard(pi: FlywheelGuardApi, deps: FlywheelGuardDeps = {}): Promise<void> {
	const env = deps.env ?? process.env;
	const home = deps.home ?? homedir();
	// Operator data is not part of a skill installation. An explicit roster
	// override supports existing fleets; portable installs follow XDG config.
	const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config");
	const configuredRoster = deps.rosterPath !== undefined || env.OMP_KIT_FLEET_ROSTER !== undefined;
	const rosterPath = deps.rosterPath ?? env.OMP_KIT_FLEET_ROSTER?.trim() ?? join(configHome, "omp-kit", "fleet-roster.json");
	const readChiefs = (): readonly string[] | null => {
		try { return rosterRoles(JSON.parse(readFileSync(rosterPath, "utf8"))).chiefs; }
		catch { return null; }
	};
	const grillSeat = (ctx: FlywheelContext): { owner: string | null; chief: boolean; ready: boolean; chiefs: readonly string[] | null } => {
		const owner = admissionOwner(env);
		const chiefs = readChiefs();
		return { owner, chiefs, ready: isGrillReady(home, env, ctx.sessionManager?.getSessionId?.() ?? null),
			chief: owner !== null && chiefs !== null && chiefs.some((name) => name.toLowerCase() === owner.toLowerCase()) };
	};
	const protectedSpawner = async (ctx: FlywheelContext): Promise<boolean | "unreadable fleet roster"> => {
		// Child sessions inherit launcher variables, not the chief's seat role.
		if (ctx.agent?.kind === "sub") return false;
		const name = env.AGENT_NAME?.trim() || (await paneIdentities(pi.exec, env, home, [ctx.cwd]))[0];
		if (!name) return false;
		// A stock install has no fleet to protect. An explicit roster, an
		// unreadable default, or a dangling default symlink is configured state.
		if (!configuredRoster) {
			try {
				lstatSync(rosterPath);
			} catch (error) {
				if (field(error, "code") === "ENOENT") return false;
				return "unreadable fleet roster";
			}
		}
		try {
			const { sessions, chiefs } = rosterRoles(JSON.parse(readFileSync(rosterPath, "utf8")));
			return orchestrationSeat(name, sessions, chiefs);
		} catch {
			return "unreadable fleet roster";
		}
	};
	// NATIVESPAWN1: only the native pre-provider boundary owns child model policy.
	if (pi.getAllTools) {
		const on: unknown = pi.on;
		if (typeof on !== "function") throw new Error("Native spawn event registration is unavailable");
		on.call(pi, "before_subagent_spawn", async (event: FlywheelBeforeSubagentSpawnEvent, ctx: FlywheelContext) => {
			mintNativeSpawn(event, ctx);
			try {
				const scope = await protectedSpawner(ctx);
				if (scope === false) return undefined;
				const refuse = (detail: string) => ({ block: true, reason: `NATIVESPAWN1: ${detail}; fleet children must not use Opus-class models (J-2026-10-18-33).` });
				if (typeof scope === "string") return refuse(scope);
				const selected = ctx.models?.resolve(event.patterns.join(","));
				if (!selected) return refuse("native child model could not be resolved");
				const opus = (model: string) => {
					const value = model.toLowerCase();
					for (let at = value.indexOf("opus"); at !== -1; at = value.indexOf("opus", at + 4)) {
						if ((at === 0 || "/_-".includes(value[at - 1]!))
							&& (at + 4 === value.length || "/_:@-".includes(value[at + 4]!))) return true;
					}
					return false;
				};
				if (opus(`${selected.provider}/${selected.id}`) || event.patterns.some(opus)) return refuse("Opus-class child denied before provider request");
			} catch {
				return { block: true, reason: "NATIVESPAWN1: native child policy could not be evaluated" };
			}
			return undefined;
		});
	}
	/** Seat-identity fallback for the commit-autocomplete lookup and the compaction summary. */
	let selfDeclared: string | null = null;
	const pendingCalls = new Map<string, RereadCall>();
	const pendingReplays = new Map<string, MineReplay>();
	const pendingClocks = new Map<string, { started_at: string; monotonic: number }>();
	// Keep only our own admission verdict; native errors cannot classify other guards' refusals.
	const nativeAdmissions = new Map<string, { session_id: string | null; journal_identity: string | null;
		tool: string; own_guard: NativeToolAttemptInput["own_guard"] }>();
	const nativeObserver = randomUUID();
	let nativeMetadataGap = false;
	const observeNativeLifecycle = async (event: { toolCallId?: unknown; toolName?: unknown; isError?: unknown }, ctx: FlywheelContext, phase: "start" | "end") => {
		const attribution = observeNativeToolModel(ctx, event.toolCallId, event.toolName);
		const admission = typeof event.toolCallId === "string" ? nativeAdmissions.get(event.toolCallId) : undefined;
		const tool = typeof event.toolName === "string" ? event.toolName : "unknown";
		const source = attribution.source;
		const boundAdmission = admission !== undefined && admission.session_id !== null && admission.journal_identity !== null
			&& admission.session_id === source?.session_id && admission.journal_identity === source?.journal_identity && admission.tool === tool;
		const mixedOrigin = admission !== undefined && !boundAdmission;
		try {
			const recorded = await recordNativeToolAttempt({
				seat: admissionOwner(env) ?? selfDeclared, tool,
				tool_call_id: typeof event.toolCallId === "string" ? event.toolCallId : null,
				session_id: source?.session_id ?? null, journal_identity: source?.journal_identity ?? null,
				assistant_id: source?.entry_id ?? null, assistant_at: source?.assistant_at ?? null,
				model: !mixedOrigin && attribution.status === "KNOWN" ? attribution.model : null,
				provider: !mixedOrigin && attribution.status === "KNOWN" ? attribution.provider : null,
				attribution_reason: mixedOrigin ? "NATIVE_ATTEMPT_ORIGIN_MISMATCH" : attribution.status === "UNKNOWN" ? attribution.reason : null,
				own_guard: boundAdmission ? admission.own_guard : "UNOBSERVED",
				phase, is_error: phase === "end" && typeof event.isError === "boolean" ? event.isError : null,
				observer_id: nativeObserver, coverage_gap: nativeMetadataGap || mixedOrigin,
			}, deps.clock === undefined ? { env, home } : { env, home, now: deps.clock });
			if (!recorded.ok) {
				nativeMetadataGap = true;
				ctx.ui?.notify(`kit-flywheel-guard NATIVE_TOOL_COVERAGE_UNKNOWN: ${recorded.why}; the native verdict and result stand.`, "warning");
			}
		} catch {
			nativeMetadataGap = true;
			ctx.ui?.notify("kit-flywheel-guard NATIVE_TOOL_COVERAGE_UNKNOWN: metadata observation failed; the native verdict and result stand.", "warning");
		}
	};
	let buildWorkObserved = false;
	// Observation only: no write-tree, tracker mutation, reservation or custody --reserve.
	const replayFor = async (event: FlywheelToolCallEvent, ctx: FlywheelContext): Promise<MineReplay> => {
		const tool = typeof event.toolName === "string" ? event.toolName : undefined;
		const rawCwd = field(event.input, "cwd");
		let cwd = typeof rawCwd === "string" ? resolve(ctx.cwd, expandHome(rawCwd, home)) : ctx.cwd;
		const command = field(event.input, "command");
		let commitArgs: string[] | undefined;
		let expansionFlags: boolean[] = [];
		if ((tool?.toLowerCase() === "bash" || tool?.toLowerCase() === "shell") && typeof command === "string") {
			const parsed = shellCommandsWithExpansions(command);
			for (let index = 0; index < parsed.commands.length; index++) {
				const words = parsed.commands[index]!;
				if (words[0] === "cd" && words[1] && !shellExpands(words[1])) cwd = resolve(cwd, expandHome(words[1], home));
				if (words[0] !== "git") continue;
				let at = 1;
				if (words[at] === "-C" && words[at + 1]) { cwd = resolve(cwd, words[at + 1]!); at += 2; }
				if (words[at] === "commit") {
					commitArgs = words.slice(at + 1);
					expansionFlags = (parsed.expansionFlags[index] ?? []).slice(at + 1);
					break;
				}
			}
		}
		const input = { ...(tool ? { tool } : {}), arguments: event.input, cwd };
		if (!commitArgs) return captureMineReplay(input);
		const observe = async (args: string[]) => {
			try { return await pi.exec("git", args, { cwd, timeout: 2000 }); } catch { return null; }
		};
		const [paths, diff, top] = await Promise.all([
			observe(["diff", "--cached", "--name-only", "-z"]),
			observe(["diff", "--cached", "--binary", "--no-ext-diff"]),
			observe(["rev-parse", "--show-toplevel"]),
		]);
		const staged = paths?.code === 0 ? paths.stdout.split("\0").filter(Boolean) : undefined;
		const messages: string[] = [];
		for (let at = 0; at < commitArgs.length; at++) {
			const arg = commitArgs[at]!;
			if (arg === "-m" || arg === "--message") {
				const value = staticShellValue(commitArgs[at + 1] ?? "", expansionFlags[at + 1]);
				if (value !== null) messages.push(value);
				at++;
			} else if (arg.startsWith("--message=") || (arg.startsWith("-m") && arg.length > 2)) {
				const value = staticShellValue(arg.startsWith("--") ? arg.slice(10) : arg.slice(2), expansionFlags[at]);
				if (value !== null) messages.push(value);
			} else if (arg === "-F" || arg === "--file") {
				const file = staticShellValue(commitArgs[at + 1] ?? "", expansionFlags[at + 1]);
				if (file && file !== "-") { try { messages.push(readFileSync(resolve(cwd, file), "utf8")); } catch { /* explicitly missing */ } }
				at++;
			}
		}
		const script = resolveCustodyScript({ ...env, HOME: home });
		let custody: unknown = { status: "UNAVAILABLE", reason: script ? "No staged paths were observed." : "Canonical custody reader unavailable." };
		if (script && staged?.length) {
			const observations: unknown[] = [];
			for (const path of staged.slice(0, 16)) {
				try {
					const seat = admissionOwner(env) ?? selfDeclared;
					const observed = await pi.exec("python3", [script, "--repo", top?.code === 0 ? top.stdout.trim() : cwd, ...(seat ? ["--agent", seat] : []), path], { cwd, timeout: 2000 });
					let result: unknown;
					try { result = JSON.parse(observed.stdout); } catch { result = { status: "UNAVAILABLE", reason: "Custody reader returned non-JSON output." }; }
					observations.push({ path, rc: observed.code, result });
				} catch { observations.push({ path, status: "UNAVAILABLE", reason: "Custody reader could not complete." }); }
			}
			custody = { observations, ...(staged.length > 16 ? { omitted_paths: staged.length - 16 } : {}) };
		}
		return captureMineReplay({ ...input, ...(staged ? { staged_paths: staged } : {}),
			...(diff?.code === 0 ? { diff_sha256: createHash("sha256").update(diff.stdout).digest("hex") } : {}),
			...(messages.length ? { message: messages.join("\n\n") } : {}), custody });
	};
	/** Allowed closes awaiting their tool_execution_end, keyed by toolCallId for receipt emission. */
	const closeIntents = new Map<string, CloseAttempt[]>();
	/** Every tracker a successful br call reached this session, by key: an empty list in one never vouches for the others. */
	const sessionTrackers = new Map<string, TrackerRef>();
	const editedUiProjects = new Set<string>(), shellUi = new FrontendShellObserver();
	pi.on("session_switch", () => { editedUiProjects.clear(); shellUi.clear(); });
	pi.on("assistant_message", async (event) => {
		const { condition, notice } = readReadinessRule();
		const isClaim = (block: { type: string; text?: string }) => block.type === "text" &&
			typeof block.text === "string" && block.text.split(/\r?\n/).some(line => condition.test(READINESS_CONTEXT + line.trimStart()));
		if (!event.message.content.some(isClaim)) return;
		await shellUi.collect(editedUiProjects);
		for (const project of editedUiProjects) {
			const checked = await readPassingFrontend(project, runFrontendProbe, null, [admissionOwner(env) ?? env.AGENT_NAME ?? ""]);
			if ("refusal" in checked) {
				return { content: event.message.content.map(block => isClaim(block)
					? { ...block, text: `${notice}\n\n${checked.refusal}.` } : block) };
			}
		}
	});
	pi.on("session_start", (_event, ctx) => {
		editedUiProjects.clear(); shellUi.clear();
		const seat = grillSeat(ctx);
		void shapeGrillReadyTools(pi, seat.chief, seat.ready).catch(() => {});
		if (!env.AGENT_NAME?.trim()) return;
		const projected = projectAgentBrShimPath(env, home, deps.lintScriptsDir ?? BEAD_LINT_SCRIPTS_DIR);
		if (!projected.ok) {
			ctx.ui?.notify(`kit-flywheel-guard GATEPLANE1: br shim PATH projection failed (${projected.reason}); Python/Bun br calls may bypass admission.`, "warning");
		}
	});
	pi.on("session_compact", async (_event, ctx) => {
		pendingCalls.clear();
		pendingReplays.clear();
		pendingClocks.clear();
		if (nativeAdmissions.size > 0) nativeMetadataGap = true;
		nativeAdmissions.clear();
		closeIntents.clear();
		const envIdentities = IDENTITY_ENV.map(name => env[name]?.trim()).filter((value): value is string => Boolean(value));
		let identities: string[];
		try {
			identities = [...new Set([...envIdentities, ...await paneIdentities(pi.exec, env, home, [ctx.cwd])])];
		} catch {
			// The summary still goes out without a name.
			identities = [...envIdentities];
		}
		if (identities.length === 0 && selfDeclared !== null) identities = [selfDeclared];
		// The guard does the reread itself: its own bounded `br list` on the
		// session tracker's cwd and every tracker the session has touched.
		// A failed tracker is reported in the summary, never fatal.
		const trackers = new Map<string, TrackerRef>(sessionTrackers);
		try {
			const here = trackerRefForCwd(ctx.cwd, env);
			if (here !== null && !trackers.has(here.key)) trackers.set(here.key, here);
		} catch { /* the session tracker is simply not queried */ }
		const held = new Map<string, { status: string; title: string | null }>();
		const failures: { path: string; why: string }[] = [];
		for (const tracker of trackers.values()) {
			for (const name of identities) {
				let rows: OwnedBeadRows;
				try {
					rows = await readOwnedBeads(pi.exec, tracker, name);
				} catch (error) {
					rows = { ok: false, why: `could not run (${error instanceof Error ? error.message : String(error)})` };
				}
				if (!rows.ok) {
					failures.push({ path: tracker.key, why: rows.why });
					break;
				}
				for (const row of rows.rows) {
					if (!held.has(row.id)) held.set(row.id, { status: row.status, title: row.title });
				}
			}
		}
		let agentsPath: string | null;
		try {
			agentsPath = nearestAgentsMd(ctx.cwd);
		} catch {
			agentsPath = null;
		}
		let userContract: string | null;
		try {
			userContract = userContractPath(home);
		} catch {
			userContract = null;
		}
		pi.sendMessage(
			{ customType: "kit-flywheel-guard", content: compactionSummaryMessage({ agentsPath, userContract, cwd: ctx.cwd, identities, held, failures, ownerRulesCommand: ownerRulesDigestCommand(home) }), display: true,
				details: { behavior: COMPACTION_REREAD } },
			// Idle: append to context now. Streaming (auto-compaction mid-run): inject at the next step boundary.
			{ deliverAs: ctx.isIdle?.() === false ? "aside" : "nextTurn" },
		);
	});
	// GATEEVENTS1 (ompkit-fp72.135.3.12): every tracker act and every refusal this guard answers lands in the
	// gate-events ledger, so refusal chains and first-attempt success are measured (plan section 23.4). The
	// ledger never changes a verdict: a write failure is a warning.
	const guardVerdict = async (event: FlywheelToolCallEvent, ctx: FlywheelContext): Promise<FlywheelToolCallResult | undefined> => {
		try {
			nativeIdentity(ctx);
			if (event.toolName === "write") {
				const path = field(event.input, "path");
				const content = field(event.input, "content");
				if (typeof path === "string" && path.startsWith("agent://") && buildWorkObserved && typeof content === "string") {
					const reason = briefHandbackRefusal(content, { hasCommitPreflight: briefHasCommitPreflight(ctx.cwd) });
					if (reason) return { block: true, reason };
				}
			}
			if (event.toolName === "edit" || (event.toolName === "write" && typeof field(event.input, "path") === "string" && !String(field(event.input, "path")).includes("://"))) buildWorkObserved = true;
			if (typeof event.toolCallId === "string" && typeof event.toolName === "string") {
				// The bash tool's own `cwd` input is where the command runs, not the session cwd.
				const toolCwd = event.toolName.toLowerCase() === "bash" ? field(event.input, "cwd") : undefined;
				const cwd = typeof toolCwd === "string" && toolCwd.trim() !== "" ? resolve(ctx.cwd, expandHome(toolCwd.trim(), home)) : ctx.cwd;
				pendingCalls.set(event.toolCallId, { toolName: event.toolName, input: event.input, cwd });
			}
		// COMPACTION_REREAD never blocks: a compaction delivers one summary
		// message and every call stays allowed (ompkit-j27dd).
		// GATEDEMOTE1 (lead 2026-11-11): a notice never ends evaluation. Notices accumulate
		// below and every later check still runs, so one bash call cannot skip a kept refusal
		// (e.g. a scratch clone followed by a self-close). A later refusal wins and still
		// carries the notices. Each notice is notified exactly once, when collected.
		const notices: string[] = [];
		const collect = (verdict: FlywheelToolCallResult | undefined): FlywheelToolCallResult | undefined => {
			if (verdict?.additionalContext) {
				ctx.ui?.notify(verdict.additionalContext, "warning");
				notices.push(verdict.additionalContext);
			}
			return verdict;
		};
		const refuseWithNotices = (verdict: FlywheelToolCallResult): FlywheelToolCallResult => (
			notices.length === 0 ? verdict
				: { ...verdict, additionalContext: [...notices, verdict.additionalContext].filter((part): part is string => typeof part === "string").join(" ") }
		);
		// CHIEFNOASK1 (ompkit-dtbokv) refuses the chief's blocking ask; GRILLREADY1
		// shapes ask visibility at session start and on every turn, and a recorded
		// per-session marker lets the ask through. Sub kind always passes.
		if (typeof event.toolName === "string" && ctx.agent?.kind !== "sub") {
			const askCall = event.toolName.toLowerCase() === "ask";
			if (askCall || typeof pi.setActiveTools === "function") {
				const seat = grillSeat(ctx);
				try { await shapeGrillReadyTools(pi, seat.chief, seat.ready); } catch { /* advisory; the refusal below still enforces. */ }
				if (askCall) {
					const chiefAsk = checkChiefAsk(event, seat.owner, seat.chiefs, seat.ready);
					if (chiefAsk !== undefined) return refuseWithNotices(chiefAsk);
				}
			}
		}
		// DEADLINEAUTO1: a rung-2 admission (a patched input with a note) never ends
		// evaluation; the note accumulates and later checks still run. A kept refusal
		// still wins and carries the note.
		const admission = collect(checkBashAdmission(event, admissionOwner(env)));
		if (admission?.block === true) return refuseWithNotices(admission);
		const admittedInput = admission?.input;
		const withAdmittedInput = (verdict: FlywheelToolCallResult): FlywheelToolCallResult =>
			verdict.input !== undefined || admittedInput === undefined ? verdict : { ...verdict, input: admittedInput };
		const clone = collect(checkCloneScratch(event, { env, home, sessionCwd: ctx.cwd }));
		if (clone?.block === true) return refuseWithNotices(clone);
		const exportIndex = collect(await checkExportIndex(event, { exec: pi.exec, env, home, sessionCwd: ctx.cwd }));
		if (exportIndex?.block === true) return refuseWithNotices(exportIndex);
		const dbOrDeploy = checkTrackerDbLiteral(event) ?? await checkWranglerDeploy(event, { sessionCwd: ctx.cwd, exec: pi.exec, env, owner: admissionOwner(env) });
		if (dbOrDeploy !== undefined) return refuseWithNotices(dbOrDeploy);
		const lint = await checkBeadLint(event, { exec: pi.exec, home, sessionCwd: ctx.cwd, scriptsDir: deps.lintScriptsDir });
		if (lint?.block === true) return refuseWithNotices(lint);
		if (lint?.additionalContext?.startsWith("kit-flywheel-guard ASSERTION_LIKE_SUFFIX ")) collect(lint);
		else if (lint?.additionalContext) ctx.ui?.notify(lint.additionalContext, "warning");
		const started = Date.now();
		const attempts: CloseAttempt[] = [];
		const result = await checkTrackerMutations(event, { exec: pi.exec, env, home, sessionCwd: ctx.cwd, holderLiveness: execHolderLiveness(pi.exec, env, home),
			callerSession: ctx.sessionManager?.getSessionId?.() || undefined, nativeContext: ctx }, attempts);
		if (result?.additionalContext) ctx.ui?.notify(result.additionalContext, "warning");
		if (typeof event.toolCallId === "string" && attempts.length > 0) {
			if (result?.block === true) {
				// Both self-close-family refusal codes spool refused-close records (CLOSEGUARDBEAD1).
				if (typeof result.reason === "string" && (result.reason.includes(SELF_CLOSE_REFUSED) || result.reason.includes(CLOSE_UNRESOLVED_ID))) {
					try {
						await emitRefusedCloseRecords({ exec: pi.exec, notify: (message) => ctx.ui?.notify(message, "warning") },
							attempts, event.toolCallId, Date.now() - started);
					} catch (error) {
						ctx.ui?.notify(`kit-flywheel-guard ${SPOOL_WRITE_FAILED}: refused-close recording failed (${error instanceof Error ? error.message : String(error)}); the refusal stands.`, "warning");
					}
				}
			} else {
				closeIntents.set(event.toolCallId, attempts);
			}
		}
		if (result?.block === true) return refuseWithNotices(result);
		if (result !== undefined) {
			return notices.length === 0 ? withAdmittedInput(result)
				: withAdmittedInput({ ...result, additionalContext: [...notices, result.additionalContext].filter((part): part is string => typeof part === "string").join(" ") });
		}
		if (admittedInput !== undefined) return { input: admittedInput, additionalContext: notices.join(" ") };
		return notices.length === 0 ? undefined : { additionalContext: notices.join(" ") };
		} catch (error) {
			const warning = `kit-flywheel-guard LOOKUP_REFUSED: lifecycle check failed (${error instanceof Error ? error.message : String(error)}); mutation blocked, nothing was executed.`;
			ctx.ui?.notify(warning, "warning");
			return { block: true, reason: warning };
		}
	};
	const nativeGuardCall = async (event: FlywheelToolCallEvent, ctx: FlywheelContext, attribution: NativeToolAttribution): Promise<FlywheelToolCallResult | undefined> => {
		const clock = { started_at: new Date().toISOString(), monotonic: performance.now() };
		const timing = () => ({ started_at: clock.started_at, duration_s: (performance.now() - clock.monotonic) / 1000 });
		if (typeof event.toolCallId === "string") pendingClocks.set(event.toolCallId, clock);
		let replay: MineReplay;
		try { replay = await replayFor(event, ctx); }
		catch { replay = captureMineReplay({ ...(typeof event.toolName === "string" ? { tool: event.toolName } : {}), arguments: event.input, cwd: ctx.cwd }); }
		if (typeof event.toolCallId === "string") pendingReplays.set(event.toolCallId, replay);
		// BRIEFSCOPE1 (ompkit-1ra0d.59): a build task missing its gate contract gets it appended to its context
		// (AUTO_COMPLETED), instead of a BRIEF_CONTRACT_REFUSED the lead answers by pasting the same text.
		let briefed: Record<string, unknown> | undefined;
		let briefNotice: string | undefined;
		if (event.toolName === "task") {
			let completion: BriefCompletion;
			try { completion = await completeTaskBrief(event.input, ctx.cwd, pi.exec, { cacheDir: briefCacheDir(env, home), budgetMs: 1000 }); }
			catch (error) {
				// GATEDEMOTE1: a failed brief lookup no longer blocks the spawn (the act is reversible); the task
				// proceeds with a one-line notice naming the failure.
				completion = { repos: [] };
				briefNotice = `kit-flywheel-guard LOOKUP_NOTICE: brief check failed (${error instanceof Error ? error.message : String(error)}); the task spawned without the appended gate contract.`;
			}
			if (completion.refusal) {
				await recordGateEvent({ ...timing(), attribution, seat: admissionOwner(env) ?? selfDeclared, act: "task", target: null, gate: gateFromReason(completion.refusal), kind: "refuse", replay, detail: completion.refusal,
					...(typeof event.toolCallId === "string" ? { attempt: event.toolCallId, event_id: event.toolCallId } : {}) }, { env, home });
				if (typeof event.toolCallId === "string") { pendingCalls.delete(event.toolCallId); pendingReplays.delete(event.toolCallId); pendingClocks.delete(event.toolCallId); }
				return { block: true, reason: completion.refusal };
			}
			if (completion.context !== undefined && typeof event.input === "object" && event.input !== null) {
				briefed = { ...(event.input as Record<string, unknown>), context: completion.context };
				for (const repo of completion.repos) {
					await recordGateEvent({ ...timing(), attribution, repo, seat: admissionOwner(env) ?? selfDeclared, act: "task", target: null, gate: "brief-autocomplete", kind: "auto_complete", detail: `appended the current gate contract for ${repo}`,
						...(typeof event.toolCallId === "string" ? { attempt: event.toolCallId } : {}) }, { env, home });
					ctx.ui?.notify(`AUTO_COMPLETED:brief: appended the current gate contract for ${repo} to the task context`, "info");
				}
			}
		}
		const verdict = await guardVerdict(briefed ? { ...event, input: briefed } : event, ctx);
		if (briefNotice !== undefined && verdict?.block !== true) {
			ctx.ui?.notify(briefNotice, "warning");
			const additionalContext = briefNotice + (verdict?.additionalContext ? ` ${verdict.additionalContext}` : "");
			if (briefed !== undefined) return { ...(verdict ?? {}), additionalContext, input: briefed };
			return { ...(verdict ?? {}), additionalContext };
		}
		if (briefed && verdict?.block !== true) return { ...(verdict ?? {}), input: briefed };
		const command = typeof event.toolName === "string" && event.toolName.toLowerCase() === "bash" ? field(event.input, "command") : undefined;
		// Keep this side channel out of the verdict: returning an advisory object
		// here would prevent the existing commit-autocomplete branch from running.
		try {
			if (typeof command === "string" && needsUbsReminder(command, ctx)) {
				ctx.ui?.notify(UBS_TOOL_ROUTE, "info");
				pi.sendMessage({ customType: "kit-tool-route-ubs", content: UBS_TOOL_ROUTE, display: false },
					{ deliverAs: "aside", triggerTurn: false });
			}
		} catch (error) {
			ctx.ui?.notify(`kit-tool-route-ubs: advisory unavailable (${error instanceof Error ? error.message : String(error)}); command admission is unchanged.`, "warning");
		}
		const act = typeof command === "string" ? trackerAct(command) : null;
		// AUTOCOMPLETE1 (ompkit-fp72.135.3.17): on an allowed `git commit`, complete what the kit already knows
		// (Bead trailer from the live reservation, fragment scaffold, Supersedes from blame) by revising the raw
		// command, and report each as AUTO_COMPLETED; what cannot be completed is one refusal listing every finding.
		if (verdict === undefined && typeof command === "string" && parseCommit(command) !== null) {
			const seat = admissionOwner(env) ?? selfDeclared ?? await paneIdentities(pi.exec, env, home, [ctx.cwd]).then(names => names[0] ?? null).catch(() => null);
			const cwdField = field(event.input, "cwd");
			const repo = resolve(typeof cwdField === "string" && cwdField.trim() !== "" ? cwdField : ctx.cwd);
			const git = async (args: string[], cwd: string) => { try { const r = await pi.exec("git", args, { cwd, timeout: FLYWHEEL_EXEC_TIMEOUT_MS }); return { code: r.code, stdout: r.stdout }; } catch { return { code: 1, stdout: "" }; } };
			const top = await git(["rev-parse", "--show-toplevel"], repo);
			if (top.code === 0) {
				const root = agentMailStorageRoot(env, home);
				const exec = (argv: string[], cwd: string) => git(argv.slice(1), cwd);
				const projectKey = await reservationProjectKey(exec, repo, top.stdout.trim());
				const plan = await planAutocomplete({ command, repo: top.stdout.trim(), agent: seat, projectKey, storagePath: root ? join(root, "storage.sqlite3") : null, nowMs: Date.now(), exec });
				if (plan !== null) {
					for (const done of plan.completed) {
						await recordGateEvent({ ...timing(), attribution, repo: top.stdout.trim(), seat, act: "commit", target: plan.bead, gate: "commit-autocomplete", kind: "auto_complete", detail: `${done.what}: ${done.detail}`.slice(0, 200), ...(typeof event.toolCallId === "string" ? { attempt: event.toolCallId } : {}) }, { env, home });
						ctx.ui?.notify(`AUTO_COMPLETED:${done.what}: ${done.detail}`, "info");
					}
					if (plan.findings.length > 0) {
						const envelope = renderEnvelope({ ok: false, act: "commit", target: plan.bead, snapshot: `tree:${(await git(["write-tree"], repo)).stdout.trim()}`, findings: plan.findings });
						const reason = `kit-flywheel-guard COMMIT_INCOMPLETE: ${envelope}\nNothing was completed and nothing was run.`;
						await recordGateEvent({ ...timing(), attribution, repo: top.stdout.trim(), seat, act: "commit", target: plan.bead, gate: "COMMIT_INCOMPLETE", kind: "refuse", replay, detail: plan.findings.map(f => f.code).join(","), ...(typeof event.toolCallId === "string" ? { attempt: event.toolCallId, event_id: event.toolCallId } : {}) }, { env, home });
						if (typeof event.toolCallId === "string") { pendingReplays.delete(event.toolCallId); pendingCalls.delete(event.toolCallId); pendingClocks.delete(event.toolCallId); }
						return { block: true, reason };
					}
					if (plan.command !== command) {
						const raw = event.input;
						if (typeof event.toolCallId === "string" && typeof raw === "object" && raw !== null) {
							const input = { ...(raw as Record<string, unknown>), command: plan.command };
							pendingCalls.set(event.toolCallId, { toolName: "bash", input, cwd: repo });
							pendingReplays.set(event.toolCallId, captureMineReplay({ tool: "bash", arguments: input, cwd: repo,
								...(replay.staged_paths ? { staged_paths: replay.staged_paths } : {}), ...(replay.diff_sha256 ? { diff_sha256: replay.diff_sha256 } : {}), custody: replay.custody }));
						}
						if (typeof raw === "object" && raw !== null) return { input: { ...(raw as Record<string, unknown>), command: plan.command } };
					}
				}
			}
		}
		if (act !== null || verdict?.block === true) {
			const row = await recordGateEvent({
				...timing(),
				attribution,
				seat: admissionOwner(env) ?? selfDeclared ?? await paneIdentities(pi.exec, env, home, [ctx.cwd]).then(names => names[0] ?? null).catch(() => null),
				act: act?.act ?? (typeof event.toolName === "string" ? event.toolName.toLowerCase() : "unknown"),
				target: act?.target ?? null,
				gate: verdict?.block === true ? gateFromReason(String(verdict.reason ?? "")) : "kit-flywheel-guard",
				kind: verdict?.block === true ? "refuse" : "pass",
				replay,
				...(typeof event.toolCallId === "string" ? { attempt: event.toolCallId, event_id: event.toolCallId } : {}),
				...(verdict?.block === true ? { detail: String(verdict.reason ?? "") } : {}),
			}, { env, home });
			if (!row.ok) ctx.ui?.notify(`kit-flywheel-guard GATE_LEDGER_UNWRITTEN: ${row.why}; the verdict stands.`, "warning");
		}
		if (verdict?.block === true && typeof event.toolCallId === "string") { pendingCalls.delete(event.toolCallId); pendingReplays.delete(event.toolCallId); pendingClocks.delete(event.toolCallId); }
		return verdict;
	};
	pi.on("tool_call", async (event, ctx) => {
		const attribution = observeNativeToolModel(ctx, event.toolCallId, event.toolName);
		const verdict = await nativeGuardCall(event, ctx, attribution);
		if (verdict?.block !== true && (event.toolName === "bash" || event.toolName === "shell")) {
			const raw = field(event.input, "cwd"), replay = typeof event.toolCallId === "string" ? pendingReplays.get(event.toolCallId) : undefined;
			await shellUi.watch([ctx.cwd, ...(typeof raw === "string" ? [resolve(ctx.cwd, expandHome(raw, home))] : []), ...(replay?.cwd ? [replay.cwd] : [])]);
		}
		if (typeof event.toolCallId === "string" && event.toolCallId.length > 0 && event.toolCallId.length <= 512
			&& typeof event.toolName === "string" && event.toolName.length <= 512) {
			const previous = nativeAdmissions.get(event.toolCallId);
			const own_guard = verdict?.block === true ? "REFUSED" : "ALLOWED";
			const session_id = attribution.source?.session_id ?? null, journal_identity = attribution.source?.journal_identity ?? null;
			if (previous && (previous.session_id !== session_id || previous.journal_identity !== journal_identity || previous.tool !== event.toolName || previous.own_guard !== own_guard)) {
				nativeMetadataGap = true;
				previous.own_guard = "UNOBSERVED";
			} else if (previous === undefined) {
				if (nativeAdmissions.size >= 256) nativeMetadataGap = true;
				else nativeAdmissions.set(event.toolCallId, { session_id, journal_identity, tool: event.toolName, own_guard });
			}
		}
		return verdict;
	});
	pi.on("tool_execution_start", async (event, ctx) => {
		await observeNativeLifecycle(event, ctx, "start");
	});
	// This is the parent's actual tool-result boundary, not an agent_end observer.
	// Async auto-delivery and arbitrary final text do not pass through this hook.
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName === "edit" || event.toolName === "write") {
			const perFile = field(event.details, "perFileResults");
			const paths = Array.isArray(perFile)
				? perFile.filter(item => field(item, "isError") !== true && field(item, "diff")).flatMap(item => [field(item, "path"), field(item, "sourcePath"), field(item, "move")])
				: event.isError === false ? [field(event.details, "path") ?? field(event.input, "path"), field(event.details, "sourcePath"), field(event.details, "move")] : [];
			for (const path of paths) {
				if (typeof path === "string" && UI_FILE.test(path) && !path.includes("://")) {
					editedUiProjects.add(nearestFrontendDir(resolve(ctx.cwd, expandHome(path, home)), ctx.cwd));
				}
			}
		}
		if (event.toolName !== "task") return;
		const tasks = field(event.input, "tasks");
		if (!Array.isArray(tasks)) return;
		const sharedContext = typeof field(event.input, "context") === "string" ? String(field(event.input, "context")) : "";
		// CHILDPREFLIGHT1: the handback check is repo-aware. A repo without scripts/commit-preflight.sh
		// (e.g. clutterfreespaces.ios) admits the kit's own `omp-kit preflight commit` evidence; a repo
		// that ships the script still requires its evidence. Verify-led build tasks whose handback names
		// no changed paths are admitted without preflight.
		const handbackOpts = (task: unknown): { hasCommitPreflight: boolean; verifyOnly: boolean } => ({
			hasCommitPreflight: typeof ctx?.cwd === "string" ? briefHasCommitPreflight(ctx.cwd) : true,
			verifyOnly: task !== null && typeof task === "object" && isVerifyOnlyBriefTask(task as Record<string, unknown>),
		});
		const results = field(event.details, "results");
		const refusals: string[] = [];
		if (Array.isArray(results) && results.length > 0) {
			for (const result of results) {
				const index = field(result, "index");
				const task = typeof index === "number" ? tasks[index] : undefined;
				if (task === null || typeof task !== "object" || !isBuildBriefTask(task as Record<string, unknown>, sharedContext)) continue;
				const output = field(result, "output");
				if (typeof output !== "string") continue;
				const reason = briefHandbackRefusal(output, handbackOpts(task));
				if (reason) refusals.push(`${String(field(result, "id") ?? index)}: ${reason}`);
			}
		} else if (tasks.some(task => task !== null && typeof task === "object" && isBuildBriefTask(task as Record<string, unknown>, sharedContext))) {
			const verifyOnly = (tasks as unknown[]).filter(task => task !== null && typeof task === "object" && isBuildBriefTask(task as Record<string, unknown>, sharedContext)).every(task => isVerifyOnlyBriefTask(task as Record<string, unknown>));
			const opts = { hasCommitPreflight: typeof ctx?.cwd === "string" ? briefHasCommitPreflight(ctx.cwd) : true, verifyOnly };
			for (const part of event.content) {
				if (part.type !== "text") continue;
				const reason = briefHandbackRefusal(part.text ?? "", opts);
				if (reason) refusals.push(reason);
			}
		}
		// HANDBACKKEEP1: the refusal is prepended, never a replacement. Replacing the result threw away finished
		// child work (OrangeRiver, cfsios 2026-11-09: three children's results lost; one patch gone).
		if (refusals.length > 0) return { isError: true, content: [{ type: "text", text: `${refusals.join("\n")}\nThe child output below is kept unchanged; its work is not accepted until the preflight evidence is supplied.` }, ...event.content], details: { code: "BRIEF_PREFLIGHT_REFUSED", accepted: false } };
	});
	pi.on("tool_execution_end", async (_event, ctx) => {
		await observeNativeLifecycle(_event, ctx, "end");
		if (typeof _event.toolCallId === "string") nativeAdmissions.delete(_event.toolCallId);
		try {
			if (typeof _event.toolCallId !== "string") return;
			const clock = pendingClocks.get(_event.toolCallId);
			pendingClocks.delete(_event.toolCallId);
			const replay = pendingReplays.get(_event.toolCallId);
			pendingReplays.delete(_event.toolCallId);
			const call = pendingCalls.get(_event.toolCallId);
			pendingCalls.delete(_event.toolCallId);
			const cause = classifyMineResult({ tool: call?.toolName ?? (typeof _event.toolName === "string" ? _event.toolName : "unknown"), result: _event.result, is_error: _event.isError === true });
			const sourceRc = replayExitCode(_event.result);
			// GATEBUDGETHYGIENE1 (ompkit-1ra0d.129): classifier exhaust is not a refusal, so it
			// writes no row; a derived guard class is filed under its real code, so one refusal
			// writes one row. recordGateEvent absorbs the same-attempt duplicate when the guard
			// already recorded the block. No verdict changes: this is the ledger-write call only.
			if (cause !== null) {
				const gate = budgetLedgerGate(cause.class_id);
				if (gate !== null) {
					await recordGateEvent({ attribution: observeNativeToolModel(ctx, _event.toolCallId, _event.toolName),
						seat: admissionOwner(env) ?? selfDeclared, act: call?.toolName.toLowerCase() ?? "unknown", target: null,
						...(clock ? { started_at: clock.started_at, duration_s: (performance.now() - clock.monotonic) / 1000 } : {}),
						gate, kind: "refuse", event_id: _event.toolCallId, attempt: _event.toolCallId,
						detail: cause.summary, replay: replay ?? captureMineReplay({ tool: typeof _event.toolName === "string" ? _event.toolName : "unknown", cwd: ctx.cwd }),
					// A zero found only inside prior nested command output is not this failing tool's rc.
					...(sourceRc !== undefined && sourceRc !== 0 ? { rc: sourceRc } : {}) }, { env, home });
				}
			}
			if (call === undefined) return;
			if (_event.isError === true || resultFailed(_event.result)) { closeIntents.delete(_event.toolCallId); return; }
			const command = field(call.input, "command");
			if (call.toolName.toLowerCase() === "bash" && typeof command === "string") {
				for (const ref of commandTrackers(command, call.cwd, home, env)) if (!sessionTrackers.has(ref.key)) sessionTrackers.set(ref.key, ref);
			}
			const closes = closeIntents.get(_event.toolCallId);
			if (closes !== undefined) closeIntents.delete(_event.toolCallId);
			if (closes !== undefined && closes.length > 0) {
				try {
					await emitCloseReceipts({ exec: pi.exec, notify: (message) => ctx.ui?.notify(message, "warning") },
						closes, _event.toolCallId);
				} catch (error) {
					ctx.ui?.notify(`kit-flywheel-guard ${SPOOL_WRITE_FAILED}: receipt emission failed (${error instanceof Error ? error.message : String(error)}); the close stands.`, "warning");
				}
			}
			// COMPACTION_REREAD never blocks and needs no clearing: the summary
			// is delivered once, by the session_compact handler itself.
		} catch (error) {
			ctx.ui?.notify(`kit-flywheel-guard tool_execution_end failed (${error instanceof Error ? error.message : String(error)}).`, "warning");
		}
	});
}
