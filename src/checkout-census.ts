/**
 * checkout-census: OVNFS-CENSUS1 (ompkit-4ssfue.5). Scoped read-only census of ovnfs checkouts,
 * custody receipts, unlanded OID loss, allocated bytes and regression verdicts. Census never
 * mutates checkout custody; `--write` persists only the snapshot and the chief signal.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { checkoutOwnerRoot, readOwnerStamps, type CheckoutOwnerStampV1 } from "./checkout-owners.ts";
import { checkoutArchiveRoot, sizeCheckoutBytes } from "./checkout-reap.ts";
import { readReapState } from "./checkout-reap-service.ts";
import { checkoutPrivateOids, freshMainCommit, isAncestorOf } from "./checkout-settle-broker.ts";
import { runSync } from "./kitlib/run.ts";
import { listOvnfsCheckouts } from "./ovnfs-checkouts.ts";
import { serviceHome } from "./service.ts";

export const CENSUS_SCHEMA_VERSION = 1;
export const CENSUS_KIND = "checkout-census";
export const CENSUS_ORPHAN_THRESHOLD = 1;
export const CENSUS_LOST_THRESHOLD = 1;
export const CENSUS_GROWTH_THRESHOLD = 1;
export const CENSUS_BASELINE_STALE_MS = 86_400_000;

export const __testing = { clampOrphans: false, coerceUnknownBytes: false, omitExpectedOid: false };

export type CensusListRow = {
	name: string; path: string; source: string; dirty: boolean;
	created: string | null; touched: string | null; session?: string | null;
};
export type ServiceReceipt = {
	preserved_oids?: string[]; archive_bytes?: number; archives?: string[]; removed?: string[];
};
export type TerminalReceipt = {
	schema_version?: number; kind?: string; name: string; instance?: string; at?: string; result?: string;
	removed?: boolean; source?: string | null; custody?: { unlanded?: unknown } | null; own_work_list?: unknown[];
};
export type CensusInput = {
	now: number;
	source: string | null;
	rows: CensusListRow[];
	stamps: CheckoutOwnerStampV1[];
	serviceReceipts: ServiceReceipt[];
	terminalReceipts: TerminalReceipt[];
	unlandedFor: (row: CensusListRow) => string[] | null;
	reachableOnMain: (oid: string, repo: string) => boolean;
	sizeFor: (row: CensusListRow) => number | null;
	refsBytes: number | null;
	bundlesBytes: number | null;
	archivesBytes: number | null;
	baseline: { at: string; total: number } | null;
	baselineStaleMs?: number;
	invalidTerminalReceipts?: number;
};

export type CensusRow = {
	name: string; path: string; source: string; dirty: boolean;
	owner: "stamped" | "unknown"; touched_known: boolean; size_known: boolean; size_bytes: number | null;
	age_bucket: "lt_1d" | "1d_7d" | "7d_30d" | "gte_30d" | "unknown";
	state: "live" | "keep" | "quarantine" | "idle"; orphaned: boolean; unlanded_oids: string[];
};
export type CensusLost = {
	lost: number; denominator: number; expected_oids: string[]; lost_oids: string[];
	stranded_oids: string[]; preserved_oids: string[];
};
export type CensusBytes = {
	rows: number; refs: number | null; bundles: number | null; archives: number | null;
	measured: number; unknown_rows: number; total: number | null;
};
export type CensusSnapshot = {
	schema_version: 1; kind: "checkout-census"; at: string;
	scope: { source: string | null; checkouts: number };
	thresholds: { orphaned_unlanded: number; lost_commits: number; growth: number };
	counts: {
		total: number; live: number; keep: number; quarantine: number;
		orphaned_unlanded: number; unlanded_oids: number;
		unknown: { owner: number; touched: number; size: number };
		ages: { lt_1d: number; "1d_7d": number; "7d_30d": number; gte_30d: number; unknown: number };
	};
	bytes: CensusBytes;
	lost_commits: CensusLost;
	baseline: { status: "fresh" | "missing" | "stale"; at: string | null; total: number | null; growth: number | null };
	receipts: { service: number; terminal: number; invalid_terminal: number };
	verdict: { status: "OK" | "FINDINGS"; exit_code: 0 | 1; code: string; reasons: string[] };
	rows: CensusRow[];
};

const OID_PATTERN = /^[0-9a-f]{40}$/;
const AGE_KEYS = ["lt_1d", "1d_7d", "7d_30d", "gte_30d", "unknown"] as const;
const SNAPSHOT_KEYS = ["schema_version", "kind", "at", "scope", "thresholds", "counts", "bytes", "lost_commits",
	"baseline", "receipts", "verdict", "rows"] as const;

function cleanOids(values: unknown): string[] {
	if (!Array.isArray(values)) return [];
	const seen = new Set<string>();
	for (const value of values) if (typeof value === "string" && OID_PATTERN.test(value)) seen.add(value);
	return [...seen].sort();
}

function ageBucket(created: string | null, now: number): CensusRow["age_bucket"] {
	const ms = created === null ? Number.NaN : Date.parse(created);
	if (!Number.isFinite(ms)) return "unknown";
	const days = Math.max(0, now - ms) / 86_400_000;
	if (days < 1) return "lt_1d";
	if (days < 7) return "1d_7d";
	if (days < 30) return "7d_30d";
	return "gte_30d";
}

function bytesValue(value: number | null): number | null {
	if (value === null) return __testing.coerceUnknownBytes ? 0 : null;
	return Number.isFinite(value) && value >= 0 ? Math.round(value) : __testing.coerceUnknownBytes ? 0 : null;
}

/** Pure snapshot computation; all I/O and probes are injected so the acceptance plants stay deterministic. */
export function collectCensus(input: CensusInput): CensusSnapshot {
	const now = input.now;
	const scopedSource = input.source === null ? null : resolve(input.source);
	const rows = input.rows.filter(row => scopedSource === null || resolve(row.source) === scopedSource)
		.map(row => ({ ...row })).sort((a, b) => a.name.localeCompare(b.name));
	const scopedNames = new Set(rows.map(row => row.name));
	const stampCounts = new Map<string, CheckoutOwnerStampV1 | null>();
	for (const stamp of input.stamps) {
		if (typeof stamp?.name !== "string") continue;
		stampCounts.set(stamp.name, stampCounts.has(stamp.name) ? null : stamp);
	}
	const terminal = input.terminalReceipts.filter(receipt =>
		scopedSource === null || receipt.source === undefined || receipt.source === null
		|| (typeof receipt.source === "string" && resolve(receipt.source) === scopedSource) || scopedNames.has(receipt.name));
	const latestByName = new Map<string, { receipt: TerminalReceipt; order: number }>();
	terminal.forEach((receipt, index) => {
		const at = typeof receipt.at === "string" ? Date.parse(receipt.at) : Number.NaN;
		const previous = latestByName.get(receipt.name);
		if (!previous) { latestByName.set(receipt.name, { receipt, order: Number.isFinite(at) ? at : index }); return; }
		const order = Number.isFinite(at) ? at : index;
		if (order >= previous.order) latestByName.set(receipt.name, { receipt, order });
	});
	const expected = new Map<string, string>();
	let omitted = false;
	const addExpected = (oid: string, repo: string): void => {
		if (!OID_PATTERN.test(oid) || expected.has(oid)) return;
		if (__testing.omitExpectedOid && !omitted) { omitted = true; return; }
		expected.set(oid, repo);
	};
	const servicePreserved = new Set<string>();
	for (const receipt of input.serviceReceipts)
		for (const oid of cleanOids(receipt.preserved_oids)) servicePreserved.add(oid);

	const unknown = { owner: 0, touched: 0, size: 0 };
	const ages = { lt_1d: 0, "1d_7d": 0, "7d_30d": 0, gte_30d: 0, unknown: 0 };
	let rowsBytes = 0;
	let bytesUnknown = 0;
	const censusRows: CensusRow[] = [];
	let live = 0, keep = 0, quarantine = 0, orphaned = 0;
	for (const row of rows) {
		const stamp = stampCounts.get(row.name) ?? null;
		const ownerKnown = stamp !== null;
		if (!ownerKnown) unknown.owner++;
		const expires = stamp === null ? Number.NaN : Date.parse(stamp.expires_at);
		const isLive = stamp !== null && Number.isFinite(expires) && expires > now;
		const touchedKnown = row.touched !== null && Number.isFinite(Date.parse(row.touched));
		if (!touchedKnown) unknown.touched++;
		const sizeRaw = input.sizeFor(row);
		const size = bytesValue(sizeRaw);
		const sizeKnown = size !== null;
		if (!sizeKnown) { unknown.size++; bytesUnknown++; } else rowsBytes += size;
		const age = ageBucket(row.created, now);
		ages[age]++;
		const rawOids = input.unlandedFor(row);
		const oids = cleanOids(rawOids);
		for (const oid of oids) addExpected(oid, row.source);
		const latest = latestByName.get(row.name)?.receipt;
		const retained = latest !== undefined && latest.removed !== true
			&& (latest.result === "handoff" || (Array.isArray(latest.own_work_list) && latest.own_work_list.length > 0));
		const state: CensusRow["state"] = isLive ? "live" : retained ? "keep" : (!ownerKnown || !touchedKnown ? "quarantine" : "idle");
		if (state === "live") live++; else if (state === "keep") keep++; else if (state === "quarantine") quarantine++;
		const rowOrphaned = !isLive && oids.length > 0;
		if (rowOrphaned) orphaned++;
		censusRows.push({
			name: row.name, path: row.path, source: row.source, dirty: row.dirty,
			owner: ownerKnown ? "stamped" : "unknown", touched_known: touchedKnown, size_known: sizeKnown,
			size_bytes: size, age_bucket: age, state, orphaned: rowOrphaned, unlanded_oids: oids,
		});
	}
	for (const receipt of terminal) {
		const unlanded = receipt.custody?.unlanded;
		const repo = typeof receipt.source === "string" ? resolve(receipt.source)
			: rows.find(row => row.name === receipt.name)?.source ?? scopedSource ?? "";
		for (const oid of cleanOids(unlanded)) addExpected(oid, repo);
	}
	if (__testing.clampOrphans) orphaned = 0;

	const expectedOids = [...expected.keys()].sort();
	const lostOids: string[] = [];
	const strandedOids: string[] = [];
	const preservedOids: string[] = [];
	const reachCache = new Map<string, boolean>();
	for (const oid of expectedOids) {
		const repo = expected.get(oid) ?? scopedSource ?? "";
		let reachable = reachCache.get(oid);
		if (reachable === undefined) { reachable = input.reachableOnMain(oid, repo); reachCache.set(oid, reachable); }
		const preserved = servicePreserved.has(oid);
		if (!reachable) strandedOids.push(oid);
		if (preserved) preservedOids.push(oid);
		if (!reachable && !preserved) lostOids.push(oid);
	}

	const refs = bytesValue(input.refsBytes);
	const bundles = bytesValue(input.bundlesBytes);
	const archives = bytesValue(input.archivesBytes);
	for (const value of [refs, bundles, archives]) if (value === null) bytesUnknown++;
	const measured = rowsBytes + (refs ?? 0) + (bundles ?? 0) + (archives ?? 0);
	const bytes: CensusBytes = {
		rows: rowsBytes, refs, bundles, archives, measured, unknown_rows: bytesUnknown,
		total: bytesUnknown > 0 ? null : measured,
	};
	const total = censusRows.length;
	let baseline: CensusSnapshot["baseline"];
	if (input.baseline === null) baseline = { status: "missing", at: null, total: null, growth: null };
	else {
		const at = Date.parse(input.baseline.at);
		const staleMs = input.baselineStaleMs ?? CENSUS_BASELINE_STALE_MS;
		const fresh = Number.isFinite(at) && now - at <= staleMs;
		baseline = {
			status: fresh ? "fresh" : "stale", at: input.baseline.at, total: input.baseline.total,
			growth: fresh ? total - input.baseline.total : null,
		};
	}
	const thresholds = { orphaned_unlanded: CENSUS_ORPHAN_THRESHOLD, lost_commits: CENSUS_LOST_THRESHOLD, growth: CENSUS_GROWTH_THRESHOLD };
	const lostCommits: CensusLost = {
		lost: lostOids.length, denominator: expectedOids.length, expected_oids: expectedOids,
		lost_oids: lostOids, stranded_oids: strandedOids, preserved_oids: preservedOids,
	};
	const reasons: string[] = [];
	if (orphaned >= thresholds.orphaned_unlanded)
		reasons.push(`ORPHANED_UNLANDED: orphaned_unlanded=${orphaned} >= ${thresholds.orphaned_unlanded}`);
	if (lostOids.length >= thresholds.lost_commits)
		reasons.push(`LOST_COMMITS: lost_commits=${lostOids.length}/${expectedOids.length} >= ${thresholds.lost_commits}`);
	if (baseline.growth !== null && baseline.growth >= thresholds.growth)
		reasons.push(`GROWTH: growth=${baseline.growth} >= ${thresholds.growth}`);
	const code = reasons.length === 0 ? "OK" : reasons[0]!.split(":", 1)[0]!;
	return {
		schema_version: 1, kind: CENSUS_KIND, at: new Date(now).toISOString(),
		scope: { source: scopedSource, checkouts: total },
		thresholds,
		counts: { total, live, keep, quarantine, orphaned_unlanded: orphaned, unlanded_oids: expectedOids.length, unknown, ages },
		bytes, lost_commits: lostCommits, baseline,
		receipts: {
			service: input.serviceReceipts.length, terminal: terminal.length,
			invalid_terminal: input.invalidTerminalReceipts ?? 0,
		},
		verdict: { status: reasons.length === 0 ? "OK" : "FINDINGS", exit_code: reasons.length === 0 ? 0 : 1, code, reasons },
		rows: censusRows,
	};
}

