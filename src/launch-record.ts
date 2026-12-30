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
