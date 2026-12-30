// LANDCLAUDEBIG1 (ompkit-c1juvo): large-repo exact-parent land. A slow private-checkout switch or
// status read is not an unreadable tree: reuse a preconstructed checkout already at the candidate,
// run the checkout/status steps under a bounded parameter (env override, load-scaled, retried once),
// and refuse with the actual git rc/stderr (or timeout) instead of "exited 1 with no output".
import { existsSync, realpathSync } from "node:fs";
import { previewText } from "../extensions/secret-output-guard.ts";
import { checkoutSwitchRemediation } from "./land-checkout-detail.ts";
import type { ExactParentCheckoutRelease, ExactParentReleaseRunners, GitResult } from "./land.ts";

export const LAND_CHECKOUT_DEADLINE_ENV = "OMP_KIT_LAND_CHECKOUT_DEADLINE_S";
export const LAND_CHECKOUT_STATUS_DEADLINE_ENV = "OMP_KIT_LAND_CHECKOUT_STATUS_DEADLINE_S";
const DEFAULT_CHECKOUT_DEADLINE_S = 300;
const DEFAULT_STATUS_DEADLINE_S = 60;
const MAX_DEADLINE_S = 7200;
const MAX_STATUS_BASE_S = 3600;

function deadlineSeconds(env: Record<string, string | undefined>, name: string, fallback: number, max = MAX_DEADLINE_S): number {
	const raw = env[name];
	const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
	return Number.isSafeInteger(value) ? Math.min(max, Math.max(1, value)) : fallback;
}

/** Bounded deadline for creating the private exact-parent checkout (default 300 s, 1..7200). */
export function landCheckoutDeadlineSeconds(env: Record<string, string | undefined> = process.env): number {
	return deadlineSeconds(env, LAND_CHECKOUT_DEADLINE_ENV, DEFAULT_CHECKOUT_DEADLINE_S);
}

/** Bounded, load-scaled deadline for the checkout switch/ref read and its status read (default 60 s base). */
export function landCheckoutStatusDeadlineMs(input: { env?: Record<string, string | undefined>; load?: number } = {}): number {
	const base = deadlineSeconds(input.env ?? process.env, LAND_CHECKOUT_STATUS_DEADLINE_ENV, DEFAULT_STATUS_DEADLINE_S, MAX_STATUS_BASE_S);
	const load = typeof input.load === "number" && Number.isFinite(input.load) ? Math.min(4, Math.max(1, input.load)) : 1;
	return Math.min(MAX_DEADLINE_S * 1000, Math.round(base * load * 1000));
}

function firstStderr(stderr: string | undefined): string {
	const line = (stderr ?? "").split("\n").map((text) => text.trim()).find((text) => text !== "") ?? "";
	return line === "" ? "" : previewText(line, 300);
}

function deadlineText(deadlineMs: number): string {
	return ` after ${String(deadlineMs / 1000)} s`;
}

export type BoundedStatusResult = {
	rc: number; out?: string; err?: string; interrupted?: boolean; timedOut?: boolean; deadlineMs?: number;
};

/** Report a status read's actual rc/stderr or timeout, including how many bounded attempts ran. */
export function exactParentStatusDetail(result: BoundedStatusResult, deadlineMs: number, attempts = 1): string {
	const tries = attempts > 1 ? ` (${String(attempts)} attempts)` : "";
	if (result.timedOut === true || result.interrupted === true)
		return `git status timed out${deadlineText(deadlineMs)}${tries}`;
	const stderr = firstStderr(result.err);
	if (stderr !== "") return `git status exited ${String(result.rc)}: ${stderr}${tries}`;
	return `git status exited ${String(result.rc)} with empty stderr${deadlineText(deadlineMs)}${tries}`;
}

/** Report a switch/ref-read failure with its actual rc/stderr, or the bounded deadline that killed it. */
export function exactParentSwitchDetail(result: Pick<GitResult, "code" | "err" | "interrupted" | "timedOut" | "subcommand">, deadlineMs: number, attempts = 1): string {
	const sub = result.subcommand === undefined || result.subcommand === "" ? "switch" : result.subcommand;
	const tries = attempts > 1 ? ` (${String(attempts)} attempts)` : "";
	if (result.timedOut === true || result.interrupted === true)
		return `git ${sub} timed out${deadlineText(deadlineMs)}${tries}`;
	const stderr = firstStderr(result.err);
	if (stderr !== "") return `git ${sub} exited ${String(result.code)}: ${stderr}${tries}`;
	return `git ${sub} exited ${String(result.code)} with empty stderr${deadlineText(deadlineMs)}${tries}`;
}

