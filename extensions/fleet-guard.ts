import { cpus } from "node:os";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { check as checkGit, commandFromEvent, executedShellCommands, privateCheckout, repositoryRoot } from "../src/fleet-guard/git.ts";
import { check as checkReservations } from "../src/fleet-guard/reservations.ts";
import { runSync } from "../src/kitlib/run.ts";
import { adoptOwnerlessDir, applyScratchEnv, autoCompletedLine, check as checkScratch, checkSystemTemp, createdScratchTops, hostAgentName, resolveFilesystemWriteTarget, rewriteShellCommand, rewriteToolInput, toolTargetPaths } from "../src/fleet-guard/scratch.ts";
import type { FleetGuardBlock, FleetGuardContext, FleetGuardEvent, RewriteMapping } from "../src/fleet-guard/scratch.ts";
import { createSeatScratch, endSeat, liveSeatEndDeps, settleSeatCheckouts } from "../src/fleet-guard/seat-end.ts";
import { listExistingOvnfsCheckouts, listOvnfsCheckouts } from "../src/ovnfs-checkouts.ts";
import { cleanupSessionCheckouts, checkoutCapDecision, checkoutCreationCommand, ownerCheckoutCapDecision, type CheckoutList, type CheckoutPreserver } from "../src/fleet-guard/checkout-lifecycle.ts";
import type { CheckoutOwnerStampV1 } from "../src/checkout-owners.ts";
import type { SettleDeps } from "../src/checkout-settle.ts";
import { defaultPreserveCheckout, needsCheckoutCommitPreservation, recordCreatedCheckout, type ToolResultLike } from "../src/fleet-guard/checkout-hooks.ts";
import type { SeatCheckoutSettlement, SeatEndDeps, SeatEndSeat, SeatScratchOpts } from "../src/fleet-guard/seat-end.ts";
import { check as checkDurability, REPO_WRITER_WARNING_PREFIX, targets as durableTargets } from "../src/fleet-guard/durability.ts";
import { check as checkWriteOwnership } from "../src/fleet-guard/write-own.ts";
import { checkPlutilInPlace } from "../src/fleet-guard/plutil.ts";
import { redactBashTraceResult } from "../src/fleet-guard/trace-redaction.ts";
import { fleetPolicyState, isReadOnlyToolName, type FleetPolicyState } from "./fleet-policy.ts";
import { nativeIdentity } from "./native-identity.ts";
import type { NativeContext } from "./native-identity.ts";
import { recordGateEvent } from "./gate-events.ts";

/**
 * fleet-guard: force the fleet rules inside the session instead of asking.
 * Scratch goes to the repo-local var/agent-tmp (never /tmp), work happens on main,
 * every write outside var/agent-tmp in a fleet checkout needs the caller's exclusive
 * Agent Mail reservation, and agent calls never switch the commit guard off.
 * Always on, opt-in or not: plutil edits must name their output (PLUTIL_IN_PLACE), and system temp is never written
 * (TMPWRITE1; remedy `omp-kit scratch new`).
 * Shipped in the plugin; installed per profile by the kit.
 */

interface ToolCallContext {
	cwd: string;
	localProtocolOptions?: { getArtifactsDir?: () => string | null };
	sessionManager?: { getSessionId?: () => string | undefined };
	ui?: { notify?: (message: string, type?: string) => void };
}

/** The calling session's local:// backing root, from OMP's own mapping; never guessed from cwd. */
function localRootOf(context: ToolCallContext | undefined): string | undefined {
	const artifactsDir = context?.localProtocolOptions?.getArtifactsDir?.();
	return artifactsDir ? resolve(artifactsDir, "local") : undefined;
}

interface ExtensionApi {
	setLabel(label: string): void;
	on(event: "tool_call", handler: (event: FleetGuardEvent & { toolCallId?: unknown }, context?: ToolCallContext) => Promise<FleetGuardBlock | GuardRewrite | undefined>): void;
	on(event: "tool_result", handler: (event: ToolResultLike, context?: ToolCallContext) => unknown): void;
	on(event: "session_start" | "session_shutdown", handler: (event: unknown, context?: ToolCallContext) => void | Promise<void>): void;
}
/** A completed literal: revised input and/or the AUTO_COMPLETED notice the result carries. */
export interface GuardRewrite { input?: Record<string, unknown>; additionalContext?: string }

export interface GuardDeps {
	cwd?: string;
	pid?: number;
	env?: Record<string, string | undefined>;
	/** Test seam for the session-end disposal; defaults to ps and the kit's own release. */
	seatEnd?: SeatEndDeps;
	/** Test seam for the seat-dir creation; defaults to the live budget ledger and clock. */
	seatScratch?: SeatScratchOpts;
	/** Test seam for verified preservation before checkout removal. */
	preserveCheckout?: CheckoutPreserver;
	/** OVNFSLEAK1 checkout creation cap for this session (default 8). */
	checkoutCap?: number;
	/** OVNFSLEAK1 test seam for listing checkout rows, resolved for the creation's target cwd. */
	listCheckouts?: (cwd?: string) => CheckoutList;
	/** OVNFSLEAK1 test seam for removing a checkout. */
	rmCheckout?: (name: string) => boolean;
	/** OVNFS-GUARD1 test seam: owner stamp root for creation cap and shutdown settlement. */
	ownerRoot?: string;
	/** OVNFS-GUARD1 test seam: overlay settlement deps per stamped checkout. */
	settlementDeps?: (stamp: CheckoutOwnerStampV1) => Partial<SettleDeps>;
	/** OVNFS-GUARD1 test seam: observe the shutdown settlement result. */
	observeSettlement?: (settlement: SeatCheckoutSettlement) => void;
	/** Observation seam for fleet policy evaluations. */
	policyProbe?: () => void;
}

