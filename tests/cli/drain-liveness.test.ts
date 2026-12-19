// STALEDEF1 / NOAM2 (ompkit-tnqyr.6) CLI wiring: `drain stale-claims --project` reads
// holder liveness from the seat inventory (tern/tmux on PATH) and the project's Board
// reservation channel. Planted: a recent claim by a dead agent is listed DEAD; a
// Board reservation holder is not; an unreadable Board lists both as UNKNOWN instead
// of authorizing a reclaim.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { BoardReservations } from "../../src/fleet-guard/board-reservations.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { fakeBoard } from "./lib/fake-board.ts";

const entry = resolve(import.meta.dir, "../../src/cli.ts");
const HOUR = 3600_000;
const owned = ownedTmp("drain-liveness-home");
const home = owned.path;
const board = fakeBoard();
afterAll(() => { board.stop(); owned.cleanup(); });
let fixtureCount = 0;

function fixtureDir(prefix: string): string {
	const dir = join(home, `${prefix}-${fixtureCount++}`);
	mkdirSync(dir);
	return dir;
}

function shims(): string {
	const dir = fixtureDir("bin");
	writeFileSync(join(dir, "tern"), "#!/bin/sh\nprintf '%s' '{\"panes\":[],\"sessions\":[],\"clients\":[{\"kind\":\"window\",\"window\":\"2\",\"identity\":{\"hops\":[{\"method\":\"local\"}]}}]}'\n");
	writeFileSync(join(dir, "tmux"), "#!/bin/sh\necho 'no server running on /x/default' >&2\nexit 1\n");
	chmodSync(join(dir, "tern"), 0o755);
	chmodSync(join(dir, "tmux"), 0o755);
	return dir;
}

function project(now: number, touchedHours = 25): string {
	const dir = fixtureDir("proj");
	mkdirSync(join(dir, ".beads"), { recursive: true });
	mkdirSync(join(dir, ".git"), { recursive: true });
	const db = new Database(join(dir, ".beads", "beads.db"));
	db.exec("CREATE TABLE issues(id TEXT PRIMARY KEY, title TEXT, status TEXT, assignee TEXT, updated_at TEXT)");
	db.exec("CREATE TABLE comments(issue_id TEXT, author TEXT, text TEXT, created_at TEXT)");
	const stale = new Date(now - touchedHours * HOUR).toISOString();
	db.prepare("INSERT INTO issues VALUES (?,?,?,?,?)").run("fx-dead", "dead holder", "in_progress", "DeadAgent", stale);
	db.prepare("INSERT INTO issues VALUES (?,?,?,?,?)").run("fx-live", "live holder", "in_progress", "LiveAgent", stale);
	db.close();
	return dir;
}

async function reserve(dir: string, holder: string): Promise<void> {
	const client = new BoardReservations({ url: board.url, token: "t", stateDir: join(home, "res-state") });
	if ((await client.reserve(dir, holder, ["src/x.ts"], 600, "fx")).granted.length !== 1) throw new Error("reservation was not granted");
}

async function staleClaims(dir: string): Promise<{ rc: number; rows: Array<{ id: string; liveness: string; reclaim: string | null }>; text: string }> {
	const child = await runFixtureAsync([process.execPath, entry, "drain", "stale-claims", "--project", dir, "--json"], {
		cwd: home, floor_s: 30,
		env: {
			...process.env, PATH: `${shims()}:${process.env.PATH ?? ""}`, HOME: home, TMPDIR: home,
			BOARD_URL: board.url, BOARD_TOKEN: "t", FLEET_BOARD_RES_STATE: join(home, "board-res"),
			OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "",
		},
	});
	const out = new TextDecoder().decode(child.stdout);
	const text = out + new TextDecoder().decode(child.stderr);
	let rows: Array<{ id: string; liveness: string; reclaim: string | null }> = [];
	try { rows = JSON.parse(out).data.rows; } catch { /* rc and text carry the failure */ }
	return { rc: child.rc ?? 99, rows, text };
}

test("AC1 CLI: a dead holder's 25 h claim is listed; a Board reservation holder's is not", async () => {
	const now = Date.now();
	const dir = project(now);
	await reserve(dir, "LiveAgent");
	const r = await staleClaims(dir);
	expect(r.rc).toBe(0);
	expect(r.rows.map(row => [row.id, row.liveness])).toEqual([["fx-dead", "DEAD"]]);
	expect(r.rows[0]?.reclaim).toContain("br update fx-dead --status open --assignee \"\" --if-unchanged");
}, fixtureDeadlineS(120) * 1_000);

test("CLI: a recent orphan is reclaimable while a recent reservation holder stays protected", async () => {
	const now = Date.now();
	const dir = project(now, 2);
	await reserve(dir, "LiveAgent");
	const r = await staleClaims(dir);
	expect(r.rc).toBe(0);
	expect(r.rows.map(row => [row.id, row.liveness])).toEqual([["fx-dead", "DEAD"]]);
	expect(r.rows[0]?.reclaim).toContain('br update fx-dead --status open --assignee "" --if-unchanged');
}, fixtureDeadlineS(120) * 1_000);

test("AC1 CLI planted: an unreadable Board lists both claims UNKNOWN, never drops them", async () => {
	const now = Date.now();
	const dir = project(now);
	board.setDown(true);
	try {
		const r = await staleClaims(dir);
		expect(r.rc).toBe(0);
		expect(r.rows.map(row => [row.id, row.liveness]).sort()).toEqual([["fx-dead", "UNKNOWN"], ["fx-live", "UNKNOWN"]]);
		expect(r.rows.every(row => row.reclaim === null)).toBe(true);
	} finally {
		board.setDown(false);
	}
}, fixtureDeadlineS(120) * 1_000);