/** Executable twin of checkout-census.schema.json; returns human-readable errors, empty when valid. */
export function validateCensusSnapshot(value: unknown): string[] {
	const errors: string[] = [];
	if (value === null || typeof value !== "object" || Array.isArray(value)) return ["snapshot must be an object"];
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.length !== SNAPSHOT_KEYS.length || !SNAPSHOT_KEYS.every(key => Object.hasOwn(record, key)))
		errors.push(`top-level keys must be exactly ${SNAPSHOT_KEYS.join(", ")}`);
	if (record.schema_version !== 1) errors.push("schema_version must be 1");
	if (record.kind !== CENSUS_KIND) errors.push(`kind must be ${CENSUS_KIND}`);
	if (typeof record.at !== "string" || record.at === "") errors.push("at must be an ISO string");
	const scope = record.scope as Record<string, unknown> | null;
	if (!scope || typeof scope !== "object" || !(scope.source === null || typeof scope.source === "string")
		|| !Number.isInteger(scope.checkouts) || (scope.checkouts as number) < 0) errors.push("scope is invalid");
	const counts = record.counts as Record<string, unknown> | null;
	const lost = record.lost_commits as Record<string, unknown> | null;
	if (!counts || !lost) errors.push("counts and lost_commits must exist");
	else {
		for (const key of ["total", "live", "keep", "quarantine", "orphaned_unlanded", "unlanded_oids"] as const)
			if (!Number.isInteger(counts[key]) || (counts[key] as number) < 0) errors.push(`counts.${key} must be a non-negative integer`);
		if (!Number.isInteger(lost.lost) || !Number.isInteger(lost.denominator) || (lost.lost as number) > (lost.denominator as number))
			errors.push("lost_commits must carry 0 <= lost <= denominator");
		if (!Array.isArray(lost.expected_oids) || !Array.isArray(lost.lost_oids) || !Array.isArray(lost.stranded_oids) || !Array.isArray(lost.preserved_oids))
			errors.push("lost_commits OID lists must be arrays");
	}
	const verdict = record.verdict as Record<string, unknown> | null;
	if (!verdict || !["OK", "FINDINGS"].includes(String(verdict.status)) || ![0, 1].includes(verdict.exit_code as number)
		|| typeof verdict.code !== "string" || !Array.isArray(verdict.reasons)) errors.push("verdict is invalid");
	if (!Array.isArray(record.rows)) errors.push("rows must be an array");
	return errors;
}

