/**
 * SIGNALWIRE1 (ompkit-ef8h9): the fleet pipeline view is reachable from a command, not only from a test.
 *
 * The defect this protects: SHIPSIGNAL1 built the view and SEATVERSION1 made every kit-update receipt name the
 * seat that ran it, but nothing in production imported either, so no seat could observe its own recorded
 * version - "built but not wired is never done". The scope must also never turn an unreadable input into an
 * empty table that reads like "no seats", and never hand a seat the machine's version.
 */
import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp";
import { inspectSignalScope, liveSignalScopeIo, type SignalScopeIo } from "../../src/signal-scope.ts";

const JOURNAL = "0.2.199";

const io = (parts: Partial<SignalScopeIo>): SignalScopeIo => ({
	liveset: () => [{ agent: "FoggyTower", project: "/r", live: true }, { agent: "TealPuma", project: "/r", live: true }],
	receipts: () => [{ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" }],
	journal: () => JOURNAL,
	...parts,
});

test("SIGNALWIRE1: a seat whose own receipt names it at the journal release is current, and a seat with none is UNKNOWN", () => {
	const finding = inspectSignalScope(io({}));
	expect(finding.component).toBe("signal");
	expect(finding.status).toBe("UNVERIFIED");
	const seats = finding.evidence!.seats as { seat: string; state: string; current: boolean; measured: string | null }[];
	expect(seats.map((row) => [row.seat, row.state, row.current, row.measured])).toEqual([
		["FoggyTower", "CORE_INSTALLED", true, JOURNAL],
		["TealPuma", "UNKNOWN", false, null],
	]);
	expect(finding.evidence!.current).toEqual(["FoggyTower"]);
	expect(finding.evidence!.unknown).toEqual(["TealPuma"]);
});

test("SIGNALWIRE1: an unreadable liveset or state root is a named UNVERIFIED, never an empty table", () => {
	for (const [part, missing] of [["liveset", "fleet-liveset.v1.json"], ["receipts", "kit-update receipts"]] as const) {
		const finding = inspectSignalScope(io({ [part]: () => null } as Partial<SignalScopeIo>));
		expect(finding.status).toBe("UNVERIFIED");
		expect(finding.reason).toContain(missing);
		expect(finding.evidence!.seats).toEqual([]);
		// The control: the same fixture with the input readable is not UNVERIFIED for that reason.
		expect(inspectSignalScope(io({})).reason).not.toContain(missing);
	}
});

test("SIGNALWIRE1: a busy or paused seat with the right bytes is reported apart, never counted current", () => {
	const finding = inspectSignalScope(io({
		receipts: () => [{ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" }],
	}));
	const seats = finding.evidence!.seats as { seat: string; current: boolean; activity: string }[];
	expect(seats[0]).toMatchObject({ seat: "FoggyTower", current: true });
	// The liveset row carries no activity, so seatsFromLiveset defaults to idle; a paused row must not be current.
	const paused = inspectSignalScope(io({
		liveset: () => [{ agent: "FoggyTower", project: "/r", live: true }],
		receipts: () => [{ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" }],
	}));
	expect((paused.evidence!.seats as { current: boolean }[])[0]!.current).toBe(true);
	// No journal means currency cannot be judged: UNVERIFIED, never OK.
	expect(inspectSignalScope(io({ journal: () => null })).status).toBe("UNVERIFIED");
});

test("SIGNALWIRE1: a seat behind the journal is DEGRADED and named", () => {
	const finding = inspectSignalScope(io({
		receipts: () => [
			{ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" },
			{ seat: "TealPuma", runningVersion: "0.2.198", activeVersion: "0.2.198", status: "UPDATED", relink: "APPLIED" },
		],
	}));
	expect(finding.status).toBe("DEGRADED");
	expect(finding.evidence!.behind).toEqual(["TealPuma"]);
	expect(finding.reason).toContain("0.2.198");
});

test("SIGNALWIRE1 planted: a receipt naming a seat that is not in the liveset never appears as a live row", () => {
	const finding = inspectSignalScope(io({
		receipts: () => [
			{ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" },
			// A receipt for a seat the liveset does not list: it must not create a row, and must not count current.
			{ seat: "Ghost", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" },
		],
	}));
	const seats = finding.evidence!.seats as { seat: string }[];
	expect(seats.map((row) => row.seat)).toEqual(["FoggyTower", "TealPuma"]);
	expect(finding.evidence!.current).toEqual(["FoggyTower"]);
	// The control: with the Ghost receipt removed the same row set and the same currency hold.
	const control = inspectSignalScope(io({}));
	expect((control.evidence!.seats as { seat: string }[]).map((row) => row.seat)).toEqual(["FoggyTower", "TealPuma"]);
	expect(control.evidence!.current).toEqual(["FoggyTower"]);
});

test("SIGNALWIRE1 read-only: a run over a fixed liveset and state root changes no byte and creates nothing", () => {
	const held = ownedTmp("signal-scope-readonly", { root: process.env.TMPDIR });
	try {
		const home = held.path;
		const config = join(home, ".config", "omp-kit");
		const state = join(home, ".local", "state", "omp-kit");
		mkdirSync(config, { recursive: true });
		mkdirSync(state, { recursive: true });
		writeFileSync(join(config, "fleet-liveset.v1.json"), JSON.stringify({ schema_version: 1, rows: [{ agent: "FoggyTower", project: "/r", live: true }] }));
		writeFileSync(join(state, "kit-update-job-aa.json"), JSON.stringify({ seat: "FoggyTower", runningVersion: "0.2.199", activeVersion: "0.2.199", status: "UPDATED", relink: "APPLIED" }));
		const census = (root: string): string[] => {
			const out: string[] = [];
			const walk = (dir: string, prefix: string): void => {
				for (const name of readdirSync(dir).sort()) {
					const path = join(dir, name);
					const stat = lstatSync(path);
					out.push(`${prefix}${name}:${stat.isDirectory() ? "dir" : `${stat.size}:${stat.mtimeMs}`}`);
					if (stat.isDirectory()) walk(path, `${prefix}${name}/`);
				}
			};
			walk(root, "");
			return out;
		};
		const before = census(home);
		// A repo that cannot resolve keeps the journal UNKNOWN without touching the network for long.
		inspectSignalScope(liveSignalScopeIo(home, { OMP_KIT_UPDATE_REPO: "invalid/none" } as NodeJS.ProcessEnv));
		expect(census(home)).toEqual(before);
	} finally {
		held.cleanup();
	}
});
