/**
 * release-controller.ts -- AUTORELEASE1 (ompkit-upgradeloop-qum98.19), slice 1.
 *
 * The release controller entry: it takes the single-issuer release lease, picks
 * the newest first-parent main commit that hosted CI reports green and that is
 * not already released, reads the stock version metadata, runs exactly one
 * main-role qualification, then signs and publishes -- in that order, all while
 * holding the lease. A red base (a failed qualification) is refused before any
 * signing or publishing happens.
 *
 * Selection follows `scripts/autocut.sh`'s plan stage in the one respect this
 * slice needs: walk first-parent main newest first, skip a commit whose verdict
 * is not green, and stop at the first eligible one. Unlike autocut this module
 * never shells a script and never cuts: the commands that answer each question
 * are explicit argv templates (`commandPorts`), so a fixture can stub them and
 * the real service can point them at the stock release tools.
 */
import { run, type RunOptions, type RunResult } from "./kitlib/run.ts";
import { acquireReleaseLease, ReleaseLeaseError, type ReleaseLease } from "./release-lease.ts";

const GIT_OBJECT_ID = /^[0-9a-f]{40,64}$/;
const TOKEN = /%([a-z]+)%/g;
const DEFAULT_COMMITS = ["rev-list", "--first-parent", "--max-count=%limit%", "main"];
const DEFAULT_MAX_CANDIDATES = 50;
const DETAIL_BYTES = 300;

export interface ReleaseSignInput {
	/** The exact source commit being released. */
	sha: string;
	/** The stock version metadata for that source. */
	version: string;
}

export interface QualificationVerdict {
	ok: boolean;
	detail: string;
}

/** Every question the controller asks, and the two acts it performs. */
export interface ReleaseCutPorts {
	/** First-parent main commits, newest first, at most `limit`. */
	mainCommits(limit: number): Promise<string[]>;
	/** Hosted CI is green on the exact source. */
	green(sha: string): Promise<boolean>;
	/** The exact source already has a published release. */
	released(sha: string): Promise<boolean>;
	/** The stock version metadata stated at that source. */
	version(sha: string): Promise<string>;
	/** The one main-role qualification for the chosen base. */
	qualify(sha: string): Promise<QualificationVerdict>;
	/** Developer ID signing with the Studio keychain. */
	sign(input: ReleaseSignInput): Promise<void>;
	/** Publication of the signed release. */
	publish(input: ReleaseSignInput): Promise<void>;
}

export type ReleaseRefusalCode =
	| "RELEASE_LEASE_HELD"
	| "RELEASE_LEASE_LOST"
	| "RELEASE_LEASE_INVALID"
	| "RELEASE_LEASE_IO"
	| "RELEASE_NO_CANDIDATE"
	| "RELEASE_METADATA_INVALID"
	| "RELEASE_BASE_RED"
	| "RELEASE_COMMAND_FAILED";

export type ReleaseCutOutcome =
	| { kind: "cut"; sha: string; version: string; qualified: QualificationVerdict }
	| { kind: "refused"; code: ReleaseRefusalCode; detail: string };

export interface ReleaseCutOptions {
	/** Absolute path of the repository whose release is being issued. */
	repo: string;
	/** Release line the lease covers. Default `v`. */
	prefix?: string;
	/** Absolute lease state directory replacing `<git dir>/omp-kit`. */
	stateDir?: string;
	/** Non-empty one-line identity of the issuing service or seat. */
	issuer: string;
	/** Lease lifetime in milliseconds. */
	leaseTtlMs: number;
	/** Candidate walk bound; the first `maxCandidates` first-parent commits are judged. */
	maxCandidates?: number;
	ports: ReleaseCutPorts;
}

/** One argv template per command; `%sha%`, `%version%` and `%limit%` are substituted per element. */
export interface ReleaseCommandPlan {
	/** Git executable (default `git`). */
	git?: readonly string[];
	/** Args after the git executable for the first-parent walk (default {@link DEFAULT_COMMITS}). */
	commits?: readonly string[];
	green: readonly string[];
	released: readonly string[];
	version: readonly string[];
	qualify: readonly string[];
	sign: readonly string[];
	publish: readonly string[];
}

export interface ReleaseCommandPlanOptions {
	repo: string;
	plan: ReleaseCommandPlan;
	/** Wall-clock bound for one command. */
	deadlineS: number;
	env?: Record<string, string | undefined>;
	/** Process seam; production uses the kitlib bounded runner. */
	run?: (argv: readonly string[], options: RunOptions) => Promise<RunResult>;
}

function substitute(template: readonly string[], values: Record<string, string>): string[] {
	return template.map(argument => argument.replace(TOKEN, (match, name: string) => values[name] ?? match));
}

function decode(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}

function requireCommand(result: RunResult, command: string): RunResult {
	if (result.timed_out) throw new Error(`${command} timed out after ${result.elapsed_s}s`);
	if (result.rc !== 0) throw new Error(`${command} exited ${result.rc === null ? "without a status" : result.rc}: ${decode(result.stderr).slice(0, DETAIL_BYTES)}`);
	return result;
}

