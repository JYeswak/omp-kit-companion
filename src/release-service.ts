/**
 * release-service.ts -- AUTORELEASE1 (ompkit-upgradeloop-qum98.19), slice 2.
 *
 * The supervised release service: `service run release` reads the release
 * target and its six command templates from fleet-watch.json and runs the
 * controller (src/release-controller.ts) under the single-issuer lease
 * (src/release-lease.ts). One issuer holds the lease, so a second service tick
 * or a hand run refuses `RELEASE_LEASE_HELD` instead of cutting twice. Every
 * command is an operator-supplied argv template, so a fixture stubs all six
 * and the live service points them at the stock release tools; no signing key,
 * hosted CI or published release is touched by a fixture.
 */
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { commandPorts, runReleaseCut, type ReleaseCommandPlan, type ReleaseCutOutcome } from "./release-controller.ts";

/** The service job name, the fleet-watch.json key holding its target, and the lease issuer identity. */
export const RELEASE_JOB = "release";
export const RELEASE_CONFIG_KEY = "release";
export const RELEASE_ISSUER = "com.omp-kit.release";

/**
 * Measured qualification cost. The main-role suite runs four remote shards of
 * about 150 files each and one shard takes 250-265 s (the 2026-12-14
 * AUTORELEASE1 measurement); this takes the worst case, the shards running one
 * after another, so a release attempt is minutes, not seconds. The run cap and
 * the per-command deadline below are set above this cost, never at a "fast"
 * number a longer suite would silently outlive.
 */
export const RELEASE_QUALIFICATION_SHARDS = 4;
export const RELEASE_SHARD_SECONDS = 265;
export const RELEASE_QUALIFICATION_COST_MS = RELEASE_QUALIFICATION_SHARDS * RELEASE_SHARD_SECONDS * 1_000;
/** One command's wall-clock bound: the full qualification cost plus 600 s of headroom. */
export const RELEASE_COMMAND_DEADLINE_S = RELEASE_QUALIFICATION_COST_MS / 1_000 + 600;
/** Lease lifetime for one attempt: select, qualify (minutes), sign and publish. */
export const RELEASE_LEASE_TTL_MS = RELEASE_QUALIFICATION_COST_MS + 1_800_000;

export interface ReleaseTarget {
	/** Absolute path of the repository whose release is being issued. */
	repo: string;
	/** Release line the lease covers; the controller default `v` when absent. */
	prefix?: string;
	/** Candidate walk bound; the controller default when absent. */
	maxCandidates?: number;
	plan: ReleaseCommandPlan;
}

export type ReleaseTargetRead =
	| { ok: true; target: ReleaseTarget }
	| { ok: false; code: "RELEASE_TARGET_UNCONFIGURED" | "RELEASE_TARGET_INVALID"; reason: string };

const PLAN_KEYS = ["green", "released", "version", "qualify", "sign", "publish"] as const;

function templateArg(value: unknown): value is string {
	return typeof value === "string" && value !== "" && !/[\0\r\n]/.test(value);
}

/** A command template: a non-empty argv whose elements are single-line strings. */
function template(value: unknown): string[] | null {
	return Array.isArray(value) && value.length > 0 && value.every(templateArg) ? (value as string[]) : null;
}

/** The six required templates, or the name of the first one that is absent or malformed. */
function readPlan(value: unknown): ReleaseCommandPlan | string {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return "plan must be an object of argv templates";
	const record = value as Record<string, unknown>;
	const plan: Record<string, string[]> = {};
	for (const key of PLAN_KEYS) {
		const templates = template(record[key]);
		if (templates === null) return `plan.${key} must be a non-empty argv of single-line strings`;
		plan[key] = templates;
	}
	const git = record["git"] === undefined ? undefined : template(record["git"]);
	if (git === null) return "plan.git must be a non-empty argv of single-line strings";
	const commits = record["commits"] === undefined ? undefined : template(record["commits"]);
	if (commits === null) return "plan.commits must be a non-empty argv of single-line strings";
	return { ...(git ? { git } : {}), ...(commits ? { commits } : {}), ...plan } as unknown as ReleaseCommandPlan;
}

