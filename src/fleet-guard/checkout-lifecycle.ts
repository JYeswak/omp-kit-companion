import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { ensureStateRootDir } from "../state-root.ts";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runSync } from "../kitlib/run.ts";
import { isValidCheckoutName, type OvnfsCheckoutRow } from "../ovnfs-checkouts.ts";
import { activeStampsForSeat, CHECKOUT_OWNER_CAP, checkoutOwnerRoot, checkoutSettleArgv, readOwnerStamps } from "../checkout-owners.ts";
import type { OwnWorkEntry } from "../checkout-settle.ts";
import { executedShellCommands, type ShellInspection, type ShellWord } from "./git.ts";

export const CHECKOUT_STAMP_SCHEMA = 1;
export const CHECKOUT_CREATION_CAP_DEFAULT = 8;

export interface CheckoutStamp {
	schema: 1;
	name: string;
	path: string;
	source: string;
	base?: string;
	seat: string;
	session: string;
	pid: number;
	start?: string;
	bead?: string;
	purpose: string;
	created: string;
	expected: "land" | "discard";
	state: "active" | "removed" | "preserved";
	lease?: string;
}

export interface CheckoutPreserveResult {
	ok: boolean;
	ref?: string;
	bundle?: string;
	archiveDir?: string;
	reason?: string;
}

export interface CheckoutPreserveContext {
	archiveRoot: string;
	sourceRepo: string;
	now: number;
	base?: string;
}

export type CheckoutPreserver = (row: OvnfsCheckoutRow, ctx: CheckoutPreserveContext) => CheckoutPreserveResult;
export type CheckoutList = { rows: OvnfsCheckoutRow[] } | { unavailable: string; elapsed_ms?: number; detail?: string };

interface CheckoutLifecycleDeps {
	home?: string;
	env?: Record<string, string | undefined>;
	now?: number;
	list: () => CheckoutList;
	preserve?: CheckoutPreserver;
	needsPreserve?: (row: OvnfsCheckoutRow) => boolean;
	archiveRoot?: string;
	rm?: (name: string) => boolean;
}

export interface CheckoutCleanupResult {
	removed: string[];
	kept: { name: string; reason: string }[];
	preserved: string[];
	own_work_list: OwnWorkEntry[];
}

export interface CheckoutCapDecision {
	allowed: boolean;
	reason?: string;
	oldest?: string;
	active: number;
	cap: number;
}

type StampOpts = { home?: string; env?: Record<string, string | undefined> };

function stateHome(home: string, env: Record<string, string | undefined>): string {
	const xdg = env.XDG_STATE_HOME;
	return xdg && xdg.trim() !== "" ? join(xdg, "omp-kit") : join(home, ".local", "state", "omp-kit");
}

export function checkoutStampPath(name: string, opts: StampOpts = {}): string {
	if (!isValidCheckoutName(name)) throw new Error("invalid checkout name");
	return join(stateHome(opts.home ?? homedir(), opts.env ?? process.env), "checkouts", `${name}.json`);
}

export function readCheckoutStamp(name: string, opts: StampOpts = {}): CheckoutStamp | null {
	try {
		const parsed = JSON.parse(readFileSync(checkoutStampPath(name, opts), "utf8")) as Partial<CheckoutStamp>;
		if (parsed === null || typeof parsed !== "object" || parsed.schema !== CHECKOUT_STAMP_SCHEMA || typeof parsed.name !== "string" || parsed.name !== name) return null;
		return parsed as CheckoutStamp;
	} catch {
		return null;
	}
}