/** Ports that answer each question by running one argv command; exit 0 is the affirmative answer. */
export function commandPorts(options: ReleaseCommandPlanOptions): ReleaseCutPorts {
	const { repo, plan, deadlineS } = options;
	const runner = options.run ?? run;
	const git = plan.git ?? ["git"];
	// Only defined values reach the child: kitlib run replaces the environment rather than merging.
	let env: Record<string, string> | undefined;
	if (options.env !== undefined) {
		env = {};
		for (const [key, value] of Object.entries(options.env)) if (value !== undefined) env[key] = value;
	}
	const command = (argv: readonly string[]): Promise<RunResult> =>
		runner(argv, { cwd: repo, env, deadline_s: deadlineS });
	const ask = async (template: readonly string[], values: Record<string, string>, label: string): Promise<boolean> => {
		const result = await command(substitute(template, values));
		if (result.timed_out) throw new Error(`${label} timed out after ${result.elapsed_s}s`);
		return result.rc === 0;
	};
	return {
		mainCommits: async (limit: number): Promise<string[]> => {
			const args = substitute(plan.commits ?? DEFAULT_COMMITS, { limit: String(limit) });
			const result = requireCommand(await command([...git, "--no-pager", "-C", repo, ...args]), "git rev-list");
			return decode(result.stdout).split("\n").map(line => line.trim()).filter(line => GIT_OBJECT_ID.test(line)).slice(0, limit);
		},
		green: sha => ask(plan.green, { sha }, "hosted CI"),
		released: sha => ask(plan.released, { sha }, "released check"),
		version: async (sha: string): Promise<string> => {
			const result = requireCommand(await command(substitute(plan.version, { sha })), "version metadata");
			const version = decode(result.stdout).trim();
			if (version === "" || /\s/.test(version)) throw new Error(`version metadata for ${sha} is not one token`);
			return version;
		},
		qualify: async (sha: string): Promise<QualificationVerdict> => {
			const result = await command(substitute(plan.qualify, { sha }));
			if (result.timed_out) throw new Error(`qualification for ${sha} timed out after ${result.elapsed_s}s`);
			return { ok: result.rc === 0, detail: decode(result.stderr).trim().slice(0, DETAIL_BYTES) };
		},
		sign: async ({ sha, version }: ReleaseSignInput): Promise<void> => {
			requireCommand(await command(substitute(plan.sign, { sha, version })), "sign");
		},
		publish: async ({ sha, version }: ReleaseSignInput): Promise<void> => {
			requireCommand(await command(substitute(plan.publish, { sha, version })), "publish");
		},
	};
}

function refusal(code: ReleaseRefusalCode, detail: string): ReleaseCutOutcome {
	return { kind: "refused", code, detail };
}

/**
 * Takes the lease, selects one base, qualifies it once, signs and publishes.
 * The lease is always released before returning; a completed cut is never
 * relabelled by a late release result.
 */
export async function runReleaseCut(options: ReleaseCutOptions): Promise<ReleaseCutOutcome> {
	const maxCandidates = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
	if (!Number.isSafeInteger(maxCandidates) || maxCandidates <= 0) throw new TypeError(`maxCandidates must be a positive integer, got ${String(maxCandidates)}`);
	let lease: ReleaseLease;
	try {
		lease = acquireReleaseLease({
			repo: options.repo, prefix: options.prefix, stateDir: options.stateDir,
			issuer: options.issuer, ttlMs: options.leaseTtlMs,
		});
	} catch (error) {
		if (error instanceof ReleaseLeaseError) return refusal(error.code, error.message);
		throw error;
	}
	try {
		let candidate: string | null = null;
		for (const sha of await options.ports.mainCommits(maxCandidates)) {
			if (await options.ports.released(sha)) continue;
			if (!(await options.ports.green(sha))) continue;
			candidate = sha;
			break;
		}
		if (candidate === null) return refusal("RELEASE_NO_CANDIDATE", `no first-parent main commit in the last ${maxCandidates} is green and unreleased`);
		const version = await options.ports.version(candidate);
		const qualified = await options.ports.qualify(candidate);
		if (!qualified.ok) return refusal("RELEASE_BASE_RED", `${candidate} failed the main-role qualification: ${qualified.detail}`);
		// One qualification can outlive a short lease; the release still belongs to this issuer.
		lease.refresh(options.leaseTtlMs);
		await options.ports.sign({ sha: candidate, version });
		await options.ports.publish({ sha: candidate, version });
		return { kind: "cut", sha: candidate, version, qualified };
	} catch (error) {
		if (error instanceof ReleaseLeaseError) return refusal(error.code, error.message);
		return refusal("RELEASE_COMMAND_FAILED", error instanceof Error ? error.message : String(error));
	} finally {
		lease.release();
	}
}
