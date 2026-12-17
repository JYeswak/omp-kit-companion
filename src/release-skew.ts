// SKEWRED1 (ompkit-5ugt3): installed kit vs origin/main skew. Read-only: no
// fetch, no network. The local refs/remotes/origin/main is compared against the
// installed release tag v<version>; when the oldest first-parent commit on
// origin/main not contained in that tag is older than 24 h the check is FAIL so
// a stalled release train is seen within a day. An unreadable checkout, ref or
// tag is UNVERIFIED, never OK: absence of evidence must not read as fresh.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "./kitlib/run.ts";
import type { Finding } from "./diagnostics.ts";

/** Injectable seams: tests pin installedVersion and nowMs; git runs for real. */
export interface ReleaseSkewInput {
	/** Kit root whose checkout should carry refs/remotes/origin/main. */
	repo: string;
	/** Installed kit version (x.y.z); null when the installed metadata is unreadable. */
	installedVersion: string | null;
	/** Millis epoch the 24 h comparison is measured against; defaults to Date.now. */
	nowMs?: number;
}

/** The skew budget: Joshua, 2026-12-17. Trail main by more than a day and doctor is RED. */
export const RELEASE_SKEW_LIMIT_MS = 24 * 3_600_000;

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const HEX = /^[0-9a-f]{40,64}$/;
const LOG_ROW = /^([0-9a-f]{40,64}) ([0-9]{1,12})$/;

const finding = (status: Finding["status"], reason: string, recommended_action: string, evidence: Record<string, unknown>): Finding =>
	({ component: "release_skew", status, reason, recommended_action, evidence });

function gitEnv(): Record<string, string | undefined> {
	const env = Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined));
	for (const key of Object.keys(env)) if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") delete env[key];
	return { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
}

function git(repo: string, env: Record<string, string | undefined>, args: string[]): { ok: boolean; out: string } {
	try {
		const result = runSync(["git", ...args], { cwd: repo, env, deadline_s: 30, max_output_bytes: 1 << 20 });
		if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated) return { ok: false, out: "" };
		return { ok: true, out: new TextDecoder().decode(result.stdout).trim() };
	} catch {
		return { ok: false, out: "" };
	}
}

function formatAge(lagMs: number): string {
	const hours = Math.floor(Math.max(0, lagMs) / 3_600_000);
	if (hours < 48) return `${hours} h`;
	return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** The installed version doctor already relies on: the kit root's own package.json. */
export function readInstalledVersion(repo: string): string | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
		const version = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>).version : null;
		return typeof version === "string" && VERSION.test(version) ? version : null;
	} catch {
		return null;
	}
}

function mainPackageVersion(repo: string, env: Record<string, string | undefined>, mainSha: string): string | null {
	const shown = git(repo, env, ["show", `${mainSha}:package.json`]);
	if (!shown.ok) return null;
	try {
		const parsed: unknown = JSON.parse(shown.out);
		const version = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>).version : null;
		return typeof version === "string" && VERSION.test(version) ? version : null;
	} catch {
		return null;
	}
}

