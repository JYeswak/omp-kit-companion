import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beadAdmission, BEAD_ID, deliverToTernSeat, dispatchBeads } from "../../src/tern-native.ts";
import type { TernObserverIo } from "../../src/plane-tern.ts";

const ROOT = join(import.meta.dir, "../../src");
const RETIRED: Record<string, true> = { send: true, "send-payload-guard": true, "tern-ref": true, "tern-window": true };
const IMPORT = /from\s+["']([^"']+)["']/g;

function sources(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...sources(path));
		else if (name.endsWith(".ts")) out.push(path);
	}
	return out;
}

test("RIPSEND1 planted negative: no src file imports the retired send surface", () => {
	const offenders: string[] = [];
	for (const file of sources(ROOT)) {
		const text = readFileSync(file, "utf8");
		for (const match of text.matchAll(IMPORT)) {
			const base = match[1]!.replace(/\.ts$/, "").split("/").at(-1);
			if (base !== undefined && RETIRED[base] === true) offenders.push(`${file}: ${match[1]}`);
		}
	}
	expect(offenders).toEqual([]);
});

test("BEAD1: a D dispatch citing no bead is refused with zero sends", async () => {
	const known = new Set(["ompkit"]);
	const calls: string[][] = [];
	const io = {
		run: (argv: string[]) => { calls.push(argv); return { code: 0, out: "" }; },
		readSessionFile: () => null,
		wait: async () => {},
	} as unknown as TernObserverIo;
	const refused = await deliverToTernSeat({
		seat: { session: "test", pane: "tern:999001", windowKey: "", cwd: "/fixture/project" },
		text: "D fix the failing gate", dropDir: join(import.meta.dir, "../../var/bead-required-never-written"),
		io, knownPrefixes: known, env: {}, wait: async () => {},
	});
	expect(refused.status).toBe("REFUSED");
	expect(refused.code).toBe("BEAD_REQUIRED");
	expect(refused.sends).toBe(0);
	expect(calls).toEqual([]);
	// Passing control: the same dispatch with a known-tracker id, or an explicit reason, admits.
	const cited = beadAdmission("D ompkit-abc1 fix the failing gate", known, {}, undefined, () => []);
	expect(cited.required).toBe(false);
	expect(cited.bead_ids).toEqual(["ompkit-abc1"]);
	const excused = beadAdmission("D fix the failing gate", known, {}, "operator chat", () => []);
	expect(excused.required).toBe(false);
	expect(excused.no_bead_reason).toBe("operator chat");
});

test("BEAD3: DONE/BLOCKED returns, R: replies and notes are not dispatches", () => {
	for (const quiet of ["DONE: landed", "BLOCKED on disk", "R: thanks", "notes for the seat", "follow-up on the diff"]) {
		expect(dispatchBeads(quiet, new Set(["ompkit"])).dispatch).toBe(false);
	}
	expect(dispatchBeads("D fix the thing", new Set(["ompkit"])).dispatch).toBe(true);
	// A queue: line is a dispatch; the names after `queue:` never count as the citation.
	expect(dispatchBeads("queue: ompkit-cfs1 name", new Set(["ompkit"]))).toEqual({
		dispatch: true, bead_ids: [],
	});
	expect(dispatchBeads("D ompkit-abc1 fix the thing\nqueue: ompkit-cfs2 name", new Set(["ompkit"]))).toEqual({
		dispatch: true, bead_ids: ["ompkit-abc1"],
	});
	expect(dispatchBeads("D AM12345 ompkit-abc1", new Set(["ompkit"])).bead_ids).toEqual(["ompkit-abc1"]);
	expect(dispatchBeads("D https://x/y-z and follow-up", new Set(["ompkit"])).bead_ids).toEqual([]);
});

test("BEAD_ID: literal boundaries, long near-miss stays bounded", () => {
	expect(BEAD_ID.test("ompkit-xa5s")).toBe(true);
	expect(BEAD_ID.test("core8-h9l.31")).toBe(true);
	expect(BEAD_ID.test("beads_rust-abc")).toBe(true);
	expect(BEAD_ID.test("https://x/y-z")).toBe(false);
	expect(BEAD_ID.test("src/kit-flywheel.ts")).toBe(false);
	expect(BEAD_ID.test("Follow-up")).toBe(false);
	expect(BEAD_ID.test("ompkit-")).toBe(false);
	expect(BEAD_ID.test("7ompkit-x")).toBe(false);
	// Shape alone still matches a hyphenated word; the known-prefix check in dispatchBeads rejects it.
	expect(BEAD_ID.test("follow-up")).toBe(true);
	expect(dispatchBeads("D follow-up", new Set(["ompkit"])).bead_ids).toEqual([]);
	const long = `D ompkit-${"a".repeat(200_000)} fix`;
	const started = performance.now();
	const got = dispatchBeads(long, new Set(["ompkit"])).bead_ids;
	expect(got).toEqual([`ompkit-${"a".repeat(200_000)}`]);
	expect(performance.now() - started).toBeLessThan(1000);
});
