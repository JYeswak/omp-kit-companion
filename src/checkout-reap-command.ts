/**
 * checkout-reap-command: the `omp-kit checkouts` subcommands of OVNFS-REAPER1 (ompkit-4ssfue.3).
 * Moved out of src/cli.ts and src/commands.ts so both stayed at their parent line counts.
 */
import { join } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { censusCommandData } from "./checkout-census.ts";
import { serviceHome } from "./service.ts";
import { appendLog } from "./scratch.ts";
import {
	allocatedCheckoutBytes, CHECKOUT_IDLE_DAYS_DEFAULT, checkoutArchiveRoot, diffCheckoutEmpty,
	diskFreeBytes, listIdleEmptyCheckouts, planCheckoutReap, sizeCheckoutBytes,
} from "./checkout-reap.ts";
import {
	planReaperInstall, REAP_BATCH_SIZE_DEFAULT, REAP_BATCH_SIZE_MAX, REAP_IDLE_DAYS_FLOOR, REAP_IDLE_DAYS_MAX, REAPER_LABEL,
	reaperArgvRefusal, reapStatePath, readReapState, reaperLabelScan, runCheckoutReapService, scanInstalledReaperLabels,
} from "./checkout-reap-service.ts";

export const checkoutData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE"] },
	rows: { type: "array", items: { type: "object", required: ["name", "eligible", "reason"], properties: {
		name: { type: "string" }, path: { type: "string" }, source: { type: "string" }, dirty: { type: "boolean" },
		touched: { type: ["string", "null"] }, idleHours: { type: ["number", "null"] }, eligible: { type: "boolean" },
		reason: { type: "string" }, diffEmpty: { type: ["boolean", "null"] }, bytes: { type: ["number", "null"] },
	} } },
	eligible: { type: "array", items: { type: "string" } },
	reaped: { type: "array", items: { type: "string" } },
	kept: { type: "array", items: { type: "object", required: ["name", "reason"], properties: { name: { type: "string" }, reason: { type: "string" } } } },
	archives: { type: "array", items: { type: "string" } },
	eligibleBytes: { type: "number" }, freedBytes: { type: "number" }, idleDays: { type: "number" },
	freeBytesBefore: { type: ["number", "null"] }, freeBytesAfter: { type: ["number", "null"] }, freedBytesDf: { type: ["number", "null"] },
	stopped: { enum: ["none", "batch", "deadline", "budget"] }, cursor: { type: ["string", "null"] }, receipt: { type: ["object", "null"] },
	label: { type: "string" }, installed: { type: "number" }, duplicates: { type: "array", items: { type: "string" } },
	scratchKept: { type: "array", items: { type: "string" } }, argvRefusal: { type: ["string", "null"] }, plan: { type: "object" },
	statePath: { type: "string" }, lastRun: { type: ["object", "null"] },
} };

