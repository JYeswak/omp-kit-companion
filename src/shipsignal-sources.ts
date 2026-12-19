/**
 * SHIPSIGNAL1 (ompkit-z87i5): the real reads behind src/shipsignal.ts.
 *
 * Every reader here is a thin, testable function over a path or a command, so the view stays pure and this
 * file owns the I/O. Nothing here writes: the view is read-only by contract.
 *
 * One source is deliberately absent. The objective needs "every eligible seat current", and the kit today
 * records only the MACHINE's installed version (`kit-update-job-*.json`: activeVersion, relink). Nothing on
 * this host attributes a kit version to a seat: the roster (fleet-roster.json) carries role/profile/model,
 * the liveset carries liveness, and the receipts carry no seat field. `machineReceipt()` returns that
 * machine row and `collectSignal` therefore reports each seat as UNKNOWN — the truthful answer, not a green.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { collectSignal, renderSignal } from "./shipsignal.ts";
import type { LivesetRow, SeatActivity, SignalSources, TrackerBead, UpdateReceipt } from "./shipsignal.ts";
import { runSync } from "./kitlib/run.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { loadFleetLiveset } from "./fleet-liveset.ts";

export interface MachineReceipt {
	activeVersion: string | null;
	status: string;
	relink: string | null;
	recordedAt: string;
}

/** The newest update job's kit state. Machine-level: the receipt carries no seat. */
export function machineReceipt(stateRoot: string): MachineReceipt | null {
	let names: string[];
	try {
		names = readdirSync(stateRoot).filter((name) => name.startsWith("kit-update-job-") && name.endsWith(".json"));
	} catch {
		return null;
	}
	if (names.length === 0) return null;
	const newest = names
		.map((name) => ({ name, path: join(stateRoot, name) }))
		.map((entry) => {
			try {
				return { ...entry, mtime: statSync(entry.path).mtimeMs };
			} catch {
				return null;
			}
		})
		.filter((entry): entry is { name: string; path: string; mtime: number } => entry !== null)
		.sort((a, b) => b.mtime - a.mtime)[0];
	if (newest === undefined) return null;
	try {
		const doc = JSON.parse(readFileSync(newest.path, "utf8")) as Record<string, unknown>;
		return {
			activeVersion: typeof doc.activeVersion === "string" ? doc.activeVersion : null,
			status: typeof doc.status === "string" ? doc.status : "UNKNOWN",
			relink: typeof doc.relink === "string" ? doc.relink : null,
			recordedAt: new Date(newest.mtime).toISOString(),
		};
	} catch {
		return null;
	}
}

/** The liveset rows, or an empty list when the file is absent: no liveset means no seat is claimed current. */
export function readLiveset(path: string): LivesetRow[] {
	try {
		const doc = JSON.parse(readFileSync(path, "utf8")) as { rows?: unknown };
		return Array.isArray(doc.rows) ? (doc.rows as LivesetRow[]) : [];
	} catch {
		return [];
	}
}

/** The pods to report: the fleet config's session repos, by name. Unreadable config is no pods, not a guess. */
export function readPods(path: string): { name: string; repo: string }[] {
	try {
		const doc = JSON.parse(readFileSync(path, "utf8")) as { sessions?: { session?: string; repo?: string }[] };
		return (doc.sessions ?? [])
			.filter((row): row is { session: string; repo: string } => typeof row.session === "string" && typeof row.repo === "string")
			.map((row) => ({ name: row.session, repo: row.repo }));
	} catch {
		return [];
	}
}

/**
 * Reviewed beads for one pod, from the tracker's own JSON. A failed read yields an empty list, which shows
 * as "no reviewed bead" — the caller's `br` invocation is the authority, not this parser.
 */
export function parseReviewed(output: string): TrackerBead[] {
	try {
		const doc = JSON.parse(output) as { issues?: TrackerBead[] } | TrackerBead[];
		const rows = Array.isArray(doc) ? doc : (doc.issues ?? []);
		return rows.filter((row) => typeof row?.id === "string");
	} catch {
		return [];
	}
}

/**
 * The seat rows for a liveset, given the machine receipt. Until a per-seat kit-version producer exists, the
 * machine's version is NOT attributed to any seat: each seat is UNKNOWN. The machine receipt is not surfaced
 * in the command's output yet, so it is not claimed as reported.
 */