/**
 * CONTENTION1 (ompkit-fp72.120.16.172). On 2026-11-04 one contention proof ran 64 unbounded `while :; do :; done`
 * loops outside heavy admission; load reached 152 on 32 cores and every seat, Agent Mail included, stalled.
 * Always on (the machine is shared by every session). A pure check over the command text: a busy loop is admitted
 * only as `omp-kit heavy ... timeout <s>|--deadline ... nice -n 19`, with at most ncpu/2 copies; heavy itself
 * refuses admission while load1 >= ncpu. Every pattern is linear: no nested or overlapping quantifiers.
 */
// A loop whose condition and body are both no-ops (`:`/`true`), `yes` or a /dev/zero copy discarded to /dev/null.
const BUSY_LOOP = /(?:^|[\s;&|(`'"])(?:while\s+(?::|true)\s*(?:;\s*)?do\s+(?::|true)\s*(?:;\s*)?done|yes(?:\s+[^\s;&|<>]+)?\s*>\s*\/dev\/null|cat\s+\/dev\/(?:u?random|zero)\s*>\s*\/dev\/null)(?=$|[\s;&|)`'"])/g;
// `for v in $(seq [a] N)` or `{a..N}`: the copy count when its body backgrounds a busy loop.
const FAN_OUT = /(?:^|[\s;&|(`'"])for\s+\w+\s+in\s+(?:\$\(\s*seq\s+(?:\d{1,9}\s+)?(\d{1,9})\s*\)|\{\d{1,9}\.\.(\d{1,9})\})\s*(?:;\s*)?do(?=\s)/g;
const HEAVY = /^\s*omp-kit\s+heavy\s/;
const DEADLINE = /(?:^|\s)(?:timeout\s+\d{1,9}[smhd]?|--deadline(?:=|\s+)\d)/;
const NICE19 = /(?:^|\s)nice\s+-n\s*19\s/;
const CONTENTION_REMEDY = "run contention fixtures as `omp-kit heavy --label <x> -- timeout <s> nice -n 19 <cmd>`, at most ncpu/2 loops, and only when load1 < ncpu (heavy refuses admission otherwise)";

export function checkContention(event: FleetGuardEvent, ncpu = cpus().length): FleetGuardBlock | undefined {
	const command = commandFromEvent(event);
	if (!command) return undefined;
	const loops = command.match(BUSY_LOOP)?.length ?? 0;
	if (loops === 0) return undefined;
	let copies = loops;
	if (/&/.test(command)) for (const fan of command.matchAll(FAN_OUT)) copies = Math.max(copies, loops * Number(fan[1] ?? fan[2]));
	const cap = Math.max(1, Math.floor(ncpu / 2));
	const bounded = HEAVY.test(command) && DEADLINE.test(command) && NICE19.test(command);
	if (bounded && copies <= cap) return undefined;
	const why = bounded ? `${copies} busy-loop copies exceed ncpu/2 = ${cap}` : `${copies} unbounded busy loop${copies === 1 ? "" : "s"} outside the heavy lane, deadline and nice 19`;
	return { block: true, reason: `fleet-guard CONTENTION1: ${why}; ${CONTENTION_REMEDY}` };
}

/** Ordered chain: lexical scratch, Git, repository facts, canonical write, write ownership, then reservations. First block wins. */
export async function handleToolCall(event: FleetGuardEvent, context: FleetGuardContext & { childAgentName?: string }): Promise<FleetGuardBlock | undefined> {
	const reservations = { cwd: context.cwd, agentName: context.agentName,
		isTrackedPath: context.isTrackedPath, lookupReservations: context.lookupReservations, warn: context.warn };
	const early = checkScratch(event, context) ?? checkGit(event, context) ?? await checkDurability(event, context) ??
		await checkCanonicalWrite(event, context) ?? await checkWriteOwnership(event, { ...context,
			fleetPolicy: (directory) => fleetPolicyState(directory, [], context.onPolicyProbe) });
	if (early) return early;
	// NATIVEPREGRADE1: a native child's own hold admits the write as well as the seat's (the parent may reserve for it).
	if (context.childAgentName && !(await checkReservations(event, { ...reservations, agentName: context.childAgentName }))) return undefined;
	return await checkReservations(event, reservations) ?? undefined;
}
/**
 * CANONWRITE1: a canonical checkout is for landing, not editing. A write/edit tool_call to a
 * tracked file in a canonical checkout is refused before write-ownership can auto-reserve it,
 * naming the ovnfs checkout command as the fix. Ovnfs/private checkouts and scratch paths are
 * unaffected; untracked files are left to the normal ownership checks.
 */
function isCanonicalTrackedFile(root: string, rel: string): boolean {
	try {
		const result = runSync(["git", "-C", root, "ls-files", "--error-unmatch", "--", rel], { deadline_s: 3, max_output_bytes: 64 * 1024 });
		return result.rc === 0 && !result.timed_out && !result.killed;
	} catch {
		return false;
	}
}

export async function checkCanonicalWrite(event: FleetGuardEvent, context: FleetGuardContext): Promise<FleetGuardBlock | undefined> {
	const tool = typeof event.toolName === "string" ? event.toolName : "";
	if (tool !== "write" && tool !== "edit") return undefined;
	const cwd = context.cwd ?? process.cwd();
	const policies = new Map<string, FleetPolicyState>();
	for (const target of toolTargetPaths(event.input)) {
		if (target === "" || /^[a-z][a-z0-9+.-]*:\/\//i.test(target)) continue;
		const absolute = resolveFilesystemWriteTarget(cwd, target, context);
		if (absolute === undefined) continue;
		let physical = absolute;
		try { physical = realpathSync(absolute); }
		catch {
			try { physical = join(realpathSync(dirname(absolute)), basename(absolute)); }
			catch { physical = absolute; }
		}
		const root = repositoryRoot(physical);
		if (root === undefined || privateCheckout(root)) continue;
		const rel = relative(root, physical).split(sep).join("/");
		if (rel === "" || rel === ".." || rel.startsWith("../")) continue;
		if (rel === "var/agent-tmp" || rel.startsWith("var/agent-tmp/")) continue;
		let policy = policies.get(root);
		if (policy === undefined) {
			policy = await fleetPolicyState(root, [], context.onPolicyProbe);
			policies.set(root, policy);
		}
		if (policy.kind !== "on") continue;
		if (!isCanonicalTrackedFile(root, rel)) continue;
		return {
			block: true,
			reason: `fleet-guard CANONWRITE1: refusing ${tool} to tracked file ${rel} in the canonical checkout ${root}; edit in your own isolated checkout instead: run \`ovnfs new --name <n>\` from ${root}, then edit the returned checkout. No files were changed.`,
		};
	}
	return undefined;
}

/**
 * Per-guard session rewrite state: one owned scratch dir, the literal -> file mapping, the
 * scratch-top dirs this session created (M3: only these may be adopted), and adopted dirs to
 * release at session end exactly like the seat dir.
 */
export interface SessionRewriteState { dir: string; aliases: Map<string, string>; createdDirs: Set<string>; adopted: string[] }
/** One AUTO_COMPLETED line per mapping, with the M2 disclaimer when a real file also sits at the literal. */
export function rewriteNotice(mapped: Array<RewriteMapping>): string {
	return mapped.map((entry) => {
		const line = autoCompletedLine(entry.from, entry.to);
		return entry.note === undefined ? line : `${line} (${entry.note})`;
	}).join("\n");
}
/**
 * TMPREWRITE1 (ompkit-1ra0d.144): complete a literal simple /tmp file into the session scratch
 * instead of refusing it. Returns the revised input plus the AUTO_COMPLETED notice when every
 * system-temp target proves a rewritable whole word; undefined runs the existing checks
 * unchanged (today's refusal included). The revised input is rechecked through the same guard
 * chain before it is returned, so a rewrite never bypasses another guard.
 */
export async function maybeSessionRewrite(event: FleetGuardEvent, opts: { callingCwd: string; localRoot: string | undefined; agent?: string; session?: string; state: SessionRewriteState | null; recheck: (event: FleetGuardEvent) => Promise<FleetGuardBlock | undefined> | FleetGuardBlock | undefined }): Promise<GuardRewrite | undefined> {
	const tool = typeof event.toolName === "string" ? event.toolName : "";
	if (tool !== "write" && tool !== "edit" && tool !== "read" && tool !== "bash") return undefined;
	if (opts.state === null) return undefined;
	const context: FleetGuardContext = { cwd: opts.callingCwd, ...(opts.localRoot !== undefined ? { localRoot: opts.localRoot } : {}), ...(opts.agent !== undefined ? { agentName: opts.agent } : {}) };
	const rewriteOpts = { cwd: opts.callingCwd, context, sessionDir: opts.state.dir, aliases: opts.state.aliases };
	if (tool === "bash") {
		const command = commandFromEvent(event) ?? (typeof event.input === "string" ? event.input : undefined);
		if (!command) return undefined;
		const rewritten = rewriteShellCommand(command, { cwd: opts.callingCwd, home: process.env.HOME ?? "", sessionDir: opts.state.dir, aliases: opts.state.aliases });
		if (rewritten === undefined || "refuse" in rewritten) return undefined;
		const input = { ...(typeof event.input === "object" && event.input !== null ? event.input as Record<string, unknown> : {}), command: rewritten.command };
		if (await opts.recheck({ ...event, input })) return undefined;
		return { input, additionalContext: rewriteNotice(rewritten.mapped) };
	}
	const rewritten = rewriteToolInput(tool, event.input, rewriteOpts);
	if (rewritten === undefined || "refuse" in rewritten) return undefined;
	if (await opts.recheck({ ...event, input: rewritten.input })) return undefined;
	return { input: rewritten.input, additionalContext: rewriteNotice(rewritten.mapped) };
}
/**
 * Adopt a session-created ownerless scratch dir before the write-ownership guard sees it (M3).
 * Only directories the session guard state recorded as created by this session are eligible; an
 * ownerless directory the session did not create keeps today's refusal, with the remedy text.
 * Returns the AUTO_COMPLETED notice when a dir was adopted; undefined otherwise.
 */
export function maybeAdoptOwnerless(event: FleetGuardEvent, opts: { callingCwd: string; agent?: string; session?: string; createdDirs?: ReadonlySet<string>; adoptedDirs?: string[] }): string | undefined {
	const tool = typeof event.toolName === "string" ? event.toolName : "";
	if ((tool !== "write" && tool !== "edit") || !event.input || typeof event.input !== "object") return undefined;
	let adopted: string | undefined;
	for (const value of toolTargetPaths(event.input)) {
		const result = adoptOwnerlessDir(value, { cwd: opts.callingCwd, agent: opts.agent, session: opts.session, createdDirs: opts.createdDirs });
		if ("refuse" in result) continue;
		if (opts.adoptedDirs !== undefined && !opts.adoptedDirs.includes(result.dir)) opts.adoptedDirs.push(result.dir);
		const line = `AUTO_COMPLETED: adopted ownerless scratch dir ${result.dir} for ${opts.agent ?? "the calling seat"}`;
		adopted = adopted === undefined ? line : `${adopted}\n${line}`;
	}
	return adopted;
}
/**
 * INSTALLAMP1 (ompkit-1ra0d.203): inside an ovnfs checkout node_modules is a cache path: the
 * checkout reads the source folder's node_modules until it writes there, so a plain install
 * whose lockfile is byte-identical to the source folder's same file installs nothing new. The
 * guard completes that call (revised to a no-op, with a notice) instead of running it. The skip
 * needs all three: an identical lockfile, an identical package.json (a changed package.json with
 * an unchanged lockfile must still install), and a node_modules dir in the source (a
 * never-installed source plus a skipped install means zero deps). A changed or missing lockfile
 * or package.json, a missing source node_modules, extra arguments, a compound command, or a cwd
 * outside any checkout passes through unchanged (undefined: the call runs).
 *
 * Checkout detection is `ovnfs ls --json` (path -> source rows). This ovnfs exposes no .ovnfs
 * marker file inside checkouts, so the ls listing is the authority. ovnfs is a PATH seam, so a
 * fixture binary can stand in; an absent or failing ovnfs passes the call through.
 */
const INSTALL_LOCKFILES: Record<string, string> = {
	"pnpm install": "pnpm-lock.yaml",
	"pnpm i": "pnpm-lock.yaml",
	"npm ci": "package-lock.json",
	"bun install": "bun.lock",
};

/**
 * `ovnfs ls --json` rows (path -> source). Row parsing mirrors src/ovnfs-checkouts.ts. The env is
 * passed explicitly because Bun's spawn resolves PATH from the given env and ignores a
 * runtime-mutated process.env, which the fake-ovnfs-on-PATH seam relies on.
 */
function ovnfsCheckoutRows(cwd: string): Array<{ path: string; source: string }> {
	const rows: Array<{ path: string; source: string }> = [];
	let stdout: Uint8Array;
	try {
		const run = runSync(["ovnfs", "ls", "--json"], { cwd, deadline_s: 3, max_output_bytes: 1 << 20, env: { ...process.env } });
		if (run.timed_out || run.killed || run.truncated || run.rc !== 0) return rows;
		stdout = run.stdout;
	} catch {
		return rows;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(stdout));
	} catch {
		return rows;
	}
	let list: unknown = parsed;
	if (parsed !== null && typeof parsed === "object" && "checkouts" in parsed) list = parsed.checkouts;
	if (!Array.isArray(list)) return rows;
	for (const entry of list) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		if (!("path" in entry) || !("source" in entry)) continue;
		const { path, source } = entry;
		if (typeof path !== "string" || typeof source !== "string") continue;
		rows.push({ path, source });
	}
	return rows;
}

/** A shallow copy of a tool input object; anything else becomes an empty input. */
function inputRecord(input: unknown): Record<string, unknown> {
	if (input === null || typeof input !== "object" || Array.isArray(input)) return {};
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input)) out[key] = value;
	return out;
}

