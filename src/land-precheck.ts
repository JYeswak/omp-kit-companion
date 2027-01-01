import type { CliResult } from "./cli.ts";
import { preflightCatchUp, type CatchUpPreflight } from "./converge.ts";
import { runSync as kitlibRunSync } from "./kitlib/run.ts";

export type CanonicalCatchUp = { state: string; conflicts: string[]; untouched?: string[] };
export type CheckoutDivergence = { ahead: number; behind: number; dirty_paths: string[] };

/** LANDIDENT1: report conflicts and shared paths whose bytes already match the candidate untouched. */
function catchUpReport(pre: CatchUpPreflight): CanonicalCatchUp {
	return { state: pre.state, conflicts: pre.conflicts, ...(pre.untouched?.length ? { untouched: pre.untouched } : {}) };
}

/** PUBLISHADV1: compute the canonical checkout's catch-up state and conflicting paths, or null when unreadable. */
export function canonicalCatchUpAdvisory(repo: string, candidate: string, pushRepo: string): CanonicalCatchUp | null {
	try {
		if (git(repo, ["cat-file", "-e", `${candidate}^{commit}`]).code !== 0)
			git(repo, ["fetch", "--no-tags", "-q", pushRepo, candidate]);
		return catchUpReport(preflightCatchUp(repo, candidate));
	} catch {
		return null;
	}
}

/** GATEPREORDER1: name how the canonical checkout diverged from fresh origin/main when its catch-up merge conflicts. */
export function canonicalCheckoutDivergence(repo: string, base: string): CheckoutDivergence {
	const dirty_paths: string[] = [];
	const status = git(repo, ["status", "--porcelain"]);
	if (status.code === 0)
		for (const line of status.out.split("\n")) {
			if (line.trim() === "") continue;
			const path = line.slice(3).trim();
			if (path !== "") dirty_paths.push(path);
		}
	let ahead = 0;
	let behind = 0;
	const counts = git(repo, ["rev-list", "--left-right", "--count", `refs/heads/main...${base}`]);
	if (counts.code === 0) {
		const [left, right] = counts.out.trim().split(/\s+/).map(Number);
		if (Number.isFinite(left) && Number.isFinite(right)) { ahead = left!; behind = right!; }
	}
	return { ahead, behind, dirty_paths };
}

/** GATEPREORDER1: refuse a candidate whose canonical catch-up merge conflicts before the expensive fresh gate.
 * Conflicts already present between canonical local main and the candidate BASE are advisory (reported by
 * canonicalCatchUpAdvisory after publication); only conflicts the candidate itself ADDS refuse here. */
export function canonicalCatchUpPrecheck(
	repo: string, candidate: string, base: string,
	input: { owner: string; paths: string[]; check: unknown; phases: unknown },
): CliResult | null {
	const started = performance.now();
	try {
		const pre = preflightCatchUp(repo, candidate);
		if (pre.conflicts.length === 0) return null;
		let baseConflicts: string[] = [];
		try { baseConflicts = candidate === base ? pre.conflicts : preflightCatchUp(repo, base).conflicts; } catch { baseConflicts = []; }
		const inherited = new Set(baseConflicts);
		const added = pre.conflicts.filter((path) => !inherited.has(path));
		if (added.length === 0) return null;
		const elapsedMs = performance.now() - started;
		const divergence = canonicalCheckoutDivergence(repo, base);
		const named = added.slice(0, 8).join(", ");
		const more = added.length > 8 ? ` (+${String(added.length - 8)} more)` : "";
		const dirty = divergence.dirty_paths.length === 0 ? "" : `, ${String(divergence.dirty_paths.length)} dirty path(s)`;
		const inheritedNote = inherited.size === 0 ? "" : `; ${String(inherited.size)} existing base conflict(s) are advisory`;
		return {
			code: 1,
			data: {
				overall: "REFUSED", commit: candidate, candidate_sha: candidate, pushed_sha: null, owner: input.owner, paths: input.paths, base,
				check: input.check, phases: input.phases,
				canonical_catch_up: catchUpReport(pre),
				checkout_divergence: divergence,
				precheck_elapsed_ms: elapsedMs,
			},
			errors: [{
				code: "LAND_CANONICAL_MERGE_CONFLICT",
				message: `The canonical checkout cannot merge ${candidate.slice(0, 12)} without conflicts at: ${named}${more}${inheritedNote}; canonical main is ${String(divergence.ahead)} ahead and ${String(divergence.behind)} behind origin/main ${base.slice(0, 12)}${dirty}; the fresh gate did not run and nothing was published`,
				remediation: `Resolve exactly those paths in the canonical checkout (align local main with origin/main, then merge) or land from the canonical checkout; nothing was published and the fresh gate was skipped.`,
			}],
			verification: "PERFORMED",
		};
	} catch {
		return null;
	}
}

function git(repo: string, args: string[]): { code: number; out: string } {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	const run = kitlibRunSync(["git", ...args], { cwd: repo, env, deadline_s: 30, max_output_bytes: 64 * 1024 * 1024 });
	return { code: run.rc ?? 1, out: new TextDecoder().decode(run.stdout) };
}
