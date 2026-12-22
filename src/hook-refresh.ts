// hook-refresh.ts — HOOKREFRESHALL1 (ompkit-1ra0d.77): kit-update refreshes the
// kit hook members installed in every fleet project.
//
// Background: kit-update relinked the plugin and services but never re-ran
// scripts/install-commit-msg-bead.sh in projects, so cfsios, localbench, jev
// and zestroku kept running a stale 49-omp-kit-stale-worktree (454b1fc4)
// without the blame-skip fix shipped since v0.2.54.
//
// Contract:
// - After a successful install, runKitUpdateJob re-runs the hook installer
//   for every fleet-watch sessions[].repo that already has kit hook members
//   installed, whatever its pullEnabled. pullEnabled is a work-supply pause
//   (it gates sends and pulls), not a hook-membership signal. A repo with no
//   kit member installed is never written. Each member's before/after sha256
//   is recorded. Installed members are deployment artifacts: in a hooks dir
//   inside the work tree (core.hooksPath=.githooks, e.g.
//   clutterfreespaces.ios) the installer lists them in the repo's
//   info/exclude, so a refresh leaves nothing to commit. Only a refreshed
//   member the repo still tracks records PENDING_COMMIT with its paths, for the
//   repo's director to commit or untrack (owner route); kit-update never commits.
// - `doctor --scope hooks` (via diagnose()) lists per repo the members the
//   active release's scripts/install-commit-msg-bead.sh --check names as
//   MISSING or STALE. The installer is the one member list; nothing here
//   mirrors it by hand.
// - PUSHGATEREFRESH1 (ompkit-1ra0d.120): the same pass also covers the
//   pre-push fresh gate install-pre-push-gate.sh installs. Both installers'
//   --check outputs merge into the one member list; a stale installed gate is
//   rewritten from the release copy, while a repo that never had the gate
//   installed is never planted one (its MISSING lines are not drift).
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, readdirSync, statSync } from "node:fs";
import { run, runSync } from "./kitlib/run.ts";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { fleetWatchRepos } from "./scratch.ts";

/**
 * One member an installer's --check names. The installers are the member
 * lists (HOOKREFRESHALL1): the census and the refresh parse their
 * `MISSING installed member: <dest>` and
 * `STALE installed member: <dest> differs from <src>` lines, so a member an
 * installer gains is seen with no change here. Parsed with prefix/suffix
 * string ops, not patterns. Both the commit-msg bead installer and the
 * pre-push gate installer name their members this way (PUSHGATEREFRESH1).
 * A missing or inactive chain runner is drift too: git would run no member
 * at all, so the census keeps the installer's rc 3 verdict instead of
 * reporting FRESH. `STALE chain runner: <dest> lacks <generation>` and
 * `STALE chain runner: <dest> not executable` parse to a STALE row pinned at
 * the runner itself (installed and source digests are equal by construction,
 * which still reads STALE); `MISSING chain runner: <dest>` parses to MISSING.
 */
