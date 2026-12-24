/**
 * checkout-census-probe: production probes and CLI for OVNFS-CENSUS1 (ompkit-4ssfue.5).
 * Inventory is one `ovnfs ls --json`; liveness is one process list plus fresh seat records read once;
 * private commits are bounded per ended row and unknown on timeout; sizes run only with --sizes.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { checkoutOwnerRoot, readOwnerStamps, type CheckoutOwnerStampV1 } from "./checkout-owners.ts";
import { checkoutArchiveRoot, sizeCheckoutBytes } from "./checkout-reap.ts";
import { readReapState } from "./checkout-reap-service.ts";
import { isAncestorOf } from "./checkout-settle-broker.ts";
import { run as runAsync, runSync, type RunResult } from "./kitlib/run.ts";
import { defaultRunner, LSOF_TIMEOUT_MS, snapshotClear, takeLsofSnapshot } from "./scratch.ts";
import { serviceHome } from "./service.ts";
import {
	censusDoctorFinding, censusStatePath, censusStateRoot, chiefStateDir, collectCensus, readCensusBaseline,
	validateCensusSnapshot, writeCensusBaseline, writeCensusSignal,
	type CensusInput, type CensusListRow, type CensusSnapshot, type ServiceReceipt, type TerminalReceipt,
} from "./checkout-census.ts";

const SEAT_FRESH_MS = 1000;
const ROW_GIT_DEADLINE_S = 0.25;
const BASE_GIT_DEADLINE_S = 1;
const MAX_PRIVATE_OIDS = 100;
const PROBE_WORKERS = 16;
const OID_PATTERN = /^[0-9a-f]{40}$/;

type InventoryRow = CensusListRow & { base?: string | null };
type Liveness = { pids: Set<number> | null; sessions: Set<string>; repos: string[]; fresh: number; occupied: Set<string> | null };
type GitResult = { ok: true; text: string } | { ok: false; unknown: boolean };

function childEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	return env;
}

function gitReadSync(argv: readonly string[], deadline_s: number): GitResult {
	try {
		const run = runSync(argv, { deadline_s, max_output_bytes: 256 * 1024, env: childEnv() });
		if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return { ok: false, unknown: true };
		return { ok: true, text: new TextDecoder().decode(run.stdout) };
	} catch { return { ok: false, unknown: true }; }
}

async function gitReadAsync(argv: readonly string[], deadline_s: number): Promise<GitResult> {
	try {
		const run = await runAsync(argv, { deadline_s, max_output_bytes: 256 * 1024, env: childEnv() });
		if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return { ok: false, unknown: true };
		return { ok: true, text: new TextDecoder().decode(run.stdout) };
	} catch { return { ok: false, unknown: true }; }
}

export function readCensusInventory(cwd: string): { rows: InventoryRow[] } | { unavailable: string } {
	let run: RunResult;
	try {
		run = runSync(["ovnfs", "ls", "--json"], { cwd, deadline_s: 3, max_output_bytes: 16 * 1024 * 1024, env: childEnv() });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { unavailable: /ENOENT|not found|No such file/.test(message) ? "absent" : "unavailable" };
	}
	if (run.timed_out || run.killed || run.truncated || run.rc !== 0) return { unavailable: "unavailable" };
	let parsed: unknown;
	try { parsed = JSON.parse(new TextDecoder().decode(run.stdout)); } catch { return { unavailable: "unavailable" }; }
	const list = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray((parsed as { checkouts?: unknown }).checkouts)
		? (parsed as { checkouts: unknown[] }).checkouts
		: Array.isArray(parsed) ? parsed : null;
	if (list === null) return { unavailable: "unavailable" };
	const rows: InventoryRow[] = [];
	for (const entry of list) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const record = entry as Record<string, unknown>;
		if (typeof record.name !== "string" || record.name === "") continue;
		const path = typeof record.path === "string" ? record.path : record.name;
		const source = typeof record.source === "string" ? record.source : "";
		rows.push({
			name: record.name, id: typeof record.id === "string" ? record.id : null,
			path, source, dirty: record.dirty === true,
			created: typeof record.created === "string" ? record.created : null,
			touched: typeof record.touched === "string" ? record.touched : null,
			session: typeof record.session === "string" && record.session !== "" ? record.session : null,
			base: typeof record.base === "string" ? record.base : null,
		});
	}
	return { rows };
}

export function readSeatLiveness(stateRoot: string, now: number): Liveness {
	let pids: Set<number> | null = null;
	try {
		const out = runSync(["ps", "-axo", "pid=,args="], { deadline_s: 1, max_output_bytes: 4 * 1024 * 1024, env: childEnv() });
		if (out.rc === 0 && !out.timed_out && !out.killed && !out.truncated) {
			pids = new Set<number>();
			for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
				const pid = Number(line.trim().split(/\s+/, 1)[0]);
				if (Number.isInteger(pid) && pid > 0) pids.add(pid);
			}
		}
	} catch { pids = null; }
	const sessions = new Set<string>(), repos: string[] = [];
	let fresh = 0;
	try {
		for (const entry of readdirSync(join(stateRoot, "seat", "records"))) {
			if (!entry.endsWith(".json")) continue;
			const path = join(stateRoot, "seat", "records", entry);
			let mtime: number;
			try { mtime = statSync(path).mtimeMs; } catch { continue; }
			if (now - mtime >= SEAT_FRESH_MS) continue;
			let value: unknown;
			try { value = JSON.parse(readFileSync(path, "utf8")); } catch { continue; }
			if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
			const record = value as Record<string, unknown>;
			const pid = typeof record.pid === "number" && Number.isInteger(record.pid) ? record.pid : null;
			if (pids !== null && pid !== null && !pids.has(pid)) continue;
			fresh++;
			if (typeof record.session_id === "string" && record.session_id !== "") sessions.add(record.session_id);
			if (typeof record.repo === "string" && isAbsolute(record.repo)) repos.push(resolve(record.repo));
		}
	} catch { /* no fresh records: all rows ended */ }
	let occupied: Set<string> | null = null;
	try { occupied = takeLsofSnapshot(defaultRunner, LSOF_TIMEOUT_MS); } catch { occupied = null; }
	return { pids, sessions, repos, fresh, occupied };
}

