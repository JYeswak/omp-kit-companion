// NOAMADD1 cases kept in a separate module so the 800-line project-add.test.ts stays at its parent ceiling.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import type * as ProjectAddModule from "../../src/project-add.ts";
import { boardProfileNames, nativeSeatNames } from "../../src/project-add-native.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { decoder, fixture, type Fixture } from "./project-add.helpers.ts";

// Runtime-selected so scripts/plant-parent.sh can point the planted box at the parent module.
const nativeProjectAdd = (await import(process.env.PROJECT_ADD_MODULE ?? "../../src/project-add.ts")) as typeof ProjectAddModule;

/** These cases exercise native minting, not the fixture's four-inspect adoption delay. */
function speedFakeTern(f: Fixture): void {
	const path = join(f.bin, "tern");
	const text = readFileSync(path, "utf8");
	const next = text.replace("n - staged.createdAt >= 4", "n - staged.createdAt >= 1");
	if (next === text) throw new Error("fake tern adoption threshold changed");
	writeFileSync(path, next);
}

test("NOAMADD1 control: native mint needs no Agent Mail PATH or URL and writes the model pin", async () => {
	const cleanEnv = (f: Fixture) => {
		delete f.env.AGENTMAIL_HTTP_URL;
		delete f.env.AGENTMAIL_HTTP_BEARER_TOKEN;
		delete f.env.BOARD_URL;
		delete f.env.BOARD_TOKEN;
		const am = join(f.bin, "am");
		if (existsSync(am)) unlinkSync(am);
		f.env.PATH = `${f.bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;
	};
	// Existing roster and Board profile names are never minted again.
	const taken = new Set(["TurquoisePuma", "FoggyValley", "TealPuma"]);
	const unique = nativeSeatNames(2, taken);
	expect(unique).toHaveLength(2);
	expect(new Set(unique).size).toBe(2);
	for (const name of unique) expect(taken.has(name)).toBe(false);
	const board = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: (request) => new URL(request.url).pathname === "/api/board/actors"
			? Response.json({ actors: [{ id: "local:user:josh+tealpuma", name: "TealPuma", handle: "josh/tealpuma" }] })
			: new Response(null, { status: 404 }),
	});
	try {
		const boardNames = await boardProfileNames(
			{ BOARD_URL: `http://127.0.0.1:${board.port}/api/board`, BOARD_TOKEN: "fixture" } as NodeJS.ProcessEnv,
			"/nonexistent-home",
		);
		expect(boardNames).toContain("TealPuma");
	} finally {
		board.stop(true);
	}

	const f = await fixture();
	const savedEnv = { ...process.env };
	try {
		cleanEnv(f);
		speedFakeTern(f);
		Object.assign(process.env, f.env);
		process.env.SEAT_MODEL = "model-x";
		expect(existsSync(join(f.bin, "am"))).toBe(false);
		const exec = { run: async (argv: readonly string[]) => {
			const result = await run([...argv], { cwd: f.repo, env: f.env, deadline_s: fixtureDeadlineS(30) });
			return { code: result.rc ?? 1, out: decoder.decode(result.stdout), err: decoder.decode(result.stderr) };
		} };
		const planned = nativeProjectAdd.planProjectAdd({ repo: f.repo, session: "skillgrowth", workers: 1, profile: "codex", model: "model-x", env: f.env });
		expect(planned.ok).toBe(true);
		if (!planned.ok) throw new Error(planned.code);
		expect(planned.plan.seats).toHaveLength(2);
		const applied = await nativeProjectAdd.applyProjectAdd({ repo: f.repo, session: "skillgrowth", workers: 1, profile: "codex", model: "model-x", env: f.env, deps: { exec } });
		expect(applied.ok, JSON.stringify(applied)).toBe(true);
		if (!applied.ok) throw new Error(applied.code);
		const entry = JSON.parse(readFileSync(f.rosterPath, "utf8")).sessions.skillgrowth as { director: string; workers: string[]; seats: { profile: string; model: string } };
		const names = [entry.director, ...entry.workers];
		expect(names).toHaveLength(2);
		expect(new Set(names).size).toBe(2);
		expect(entry.seats).toEqual({ profile: "codex", model: "model-x" });
		expect(f.mail.calls.filter((call) => call.tool === "create_agent_identity")).toEqual([]);
		const undone = await nativeProjectAdd.undoProjectAdd({ receiptId: applied.result.receiptId, env: f.env, deps: { exec } });
		expect(undone.ok, JSON.stringify(undone)).toBe(true);

		// Resume: an existing roster entry is reused byte-for-byte, never re-minted.
		unlinkSync(f.sessionFile(f.directorBlock));
		unlinkSync(f.sessionFile(f.workerBlock));
		const seeded = JSON.stringify({ sessions: { skillgrowth: { director: "TurquoisePuma", workers: ["FoggyValley"] } } }, null, 2) + "\n";
		writeFileSync(f.rosterPath, seeded);
		delete process.env.SEAT_MODEL;
		const resumed = await nativeProjectAdd.applyProjectAdd({ repo: f.repo, session: "skillgrowth", workers: 1, profile: "codex", env: f.env, deps: { exec } });
		expect(resumed.ok, JSON.stringify(resumed)).toBe(true);
		expect(readFileSync(f.rosterPath, "utf8")).toBe(seeded);
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
		Object.assign(process.env, savedEnv);
		f.killDecoys();
		f.mail.server.stop(true);
	}
}, fixtureDeadlineS(300) * 1000);

test("NOAMADD1 planted: native project add succeeds with no Agent Mail available", async () => {
	const f = await fixture();
	const savedEnv = { ...process.env };
	try {
		speedFakeTern(f);
		delete process.env.AGENTMAIL_HTTP_URL;
		delete process.env.AGENTMAIL_HTTP_BEARER_TOKEN;
		delete f.env.AGENTMAIL_HTTP_URL;
		delete f.env.AGENTMAIL_HTTP_BEARER_TOKEN;
		delete f.env.BOARD_URL;
		delete f.env.BOARD_TOKEN;
		const am = join(f.bin, "am");
		if (existsSync(am)) unlinkSync(am);
		f.env.PATH = `${f.bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`;
		Object.assign(process.env, f.env);
		delete process.env.AGENTMAIL_HTTP_URL;
		delete process.env.AGENTMAIL_HTTP_BEARER_TOKEN;
		const applied = await nativeProjectAdd.applyProjectAdd({
			repo: f.repo, session: "skillgrowth", workers: 1, profile: "codex", env: f.env,
			deps: { exec: { run: async (argv) => {
				const result = await run([...argv], { cwd: f.repo, env: f.env, deadline_s: fixtureDeadlineS(30) });
				return { code: result.rc ?? 1, out: decoder.decode(result.stdout), err: decoder.decode(result.stderr) };
			} } },
		});
		expect(applied.ok, JSON.stringify(applied)).toBe(true);
		if (!applied.ok) throw new Error(applied.code);
		expect(applied.result.agents).toHaveLength(2);
		const entry = JSON.parse(readFileSync(f.rosterPath, "utf8")).sessions.skillgrowth as { director: string; workers: string[] };
		expect([entry.director, ...entry.workers]).toEqual(applied.result.agents.map((seat) => seat.name));
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
		Object.assign(process.env, savedEnv);
		f.killDecoys();
		f.mail.server.stop(true);
	}
}, fixtureDeadlineS(300) * 1000);