export function inspectReleaseSkew(input: ReleaseSkewInput): Finding {
	const nowMs = input.nowMs ?? Date.now();
	const env = gitEnv();
	let canon: string;
	try {
		canon = realpathSync(input.repo);
	} catch {
		return finding("UNVERIFIED", `Kit root ${input.repo} is missing or unreadable, so origin/main cannot be read (no fetch was performed).`,
			"Run doctor from the kit source checkout, where refs/remotes/origin/main is available.", { installed_version: input.installedVersion, proof: "REPO_UNREADABLE" });
	}
	const toplevel = git(input.repo, env, ["rev-parse", "--show-toplevel"]);
	if (!toplevel.ok || toplevel.out !== canon)
		return finding("UNVERIFIED", `Kit root ${input.repo} is not itself a git checkout, so origin/main cannot be read (no fetch was performed).`,
			"Run doctor from the kit source checkout, where refs/remotes/origin/main is available.", { installed_version: input.installedVersion, proof: "NOT_A_CHECKOUT" });
	const main = git(input.repo, env, ["rev-parse", "--verify", "refs/remotes/origin/main"]);
	if (!main.ok || !HEX.test(main.out))
		return finding("UNVERIFIED", `refs/remotes/origin/main is missing or unreadable in ${input.repo}; no fetch was performed, so only the local ref is read and skew is unknown.`,
			"Fetch origin/main in the kit checkout, then rerun omp-kit doctor.", { installed_version: input.installedVersion, proof: "ORIGIN_MAIN_UNREADABLE" });
	const mainSha = main.out;
	if (input.installedVersion === null || !VERSION.test(input.installedVersion))
		return finding("UNVERIFIED", `Installed kit version is unknown (no x.y.z version at ${join(input.repo, "package.json")}), so the release tag cannot be resolved and skew is unknown.`,
			"Repair the installed kit metadata, then rerun omp-kit doctor.", { origin_main: mainSha, proof: "INSTALLED_VERSION_UNKNOWN" });
	const tag = `v${input.installedVersion}`;
	const tagged = git(input.repo, env, ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]);
	if (!tagged.ok || !HEX.test(tagged.out))
		return finding("UNVERIFIED", `Release tag ${tag} for installed omp-kit ${input.installedVersion} is not present locally, so the unreleased range cannot be computed; this is unknown, not fresh.`,
			`Cut the ${tag} release tag or reinstall from a tagged release, then rerun omp-kit doctor.`, { installed_version: input.installedVersion, release_tag: tag, origin_main: mainSha, proof: "RELEASE_TAG_MISSING" });
	const range = git(input.repo, env, ["log", "--first-parent", "--reverse", "--format=%H %ct", `${tag}..refs/remotes/origin/main`]);
	if (!range.ok)
		return finding("UNVERIFIED", `The unreleased range ${tag}..origin/main could not be read in ${input.repo}; skew is unknown.`,
			"Check the kit checkout's git state, then rerun omp-kit doctor.", { installed_version: input.installedVersion, release_tag: tag, origin_main: mainSha, proof: "RANGE_UNREADABLE" });
	const first = range.out === "" ? null : range.out.split("\n")[0] ?? null;
	if (first === null) {
		const mainVersion = mainPackageVersion(input.repo, env, mainSha);
		return finding("OK", `Installed omp-kit ${input.installedVersion} contains origin/main ${mainSha.slice(0, 12)}${mainVersion === null ? "" : ` (main package ${mainVersion})`}: no commit is unreleased.`,
			"No action required.", { installed_version: input.installedVersion, release_tag: tag, origin_main: mainSha, main_version: mainVersion, unreleased_commits: 0, proof: "TAG_RANGE_EMPTY" });
	}
	const row = LOG_ROW.exec(first);
	if (!row) return finding("UNVERIFIED", `The oldest unreleased commit row is not a sha plus committer epoch; skew is unknown.`,
		"Check the kit checkout's git state, then rerun omp-kit doctor.", { installed_version: input.installedVersion, release_tag: tag, origin_main: mainSha, proof: "RANGE_ROW_UNPARSEABLE" });
	const oldestSha = row[1]!, oldestAtMs = Number(row[2]!) * 1000;
	const lagMs = nowMs - oldestAtMs;
	const age = formatAge(lagMs);
	const mainVersion = mainPackageVersion(input.repo, env, mainSha);
	const evidence = { installed_version: input.installedVersion, release_tag: tag, origin_main: mainSha,
		oldest_unreleased: oldestSha, oldest_unreleased_at: new Date(oldestAtMs).toISOString(),
		lag_ms: Math.max(0, lagMs), lag: age, main_version: mainVersion, proof: "FIRST_PARENT_RANGE" };
	if (lagMs > RELEASE_SKEW_LIMIT_MS)
		return finding("FAIL", `Installed omp-kit ${input.installedVersion} trails origin/main by ${age}: oldest unreleased commit ${oldestSha.slice(0, 12)} (main package ${mainVersion ?? "unknown"}) is older than 24 h. Cut a release, or run \`omp-kit update\`.`,
			"Cut a release for main, or run omp-kit update on this seat.", evidence);
	return finding("OK", `Installed omp-kit ${input.installedVersion} trails origin/main by ${age}: oldest unreleased commit ${oldestSha.slice(0, 12)} is under 24 h old.`,
		"No action required.", evidence);
}

/** Doctor wiring: the installed version comes from the kit root's own package.json. */
export function liveReleaseSkew(repo: string): Finding {
	return inspectReleaseSkew({ repo, installedVersion: readInstalledVersion(repo) });
}