export function seatsFromLiveset(
	liveset: readonly LivesetRow[],
	machine: MachineReceipt | null,
): { seat: string; activity: SeatActivity; receipt: UpdateReceipt }[] {
	void machine;
	return liveset
		.filter((row) => row.live !== false)
		.map((row) => ({ seat: row.agent ?? row.seat ?? "", activity: row.activity ?? ("unknown" as const) }))
		.filter((row) => row.seat.length > 0)
		.map((row) => ({ seat: row.seat, activity: row.activity, receipt: { activeVersion: null, status: "UNRECORDED", relink: null } }));
}

/** Every input path the command reads, so a test can drive a fixture instead of the live fleet. */
export interface SignalEnv {
	HOME?: string;
	OMP_KIT_STATE_DIR?: string;
	OMP_KIT_FLEET_WATCH?: string;
	OMP_KIT_TRACKER?: string;
	OMP_KIT_RELEASES_REPO?: string;
}

/**
 * SHIPSIGNAL1: the four real sources composed for `omp-kit shipsignal`.
 *
 * Read-only by construction: tags come from `git tag -l`, reviewed beads from `br list --status in_review`,
 * the liveset and the machine receipt from files under the kit state root. Every spawn goes through
 * kitlib runSync, and a failed read yields the empty value rather than a fabricated row.
 */
export function signalSourcesFrom(env: SignalEnv = process.env as SignalEnv, now: () => Date = () => new Date()): SignalSources {
	void now;
	const home = env.HOME ?? "";
	const stateRoot = env.OMP_KIT_STATE_DIR ?? join(home, ".local/state/omp-kit");
	const watchPath = env.OMP_KIT_FLEET_WATCH ?? join(home, ".config/omp-kit/fleet-watch.json");
	const tracker = env.OMP_KIT_TRACKER ?? join(home, "Developer/omp-kit");
	const releasesRepo = env.OMP_KIT_RELEASES_REPO ?? "JYeswak/omp-kit-companion";
	// The liveset lives at ~/.config/omp-kit/fleet-liveset.v1.json, not under the state root: reading the
	// state root silently selected 0 of the 17 configured rows. loadFleetLiveset owns that path and reports
	// a missing or invalid file as an issue, which is what makes the cohort UNKNOWN instead of empty.
	const liveset = loadFleetLiveset(env as NodeJS.ProcessEnv, home);
	const livesetRows = (): LivesetRow[] =>
		[...liveset.rows.values()].map((row) => ({
			seat: "agent" in row && row.agent !== undefined ? row.agent : row.seat,
			live: row.live,
		}));
	const pods = readPods(watchPath);
	const repoOf = new Map(pods.map((pod) => [pod.name, pod.repo]));
	const stdout = (argv: string[], deadline_s: number): string => {
		const result = runSync(argv, { deadline_s });
		// kitlib hands back bytes, not a string; decoding them is what keeps a tag list a tag list.
		return result.rc === 0 ? new TextDecoder().decode(result.stdout) : "";
	};
	return {
		// A local tag is not a publication. The journal's bytes are the newest PUBLISHED release, so this
		// reads the hosted release list; when that cannot be read the answer is no release, never the
		// highest local tag, which an unpublished cut would otherwise claim.
		tags: () => stdout(["gh", "release", "list", "--repo", releasesRepo, "--limit", "200", "--json", "tagName", "--jq", ".[].tagName"], 60)
			.split("\n").map((row) => row.trim()).filter(Boolean),
		reviewed: (pod) => {
			const repo = repoOf.get(pod) ?? tracker;
			return parseReviewed(stdout(["br", "list", "--status", "in_review", "--json", "--db", join(repo, ".beads/beads.db")], 30));
		},
		receipts: () => seatsFromLiveset(livesetRows(), machineReceipt(stateRoot)),
		liveset: () => livesetRows(),
		pods: pods.map((pod) => pod.name),
	};
}

/** `omp-kit shipsignal`: the read-only view. It prints and writes nothing but its own output. */
export async function shipsignalCommand(_request: ParsedCommand): Promise<CliResult> {
	const sources = signalSourcesFrom();
	const view = collectSignal(sources, new Date());
	const liveset = loadFleetLiveset();
	const unknown = liveset.issue === null ? undefined : `${liveset.issue.code}: ${liveset.issue.detail}`;
	const withNote = unknown === undefined ? view : { ...view, unknown };
	return { code: 0, data: { ...withNote, text: renderSignal(withNote) }, verification: "UNVERIFIED" };
}
