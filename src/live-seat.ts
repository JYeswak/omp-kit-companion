/** Live-seat resolution for --reviewer: a seat exists only when its seat-names session entry names a live Tern pane. */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { listPaneSessionRows } from "./seat-from-session.ts";
import { defaultTernIo, type TernObserverIo } from "./plane-tern.ts";
import { inspectTernWindow } from "./tern-native.ts";

const SEAT_NAME = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

export interface LiveSeat { name: string; pane: string; sessionFile: string }
export interface LiveSeatDeps {
	env?: Record<string, string | undefined>;
	home?: string;
	io?: Pick<TernObserverIo, "run">;
	seatNamesDir?: string;
}

export function isSeatName(name: string): boolean {
	return name.length <= 64 && SEAT_NAME.test(name);
}

export function seatNamesDir(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
	return env.OMP_KIT_SEAT_NAMES_DIR?.trim() || join(home, ".local/state/omp-kit/seat-names");
}

function sessionIdOf(sessionFile: string): string {
	const name = basename(sessionFile);
	const tail = name.split("_").pop() ?? name;
	return tail.endsWith(".jsonl") ? tail.slice(0, -".jsonl".length) : tail;
}

export function seatNameForSession(sessionFile: string, dir: string): string | null {
	const id = sessionIdOf(sessionFile);
	if (!id || id.includes("/") || id.includes("..")) return null;
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const name = (parsed as Record<string, unknown>).name;
		return typeof name === "string" && isSeatName(name.trim()) ? name.trim() : null;
	} catch {
		return null;
	}
}

/** Join live Tern panes to the authoritative session-name store. */
export function liveSeatsFromSnapshot(snapshot: unknown, dir: string): LiveSeat[] {
	const out: LiveSeat[] = [];
	const seen = new Set<string>();
	for (const row of listPaneSessionRows(snapshot)) {
		const name = seatNameForSession(row.sessionFile, dir);
		if (name === null) continue;
		const key = name.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ name, pane: row.paneId, sessionFile: row.sessionFile });
	}
	return out;
}

export function liveSeatList(deps: LiveSeatDeps = {}): LiveSeat[] {
	const env = deps.env ?? process.env;
	const home = deps.home ?? homedir();
	const dir = deps.seatNamesDir ?? seatNamesDir(env, home);
	const io = deps.io ?? defaultTernIo();
	let inspected;
	try {
		inspected = inspectTernWindow(argv => io.run(argv), env);
	} catch {
		return [];
	}
	if (!inspected.ok || inspected.snapshot.code !== 0) return [];
	return liveSeatsFromSnapshot(inspected.snapshot.out, dir);
}

export function resolveLiveSeat(name: string, deps: LiveSeatDeps = {}): LiveSeat | null {
	const wanted = name.trim();
	if (!isSeatName(wanted)) return null;
	const match = liveSeatList(deps).find(seat => seat.name.toLowerCase() === wanted.toLowerCase());
	return match ?? null;
}