function seatLive(row: CensusListRow, stamp: CheckoutOwnerStampV1 | null, live: Liveness, now: number): boolean {
	const checkout = resolve(row.path);
	const checkoutPrefix = checkout.endsWith(sep) ? checkout : checkout + sep;
	for (const cwd of live.repos) if (cwd === checkout || cwd.startsWith(checkoutPrefix)) return true;
	if (snapshotClear(live.occupied, checkout) === false) return true;
	if (stamp !== null && live.pids !== null && live.pids.has(stamp.pid)) return true;
	return leaseLive(stamp, now);
}

function leaseLive(stamp: CheckoutOwnerStampV1 | null, now: number): boolean {
	if (stamp === null) return false;
	const expires = Date.parse(stamp.expires_at);
	return Number.isFinite(expires) && expires > now;
}

function liveResolver(live: Liveness, now: number): (row: CensusListRow, stamp: CheckoutOwnerStampV1 | null) => boolean {
	return (row, stamp) => seatLive(row, stamp, live, now);
}

function parseBase(source: string): string | null {
	const read = gitReadSync(["git", "--no-replace-objects", "-C", source, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"], BASE_GIT_DEADLINE_S);
	return read.ok && OID_PATTERN.test(read.text.trim()) ? read.text.trim() : null;
}

function parseStatus(text: string): { head: string | null; dirty: boolean } {
	let head: string | null = null, dirty = false;
	for (const line of text.split("\n")) {
		if (line.startsWith("# branch.oid ")) { const value = line.slice("# branch.oid ".length).trim(); if (OID_PATTERN.test(value)) head = value; }
		else if (line.trim() !== "" && !line.startsWith("#")) dirty = true;
	}
	return { head, dirty };
}

function privateOidsFromRevList(text: string): string[] {
	return [...new Set(text.split("\n").map(line => line.trim()).filter(oid => OID_PATTERN.test(oid)))].slice(0, MAX_PRIVATE_OIDS);
}

function revListArgv(row: CensusListRow, base: string): string[] {
	return ["git", "--no-replace-objects", "-C", row.path, "rev-list", `--max-count=${MAX_PRIVATE_OIDS}`, "--branches", "HEAD", "--not", base];
}

async function privateOidsAsync(row: CensusListRow, base: string | null): Promise<string[] | null> {
	if (base === null) return null;
	const status = await gitReadAsync(["git", "--no-replace-objects", "-C", row.path, "status", "--porcelain=v2", "--branch", "--untracked-files=all"], ROW_GIT_DEADLINE_S);
	if (!status.ok) return null;
	const parsed = parseStatus(status.text);
	if (parsed.head === null) return null;
	if (!parsed.dirty && parsed.head === base) return [];
	const rev = await gitReadAsync(revListArgv(row, base), ROW_GIT_DEADLINE_S);
	return rev.ok ? privateOidsFromRevList(rev.text) : null;
}

function privateOidsSync(row: CensusListRow, base: string | null): string[] | null {
	if (base === null) return null;
	const status = gitReadSync(["git", "--no-replace-objects", "-C", row.path, "status", "--porcelain=v2", "--branch", "--untracked-files=all"], ROW_GIT_DEADLINE_S);
	if (!status.ok) return null;
	const parsed = parseStatus(status.text);
	if (parsed.head === null) return null;
	if (!parsed.dirty && parsed.head === base) return [];
	const rev = gitReadSync(revListArgv(row, base), ROW_GIT_DEADLINE_S);
	return rev.ok ? privateOidsFromRevList(rev.text) : null;
}

/** Allocated bytes of objects pinned by refs/omp-kit/preserved/*, each unique object counted once. */
export function preservedRefsBytes(repo: string): number | null {
	const refs = gitReadSync(["git", "-C", repo, "for-each-ref", "--format=%(objectname)", "refs/omp-kit/preserved"], 10);
	if (!refs.ok) return null;
	const roots = refs.text.split("\n").map(line => line.trim()).filter(Boolean);
	if (roots.length === 0) return 0;
	const walked = gitReadSync(["git", "-C", repo, "rev-list", "--objects", ...roots], 10);
	if (!walked.ok) return null;
	const oids = new Set<string>();
	for (const line of walked.text.split("\n")) { const oid = line.trim().split(/\s+/, 1)[0]; if (oid !== undefined && OID_PATTERN.test(oid)) oids.add(oid); }
	if (oids.size === 0) return 0;
	const cat = gitReadSync(["git", "-C", repo, "cat-file", "--batch-all-objects", "--batch-check=%(objectname) %(objectsize:disk)"], 10);
	if (!cat.ok) return null;
	let total = 0;
	for (const line of cat.text.split("\n")) {
		const [oid, size] = line.trim().split(/\s+/, 2);
		if (oid !== undefined && size !== undefined && oids.has(oid) && /^\d+$/.test(size)) total += Number(size);
	}
	return total;
}

function bundleFiles(dir: string, depth = 0): string[] {
	if (depth > 4) return [];
	let entries;
	try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
	const out: string[] = [];
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isFile() && entry.name === "commits.bundle") out.push(path);
		else if (entry.isDirectory()) out.push(...bundleFiles(path, depth + 1));
	}
	return out;
}

