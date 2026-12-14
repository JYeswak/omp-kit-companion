/**
 * SIGNALWIRE1 (ompkit-ef8h9): the fleet pipeline view is reachable from a command, not only from a test.
 *
 * The defect this protects: SHIPSIGNAL1 built the view and SEATVERSION1 made every kit-update receipt name the
 * seat that ran it, but nothing in production imported either, so no seat could observe its own recorded
 * version. The scope must also never turn an unreadable, unparseable or empty input into a green empty table,
 * never hand a seat the machine's version, and never assume an unobserved seat is idle.
 */
import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp";
import { inspectSignalScope, liveSignalScopeIo, type ReceiptAt, type SignalScopeIo } from "../../src/signal-scope.ts";

const JOURNAL = "0.2.199";
const receipt = (seat: string, runningVersion: string | null, activeVersion: string | null, at = 1): ReceiptAt => ({
	doc: { seat, runningVersion, activeVersion, status: "UPDATED", relink: "APPLIED" },
	at,
});

const io = (parts: Partial<SignalScopeIo>): SignalScopeIo => ({
	liveset: () => [{ agent: "FoggyTower", project: "/r", live: true, activity: "idle" }, { agent: "TealPuma", project: "/r", live: true, activity: "idle" }],
	receipts: () => [receipt("FoggyTower", JOURNAL, JOURNAL)],
	journal: () => JOURNAL,
	...parts,
});

test("SIGNALWIRE1: an observed-idle seat whose own receipt names it at the journal release is current, and a seat with none is UNKNOWN", () => {
	const finding = inspectSignalScope(io({}));
	expect(finding.component).toBe("signal");
	expect(finding.status).toBe("UNVERIFIED");
	const seats = finding.evidence!.seats as { seat: string; state: string; current: boolean; measured: string | null }[];
	expect(seats.map((row) => [row.seat, row.state, row.current, row.measured])).toEqual([
		["FoggyTower", "CORE_INSTALLED", true, JOURNAL],
		["TealPuma", "UNKNOWN", false, null],
	]);
	expect(finding.evidence!.current).toEqual(["FoggyTower"]);
});

test("SIGNALWIRE1: an unreadable liveset or state root is a named UNVERIFIED, never an empty table", () => {
	for (const [part, missing] of [["liveset", "fleet-liveset.v1.json"], ["receipts", "kit-update receipts"]] as const) {
		const finding = inspectSignalScope(io({ [part]: () => null } as Partial<SignalScopeIo>));
		expect(finding.status).toBe("UNVERIFIED");
		expect(finding.reason).toContain(missing);
		expect(finding.evidence!.seats).toEqual([]);
		expect(inspectSignalScope(io({})).reason).not.toContain(missing);
	}
});

test("SIGNALWIRE1: an unobserved activity is UNKNOWN, never assumed idle, so it cannot make a seat current", () => {
	const finding = inspectSignalScope(io({
		liveset: () => [{ agent: "FoggyTower", project: "/r", live: true }],
	}));
	const seat = (finding.evidence!.seats as { seat: string; activity: string; state: string; current: boolean }[])[0]!;
	expect(seat.activity).toBe("unknown");
	expect(seat.state).toBe("CORE_INSTALLED");
	expect(seat.current).toBe(false);
	expect(finding.evidence!.not_idle).toEqual(["FoggyTower"]);
	expect(finding.evidence!.current).toEqual([]);
	// The control: the same fixture with activity observed idle is current.
	expect((inspectSignalScope(io({ liveset: () => [{ agent: "FoggyTower", project: "/r", live: true, activity: "idle" }] })).evidence!.current)).toEqual(["FoggyTower"]);
});

test("SIGNALWIRE1: a receipt that names a seat but records no measured version never promotes it", () => {
	const finding = inspectSignalScope(io({
		receipts: () => [receipt("FoggyTower", null, JOURNAL)],
	}));
	const seat = (finding.evidence!.seats as { seat: string; state: string; current: boolean; measured: string | null; installed: string | null }[])[0]!;
	expect(seat.state).toBe("UNKNOWN");
	expect(seat.current).toBe(false);
	expect(seat.measured).toBeNull();
	// The machine's installed version is still reported, and still proves nothing about this seat.
	expect(seat.installed).toBe(JOURNAL);
});

