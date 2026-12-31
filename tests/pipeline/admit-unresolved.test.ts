/**
 * ADMITUNRESOLVED1 (ompkit-7siw6): a Board answer that did not confirm the admit reservation (BOARD_UNAVAILABLE, including the
 * BOARD_RESERVATION_UNRESOLVED text the reserve verb wraps in it) is a wait, never an attempt. The run defers
 * DEFERRED:board-unavailable at admit: the claim goes back, no builder runs, and the possibly half-made hold is kept (never
 * released unproven) so the next tick's reserve, which the Board journals idempotently, settles it. Another holder, a client error
 * and a tick limit past PIPELINE_DEFER_MAX_TICKS still end BLOCKED.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where the same answer ends BLOCKED:reservation.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

// The answer ompkit-4eeko attempt 2 got at 2026-12-07T02:34:56Z, as `omp-kit reserve` prints it.
const UNRESOLVED_RESERVE = "BOARD_UNAVAILABLE: Error: BOARD_RESERVATION_UNRESOLVED: res/omp-kit-companion task unknown; native outcome not confirmed";
// And the release that followed it.
const NO_PROOF_RELEASE = "BOARD_RESERVATION_UNRESOLVED: BOARD_RESERVATION_UNRESOLVED: res/omp-kit-companion task 90015: no local proof for the listed claim epoch; held until its lease lapses";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

interface BeadRow { status: string; assignee: string | null }
const beadOf = (h: Harness, bead: string): BeadRow => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;

function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;
}

/** Posts that report a refusal: the BLOCKED bead comment and Board mentions. A deferral makes neither. */
function noise(h: Harness, bead: string): number {
	return h.calls("br").filter((line) => line.includes(`comments add ${bead}`) && /BLOCKED|DEFERRED/.test(line)).length + h.calls("vb").length;
}

/**
 * Script the nth call of `omp-kit reserve` and `omp-kit release`: a line `RC|TEXT` makes that call exit RC printing TEXT; `pass`
 * (or a missing line) runs the harness stub. Every call to either verb is logged in order, so a test reads the sequence.
 */
function scriptKit(h: Harness, script: { reserve?: string[]; release?: string[] }): { sequence: () => string[]; calls: (verb: "reserve" | "release") => number } {
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	for (const verb of ["reserve", "release"] as const) writeFileSync(join(h.dir, `script-${verb}.txt`), `${(script[verb] ?? []).join("\n")}\n`);
	writeFileSync(kit, `#!/bin/sh
case "$1" in
	reserve|release)
		echo "$1" >> "${h.dir}/wrap-all.log"
		echo "$*" >> "${h.dir}/wrap-$1.log"
		n=$(wc -l < "${h.dir}/wrap-$1.log" | tr -d ' ')
		line=$(sed -n "\${n}p" "${h.dir}/script-$1.txt")
		case "$line" in
			""|pass) ;;
			*) printf '%s\\n' "\${line#*|}" >&2; exit "\${line%%|*}";;
		esac;;
esac
exec "${join(h.bin, "omp-kit.base")}" "$@"
`);
	chmodSync(kit, 0o755);
	const lines = (file: string): string[] => {
		try {
			return readFileSync(join(h.dir, file), "utf8").split("\n").filter((line) => line.trim() !== "");
		} catch {
			return [];
		}
	};
	return { sequence: () => lines("wrap-all.log"), calls: (verb) => lines(`wrap-${verb}.log`).length };
}

const refused = (rc: number, text: string): string => `${String(rc)}|${text}`;
const times = (count: number, line: string): string[] => Array.from({ length: count }, () => line);

test("an unconfirmed admit reservation defers DEFERRED:board-unavailable, keeps the hold unreleased, and the next tick settles it by reserving again", async () => {
	const h = await makeHarness();
	h.mkBead("kit-au1");
	const kit = scriptKit(h, { reserve: [refused(1, UNRESOLVED_RESERVE), "pass"] });
	const first = await h.run("run", flags(h, "kit-au1"));
	expect(first.data["state"]).toBe("DEFERRED:board-unavailable");
	expect((first.data["deferred"] as { code: string; ticks: number }).code).toBe("board-unavailable");
	const held = ledgerOf(h, "kit-au1");
	expect(held.state).toBe("DEFERRED:board-unavailable");
	expect(held.deferredFrom).toBe("ADMITTED");
	// The claim went back; nothing was built, checked out, posted or released unproven.
	expect(beadOf(h, "kit-au1")).toEqual({ ...beadOf(h, "kit-au1"), status: "open", assignee: null });
	expect(spawns(h, "kit-au1", "builder")).toBe(0);
	expect(h.calls("ovnfs").filter((line) => line.includes("new --name")).length).toBe(0);
	expect(noise(h, "kit-au1")).toBe(0);
	expect(kit.calls("release")).toBe(0);
	// The hold may exist on the Board: the record stays, marked unconfirmed, so a later release or reserve can find it.
	expect(held.reservation.released).toBe(false);
	expect(held.reservation.pending).toBe(true);
	expect(held.reservation.paths.length).toBeGreaterThan(0);

	// The Board answers on the next tick: the same ledger admits with a second reserve, no release first, and the bead closes.
	const second = await h.run("run", flags(h, "kit-au1"));
	expect(second.data["state"]).toBe("CLOSED");
	expect(kit.sequence().slice(0, 2)).toEqual(["reserve", "reserve"]);
	expect(spawns(h, "kit-au1", "builder")).toBe(1);
	expect(spawns(h, "kit-au1", "reviewer")).toBe(1);
}, fixtureDeadlineS(300) * 1000);

