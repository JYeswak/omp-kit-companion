/**
 * kit-seat-identity: every OMP session gets and keeps a readable seat name with no env, no Tern, no Board and
 * no question to the user. Resolution order is:
 *   1. AGENT_NAME when set and shaped like a seat name;
 *   2. the name stored for this OMP session id in <state-root>/seat-names/<session-key>.json;
 *   3. the parent session's stored name when the session header carries continuationOf;
 *   4. a new two-word name, stored atomically for this session and shown once in one line.
 * Existing per-pane files (~/.local/state/omp-seat/pane-<pane> and
 * ~/.config/agent-mail/identity/<dir>/tern-<pane>) are imported once into a session's own stored name; an already
 * stored name is never overwritten. A corrupt or unreadable store never refuses: the session works with a new name
 * and says so. The result is placed in AGENT_NAME, which every guard, hook and child process reads.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultStateRootPath, ensureStateRootDir } from "../src/state-root.ts";

/**
 * Seat names: 1-64 chars, start and end alphanumeric, hyphens interior only
 * (fleet worker seats are Name-wN; PUSHIDENTITY1 ompkit-a5wrc). This proves name
 * shape only, not Board registration or authorization.
 */
const NAME = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;
/** The one seat-shape judge: both the pane-file gate and the br-author export use it, so they cannot drift. */
export function validName(name: string): boolean {
	return name.length <= 64 && NAME.test(name);
}
const PANE = /^[0-9]{1,20}$/;
const SAFE_SESSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SESSION_HEAD_BYTES = 64 * 1024;
const SEAT_NAME_BYTES = 4096;
const ADJECTIVES = "Amber Ashen Azure Brisk Bright Calm Cedar Cobalt Coral Crimson Dapper Dawn Dusty Eager Ember Fable Fern Frosty Gentle Golden Granite Hazel Honey Indigo Ivory Jade Jolly Keen Lively Lucky Maple Mellow Midnight Misty Mossy Nimble Noble Ochre Olive Opal Orange Pearl Pepper Playful Quiet Rapid Raven Red Rustic Sable Sandy Scarlet Serene Silver Slate Sleek Soft Solar Sparkling Spotted Steady Still Sunny Swift Tame Tidy Timber Tiny Topaz Tulip Twilight Umber Velvet Verdant Violet Warm Willow Wintry Zesty".split(" ");
const NOUNS = "Badger Bear Beaver Bison Bobcat Camel Canary Cobra Condor Cougar Coyote Crane Crow Deer Dolphin Dove Duck Eagle Elk Falcon Ferret Finch Fox Gecko Goat Goose Gull Hare Hawk Heron Hippo Horse Ibex Ibis Jay Kestrel Koala Lark Lemur Leopard Llama Loon Lynx Magpie Marten Merlin Mink Moose Moth Newt Ocelot Otter Owl Panda Panther Parrot Pelican Penguin Pigeon Puma Quail Rabbit Raccoon Ram Robin Salmon Seal Shark Sheep Shrike Sparrow Stag Stork Swan Tiger Toad Toucan Trout Turtle Viper Walrus Weasel Whale Wolf Wombat Wren Yak Zebra".split(" ");

/** Pane identity file body: `{"name":"X"}` (current writer) or one bare name (legacy). */
function fileName(path: string): string | null {
	try {
		if (!lstatSync(path).isFile()) return null;
		const text = readFileSync(path, "utf8").trim();
		if (text.startsWith("{")) {
			const value: unknown = JSON.parse(text);
			const name = value !== null && typeof value === "object" ? (value as Record<string, unknown>).name : undefined;
			return typeof name === "string" ? name.trim() : null;
		}
		return text.split("\n")[0]?.trim() ?? null;
	} catch {
		return null;
	}
}

export type SeatName = { kind: "kept" | "set"; name: string } | { kind: "none"; why: string };

