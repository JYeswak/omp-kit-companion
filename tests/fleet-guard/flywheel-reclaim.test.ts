// STALEDEF1 / NOAM2 (ompkit-tnqyr.6) AC3: the reclaim command `omp-kit drain stale-claims`
// prints passes kit-flywheel-guard custody for a dead holder and is refused for a live one.
// The guard re-reads liveness at the act from the same sources drain reads: the seat
// inventory (tern/tmux answered by the fake host) and the project's Board reservation
// channel. Planted: live seat, live reservation, unreadable liveness and a non-atomic
// shape are each refused, even for a recent claim.
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { reclaimCommand } from "../../src/drain.ts";
import { BoardReservations } from "../../src/fleet-guard/board-reservations.ts";
import { fakeBoard } from "../cli/lib/fake-board.ts";
import { createFlywheelHost, toolCall, type Responder } from "./kit-flywheel-host";
import type { FlywheelToolCallResult } from "../../extensions/kit-flywheel-guard";

const HOUR = 3600_000;
const base = ownedTmp("flywheel-reclaim").path;
const board = fakeBoard();
afterAll(() => { board.stop(); rmSync(base, { recursive: true, force: true }); });
const clients = [{ kind: "window", window: "2", identity: { hops: [{ method: "local" }] } }];
const NO_SEATS = JSON.stringify({ clients, panes: [], sessions: [] });
const SEAT_11 = JSON.stringify({ clients, panes: [{ pane: 11, exited: null }], sessions: [{ name: "Default", tabs: [{ name: "t", blocks: [{ id: 11, live: true }] }] }] });

type Plant = { holder: string; touchedMs: number; tern?: string | null; reservationFor?: string };

function plantedHome(): string {
	return ownedTmp("home", { root: base }).path;
}

async function reclaim(plant: Plant, command?: (revision: string, now: number) => string): Promise<FlywheelToolCallResult | undefined> {
	const now = Date.now();
	const revision = new Date(plant.touchedMs).toISOString();
	const project = ownedTmp("proj", { root: base }).path;
	mkdirSync(join(project, ".git"), { recursive: true });
	if (plant.reservationFor !== undefined) {
		await new BoardReservations({ url: board.url, token: "t", stateDir: join(base, "res-state") })
			.reserve(project, plant.reservationFor, ["src/a.ts"], 600, "k-1");
	}
	const respond: Responder = call => {
		if (call.command === "tern") {
			if (call.args[0] === "process") {
				return { stdout: JSON.stringify({ pane: 11, foreground: { pid: 4242, name: "omp", argv: ["omp", "--profile", "claude"], cwd: "/repo" } }), stderr: "", code: 0 };
			}
			return plant.tern === null ? { stdout: "", stderr: "tern daemon unreachable", code: 1 } : { stdout: plant.tern ?? NO_SEATS, stderr: "", code: 0 };
		}
		if (call.command === "tmux") return { stdout: "", stderr: "no server running on /x/default", code: 1 };
		if (call.command === "/bin/ps") {
			if (call.args.includes("-ax")) return { stdout: "", stderr: "", code: 0 };
			return { stdout: "Fri Dec 19 00:00:00 2026 omp --profile claude AGENT_NAME=SeatHolder", stderr: "", code: 0 };
		}
		if (call.command === "env") return { stdout: "", stderr: "", code: 0 };
		return { stdout: JSON.stringify([{ id: "k-1", title: "t", status: "in_progress", assignee: plant.holder, updated_at: revision }]), stderr: "", code: 0 };
	};
	const h = await createFlywheelHost(base, {
		env: { BR_ACTOR: "Lead", BOARD_URL: board.url, BOARD_TOKEN: "t", FLEET_BOARD_RES_STATE: join(base, "board-res") },
		home: plantedHome(), respond,
	});
	return toolCall(h, project, command ? command(revision, now) : reclaimCommand("k-1", revision, now));
}

const STALE = () => Date.now() - 25 * HOUR;

test("AC3: drain's printed reclaim passes custody for a dead holder (no PARTIAL_RELEASE_REFUSED)", async () => {
	expect(await reclaim({ holder: "DeadHolder", touchedMs: STALE() })).toBeUndefined();
});

test("AC3: the same reclaim is refused for a holder sitting in a live seat", async () => {
	const refused = await reclaim({ holder: "SeatHolder", touchedMs: STALE(), tern: SEAT_11 });
	expect(refused?.block).toBe(true);
	expect(refused?.reason).toContain("PARTIAL_RELEASE_REFUSED");
	expect(refused?.reason).toContain("sits in a live seat");
});

test("AC3: the same reclaim is refused for a holder with a live Board reservation", async () => {
	const refused = await reclaim({ holder: "Keeper", touchedMs: STALE(), reservationFor: "Keeper" });
	expect(refused?.block).toBe(true);
	expect(refused?.reason).toContain("PARTIAL_RELEASE_REFUSED");
	expect(refused?.reason).toContain("holds a live reservation");
});

test("a recently touched claim is reclaimable when the holder is proven dead", async () => {
	expect(await reclaim({ holder: "DeadHolder", touchedMs: Date.now() - 2 * HOUR })).toBeUndefined();
});

test("a recent claim remains protected by a live seat or Board reservation", async () => {
	for (const plant of [
		{ holder: "SeatHolder", tern: SEAT_11 },
		{ holder: "Keeper", reservationFor: "Keeper" },
	]) {
		const refused = await reclaim({ ...plant, touchedMs: Date.now() - 2 * HOUR });
		expect(refused?.block).toBe(true);
		expect(refused?.reason).toContain("PARTIAL_RELEASE_REFUSED");
	}
});

test("unreadable liveness refuses both recent and old claims instead of guessing dead", async () => {
	for (const touchedMs of [Date.now() - 2 * HOUR, STALE()]) {
		const refused = await reclaim({ holder: "DeadHolder", touchedMs, tern: null });
		expect(refused?.block).toBe(true);
		expect(refused?.reason).toContain("tern inspect exited 1");
	}
});

test("planted: a dead-holder reclaim without the revision or the transition comment is refused", async () => {
	const noRevision = await reclaim({ holder: "DeadHolder", touchedMs: STALE() }, () =>
		`br update k-1 --status open --assignee "" --transition-comment 'reclaimed: no live holder'`);
	expect(noRevision?.block).toBe(true);
	expect(noRevision?.reason).toContain("--if-unchanged");
	const noComment = await reclaim({ holder: "DeadHolder", touchedMs: STALE() }, revision =>
		`br update k-1 --status open --assignee "" --if-unchanged '${revision}'`);
	expect(noComment?.block).toBe(true);
	expect(noComment?.reason).toContain("--transition-comment");
	const keepsHolder = await reclaim({ holder: "DeadHolder", touchedMs: STALE() }, revision =>
		`br update k-1 --status open --if-unchanged '${revision}' --transition-comment 'x'`);
	expect(keepsHolder?.block).toBe(true);
});
