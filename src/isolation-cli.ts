// isolation-cli.ts — ISOCFG1 (bead ompkit-rquj6): CLI verbs over src/isolation.ts.
//
// Real deps (git porcelain, Board reads, fleet policy, adapters) and real
// routes (shared: reserve-write-release; ovnfs: checkout-commit-land). A route
// failure is a returned refusal, never a throw; nothing here bypasses a guard.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { runSync } from "./kitlib/run.ts";
import { readBoardHoldsSync, releaseBoardSync, reserveBoardSync } from "./fleet-guard/board-read.ts";
import { fleetPolicyState } from "../extensions/fleet-policy.ts";
import type { Finding } from "./diagnostics.ts";
import {
	applyIsolationSet,
	checkIsolation,
	checkIsolationBundles,
	planIsolationSet,
	resolveIsolation,
	undoIsolationSet,
	type IsolationDeps,
	type IsolationMode,
	type IsolationModeOrUnset,
	type IsolationReceipt,
	type IsolationRouteRunner,
} from "./isolation.ts";

function childEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	return env;
}

function realGitStatus(repo: string): string[] | null {
	const run = runSync(["git", "-C", repo, "status", "--porcelain"], { env: childEnv(), deadline_s: 30, max_output_bytes: 1024 * 1024 });
	if (run.timed_out || run.killed || run.rc !== 0) return null;
	return new TextDecoder().decode(run.stdout).split("\n").filter((line) => line.length > 0);
}

function adapterPresent(mode: IsolationModeOrUnset): boolean {
	if (mode !== "ovnfs") return true;
	const run = runSync(["ovnfs", "--help"], { env: childEnv(), deadline_s: 15, max_output_bytes: 64 * 1024 });
	return !run.timed_out && !run.killed && run.rc === 0;
}

function cliRoute(seat: string): IsolationRouteRunner {
	return {
		save: async (repo, message, files) => {
			const paths = files.map((file) => file.path);
			const reserved = reserveBoardSync(repo, seat, paths, message, 30);
			if (!reserved.ok) {
				return { ok: false, code: "ISOLATION_RESERVE_REFUSED", detail: reserved.why, remediation: "Release the conflicting hold or retry; nothing was written." };
			}
			try {
				for (const file of files) {
					mkdirSync(dirname(join(repo, file.path)), { recursive: true });
					writeFileSync(join(repo, file.path), file.bytes);
				}
			} catch (error) {
				releaseBoardSync(repo, seat, paths, 30);
				return { ok: false, code: "ISOLATION_WRITE_FAILED", detail: `shared write failed: ${String(error).slice(0, 200)}`, remediation: "Fix the filesystem error; the hold was released." };
			}
			releaseBoardSync(repo, seat, paths, 30);
			return { ok: true };
		},
		landCheckout: async (repo, message, files) => {
			const name = `iso-${Date.now().toString(36).replace(/[^a-z0-9]/g, "")}`;
			const made = runSync(["ovnfs", "new", "--name", name, "--rev", "HEAD"], { cwd: repo, env: childEnv(), deadline_s: 120, max_output_bytes: 64 * 1024 });
			if (made.timed_out || made.killed || made.rc !== 0) {
				return { ok: false, code: "ISOLATION_CHECKOUT_FAILED", detail: `ovnfs new refused: ${new TextDecoder().decode(made.stderr).slice(0, 200)}`, remediation: "Inspect the ovnfs output; the canonical tree was not touched." };
			}
			const dir = new TextDecoder().decode(made.stdout).trim().split("\n").at(-1) ?? "";
			if (!isAbsolute(dir) || resolve(dir) !== dir) {
				return { ok: false, code: "ISOLATION_CHECKOUT_UNREADABLE", detail: "ovnfs printed no absolute checkout path", remediation: "Remove the checkout with ovnfs rm; the canonical tree was not touched." };
			}
			try {
				for (const file of files) {
					mkdirSync(dirname(join(dir, file.path)), { recursive: true });
					writeFileSync(join(dir, file.path), file.bytes);
				}
			} catch (error) {
				runSync(["ovnfs", "rm", name], { cwd: repo, env: childEnv(), deadline_s: 60, max_output_bytes: 64 * 1024 });
				return { ok: false, code: "ISOLATION_WRITE_FAILED", detail: `checkout write failed: ${String(error).slice(0, 200)}`, remediation: "Fix the filesystem error; the checkout was removed." };
			}
			const added = runSync(["git", "-C", dir, "add", ...files.map((file) => file.path)], { env: childEnv(), deadline_s: 60, max_output_bytes: 64 * 1024 });
			const committed = added.rc === 0
				? runSync(["git", "-C", dir, "commit", "-m", message], { env: childEnv(), deadline_s: 60, max_output_bytes: 256 * 1024 })
				: added;
			if (committed.timed_out || committed.killed || committed.rc !== 0) {
				return { ok: false, code: "ISOLATION_CHECKOUT_COMMIT_FAILED", detail: `checkout commit refused: ${new TextDecoder().decode(committed.stderr).slice(0, 200)}`, remediation: `Inspect the checkout with ovnfs, then remove it (ovnfs rm ${name}); the canonical tree was not touched.` };
			}
			const landed = runSync(["ovnfs", "land", name], { cwd: repo, env: childEnv(), deadline_s: 180, max_output_bytes: 256 * 1024 });
			if (landed.timed_out || landed.killed || landed.rc !== 0) {
				return { ok: false, code: "ISOLATION_LAND_FAILED", detail: `ovnfs land refused: ${new TextDecoder().decode(landed.stderr).slice(0, 200)}`, remediation: `The commit sits in checkout ${name}; land it by hand or remove it (ovnfs rm ${name}).` };
			}
			runSync(["ovnfs", "rm", name], { cwd: repo, env: childEnv(), deadline_s: 60, max_output_bytes: 64 * 1024 });
			return { ok: true };
		},
		reverse: async (repo, receipt, files) => {
			const runner = cliRoute(seat);
			return receipt.route === "shared"
				? runner.save(repo, `undo:${receipt.id}`, files)
				: runner.landCheckout(repo, `undo:${receipt.id}`, files);
		},
	};
}

