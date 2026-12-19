import { boardClientFromEnv } from "./board-events.ts";

const NATIVE_SEAT_FIRST = ["TurquoisePuma", "FoggyValley"] as const;
const NATIVE_SEAT_ADJECTIVES = [
	"Amber", "Crimson", "Foggy", "Jade", "Peach", "Rose", "Teal", "Turquoise", "Silver", "Golden",
	"Blazing", "Copper", "Emerald", "Frosty", "Hazel", "Indigo", "Lively", "Misty", "Nimble", "Onyx",
	"Quiet", "Radiant", "Saffron", "Violet",
] as const;
const NATIVE_SEAT_NOUNS = [
	"Heron", "Horizon", "Leopard", "Lake", "Summit", "Puma", "Squirrel", "Tower", "Valley", "Wren",
	"Badger", "Falcon", "Fox", "Grove", "Harbor", "Ibis", "Kestrel", "Lynx", "Meadow", "Osprey",
	"Quail", "Raven", "Swift", "Tiger",
] as const;

/** Native seat-name mint: deterministic and unique, with no Agent Mail call. */
export function nativeSeatNames(count: number, taken: Iterable<string>): string[] {
	if (count <= 0) return [];
	const used = new Set<string>();
	for (const name of taken) {
		const key = name.trim().toLowerCase();
		if (key !== "") used.add(key);
	}
	const names: string[] = [];
	const accept = (candidate: string): boolean => {
		const key = candidate.toLowerCase();
		if (used.has(key)) return false;
		used.add(key);
		names.push(candidate);
		return names.length === count;
	};
	for (const name of NATIVE_SEAT_FIRST) {
		if (accept(name)) return names;
	}
	for (const adjective of NATIVE_SEAT_ADJECTIVES) {
		for (const noun of NATIVE_SEAT_NOUNS) {
			if (accept(`${adjective}${noun}`)) return names;
		}
	}
	for (let index = 2; names.length < count; index++) {
		for (const name of NATIVE_SEAT_FIRST) {
			if (accept(`${name}${index}`)) return names;
		}
	}
	return names;
}

/** Roster names already in use by any session or chief: never mint a duplicate. */
export function rosterSeatNames(roster: { chiefs?: Record<string, unknown>; sessions?: Record<string, { director?: unknown; workers?: unknown }> }): Set<string> {
	const names = new Set<string>();
	if (roster.chiefs !== null && typeof roster.chiefs === "object") {
		for (const value of Object.values(roster.chiefs)) if (typeof value === "string" && value.trim() !== "") names.add(value);
	}
	if (roster.sessions !== null && typeof roster.sessions === "object") {
		for (const entry of Object.values(roster.sessions)) {
			if (entry === null || typeof entry !== "object") continue;
			if (typeof entry.director === "string" && entry.director.trim() !== "") names.add(entry.director);
			if (Array.isArray(entry.workers)) for (const worker of entry.workers) if (typeof worker === "string" && worker.trim() !== "") names.add(worker);
		}
	}
	return names;
}

/** Board actors/profiles count as taken names so a native mint cannot collide with one. */
export async function boardProfileNames(env: NodeJS.ProcessEnv, home: string): Promise<string[]> {
	const client = boardClientFromEnv(home, env);
	if (client === null) return [];
	try {
		const response = await fetch(`${client.url}/actors`, {
			headers: { authorization: `Bearer ${client.token}`, accept: "application/json" },
			redirect: "error",
			signal: AbortSignal.timeout(5_000),
		});
		if (!response.ok) return [];
		const document = await response.json() as { actors?: unknown };
		if (!Array.isArray(document?.actors)) return [];
		const names: string[] = [];
		for (const raw of document.actors) {
			if (raw === null || typeof raw !== "object") continue;
			const actor = raw as Record<string, unknown>;
			for (const key of ["name", "handle", "profile"]) {
				if (typeof actor[key] === "string" && actor[key].trim() !== "") names.push(actor[key]);
			}
			if (typeof actor.id === "string") {
				const plus = actor.id.lastIndexOf("+");
				if (plus >= 0 && actor.id.slice(plus + 1).trim() !== "") names.push(actor.id.slice(plus + 1));
				const slash = actor.id.lastIndexOf("/");
				if (slash >= 0 && actor.id.slice(slash + 1).trim() !== "") names.push(actor.id.slice(slash + 1));
			}
		}
		return names;
	} catch {
		return [];
	}
}