export function measureArchiveBytes(archiveRoot: string): { bundles: number | null; archives: number | null } {
	let exists = false;
	try { statSync(archiveRoot); exists = true; } catch { exists = false; }
	if (!exists) return { bundles: 0, archives: 0 };
	const total = sizeCheckoutBytes(archiveRoot);
	if (total === null) return { bundles: null, archives: null };
	let bundles = 0;
	for (const file of bundleFiles(archiveRoot)) {
		const bytes = sizeCheckoutBytes(file);
		if (bytes === null) return { bundles: null, archives: null };
		bundles += bytes;
	}
	return { bundles, archives: Math.max(0, total - bundles) };
}

export function readTerminalReceipts(ownerRoot: string): { receipts: TerminalReceipt[]; invalid: number } {
	const dir = join(ownerRoot, "receipts");
	let entries: string[];
	try { entries = readdirSync(dir).filter(entry => entry.endsWith(".json")).sort(); } catch { return { receipts: [], invalid: 0 }; }
	const receipts: TerminalReceipt[] = [];
	let invalid = 0;
	for (const entry of entries) {
		let value: unknown;
		try { value = JSON.parse(readFileSync(join(dir, entry), "utf8")); } catch { invalid++; continue; }
		if (value === null || typeof value !== "object" || Array.isArray(value)) { invalid++; continue; }
		const record = value as Record<string, unknown>;
		if (record.schema_version !== 1 || record.kind !== "settle" || typeof record.name !== "string") { invalid++; continue; }
		receipts.push({
			schema_version: 1, kind: "settle", name: record.name,
			...(typeof record.instance === "string" ? { instance: record.instance } : {}),
			...(typeof record.at === "string" ? { at: record.at } : {}),
			...(typeof record.result === "string" ? { result: record.result } : {}),
			...(typeof record.removed === "boolean" ? { removed: record.removed } : {}),
			...(record.custody !== null && typeof record.custody === "object" && !Array.isArray(record.custody) ? { custody: record.custody as { unlanded?: unknown } } : {}),
			...(Array.isArray(record.own_work_list) ? { own_work_list: record.own_work_list } : {}),
		});
	}
	return { receipts, invalid };
}