/** Run the checkout status read under a bounded deadline; retry once with a doubled bounded deadline on failure. */
export function runExactParentStatusWithRetry<T extends BoundedStatusResult>(
	attempt: (timeoutMs: number) => T,
	options: { env?: Record<string, string | undefined>; load?: number } = {},
): { result: T; attempts: number; deadlineMs: number } {
	const firstMs = landCheckoutStatusDeadlineMs(options);
	const first = attempt(firstMs);
	if (first.rc === 0 && first.interrupted !== true && first.timedOut !== true)
		return { result: first, attempts: 1, deadlineMs: firstMs };
	const retryMs = Math.min(MAX_DEADLINE_S * 1000, Math.round(firstMs * 2));
	return { result: attempt(retryMs), attempts: 2, deadlineMs: retryMs };
}

export type ReusableCheckoutRow = { name: string; path: string; source: string };
export type ReuseResult = { path: string } | { refusal: string } | null;

/** Reuse a preconstructed exact-parent checkout when it belongs to this repo and its HEAD is the candidate. */
export function reusableExactParentCheckout(input: {
	rows: ReadonlyArray<ReusableCheckoutRow>; repo: string; name: string; candidate: string;
	git: (cwd: string, args: string[], timeoutMs: number) => GitResult;
	env?: Record<string, string | undefined>;
}): ReuseResult {
	const row = input.rows.find((entry) => entry.name === input.name);
	if (row === undefined) return null;
	let sameSource = row.source === input.repo;
	if (!sameSource) {
		try { sameSource = realpathSync(row.source) === realpathSync(input.repo); } catch { sameSource = false; }
	}
	if (!sameSource)
		return { refusal: `the existing checkout ${input.name} belongs to ${previewText(row.source, 120)}, not ${input.repo}` };
	if (!existsSync(row.path))
		return { refusal: `the existing checkout ${input.name} path ${previewText(row.path, 200)} is missing` };
	const deadlineMs = landCheckoutStatusDeadlineMs({ env: input.env });
	const head = input.git(row.path, ["rev-parse", "--verify", "HEAD^{commit}"], deadlineMs);
	const tip = head.out.trim();
	if (head.code === 0 && !head.interrupted && !head.timedOut && tip === input.candidate)
		return { path: row.path };
	const why = head.code !== 0 || head.interrupted || head.timedOut
		? exactParentSwitchDetail(head, deadlineMs)
		: `HEAD is ${tip === "" ? "unreadable" : previewText(tip, 80)} rather than ${input.candidate}`;
	return { refusal: `the existing checkout ${input.name} cannot be reused: ${why}` };
}

export type Settlement =
	| { ok: true; switched: GitResult | null; main: GitResult | null }
	| { ok: false; detail: string; remediation: string; switched: GitResult | null };

/** Point the private checkout's main at the candidate; a nonzero switch rc is ignored when main already matches. */
export function settleExactParentCheckout(input: {
	checkout: string; candidate: string; inheritedOk: boolean; inheritedLock?: string;
	switchCheckout: (checkout: string, candidate: string, timeoutMs: number) => GitResult;
	git: (cwd: string, args: string[], timeoutMs: number) => GitResult;
	env?: Record<string, string | undefined>; load?: number;
}): Settlement {
	if (!input.inheritedOk)
		return { ok: false, detail: `could not verify the provenance of ${input.inheritedLock ?? "the inherited ref lock"}`, remediation: checkoutSwitchRemediation(false, null), switched: null };
	const firstMs = landCheckoutStatusDeadlineMs({ env: input.env, load: input.load });
	let deadlineMs = firstMs;
	let switched: GitResult | null = null;
	let main: GitResult | null = null;
	for (let attempt = 1; attempt <= 2; attempt++) {
		switched = input.switchCheckout(input.checkout, input.candidate, deadlineMs);
		main = input.git(input.checkout, ["rev-parse", "--verify", "refs/heads/main^{commit}"], deadlineMs);
		if (main.code === 0 && !main.interrupted && !main.timedOut && main.out.trim() === input.candidate)
			return { ok: true, switched, main };
		if (attempt === 1) deadlineMs = Math.min(MAX_DEADLINE_S * 1000, Math.round(firstMs * 2));
	}
	const detail = switched !== null && (switched.code !== 0 || switched.interrupted || switched.timedOut)
		? exactParentSwitchDetail(switched, deadlineMs, 2)
		: main !== null && (main.code !== 0 || main.interrupted || main.timedOut)
			? exactParentSwitchDetail(main, deadlineMs, 2)
			: `refs/heads/main is ${previewText(main?.out.trim() || "unreadable", 80)} rather than ${input.candidate}`;
	return { ok: false, detail, remediation: checkoutSwitchRemediation(true, switched), switched };
}