const PRE_PUSH_MISSING_PREFIX = "install-pre-push-gate: MISSING installed member: ";
const MISSING_PREFIXES = [
	"install-commit-msg-bead: MISSING installed member: ",
	PRE_PUSH_MISSING_PREFIX,
];
const STALE_PREFIXES = [
	"install-commit-msg-bead: STALE installed member: ",
	"install-pre-push-gate: STALE installed member: ",
];
const STALE_MID = " differs from ";
const RERUN_SUFFIX = "; rerun ";
const STALE_RUNNER_PREFIX = "install-commit-msg-bead: STALE chain runner: ";
const MISSING_RUNNER_PREFIX = "install-commit-msg-bead: MISSING chain runner: ";
function matchPrefix(line: string, prefixes: string[]): string | null {
	for (const prefix of prefixes) {
		if (line.startsWith(prefix)) return line.slice(prefix.length);
	}
	return null;
}
/** One member an installer's --check names: where it must be, where it comes from, and its drift. */
export interface CheckMember {
	dest: string;
	src: string | null;
	kind: "MISSING" | "STALE";
}
export function parseCheckMembers(output: string): CheckMember[] {
	const found: CheckMember[] = [];
	const seen = new Set<string>();
	for (const line of output.split("\n")) {
		const missing = matchPrefix(line, MISSING_PREFIXES);
		if (missing !== null) {
			const dest = missing.trim();
			if (dest.length === 0 || seen.has(`M:${dest}`)) continue;
			seen.add(`M:${dest}`);
			found.push({ dest, src: null, kind: "MISSING" });
			continue;
		}
		const staleRunner = matchPrefix(line, [STALE_RUNNER_PREFIX]);
		if (staleRunner !== null) {
			const rerunAt = staleRunner.lastIndexOf(RERUN_SUFFIX);
			const core = rerunAt >= 0 ? staleRunner.slice(0, rerunAt) : staleRunner;
			// "<dest> lacks <generation>" or "<dest> not executable".
			let dest = "";
			for (const mid of [" lacks ", " not executable"]) {
				const at = core.indexOf(mid);
				if (at >= 0) { dest = core.slice(0, at).trim(); break; }
			}
			if (dest.length === 0 || seen.has(`S:${dest}`)) continue;
			seen.add(`S:${dest}`);
			// The runner is the enforcement point, not a content copy: pin
			// src to dest so equal installed/source digests still read STALE.
			found.push({ dest, src: dest, kind: "STALE" });
			continue;
		}
		const missingRunner = matchPrefix(line, [MISSING_RUNNER_PREFIX]);
		if (missingRunner !== null) {
			const rerunAt = missingRunner.lastIndexOf(RERUN_SUFFIX);
			const dest = (rerunAt >= 0 ? missingRunner.slice(0, rerunAt) : missingRunner).trim();
			if (dest.length === 0 || seen.has(`M:${dest}`)) continue;
			seen.add(`M:${dest}`);
			found.push({ dest, src: null, kind: "MISSING" });
			continue;
		}
		const staleRest = matchPrefix(line, STALE_PREFIXES);
		if (staleRest === null) continue;
		const rerunAt = staleRest.lastIndexOf(RERUN_SUFFIX);
		const core = rerunAt >= 0 ? staleRest.slice(0, rerunAt) : staleRest;
		const midAt = core.indexOf(STALE_MID);
		if (midAt < 0) continue;
		const dest = core.slice(0, midAt).trim();
		const src = core.slice(midAt + STALE_MID.length).trim();
		if (dest.length === 0 || src.length === 0 || seen.has(`S:${dest}`)) continue;
		seen.add(`S:${dest}`);
		found.push({ dest, src, kind: "STALE" });
	}
	return found;
}
/** Installer --check outcome for one repo: rc 0 is fresh, rc 3 names drift. */
export interface HookCheckResult { rc: number | null; output: string; }
/** A --check result the census can judge: it ran and either passed or named drift. */
export function checkUsable(check: HookCheckResult): boolean {
	return check.rc === 0 || check.rc === 3;
}
type HookMemberStatus = "FRESH" | "MISSING" | "STALE" | "SOURCE_MISSING";
export interface HookMemberRow {
	member: string;
	installed_sha256: string | null;
	source_sha256: string | null;
	status: HookMemberStatus;
}
export interface HookRepoRow {
	repo: string;
	source: string;
	hooks_dir: string | null;
	hooks_path_config: string | null;
	/** True when the hooks dir holds git-tracked files (owner-route commit). */
	tracked: boolean;
	members: HookMemberRow[];
	/** Installed rel paths (under the hooks dir) that are STALE or MISSING. */
	stale: string[];
	state: "FRESH" | "STALE" | "UNREADABLE" | "SOURCE_MISSING";
}

export interface HookFreshnessIo {
	repos(): { repo: string; source: string }[];
	kitRoot(): string;
	digest(path: string): string | null;
	hooksDir(repo: string): { dir: string | null; config: string | null; tracked: boolean };
	/** Active release's installers --check <repo>, bead plus pre-push gate (bounded). */
	check(repo: string): Promise<HookCheckResult>;
	/** True when the hooks dir holds at least one installed kit member. */
	hasKitMembers(dir: string): boolean;
}