test("a stale hold whose release the Board cannot prove (no local proof for the claim epoch) defers the next tick instead of ending BLOCKED:reservation", async () => {
	const h = await makeHarness();
	h.mkBead("kit-au2");
	const kit = scriptKit(h, { reserve: [refused(1, UNRESOLVED_RESERVE), "pass"], release: [refused(1, NO_PROOF_RELEASE)] });
	expect((await h.run("run", flags(h, "kit-au2"))).data["state"]).toBe("DEFERRED:board-unavailable");
	// A ledger written before the unconfirmed record existed: the hold is named released=false with no pending mark.
	const path = join(h.resultDir, "kit-au2.json");
	const seeded = ledgerOf(h, "kit-au2");
	delete seeded.reservation.pending;
	writeFileSync(path, JSON.stringify(seeded));
	const second = await h.run("run", flags(h, "kit-au2"));
	expect(second.data["state"]).toBe("DEFERRED:board-unavailable");
	expect((second.data["deferred"] as { ticks: number }).ticks).toBe(2);
	expect(kit.calls("release")).toBe(1);
	expect(kit.calls("reserve")).toBe(1);
	expect(spawns(h, "kit-au2", "builder")).toBe(0);
	// The Board proves the hold on the third tick: release, then the reserve admits.
	const third = await h.run("run", flags(h, "kit-au2"));
	expect(third.data["state"]).toBe("CLOSED");
}, fixtureDeadlineS(300) * 1000);

test("another holder and a client error are not a Board blip: neither ends DEFERRED:board-unavailable", async () => {
	const h = await makeHarness();
	h.mkBead("kit-au3");
	scriptKit(h, { reserve: [refused(1, "RESERVATION_CONFLICT: held by OtherSeat")] });
	const other = await h.run("run", flags(h, "kit-au3"));
	expect(String(other.data["state"])).not.toBe("DEFERRED:board-unavailable");
	expect(ledgerOf(h, "kit-au3").deferredFrom === undefined || (other.data["deferred"] as { code: string } | undefined)?.code !== "board-unavailable").toBe(true);

	// The Board answered and refused the request (HTTP 4xx): the cause is the request, so waiting changes nothing.
	const h2 = await makeHarness();
	h2.mkBead("kit-au4");
	scriptKit(h2, { reserve: [refused(1, "BOARD_UNAVAILABLE: Error: Board reserve HTTP 403")] });
	const client = await h2.run("run", flags(h2, "kit-au4"));
	expect(client.data["state"]).toBe("BLOCKED:reservation");
}, fixtureDeadlineS(300) * 1000);

test("past PIPELINE_DEFER_MAX_TICKS the unconfirmed reservation ends BLOCKED:reservation with the tick count and one Board mention", async () => {
	const h = await makeHarness();
	h.mkBead("kit-au5");
	scriptKit(h, { reserve: times(4, refused(1, UNRESOLVED_RESERVE)) });
	const limit = { PIPELINE_DEFER_MAX_TICKS: "1" };
	expect((await h.run("run", flags(h, "kit-au5"), limit)).data["state"]).toBe("DEFERRED:board-unavailable");
	expect(h.calls("vb").length).toBe(0);
	const blocked = await h.run("run", flags(h, "kit-au5"), limit);
	expect(blocked.data["state"]).toBe("BLOCKED:reservation");
	expect(String(blocked.data["detail"])).toContain("after 1 deferred tick(s)");
	expect(h.calls("vb").length).toBe(1);
}, fixtureDeadlineS(300) * 1000);

test("a gate that defers while the unconfirmed hold waits does not mark the hold released", async () => {
	const h = await makeHarness();
	h.mkBead("kit-au6");
	const kit = scriptKit(h, { reserve: [refused(1, UNRESOLVED_RESERVE), "pass"] });
	expect((await h.run("run", flags(h, "kit-au6"))).data["state"]).toBe("DEFERRED:board-unavailable");
	// Disk pressure on the next tick: the disk gate defers before admit can reserve again.
	const pressed = await h.run("run", flags(h, "kit-au6"), { PIPELINE_DISK_NEED_BYTES: "1024", PIPELINE_FAKE_FREE_BYTES: "0" });
	expect(pressed.data["state"]).toBe("DEFERRED:admit:disk");
	expect((pressed.data["deferred"] as { ticks: number }).ticks).toBe(2);
	const held = ledgerOf(h, "kit-au6");
	expect(held.reservation.released).toBe(false);
	expect(held.reservation.pending).toBe(true);
	expect(kit.calls("release")).toBe(0);
	// Pressure clears: the same holder reserves again with no release in between, and the bead closes.
	expect((await h.run("run", flags(h, "kit-au6"))).data["state"]).toBe("CLOSED");
	expect(kit.sequence().slice(0, 2)).toEqual(["reserve", "reserve"]);
}, fixtureDeadlineS(300) * 1000);