/** Published JSON schema for a census snapshot; `checkout-census.schema.json` is the same contract. */
export const CENSUS_JSON_SCHEMA = {
	$schema: "https://json-schema.org/draft/2020-12/schema",
	$id: "https://zeststream.example/omp-kit/checkout-census.schema.json",
	title: "checkout census snapshot schema 1",
	type: "object", additionalProperties: false,
	required: [...SNAPSHOT_KEYS],
	properties: {
		schema_version: { const: 1 }, kind: { const: CENSUS_KIND },
		at: { type: "string", minLength: 1 },
		scope: { type: "object", additionalProperties: false, required: ["source", "checkouts"], properties: {
			source: { type: ["string", "null"] }, checkouts: { type: "integer", minimum: 0 },
		} },
		thresholds: { type: "object", additionalProperties: false, required: ["orphaned_unlanded", "lost_commits", "growth"], properties: {
			orphaned_unlanded: { type: "integer", minimum: 1 }, lost_commits: { type: "integer", minimum: 1 }, growth: { type: "integer", minimum: 1 },
		} },
		counts: { type: "object", additionalProperties: false, required: ["total", "live", "keep", "quarantine", "orphaned_unlanded", "unlanded_oids", "unknown", "ages"], properties: {
			total: { type: "integer", minimum: 0 }, live: { type: "integer", minimum: 0 }, keep: { type: "integer", minimum: 0 },
			quarantine: { type: "integer", minimum: 0 }, orphaned_unlanded: { type: "integer", minimum: 0 }, unlanded_oids: { type: "integer", minimum: 0 },
			unknown: { type: "object", additionalProperties: false, required: ["owner", "touched", "size"], properties: {
				owner: { type: "integer", minimum: 0 }, touched: { type: "integer", minimum: 0 }, size: { type: "integer", minimum: 0 } } },
			ages: { type: "object", additionalProperties: false, required: [...AGE_KEYS], properties: Object.fromEntries(AGE_KEYS.map(key => [key, { type: "integer", minimum: 0 }])) },
		} },
		bytes: { type: "object", additionalProperties: false, required: ["rows", "refs", "bundles", "archives", "measured", "unknown_rows", "total"], properties: {
			rows: { type: "integer", minimum: 0 }, refs: { type: ["integer", "null"], minimum: 0 }, bundles: { type: ["integer", "null"], minimum: 0 },
			archives: { type: ["integer", "null"], minimum: 0 }, measured: { type: "integer", minimum: 0 },
			unknown_rows: { type: "integer", minimum: 0 }, total: { type: ["integer", "null"], minimum: 0 },
		} },
		lost_commits: { type: "object", additionalProperties: false, required: ["lost", "denominator", "expected_oids", "lost_oids", "stranded_oids", "preserved_oids"], properties: {
			lost: { type: "integer", minimum: 0 }, denominator: { type: "integer", minimum: 0 },
			expected_oids: { type: "array", items: { type: "string", pattern: "^[0-9a-f]{40}$" } },
			lost_oids: { type: "array", items: { type: "string", pattern: "^[0-9a-f]{40}$" } },
			stranded_oids: { type: "array", items: { type: "string", pattern: "^[0-9a-f]{40}$" } },
			preserved_oids: { type: "array", items: { type: "string", pattern: "^[0-9a-f]{40}$" } },
		} },
		baseline: { type: "object", additionalProperties: false, required: ["status", "at", "total", "growth"], properties: {
			status: { enum: ["fresh", "missing", "stale"] }, at: { type: ["string", "null"] },
			total: { type: ["integer", "null"], minimum: 0 }, growth: { type: ["integer", "null"] },
		} },
		receipts: { type: "object", additionalProperties: false, required: ["service", "terminal", "invalid_terminal"], properties: {
			service: { type: "integer", minimum: 0 }, terminal: { type: "integer", minimum: 0 }, invalid_terminal: { type: "integer", minimum: 0 },
		} },
		verdict: { type: "object", additionalProperties: false, required: ["status", "exit_code", "code", "reasons"], properties: {
			status: { enum: ["OK", "FINDINGS"] }, exit_code: { enum: [0, 1] }, code: { type: "string", minLength: 1 },
			reasons: { type: "array", items: { type: "string", minLength: 1 } },
		} },
		rows: { type: "array", items: { type: "object", additionalProperties: false,
			required: ["name", "path", "source", "dirty", "owner", "touched_known", "size_known", "size_bytes", "age_bucket", "state", "orphaned", "unlanded_oids"],
			properties: {
				name: { type: "string", minLength: 1 }, path: { type: "string" }, source: { type: "string" }, dirty: { type: "boolean" },
				owner: { enum: ["stamped", "unknown"] }, touched_known: { type: "boolean" }, size_known: { type: "boolean" },
				size_bytes: { type: ["integer", "null"], minimum: 0 },
				age_bucket: { enum: [...AGE_KEYS] }, state: { enum: ["live", "keep", "quarantine", "idle"] },
				orphaned: { type: "boolean" }, unlanded_oids: { type: "array", items: { type: "string", pattern: "^[0-9a-f]{40}$" } },
			} } },
	},
} as const;

