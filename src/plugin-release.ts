// doctor --scope plugin_release (FLEETUPG1, ompkit-v66l.22): the kit plugin
// each OMP profile LINKS against the latest PUBLISHED release, and the version
// each running seat LOADED. Profile link timestamps describe installation only;
// only a Kit activation receipt bound to the current journal and process proves load.
// Read-only. No reachable release list gives UNKNOWN, never CURRENT.
import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { readKitLoad, type KitLoadReceipt } from "./kit-load-receipt.ts";

export type ReleaseVerdict = "CURRENT" | "STALE" | "UNKNOWN";
export type PluginLink = { profile: string; path: string; target: string | null; version: string | null; linkedAtMs: number | null };
export type OmpSeat = { pid: number; startedAtMs: number; profile: string };
export interface PluginReleaseIo {
	/** Latest published release version without the leading v; null when it cannot be read. */
	latestPublished(): string | null;
	links(): PluginLink[];
	/** Running omp processes; null when the process table cannot be read. */
	seats(): OmpSeat[] | null;
	load?(pid: number): KitLoadReceipt | null;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
export const DEFAULT_RELEASE_REPO = "JYeswak/omp-kit-companion";

/** Numeric x.y.z order; null when either side is not a plain release version. */
export function compareVersions(left: string, right: string): number | null {
	const a = VERSION.exec(left), b = VERSION.exec(right);
	if (!a || !b) return null;
	for (let index = 1; index <= 3; index++) {
		const delta = Number(a[index]) - Number(b[index]);
		if (delta !== 0) return Math.sign(delta);
	}
	return 0;
}

function linkVerdict(version: string | null, latest: string | null): ReleaseVerdict {
	if (version === null || latest === null) return "UNKNOWN";
	const order = compareVersions(version, latest);
	return order === null ? "UNKNOWN" : order < 0 ? "STALE" : "CURRENT";
}

export function inspectPluginRelease(io: PluginReleaseIo): Finding {
	const latest = io.latestPublished();
	const links = io.links();
	const profiles = links.map((link) => ({
		profile: link.profile, path: link.path, linked: link.version, latest_published: latest,
		verdict: link.target === null ? "STALE" as ReleaseVerdict : linkVerdict(link.version, latest),
		...(link.target === null ? { reason: "plugin link is missing or broken" } : {}),
	}));
	const seatList = io.seats();
	const seats = (seatList ?? []).map((seat) => {
		const base = { pid: seat.pid, profile: seat.profile, started_at: new Date(seat.startedAtMs).toISOString() };
		const load = io.load?.(seat.pid);
		if (!load || load.pid !== seat.pid)
			return { ...base, loaded: null, verdict: "UNKNOWN" as ReleaseVerdict, reason: "no current Kit activation receipt" };
		const order = latest === null ? null : compareVersions(load.version, latest);
		const verdict: ReleaseVerdict = order === 0 ? "CURRENT" : order === -1 ? "STALE" : "UNKNOWN";
		return { ...base, loaded: load.version, verdict,
			session_file: load.sessionFile, activation_id: load.activationId, activated_at_ms: load.activatedAtMs,
			bundle_sha256: load.bundleSha256, process_start: load.processStart };
	});
	const staleProfiles = profiles.filter((row) => row.verdict === "STALE").map((row) => row.profile);
	const staleSeats = seats.filter((row) => row.verdict === "STALE").map((row) => row.pid);
	const unknown = latest === null || seatList === null || !links.length || profiles.some((row) => row.verdict === "UNKNOWN") || seats.some((row) => row.verdict === "UNKNOWN");
	const status = staleProfiles.length || staleSeats.length ? "DEGRADED" : unknown ? "UNVERIFIED" : "OK";
	const reason = [
		latest === null ? "Latest published release is UNKNOWN (gh unavailable or offline)" : `Latest published release ${latest}`,
		`${profiles.length - staleProfiles.length} of ${profiles.length} profile link(s) not behind it${staleProfiles.length ? `; STALE: ${staleProfiles.join(", ")}` : ""}`,
		seatList === null ? "running seats UNKNOWN (process table unreadable)" : `${staleSeats.length} of ${seats.length} running seat(s) STALE on loaded version${staleSeats.length ? ` (pids ${staleSeats.join(", ")})` : ""}`,
	].join("; ");
	const action = staleProfiles.length
		? "Run omp-kit apply plugin --apply --yes --profiles all --include-default, then restart seats at an idle boundary."
		: staleSeats.length ? "Restart the STALE seats at an idle boundary so they load the linked release."
			: unknown ? "Check the published release and each seat's activation receipt. A link or process timestamp does not prove load." : "No action required.";
	return { component: "plugin_release", status, reason, recommended_action: action,
		evidence: { latest_published: latest, profiles, seats, stale_profiles: staleProfiles, stale_seats: staleSeats,
			process_census: "observed-only" } };
}

function readLink(profile: string, path: string): PluginLink {
	try {
		const linkedAtMs = lstatSync(path).mtimeMs;
		const target = realpathSync(path);
		let version: string | null = VERSION.test(basename(target)) ? basename(target) : null;
		if (version === null) {
			try {
				const parsed: unknown = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
				const value = parsed && typeof parsed === "object" && "version" in parsed ? parsed.version : null;
				version = typeof value === "string" && VERSION.test(value) ? value : null;
			} catch {}
		}
		return { profile, path, target, version, linkedAtMs };
	} catch { return { profile, path, target: null, version: null, linkedAtMs: null }; }
}

const PROFILE_FLAG = /(?:^|\s)--profile(?:=|\s+)(\S+)/;
const PROFILE_PATH = /\/\.omp\/profiles\/([^/\s]+)\//;

/** Profile of an omp argv: --profile wins, else a profile session path, else default. */
export function seatProfile(args: string): string {
	return PROFILE_FLAG.exec(args)?.[1] ?? PROFILE_PATH.exec(args)?.[1] ?? "default";
}

function runningOmpSeats(env: NodeJS.ProcessEnv): OmpSeat[] | null {
	const result = spawnSync("ps", ["-axo", "pid=,lstart=,args="], { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024, env: { ...env, LC_ALL: "C" } });
	if (result.status !== 0) return null;
	const seats: OmpSeat[] = [];
	for (const line of (result.stdout ?? "").split("\n")) {
		const match = /^\s*(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(\S+)(.*)$/.exec(line);
		if (!match) continue;
		const executable = match[3]!;
		if (basename(executable) !== "omp" && !(VERSION.test(basename(executable)) &&
			basename(dirname(executable)) === "versions" && basename(dirname(dirname(executable))) === "omp")) continue;
		const startedAtMs = new Date(match[2]!).getTime();
		if (Number.isFinite(startedAtMs)) seats.push({ pid: Number(match[1]), startedAtMs, profile: seatProfile(match[4]!) });
	}
	return seats;
}

export function livePluginReleaseIo(home: string, env: NodeJS.ProcessEnv = process.env): PluginReleaseIo {
	return {
		latestPublished: () => {
			const repo = env.OMP_KIT_UPDATE_REPO || DEFAULT_RELEASE_REPO;
			const result = spawnSync("gh", ["release", "view", "--repo", repo, "--json", "tagName", "--jq", ".tagName"], { encoding: "utf8", timeout: 15_000 });
			const tag = result.status === 0 ? (result.stdout ?? "").trim().replace(/^v/, "") : "";
			return VERSION.test(tag) ? tag : null;
		},
		links: () => {
			const rows = [readLink("default", join(home, ".omp", "plugins", "node_modules", "omp-kit-companion"))];
			let names: string[] = [];
			try { names = readdirSync(join(home, ".omp", "profiles")).sort(); } catch {}
			for (const name of names) {
				const path = join(home, ".omp", "profiles", name, "plugins", "node_modules", "omp-kit-companion");
				try { lstatSync(path); } catch { continue; } // A profile without the kit plugin is not a kit profile.
				rows.push(readLink(name, path));
			}
			return rows;
		},
		load: pid => readKitLoad(home, pid),
		seats: () => runningOmpSeats(env),
	};
}

// Standalone entry point (doctor --scope plugin_release is the operator surface): bun src/plugin-release.ts [HOME]; exit 1 unless OK.
if (import.meta.main) {
	const result = inspectPluginRelease(livePluginReleaseIo(process.argv[2] ?? process.env.HOME ?? ""));
	console.log(JSON.stringify(result, null, 2));
	process.exitCode = result.status === "OK" ? 0 : 1;
}