export const CHECKOUTS_COMMAND: Command = {
	name: "checkouts",
	description: "Inventory ovnfs checkouts fleet-wide and reap them by rule: archive the diff and untracked files first (checkout.patch plus manifest, verified by git apply --check against the recorded HEAD tree), then remove idle checkouts with an empty diff. Active checkouts are never touched; landed or empty checkouts go first. plan is read-only; reap needs --apply --yes.",
	usage: "checkouts plan|reap|reaper|census [--idle-days N] [--batch-size N] [--source DIR] [--write] [--sizes] [--timeout-ms N] [--apply --yes]", flags: [], subcommands: [
		{ name: "plan", description: "Read-only inventory of every checkout with idle age, diff state, best-effort bytes and eligibility; changes nothing", usage: "checkouts plan [--idle-days N]", flags: [
			{ name: "--idle-days", value: "N", description: "Idle bar in days (default 7, minimum 3 = 72 h floor): only checkouts untouched this long are eligible" },
		], example: "omp-kit checkouts plan --json", runnable: false, dataSchema: checkoutData },
		{ name: "reap", description: "Bounded resumable reap: verify custody, respect owner stamps, lease, identity and fingerprint fences, remove only fenced rows, keep a cursor at $XDG_STATE_HOME/omp-kit/ovnfs-reap.json and emit one schema-pinned receipt; a deadline or budget refusal exits 3 and keeps partial progress", usage: "checkouts reap [--idle-days N] [--batch-size N] [--budget-s N] [--budget-bytes N] --apply --yes", flags: [
			{ name: "--idle-days", value: "N", description: "Idle bar in days (default 7, minimum 3 = 72 h floor; automatic runs never remove checkouts with own work)" },
			{ name: "--batch-size", value: "N", description: "Rows considered in one run (default 100, 1..1000); remaining rows stay pending for the next run" },
			{ name: "--budget-s", value: "N", description: "Wall-clock budget in seconds (default 600); a run not starting with its reserve left stops with exit 3" },
			{ name: "--budget-bytes", value: "N", description: "Allocated-byte budget for one run; a row that would exceed it stops the run with exit 3" },
			{ name: "--apply", description: "Request guarded apply" },
			{ name: "--yes", description: "Confirm the apply in noninteractive mode" },
		], example: "omp-kit checkouts reap --apply --yes --batch-size 100 --json", runnable: false, mutation: true, dataSchema: checkoutData },
		{ name: "reaper", description: "Read-only status of the installed ai.zeststream.ovnfs-reaper label: scope argv, duplicate reaper labels, scratch jobs left alone, install plan paths and the last run receipt", usage: "checkouts reaper", flags: [], example: "omp-kit checkouts reaper --json", runnable: false, dataSchema: checkoutData },
		{ name: "census", description: "Read-only scoped checkout census: owner/touched/size unknowns, deduplicated unlanded OID loss, allocated byte census and one orphan/growth threshold verdict; --write records the baseline and chief signal without mutating custody", usage: "checkouts census [--source DIR] [--write] [--sizes] [--timeout-ms N]", flags: [
			{ name: "--source", value: "DIR", description: "Absolute project source directory to scope the census" },
			{ name: "--write", description: "Record the census baseline and chief signal (no checkout is changed)" },
			{ name: "--sizes", description: "Measure allocated bytes per checkout (otherwise size is unknown)" },
			{ name: "--timeout-ms", value: "N", description: "Overall census deadline in milliseconds (default 60000)" },
			{ name: "--timeout-s", value: "N", description: "Overall census deadline in seconds" },
		], example: "omp-kit checkouts census --source \"$PWD\" --write --json", runnable: false, dataSchema: censusCommandData },
	], example: "omp-kit checkouts plan --json", runnable: false, dataSchema: checkoutData,
};