export type ProductionCensusOptions = {
	home: string; xdgStateHome?: string; stateRoot?: string;
	source: string | null; cwd?: string; now?: number; sizes?: boolean;
	deadlineMs?: number; onProgress?: (measured: number, total: number) => void;
};
export type ProductionCensusResult =
	| { ok: true; snapshot: CensusSnapshot; statePath: string; scopeKey: string }
	| { ok: false; unavailable: string; timeout?: boolean; measured?: number; total?: number };

function scopeKey(source: string | null): string { return source === null ? "*" : resolve(source); }

type Gather = {
	rows: InventoryRow[]; stamps: CheckoutOwnerStampV1[]; live: Liveness; now: number; source: string | null;
	stateRoot: string; statePath: string; ownerRoot: string; terminal: { receipts: TerminalReceipt[]; invalid: number };
	serviceReceipts: ServiceReceipt[]; baseline: CensusSnapshot["baseline"] | { at: string; total: number } | null;
	archive: { bundles: number | null; archives: number | null }; refsBytes: number | null;
};
function gather(options: ProductionCensusOptions): Gather | { unavailable: string } {
	const home = options.home, xdg = options.xdgStateHome;
	const stateRoot = options.stateRoot ?? censusStateRoot(home, xdg);
	const source = options.source === null ? null : resolve(options.source);
	const cwd = source ?? options.cwd ?? process.cwd();
	const listed = readCensusInventory(cwd);
	if ("unavailable" in listed) return { unavailable: listed.unavailable };
	const now = options.now ?? Date.now();
	const live = readSeatLiveness(stateRoot, now);
	const ownerRoot = options.stateRoot === undefined ? checkoutOwnerRoot({ home, ...(xdg === undefined ? {} : { xdgStateHome: xdg }) }) : join(stateRoot, "ovnfs-owner");
	const stamps = readOwnerStamps(ownerRoot).stamps;
	const serviceState = readReapState(join(stateRoot, "ovnfs-reap.json"));
	const serviceReceipts: ServiceReceipt[] = serviceState.receipt === null ? [] : [serviceState.receipt];
	const terminal = readTerminalReceipts(ownerRoot);
	const statePath = censusStatePath(home, xdg);
	const baseline = readCensusBaseline(statePath, source);
	const archive = measureArchiveBytes(checkoutArchiveRoot(home));
	let refsBytes: number | null = 0;
	const sources = new Set(listed.rows.filter(row => source === null || resolve(row.source) === source).map(row => row.source));
	if (source !== null) sources.add(source);
	for (const repo of sources) { const bytes = preservedRefsBytes(repo); if (bytes === null) { refsBytes = null; break; } refsBytes += bytes; }
	return { rows: listed.rows, stamps, live, now, source, stateRoot, statePath, ownerRoot, terminal, serviceReceipts, baseline, archive, refsBytes };
}

function stampByName(stamps: readonly CheckoutOwnerStampV1[]): Map<string, CheckoutOwnerStampV1 | null> {
	const map = new Map<string, CheckoutOwnerStampV1 | null>();
	for (const stamp of stamps) if (typeof stamp?.name === "string") map.set(stamp.name, map.has(stamp.name) ? null : stamp);
	return map;
}

function makeInput(g: Gather, options: ProductionCensusOptions, unlanded: Map<string, string[] | null>, sizes: Map<string, number | null>): CensusInput {
	const liveFor = liveResolver(g.live, g.now);
	return {
		now: g.now, source: g.source, rows: g.rows, stamps: g.stamps, liveFor,
		serviceReceipts: g.serviceReceipts, terminalReceipts: g.terminal.receipts, invalidTerminalReceipts: g.terminal.invalid,
		unlandedFor: row => unlanded.has(row.name) ? unlanded.get(row.name) ?? null : [],
		reachableOnMain: (oid, repo) => {
			const base = parseBase(repo);
			return base !== null && oid !== null && isAncestorOf(repo, oid, base);
		},
		sizeFor: row => options.sizes === true ? sizes.get(row.name) ?? null : null,
		refsBytes: g.refsBytes, bundlesBytes: g.archive.bundles, archivesBytes: g.archive.archives,
		baseline: g.baseline as CensusInput["baseline"],
	};
}