function fail(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "FAIL", scope: "isolation" }, errors: [{ code, message, remediation }], verification: "UNVERIFIED" };
}

/** Doctor finding for `doctor --scope isolation`: findings, never refusals. */
export async function isolationDoctorFinding(repo: string, kitRoot: string): Promise<Finding> {
	const bundleFindings = checkIsolationBundles(kitRoot);
	const policy = await fleetPolicyState(repo).catch(() => ({ kind: "unavailable", root: repo, reason: "fleet policy read threw" }) as const);
	const deps: IsolationDeps = {
		gitStatus: realGitStatus,
		route: cliRoute("doctor"),
		boardReadable: () => readBoardHoldsSync(repo, 10).ok,
		fleetEnabled: () => policy.kind === "on",
		adapterPresent,
		fileExists: (root, rel) => existsSync(join(root, rel)),
		now: () => new Date().toISOString(),
		newId: () => `iso-${Date.now().toString(36)}`,
	};
	const findings = [...checkIsolation({ env: process.env, repo, kitRoot }, deps), ...bundleFindings];
	if (findings.length === 0) {
		return { component: "isolation", status: "OK", reason: "mode resolves, bundles balance, no findings", recommended_action: "No action required." };
	}
	const hard = findings.some((line) => line.startsWith("BAD_MODE") || line.startsWith("ISOLATION_BUNDLE"));
	return { component: "isolation", status: hard ? "FAIL" : "DEGRADED", reason: findings.join("; ").slice(0, 500), recommended_action: "Run isolation check --json for every finding, then isolation set through the owning route.", evidence: { findings } };
}