function refusal(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

export async function checkoutsCommand(request: ParsedCommand): Promise<CliResult> {
	const sub = request.command.name;
	let home: string;
	try {
		home = serviceHome();
	} catch {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "Checkout commands need an absolute HOME",
				remediation: "Run with an absolute HOME; no checkout was changed." }], verification: "UNVERIFIED" };
	}
	const idleFlag = request.flags.get("--idle-days");
	const idleDays = typeof idleFlag === "string" && idleFlag !== "" ? Number(idleFlag) : CHECKOUT_IDLE_DAYS_DEFAULT;
	if (!Number.isInteger(idleDays) || idleDays > REAP_IDLE_DAYS_MAX)
		return refusal("CHECKOUTS_IDLE_INVALID", `--idle-days must be an integer ${REAP_IDLE_DAYS_FLOOR}..${REAP_IDLE_DAYS_MAX}`,
			"Pass --idle-days 7 (the default); nothing was changed.");
	if (idleDays < REAP_IDLE_DAYS_FLOOR)
		return refusal("CHECKOUTS_IDLE_BELOW_FLOOR", `--idle-days ${idleDays} is below the ${REAP_IDLE_DAYS_FLOOR}-day (72 h) floor`,
			"Pass --idle-days 3..90 (72 h floor); nothing was changed.");
	const cwd = process.cwd();
	const list = () => listIdleEmptyCheckouts(cwd, idleDays);
	const diff = (name: string) => diffCheckoutEmpty(name, cwd);
	if (sub === "plan") {
		const plan = planCheckoutReap({ idleDays, list, diff, sizeBytes: sizeCheckoutBytes });
		return { code: 0, data: { overall: "OK", rows: plan.rows, eligible: plan.eligible.map((row) => row.name),
			eligibleBytes: plan.eligibleBytes, unmeasuredBytes: plan.unmeasuredBytes, idleDays }, verification: "UNVERIFIED" };
	}
	if (sub === "reap") {
		if (!request.flags.has("--apply") || !request.flags.has("--yes")) {
			return refusal("CHECKOUTS_REQUIRES_APPLY", "checkouts reap archives and removes checkouts",
				"Re-run with --apply --yes, or run checkouts plan to preview without changing anything.");
		}
		const batchFlag = request.flags.get("--batch-size");
		const batchSize = typeof batchFlag === "string" && batchFlag !== "" ? Number(batchFlag) : REAP_BATCH_SIZE_DEFAULT;
		if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > REAP_BATCH_SIZE_MAX)
			return refusal("CHECKOUTS_BATCH_INVALID", `--batch-size must be an integer 1..${REAP_BATCH_SIZE_MAX}`,
				"Pass --batch-size 100; nothing was changed.");
		const budgetFlag = request.flags.get("--budget-bytes");
		const budgetBytes = typeof budgetFlag === "string" && budgetFlag !== "" ? Number(budgetFlag) : null;
		if (budgetBytes !== null && (!Number.isInteger(budgetBytes) || budgetBytes < 0))
			return refusal("CHECKOUTS_BUDGET_INVALID", "--budget-bytes must be a non-negative integer",
				"Pass --budget-bytes 104857600; nothing was changed.");
		const secondsFlag = request.flags.get("--budget-s");
		const budgetS = typeof secondsFlag === "string" && secondsFlag !== "" ? Number(secondsFlag) : null;
		if (budgetS !== null && (!Number.isInteger(budgetS) || budgetS < 1))
			return refusal("CHECKOUTS_BUDGET_INVALID", "--budget-s must be a positive integer",
				"Pass --budget-s 600; nothing was changed.");
		const archiveRoot = checkoutArchiveRoot(home);
		const installedLabels = scanInstalledReaperLabels(home);
		const outcome = runCheckoutReapService({
			home, ...(process.env.XDG_STATE_HOME === undefined ? {} : { xdgStateHome: process.env.XDG_STATE_HOME }),
			idleDays, batchSize,
			...(budgetBytes === null ? {} : { budgetBytes }),
			...(budgetS === null ? {} : { budgetMs: budgetS * 1000 }),
			list, diff, archiveRoot, freeBytes: () => diskFreeBytes(archiveRoot),
			size: (path) => allocatedCheckoutBytes(path),
			log: (event) => { try { appendLog(home, event as unknown as Parameters<typeof appendLog>[1]); } catch { /* receipts never fail a reap */ } },
			alarm: (message) => { process.stderr.write(`checkouts reap: ${message}\n`); },
			installedServices: reaperLabelScan(installedLabels).ours.length,
			releaseId: process.env.OMP_KIT_RELEASE ?? "worktree",
		});
		if (outcome.receipt === null)
			return refusal(outcome.code, outcome.message, "Run checkouts plan --json; no checkout was removed.");
		const receipt = outcome.receipt;
		const failed = receipt.kept.filter((row) => row.reason === "rm-failed").length;
		const data = { overall: outcome.exitCode === 3 ? "FINDINGS" : receipt.removed.length > 0 ? "CHANGED" : "OK",
			eligible: receipt.scan_scope.checkouts, reaped: receipt.removed, kept: receipt.kept, archives: receipt.archives,
			eligibleBytes: receipt.measured_bytes, unmeasuredBytes: receipt.unmeasured_rows, freedBytes: receipt.measured_bytes,
			freeBytesBefore: null, freeBytesAfter: null, freedBytesDf: null, idleDays, stopped: receipt.stopped,
			cursor: receipt.cursor, receipt };
		if (outcome.exitCode === 3)
			return { code: 3, data, verification: "UNVERIFIED",
				errors: [{ code: outcome.code, message: outcome.message,
					remediation: "The cursor is kept at $XDG_STATE_HOME/omp-kit/ovnfs-reap.json; the next run resumes where this one stopped." }] };
		return { code: failed > 0 ? 1 : 0, data, verification: "UNVERIFIED" };
	}
	if (sub === "reaper") {
		const labels = scanInstalledReaperLabels(home);
		const scan = reaperLabelScan(labels);
		const plan = planReaperInstall({ home, ...(process.env.XDG_STATE_HOME === undefined ? {} : { xdgStateHome: process.env.XDG_STATE_HOME }),
			kitBin: process.env.OMP_KIT_BIN ?? join(home, ".local", "bin", "omp-kit"), workspace: cwd });
		const state = readReapState(reapStatePath(home, process.env.XDG_STATE_HOME));
		const argvRefusal = reaperArgvRefusal(plan.argv);
		const problem = scan.duplicates.length > 0 || argvRefusal !== null;
		return { code: problem ? 1 : 0, verification: "UNVERIFIED",
			data: { overall: problem ? "FINDINGS" : "OK", label: REAPER_LABEL, installed: scan.ours.length,
				duplicates: scan.duplicates, scratchKept: scan.scratchKept, argvRefusal, plan,
				statePath: reapStatePath(home, process.env.XDG_STATE_HOME), cursor: state.last_completed, lastRun: state.receipt } };
	}
	return refusal("UNKNOWN_CHECKOUTS_COMMAND", `Unknown checkouts subcommand: ${sub}`, "Run omp-kit help checkouts for exact grammar.");
}
