import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as ProjectAddModule from "../../src/project-add.ts";
import { runFixture } from "./fixture-process.ts";
import { assistantEntry, decoder, fakeCtlRun, fixture } from "./project-add.helpers.ts";

// The planted witness imports the parent module without replacing candidate files.
const { applyProjectAdd } = (await import(process.env.PROJECT_ADD_MODULE ?? "../../src/project-add.ts")) as typeof ProjectAddModule;
const objective = "Verify the release – including the worker handoff";

async function addProject(liveEndpoint: boolean) {
	const f = await fixture();
	const attempts: { block: string; payload: string; at: number }[] = [];
	const pending = new Map<string, string>();
	const receiptPath = (id: string) => join(f.stateRoot, `project-add-goal-${id}.json`);
	writeFileSync(f.rosterPath, JSON.stringify({ sessions: { skillgrowth: { director: "TurquoisePuma", workers: ["FoggyValley"] } } }));
	const journal = (block: string) => {
		const payload = pending.get(block)!;
		const now = Date.now();
		const entry = block === f.directorBlock
			? { type: "mode_change", mode: "goal", data: { goal: { id: "release-goal", objective: payload.slice("/goal set ".length), status: "active", createdAt: now, updatedAt: now } } }
			: { type: "message", message: { role: "user", content: [{ type: "text", text: payload }] } };
		writeFileSync(f.sessionFile(block),
			JSON.stringify({ type: "session", version: 3, id: `s1-${block}`, cwd: f.repo }) + "\n"
			+ assistantEntry("m1", null)
			+ JSON.stringify({ ...entry, id: "consumed", parentId: "m1", timestamp: new Date(now).toISOString() }) + "\n");
	};
	try {
		const result = await applyProjectAdd({
			repo: f.repo, session: "skillgrowth", workers: 1, profile: "codex", goal: objective, env: f.env,
			deps: {
				exec: { async run(argv) {
					const reply = runFixture([...argv], { cwd: f.repo, env: f.env, label: "native project add" });
					return { code: reply.rc ?? 1, out: decoder.decode(reply.stdout), err: decoder.decode(reply.stderr) };
				} },
				io: {
					run(argv) {
						if (argv[1] !== "ctl" || argv[2] !== "carly") throw new Error(`unexpected Tern route ${argv.slice(1, 4).join(" ")}`);
						if (argv[3] === "lua") expect(argv[4]).toContain("cx.agents:ask");
						if (!liveEndpoint) return argv[3] === "ok"
							? { code: 1, out: JSON.stringify({ ok: false, error: "pane runs no agent" }) }
							: { code: 0, out: JSON.stringify({ ok: true }) };
						const reply = fakeCtlRun({ argv, pending, attempts, at: 0, workerBlock: f.workerBlock, journal });
						if (pending.has(f.directorBlock) && !existsSync(f.sessionFile(f.directorBlock))) journal(f.directorBlock);
						return reply;
					},
					readSessionFile: (path) => existsSync(path) ? readFileSync(path, "utf8") : null,
					async wait() {},
				},
				async observe(seat) {
					const path = f.sessionFile(seat.pane.slice("tern:".length));
					return { sessionFile: existsSync(path) ? path : null };
				},
				async wait() {},
			},
		});
		const id = result.ok ? result.result.receiptId : result.receiptId;
		const armed = id !== undefined && existsSync(receiptPath(id)) ? JSON.parse(readFileSync(receiptPath(id), "utf8")) : null;
		return { result, armed, attempts, f };
	} finally {
		f.killDecoys();
		f.mail.server.stop(true);
	}
}

test("project add records the exact goal armed through the live Tern endpoint", async () => {
	const { result, armed, attempts, f } = await addProject(true);
	expect(result.ok, JSON.stringify(result)).toBe(true);
	if (!result.ok) return;
	expect(armed).toMatchObject({
		schema_version: 1, kind: "project-add-goal", status: "ARMED", transport: "tern-ctl",
		receiptId: result.result.receiptId, pane: `tern:${f.directorBlock}`, goalId: "release-goal", objective,
		sessionFile: f.sessionFile(f.directorBlock),
	});
	expect(attempts.filter(({ block }) => block === f.directorBlock)).toHaveLength(1);
});

test("project add fails closed without a live Tern agent endpoint and issues no armed receipt", async () => {
	const { result, armed, attempts } = await addProject(false);
	expect(result).toMatchObject({ ok: false, code: "PROJECT_GOAL_UNPROVEN", detail: expect.stringContaining("pane runs no agent") });
	expect(armed).toBeNull();
	expect(attempts).toEqual([]);
});
