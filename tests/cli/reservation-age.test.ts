import { expect, test } from "bun:test";
import type { Hold } from "../../src/fleet-guard/board-reservations.ts";
import { auditReservationAge, reservationAgeFinding } from "../../src/reservation-age.ts";

const NOW = Date.parse("2026-10-05T20:00:00Z");
const PROJECT = "fixture/kit";
const MINUTE = 60_000;

const input = { nowMs: NOW, projectKey: PROJECT, hotPaths: [] };
function hold(path: string, holder: string, minutes: number | null, extra: Partial<Hold> = {}): Hold {
	return { id: path, path, holder, exclusive: true, bead: "ompkit-demo.1", until: NOW + MINUTE,
		...(minutes === null ? {} : { granted_ms: NOW - minutes * MINUTE }), ...extra };
}

test("CYCLE1: reports old exclusive Board holds and narrows them to hot paths", async () => {
	const board = { attestedOpen: async () => [hold("src/hot.ts", "OldHolder", 45), hold("src/new.ts", "FreshHolder", 10), hold("src/other.ts", "OtherHolder", 40)] };
	const all = await auditReservationAge({ ...input, board });
	expect(all.overdue.map((row) => row.agent_name)).toEqual(["OldHolder", "OtherHolder"]);
	const hot = await reservationAgeFinding({ ...input, board, hotPaths: ["src/hot.ts"] });
	expect(hot).toMatchObject({ status: "FAIL", evidence: { limit_minutes: 30, overdue: [{ path_pattern: "src/hot.ts", agent_name: "OldHolder", bead: "ompkit-demo.1", age_minutes: 45 }] } });
	const strict = await reservationAgeFinding({ ...input, board, limitMinutes: 60 });
	expect(strict.status).toBe("OK");
});

test("CYCLE1: ignores expired and shared holds and counts unknown grant times", async () => {
	const board = { attestedOpen: async () => [
		hold("src/expired.ts", "Expired", 60, { until: NOW - MINUTE }),
		hold("src/shared.ts", "Shared", 60, { exclusive: false }),
		hold("src/unknown.ts", "Unknown", null),
	] };
	const finding = await reservationAgeFinding({ ...input, board });
	expect(finding).toMatchObject({ status: "UNVERIFIED", evidence: { checked: 0, unreadable: 1 } });
});

test("CYCLE1: Board outage does not masquerade as an empty hold list", async () => {
	const board = { attestedOpen: async () => { throw new Error("Board /me HTTP 503"); } };
	const finding = await reservationAgeFinding({ ...input, board });
	expect(finding.status).toBe("UNVERIFIED");
	expect(finding.reason).toContain("503");
});