/** The name this pane's identity files give, without touching env. Kept for the CLI's pane-based resolution. */
export function paneSeatName(env: Record<string, string | undefined>, home: string): SeatName {
	const existing = env.AGENT_NAME?.trim();
	if (existing) return { kind: "kept", name: existing };
	const pane = env.TERN_PANE?.trim() ?? "";
	if (!PANE.test(pane)) return { kind: "none", why: "no Tern pane" };
	const root = join(home, ".config", "agent-mail", "identity");
	let dirs: string[];
	try { dirs = readdirSync(root); } catch { return { kind: "none", why: "no identity directory" }; }
	const names = new Map<string, string>();
	for (const dir of dirs) {
		const name = fileName(join(root, dir, `tern-${pane}`));
		if (name === null) continue;
		if (!validName(name)) return { kind: "none", why: `malformed name in ${dir}/tern-${pane}` };
		const folded = name.toLowerCase();
		const recorded = names.get(folded);
		// Choose a recorded spelling independently of directory enumeration order.
		if (recorded === undefined || name < recorded) names.set(folded, name);
	}
	if (names.size === 0) return { kind: "none", why: `no identity file for tern-${pane}` };
	if (names.size > 1) return { kind: "none", why: `tern-${pane} is bound to ${[...names.values()].join(", ")}` };
	return { kind: "set", name: [...names.values()][0]! };
}

/**
 * BRAUTHOR1 (ompkit-poiha): br records the author of a comment as --author, else --actor, else BD_ACTOR, else BEADS_ACTOR, else the OS
 * user; AGENT_NAME is not read. A seat that wrote `br comments add` without a flag was stored as the OS user (41 of about 290 comments
 * since 2026-11-23T00:00Z in the skill-library-growth tracker read as Joshua's, 10 confirmed another seat's), and the verify path and
 * chief ticks read comment authors. With the seat's name known, name it for br too, in the process every tool call inherits. A
 * BD_ACTOR or BEADS_ACTOR the seat already set is never replaced; with no valid AGENT_NAME nothing is set, so a human shell keeps
 * br's own default.
 */
export function exportBrAuthor(env: Record<string, string | undefined>): void {
	const name = env.AGENT_NAME?.trim();
	if (name === undefined || !validName(name)) return;
	for (const key of ["BD_ACTOR", "BEADS_ACTOR"]) if (!env[key]?.trim()) env[key] = name;
}

/** Imported legacy pane names from both old stores; ambiguous, malformed or absent names resolve none. */
function legacyPaneName(env: Record<string, string | undefined>, home: string): SeatName {
	const pane = env.TERN_PANE?.trim() ?? "";
	if (!PANE.test(pane)) return { kind: "none", why: "no Tern pane" };
	const names = new Map<string, string>();
	let malformed = false;
	const add = (name: string): void => {
		if (!validName(name)) { malformed = true; return; }
		const folded = name.toLowerCase();
		const recorded = names.get(folded);
		if (recorded === undefined || name < recorded) names.set(folded, name);
	};
	const identityRoot = join(home, ".config", "agent-mail", "identity");
	try {
		for (const dir of readdirSync(identityRoot)) {
			const name = fileName(join(identityRoot, dir, `tern-${pane}`));
			if (name !== null) add(name);
		}
	} catch { /* no legacy identity tree */ }
	const stateName = fileName(join(home, ".local", "state", "omp-seat", `pane-${pane}`));
	if (stateName !== null) add(stateName);
	if (malformed) return { kind: "none", why: `malformed legacy name for tern-${pane}` };
	if (names.size === 0) return { kind: "none", why: `no legacy identity file for tern-${pane}` };
	if (names.size > 1) return { kind: "none", why: `tern-${pane} is bound to ${[...names.values()].join(", ")}` };
	return { kind: "set", name: [...names.values()][0]! };
}

export interface SessionHeaderIdentity { id: string | null; continuationOf: string | null }

/** The OMP session header's id and continuationOf, from a bounded head read; null when absent or unreadable. */
export function readSessionHeaderIdentity(path: string | undefined): SessionHeaderIdentity | null {
	if (!path) return null;
	try {
		if (!lstatSync(path).isFile()) return null;
		const fd = openSync(path, "r");
		let text = "";
		try {
			const buffer = Buffer.alloc(SESSION_HEAD_BYTES);
			const read = readSync(fd, buffer, 0, SESSION_HEAD_BYTES, 0);
			text = buffer.subarray(0, Math.max(0, read)).toString("utf8");
		} finally {
			closeSync(fd);
		}
		const lines = text.split("\n");
		for (const line of lines.slice(0, 24)) {
			if (!line) continue;
			let raw: unknown;
			try { raw = JSON.parse(line); } catch { break; }
			if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
			const record = raw as Record<string, unknown>;
			if (record.type !== "session") continue;
			const id = typeof record.id === "string" && record.id.trim() !== "" ? record.id.trim() : null;
			const continuationOf = typeof record.continuationOf === "string" && record.continuationOf.trim() !== ""
				? record.continuationOf.trim() : null;
			return { id, continuationOf };
		}
		return null;
	} catch {
		return null;
	}
}