/**
 * LANDLEAK1 (ompkit-6nwl2): release the private exact-parent checkout a land run created, or keep it and say
 * why. Removal fires only on positive evidence that the candidate survives elsewhere: a canonical ref still
 * contains it (`for-each-ref --contains`, not `cat-file -e`, which an unreferenced object passes until a gc
 * prunes it), the checkout's main is still exactly the candidate, and its working tree is either clean or
 * snapshotted first. A snapshot refusal, a diverged main or a failed `ovnfs rm` keeps the checkout: custody
 * never discards unique bytes. `ovnfs rm` is retried once, and only when it timed out or was killed.
 */
export async function releaseExactParentCheckout(input: {
	repo: string; candidate: string; name: string; checkout: string; runners: ExactParentReleaseRunners; load?: number;
}): Promise<ExactParentCheckoutRelease> {
	const keep = (reason: string, snapshot: string | null = null): ExactParentCheckoutRelease => ({ removed: false, reason, snapshot });
	try {
		const refs = input.runners.git(input.repo, ["for-each-ref", "--format=%(refname)", "--contains", input.candidate]);
		if (refs.interrupted === true || refs.rc !== 0)
			return keep(`the candidate's reachability could not be proven (git for-each-ref exited ${String(refs.rc)})`);
		if (refs.out.trim().length === 0)
			return keep(`no canonical ref reaches ${input.candidate}, so the checkout may be the only copy of that commit`);
		const mainRef = input.runners.git(input.checkout, ["rev-parse", "--verify", "refs/heads/main"]);
		const mainTip = mainRef.rc === 0 && mainRef.interrupted !== true ? mainRef.out.trim() : "";
		if (mainTip !== input.candidate)
			return keep(`the checkout's main is ${mainTip === "" ? "unreadable" : previewText(mainTip, 80)} rather than ${input.candidate}, so it holds commits the canonical repository does not`);
		const statusRead = runExactParentStatusWithRetry(
			(timeoutMs) => input.runners.git(input.checkout, ["status", "--porcelain", "--untracked-files=all"], timeoutMs),
			{ load: input.load },
		);
		const status = statusRead.result;
		if (status.interrupted === true || status.timedOut === true || status.rc !== 0)
			return keep(`the checkout's working tree could not be read: ${exactParentStatusDetail(status, statusRead.deadlineMs, statusRead.attempts)}`);
		let snapshot: string | null = null;
		if ((status.out ?? "").trim().length > 0) {
			const snap = await input.runners.ovnfs(["snap", input.name, "-m", `land ${input.candidate}`]);
			const lines = (snap.out ?? "").split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
			const id = snap.rc === 0 && snap.timed_out !== true && snap.killed !== true && lines.length > 0 ? lines[lines.length - 1]! : "";
			if (id === "") return keep("the checkout holds uncommitted work that could not be snapshotted");
			snapshot = id;
		}
		let removed = await input.runners.ovnfs(["rm", input.name]);
		if (removed.rc !== 0 && (removed.timed_out === true || removed.killed === true)) removed = await input.runners.ovnfs(["rm", input.name]);
		if (removed.rc !== 0 || removed.timed_out === true || removed.killed === true)
			return keep(`ovnfs rm ${input.name} exited ${String(removed.rc)}`, snapshot);
		return { removed: true, reason: null, snapshot };
	} catch (error) {
		return keep(`the checkout could not be released: ${error instanceof Error ? error.message : String(error)}`);
	}
}