/** Longest checkout path containing the cwd, with its source folder; undefined outside checkouts. */
function checkoutSourceFor(cwd: string, rows: ReadonlyArray<{ path: string; source: string }>): { root: string; source: string } | undefined {
	const here = resolve(cwd);
	let hit: { root: string; source: string } | undefined;
	for (const row of rows) {
		const root = resolve(row.path);
		if (here !== root && !here.startsWith(`${root}/`)) continue;
		if (hit !== undefined && root.length <= hit.root.length) continue;
		hit = { root, source: row.source };
	}
	return hit;
}

function sameFileBytes(first: string, second: string): boolean {
	try {
		return readFileSync(first).equals(readFileSync(second));
	} catch {
		return false;
	}
}

export function maybeInstallCheckout(event: FleetGuardEvent, opts: { callingCwd: string }): GuardRewrite | undefined {
	const tool = typeof event.toolName === "string" ? event.toolName : "";
	if (tool !== "bash") return undefined;
	const command = commandFromEvent(event);
	if (!command) return undefined;
	const inspection = executedShellCommands(command);
	if ("refusal" in inspection) return undefined;
	if (inspection.commands.length !== 1 || inspection.writes.length !== 0) return undefined;
	const words = inspection.commands[0]?.words;
	if (words === undefined) return undefined;
	const lockName = INSTALL_LOCKFILES[words.join(" ")];
	if (lockName === undefined) return undefined;
	const hit = checkoutSourceFor(opts.callingCwd, ovnfsCheckoutRows(opts.callingCwd));
	if (!hit) return undefined;
	const rel = relative(hit.root, resolve(opts.callingCwd));
	const checkoutDir = join(hit.root, rel);
	const sourceDir = join(hit.source, rel);
	if (!sameFileBytes(join(checkoutDir, lockName), join(sourceDir, lockName))) return undefined;
	// The lockfile alone does not prove what would be installed: a changed package.json with an
	// unchanged lockfile must still install, so it must match too; missing on either side runs.
	if (!sameFileBytes(join(checkoutDir, "package.json"), join(sourceDir, "package.json"))) return undefined;
	// The checkout reads the source folder's node_modules: only skip the install when the source
	// actually has installed deps. A never-installed source plus a skipped install means zero deps.
	try {
		if (!statSync(join(sourceDir, "node_modules")).isDirectory()) return undefined;
	} catch {
		return undefined;
	}
	const notice = `fleet-guard INSTALLAMP1: dependencies already current through the source folder ${hit.source}; nothing installed`;
	return { input: { ...inputRecord(event.input), command: ":" }, additionalContext: `AUTO_COMPLETED: ${command} completed without running (${notice})` };
}