export type StoredSeatName =
	| { kind: "ok"; name: string }
	| { kind: "absent" }
	| { kind: "corrupt"; why: string };

function errorCode(error: unknown): string {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return typeof code === "string" && code !== "" ? code : error instanceof Error ? error.message : String(error);
}

function sessionKey(sessionId: string): string {
	return SAFE_SESSION.test(sessionId) ? sessionId : createHash("sha256").update(sessionId).digest("hex");
}

/** One small JSON file per OMP session id under <state-root>/seat-names/. */
export function seatNameStorePath(stateRoot: string, sessionId: string): string {
	return join(stateRoot, "seat-names", `${sessionKey(sessionId)}.json`);
}

function readStoredNameFile(path: string): StoredSeatName {
	let stat;
	try {
		stat = lstatSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return { kind: "absent" };
		return { kind: "corrupt", why: `unreadable: ${errorCode(error)}` };
	}
	if (stat.isSymbolicLink() || !stat.isFile()) return { kind: "corrupt", why: "not a regular file" };
	if (stat.size > SEAT_NAME_BYTES) return { kind: "corrupt", why: "file too large" };
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		return { kind: "corrupt", why: `unreadable: ${errorCode(error)}` };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { kind: "corrupt", why: "corrupt JSON" };
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { kind: "corrupt", why: "corrupt record" };
	const name = (raw as Record<string, unknown>).name;
	if (typeof name !== "string") return { kind: "corrupt", why: "missing name" };
	const trimmed = name.trim();
	if (!validName(trimmed)) return { kind: "corrupt", why: "malformed name" };
	return { kind: "ok", name: trimmed };
}

function storedNameSet(stateRoot: string): Set<string> {
	const names = new Set<string>();
	let entries: string[];
	try {
		entries = readdirSync(join(stateRoot, "seat-names"));
	} catch {
		return names;
	}
	for (const entry of entries) {
		if (!entry.endsWith(".json")) continue;
		const stored = readStoredNameFile(join(stateRoot, "seat-names", entry));
		if (stored.kind === "ok") names.add(stored.name.toLowerCase());
	}
	return names;
}

function generateSeatName(taken: ReadonlySet<string>, random: (size: number) => Buffer): string {
	for (let attempt = 0; attempt < 64; attempt++) {
		const bytes = random(8);
		const name = `${ADJECTIVES[bytes.readUInt32BE(0) % ADJECTIVES.length]!}${NOUNS[bytes.readUInt32BE(4) % NOUNS.length]!}`;
		if (!taken.has(name.toLowerCase())) return name;
	}
	for (const adjective of ADJECTIVES) {
		for (const noun of NOUNS) {
			const name = `${adjective}${noun}`;
			if (!taken.has(name.toLowerCase())) return name;
		}
	}
	return `${ADJECTIVES[0]!}${NOUNS[0]!}`;
}

function writeStoredName(
	stateRoot: string,
	env: Record<string, string | undefined>,
	home: string,
	sessionId: string,
	name: string,
	random: (size: number) => Buffer,
): { ok: true; name: string } | { ok: false; why: string } {
	const directory = join(stateRoot, "seat-names");
	try {
		ensureStateRootDir(stateRoot, { env, home, keepExisting: true });
		ensureStateRootDir(directory, { env, home, keepExisting: true });
		const path = seatNameStorePath(stateRoot, sessionId);
		const temporary = join(directory, `.${sessionKey(sessionId)}.${process.pid}.${random(6).toString("hex")}.tmp`);
		let fd: number | null = null;
		try {
			fd = openSync(temporary, "wx", 0o600);
			writeSync(fd, JSON.stringify({ schema: 1, session_id: sessionId, name }));
			closeSync(fd);
			fd = null;
			const existing = readStoredNameFile(path);
			if (existing.kind === "ok") {
				try { unlinkSync(temporary); } catch { /* best-effort cleanup */ }
				return { ok: true, name: existing.name };
			}
			renameSync(temporary, path);
			return { ok: true, name };
		} catch (error) {
			if (fd !== null) { try { closeSync(fd); } catch { /* best-effort cleanup */ } }
			try { unlinkSync(temporary); } catch { /* best-effort cleanup */ }
			return { ok: false, why: errorCode(error) };
		}
	} catch (error) {
		return { ok: false, why: errorCode(error) };
	}
}

