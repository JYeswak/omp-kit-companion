/**
 * Per-launch records: one typed join over (launch id, model, task class, verifier family).
 * Credit is awarded only to an eligible item whose launch id matches the record's launch id;
 * unrelated activity and blocked items are never credited.
 */

export type LaunchRecordField = "launchId" | "model" | "taskClass" | "verifierFamily";

export type LaunchRecord = Readonly<{
	launchId: string;
	model: string;
	taskClass: string;
	verifierFamily: string;
}>;

export type LaunchRecordInput = Partial<Record<LaunchRecordField, string | null | undefined>>;

export type ExpectedLaunch = Partial<Record<LaunchRecordField, string | null | undefined>>;

export type ItemStatus = "eligible" | "blocked";

export type LaunchItem = Readonly<{
	itemId: string;
	launchId?: string | null;
	status: ItemStatus;
	model?: string | null;
	taskClass?: string | null;
	verifierFamily?: string | null;
}>;

export type RefusalCode = "MISSING_FIELD" | "MISMATCHED_FIELD" | "UNRELATED_LAUNCH" | "BLOCKED_ITEM";

export type Refusal = Readonly<{
	code: RefusalCode;
	field: LaunchRecordField | "itemId" | "status";
	message: string;
}>;

export type JoinResult =
	| Readonly<{ ok: true; record: LaunchRecord; refusals: readonly [] }>
	| Readonly<{ ok: false; record: null; refusals: readonly Refusal[] }>;

export type CreditResult =
	| Readonly<{
			credited: true;
			itemId: string;
			launchId: string;
			status: "eligible";
			record: LaunchRecord;
			refusals: readonly [];
	  }>
	| Readonly<{
			credited: false;
			itemId: string | null;
			launchId: string | null;
			status: ItemStatus | null;
			record: LaunchRecord | null;
			refusals: readonly Refusal[];
	  }>;

const RECORD_FIELDS: readonly LaunchRecordField[] = ["launchId", "model", "taskClass", "verifierFamily"];
const ITEM_FIELDS: readonly LaunchRecordField[] = ["model", "taskClass", "verifierFamily"];

