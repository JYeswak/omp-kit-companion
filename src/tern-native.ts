// tern-native.ts — the kit's only live Tern surface: reads resolve from
// `tern inspect --json` at use time; writes are exactly `tern send <block>
// paste <text>` + `tern send <block> keys Enter`. Nothing is cached, queued
// or retried: a failed write is reported, never re-driven.

import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseTernJson } from "../extensions/tern-json.ts";
import { gateFleetWake, livesetProject, loadFleetLiveset } from "./fleet-liveset.ts";
import { defaultTernIo, observeTernSeat, ternPaneId } from "./plane-tern.ts";
import type { TernObserverIo, TernSeatBinding } from "./plane-tern.ts";

type TernEnv = Readonly<Record<string, string | undefined>>;
export type NativeInspect = { code: number | null; out: string };
export type TernWindowRefusal = { ok: false; code: "TERN_WINDOW_UNBOUND"; reason: string };
type DesktopWindow = { ok: true; key: string } | TernWindowRefusal;
export type TernWindowScope = { binary: string; key: string | null };
export type WindowInspect<T extends NativeInspect = NativeInspect> = { ok: true; scope: TernWindowScope; snapshot: T } | TernWindowRefusal;

function object(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** The discovery snapshot's panes are not authoritative: only its global clients list is read. */
export function desktopTernWindow(probe: NativeInspect): DesktopWindow {
	if (probe.code !== 0) {
		return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: `tern inspect exited ${probe.code ?? "without a status"}` };
	}
	let root: Record<string, unknown> | null = null;
	try { root = object(parseTernJson(probe.out)); } catch { /* refuse unreadable discovery */ }
	if (!Array.isArray(root?.clients)) return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern returned no readable clients inventory" };
	let key: string | undefined;
	for (const raw of root.clients) {
		const client = object(raw);
		if (client?.kind !== "window" || typeof client.window !== "string" || client.window.includes("\0")) continue;
		const hops = object(client.identity)?.hops;
		if (!Array.isArray(hops) || hops.length !== 1 || object(hops[0])?.method !== "local") continue;
		if (key !== undefined && client.window !== key)
			return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern reports several local desktop windows" };
		key = client.window;
	}
	return key === undefined ? { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern reports no local desktop window" }
		: { ok: true, key };
}

/** `tern inspect --window KEY`, not `tern --window KEY inspect` (launcher). */
export function ternWindowCommand({ binary, key }: TernWindowScope, command: "inspect" | "process" | "send", ...args: string[]): string[] {
	return key === null ? [binary, command, ...args] : [binary, command, "--window", key, ...args];
}

/** Explicit option, then native pane/window selectors. Undefined requires local desktop discovery. */
function selectedWindow(env: TernEnv, explicitKey: string): string | null | undefined {
	if (explicitKey !== "") return explicitKey;
	if (env.TERN_PANE) return null;
	return env.TERN_WINDOW_KEY;
}

export function inspectTernWindow<T extends NativeInspect>(run: (argv: string[]) => T, env: TernEnv = process.env,
	binary = "tern", explicitKey = ""): WindowInspect<T> {
	let key = selectedWindow(env, explicitKey);
	if (key === undefined) {
		const local = desktopTernWindow(run([binary, "inspect", "--json"]));
		if (!local.ok) return local;
		key = local.key;
	}
	const scope = { binary, key };
	return { ok: true, scope, snapshot: run(ternWindowCommand(scope, "inspect", "--json")) };
}

export async function inspectTernWindowAsync<T extends NativeInspect>(run: (argv: string[]) => Promise<T>, env: TernEnv,
	binary = "tern"): Promise<WindowInspect<T>> {
	let key = selectedWindow(env, "");
	if (key === undefined) {
		const local = desktopTernWindow(await run([binary, "inspect", "--json"]));
		if (!local.ok) return local;
		key = local.key;
	}
	const scope = { binary, key };
	return { ok: true, scope: { binary, key }, snapshot: await run(ternWindowCommand(scope, "inspect", "--json")) };
}

/** Native Tern binary: explicit TERN_CTL_BIN, else the kit's install path, else PATH. */
export function ternCtlBin(env: TernEnv = process.env): string {
	const override = env.TERN_CTL_BIN;
	if (typeof override === "string" && override.trim() !== "") return override.trim();
	const home = env.HOME ?? homedir() ?? "";
	return home === "" ? "tern" : `${home}/.local/bin/tern`;
}

export type NativeTurnResult = { ok: true } | { ok: false; stage: "paste" | "keys"; code: number };

/** Write one payload to a live block: paste the text, then submit with Enter. Throws on spawn failure. */
export function sendNativeTurn(run: (argv: string[]) => { code: number; out: string }, block: string, payload: string,
	opts?: { binary?: string; windowKey?: string | null }): NativeTurnResult {
	const scope = { binary: opts?.binary ?? "tern", key: opts?.windowKey ?? null };
	const paste = run(ternWindowCommand(scope, "send", block, "paste", payload));
	if (paste.code !== 0) return { ok: false, stage: "paste", code: paste.code };
	const keys = run(ternWindowCommand(scope, "send", block, "keys", "Enter"));
	if (keys.code !== 0) return { ok: false, stage: "keys", code: keys.code };
	return { ok: true };
}

// --- Payload classification (plain string ops; no pattern engine) ---

export function isBareGoalDirective(text: string): boolean {
	const trimmed = text.trimStart();
	if (!trimmed.startsWith("/goal")) return false;
	const after = trimmed.slice("/goal".length);
	if (after !== "" && !/^\s/.test(after)) return false;
	const verb = after.trimStart().split(/\s+/, 1)[0] ?? "";
	return verb !== "set" && verb !== "pause" && verb !== "resume" && verb !== "drop";
}

export type TernPayloadKind =
	| { kind: "message" }
	| { kind: "goal-set"; objective: string }
	| { kind: "slash" }
	| { kind: "shell-escape"; command: string };

export function classifyTernPayload(text: string): TernPayloadKind {
	const trimmed = text.trim();
	if (trimmed.startsWith("!")) return { kind: "shell-escape", command: trimmed.slice(trimmed.startsWith("!!") ? 2 : 1).trim() };
	if (trimmed.startsWith("$")) {
		const sigil = trimmed.startsWith("$$") ? 2 : 1;
		if (trimmed.length > sigil) {
			const code = trimmed.charCodeAt(sigil);
			if (code === 32 || (code >= 9 && code <= 13)) return { kind: "shell-escape", command: trimmed.slice(sigil).trim() };
		}
	}
	if (!trimmed.startsWith("/")) return { kind: "message" };
	const space = trimmed.search(/[ \t\n\v\f\r]/);
	if (space < 0 || trimmed.slice(0, space) !== "/goal") return { kind: "slash" };
	const args = trimmed.slice(space).trim();
	const verbEnd = args.search(/[ \t\n\v\f\r]/);
	if (verbEnd < 0 || args.slice(0, verbEnd) !== "set") return { kind: "slash" };
	const objective = args.slice(verbEnd).trim();
	return objective ? { kind: "goal-set", objective } : { kind: "slash" };
}

/** Upper bound on scanned payload bytes; sends are short, this bounds work. */
export const MAX_PAYLOAD_SCAN = 65536;

// Command-word anchor: wire start, a shell separator, or sudo. Leading text
// that is not a separator keeps prose quiet ('never pkill ...' passes).
// Global flags with values (-S socket, -L name, ...) are skipped as pairs;
// a socket literally named kill-server reads as flag value, not the command.
const LEAD = String.raw`(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()\n]\s*|\bsudo\s+)`;
const TMUX_KILL_SERVER = new RegExp(LEAD + String.raw`tmux(?![\w-])(?:\s+-[SLTFCf]\s+\S+|\s+--[A-Za-z][\w-]*=\S+|\s+-[A-Za-z]+)*\s+kill-server(?![\w-])`);
const PATTERN_KILL = new RegExp(LEAD + String.raw`(?:pkill|killall)(?![\w-])`);
const RM_WORD = new RegExp(LEAD + String.raw`rm(?![\w-])`);

export type PayloadRuleId =
	| "send-payload-tmux-kill-server"
	| "send-payload-pattern-kill"
	| "send-payload-rmrf-critical";

function isCriticalTarget(token: string): boolean {
	const t = token.endsWith("/") && token.length > 1 ? token.slice(0, -1) : token;
	return t === "~" || t === "~/*" || t === "/" || t === "/*" || t === "$HOME" || t === "$HOME/*";
}

function rmRfCritical(segment: string): boolean {
	// segment starts just after the anchored `rm` word: flags then targets, cut at the next shell separator.
	const tokens = segment.split(/\s+/).filter((t) => t.length > 0);
	const flagLetters: string[] = [];
	let i = 0;
	for (; i < tokens.length; i++) {
		const t = tokens[i]!;
		if (/^-[A-Za-z]+$/.test(t) && !t.startsWith("--")) {
			flagLetters.push(t.slice(1));
			continue;
		}
		break;
	}
	const flags = flagLetters.join("").toLowerCase();
	return flags.includes("r") && flags.includes("f") && tokens.slice(i).some(isCriticalTarget);
}

/** Refuse a payload that would execute if typed into a shell. Only applied when the target pane is not proven to run the seat runtime. */
export function refuseShellPayload(message: string): { rule: PayloadRuleId } | null {
	const text = message.length > MAX_PAYLOAD_SCAN ? message.slice(0, MAX_PAYLOAD_SCAN) : message;
	if (TMUX_KILL_SERVER.test(text)) return { rule: "send-payload-tmux-kill-server" };
	if (PATTERN_KILL.test(text)) return { rule: "send-payload-pattern-kill" };
	RM_WORD.lastIndex = 0;
	const m = RM_WORD.exec(text);
	if (m !== null) {
		const segment = text.slice(m.index + m[0].length).split(/[;&|()\n]/)[0] ?? "";
		if (rmRfCritical(segment)) return { rule: "send-payload-rmrf-critical" };
	}
	return null;
}

// --- Native delivery ---

/** Caller-declared seat posture; any stated bad value refuses with zero sends. */
export interface TernSendGate {
	paused?: boolean; custodyDisabled?: boolean; pullEnabled?: boolean; admitted?: boolean; insight?: boolean;
}

export interface TernDeliverResult {
	status: "OK" | "PENDING_CONSUME" | "NOT_DELIVERED" | "REFUSED";
	marker: string;
	sends: number;
	sessionFile: string | null;
	offset: number | null;
	drop_path: string | null;
	detail: string;
	code: string;
}

export type FirstSeatGoalResult = Omit<TernDeliverResult, "marker" | "drop_path">;

type ValidPayload = { kind: "message" | "goal-set"; objective: string } | { code: string; detail: string };

/** Shared shape refusal: blank, bare-goal, slash and shell-escape payloads never send. */
function validatePayload(text: string): ValidPayload {
	if (!text.trim()) return { code: "EMPTY_PAYLOAD", detail: "blank text is never sent; zero sends" };
	const kind = classifyTernPayload(text);
	if (kind.kind === "slash") {
		return { code: isBareGoalDirective(text) ? "GOAL_REQUIRES_SET_FORM" : "SLASH_UNPROVABLE",
			detail: "goal delivery requires /goal set BODY; other slash controls never send; zero sends" };
	}
	if (kind.kind === "shell-escape") return { code: "OMP_SHELL_ESCAPE", detail: "payload would run in the seat composer; zero sends" };
	return { kind: kind.kind, objective: kind.kind === "goal-set" ? kind.objective : "" };
}

// --- Bead admission (Kernel inv 4: beads are the execution substrate) ---

/**
 * Tracker id shape across the fleet's .beads stores (72k ids checked):
 * `<prefix>-<seg>[-<seg>...][.<n>...]`, e.g. ompkit-xa5s, cfs-9yrif,
 * core8-h9l.31, beads_rust-abc. Matched against a whole whitespace token so
 * URLs and paths (`https://x/y-z`, `src/kit-flywheel.ts`) never qualify.
 */
export const BEAD_ID = /^[a-z][a-z0-9_]*(?:-[a-z0-9]+)+(?:\.[0-9]+)*$/;
const TOKEN_EDGE = /^[(\[{"'`<]+|[)\]}"'`>,;:!?.]+$/g;

/**
 * Kernel inv 4: beads are the execution substrate. A work dispatch is a
 * message whose first token is `D` (docs/DISPATCH.md pane line
 * `D AM<id> <slug>`) or that has a line starting `queue:`. The AM id token is
 * a mail reference and never counts; every other token scans, so a known-prefix
 * bead id in the slug position (or in the AM slot) counts as the citation.
 * The names after `queue:` do not count.
 */
export function dispatchBeads(message: string, knownPrefixes?: ReadonlySet<string>): { dispatch: boolean; bead_ids: string[] } {
	const lines = message.split("\n");
	const dLine = /^\s*D /.test(message);
	const queue = lines.some((line) => /^\s*queue:/.test(line));
	const bead_ids: string[] = [];
	lines.forEach((line, index) => {
		let tokens = line.trim().split(/\s+/);
		if (index === 0 && dLine) {
			// SENDBIND1: skip only the D marker and mail ids. A known-prefix
			// bead id in the slug (or AM) slot counts below.
			tokens = tokens.filter((token, tokenIndex) => tokenIndex === 0 || !/^AM[0-9]+$/.test(token.replace(TOKEN_EDGE, "")));
		}
		const queueAt = tokens.findIndex((token) => token.startsWith("queue:"));
		if (queueAt >= 0) tokens = tokens.slice(0, queueAt);
		for (const token of tokens) {
			const bare = token.replace(TOKEN_EDGE, "");
			if (!BEAD_ID.test(bare) || bead_ids.includes(bare)) continue;
			// Shape alone admits ordinary hyphenated words (follow-up, one-line, diff-check0).
			if (!knownPrefixes?.has(bare.slice(0, bare.indexOf("-")))) continue;
			bead_ids.push(bare);
		}
	});
	return { dispatch: dLine || queue, bead_ids };
}

/** A tracker's id prefix: an uncommented `issue_prefix:` in .beads/config.yaml, else the first issue id's prefix. */
export function trackerPrefix(beadsDir: string): string | null {
	try {
		const config = readFileSync(join(beadsDir, "config.yaml"), "utf8");
		const configured = /^issue_prefix:[ \t]*"?([a-z][a-z0-9_]*)"?[ \t]*$/m.exec(config)?.[1];
		if (configured) return configured;
	} catch {}
	try {
		const head = readFileSync(join(beadsDir, "issues.jsonl"), "utf8").slice(0, 65_536);
		const id = /"id":"([a-z][a-z0-9_]*)-/.exec(head)?.[1];
		return id ?? null;
	} catch {
		return null;
	}
}

function nearestBeads(start: string): string | null {
	for (let dir = start; ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".beads"))) return join(dir, ".beads");
		if (dirname(dir) === dir) return null;
	}
}

/**
 * Prefixes of the trackers this send can be about: OMP_KIT_BEAD_PREFIXES
 * (comma list), every repo in the fleet-watch config, and the nearest tracker
 * above each given directory (sender and target pane). Empty when none is found;
 * dispatchBeads then admits no id at all.
 */
export function fleetBeadPrefixes(env: TernEnv, dirs: readonly string[]): Set<string> {
	const prefixes = new Set<string>();
	for (const name of (env.OMP_KIT_BEAD_PREFIXES ?? "").split(",")) if (/^[a-z][a-z0-9_]*$/.test(name.trim())) prefixes.add(name.trim());
	const home = env.HOME ?? "";
	const configPath = env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "omp-kit", "fleet-watch.json");
	const repos: string[] = [];
	try {
		const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { sessions?: { repo?: unknown }[] };
		for (const session of parsed.sessions ?? []) if (typeof session.repo === "string") repos.push(session.repo);
	} catch {}
	for (const beads of [...repos.map(repo => join(repo, ".beads")), ...dirs.map(nearestBeads)]) {
		if (!beads) continue;
		const prefix = trackerPrefix(beads);
		if (prefix) prefixes.add(prefix);
	}
	return prefixes;
}

export interface BeadAdmission { dispatch: boolean; bead_ids: string[]; no_bead_reason: string | null; required: boolean; detail: string }

/** One bead-citation admission for every send path: a work dispatch must cite a bead id of a known tracker, or carry
 * an explicit reason. `dirs` names the sender and target cwds whose trackers supply the prefixes. */
export function beadAdmission(message: string, known: ReadonlySet<string> | undefined, env: TernEnv,
	noBeadReason: string | undefined, dirs: () => string[]): BeadAdmission {
	const isDispatch = dispatchBeads(message).dispatch;
	const prefixes = !isDispatch ? new Set<string>() : known ?? fleetBeadPrefixes(env, dirs().filter((dir) => dir.startsWith("/")));
	const { dispatch, bead_ids } = dispatchBeads(message, prefixes);
	const no_bead_reason = dispatch && bead_ids.length === 0 ? noBeadReason?.trim() || null : null;
	return { dispatch, bead_ids, no_bead_reason, required: dispatch && bead_ids.length === 0 && !no_bead_reason,
		detail: `work dispatch cites no bead id${prefixes.size ? ` (tracker prefixes: ${[...prefixes].sort().join(", ")})` : ""}; nothing was sent` };
}

function writeDropCopy(dropDir: string, session: string, pane: string, marker: string, text: string): string {
	mkdirSync(dropDir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const safePane = pane.replace(/[^A-Za-z0-9]+/g, "_");
	const path = join(dropDir, `${session}-${safePane}-${stamp}-${marker}.md`);
	const body = `# undelivered seat write\n\n- session: ${session}\n- pane: ${pane}\n- marker: ${marker}\n- at: ${new Date().toISOString()}\n\n${text}\n`;
	writeFileSync(path, body, { encoding: "utf8", mode: 0o600 });
	return path;
}

type ProofScan = { ok: true; offset: number } | { ok: false };

/** Bytes appended after the submit cursor prove a goal set on an active goal record carrying the exact objective, a plain message on its marker. A goal carrying clocks proves only when created after the submit with updatedAt === createdAt (native creation); a restored or resumed older goal re-journaled now never proves. */
function scanProof(newText: string, key: SubmitKey, baseOffset: number, notBeforeMs: number): ProofScan {
	let at = 0;
	for (const line of newText.split("\n")) {
		const start = baseOffset + at;
		at += line.length + 1;
		const trimmed = line.trim();
		if (trimmed === "") continue;
		if (key.kind === "message") {
			if (trimmed.includes(key.marker)) return { ok: true, offset: start + line.indexOf(key.marker) };
			continue;
		}
		let record: unknown = null;
		try { record = JSON.parse(trimmed); } catch { /* prose lines never prove a goal */ }
		const rec = object(record);
		const goal = object(object(rec?.data)?.goal);
		if (!rec || rec.mode !== "goal" || goal?.status !== "active" || goal.objective !== key.objective) continue;
		const created = goal.createdAt, updated = goal.updatedAt;
		if (created !== undefined || updated !== undefined) {
			if (typeof created !== "number" || !Number.isSafeInteger(created) || created < notBeforeMs || updated !== created) continue;
		} else if (typeof rec.timestamp === "string" && Date.parse(rec.timestamp) < notBeforeMs) continue;
		return { ok: true, offset: start };
	}
	return { ok: false };
}

export type DeliverWait = (ms: number) => Promise<void>;

const defaultWait: DeliverWait = async (ms) => {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
};

/** What a submit must find past its cursor: a goal set on the exact objective, a plain message on its marker. */
interface SubmitKey { kind: "message" | "goal-set"; marker: string; objective: string }

/** Poll the session file until this submit's effect appears or the bound lapses. */
async function pollSubmitProof(input: { read: () => Promise<string | null>; cursorBytes: number; key: SubmitKey;
	notBeforeMs: number; pollMs: number; deadlineMs: number; wait: DeliverWait; fixedWait: boolean }): Promise<ProofScan> {
	const started = performance.now();
	let elapsed = 0;
	for (;;) {
		let current: string | null = null;
		try { current = await input.read(); } catch { current = null; }
		if (current !== null && current.length >= input.cursorBytes) {
			const proof = scanProof(current.slice(input.cursorBytes), input.key, input.cursorBytes, input.notBeforeMs);
			if (proof.ok) return proof;
		}
		if (!input.fixedWait) elapsed = performance.now() - started;
		if (elapsed >= input.deadlineMs) break;
		const interval = Math.min(input.pollMs, input.deadlineMs - elapsed);
		await input.wait(interval);
		elapsed += interval;
	}
	return { ok: false };
}

type SubmitOutcome =
	| { ok: true; offset: number; detail: string }
	| { ok: false; code: "SEND_AMBIGUOUS" | "GOAL_NOT_ADOPTED" | "PROOF_TIMEOUT"; detail: string };

/** IMSGLIVE1: a pending consume that actually dispatched (proof pending at the seat's next turn boundary). */
export function ternSteerQueued(status: string, code: string): boolean {
	return status === "PENDING_CONSUME" && (code === "PROOF_TIMEOUT" || code === "GOAL_NOT_ADOPTED");
}

/** Paste + Enter, then prove from the session file. The wording names whose file proves. */
async function submitAndProve(args: { run: (argv: string[]) => { code: number; out: string }; block: string;
	payload: string; binary: string; windowKey: string | null; read: () => Promise<string | null>; cursorBytes: number;
	key: SubmitKey; where: string; pollMs: number; deadlineMs: number; wait: DeliverWait;
	fixedWait: boolean }): Promise<SubmitOutcome> {
	try {
		const turn = sendNativeTurn(args.run, args.block, args.payload, { binary: args.binary, windowKey: args.windowKey });
		if (!turn.ok) {
			return { ok: false, code: "SEND_AMBIGUOUS",
				detail: `submit ${turn.stage} exited nonzero; effect unknown; proof never attempted` };
		}
	} catch (error) {
		return { ok: false, code: "SEND_AMBIGUOUS",
			detail: `submit threw (${error instanceof Error ? error.message : String(error)}); effect unknown; proof never attempted` };
	}
	// The submit cursor is a timestamp: a restored or resumed older entry already on disk must not prove this send.
	const notBeforeMs = Date.now();
	const proof = await pollSubmitProof({ read: args.read, cursorBytes: args.cursorBytes, key: args.key,
		notBeforeMs, pollMs: args.pollMs, deadlineMs: args.deadlineMs, wait: args.wait, fixedWait: args.fixedWait });
	if (proof.ok) return { ok: true, offset: proof.offset,
		detail: args.key.kind === "goal-set"
			? `goal adopted at offset ${proof.offset} in the ${args.where}`
			: `marker proven at offset ${proof.offset} in the ${args.where}` };
	return { ok: false, code: args.key.kind === "goal-set" ? "GOAL_NOT_ADOPTED" : "PROOF_TIMEOUT",
		detail: args.key.kind === "goal-set"
			? "goal unproven: no adopted goal after the submit; effect unknown"
			: `proof never completed on the ${args.where}; effect unknown` };
}

function failDeliver(code: string, detail: string): TernDeliverResult {
	return { status: "REFUSED", marker: "", sends: 0, sessionFile: null, offset: null, drop_path: null, detail, code };
}

/** Write one payload to a bound Tern seat and prove its effect from the seat's own session file: prechecks send zero text on refusal, and a submit whose effect stays unproven keeps sends: 1 with a recovery copy, never a silent OK. */
export async function deliverToTernSeat(input: { seat: TernSeatBinding; text: string; dropDir: string;
	io: TernObserverIo; gate?: TernSendGate;
	/** Plan-bound effects are rechecked after observation, before the submit. */
	beforeEffect?: () => { code: string; detail: string } | null;
	/** Kernel inv 4: a work dispatch (first token `D`, or a `queue:` line) must cite a bead id of a known tracker unless the caller records why. */
	noBeadReason?: string; knownPrefixes?: ReadonlySet<string>;
	env?: NodeJS.ProcessEnv; pollMs?: number; deadlineMs?: number; wait?: DeliverWait }): Promise<TernDeliverResult> {
	const gate = input.gate ?? {};
	const wait = input.wait ?? defaultWait;
	const pollMs = input.pollMs ?? 1000;
	const deadlineMs = input.deadlineMs ?? 20_000;
	const valid = validatePayload(input.text);
	if ("code" in valid) return failDeliver(valid.code, valid.detail);
	for (const [stated, code, detail] of [
		[gate.paused === true, "GATE_PAUSED", "seat is paused; zero sends"],
		[gate.custodyDisabled === true, "GATE_CUSTODY_DISABLED", "seat custody disabled; zero sends"],
		[gate.pullEnabled === false, "GATE_PULL_DISABLED", "pullEnabled is false; zero sends"],
		[gate.admitted === false, "GATE_UNADMITTED", "seat is unadmitted; zero sends"],
		[gate.insight === true, "GATE_INSIGHT", "INSIGHT seat; zero sends"],
	] as Array<[boolean, string, string]>) if (stated) return failDeliver(code, detail);
	const beads = beadAdmission(input.text, input.knownPrefixes, input.env ?? process.env, input.noBeadReason,
		() => [process.cwd(), input.seat.cwd]);
	if (beads.required) return failDeliver("BEAD_REQUIRED", beads.detail);
	const paneId = typeof input.seat.session === "string" && input.seat.session.trim() !== ""
		? ternPaneId(input.seat.pane)
		: null;
	if (paneId === null)
		return failDeliver("PLANE_SEAT_UNBOUND", "seat needs a configured session and an exact decimal block id or tern:<id>; zero sends");
	const liveset = loadFleetLiveset(input.env);
	const address = { seat: `tern:${paneId}`, project: livesetProject(input.seat.cwd) };
	const precheck = gateFleetWake(liveset, address, { action: "send", provisional: true });
	if (precheck) return failDeliver(precheck.code, precheck.detail);

	let observation;
	try {
		observation = await observeTernSeat(input.seat, input.io, { env: input.env });
	} catch {
		return failDeliver("OBSERVATION_UNKNOWN", "seat observation threw; zero sends");
	}
	if (observation.state === "DEAD") return failDeliver("SEAT_DEAD", "seat pane is dead; zero sends");
	if (observation.state === "UNKNOWN") {
		const reason = observation.reason;
		return failDeliver(reason === "PLANE_SEAT_UNBOUND" || reason === "TERN_WINDOW_UNBOUND"
			|| reason === "SEAT_REBOUND" || reason === "SEAT_CWD_MISMATCH" ? reason : "OBSERVATION_UNKNOWN",
			`seat not observable (${reason ?? "unknown"}); zero sends`);
	}
	const steerable = valid.kind === "message";
	if (observation.state === "BUSY" && !steerable)
		return failDeliver("SEAT_BUSY", "seat is working but not provably idle; zero sends");
	if (observation.sessionFile === null)
		return failDeliver("OBSERVATION_UNKNOWN", "seat has no observable session file; zero sends");
	const sessionFile = observation.sessionFile;
	const observedAgent = observation.fg?.agentName ?? null;
	if (observation.fg?.name !== "omp") {
		const rule = refuseShellPayload(input.text);
		if (rule) return failDeliver(rule.rule, "destructive payload to a pane not proven to run the seat runtime; zero sends");
	}
	const target = { seat: `tern:${paneId}`, project: livesetProject(observation.fg?.cwd ?? input.seat.cwd), agent: observedAgent };
	if (!liveset.issue) {
		const bound = gateFleetWake(liveset, target, { action: "send" });
		if (bound) return failDeliver(bound.code, bound.detail);
	}
	const refusal = input.beforeEffect?.();
	if (refusal) return failDeliver(refusal.code, refusal.detail);

	// `kit-send-<12 hex>`: the seat journal carries it inside a message payload.
	const marker = `kit-send-${randomBytes(6).toString("hex")}`;
	const kind = valid.kind === "goal-set" ? "goal-set" : "message";
	const payload = valid.kind === "goal-set" ? input.text.trim() : `${input.text.trim()}\n[${marker}]`;
	const key: SubmitKey = { kind, marker, objective: valid.kind === "goal-set" ? valid.objective : "" };
	let before: string | null = null;
	try { before = input.io.readSessionFile(sessionFile); } catch { before = null; }
	const cursorBytes = before === null ? 0 : before.length;
	const binary = ternCtlBin(input.env ?? process.env);
	const scopeKey = input.seat.windowKey.trim() === "" ? null : input.seat.windowKey.trim();
	const outcome = await submitAndProve({ run: (argv) => input.io.run(argv), block: paneId, payload, binary,
		windowKey: scopeKey,
		read: async () => {
			let current: string | null = null;
			try { current = input.io.readSessionFile(sessionFile); } catch { return null; }
			return current !== null && current.length >= cursorBytes ? current : null;
		},
		cursorBytes, key, where: "seat session file", pollMs, deadlineMs, wait, fixedWait: input.wait !== undefined });
	if (outcome.ok) {
		return { status: "OK", marker, sends: 1, sessionFile, offset: outcome.offset, drop_path: null,
			detail: outcome.detail, code: "PROVEN" };
	}
	return { status: "PENDING_CONSUME", marker, sends: 1, sessionFile, offset: null,
		drop_path: input.beforeEffect ? null : writeDropCopy(input.dropDir, input.seat.session, input.seat.pane, marker, input.text),
		detail: outcome.detail, code: outcome.code };
}

/** First goal for a brand-new seat whose session file does not exist yet: paste with Enter into the virgin seat, prove from the new session file, refuse when a session file is already on disk or proof does not arrive. */
export async function deliverFirstSeatGoal(input: { seat: Omit<TernSeatBinding, "windowKey"> & { windowKey?: string };
	text: string; io?: TernObserverIo;
	observe?: (seat: TernSeatBinding, io: TernObserverIo) => Promise<{ sessionFile: string | null }>;
	noBeadReason?: string; knownPrefixes?: ReadonlySet<string>; env?: NodeJS.ProcessEnv;
	pollMs?: number; deadlineMs?: number; wait?: DeliverWait }): Promise<FirstSeatGoalResult> {
	const io = input.io ?? defaultTernIo();
	const windowKey = typeof input.seat.windowKey === "string" ? input.seat.windowKey.trim() : "";
	const seat: TernSeatBinding = { session: input.seat.session, pane: input.seat.pane, windowKey, cwd: input.seat.cwd };
	const observe = input.observe ?? (async (seat, io) => {
		try { return { sessionFile: (await observeTernSeat(seat, io)).sessionFile }; }
		catch { return { sessionFile: null }; }
	});
	const fail = (code: string, detail: string, sessionFile: string | null = null): FirstSeatGoalResult =>
		({ status: "REFUSED", sends: 0, sessionFile, offset: null, detail, code });
	const valid = validatePayload(input.text);
	if ("code" in valid) return fail(valid.code, valid.detail);
	const beads = beadAdmission(input.text, input.knownPrefixes, input.env ?? process.env, input.noBeadReason,
		() => [process.cwd(), input.seat.cwd]);
	if (beads.required) return fail("BEAD_REQUIRED", beads.detail);
	if (typeof seat.session !== "string" || !seat.session.trim() || typeof seat.pane !== "string") {
		return fail("PLANE_SEAT_UNBOUND", "seat needs a configured session and pane; zero sends");
	}
	const block = ternPaneId(seat.pane);
	if (block === null) return fail("PLANE_SEAT_UNBOUND", "seat pane must be an exact decimal block id or tern:<id>; zero sends");
	let known: string | null;
	try {
		known = (await observe(seat, io)).sessionFile;
	} catch {
		return fail("OBSERVATION_UNKNOWN", "seat observation failed; zero sends");
	}
	if (known !== null) {
		let existing: string | null = null;
		try { existing = io.readSessionFile(known); } catch { existing = null; }
		if (existing !== null) {
			return fail("FIRST_SEAT_TAKEN", "seat already has a session file; set its goal through the project goal path; zero sends", known);
		}
		try {
			lstatSync(known);
			return fail("FIRST_SEAT_TAKEN", "seat already has an unreadable session file; zero sends", known);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				return fail("SESSION_FILE_UNAVAILABLE", "cannot establish that the seat's session file is absent; zero sends", known);
			}
		}
	}
	// `kit-send-<12 hex>`: the seat journal carries it inside a message payload.
	const marker = `kit-send-${randomBytes(6).toString("hex")}`;
	const kind = valid.kind === "goal-set" ? "goal-set" : "message";
	const payload = valid.kind === "goal-set" ? input.text.trim() : `${input.text.trim()}\n[${marker}]`;
	const key: SubmitKey = { kind, marker, objective: valid.kind === "goal-set" ? valid.objective : "" };
	let path: string | null = known;
	const outcome = await submitAndProve({ run: (argv) => io.run(argv), block, payload,
		binary: ternCtlBin(), windowKey: windowKey || null,
		read: async () => {
			try {
				const seen = (await observe(seat, io)).sessionFile;
				if (seen !== null) path = seen;
			} catch { /* keep the last known path; an unobservable seat proves nothing new */ }
			if (path === null) return null;
			try { return io.readSessionFile(path); } catch { return null; }
		},
		cursorBytes: 0, key, where: "new session file", pollMs: input.pollMs ?? 50,
		deadlineMs: input.deadlineMs ?? 20_000, wait: input.wait ?? defaultWait, fixedWait: input.wait !== undefined });
	if (outcome.ok) {
		return { status: "OK", sends: 1, sessionFile: path, offset: outcome.offset,
			detail: outcome.detail, code: "PROVEN" };
	}
	return { status: "PENDING_CONSUME", sends: 1, sessionFile: path, offset: null,
		detail: outcome.detail, code: outcome.code };
}