/** Append the session scratch dir to a temp/scratch refusal so the agent can use it directly. */
function withSessionHint(block: FleetGuardBlock | undefined, dir: string | null): FleetGuardBlock | undefined {
	if (!block?.block || dir === null) return block;
	if (!/system-temp|scratch-write|scratch ownership|scratch-alloc|\.owner/.test(block.reason)) return block;
	if (block.reason.includes("Session scratch:")) return block;
	return { block: true, reason: `${block.reason}\nSession scratch: ${dir} (a literal /tmp/<name> auto-completes there when it is a simple file; use this dir directly).` };
}
/** Best-effort completion ledger row; a ledger failure never changes the verdict. */
async function recordCompletion(seatName: string | undefined, tool: string, notice: string, from: string, gate = "tmp-rewrite"): Promise<void> {
	try {
		await recordGateEvent({ seat: seatName ?? null, act: tool, target: from, gate, kind: "auto_complete", detail: notice.slice(0, 200) });
	} catch { /* the verdict stands; the ledger is best effort */ }
}
/** The only policy bytes fleetPolicyState accepts: an object whose single field is a boolean `enabled`. */
const POLICY_LIMIT_BYTES = 16_384;
function isPolicyPayload(text: string): boolean {
	if (Buffer.byteLength(text) > POLICY_LIMIT_BYTES) return false;
	let policy: unknown;
	try { policy = JSON.parse(text); } catch { return false; }
	return typeof policy === "object" && policy !== null && !Array.isArray(policy) &&
		"enabled" in policy && typeof policy.enabled === "boolean" && Object.keys(policy).length === 1;
}
// One hashline section on the marker holding exactly one body-carrying `PUT ...:` op and its `+` rows.
// Any other op, a second section or a stray line is not a repair. Register pastes (`PUT N @name`) carry no body.
const HASHLINE_SECTION = /^\[[^[\]]+#[0-9A-Fa-f]{4}\]$/;
const HASHLINE_PUT = /^PUT [^\n]*:$/;
function hashlinePutBody(patch: string): string | undefined {
	const lines = patch.split("\n");
	if (lines.at(-1) === "") lines.pop();
	if (lines.length < 3 || !HASHLINE_SECTION.test(lines[0]!) || !HASHLINE_PUT.test(lines[1]!)) return undefined;
	const body = lines.slice(2);
	return body.every((line) => line.startsWith("+")) ? body.map((line) => line.slice(1)).join("\n") : undefined;
}
/** The bytes a marker write/edit would put in place: a write's content, or the PUT body of a hashline edit. */
function replacementPayload(event: FleetGuardEvent, tool: string, entries: readonly { content?: string }[]): string | undefined {
	if (tool === "write") return entries.length === 1 ? entries[0]!.content : undefined;
	const input = event.input;
	if (typeof input === "string") return hashlinePutBody(input);
	if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
	const record = input as Record<string, unknown>;
	if (typeof (record.path ?? record.file ?? record.file_path) === "string") return undefined;
	const patch = record.patch ?? record.input ?? record._input;
	return typeof patch === "string" ? hashlinePutBody(patch) : undefined;
}
/**
 * FLEETAPPLIC1 (ompkit-1ra0d.223): an unreadable opt-in must not lock the repo. On
 * unavailable the call falls through to the on-path verdict, except a write/edit whose
 * every filesystem target is the policy marker itself is admitted, so the seat can effect
 * the repair. FLEETREPAIR1: the replacement payload must also be exactly `{"enabled": true}` or
 * `{"enabled": false}` (the schema fleetPolicyState accepts): a write's content, or the body of the
 * one hashline PUT on the marker. Any other payload falls through, so no unreadable bytes land.
 * No new refusal codes. Note this is not literally the opted-in path: non-repair writes
 * stay refused by write-own's WRITE_OWN_POLICY_UNAVAILABLE, which fails closed while the
 * policy cannot be proven.
 */
async function isPolicyRepair(event: FleetGuardEvent, cwd: string, localRoot: string | undefined, root: string): Promise<boolean> {
	const tool = typeof event.toolName === "string" ? event.toolName : "";
	if (tool !== "write" && tool !== "edit") return false;
	let entries;
	try {
		entries = await durableTargets(event);
	} catch {
		return false;
	}
	if (entries.length === 0) return false;
	const marker = join(root, ".omp", "fleet.json");
	const probe: FleetGuardContext = { cwd, localRoot };
	for (const entry of entries) {
		let resolved: string | undefined;
		try {
			resolved = resolveFilesystemWriteTarget(cwd, entry.path, probe);
		} catch {
			return false;
		}
		if (resolved === undefined || resolved !== marker) return false;
	}
	// FLEETREPAIR1: a repair is a marker target AND a replacement fleetPolicyState would accept.
	// Anything else falls through to the unavailable path, where write-own refuses it.
	const payload = replacementPayload(event, tool, entries);
	return payload !== undefined && isPolicyPayload(payload) && repairPathsSafe(root, marker);
}
/** The marker's directory and file are real, not links (a missing marker is the create repair). */
function repairPathsSafe(root: string, marker: string): boolean {
	// A symlinked `.omp` or marker is itself an `unavailable` reason: admitting the repair
	// there would follow the link and write an arbitrary file with no checks, so refuse.
	// A missing marker (ENOENT) is the create-the-marker repair and stays admitted.
	try {
		const dirStat = lstatSync(join(root, ".omp"));
		if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
	} catch {
		return false;
	}
	try {
		if (lstatSync(marker).isSymbolicLink()) return false;
	} catch (error) {
		if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") return false;
	}
	return true;
}
export default async function fleetGuard(pi: ExtensionApi, deps?: GuardDeps): Promise<void> {
	const cwd = deps?.cwd ?? process.cwd();
	const pid = deps?.pid ?? process.pid;
	const guardEnv: Record<string, string | undefined> = deps?.env === undefined ? process.env : { ...process.env, ...deps.env };
	// Traces can persist secrets even outside fleet-opted-in repositories.
	pi.on("tool_result", (event) => event.toolName === "bash"
		? redactBashTraceResult({ toolName: event.toolName, details: event.details }) : undefined);
	const initial = await fleetPolicyState(cwd, [], deps?.policyProbe);
	// PLUTILINPLACE1 (ompkit-ffb85): the plists it protects live outside every repository, so no opt-in scopes it.
	// TMPWRITE1 (ompkit-fp72.120.16.158): system-temp writes are refused in every session, seat or subagent alike.
	if (initial.kind === "off") {
		pi.on("tool_call", async (event, context) => checkPlutilInPlace(event) ?? checkContention(event) ?? checkSystemTemp(event, { cwd: context?.cwd ?? cwd,
			localRoot: localRootOf(context) }));
		return;
	}
	let seat: (SeatEndSeat & { repo: string }) | null = null;
	const creating = new Map<string, { id: string; command: string }>();
	if (initial.kind === "on") {
		pi.on("tool_result", (event, context) => {
			if (event.toolName !== "bash") return;
			const command = commandFromEvent(event);
			const session = context?.sessionManager?.getSessionId?.();
			const agent = hostAgentName(deps?.env);
			if (!session) return;
			const admitted = creating.get(session);
			if (!admitted || admitted.id !== event.toolCallId) return;
			try {
				if (command === admitted.command && agent) recordCreatedCheckout({ command, result: event, session, seat: agent,
					cwd: context?.cwd ?? cwd, pid, list: deps?.listCheckouts ? (dir) => deps.listCheckouts!(dir) : undefined });
			} catch { /* native checkout metadata still identifies the session when a sidecar cannot be written */ }
			finally { creating.delete(session); }
		});
		// The session manager is available here, before a tool or subagent can
		// create a competing ownership record. Charge the seat at allocation.
		pi.on("session_start", (_event, context) => {
			if (seat !== null) return;
			const agent = hostAgentName(deps?.env);
			const session = context?.sessionManager?.getSessionId?.();
			const identity = agent && session ? { agent, session } : undefined;
			const created = createSeatScratch(initial.root, deps?.seatScratch, identity);
			if ("refuse" in created) {
				console.warn(`fleet-guard: seat scratch unavailable (${created.refuse}); session completions disabled, refusals unchanged`);
				return;
			}
			seat = { dir: created.dir, repo: initial.root, agent: identity?.agent, session: identity?.session };
			applyScratchEnv(created.dir);
		});
	}
	pi.setLabel("fleet-guard");
	const state: SessionRewriteState = { dir: "", aliases: new Map(), createdDirs: new Set(), adopted: [] };
	let unavailableWarned = false;
	const cachedPolicies = new Map<string, FleetPolicyState>([[cwd, initial]]);
	pi.on("tool_call", async (event, context) => {
		if (seat !== null) state.dir = seat.dir;
		const contention = checkContention(event);
		if (contention) return contention;
		const inPlace = checkPlutilInPlace(event);
		if (inPlace) return inPlace;
		const callingCwd = context?.cwd ?? cwd;
		const seatAgent = seat?.agent ?? hostAgentName(deps?.env);
		const callingSession = context?.sessionManager?.getSessionId?.();
		const command = initial.kind === "on" && event.toolName === "bash" ? commandFromEvent(event) : undefined;
		const creation = command === undefined ? undefined : checkoutCreationCommand(command);
		const creationCwd = creation && "cwd" in creation && creation.cwd ? resolve(callingCwd, creation.cwd) : callingCwd;
		const checkoutRefusal = (why: string): FleetGuardBlock => ({ block: true, reason: `fleet-guard OVNFSLEAK1 cap: ${why}; no checkout was created.` });
		if (creation && "refusal" in creation) return checkoutRefusal(creation.refusal);
		const admitCheckout = (): FleetGuardBlock | undefined => {
			if (!creation || command === undefined) return undefined;
			if (!callingSession || !seatAgent || typeof event.toolCallId !== "string") return checkoutRefusal("cannot identify the checkout's calling session and tool call");
			if (creating.has(callingSession)) return checkoutRefusal("another checkout creation is still in progress in this session");
			const listed = deps?.listCheckouts ? deps.listCheckouts(creationCwd) : listOvnfsCheckouts(creationCwd, [creationCwd]);
			if ("unavailable" in listed) {
				const measured = typeof listed.elapsed_ms === "number" ? ` (${(listed.elapsed_ms / 1000).toFixed(1)}s)` : "";
				const why = `${listed.unavailable}${listed.detail ? `: ${listed.detail}` : ""}${measured}`;
				return checkoutRefusal(`cannot list checkouts ${why}; next: run \`ovnfs ls ${creationCwd}\``);
			}
			const decision = checkoutCapDecision({ seat: seatAgent, session: callingSession, rows: listed.rows, cap: deps?.checkoutCap });
			if (!decision.allowed) return checkoutRefusal(`${decision.reason}; land or settle the oldest checkout, or reuse an existing checkout`);
			const ownerDecision = ownerCheckoutCapDecision({ seat: seatAgent, env: guardEnv, home: guardEnv.HOME, cap: deps?.checkoutCap, ownerRoot: deps?.ownerRoot });
			if (!ownerDecision.allowed) {
				const settle = ownerDecision.settleArgv ?? ["ovnfs", "rm", ownerDecision.oldest ?? "the-oldest"];
				return checkoutRefusal(`${ownerDecision.reason}; settle the oldest instance first: ${settle.join(" ")}`);
			}
			if (creation.alternateStore) return checkoutRefusal("use the managed ovnfs store without --state or --mount overrides");
			if (!creation.name) return checkoutRefusal("supply a literal checkout name with --name");
			if (listed.rows.some((row) => row.name === creation.name)) return checkoutRefusal(`checkout ${creation.name} already exists; reuse it or choose another name`);
			creating.set(callingSession, { id: event.toolCallId, command });
			return undefined;
		};
		const seatSession = seat?.session ?? context?.sessionManager?.getSessionId?.();
		// L1: the session-scratch hint only names the seat's repo; a call from another repo
		// gets today's refusal byte-identical.
		const hintDir = seat !== null && (callingCwd === seat.repo || callingCwd.startsWith(`${seat.repo}/`)) ? seat.dir : null;
		const policy = isReadOnlyToolName(event.toolName)
			? (cachedPolicies.get(callingCwd) ?? { kind: "off" } as FleetPolicyState)
			: await fleetPolicyState(callingCwd, [], deps?.policyProbe);
		if (!isReadOnlyToolName(event.toolName)) cachedPolicies.set(callingCwd, policy);
		if (policy.kind === "off") {
			const refusal = checkSystemTemp(event, { cwd: callingCwd, localRoot: localRootOf(context) });
			return withSessionHint(refusal, hintDir) ?? admitCheckout();
		}
		if (policy.kind === "unavailable") {
			// FLEETAPPLIC1 (ompkit-1ra0d.223): the blanket applicability refusal locked the repo —
			// one bad field refused reads and the repair edit too. Fall through to the on-path
			// verdict (reads admitted, hazards still refused; non-repair writes stay refused by
			// write-own's WRITE_OWN_POLICY_UNAVAILABLE), except the marker repair itself is admitted.
			if (!unavailableWarned) {
				unavailableWarned = true;
				context?.ui?.notify?.(`fleet-guard: fleet policy unavailable (${policy.reason}); repair: .omp/fleet.json must be exactly {"enabled": true} or {"enabled": false}`, "info");
			}
			if (await isPolicyRepair(event, callingCwd, localRootOf(context), policy.root)) return undefined;
		}
		// OMP supplies the calling session's mapping (including subagent sharing).
		// No cwd/default-session guess: an absent backing root fails closed for local://.
		// NATIVEPREGRADE1 (ompkit-1ra0d.41): a native child's own spawn-minted name; its holds cover its own writes.
		const childAgentName = context ? nativeIdentity(context as unknown as NativeContext)?.id : undefined;
		// REPOWRITER1: this call's repository-root redirection warnings. They surface once, on an admitted call only; every
		// other warning keeps its prior semantics (reservations and write ownership fall back to console.warn).
		const repoWriterWarnings = new Set<string>();
		const guardContext: FleetGuardContext = { cwd: callingCwd, localRoot: localRootOf(context), ...(childAgentName ? { childAgentName } : {}),
			...(deps?.policyProbe ? { onPolicyProbe: deps.policyProbe } : {}),
			warn: (message) => {
				if (message.startsWith(REPO_WRITER_WARNING_PREFIX)) repoWriterWarnings.add(message);
				// The unreadable-scratch admission notice was never surfaced by this extension; it stays silent.
				else if (!message.startsWith("fleet-guard scratch-is-not-a-home:")) console.warn(message);
			} };
		const withRepoWriterWarnings = (result: GuardRewrite | undefined): GuardRewrite | undefined => {
			if (repoWriterWarnings.size === 0) return result;
			const lines = [...repoWriterWarnings];
			for (const line of lines) context?.ui?.notify?.(line, "warning");
			return { ...result, additionalContext: [result?.additionalContext, ...lines].filter((part) => part).join("\n") };
		};
		const tool = typeof event.toolName === "string" ? event.toolName : "tool";
		// Track scratch-top dirs this admitted call creates (M3); adoption later proves the session made them.
		const trackCreated = (blocked: boolean): void => {
			if (blocked) return;
			if (tool !== "write" && tool !== "edit" && tool !== "bash") return;
			const command = tool === "bash" ? (commandFromEvent(event) ?? (typeof event.input === "string" ? event.input : undefined)) : undefined;
			for (const top of createdScratchTops(tool, command, toolTargetPaths(event.input), callingCwd)) state.createdDirs.add(top);
		};
		if (creation) {
			const refusal = await handleToolCall(event, guardContext);
			return withSessionHint(refusal ?? admitCheckout(), hintDir) ?? withRepoWriterWarnings(undefined);
		}
		if (seat !== null) {
			const adopted = maybeAdoptOwnerless(event, { callingCwd, agent: seatAgent, session: seatSession, createdDirs: state.createdDirs, adoptedDirs: state.adopted });
			if (adopted !== undefined) {
				const recheck = await handleToolCall(event, guardContext);
				if (recheck) return withSessionHint(recheck, hintDir);
				await recordCompletion(seatAgent, tool, adopted, adopted);
				context?.ui?.notify?.(adopted, "info");
				return withRepoWriterWarnings({ additionalContext: adopted });
			}
			const rewritten = await maybeSessionRewrite(event, { callingCwd, localRoot: localRootOf(context), agent: seatAgent, session: seatSession,
				state, recheck: (probe) => handleToolCall(probe, guardContext) });
			if (rewritten !== undefined) {
				trackCreated(false);
				const first = rewritten.additionalContext?.split("\n")[0] ?? "";
				const from = first.slice("AUTO_COMPLETED: ".length).split(" -> ")[0] ?? "";
				await recordCompletion(seatAgent, tool, rewritten.additionalContext ?? "", from);
				context?.ui?.notify?.(rewritten.additionalContext ?? "", "info");
				return withRepoWriterWarnings(rewritten);
			}
			const installed = maybeInstallCheckout(event, { callingCwd });
			if (installed !== undefined) {
				const recheck = await handleToolCall(event, guardContext);
				if (recheck) return withSessionHint(recheck, hintDir);
				trackCreated(false);
				await recordCompletion(seatAgent, tool, installed.additionalContext ?? "", `install:${callingCwd}`, "install-checkout");
				context?.ui?.notify?.(installed.additionalContext ?? "", "info");
				return withRepoWriterWarnings(installed);
			}
		}
		const verdict = await handleToolCall(event, guardContext);
		trackCreated(verdict?.block === true);
		return withSessionHint(verdict, hintDir) ?? withRepoWriterWarnings(undefined);
	});
	// The session that recorded the seat ends it, plus every dir it adopted (same identity and
	// mechanism as the seat dir); a respawn (marker from respawn_seat) hands them on instead.
	pi.on("session_shutdown", async (_event, context) => {
		const ending = context?.sessionManager?.getSessionId?.();
		const agent = hostAgentName(deps?.env);
		const finish = deps?.seatEnd ?? liveSeatEndDeps();
		const seatDeps: SeatEndDeps = {
			env: guardEnv,
			...(guardEnv.HOME === undefined ? {} : { home: guardEnv.HOME }),
			...finish,
		};
		const ownerNames = new Set<string>();
		if (initial.kind === "on" && ending && agent) {
			creating.delete(ending);
			try {
				const settlement = settleSeatCheckouts({ agent, session: ending }, pid, ending, {
					...seatDeps,
					...(deps?.ownerRoot === undefined ? {} : { ownerRoot: deps.ownerRoot }),
					...(deps?.settlementDeps === undefined ? {} : { settleDeps: deps.settlementDeps }),
				});
				for (const outcome of settlement.settled) if (outcome.name !== undefined) ownerNames.add(outcome.name);
				for (const kept of settlement.kept) ownerNames.add(kept.name);
				deps?.observeSettlement?.(settlement);
			} catch { /* leave unreadable or unproved checkouts intact */ }
			try {
				const listed = deps?.listCheckouts ? deps.listCheckouts(context?.cwd ?? cwd) : await listExistingOvnfsCheckouts(context?.cwd ?? cwd);
				const remaining = "unavailable" in listed ? listed : { rows: listed.rows.filter((row) => !ownerNames.has(row.name)) };
				cleanupSessionCheckouts({
					seat: agent, session: ending, list: () => remaining, rm: deps?.rmCheckout,
					preserve: deps?.preserveCheckout ?? defaultPreserveCheckout,
					needsPreserve: needsCheckoutCommitPreservation,
				});
			} catch { /* leave unreadable or unproved checkouts intact */ }
		}
		if (seat === null) return;
		try {
			endSeat({ dir: seat.dir, agent: seat.agent, session: seat.session }, pid, ending, seatDeps);
		} catch { /* a failed disposal leaves the dir for the reaper, as before */ }
		for (const dir of state.adopted) {
			try {
				endSeat({ dir, agent: seat.agent, session: seat.session }, pid, ending, seatDeps);
			} catch { /* a failed disposal leaves the dir for the reaper, as before */ }
		}
	});
}