export async function isolationCommand(request: ParsedCommand, opts: { repo: string; kitRoot: string }): Promise<CliResult> {
	const { repo, kitRoot } = opts;
	const ctx = { env: process.env, repo, kitRoot };
	const seat = process.env.AGENT_NAME ?? "cli";
	const policy = await fleetPolicyState(repo).catch(() => ({ kind: "unavailable", root: repo, reason: "fleet policy read threw" }) as const);
	const deps: IsolationDeps = {
		gitStatus: realGitStatus,
		route: cliRoute(seat),
		boardReadable: () => readBoardHoldsSync(repo, 10).ok,
		fleetEnabled: () => policy.kind === "on",
		adapterPresent,
		fileExists: (root, rel) => existsSync(join(root, rel)),
		now: () => new Date().toISOString(),
		newId: () => `iso-${Date.now().toString(36)}`,
	};
	const sub = request.command.name;
	if (sub === "show") {
		const resolved = resolveIsolation(ctx);
		return { code: 0, data: { overall: "OK", scope: "isolation", action: "SHOW", mode: resolved.mode, source: resolved.source, setBy: resolved.setBy, overrides: resolved.overrides, bundle: resolved.bundle, error: resolved.error }, verification: "UNVERIFIED" };
	}
	if (sub === "check") {
		const findings = [...checkIsolation(ctx, deps), ...checkIsolationBundles(kitRoot)];
		return findings.length === 0
			? { code: 0, data: { overall: "OK", scope: "isolation", action: "CHECK", findings }, verification: "UNVERIFIED" }
			: { code: 1, data: { overall: "FAIL", scope: "isolation", action: "CHECK", findings }, errors: findings.map((line) => ({ code: line.split(":")[0] ?? "ISOLATION_FINDING", message: line, remediation: "Run isolation show --json, then isolation set through the owning route." })), verification: "UNVERIFIED" };
	}
	if (sub === "set") {
		const undoRaw = request.flags.get("--undo");
		if (typeof undoRaw === "string") {
			if (!request.flags.has("--yes")) return fail("ISOLATION_UNDO_UNCONFIRMED", "Undo needs explicit confirmation", "Re-run with --yes to reverse the receipt through its route.");
			let receipt: IsolationReceipt;
			try {
				receipt = JSON.parse(undoRaw) as IsolationReceipt;
			} catch {
				return fail("ISOLATION_RECEIPT_INVALID", "the --undo value is not JSON", "Pass the receipt object printed by isolation set --apply.");
			}
			const undone = await undoIsolationSet(ctx, receipt, deps);
			if (!undone.ok) return fail(undone.code ?? "ISOLATION_UNDO_FAILED", undone.detail ?? "undo refused", undone.remediation ?? "Inspect the route output.");
			return { code: 0, data: { overall: "OK", scope: "isolation", action: "UNDONE", receipt: undone.receipt }, verification: "UNVERIFIED" };
		}
		const modeRaw = request.flags.get("--mode");
		const mode: IsolationMode | undefined = modeRaw === "ovnfs" || modeRaw === "shared" ? modeRaw : undefined;
		if (mode === undefined) return fail("ISOLATION_MODE_MISSING", "A --mode ovnfs|shared is required", "Pass --mode ovnfs or --mode shared.");
		if (!request.flags.has("--apply")) {
			const plan = planIsolationSet(ctx, mode, deps);
			return { code: 0, data: { overall: "UNVERIFIED", scope: "isolation", action: "PLAN", mode: plan.mode, before: plan.before, route: plan.route, writes: plan.writes, message: plan.message, dirty: plan.dirty }, verification: "UNVERIFIED" };
		}
		if (!request.flags.has("--yes")) return fail("ISOLATION_APPLY_UNCONFIRMED", "Apply needs explicit confirmation", "Re-run with --yes to write through the target mode's route.");
		const setByRaw = request.flags.get("--set-by");
		const applied = await applyIsolationSet(ctx, mode, typeof setByRaw === "string" ? setByRaw : null, deps);
		if (!applied.ok) return fail(applied.code ?? "ISOLATION_APPLY_FAILED", applied.detail ?? "apply refused", applied.remediation ?? "Inspect the route output.");
		return { code: 0, data: { overall: "OK", scope: "isolation", action: "APPLY", receipt: applied.receipt }, verification: "UNVERIFIED" };
	}
	return fail("ISOLATION_SUBCOMMAND_UNKNOWN", `${request.command.name} is not an isolation verb`, "Use isolation show|set|check.");
}
