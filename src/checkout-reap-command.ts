/**
 * checkout-reap-command: the `omp-kit checkouts` subcommands of OVNFS-REAPER1 (ompkit-4ssfue.3).
 * Moved out of src/cli.ts and src/commands.ts so both stayed at their parent line counts.
 */
import { join } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { DataSchema } from "./commands.ts";
import type { CheckoutDiffInput } from "./checkout-reap.ts";
import { serviceHome } from "./service.ts";
import { appendLog } from "./scratch.ts";
import {
	allocatedCheckoutBytes, CHECKOUT_IDLE_DAYS_DEFAULT, checkoutArchiveRoot, diffCheckoutEmpty,
	diskFreeBytes, listIdleEmptyCheckouts, planCheckoutReap, sizeCheckoutBytes,
} from "./checkout-reap.ts";
import { landedPlanRow } from "./checkout-reap-landed.ts";
import type { LandedMainTree } from "./checkout-reap-landed.ts";
import {
	commitsOnMain, planReaperInstall, REAP_BATCH_SIZE_DEFAULT, REAP_BATCH_SIZE_MAX, REAP_IDLE_DAYS_FLOOR, REAP_IDLE_DAYS_MAX,
	REAPER_LABEL, reaperArgvRefusal, reapStatePath, readReapState, reaperLabelScan, resolveMainTip, runCheckoutReapService,
	scanInstalledReaperLabels,
} from "./checkout-reap-service.ts";

export const checkoutData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE"] },
	rows: { type: "array", items: { type: "object", required: ["name", "eligible", "reason"], properties: {
		name: { type: "string" }, path: { type: "string" }, source: { type: "string" }, dirty: { type: "boolean" },
		touched: { type: ["string", "null"] }, idleHours: { type: ["number", "null"] }, eligible: { type: "boolean" },
		reason: { type: "string" }, diffEmpty: { type: ["boolean", "null"] }, bytes: { type: ["number", "null"] },
		removable: { type: "boolean" }, landed: { type: "boolean" }, landed_reason: { type: "string" },
		ignored: { type: "array", items: { type: "object", required: ["path", "disposition"], properties: {
			path: { type: "string" }, disposition: { enum: ["archived", "keep"] } } } },
		untracked: { type: "array", items: { type: "object", required: ["path", "size", "onMain"], properties: {
			path: { type: "string" }, size: { type: ["number", "null"] }, onMain: { type: "boolean" } } } },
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
	const diffCache = new Map<string, CheckoutDiffInput>();
	const diff = (name: string): CheckoutDiffInput => {
		const hit = diffCache.get(name);
		if (hit !== undefined) return hit;
		const value = diffCheckoutEmpty(name, cwd);
		diffCache.set(name, value);
		return value;
	};
	if (sub === "plan") {
		const plan = planCheckoutReap({ idleDays, list, diff, sizeBytes: sizeCheckoutBytes });
		const mainTreeCache = new Map<string, LandedMainTree>();
		const rows = plan.rows.map((row) => {
			if (!row.eligible) return row;
			const rowDiff = row.dirty ? diff(row.name) : { available: true, empty: true };
			const fields = landedPlanRow(row, rowDiff, { mainTip: resolveMainTip(row), mainTreeCache },
				row.diffEmpty === true && commitsOnMain(row));
			return { ...row, ...fields };
		});
		return { code: 0, data: { overall: "OK", rows, eligible: plan.eligible.map((row) => row.name),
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