test("SIGNALWIRE1: the newest receipt per seat by write time decides, not directory order", () => {
	const older = receipt("FoggyTower", JOURNAL, JOURNAL, 1_000);
	const newer = receipt("FoggyTower", "0.2.198", "0.2.198", 2_000);
	// Listed newest-first: order must not decide, the write time must.
	const finding = inspectSignalScope(io({ receipts: () => [newer, older] }));
	const seat = (finding.evidence!.seats as { seat: string; state: string; measured: string | null }[])[0]!;
	expect(seat.measured).toBe("0.2.198");
	expect(seat.state).toBe("STALE");
	// And the mirror image: an old receipt listed last cannot make a seat current on a stale version.
	const mirror = inspectSignalScope(io({ receipts: () => [older, newer] }));
	expect((mirror.evidence!.seats as { state: string }[])[0]!.state).toBe("STALE");
});

test("SIGNALWIRE1 planted: a receipt naming a seat that is not in the liveset never appears as a live row", () => {
	const finding = inspectSignalScope(io({
		receipts: () => [receipt("FoggyTower", JOURNAL, JOURNAL), receipt("Ghost", JOURNAL, JOURNAL)],
	}));
	expect((finding.evidence!.seats as { seat: string }[]).map((row) => row.seat)).toEqual(["FoggyTower", "TealPuma"]);
	expect(finding.evidence!.current).toEqual(["FoggyTower"]);
});

test("SIGNALWIRE1: a liveset that is corrupt, rowwise invalid or lists no live seat is UNVERIFIED, never a green empty table", () => {
	const held = ownedTmp("signal-scope-liveset", { root: process.env.TMPDIR });
	try {
		const home = held.path;
		const config = join(home, ".config", "omp-kit");
		const state = join(home, ".local", "state", "omp-kit");
		mkdirSync(config, { recursive: true });
		mkdirSync(state, { recursive: true });
		writeFileSync(join(state, "kit-update-job-aa.json"), JSON.stringify({ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, relink: "APPLIED" }));
		const path = join(config, "fleet-liveset.v1.json");
		const cases: [string, string][] = [
			["corrupt JSON", "{\"rows\": [ oops"],
			["no rows array", JSON.stringify({ schema_version: 1, rows: "nope" })],
			["rows empty", JSON.stringify({ schema_version: 1, rows: [] })],
			["every row retired", JSON.stringify({ rows: [{ agent: "FoggyTower", live: false }] })],
		];
		for (const [name, body] of cases) {
			writeFileSync(path, body);
			const finding = inspectSignalScope(liveSignalScopeIo(home, { OMP_KIT_UPDATE_REPO: "invalid/none" } as NodeJS.ProcessEnv));
			expect(finding.status, name).toBe("UNVERIFIED");
			expect(finding.recommended_action, name).not.toBe("No action required.");
		}
		// The passing control: a readable liveset naming one live, observed-idle seat with its receipt is
		// current once the journal is known. Without a journal nothing may be current, which the UNVERIFIED
		// cases above already hold to - so the control supplies the journal rather than leaning on gh.
		writeFileSync(path, JSON.stringify({ rows: [{ agent: "FoggyTower", live: true, activity: "idle" }] }));
		const live = liveSignalScopeIo(home, { OMP_KIT_UPDATE_REPO: "invalid/none" } as NodeJS.ProcessEnv);
		expect(inspectSignalScope(live).evidence!.current).toEqual([]);
		expect(inspectSignalScope({ ...live, journal: () => JOURNAL }).evidence!.current).toEqual(["FoggyTower"]);
	} finally {
		held.cleanup();
	}
});

test("SIGNALWIRE1 read-only: a run over a fixed liveset and state root changes no byte and creates nothing", () => {
	const held = ownedTmp("signal-scope-readonly", { root: process.env.TMPDIR });
	try {
		const home = held.path;
		const config = join(home, ".config", "omp-kit");
		const state = join(home, ".local", "state", "omp-kit");
		mkdirSync(config, { recursive: true });
		mkdirSync(state, { recursive: true });
		writeFileSync(join(config, "fleet-liveset.v1.json"), JSON.stringify({ schema_version: 1, rows: [{ agent: "FoggyTower", project: "/r", live: true, activity: "idle" }] }));
		const receiptPath = join(state, "kit-update-job-aa.json");
		writeFileSync(receiptPath, JSON.stringify({ seat: "FoggyTower", runningVersion: JOURNAL, activeVersion: JOURNAL, status: "UPDATED", relink: "APPLIED" }));
		const past = new Date(Date.now() - 60_000);
		utimesSync(receiptPath, past, past);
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
		inspectSignalScope(liveSignalScopeIo(home, { OMP_KIT_UPDATE_REPO: "invalid/none" } as NodeJS.ProcessEnv));
		expect(census(home)).toEqual(before);
	} finally {
		held.cleanup();
	}
});