function clean(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/**
 * Join one per-launch record from its four required fields. Missing or blank fields, and fields
 * that disagree with `expected` when supplied, return typed refusals instead of a partial record.
 */
export function joinLaunchRecord(input: LaunchRecordInput, expected: ExpectedLaunch = {}): JoinResult {
	const refusals: Refusal[] = [];
	const joined: Partial<Record<LaunchRecordField, string>> = {};
	for (const field of RECORD_FIELDS) {
		const value = clean(input[field]);
		const want = clean(expected[field]);
		if (value === null) {
			refusals.push({ code: "MISSING_FIELD", field, message: `${field} is required for a launch record` });
			continue;
		}
		if (want !== null && value !== want) {
			refusals.push({
				code: "MISMATCHED_FIELD",
				field,
				message: `${field} "${value}" does not match the expected value "${want}"`,
			});
			continue;
		}
		joined[field] = value;
	}
	if (refusals.length > 0) return { ok: false, record: null, refusals };
	return {
		ok: true,
		record: {
			launchId: joined.launchId as string,
			model: joined.model as string,
			taskClass: joined.taskClass as string,
			verifierFamily: joined.verifierFamily as string,
		},
		refusals: [],
	};
}

/**
 * Credit one item to a launch record. Only an eligible item whose launch id matches the record's
 * launch id is credited. A blocked item, an item from another launch, or an item whose model/task
 * class/verifier family disagrees with the record returns credited: false with typed refusals.
 */
export function creditLaunchItem(record: LaunchRecord, item: LaunchItem): CreditResult {
	const itemId = clean(item.itemId);
	const status = item.status;
	const itemLaunchId = clean(item.launchId);

	const refusals: Refusal[] = [];
	if (itemId === null) {
		refusals.push({ code: "MISSING_FIELD", field: "itemId", message: "itemId is required to credit an item" });
	}
	if (status !== "eligible" && status !== "blocked") {
		refusals.push({ code: "MISSING_FIELD", field: "status", message: "status must be eligible or blocked" });
	}
	if (itemLaunchId === null) {
		refusals.push({ code: "MISSING_FIELD", field: "launchId", message: "item launchId is required to credit an item" });
	} else if (itemLaunchId !== record.launchId) {
		refusals.push({
			code: "UNRELATED_LAUNCH",
			field: "launchId",
			message: `item belongs to launch "${itemLaunchId}", not "${record.launchId}"`,
		});
	}
	for (const field of ITEM_FIELDS) {
		const value = clean(item[field]);
		if (value !== null && value !== record[field]) {
			refusals.push({
				code: "MISMATCHED_FIELD",
				field,
				message: `${field} "${value}" does not match the launch record value "${record[field]}"`,
			});
		}
	}
	if (refusals.length > 0) {
		return {
			credited: false,
			itemId,
			launchId: itemLaunchId,
			status: status === "eligible" || status === "blocked" ? status : null,
			record,
			refusals,
		};
	}
	if (status === "blocked") {
		return {
			credited: false,
			itemId,
			launchId: itemLaunchId,
			status,
			record,
			refusals: [{ code: "BLOCKED_ITEM", field: "status", message: `item "${itemId}" is blocked and is not credited` }],
		};
	}
	return {
		credited: true,
		itemId: itemId as string,
		launchId: record.launchId,
		status: "eligible",
		record,
		refusals: [],
	};
}

/** Credit a batch of items against records keyed by launch id; each item is checked against its own launch record only. */
export function creditLaunchItems(
	records: readonly LaunchRecord[],
	items: readonly LaunchItem[],
): readonly CreditResult[] {
	const byLaunch = new Map<string, LaunchRecord>();
	for (const record of records) {
		if (byLaunch.has(record.launchId)) continue;
		byLaunch.set(record.launchId, record);
	}
	return items.map((item) => {
		const launchId = clean(item.launchId);
		const record = launchId === null ? undefined : byLaunch.get(launchId);
		if (record === undefined) {
			return {
				credited: false,
				itemId: clean(item.itemId),
				launchId,
				status: item.status === "eligible" || item.status === "blocked" ? item.status : null,
				record: null,
				refusals: [
					{
						code: "UNRELATED_LAUNCH",
						field: "launchId",
						message:
							launchId === null
								? "item launchId is required to credit an item"
								: `item launch "${launchId}" has no per-launch record`,
					},
				],
			};
		}
		return creditLaunchItem(record, item);
	});
}

export type CcEventCostRow = Readonly<{
	launchId: string;
	cost_usd: number;
	started_ms: number;
	finished_ms: number;
}>;

export type CostRefusalCode = "MISSING_FIELD" | "MALFORMED_ROW" | "DUPLICATE_ROW";

export type CostRefusal = Readonly<{
	code: CostRefusalCode;
	field: "launchId" | "cost_usd" | "started_ms" | "finished_ms";
	message: string;
}>;

export type LaunchCostResult =
	| Readonly<{
			ok: true;
			known: boolean;
			launchId: string;
			cost_usd: number | null;
			wall_ms: number | null;
			refusals: readonly [];
	  }>
	| Readonly<{
			ok: false;
			known: false;
			launchId: string | null;
			cost_usd: null;
			wall_ms: null;
			refusals: readonly CostRefusal[];
	  }>;

function finiteNonNegative(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function finiteNonNegativeInt(value: unknown): value is number {
	return finiteNonNegative(value) && Number.isInteger(value);
}

/**
 * Join cost_usd and wall time for one launch id from cc-events rows. A missing row is unknown
 * (null), never zero; malformed rows and duplicate rows for a launch id are refused.
 */
export function joinLaunchCost(
	launchId: string | null | undefined,
	rows: readonly unknown[],
): LaunchCostResult {
	const wanted = clean(launchId);
	if (wanted === null) {
		return {
			ok: false,
			known: false,
			launchId: null,
			cost_usd: null,
			wall_ms: null,
			refusals: [{ code: "MISSING_FIELD", field: "launchId", message: "launchId is required to join cost" }],
		};
	}
	const matched: CcEventCostRow[] = [];
	for (const raw of rows) {
		if (typeof raw !== "object" || raw === null) {
			return {
				ok: false,
				known: false,
				launchId: wanted,
				cost_usd: null,
				wall_ms: null,
				refusals: [{ code: "MALFORMED_ROW", field: "launchId", message: "cc-events row must be an object" }],
			};
		}
		const row = raw as Record<string, unknown>;
		const rowLaunchId = clean(row.launchId as string | null | undefined);
		if (rowLaunchId === null) {
			return {
				ok: false,
				known: false,
				launchId: wanted,
				cost_usd: null,
				wall_ms: null,
				refusals: [{ code: "MALFORMED_ROW", field: "launchId", message: "cc-events row launchId is required" }],
			};
		}
		if (rowLaunchId !== wanted) continue;
		if (!finiteNonNegative(row.cost_usd)) {
			return {
				ok: false,
				known: false,
				launchId: wanted,
				cost_usd: null,
				wall_ms: null,
				refusals: [{ code: "MALFORMED_ROW", field: "cost_usd", message: "cost_usd must be a finite non-negative number" }],
			};
		}
		if (!finiteNonNegativeInt(row.started_ms)) {
			return {
				ok: false,
				known: false,
				launchId: wanted,
				cost_usd: null,
				wall_ms: null,
				refusals: [{ code: "MALFORMED_ROW", field: "started_ms", message: "started_ms must be a non-negative integer" }],
			};
		}
		if (!finiteNonNegativeInt(row.finished_ms)) {
			return {
				ok: false,
				known: false,
				launchId: wanted,
				cost_usd: null,
				wall_ms: null,
				refusals: [{ code: "MALFORMED_ROW", field: "finished_ms", message: "finished_ms must be a non-negative integer" }],
			};
		}
		if (row.finished_ms < row.started_ms) {
			return {
				ok: false,
				known: false,
				launchId: wanted,
				cost_usd: null,
				wall_ms: null,
				refusals: [
					{ code: "MALFORMED_ROW", field: "finished_ms", message: "finished_ms must not precede started_ms" },
				],
			};
		}
		matched.push({
			launchId: rowLaunchId,
			cost_usd: row.cost_usd,
			started_ms: row.started_ms,
			finished_ms: row.finished_ms,
		});
	}
	if (matched.length === 0) {
		return { ok: true, known: false, launchId: wanted, cost_usd: null, wall_ms: null, refusals: [] };
	}
	if (matched.length > 1) {
		return {
			ok: false,
			known: false,
			launchId: wanted,
			cost_usd: null,
			wall_ms: null,
			refusals: [
				{
					code: "DUPLICATE_ROW",
					field: "launchId",
					message: `launch "${wanted}" has ${matched.length} cc-events rows`,
				},
			],
		};
	}
	const row = matched[0] as CcEventCostRow;
	return {
		ok: true,
		known: true,
		launchId: wanted,
		cost_usd: row.cost_usd,
		wall_ms: row.finished_ms - row.started_ms,
		refusals: [],
	};
}

export type VerifiedOutcomeInput = Readonly<{
	itemId?: string | null;
	launchId?: string | null;
	author?: string | null;
	verifier?: string | null;
	verified?: boolean | null;
	closedAtMs?: number | null;
	costUsd?: number | null;
	wallMs?: number | null;
}>;

export type VerifiedOutcomeRefusalCode =
	| "MISSING_FIELD"
	| "MALFORMED_FIELD"
	| "AUTHOR_SELF_VERIFIED"
	| "UNVERIFIED";

export type VerifiedOutcomeRefusal = Readonly<{
	code: VerifiedOutcomeRefusalCode;
	field: "itemId" | "launchId" | "author" | "verifier" | "verified" | "closedAtMs" | "costUsd" | "wallMs";
	message: string;
}>;

export type VerifiedOutcome = Readonly<{
	itemId: string;
	launchId: string;
	author: string;
	verifier: string;
	closedAtMs: number;
	costUsd: number | null;
	wallMs: number | null;
}>;

export type VerifiedOutcomeResult =
	| Readonly<{ ok: true; outcome: VerifiedOutcome; refusals: readonly [] }>
	| Readonly<{ ok: false; outcome: null; refusals: readonly VerifiedOutcomeRefusal[] }>;

function optionalFiniteNonNegative(value: unknown): number | null | undefined {
	if (value === undefined || value === null) return null;
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
	return undefined;
}

/**
 * Join one verified close outcome. A close counts only when it names an author and a distinct
 * non-author verifier, carries verified: true, and has an integer close timestamp. Author
 * self-verification, missing verifier evidence, unverified closes, and malformed optional
 * cost/wall values are refused; optional costUsd/wallMs stay null when absent rather than zero.
 */
export function joinVerifiedOutcome(input: unknown): VerifiedOutcomeResult {
	const refusals: VerifiedOutcomeRefusal[] = [];
	if (typeof input !== "object" || input === null) {
		return {
			ok: false,
			outcome: null,
			refusals: [{ code: "MALFORMED_FIELD", field: "itemId", message: "outcome must be an object" }],
		};
	}
	const row = input as Record<string, unknown>;
	const rawItemId = clean(row.itemId as string | null | undefined);
	const rawLaunchId = clean(row.launchId as string | null | undefined);
	const rawAuthor = clean(row.author as string | null | undefined);
	const rawVerifier = clean(row.verifier as string | null | undefined);
	if (rawItemId === null) {
		refusals.push({ code: "MISSING_FIELD", field: "itemId", message: "itemId is required for a verified outcome" });
	}
	if (rawLaunchId === null) {
		refusals.push({ code: "MISSING_FIELD", field: "launchId", message: "launchId is required for a verified outcome" });
	}
	if (rawAuthor === null) {
		refusals.push({ code: "MISSING_FIELD", field: "author", message: "author is required to rule out self-verification" });
	}
	if (rawVerifier === null) {
		refusals.push({ code: "MISSING_FIELD", field: "verifier", message: "non-author verifier evidence is required" });
	}
	if (row.verified !== true) {
		refusals.push({ code: "UNVERIFIED", field: "verified", message: "outcome must carry verified: true" });
	}
	if (rawAuthor !== null && rawVerifier !== null && rawAuthor.toLowerCase() === rawVerifier.toLowerCase()) {
		refusals.push({
			code: "AUTHOR_SELF_VERIFIED",
			field: "verifier",
			message: `verifier "${rawVerifier}" is the author and cannot verify their own close`,
		});
	}
	if (!finiteNonNegativeInt(row.closedAtMs)) {
		refusals.push({
			code: "MALFORMED_FIELD",
			field: "closedAtMs",
			message: "closedAtMs must be a non-negative integer",
		});
	}
	const costUsd = optionalFiniteNonNegative(row.costUsd);
	if (costUsd === undefined) {
		refusals.push({
			code: "MALFORMED_FIELD",
			field: "costUsd",
			message: "costUsd must be a finite non-negative number when supplied",
		});
	}
	const wallMs = optionalFiniteNonNegative(row.wallMs);
	if (wallMs === undefined) {
		refusals.push({
			code: "MALFORMED_FIELD",
			field: "wallMs",
			message: "wallMs must be a finite non-negative number when supplied",
		});
	}
	if (refusals.length > 0) return { ok: false, outcome: null, refusals };
	return {
		ok: true,
		outcome: {
			itemId: rawItemId as string,
			launchId: rawLaunchId as string,
			author: rawAuthor as string,
			verifier: rawVerifier as string,
			closedAtMs: row.closedAtMs as number,
			costUsd: (costUsd ?? null) as number | null,
			wallMs: (wallMs ?? null) as number | null,
		},
		refusals: [],
	};
}

export type WeeklyRollupBucket = Readonly<{
	weekStart: string;
	weekStartMs: number;
	verifiedCount: number;
	itemIds: readonly string[];
}>;

export type RollupRefusedEntry = Readonly<{
	index: number;
	itemId: string | null;
	refusals: readonly VerifiedOutcomeRefusal[];
}>;

export type WeeklyVerifiedRollup = Readonly<{
	totalVerified: number;
	weeks: readonly WeeklyRollupBucket[];
	refused: readonly RollupRefusedEntry[];
}>;

const DAY_MS = 86_400_000;

/** UTC Monday 00:00 of the ISO week containing `ms`. */
export function utcWeekStartMs(ms: number): number {
	const dayStart = Math.floor(ms / DAY_MS) * DAY_MS;
	const weekday = (new Date(dayStart).getUTCDay() + 6) % 7; // Monday = 0
	return dayStart - weekday * DAY_MS;
}

/**
 * Bucket verified closes by UTC ISO week. Each entry is joined through joinVerifiedOutcome;
 * only closes verified by a distinct non-author verifier are counted, while author-verified,
 * unverified, missing-evidence, and malformed entries are refused and excluded.
 */
export function rollupVerifiedClosesByWeek(inputs: readonly unknown[]): WeeklyVerifiedRollup {
	const buckets = new Map<number, { weekStart: string; weekStartMs: number; itemIds: string[] }>();
	const refused: RollupRefusedEntry[] = [];
	let totalVerified = 0;
	for (let index = 0; index < inputs.length; index += 1) {
		const input = inputs[index];
		const joined = joinVerifiedOutcome(input);
		if (!joined.ok) {
			const rawItemId = typeof input === "object" && input !== null ? clean((input as Record<string, unknown>).itemId as string | null | undefined) : null;
			refused.push({ index, itemId: rawItemId, refusals: joined.refusals });
			continue;
		}
		const weekStartMs = utcWeekStartMs(joined.outcome.closedAtMs);
		let bucket = buckets.get(weekStartMs);
		if (bucket === undefined) {
			bucket = {
				weekStart: new Date(weekStartMs).toISOString().slice(0, 10),
				weekStartMs,
				itemIds: [],
			};
			buckets.set(weekStartMs, bucket);
		}
		bucket.itemIds.push(joined.outcome.itemId);
		totalVerified += 1;
	}
	const weeks: WeeklyRollupBucket[] = [...buckets.values()]
		.sort((a, b) => a.weekStartMs - b.weekStartMs)
		.map((bucket) => ({
			weekStart: bucket.weekStart,
			weekStartMs: bucket.weekStartMs,
			verifiedCount: bucket.itemIds.length,
			itemIds: [...bucket.itemIds],
		}));
	return { totalVerified, weeks, refused };
}