export function computeProductionCensus(options: ProductionCensusOptions): ProductionCensusResult {
	const g = gather(options);
	if ("unavailable" in g) return { ok: false, unavailable: g.unavailable };
	const liveFor = liveResolver(g.live, g.now);
	const stamps = stampByName(g.stamps);
	const baseCache = new Map<string, string | null>();
	const baseOf = (source: string) => { if (!baseCache.has(source)) baseCache.set(source, parseBase(source)); return baseCache.get(source) ?? null; };
	const unlanded = new Map<string, string[] | null>(), sizes = new Map<string, number | null>();
	for (const row of g.rows) {
		const stamp = stamps.get(row.name) ?? null;
		const ended = !liveFor(row, stamp);
		unlanded.set(row.name, ended ? privateOidsSync(row, baseOf(row.source)) : []);
		if (options.sizes === true) sizes.set(row.name, sizeCheckoutBytes(row.path));
	}
	const snapshot = collectCensus(makeInput(g, options, unlanded, sizes));
	return { ok: true, snapshot, statePath: g.statePath, scopeKey: scopeKey(g.source) };
}

export async function computeProductionCensusAsync(options: ProductionCensusOptions): Promise<ProductionCensusResult> {
	const g = gather(options);
	if ("unavailable" in g) return { ok: false, unavailable: g.unavailable };
	const liveFor = liveResolver(g.live, g.now);
	const stamps = stampByName(g.stamps);
	const baseCache = new Map<string, string | null>();
	const deadline = Date.now() + (options.deadlineMs ?? 60_000);
	const unlanded = new Map<string, string[] | null>(), sizes = new Map<string, number | null>();
	const total = g.rows.length;
	let measured = 0, timedOut = false, cursor = 0;
	const report = () => { options.onProgress?.(measured, total); };
	report();
	const worker = async (): Promise<void> => {
		while (true) {
			if (Date.now() >= deadline) { timedOut = true; return; }
			const index = cursor++;
			if (index >= total) return;
			const row = g.rows[index]!;
			const stamp = stamps.get(row.name) ?? null;
			const ended = !liveFor(row, stamp);
			if (!ended) unlanded.set(row.name, []);
			else {
				const source = row.source;
				if (!baseCache.has(source)) baseCache.set(source, parseBase(source));
				if (Date.now() >= deadline) { timedOut = true; return; }
				unlanded.set(row.name, await privateOidsAsync(row, baseCache.get(source) ?? null));
				if (Date.now() >= deadline && measured + 1 < total) timedOut = true;
			}
			if (options.sizes === true) sizes.set(row.name, sizeCheckoutBytes(row.path));
			measured++;
			if (measured % 25 === 0 || measured === total) report();
		}
	};
	await Promise.all(Array.from({ length: Math.min(PROBE_WORKERS, Math.max(1, total)) }, () => worker()));
	if (timedOut || measured < total) {
		report();
		return { ok: false, unavailable: "timeout", timeout: true, measured, total };
	}
	const snapshot = collectCensus(makeInput(g, options, unlanded, sizes));
	return { ok: true, snapshot, statePath: g.statePath, scopeKey: scopeKey(g.source) };
}

export function inspectCheckoutCensus(project: string, home: string, stateRoot?: string) {
	const computed = computeProductionCensus({ home, source: project, cwd: project, ...(stateRoot === undefined ? {} : { stateRoot }) });
	if (!computed.ok) {
		return {
			component: "checkouts" as const, status: "UNVERIFIED" as const,
			reason: `checkout census inventory unavailable: ${computed.unavailable}`,
			recommended_action: "Run omp-kit checkouts census --json in a repository where ovnfs ls answers; no custody was changed.",
			evidence: { unavailable: computed.unavailable },
		};
	}
	return censusDoctorFinding(computed.snapshot, project);
}