export type SeatNameSource = "kept" | "stored" | "parent" | "legacy" | "generated";

export interface ResolvedSeatName {
	name: string;
	source: SeatNameSource;
	notice?: string;
	noticeKey: string;
	sessionId: string | null;
}

export interface ResolveSeatNameOptions {
	home?: string;
	stateRoot?: string;
	sessionId?: string;
	sessionFile?: string;
	/** An AGENT_NAME value this extension set itself and may re-resolve against the real session. */
	skipAgentName?: string;
	random?: (size: number) => Buffer;
}

/** The name already stored for this session id (from PI_SESSION_ID or the PI_SESSION_FILE header), else null. */
export function storedSessionSeatName(
	env: Record<string, string | undefined>,
	options: { home?: string; stateRoot?: string } = {},
): string | null {
	const home = options.home ?? homedir();
	let stateRoot: string;
	try {
		stateRoot = options.stateRoot ?? defaultStateRootPath(env, home);
	} catch {
		stateRoot = join(home, ".local", "state", "omp-kit");
	}
	const sessionFile = env.PI_SESSION_FILE?.trim() || undefined;
	const header = sessionFile ? readSessionHeaderIdentity(sessionFile) : null;
	const sessionId = env.PI_SESSION_ID?.trim() || header?.id || "";
	if (sessionId === "") return null;
	const stored = readStoredNameFile(seatNameStorePath(stateRoot, sessionId));
	return stored.kind === "ok" ? stored.name : null;
}

/** Resolve this session's seat name in the order the extension documents; never throws and never refuses. */
export function resolveSeatName(env: Record<string, string | undefined>, options: ResolveSeatNameOptions = {}): ResolvedSeatName {
	const home = options.home ?? homedir();
	let stateRoot: string;
	try {
		stateRoot = options.stateRoot ?? defaultStateRootPath(env, home);
	} catch {
		stateRoot = join(home, ".local", "state", "omp-kit");
	}
	const random = options.random ?? randomBytes;
	const existing = env.AGENT_NAME?.trim();
	if (existing && validName(existing) && existing !== options.skipAgentName) {
		return { name: existing, source: "kept", noticeKey: "kept", sessionId: null };
	}
	const sessionFile = options.sessionFile?.trim() || env.PI_SESSION_FILE?.trim() || undefined;
	const header = sessionFile ? readSessionHeaderIdentity(sessionFile) : null;
	const sessionId = options.sessionId?.trim() || env.PI_SESSION_ID?.trim() || header?.id || "";
	const legacy = legacyPaneName(env, home);
	if (sessionId !== "") {
		const noticeKey = sessionKey(sessionId);
		const stored = readStoredNameFile(seatNameStorePath(stateRoot, sessionId));
		if (stored.kind === "ok") return { name: stored.name, source: "stored", noticeKey, sessionId };
		const problems: string[] = [];
		if (stored.kind === "corrupt") problems.push(`store ${stored.why}`);
		if (stored.kind === "absent") {
			if (legacy.kind === "set") {
				const wrote = writeStoredName(stateRoot, env, home, sessionId, legacy.name, random);
				if (wrote.ok) return { name: wrote.name, source: "legacy", noticeKey, sessionId };
				const line = `kit-seat-identity: seat-name store could not save imported name (${wrote.why}); this session is ${legacy.name}`;
				return { name: legacy.name, source: "legacy", notice: line, noticeKey, sessionId };
			}
			const parentId = header?.continuationOf?.trim() ?? "";
			if (parentId !== "" && parentId !== sessionId) {
				const parent = readStoredNameFile(seatNameStorePath(stateRoot, parentId));
				if (parent.kind === "ok") {
					const wrote = writeStoredName(stateRoot, env, home, sessionId, parent.name, random);
					return { name: wrote.ok ? wrote.name : parent.name, source: "parent", noticeKey, sessionId };
				}
				if (parent.kind === "corrupt") problems.push(`parent store ${parent.why}`);
			}
		}
		const generated = generateSeatName(storedNameSet(stateRoot), random);
		const wrote = writeStoredName(stateRoot, env, home, sessionId, generated, random);
		const name = wrote.ok ? wrote.name : generated;
		if (!wrote.ok) problems.push(`store write failed: ${wrote.why}`);
		const notice = problems.length > 0
			? `kit-seat-identity: ${problems.join("; ")}; this session is ${name} (new seat name)`
			: `kit-seat-identity: this session is ${name} (new seat name)`;
		return { name, source: "generated", notice, noticeKey, sessionId };
	}
	if (legacy.kind === "set") return { name: legacy.name, source: "legacy", noticeKey: "process", sessionId: null };
	const name = generateSeatName(storedNameSet(stateRoot), random);
	return {
		name,
		source: "generated",
		notice: `kit-seat-identity: this session is ${name} (new seat name)`,
		noticeKey: "process",
		sessionId: null,
	};
}

