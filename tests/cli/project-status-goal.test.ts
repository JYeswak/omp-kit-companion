// STATUSGOAL1 (ompkit-l97t1): `project status` must report each session's own goal record, so
// "is every seat on a goal" is answered by a verb instead of tick prose. Three sessions: one active
// record, one paused record, one with no record at all.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectStatus } from "../../src/project-add.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { cli, fixture, type Fixture } from "./project-add.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

type Managed = { session: string; pane: string | null };

function statusInputs(f: Fixture, managed: Managed[]): void {
	f.env.TERN_PANE = f.directorBlock;
	const sessions = managed.map(row => `{"session":${JSON.stringify(row.session)},"repo":${JSON.stringify(f.repo)},` +
		`"coordinatorSession":${JSON.stringify(row.session)},"coordinatorPane":${JSON.stringify(row.pane ?? "")},"workerPanes":[]}`);
	writeFileSync(f.fleetWatchPath, `{"enabled":true,"intervalSeconds":120,"sessions":[${sessions.join(",")}]}\n`);
	const ids = managed.map(row => row.pane).filter((id): id is string => id !== null);
	for (const id of ids) {
		writeFileSync(f.sessionFile(id), JSON.stringify({ type: "session", version: 3, id: `owned-${id}`, cwd: f.repo }) + "\n");
	}
	const tabs = managed.map(row => `{"name":${JSON.stringify(row.session)},"blocks":[${row.pane === null ? "" : `{"id":${row.pane}}`}]}`);
	const panes = ids.map(id => `{"pane":${id},"cwd":${JSON.stringify(f.repo)},"exited":null,"omp_session_file":${JSON.stringify(f.sessionFile(id))}}`);
	const inspect = `{"sessions":[{"name":"owned-native-host","tabs":[${tabs.join(",")}]}],"panes":[${panes.join(",")}]}`;
	writeFileSync(join(f.bin, "tern"), `#!/usr/bin/env bun
const argv=process.argv.slice(2);
if(argv.join("|")!=="inspect|--json")process.exit(91);
console.log(${JSON.stringify(inspect)});
`);
	f.env.AM_BIN = join(f.bin, "am");
	writeFileSync(f.env.AM_BIN, `#!/usr/bin/env bun
process.exit(3);
`);
}

function goalRecord(f: Fixture, name: string, row: { session_file: string | null; session_id: string; status: string; updated_at: number }): string {
	const dir = join(f.stateRoot, "goal-state");
	mkdirSync(dir, { recursive: true });
	const path = join(dir, name);
	writeFileSync(path, JSON.stringify({ schema: 1, block: "1", pid: 1, mode: "goal", goal_id: "g", ...row }) + "\n");
	return path;
}

function dispose(f: Fixture): void {
	f.killDecoys();
	f.mail.server.stop(true);
}

test("STATUSGOAL1: each session reports its own goal record, and an absent record is an explicit none", async () => {
	const f = await fixture();
	try {
		const active = { session: "active-seat", pane: f.directorBlock };
		const paused = { session: "paused-seat", pane: f.workerBlock };
		const none = { session: "no-goal-seat", pane: null };
		statusInputs(f, [active, paused, none]);
		const activeRecord = goalRecord(f, "a.json", { session_file: f.sessionFile(f.directorBlock), session_id: "owned-a", status: "active", updated_at: Date.parse("2026-12-17T01:00:00Z") });
		const pausedRecord = goalRecord(f, "b.json", { session_file: f.sessionFile(f.workerBlock), session_id: "owned-b", status: "paused", updated_at: Date.parse("2026-12-17T02:00:00Z") });
		// A newer record for the paused seat must win, so a stale active row cannot mask the pause.
		goalRecord(f, "c.json", { session_file: f.sessionFile(f.workerBlock), session_id: "owned-b", status: "active", updated_at: Date.parse("2026-12-16T00:00:00Z") });

		const read = async (session: string) => {
			const result = await projectStatus({ session, env: f.env });
			if (!result.ok) throw new Error(`${result.code}: ${result.detail}`);
			return result.status.goal;
		};
		const a = await read(active.session);
		expect(a.status).toBe("active");
		expect(a.updated_at).toBe("2026-12-17T01:00:00.000Z");
		expect(a.record).toBe(activeRecord);
		const p = await read(paused.session);
		expect(p.status).toBe("paused");
		expect(p.record).toBe(pausedRecord);
		const n = await read(none.session);
		expect(n.status).toBe("none");
		expect(n.updated_at).toBeNull();
		expect(n.record).toBe(join(f.stateRoot, "goal-state"));
		expect(n.reason).toContain("no goal-state record");

		const viaCli = await cli(f, ["project", "status", paused.session, "--json"]);
		expect(JSON.parse(viaCli.out).data.goal.status).toBe("paused");
	} finally { dispose(f); }
}, fixtureDeadlineS(90) * 1000);

test("STATUSGOAL1 control: three active records report active three times and no none", async () => {
	const f = await fixture();
	try {
		const rows = [
			{ session: "seat-one", pane: f.directorBlock },
			{ session: "seat-two", pane: f.workerBlock },
			{ session: "seat-three", pane: null },
		];
		statusInputs(f, rows);
		goalRecord(f, "1.json", { session_file: f.sessionFile(f.directorBlock), session_id: "one", status: "active", updated_at: Date.parse("2026-12-17T01:00:00Z") });
		goalRecord(f, "2.json", { session_file: f.sessionFile(f.workerBlock), session_id: "two", status: "active", updated_at: Date.parse("2026-12-17T01:00:00Z") });
		goalRecord(f, "3.json", { session_file: null, session_id: "seat-three", status: "active", updated_at: Date.parse("2026-12-17T01:00:00Z") });
		const statuses: string[] = [];
		for (const row of rows) {
			const result = await projectStatus({ session: row.session, env: f.env });
			if (!result.ok) throw new Error(`${result.code}: ${result.detail}`);
			statuses.push(result.status.goal.status);
		}
		expect(statuses).toEqual(["active", "active", "active"]);
		// The literal acceptance reads `project status --all --json`: every session row carries its goal.
		const all = await cli(f, ["project", "status", "--all", "--json"]);
		const reported = JSON.parse(all.out).data.sessions as { session: string; status: { goal: { status: string } } }[];
		expect(reported.map(row => [row.session, row.status.goal.status])).toEqual([
			["seat-one", "active"], ["seat-two", "active"], ["seat-three", "active"],
		]);
	} finally { dispose(f); }
}, fixtureDeadlineS(90) * 1000);
