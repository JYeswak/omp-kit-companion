import { readFileSync } from "node:fs";
import { join } from "node:path";

/** PODSLOTGUARD1: pod worker slot admission from the fleet roster; fails closed for pod-slot actors. */
export function podSlotCandidate(env: Record<string, string>, actor: string, beadId: string): { candidate: boolean; detail: string } {
	if (!/-w\d+$/.test(actor)) return { candidate: false, detail: "" };
	const override = env.OMP_KIT_FLEET_ROSTER?.trim();
	const path = override && override !== "" ? override : join(env.HOME ?? "", ".claude", "skills", "omp-kit-orchestration", "fleet-roster.json");
	let roster: unknown;
	try { roster = JSON.parse(readFileSync(path, "utf8")); } catch {
		return { candidate: true, detail: `roster ${path} is unreadable; slot ${actor} is treated as candidate` };
	}
	const pods = roster !== null && typeof roster === "object" && !Array.isArray(roster) ? (roster as Record<string, unknown>).pods : undefined;
	if (pods === null || pods === undefined || typeof pods !== "object" || Array.isArray(pods))
		return { candidate: true, detail: `roster ${path} has no pods section; slot ${actor} is treated as candidate` };
	for (const [pod, entry] of Object.entries(pods as Record<string, unknown>)) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
		const workers = (entry as Record<string, unknown>).workers;
		if (workers === null || workers === undefined || typeof workers !== "object" || Array.isArray(workers)) continue;
		for (const [slot, worker] of Object.entries(workers as Record<string, unknown>)) {
			if (worker === null || typeof worker !== "object" || Array.isArray(worker)) continue;
			const row = worker as Record<string, unknown>;
			if (row.actor !== actor) continue;
			if (row.admission_test === beadId || row.admission_test_bead === beadId) return { candidate: false, detail: "" };
			if (row.admission === "admitted") return { candidate: false, detail: "" };
			return { candidate: true, detail: `slot ${pod}/${slot} (${actor}) admission=${String(row.admission ?? "missing")}` };
		}
	}
	return { candidate: true, detail: `actor ${actor} is not listed in roster pods; treated as candidate` };
}