export function digestBytes(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** The hooks dir git would use for repo (same command the installer uses). */
function resolveHooksDir(repo: string): string | null {
	const gitPath = gitOut(repo, ["rev-parse", "--git-path", "hooks"])?.trim() || null;
	if (!gitPath) return null;
	return isAbsolute(gitPath) ? gitPath : resolve(repo, gitPath);
}
/** True when dir holds a 40-/41-omp-kit-* member: proof the installer ran here. */
export function dirHasKitMembers(dir: string): boolean {
	const stack: string[] = [dir];
	let seen = 0;
	while (stack.length > 0) {
		const cur = stack.pop() as string;
		let entries;
		try {
			entries = readdirSync(cur, { withFileTypes: true });
		} catch {
			return false;
		}
		for (const entry of entries) {
			seen += 1;
			if (seen > 2000) return false;
			if (entry.name === ".git") continue;
			if (entry.isSymbolicLink()) continue;
			if (entry.isFile() && (entry.name.startsWith("40-omp-kit-") || entry.name.startsWith("41-omp-kit-"))) return true;
			if (entry.isDirectory() && stack.length < 64) stack.push(join(cur, entry.name));
		}
	}
	return false;
}
/**
 * sessions[].repo (absolute, existing) that already has kit hook members
 * installed, whatever its pullEnabled: the refresh write set. A repo with no
 * kit member installed is never written.
 */
export function installedHookRepos(home: string): { repo: string; source: string }[] {
	let config: unknown;
	try {
		const path = process.env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(home, ".config", "omp-kit", "fleet-watch.json");
		config = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return [];
	}
	if (typeof config !== "object" || config === null) return [];
	const sessions = (config as Record<string, unknown>).sessions;
	if (!Array.isArray(sessions)) return [];
	const found: { repo: string; source: string }[] = [];
	for (const row of sessions) {
		if (typeof row !== "object" || row === null) continue;
		const record = row as Record<string, unknown>;
		if (typeof record.repo !== "string" || !isAbsolute(record.repo)) continue;
		try {
			if (!statSync(record.repo).isDirectory()) continue;
		} catch {
			continue;
		}
		const dir = resolveHooksDir(record.repo);
		if (dir === null) continue;
		let present = false;
		try {
			present = dirHasKitMembers(dir);
		} catch {
			continue;
		}
		if (!present) continue;
		const session = typeof record.session === "string" ? record.session : "unnamed";
		found.push({ repo: record.repo, source: `fleet-watch:${session}` });
	}
	return found;
}

/**
 * Installed rel under the hooks dir when dest sits inside it, else the dest. The installer prints
 * resolved paths, so a repo reached through a symlink (macOS /tmp -> /private/tmp) is matched
 * against the hooks dir's real path too.
 */
function memberName(hooksDir: string, dest: string): string {
	let real = hooksDir;
	try {
		real = realpathSync(hooksDir);
	} catch {
		// An unreadable hooks dir keeps the lexical comparison only.
	}
	for (const dir of real === hooksDir ? [hooksDir] : [hooksDir, real]) {
		const rel = relative(dir, dest);
		if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
	}
	return dest;
}
/**
 * Per-repo freshness from the active release's
 * scripts/install-commit-msg-bead.sh --check <repo>: each MISSING/STALE line
 * becomes a member row. A repo whose check cannot run (or answers outside
 * rc 0/3 with nothing parsed) is UNREADABLE, never FRESH.
 */
export async function censusHookFreshness(io: HookFreshnessIo): Promise<HookRepoRow[]> {
	const seen = new Set<string>();
	const rows: HookRepoRow[] = [];
	for (const entry of io.repos()) {
		const repo = resolve(entry.repo);
		if (seen.has(repo)) continue;
		seen.add(repo);
		const located = io.hooksDir(repo);
		if (located.dir === null) {
			rows.push({ repo, source: entry.source, hooks_dir: null, hooks_path_config: located.config, tracked: false, members: [], stale: [], state: "UNREADABLE" });
			continue;
		}
		let checked: HookCheckResult;
		try {
			checked = await io.check(repo);
		} catch {
			checked = { rc: null, output: "" };
		}
		const problems = parseCheckMembers(checked.output);
		if (!checkUsable(checked) && problems.length === 0) {
			rows.push({ repo, source: entry.source, hooks_dir: located.dir, hooks_path_config: located.config, tracked: false, members: [], stale: [], state: "UNREADABLE" });
			continue;
		}
		const members: HookMemberRow[] = [];
		const stale: string[] = [];
		let sourceMissing = false;
		for (const problem of problems) {
			const member = memberName(located.dir, problem.dest);
			const installedDigest = io.digest(problem.dest);
			const sourceDigest = problem.src === null ? null : io.digest(problem.src);
			let status: HookMemberStatus;
			if (installedDigest === null) {
				status = "MISSING";
			} else if (sourceDigest === null) {
				status = "SOURCE_MISSING";
				sourceMissing = true;
			} else {
				status = "STALE";
			}
			if (status === "MISSING" || status === "STALE") stale.push(member);
			members.push({ member, installed_sha256: installedDigest, source_sha256: sourceDigest, status });
		}
		rows.push({
			repo, source: entry.source, hooks_dir: located.dir, hooks_path_config: located.config,
			tracked: located.tracked, members, stale,
			state: stale.length > 0 ? "STALE" : sourceMissing ? "SOURCE_MISSING" : "FRESH",
		});
	}
	return rows;
}

// A doctor suggestion is a command for the operator, never executed by the census.
const quoteHookPath = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export async function inspectHooks(io: HookFreshnessIo): Promise<Finding[]> {
	const rows = await censusHookFreshness(io);
	const staleRepos = rows.filter((row) => row.state === "STALE");
	const unreadable = rows.filter((row) => row.state === "UNREADABLE");
	const status = rows.length === 0 ? "UNVERIFIED" : staleRepos.length > 0 ? "DEGRADED" : unreadable.length > 0 ? "UNVERIFIED" : "OK";
	const reason = rows.length === 0
		? "No repo list: fleet-watch.json names none, so no hook member was checked"
		: `${rows.length} repo(s), ${rows.length - staleRepos.length - unreadable.length} with every hook member matching the active release`
			+ (staleRepos.length ? `; STALE: ${staleRepos.map((row) => `${basename(row.repo)} (${row.stale.join(", ")})`).join("; ")}` : "")
			+ (unreadable.length ? `; ${unreadable.length} repo path(s) unreadable` : "");
	const trackedPending = staleRepos.filter((row) => row.tracked).map((row) => row.repo);
	const missingMembers = staleRepos.flatMap(row => row.members.filter(member => member.status === "MISSING")
		.map(member => ({ repo: row.repo, member: member.member })));
	const helperRepos = new Set(missingMembers.filter(({ member }) =>
		member.endsWith("/kitlib-tmp.sh") || member.endsWith("/kitlib-findings.sh")).map(({ repo }) => repo));
	const install = join(io.kitRoot(), "scripts", "install-commit-msg-bead.sh");
	const repair = staleRepos.map(({ repo }) => helperRepos.has(repo)
		? `sh ${quoteHookPath(install)} ${quoteHookPath(repo)}`
		: `omp-kit doctor --scope hooks --project ${quoteHookPath(repo)}`).join("\n");
	return [{
		component: "hooks",
		status,
		reason,
		recommended_action: staleRepos.length > 0
			? `Repair missing kitlib helpers or diagnose other hook drift:\n${repair}` + (trackedPending.length > 0
				? `\n${trackedPending.map(repo => basename(repo)).join(", ")} track(s) files in its hooks path: its director commits or untracks refreshed tracked members with a Bead: trailer under a reservation — kit-update never commits them.`
				: "")
			: rows.length === 0 ? "Register the fleet repos in fleet-watch.json." : "No action required.",
		evidence: {
			source: "fleet-watch.json repos vs active release scripts/",
			repos: rows.length,
			stale_repos: staleRepos.map((row) => row.repo),
			tracked_pending_commit: trackedPending,
			unreadable: unreadable.map((row) => row.repo),
			stale_members: staleRepos.map((row) => ({ repo: row.repo, hooks_dir: row.hooks_dir, tracked: row.tracked, members: row.stale })),
			missing_members: missingMembers,
		},
	}];
}

/** Use the installers' complete manifests, not the fleet census's mirrored subset. */
export async function inspectHookInstallers(repo: string, kitRoot: string): Promise<Finding[]> {
	const findings: Finding[] = [];
	for (const installer of ["install-pre-push-gate.sh", "install-commit-msg-bead.sh"]) {
		const script = join(kitRoot, "scripts", installer);
		// The fresh-gate installer installs its own checkout; the bead installer
		// explicitly accepts a target repo. Never suggest passing it to the former.
		const repair = installer === "install-pre-push-gate.sh"
			? `cd ${quoteHookPath(repo)} && sh scripts/install-pre-push-gate.sh`
			: `sh ${quoteHookPath(script)} ${quoteHookPath(repo)}`;
		try {
			const result = await run(["sh", script, "--check", repo], { deadline_s: 30, max_output_bytes: 64 * 1024 });
			const complete = !result.timed_out && !result.killed && !result.truncated;
			const status = complete && result.rc === 0 ? "OK" : complete && result.rc === 3 ? "DRIFT" : "UNVERIFIED";
			const output = `${Buffer.from(result.stdout).toString("utf8")}\n${Buffer.from(result.stderr).toString("utf8")}`.trim();
			findings.push({
				component: "hooks", status,
				reason: `${repo}: ${installer} --check: ${status}\n${output}`,
				recommended_action: status === "OK" ? "No action required." : `Reinstall: ${repair}; then rerun omp-kit doctor --scope hooks --project ${quoteHookPath(repo)}.`,
				evidence: { repo, installer: script, rc: result.rc, timed_out: result.timed_out, truncated: result.truncated, output, reinstall_command: repair },
			});
		} catch (error) {
			findings.push({
				component: "hooks", status: "UNVERIFIED",
				reason: `${repo}: ${installer} --check could not run: ${error instanceof Error ? error.message : String(error)}`,
				recommended_action: `Reinstall: ${repair}; then rerun the hooks doctor.`,
				evidence: { repo, installer: script, reinstall_command: repair },
			});
		}
	}
	return findings;
}

/** The subset of absolute paths git tracks in repo (ls-files); a path git cannot answer for counts as tracked. */
function trackedPaths(repo: string, paths: string[]): string[] {
	const listed = gitOut(repo, ["ls-files", "-z", "--", ...paths.map((path) => relative(repo, path))]);
	if (listed === null) return paths;
	const tracked = new Set(listed.split("\0").filter((rel) => rel.length > 0).map((rel) => resolve(repo, rel)));
	return paths.filter((path) => tracked.has(resolve(path)));
}

function gitOut(repo: string, args: string[]): string | null {
	try {
		const run = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
		if (run.status !== 0) return null;
		return String(run.stdout ?? "");
	} catch {
		return null;
	}
}

/**
 * Check one repo with the active release's installers through the bounded
 * run() primitive (never spawnSync: the installers fork). The pre-push gate
 * installer names its member the same way the bead installer names its
 * own (PUSHGATEREFRESH1), so both outputs merge into one member list.
 * A pre-push MISSING line is not drift: the gate is managed where installed,
 * never planted by the refresh into a repo that never had it. Only its STALE
 * lines join the merged output, plus a MISSING pysafe helper while its gate is
 * installed beside it (a gated checkout that would fail every push).
 */
function dropNeverInstalledGateLines(output: string): string {
	return output.split("\n").filter((line) => {
		if (!line.startsWith(PRE_PUSH_MISSING_PREFIX)) return true;
		const dest = line.slice(PRE_PUSH_MISSING_PREFIX.length).trim();
		return basename(dest) === "pysafe.py" && existsSync(join(dirname(dest), "40-omp-kit-fresh-gate"));
	}).join("\n");
}
async function checkOne(script: string, repo: string): Promise<HookCheckResult> {
	try {
		const result = await run(["sh", script, "--check", repo], { deadline_s: 30, max_output_bytes: 64 * 1024 });
		const output = `${Buffer.from(result.stdout).toString("utf8")}\n${Buffer.from(result.stderr).toString("utf8")}`;
		return { rc: result.rc, output };
	} catch {
		return { rc: null, output: "" };
	}
}
async function liveCheck(kitRoot: string, repo: string): Promise<HookCheckResult> {
	const bead = await checkOne(join(kitRoot, "scripts/install-commit-msg-bead.sh"), repo);
	const gate = await checkOne(join(kitRoot, "scripts/install-pre-push-gate.sh"), repo);
	if (!checkUsable(bead) || !checkUsable(gate)) {
		return { rc: null, output: `${bead.output}\n${gate.output}` };
	}
	const rc = bead.rc === 3 || gate.rc === 3 ? 3 : 0;
	return { rc, output: `${bead.output}\n${dropNeverInstalledGateLines(gate.output)}` };
}
function liveFreshnessExtras(kitRoot: string): Pick<HookFreshnessIo, "check" | "hasKitMembers"> {
	return {
		check: (repo) => liveCheck(kitRoot, repo),
		hasKitMembers: (dir) => {
			try {
				return dirHasKitMembers(dir);
			} catch {
				return false;
			}
		},
	};
}
export function liveHookFreshnessIo(home: string, kitRoot: string): HookFreshnessIo {
	const base = home || process.env.HOME || homedir();
	return {
		repos: () => fleetWatchRepos(base).map((entry) => {
			try {
				return { repo: realpathSync(entry.repo), source: entry.source };
			} catch {
				return entry;
			}
		}),
		kitRoot: () => kitRoot,
		digest: (path) => {
			try {
				const stat = lstatSync(path);
				if (!stat.isFile()) return null;
				return digestBytes(readFileSync(path));
			} catch {
				return null;
			}
		},
		hooksDir: (repo) => {
			const config = gitOut(repo, ["config", "--get", "core.hooksPath"])?.trim() || null;
			const dir = resolveHooksDir(repo);
			if (dir === null) return { dir: null, config, tracked: false };
			let tracked = false;
			try {
				const rel = relative(repo, dir);
				if (rel !== "" && !rel.startsWith("..")) {
					const listed = gitOut(repo, ["ls-files", "--", rel]);
					tracked = listed !== null && listed.trim().length > 0;
				}
			} catch {
				tracked = false;
			}
			return { dir, config, tracked };
		},
		...liveFreshnessExtras(kitRoot),
	};
}

// ---- Refresh (write path, called by the kit-update job after a success) ----

export type HookRepoRefreshStatus = "REFRESHED" | "FRESH" | "PENDING_COMMIT" | "FAILED";
export interface HookMemberRefresh {
	member: string;
	before_sha256: string | null;
	after_sha256: string | null;
	refreshed: boolean;
}
export interface HookRepoRefresh {
	repo: string;
	source: string;
	status: HookRepoRefreshStatus;
	hooks_dir: string | null;
	tracked: boolean;
	/** Installed abs paths changed by the installer; for PENDING_COMMIT, only the tracked ones (the owner's commit set). */
	paths: string[];
	members: HookMemberRefresh[];
	detail: string;
}
export interface HookRefreshReport {
	repos: number;
	refreshed: number;
	fresh: number;
	pending_commit: number;
	failed: number;
	results: HookRepoRefresh[];
}
export interface HookRefreshIo extends HookFreshnessIo {
	pullRepos(): { repo: string; source: string }[];
	runInstaller(repo: string): { ok: boolean; detail: string };
}

async function safeCheck(io: HookFreshnessIo, repo: string): Promise<HookCheckResult> {
	try {
		return await io.check(repo);
	} catch {
		return { rc: null, output: "" };
	}
}
export async function refreshFleetHooks(io: HookRefreshIo): Promise<HookRefreshReport> {
	const report: HookRefreshReport = { repos: 0, refreshed: 0, fresh: 0, pending_commit: 0, failed: 0, results: [] };
	for (const entry of io.pullRepos()) {
		const repo = resolve(entry.repo);
		const located = io.hooksDir(repo);
		if (located.dir === null) {
			report.failed += 1;
			report.results.push({ repo, source: entry.source, status: "FAILED", hooks_dir: null, tracked: false, paths: [], members: [], detail: "hooks dir unreadable (not a git repo?)" });
			continue;
		}
		let present = false;
		try {
			present = io.hasKitMembers(located.dir);
		} catch {
			present = false;
		}
		if (!present) {
			report.fresh += 1;
			report.results.push({ repo, source: entry.source, status: "FRESH", hooks_dir: located.dir, tracked: located.tracked, paths: [], members: [], detail: "no kit hook members installed; refresh never writes such a repo" });
			continue;
		}
		const beforeCheck = await safeCheck(io, repo);
		if (!checkUsable(beforeCheck)) {
			report.failed += 1;
			report.results.push({ repo, source: entry.source, status: "FAILED", hooks_dir: located.dir, tracked: located.tracked, paths: [], members: [], detail: "pre-install --check unreadable; refusing to write what cannot be verified" });
			continue;
		}
		const before = new Map<string, string | null>();
		for (const problem of parseCheckMembers(beforeCheck.output)) before.set(problem.dest, io.digest(problem.dest));
		const ran = io.runInstaller(repo);
		if (!ran.ok) {
			report.failed += 1;
			report.results.push({ repo, source: entry.source, status: "FAILED", hooks_dir: located.dir, tracked: located.tracked, paths: [], members: [], detail: ran.detail });
			continue;
		}
		const afterCheck = await safeCheck(io, repo);
		const members: HookMemberRefresh[] = [];
		const changed: string[] = [];
		const invalid: string[] = [];
		if (!checkUsable(afterCheck)) {
			invalid.push("--check unreadable after install");
		} else {
			const afterSet = new Set(parseCheckMembers(afterCheck.output).map((problem) => problem.dest));
			const dests = new Set<string>([...before.keys(), ...afterSet]);
			for (const dest of dests) {
				const was = before.has(dest) ? (before.get(dest) ?? null) : io.digest(dest);
				const after = io.digest(dest);
				const clean = !afterSet.has(dest) && after !== null;
				if (was !== after && after !== null) changed.push(dest);
				if (!clean) invalid.push(memberName(located.dir, dest));
				members.push({ member: memberName(located.dir, dest), before_sha256: was, after_sha256: after, refreshed: was !== after && clean });
			}
		}
		if (invalid.length > 0) {
			report.failed += 1;
			report.results.push({ repo, source: entry.source, status: "FAILED", hooks_dir: located.dir, tracked: located.tracked, paths: changed, members, detail: `installer left ${invalid.length} member(s) missing or mismatched: ${invalid.join(", ")}` });
		} else if (changed.length === 0) {
			report.fresh += 1;
			report.results.push({ repo, source: entry.source, status: "FRESH", hooks_dir: located.dir, tracked: located.tracked, paths: [], members, detail: "every member already matched the active release" });
		} else {
			// Owner route only for refreshed members the repo still tracks; the rest are git-ignored deployment artifacts.
			const trackedChanged = located.tracked ? trackedPaths(repo, changed) : [];
			if (trackedChanged.length > 0) {
				report.pending_commit += 1;
				report.results.push({ repo, source: entry.source, status: "PENDING_COMMIT", hooks_dir: located.dir, tracked: true, paths: trackedChanged, members, detail: `refreshed ${changed.length} member(s); ${trackedChanged.length} still tracked — the director commits or untracks them under a reservation` });
			} else {
				report.refreshed += 1;
				report.results.push({ repo, source: entry.source, status: "REFRESHED", hooks_dir: located.dir, tracked: located.tracked, paths: changed, members, detail: `refreshed ${changed.length} untracked member(s)` });
			}
		}
	}
	report.repos = report.results.length;
	return report;
}

/**
 * Rewrite a stale installed pre-push gate from the active release's copy
 * (PUSHGATEREFRESH1). Detection reuses the pre-push installer's own --check,
 * the same member list the merged live check reads; only STALE members named
 * there are ever written, each a byte copy of the release source. A gate
 * installed before pysafe shipped beside it also gets the helper module, but only
 * where the gate itself is installed; a repo that never had the gate installed
 * is untouched (its MISSING lines never reach the refresh; see liveCheck).
 * Fail closed: an unreadable source, or one outside the release, refuses the
 * whole installer run, and the refresh after-check verifies the rewrite.
 */
function syncPrePushGate(kitRoot: string, repo: string): { ok: boolean; detail: string; synced: number } {
	let output: string;
	try {
		// --check performs no forks (file tests and cmp only), so the
		// synchronous bounded primitive is sound here; the forking bead
		// installer keeps using async run() (see liveCheck).
		const check = runSync(["sh", join(kitRoot, "scripts/install-pre-push-gate.sh"), "--check", repo], {
			deadline_s: 30, max_output_bytes: 4 * 1024 * 1024,
		});
		output = `${Buffer.from(check.stdout).toString("utf8")}${Buffer.from(check.stderr).toString("utf8")}`;
	} catch (error) {
		return { ok: false, detail: `pre-push gate --check failed: ${error instanceof Error ? error.message : String(error)}`, synced: 0 };
	}
	const problems = parseCheckMembers(output);
	const stale = problems.filter((problem) => problem.kind === "STALE");
	// A gate installed before pysafe shipped beside it lacks its module: repair the module
	// only where the gate itself is installed, never plant a gate in a repo without one.
	const module = problems.find((problem) => problem.kind === "MISSING"
		&& basename(problem.dest) === "pysafe.py"
		&& existsSync(join(dirname(problem.dest), "40-omp-kit-fresh-gate")));
	const copies = [
		...stale.map((problem) => ({ src: problem.src, dest: problem.dest })),
		...(module ? [{ src: join(kitRoot, "scripts", "pysafe.py"), dest: module.dest }] : []),
	];
	if (copies.length === 0) return { ok: true, detail: "pre-push gate fresh", synced: 0 };
	let root: string;
	try {
		root = realpathSync(kitRoot);
	} catch {
		root = resolve(kitRoot);
	}
	for (const problem of copies) {
		if (problem.src === null) return { ok: false, detail: `pre-push gate source missing for ${problem.dest}`, synced: 0 };
		let realSrc: string;
		try {
			realSrc = realpathSync(problem.src);
		} catch {
			return { ok: false, detail: `pre-push gate source unreadable: ${problem.src}`, synced: 0 };
		}
		const rel = relative(root, realSrc);
		if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
			return { ok: false, detail: `refusing to copy a gate source outside the release: ${problem.src}`, synced: 0 };
		}
		try {
			copyFileSync(realSrc, problem.dest);
			if (basename(problem.dest) === "pysafe.py") chmodSync(problem.dest, 0o644);
		} catch (error) {
			return { ok: false, detail: `pre-push gate copy failed: ${error instanceof Error ? error.message : String(error)}`, synced: 0 };
		}
	}
	return { ok: true, detail: `synced ${copies.length} pre-push gate member(s)`, synced: copies.length };
}