export interface SeatIdentityContext {
	sessionManager?: { getSessionId?(): string; getSessionFile?(): string | undefined };
	ui?: { notify?(message: string, type?: string): void };
}

export interface SeatIdentityApi {
	on?(event: string, handler: (event: unknown, ctx?: SeatIdentityContext) => unknown): void;
}

export interface SeatIdentityDeps {
	env?: Record<string, string | undefined>;
	home?: string;
	stateRoot?: string;
	sessionId?: string;
	sessionFile?: string;
	notify?: (line: string) => void;
	random?: (size: number) => Buffer;
}

/**
 * Load-time entrypoint. Resolves immediately from AGENT_NAME, session env (PI_SESSION_ID/PI_SESSION_FILE) or the
 * legacy pane files, and re-resolves on session_start from the native session manager when the load-time process
 * had no session identity yet. The new-name notice is shown once per process/session.
 */
export default async function kitSeatIdentity(pi: unknown, deps: SeatIdentityDeps = {}): Promise<void> {
	const env = deps.env ?? process.env;
	const home = deps.home ?? homedir();
	const api = pi !== null && typeof pi === "object" && typeof (pi as SeatIdentityApi).on === "function"
		? pi as SeatIdentityApi : null;
	let uiNotify: ((message: string, type?: string) => void) | null = null;
	let selfSet: string | null = null;
	let loadSessionId: string | null = null;
	let pending: { key: string; line: string } | null = null;
	const shown = new Set<string>();
	const emit = (line: string): void => {
		const oneLine = line.replace(/\s+/g, " ").trim();
		if (oneLine === "") return;
		if (deps.notify) deps.notify(oneLine);
		else if (uiNotify) uiNotify(oneLine, "info");
		else console.warn(oneLine);
	};
	const commit = (resolved: ResolvedSeatName): void => {
		if (env.AGENT_NAME?.trim() !== resolved.name) env.AGENT_NAME = resolved.name;
		if (resolved.source !== "kept") selfSet = resolved.name;
		if (resolved.sessionId !== null) loadSessionId = resolved.sessionId;
		exportBrAuthor(env);
	};
	const initial = resolveSeatName(env, {
		home, stateRoot: deps.stateRoot, sessionId: deps.sessionId, sessionFile: deps.sessionFile, random: deps.random,
	});
	commit(initial);
	if (initial.notice) {
		if (api) pending = { key: initial.noticeKey, line: initial.notice };
		else if (!shown.has(initial.noticeKey)) {
			shown.add(initial.noticeKey);
			emit(initial.notice);
		}
	}
	api?.on?.("session_start", (_event, ctx) => {
		uiNotify = typeof ctx?.ui?.notify === "function" ? ctx.ui.notify.bind(ctx.ui) : null;
		let ctxId: string | undefined;
		let ctxFile: string | undefined;
		try { ctxId = ctx?.sessionManager?.getSessionId?.(); } catch { ctxId = undefined; }
		try { ctxFile = ctx?.sessionManager?.getSessionFile?.(); } catch { ctxFile = undefined; }
		const header = ctxFile ? readSessionHeaderIdentity(ctxFile) : null;
		const resolvedCtxId = ctxId?.trim() || header?.id?.trim() || null;
		const shouldResolve = (resolvedCtxId !== null || ctxFile !== undefined)
			&& (loadSessionId === null || (resolvedCtxId !== null && resolvedCtxId !== loadSessionId));
		if (shouldResolve) {
			const resolved = resolveSeatName(env, {
				home, stateRoot: deps.stateRoot, sessionId: resolvedCtxId ?? undefined, sessionFile: ctxFile,
				skipAgentName: selfSet ?? undefined, random: deps.random,
			});
			commit(resolved);
			pending = resolved.notice ? { key: resolved.noticeKey, line: resolved.notice } : null;
		}
		if (pending !== null) {
			if (!shown.has(pending.key)) {
				shown.add(pending.key);
				emit(pending.line);
			}
			pending = null;
		}
	});
}