/**
 * Read the release job's target from operator data: the `release` key of
 * fleet-watch.json holds the command (`{argv, cwd}`, resolved by the service)
 * plus this service's own fields -- `repo`, optional `prefix`/`maxCandidates`
 * and the six-template `plan`. An absent file or key is UNCONFIGURED; anything
 * present but unusable is INVALID with the reason. Never throws.
 */
export function readReleaseTarget(configPath: string): ReleaseTargetRead {
	let text: string;
	try {
		text = readFileSync(configPath, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT"
			? { ok: false, code: "RELEASE_TARGET_UNCONFIGURED", reason: `${configPath} does not exist` }
			: { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${configPath} is unreadable (${code ?? "error"})` };
	}
	let config: unknown;
	try {
		config = JSON.parse(text);
	} catch {
		return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${configPath} is not valid JSON` };
	}
	if (typeof config !== "object" || config === null || Array.isArray(config)) {
		return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${configPath} is not a JSON object` };
	}
	const entry = (config as Record<string, unknown>)[RELEASE_CONFIG_KEY];
	if (entry === undefined) return { ok: false, code: "RELEASE_TARGET_UNCONFIGURED", reason: `${configPath} has no ${RELEASE_CONFIG_KEY} key` };
	if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
		return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${RELEASE_CONFIG_KEY} must be an object` };
	}
	const { repo, prefix, maxCandidates, plan } = entry as Record<string, unknown>;
	if (typeof repo !== "string" || !isAbsolute(repo)) {
		return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${RELEASE_CONFIG_KEY}.repo must be an absolute path` };
	}
	if (prefix !== undefined && !(typeof prefix === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(prefix))) {
		return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${RELEASE_CONFIG_KEY}.prefix must be a lowercase release prefix` };
	}
	if (maxCandidates !== undefined && !(Number.isSafeInteger(maxCandidates) && (maxCandidates as number) > 0)) {
		return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${RELEASE_CONFIG_KEY}.maxCandidates must be a positive integer` };
	}
	const read = readPlan(plan);
	if (typeof read === "string") return { ok: false, code: "RELEASE_TARGET_INVALID", reason: `${RELEASE_CONFIG_KEY}.${read}` };
	return { ok: true, target: {
		repo,
		...(typeof prefix === "string" ? { prefix } : {}),
		...(typeof maxCandidates === "number" ? { maxCandidates } : {}),
		plan: read,
	} };
}

export interface ReleaseServiceOptions extends ReleaseTarget {
	/** Issuer identity in the lease record; the service label by default. */
	issuer?: string;
	leaseTtlMs?: number;
	/** Wall-clock bound for one plan command; {@link RELEASE_COMMAND_DEADLINE_S} by default. */
	deadlineS?: number;
	/** Environment for every plan command; the ambient environment when absent. */
	env?: Record<string, string | undefined>;
}

/**
 * Run the release controller for one target: the controller takes the real
 * lease before it walks a single candidate commit, so a second issuer refuses
 * with `RELEASE_LEASE_HELD` and never signs or publishes.
 */
export async function runReleaseService(options: ReleaseServiceOptions): Promise<ReleaseCutOutcome> {
	return runReleaseCut({
		repo: options.repo,
		prefix: options.prefix,
		issuer: options.issuer ?? RELEASE_ISSUER,
		leaseTtlMs: options.leaseTtlMs ?? RELEASE_LEASE_TTL_MS,
		maxCandidates: options.maxCandidates,
		ports: commandPorts({
			repo: options.repo,
			plan: options.plan,
			deadlineS: options.deadlineS ?? RELEASE_COMMAND_DEADLINE_S,
			env: options.env,
		}),
	});
}

/**
 * The supervised command line the job's plist/unit runs. Documented for
 * fleet-watch.json's `release.argv`, so an operator names the kit's own leased
 * entry and not a second, unleased publisher.
 */
export function releaseServiceArgv(launcher: string): string[] {
	return [launcher, "service", "run", RELEASE_JOB];
}