export const censusCommandData = {
	type: "object", required: ["overall", "census"],
	properties: {
		overall: { enum: ["OK", "FINDINGS", "UNAVAILABLE", "NOT_RUN"] },
		census: { type: ["object", "null"] },
	},
} as const;

// ---- state, baseline and chief/doctor readback ----

export function censusStateRoot(home: string, xdgStateHome?: string): string {
	const root = xdgStateHome ?? process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	return join(root, "omp-kit");
}
export function censusStatePath(home: string, xdgStateHome?: string): string {
	return join(censusStateRoot(home, xdgStateHome), "ovnfs-census.json");
}
function scopeKey(source: string | null): string { return source === null ? "*" : resolve(source); }

type BaselineState = { schema_version: 1; baselines: { scope: string; at: string; total: number }[] };
function readBaselineState(path: string): BaselineState {
	const empty: BaselineState = { schema_version: 1, baselines: [] };
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		if (parsed.schema_version !== 1 || !Array.isArray(parsed.baselines)) return empty;
		const baselines = parsed.baselines.filter((entry): entry is { scope: string; at: string; total: number } =>
			entry !== null && typeof entry === "object" && typeof (entry as Record<string, unknown>).scope === "string"
			&& typeof (entry as Record<string, unknown>).at === "string"
			&& Number.isInteger((entry as Record<string, unknown>).total));
		return { schema_version: 1, baselines };
	} catch { return empty; }
}
export function readCensusBaseline(path: string, source: string | null): { at: string; total: number } | null {
	const key = scopeKey(source);
	const found = readBaselineState(path).baselines.find(entry => entry.scope === key);
	return found ? { at: found.at, total: found.total } : null;
}
export function writeCensusBaseline(path: string, snapshot: CensusSnapshot): boolean {
	try {
		const state = readBaselineState(path);
		const key = scopeKey(snapshot.scope.source);
		const entry = { scope: key, at: snapshot.at, total: snapshot.counts.total };
		const baselines = state.baselines.filter(item => item.scope !== key);
		baselines.push(entry);
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		const temp = join(dirname(path), `.ovnfs-census.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
		writeFileSync(temp, `${JSON.stringify({ schema_version: 1, baselines: baselines.slice(-64) }, null, 2)}\n`, { mode: 0o600 });
		renameSync(temp, path);
		return true;
	} catch { return false; }
}

export function chiefStateDir(env: NodeJS.ProcessEnv = process.env, home = env.HOME ?? ""): string {
	if (typeof env.CEO_STATE_DIR === "string" && env.CEO_STATE_DIR !== "") return resolve(env.CEO_STATE_DIR);
	if (typeof env.CHIEF_STATE_DIR === "string" && env.CHIEF_STATE_DIR !== "") return resolve(join(env.CHIEF_STATE_DIR, "ceo"));
	return join(home, ".local", "state", "omp-kit", "chief", "ceo");
}
export function censusSignal(snapshot: CensusSnapshot): Record<string, unknown> {
	const reason = snapshot.verdict.reasons.length > 0 ? snapshot.verdict.reasons.join("; ")
		: `checkout census green: total=${snapshot.counts.total} orphaned_unlanded=${snapshot.counts.orphaned_unlanded} lost_commits=${snapshot.lost_commits.lost}/${snapshot.lost_commits.denominator} growth=${snapshot.baseline.growth ?? "unknown"}`;
	return {
		schema_version: 1, at: snapshot.at, scope: snapshot.scope.source,
		status: snapshot.verdict.exit_code === 1 ? "RED" : "GREEN", reason,
		metrics: {
			orphaned_unlanded: snapshot.counts.orphaned_unlanded, total: snapshot.counts.total,
			growth: snapshot.baseline.growth, lost_commits: snapshot.lost_commits.lost,
			lost_denominator: snapshot.lost_commits.denominator, unknown_bytes_rows: snapshot.bytes.unknown_rows,
		},
	};
}
export function writeCensusSignal(snapshot: CensusSnapshot, stateDir: string): string | null {
	try {
		const dir = join(stateDir, "signals");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const path = join(dir, "checkout-census.json");
		writeFileSync(path, `${JSON.stringify(censusSignal(snapshot), null, 2)}\n`, { mode: 0o600 });
		return path;
	} catch { return null; }
}

export type CensusDoctorFinding = {
	component: "checkouts"; status: "OK" | "FAIL" | "UNVERIFIED"; reason: string;
	recommended_action: string; evidence: Record<string, unknown>;
};

export function censusDoctorFinding(snapshot: CensusSnapshot, project: string): CensusDoctorFinding {
	const counts = snapshot.counts;
	const reason = `checkout census: total=${counts.total} orphaned_unlanded=${counts.orphaned_unlanded} lost_commits=${snapshot.lost_commits.lost}/${snapshot.lost_commits.denominator} growth=${snapshot.baseline.growth ?? "unknown"} (${snapshot.baseline.status}) unknown(owner/touched/size)=${counts.unknown.owner}/${counts.unknown.touched}/${counts.unknown.size} bytes_total=${snapshot.bytes.total ?? "unknown"}`;
	const status = snapshot.verdict.exit_code === 1 ? "FAIL" : snapshot.baseline.status === "missing" ? "UNVERIFIED" : "OK";
	const recommended_action = snapshot.verdict.exit_code === 1
		? `Run omp-kit checkouts census --source ${project} --json and omp-kit checkouts plan --json to inspect the named checkouts; census changed no custody.`
		: snapshot.baseline.status === "missing"
			? `Run omp-kit checkouts census --source ${project} --write --json to record a baseline; no custody was changed.`
			: "No action required.";
	return {
		component: "checkouts", status, reason, recommended_action,
		evidence: {
			at: snapshot.at, scope: snapshot.scope, verdict: snapshot.verdict, counts, bytes: snapshot.bytes,
			lost_commits: snapshot.lost_commits, baseline: snapshot.baseline,
		},
	};
}

// ---- production probes ----

function gitRead(repo: string, args: string[], stdin?: string): { ok: boolean; out: string } {
	try {
		const run = runSync(["git", "-C", repo, ...args], {
			deadline_s: 10, max_output_bytes: 16 * 1024 * 1024, ...(stdin === undefined ? {} : { stdin }),
		});
		if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return { ok: false, out: "" };
		return { ok: true, out: new TextDecoder().decode(run.stdout) };
	} catch { return { ok: false, out: "" }; }
}

/** Allocated bytes of objects pinned by refs/omp-kit/preserved/*, each unique object counted once. */
export function preservedRefsBytes(repo: string): number | null {
	const refs = gitRead(repo, ["for-each-ref", "--format=%(objectname)", "refs/omp-kit/preserved"]);
	if (!refs.ok) return null;
	const roots = refs.out.split("\n").map(line => line.trim()).filter(Boolean);
	if (roots.length === 0) return 0;
	const walked = gitRead(repo, ["rev-list", "--objects", ...roots]);
	if (!walked.ok) return null;
	const oids = new Set<string>();
	for (const line of walked.out.split("\n")) {
		const oid = line.trim().split(/\s+/, 1)[0];
		if (oid !== undefined && OID_PATTERN.test(oid)) oids.add(oid);
	}
	if (oids.size === 0) return 0;
	const sized = gitRead(repo, ["cat-file", "--batch-check=%(objectsize:disk)"], `${[...oids].join("\n")}\n`);
	if (!sized.ok) return null;
	let total = 0;
	for (const line of sized.out.split("\n")) {
		const trimmed = line.trim();
		if (!/^\d+$/.test(trimmed)) continue;
		total += Number(trimmed);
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
	if (!existsSync(archiveRoot)) return { bundles: 0, archives: 0 };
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
	if (!existsSync(dir)) return { receipts: [], invalid: 0 };
	let entries: string[];
	try { entries = readdirSync(dir).filter(entry => entry.endsWith(".json")).sort(); } catch { return { receipts: [], invalid: 1 }; }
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
	source: string | null; cwd?: string; now?: number;
};
export type ProductionCensusResult =
	| { ok: true; snapshot: CensusSnapshot; statePath: string; scopeKey: string }
	| { ok: false; unavailable: string };

export function computeProductionCensus(options: ProductionCensusOptions): ProductionCensusResult {
	const home = options.home;
	const xdg = options.xdgStateHome;
	const stateRoot = options.stateRoot ?? censusStateRoot(home, xdg);
	const source = options.source === null ? null : resolve(options.source);
	const cwd = source ?? options.cwd ?? process.cwd();
	const listed = listOvnfsCheckouts(cwd);
	if ("unavailable" in listed) return { ok: false, unavailable: listed.unavailable };
	const ownerRoot = options.stateRoot === undefined ? checkoutOwnerRoot({ home, ...(xdg === undefined ? {} : { xdgStateHome: xdg }) }) : join(stateRoot, "ovnfs-owner");
	const stamps = readOwnerStamps(ownerRoot).stamps;
	const serviceState = readReapState(join(stateRoot, "ovnfs-reap.json"));
	const serviceReceipts: ServiceReceipt[] = serviceState.receipt === null ? [] : [serviceState.receipt];
	const terminal = readTerminalReceipts(ownerRoot);
	const statePath = join(stateRoot, "ovnfs-census.json");
	const baseline = readCensusBaseline(statePath, source);
	const archiveRoot = checkoutArchiveRoot(home);
	const archive = measureArchiveBytes(archiveRoot);
	const tips = new Map<string, string | null>();
	const tipFor = (repo: string): string | null => {
		if (!tips.has(repo)) tips.set(repo, freshMainCommit(repo));
		return tips.get(repo) ?? null;
	};
	const reach = new Map<string, boolean>();
	const reachableOnMain = (oid: string, repo: string): boolean => {
		const key = `${repo}\0${oid}`;
		if (reach.has(key)) return reach.get(key) ?? false;
		const tip = tipFor(repo);
		const verdict = tip !== null && isAncestorOf(repo, oid, tip);
		reach.set(key, verdict);
		return verdict;
	};
	const sources = new Set(listed.rows.filter(row => source === null || resolve(row.source) === source).map(row => row.source));
	if (source !== null) sources.add(source);
	let refsBytes: number | null = 0;
	for (const repo of sources) {
		const bytes = preservedRefsBytes(repo);
		if (bytes === null) { refsBytes = null; break; }
		refsBytes += bytes;
	}
	const now = options.now ?? Date.now();
	const snapshot = collectCensus({
		now, source, rows: listed.rows, stamps, serviceReceipts, terminalReceipts: terminal.receipts,
		invalidTerminalReceipts: terminal.invalid,
		unlandedFor: (row) => {
			const tip = tipFor(row.source);
			return tip === null ? null : checkoutPrivateOids(row.path, row.source, tip);
		},
		reachableOnMain,
		sizeFor: (row) => sizeCheckoutBytes(row.path),
		refsBytes, bundlesBytes: archive.bundles, archivesBytes: archive.archives, baseline,
	});
	return { ok: true, snapshot, statePath, scopeKey: scopeKey(source) };
}

export function inspectCheckoutCensus(project: string, home: string, stateRoot?: string): CensusDoctorFinding {
	const computed = computeProductionCensus({
		home, source: project, cwd: project, ...(stateRoot === undefined ? {} : { stateRoot }),
	});
	if (!computed.ok) {
		return {
			component: "checkouts", status: "UNVERIFIED",
			reason: `checkout census inventory unavailable: ${computed.unavailable}`,
			recommended_action: "Run omp-kit checkouts census --json in a repository where ovnfs ls answers; no custody was changed.",
			evidence: { unavailable: computed.unavailable },
		};
	}
	return censusDoctorFinding(computed.snapshot, project);
}

// ---- CLI ----

function refusal(code: string, message: string, remediation: string, rc: 2 | 3 = 2): CliResult {
	return { code: rc, data: { overall: "NOT_RUN", census: null }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

export async function censusCommand(request: ParsedCommand): Promise<CliResult> {
	let home: string;
	try { home = serviceHome(); } catch {
		return refusal("HOME_UNAVAILABLE", "Checkout census needs an absolute HOME",
			"Run with an absolute HOME; no checkout was changed.", 3);
	}
	const sourceFlag = request.flags.get("--source");
	let source: string | null = null;
	if (sourceFlag !== undefined) {
		if (typeof sourceFlag !== "string" || sourceFlag === "" || !isAbsolute(sourceFlag))
			return refusal("CENSUS_SOURCE_INVALID", `--source must be an absolute directory, got ${JSON.stringify(sourceFlag)}`,
				"Pass --source ABS_DIR (for example --source \"$PWD\"); no checkout was changed.");
		source = resolve(sourceFlag);
	}
	const xdg = process.env.XDG_STATE_HOME;
	const computed = computeProductionCensus({
		home, ...(xdg === undefined ? {} : { xdgStateHome: xdg }), source,
		...(source === null ? {} : { cwd: source }),
	});
	if (!computed.ok)
		return refusal("CENSUS_INVENTORY_UNAVAILABLE", `ovnfs checkout inventory is unavailable (${computed.unavailable})`,
			"Run omp-kit checkouts census --json in a repository where ovnfs ls answers; no checkout was changed.", 3);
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
			errors: [{
				code: snapshot.verdict.code,
				message: snapshot.verdict.reasons.join("; "),
				remediation: "Run omp-kit checkouts plan --json to inspect the named checkouts; census changed no custody.",
			}],
		};
	return { code: 0, data, verification: "UNVERIFIED" };
}