export function liveHookRefreshIo(home: string, kitRoot: string): HookRefreshIo {
	const fresh = liveHookFreshnessIo(home, kitRoot);
	const base = home || process.env.HOME || homedir();
	return {
		...fresh,
		pullRepos: () => installedHookRepos(base).map((entry) => {
			try {
				return { repo: realpathSync(entry.repo), source: entry.source };
			} catch {
				return entry;
			}
		}),
		runInstaller: (repo) => {
			let bead: { status: number | null; out: string };
			try {
				const run = spawnSync("sh", [join(kitRoot, "scripts/install-commit-msg-bead.sh"), repo], {
					encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
				});
				bead = { status: run.status, out: ((run.stdout ?? "") + (run.stderr ?? "")).trim().slice(-500) };
			} catch (error) {
				return { ok: false, detail: error instanceof Error ? error.message : String(error) };
			}
			if (bead.status !== 0) return { ok: false, detail: `exit ${bead.status ?? "?"}: ${bead.out}` };
			const gate = syncPrePushGate(kitRoot, repo);
			if (!gate.ok) return gate;
			return { ok: true, detail: gate.synced > 0 ? `${bead.out || "verified active"}; ${gate.detail}` : (bead.out || "verified active") };
		},
	};
}

/** Production default for install paths: refresh repos with kit hooks installed. Never throws. */
export async function refreshFleetHooksLive(store: string, home: string): Promise<HookRefreshReport> {
	try {
		return await refreshFleetHooks(liveHookRefreshIo(home, store));
	} catch (error) {
		return { repos: 0, refreshed: 0, fresh: 0, pending_commit: 0, failed: 1, results: [] };
	}
}
