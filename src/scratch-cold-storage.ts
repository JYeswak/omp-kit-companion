import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { homedir } from "node:os";

/** Where fleet-watch.json lives; OMP_KIT_FLEET_WATCH_CONFIG overrides the stock path. */
export function fleetWatchConfigPath(home: string): string {
	return process.env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(home, ".config", "omp-kit", "fleet-watch.json");
}

/** How many times the cold config file has been read (coldStorageVolumes calls); tests assert the once-per-run budget. */
let coldConfigReadCount = 0;
export function coldConfigReads(): number {
	return coldConfigReadCount;
}
export function resetColdConfigReads(): void {
	coldConfigReadCount = 0;
}

/**
 * COLDROOT1 (ompkit-xe0m7): cold-storage volumes come from CONFIG, never a hard-coded name (the kit is
 * public; one operator's archive mount means nothing to another). `fleet-watch.json` gains an optional
 * `coldStorageVolumes` array of absolute mount points, and `OMP_KIT_COLD_STORAGE_VOLUMES` overrides or
 * stands in for it (delimiter-separated, mirroring OMP_KIT_SCRATCH_ROOTS) for tests and ops. Absent or
 * empty means no cold volumes and every check below is inert. Call once per run and pass the list down.
 */
export function coldStorageVolumes(home: string): string[] {
	coldConfigReadCount += 1;
	const seen = new Set<string>();
	const take = (value: unknown): void => {
		if (typeof value !== "string") return;
		const trimmed = value.trim();
		if (trimmed === "" || !isAbsolute(trimmed)) return;
		seen.add(resolve(trimmed));
	};
	const env = process.env.OMP_KIT_COLD_STORAGE_VOLUMES;
	if (env !== undefined && env !== "") {
		for (const part of env.split(delimiter)) take(part);
	}
	try {
		const parsed: unknown = JSON.parse(readFileSync(fleetWatchConfigPath(home), "utf8"));
		if (typeof parsed === "object" && parsed !== null) {
			const rows = (parsed as Record<string, unknown>).coldStorageVolumes;
			if (Array.isArray(rows)) for (const row of rows) take(row);
		}
	} catch {
		/* absent or unparseable config names no cold volumes */
	}
	return [...seen];
}

/**
 * Pure lexical check: the longest configured cold mount covering the already-resolved path, else null.
 * Case-insensitive (macOS: /volumes/zestdata is the same drive as /Volumes/ZestData). No disk touched,
 * so this is the only check registry entries (already fully-resolved paths) ever need.
 */
export function coldTextHit(resolved: string, volumes: readonly string[]): string | null {
	if (volumes.length === 0) return null;
	const lower = resolved.toLowerCase();
	let best: string | null = null;
	for (const mount of volumes) {
		const m = mount.toLowerCase();
		if ((lower === m || lower.startsWith(`${m}/`)) && (best === null || mount.length > best.length)) best = mount;
	}
	return best;
}

/** One cached component probe: a symlink and its target, or null when missing/unreadable. */
export type ColdPrefixEntry = { isLink: boolean; target: string | null } | null;
/** Per-run memo for the component walk: shared parent folders are lstat/readlink once, not once per root. */
export type ColdWalkCache = Map<string, ColdPrefixEntry>;
export function newColdWalkCache(): ColdWalkCache {
	return new Map();
}

/**
 * Lexical check first, then a symlink-chain walk with a per-run memo — never stat/realpath/readdir/open
 * anything on a cold volume (the walk meets the alias before it could descend past it, and a resolved
 * target is re-checked as a string before any use). For spelled paths only (~/Developer/* entries,
 * fleet-watch repos, the override, scratch new): registry entries use coldTextHit instead.
 */
export function coldWalkHit(path: string, volumes: readonly string[], cache: ColdWalkCache): string | null {
	if (volumes.length === 0) return null;
	let work: string;
	try {
		work = resolve(path);
	} catch {
		return null;
	}
	const direct = coldTextHit(work, volumes);
	if (direct !== null) return direct;
	const seen = new Set<string>([work]);
	let links = 0;
	for (;;) {
		const parts = work.split(sep);
		let prefix = sep;
		let descended = false;
		for (let i = 1; i < parts.length; i++) {
			const next = join(prefix, parts[i]!);
			let entry = cache.get(next);
			if (entry === undefined) {
				try {
					const info = lstatSync(next);
					if (!info.isSymbolicLink()) {
						entry = { isLink: false, target: null };
					} else {
						try {
							entry = { isLink: true, target: readlinkSync(next) };
						} catch {
							entry = null;
						}
					}
				} catch {
					entry = null;
				}
				cache.set(next, entry);
			}
			if (entry === null || (entry.isLink && entry.target === null)) return null;
			if (!entry.isLink) {
				prefix = next;
				continue;
			}
			if (++links > 40 || seen.has(next)) return null;
			seen.add(next);
			const expanded = isAbsolute(entry.target) ? resolve(entry.target) : resolve(join(prefix, entry.target));
			const hit = coldTextHit(expanded, volumes);
			if (hit !== null) return hit;
			const rest = parts.slice(i + 1).join(sep);
			work = rest === "" ? expanded : join(expanded, rest);
			const recheck = coldTextHit(work, volumes);
			if (recheck !== null) return recheck;
			if (seen.has(work)) return null;
			seen.add(work);
			descended = true;
			break;
		}
		if (!descended) return null;
	}
}

/**
 * True when `path` lies on a configured cold-storage volume, through a lexical prefix or a symlink chain
 * (e.g. ~/Developer/franken-harvest reaching into a cold archive). Decides WITHOUT touching the drive.
 */
export function onColdStorageVolume(path: string, home: string = process.env.HOME ?? homedir()): boolean {
	const volumes = coldStorageVolumes(home);
	return coldWalkHit(path, volumes, newColdWalkCache()) !== null;
}

/** Plain-sentence refusal for a root or repo on a cold volume, else null. */
export function coldStorageRefusal(path: string, noun: "Root" | "Repository", home: string = process.env.HOME ?? homedir()): string | null {
	const volumes = coldStorageVolumes(home);
	const mount = coldWalkHit(path, volumes, new Map());
	if (mount === null) return null;
	return `${noun} ${path} is on the cold-storage volume ${mount}; agent scratch cannot live on a cold-storage volume`;
}

const NETWORK_FSTYPES: Record<string, true> = { nfs: true, smbfs: true, afpfs: true, webdav: true };

/** Mount points a launchd-launched process can be unable to open: network volumes (nfs, smbfs, afpfs, webdav) and anything mounted under /Volumes (external or removable disks). */
export function parseProbeMounts(text: string): string[] {
	const mounts: string[] = [];
	for (const line of text.split("\n")) {
		if (line.length > 4096) continue;
		const open = line.lastIndexOf(" (");
		const on = open < 0 ? -1 : line.lastIndexOf(" on ", open);
		if (on < 0) continue;
		const fstype = line.slice(open + 2).split(/[,)]/, 1)[0]?.trim() ?? "";
		const mount = line.slice(on + 4, open);
		if (mount.startsWith("/") && (Object.hasOwn(NETWORK_FSTYPES, fstype) || mount.startsWith("/Volumes/"))) mounts.push(mount);
	}
	return mounts;
}
