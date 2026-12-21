import { expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { seatRecordPath, seatStateDir } from "../../extensions/kit-seat.ts";
import type * as ProjectAddModule from "../../src/project-add.ts";
import { paneLockPath } from "../../src/send.ts";
import { readSessionTail } from "../../src/session-journal.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { ROOT, assistantEntry, decoder, dispatchedPayloads, fakeCtlRun, fixture } from "./project-add.helpers.ts";

// The planted witness imports the parent module without replacing candidate files.
const { applyProjectAdd } = (await import(process.env.PROJECT_ADD_MODULE ?? "../../src/project-add.ts")) as typeof ProjectAddModule;
const objective = "Verify the release – including the worker handoff";

async function addProject(liveEndpoint: boolean, replaceAfterProofRead = false) {
	const f = await fixture();
	const directorJournal = f.sessionFile(f.directorBlock);
	let originalIdentity: string | null = null;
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
					readSessionFile: (path) => (!replaceAfterProofRead || path !== directorJournal) && existsSync(path) ? readFileSync(path, "utf8") : null,
					readSessionTail(path) {
						const snapshot = readSessionTail(path);
						if (replaceAfterProofRead && path === directorJournal && snapshot !== null && originalIdentity === null) {
							originalIdentity = snapshot.identity;
							renameSync(path, `${path}.original`);
							writeFileSync(path, snapshot.tail.toString("utf8")
								.replace(`s1-${f.directorBlock}`, `s2-${f.directorBlock}`)
								.replace("release-goal", "foreign-goal").replace(objective, "A different objective"));
						}
						return snapshot;
					},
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
		return { result, armed, attempts, f, originalIdentity };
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

test("the armed receipt binds to the proven goal, not a replacement journal at the same offset", async () => {
	const { result, armed, f, originalIdentity } = await addProject(true, true);
	expect(result.ok, JSON.stringify(result)).toBe(true);
	expect(originalIdentity).not.toBeNull();
	const replacement = readSessionTail(f.sessionFile(f.directorBlock));
	expect(replacement?.identity).not.toBe(originalIdentity);
	expect(replacement?.tail.toString("utf8")).toContain('"id":"foreign-goal"');
	expect(armed).toMatchObject({
		goalId: "release-goal", objective, journalSessionId: `s1-${f.directorBlock}`, journalIdentity: originalIdentity,
	});
});

test("project add fails closed without a live Tern agent endpoint and issues no armed receipt", async () => {
	const { result, armed, attempts } = await addProject(false);
	expect(result).toMatchObject({ ok: false, code: "PROJECT_GOAL_UNPROVEN", detail: expect.stringContaining("pane runs no agent") });
	expect(armed).toBeNull();
	expect(attempts).toEqual([]);
});

test.each(["late-proof", "dead-holder", "new-incarnation"])("goal set reuses native recovery: %s", async (scenario) => {
	const f = await fixture();
	try {
		const pane = `tern:${f.directorBlock}`;
		const journal = f.sessionFile(f.directorBlock);
		writeFileSync(f.fleetWatchPath, JSON.stringify({ sessions: [{
			session: "skillgrowth", repo: f.repo, coordinatorSession: "skillgrowth", coordinatorPane: pane, workerPanes: [],
		}] }));
		const journalOf = (id: string) => JSON.stringify({ type: "session", version: 3, id, cwd: f.repo }) + "\n" + assistantEntry("m1", null);
		writeFileSync(journal, journalOf(`s1-${f.directorBlock}`));
		const modulePath = process.env.PROJECT_ADD_MODULE ?? join(ROOT, "src", "project-add.ts");
		const entry = `
const { applyProjectGoal } = await import(process.argv[1]);
const { defaultTernIo } = await import(process.argv[3]);
const tty = defaultTernIo();
const io = {
	...tty,
	run(argv, env) {
		if (argv[0] !== "/bin/ps" || argv[3] !== process.env.FAKE_PID_5) return tty.run(argv, env);
		// Keep the live decoy's start time and argv; the host can hide another process's environment.
		const result = tty.run(argv.toSpliced(1, 1), env);
		return result.code === 0 ? { ...result, out: result.out.trimEnd() + " AGENT_NAME=TurquoisePuma\\n" } : result;
	},
};
const result = await applyProjectGoal({
	session: "skillgrowth", set: process.argv[2], env: process.env,
	pollMs: 1, deadlineMs: 2, deps: { io, wait: async () => {} },
});
console.log(JSON.stringify(result));
`;
		const set = async (goal: string) => {
			const run = await runFixtureAsync([process.execPath, "-e", entry, modulePath, goal, join(ROOT, "src", "plane-tern.ts")],
				{ cwd: ROOT, env: f.env, label: "set project goal" });
			expect(run.rc, decoder.decode(run.stderr)).toBe(0);
			return JSON.parse(decoder.decode(run.stdout));
		};
		const next = "Verify the next release";
		if (scenario === "dead-holder") {
			const lock = paneLockPath(f.stateRoot, "skillgrowth", pane);
			mkdirSync(dirname(lock), { recursive: true });
			writeFileSync(lock, "2147483647\n");
			expect(await set(next)).toMatchObject({ ok: true, result: { status: "APPLIED" } });
			expect(dispatchedPayloads(f)).toEqual([`/goal set ${next}`]);
			expect(existsSync(lock)).toBe(false);
			return;
		}
		f.env.PROJECTGOAL_NO_SET = "1";
		expect(await set(objective)).toMatchObject({ ok: false, code: "PROJECT_GOAL_UNPROVEN" });
		expect(dispatchedPayloads(f)).toEqual([`/goal set ${objective}`]);
		if (scenario === "late-proof") {
			appendFileSync(journal, JSON.stringify({
				type: "mode_change", id: "late-entry", parentId: "m1", mode: "goal",
				data: { goal: { id: "late-goal", objective, status: "active" } },
			}) + "\n");
		} else {
			const current = seatRecordPath(seatStateDir(f.home), journal, f.directorBlock);
			const record = JSON.parse(readFileSync(current, "utf8"));
			const sessionId = `s2-${f.directorBlock}`;
			renameSync(journal, `${journal}.old`);
			writeFileSync(journal, journalOf(sessionId));
			// The original fixture keeps publishing its first seat record. Bind
			// the replacement journal to a new record in its own state dir.
			f.env.KIT_SEAT_STATE_DIR = join(f.dir, "replacement-seat");
			const replacement = seatRecordPath(f.env.KIT_SEAT_STATE_DIR, journal, f.directorBlock);
			mkdirSync(dirname(replacement), { recursive: true });
			writeFileSync(replacement, JSON.stringify({ ...record, session_id: sessionId }));
		}
		delete f.env.PROJECTGOAL_NO_SET;
		expect(await set(next)).toMatchObject({ ok: true, result: { status: "APPLIED", previousGoal: scenario === "late-proof" ? objective : null } });
		expect(dispatchedPayloads(f)).toEqual([`/goal set ${objective}`, `/goal set ${next}`]);
		const ledger = readFileSync(join(dirname(f.stateRoot), "tern-pending", "ledger.jsonl"), "utf8");
		expect(ledger).toContain(scenario === "late-proof" ? "CONSUMED_LATER" : "INCARNATION_GONE");
	} finally {
		f.killDecoys();
		f.mail.server.stop(true);
	}
}, fixtureDeadlineS(15) * 1000);