function refusal(code: string, message: string, remediation: string, rc: 2 | 3 = 2): CliResult {
	return { code: rc, data: { overall: "NOT_RUN", census: null }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

export async function censusCommand(request: ParsedCommand): Promise<CliResult> {
	process.stderr.write("checkouts census: starting\n");
	let home: string;
	try { home = serviceHome(); } catch {
		return refusal("HOME_UNAVAILABLE", "Checkout census needs an absolute HOME", "Run with an absolute HOME; no checkout was changed.", 3);
	}
	const sourceFlag = request.flags.get("--source");
	let source: string | null = null;
	if (sourceFlag !== undefined) {
		if (typeof sourceFlag !== "string" || sourceFlag === "" || !isAbsolute(sourceFlag))
			return refusal("CENSUS_SOURCE_INVALID", `--source must be an absolute directory, got ${JSON.stringify(sourceFlag)}`,
				"Pass --source ABS_DIR (for example --source \"$PWD\"); no checkout was changed.");
		source = resolve(sourceFlag);
	}
	const timeoutFlag = request.flags.get("--timeout-ms") ?? request.flags.get("--timeout-s");
	let deadlineMs = 60_000;
	if (typeof timeoutFlag === "string" && timeoutFlag !== "") {
		const value = Number(timeoutFlag);
		const ms = request.flags.has("--timeout-s") ? value * 1000 : value;
		if (!Number.isFinite(ms) || ms < 1) return refusal("CENSUS_TIMEOUT_INVALID", `timeout must be positive, got ${JSON.stringify(timeoutFlag)}`,
			"Pass a positive --timeout-ms or --timeout-s; no checkout was changed.");
		deadlineMs = Math.floor(ms);
	} else if (process.env.OMP_KIT_CENSUS_TIMEOUT_MS !== undefined) {
		const ms = Number(process.env.OMP_KIT_CENSUS_TIMEOUT_MS);
		if (Number.isFinite(ms) && ms >= 1) deadlineMs = Math.floor(ms);
	}
	const xdg = process.env.XDG_STATE_HOME;
	let lastProgress = "";
	const computed = await computeProductionCensusAsync({
		home, ...(xdg === undefined ? {} : { xdgStateHome: xdg }), source,
		...(source === null ? {} : { cwd: source }), sizes: request.flags.has("--sizes"), deadlineMs,
		onProgress: (measured, total) => {
			const line = `${measured} of ${total} measured`;
			process.stderr.write(`checkouts census: ${line}\n`);
			lastProgress = line;
		},
	});
	if (!computed.ok) {
		if (computed.unavailable === "timeout") {
			const measured = computed.measured ?? 0, total = computed.total ?? 0;
			const finalLine = `${measured} of ${total} measured`;
			if (finalLine !== lastProgress) process.stderr.write(`${finalLine}\n`);
			return {
				code: 3, data: { overall: "UNAVAILABLE", census: null, measured, total, text: finalLine }, verification: "UNVERIFIED",
				errors: [{ code: "CENSUS_TIMEOUT", message: `checkout census timed out; ${finalLine}`, remediation: "Rerun checkouts census with more time or inspect checkouts plan --json; no checkout was changed." }],
			};
		}
		return refusal("CENSUS_INVENTORY_UNAVAILABLE", `ovnfs checkout inventory is unavailable (${computed.unavailable})`,
			"Run omp-kit checkouts census --json in a repository where ovnfs ls answers; no checkout was changed.", 3);
	}
	const snapshot = computed.snapshot;
	const invalid = validateCensusSnapshot(snapshot);
	if (invalid.length > 0)
		return refusal("CENSUS_SCHEMA_INVALID", `census snapshot failed schema 1: ${invalid.join("; ")}`,
			"Report this refusal with the installed omp-kit version; no checkout was changed.", 3);
	if (request.flags.has("--write")) {
		if (!writeCensusBaseline(computed.statePath, snapshot))
			return refusal("CENSUS_WRITE_FAILED", `could not write the census baseline ${computed.statePath}`,
				"Ensure the state directory is writable, then rerun omp-kit checkouts census --write --json; census changed no custody.", 3);
		if (writeCensusSignal(snapshot, chiefStateDir(process.env, home)) === null)
			return refusal("CENSUS_SIGNAL_FAILED", "could not write the chief checkout-census signal",
				"Ensure the chief state directory is writable, then rerun omp-kit checkouts census --write --json; census changed no custody.", 3);
	}
	const data = { overall: snapshot.verdict.status, census: snapshot };
	if (snapshot.verdict.exit_code === 1)
		return {
			code: 1, data, verification: "UNVERIFIED",
			errors: [{ code: snapshot.verdict.code, message: snapshot.verdict.reasons.join("; "),
				remediation: "Run omp-kit checkouts plan --json to inspect the named checkouts; census changed no custody." }],
		};
	return { code: 0, data, verification: "UNVERIFIED" };
}