export function writeCheckoutStamp(stamp: CheckoutStamp, opts: StampOpts = {}): string {
	const path = checkoutStampPath(stamp.name, opts);
	// The checkout already exists when its stamp is written: an older, wider state root must not fail the caller here.
	ensureStateRootDir(dirname(path), { keepExisting: true });
	const tmp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(stamp, null, 1)}\n`, { mode: 0o600, flag: "wx" });
	try {
		renameSync(tmp, path);
	} catch (error) {
		unlinkSync(tmp);
		throw error;
	}
	return path;
}

function currentStamp(row: OvnfsCheckoutRow, opts: StampOpts): CheckoutStamp | null {
	const stamp = readCheckoutStamp(row.name, opts);
	if (stamp === null || stamp.path !== row.path || stamp.source !== row.source) return null;
	if (row.session !== null && stamp.session !== row.session) return null;
	const created = Date.parse(row.created ?? "");
	return Number.isFinite(created) && created === Date.parse(stamp.created) ? stamp : null;
}

function ownedBySession(row: OvnfsCheckoutRow, stamp: CheckoutStamp | null, seat: string, session: string): boolean {
	return stamp !== null
		? stamp.session === session && stamp.seat === seat && stamp.state === "active"
		: row.session === session;
}

export function checkoutCapDecision(args: {
	seat: string;
	session: string;
	rows: OvnfsCheckoutRow[];
	home?: string;
	env?: Record<string, string | undefined>;
	cap?: number;
}): CheckoutCapDecision {
	const cap = args.cap ?? CHECKOUT_CREATION_CAP_DEFAULT;
	let active = 0;
	let oldest: OvnfsCheckoutRow | undefined;
	let oldestAt = Infinity;
	for (const row of args.rows) {
		if (!ownedBySession(row, currentStamp(row, args), args.seat, args.session)) continue;
		active++;
		const at = Date.parse(row.created ?? "");
		if (oldest === undefined || at < oldestAt) {
			oldest = row;
			oldestAt = Number.isFinite(at) ? at : Infinity;
		}
	}
	if (active < cap) return { allowed: true, active, cap };
	const release = oldest ? checkoutSettleArgv(oldest.name).join(" ") : "ovnfs rm <oldest>";
	return {
		allowed: false,
		reason: `checkout creation cap ${cap} reached for seat ${args.seat} (session ${args.session}): ${active}/${cap} active; oldest: ${oldest?.name ?? "unknown"}; release it with: ${release}`,
		oldest: oldest?.name,
		active,
		cap,
	};
}

export interface OwnerCheckoutCapDecision extends CheckoutCapDecision {
	oldestInstance?: string;
	settleArgv?: string[];
}

/**
 * OVNFS-GUARD1: admission for raw managed creation comes from the .1 schema-1 owner stamps,
 * capped per enrolled seat at CHECKOUT_OWNER_CAP; the refusal names the oldest instance and
 * its exact settle argv. Unreadable owner state refuses rather than admitting over the cap.
 */
export function ownerCheckoutCapDecision(args: {
	seat: string;
	home?: string;
	env?: Record<string, string | undefined>;
	cap?: number;
	ownerRoot?: string;
	occupied?: ReadonlySet<string>;
}): OwnerCheckoutCapDecision {
	const cap = args.cap ?? CHECKOUT_OWNER_CAP;
	let root: string;
	try {
		root = args.ownerRoot ?? checkoutOwnerRoot({ home: args.home ?? homedir(), xdgStateHome: args.env?.XDG_STATE_HOME });
	} catch (error) {
		return { allowed: false, reason: `owner stamp state unavailable (${error instanceof Error ? error.message.slice(0, 120) : "invalid home"})`, active: 0, cap };
	}
	const read = readOwnerStamps(root);
	if (read.invalid.length > 0) {
		return { allowed: false, reason: `owner stamp state unreadable: ${read.invalid.slice(0, 4).join(", ")}`, active: 0, cap };
	}
	const active = activeStampsForSeat(read.stamps, args.seat, args.occupied);
	if (active.length < cap) return { allowed: true, active: active.length, cap };
	const oldest = active[0]!;
	return {
		allowed: false,
		reason: `checkout creation cap ${cap} reached for seat ${args.seat} via owner stamps; oldest: ${oldest.name}`,
		oldest: oldest.name,
		oldestInstance: oldest.instance,
		active: active.length,
		cap,
		settleArgv: checkoutSettleArgv(oldest.name),
	};
}

function removeOvnfsCheckout(row: OvnfsCheckoutRow): boolean {
	if (row.touched === null || typeof row.id !== "string" || row.id === "") return false;
	const run = runSync(["ovnfs", "rm", row.name, "--if-id", row.id, "--if-touched", row.touched],
		{ cwd: row.source, deadline_s: 60, max_output_bytes: 1 << 20 });
	return run.rc === 0 && !run.timed_out && !run.killed;
}

export function cleanupSessionCheckouts(args: CheckoutLifecycleDeps & { seat: string; session: string }): CheckoutCleanupResult {
	const now = args.now ?? Date.now();
	const listed = args.list();
	const removed: string[] = [];
	const kept: { name: string; reason: string }[] = [];
	const preserved: string[] = [];
	const ownWorkList: OwnWorkEntry[] = [];
	if ("unavailable" in listed) return { removed, kept: [{ name: "*", reason: `list-${listed.unavailable}` }], preserved, own_work_list: ownWorkList };
	for (const row of listed.rows) {
		const stamp = currentStamp(row, args);
		if (!ownedBySession(row, stamp, args.seat, args.session)) continue;
		let needsPreserve: boolean;
		try {
			needsPreserve = row.dirty || args.needsPreserve?.(row) === true;
		} catch {
			kept.push({ name: row.name, reason: "custody-unknown" });
			continue;
		}
		if (needsPreserve) {
			// Chief rule 32305: own work is never archived or removed at exit; retain it in place
			// with one shared own_work_list entry. Only a proven-clean checkout may remove.
			kept.push({ name: row.name, reason: "own-work-list" });
			const created = Date.parse(row.created ?? "");
			const ageHours = Number.isFinite(created) ? Math.max(0, now - created) / 3_600_000 : 0;
			ownWorkList.push({
				name: row.name,
				path: row.path,
				source: row.source,
				age_hours: Math.round(ageHours * 100) / 100,
				lines_not_on_main: null,
				diff_paths: row.dirty ? 1 : 0,
				ticket: stamp?.bead ?? null,
				last_author_seat: stamp?.seat ?? null,
				owner_instance: null,
				owner_pid: stamp?.pid ?? null,
				reason: "own-work-list",
			});
			continue;
		}
		let ok = false;
		try { ok = args.rm ? args.rm(row.name) : removeOvnfsCheckout(row); } catch { /* keep the checkout */ }
		if (!ok) {
			kept.push({ name: row.name, reason: "rm-failed" });
			continue;
		}
		removed.push(row.name);
		if (stamp !== null) {
			try { writeCheckoutStamp({ ...stamp, state: "removed" }, args); } catch { /* stamp is advisory after rm */ }
		}
	}
	return { removed, kept, preserved, own_work_list: ownWorkList };
}

const GLOBAL_VALUES = { "-state": true, "-mount": true, "-color": true };
const NEW_VALUES = { "-name": true, "-n": true, "-from": true, "-base": true, "-rev": true, "-take": true, "-rule": true };
const GLOBAL_FLAGS = { "-json": true, "-q": true, "-quiet": true };
const READ_ONLY_OVNFS = { ls: true, status: true, diff: true, version: true, help: true };
const OPAQUE_LAUNCHERS = {
	xargs: true, parallel: true, find: true, sudo: true, env: true, eval: true, builtin: true,
	trap: true, alias: true, nice: true, nohup: true, timeout: true, time: true,
	sh: true, bash: true, zsh: true, dash: true, ksh: true, source: true, ".": true,
	node: true, bun: true, deno: true, python: true, python3: true, ruby: true, perl: true,
};

function optionKey(word: string, eq: number): string {
	return word.slice(word.startsWith("--") ? 1 : 0, eq === -1 ? word.length : eq);
}

function ovnfsSubcommand(argv: readonly ShellWord[]): number | undefined {
	for (let i = 1; i < argv.length; i++) {
		const { text: word, expanded } = argv[i]!;
		if (expanded) break;
		const eq = word.indexOf("=");
		const flag = optionKey(word, eq);
		if (Object.hasOwn(GLOBAL_VALUES, flag)) {
			if (eq === -1) i++;
		} else if (!Object.hasOwn(GLOBAL_FLAGS, flag)) {
			return word.startsWith("-") ? undefined : i;
		}
	}
	return undefined;
}

type CheckoutInvocation = { name: string | undefined; alternateStore: boolean; cwd?: string };
const COMPLEX_CREATION = { refusal: "run one standalone `ovnfs new --name <name>` per Bash call" };
const SHELL_CONTROL = /[;&|(){}<>$`\\\r\n]/;
const CREATION_HINT = /(?:^|[\s='"`({;|&,])(?:new|--?name|-n|--?state|--?mount)(?=$|[\s='"`)};|&,])/;
const OVNFS_MENTION = /(?:^|[^A-Za-z0-9_])ovnfs(?=$|[^A-Za-z0-9_])|ovnf[?{]|ovn\{fs/;

function commandHasCreationHint(words: readonly string[], executable: string): boolean {
	// `[ -n value ]` and `test -n value` are shell predicates, not checkout creation.
	if (executable === "[" || executable === "test") return false;
	return CREATION_HINT.test(words.join(" "));
}

function namedCreation(words: readonly string[], sub: number): CheckoutInvocation | typeof COMPLEX_CREATION {
	let name: string | undefined;
	let alternateStore = false;
	let positional = false;
	for (let i = 1; i < words.length; i++) {
		if (i === sub) continue;
		const word = words[i]!;
		if (word === "--") {
			if (words.length - i - 1 > (positional ? 0 : 1)) return COMPLEX_CREATION;
			break;
		}
		if (word === "-" || !word.startsWith("-")) {
			if (positional) return COMPLEX_CREATION;
			positional = true;
			continue;
		}
		const eq = word.indexOf("=");
		const flag = optionKey(word, eq);
		if (Object.hasOwn(GLOBAL_FLAGS, flag)) continue;
		if (!Object.hasOwn(GLOBAL_VALUES, flag) && !Object.hasOwn(NEW_VALUES, flag)) return COMPLEX_CREATION;
		const value = eq === -1 ? words[++i] : word.slice(eq + 1);
		if (value === undefined) return COMPLEX_CREATION;
		if (flag === "-state" || flag === "-mount") alternateStore = true;
		if (flag === "-name" || flag === "-n") name = value;
	}
	return { name: name && isValidCheckoutName(name) ? name : undefined, alternateStore };
}

function newCreation(words: readonly string[], argv: readonly ShellWord[]): CheckoutInvocation | typeof COMPLEX_CREATION | undefined {
	if (argv.some((word) => word.expanded) || basename(words[0] ?? "") !== "ovnfs") return undefined;
	const sub = ovnfsSubcommand(argv);
	if (sub === undefined || words[sub] !== "new") return undefined;
	return namedCreation(words, sub);
}

function cdCreation(parsed: ShellInspection | { refusal: string }): CheckoutInvocation | typeof COMPLEX_CREATION | undefined {
	if ("refusal" in parsed || parsed.commands.length !== 2 || parsed.assignments.length > 0 || parsed.writes.length > 0) return undefined;
	const [first, second] = parsed.commands;
	if (first.words.length !== 2 || first.words[0] !== "cd" || first.argv.some((word) => word.expanded)) return undefined;
	const cwd = first.words[1]!;
	if (!cwd || cwd.startsWith("-")) return undefined;
	const creation = newCreation(second.words, second.argv);
	if (!creation || "refusal" in creation) return creation;
	return { ...creation, cwd };
}

function envChdirCreation(parsed: ShellInspection | { refusal: string }): CheckoutInvocation | typeof COMPLEX_CREATION | undefined {
	if ("refusal" in parsed || parsed.commands.length !== 1 || parsed.assignments.length > 0 || parsed.writes.length > 0) return undefined;
	const command = parsed.commands[0]!;
	if (command.argv.some((word) => word.expanded)) return undefined;
	let words = command.words;
	let offset: number;
	let cwd: string | undefined;
	if (words[0]?.startsWith("--chdir=")) {
		cwd = words[0].slice("--chdir=".length); offset = 1;
	} else if (words[0] === "--chdir") {
		cwd = words[1]; offset = 2;
	} else return undefined;
	if (!cwd || cwd.startsWith("-")) return undefined;
	words = words.slice(offset);
	const creation = newCreation(words, command.argv.slice(offset));
	if (!creation || "refusal" in creation) return creation;
	return { ...creation, cwd };
}

export function checkoutCreationCommand(command: string): CheckoutInvocation | typeof COMPLEX_CREATION | undefined {
	const parsed = executedShellCommands(command);
	const hasCreationHint = CREATION_HINT.test(command);
	const mentionsOvnfs = OVNFS_MENTION.test(command);
	if ("refusal" in parsed) return mentionsOvnfs && hasCreationHint ? COMPLEX_CREATION : undefined;
	const cd = cdCreation(parsed);
	if (cd) return cd;
	const envChdir = envChdirCreation(parsed);
	if (envChdir) return envChdir;

	const single = parsed.commands.length === 1 && parsed.assignments.length === 0 ? parsed.commands[0] : undefined;
	if (single && !single.argv.some((word) => word.expanded)) {
		const binary = single.words[0]!;
		const executable = basename(binary);
		const trimmed = command.trim();
		const first = trimmed.split(/[ \t]/, 1)[0];
		const direct = first === binary || first === `'${binary}'` || first === `"${binary}"`;
		if (direct && executable === "ovnfs" && !SHELL_CONTROL.test(trimmed)) {
			const sub = ovnfsSubcommand(single.argv);
			if (sub !== undefined) {
				const verb = single.words[sub]!;
				if (verb === "new") return namedCreation(single.words, sub);
				if (Object.hasOwn(READ_ONLY_OVNFS, verb)) return undefined;
			} else if (!hasCreationHint) return undefined;
		}
		// A lone literal print is data, unlike an interpreter, trap or pipeline.
		if (direct && parsed.writes.length === 0 && (executable === "echo" || executable === "printf")) return undefined;
	}

	// Refuse only an actual parsed creation or an execution-capable launcher that carries one;
	// inert mentions in data or dynamic commands without ovnfs stay not-applicable.
	for (const { words, argv } of parsed.commands) {
		const binary = argv[0]!;
		const executable = basename(binary.text);
		if (executable === "ovnfs") {
			const sub = ovnfsSubcommand(argv);
			if (sub === undefined || words[sub] === "new") return COMPLEX_CREATION;
			continue;
		}
		const dynamic = binary.expanded || (binary.text.includes("{") && binary.text.includes("}"));
		const launcher = Object.hasOwn(OPAQUE_LAUNCHERS, executable);
		const flagLauncher = binary.text.startsWith("-");
		const perCommandHint = commandHasCreationHint(words, executable);
		if (dynamic && (perCommandHint || (mentionsOvnfs && hasCreationHint))) return COMPLEX_CREATION;
		if (launcher && (perCommandHint || (mentionsOvnfs && hasCreationHint))) return COMPLEX_CREATION;
		if (flagLauncher && mentionsOvnfs && hasCreationHint &&
			(argv.some((word) => word.expanded) || argv.some((word) => word.text.includes("ovnfs"))))
			return COMPLEX_CREATION;
	}
	return undefined;
}

export function checkoutStampFromTool(args: {
	name: string;
	path: string;
	source: string;
	seat: string;
	session: string;
	pid: number;
	start?: string;
	base?: string;
	bead?: string;
	purpose?: string;
	now?: number;
}): CheckoutStamp {
	return {
		schema: CHECKOUT_STAMP_SCHEMA,
		name: args.name,
		path: args.path,
		source: args.source,
		...(args.base ? { base: args.base } : {}),
		seat: args.seat,
		session: args.session,
		pid: args.pid,
		...(args.start ? { start: args.start } : {}),
		...(args.bead ? { bead: args.bead } : {}),
		purpose: args.purpose ?? "build",
		created: new Date(args.now ?? Date.now()).toISOString(),
		expected: "land",
		state: "active",
	};
}
