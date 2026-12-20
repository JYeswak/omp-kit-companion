import { expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import type kitSeatType from "../../extensions/kit-seat.ts";
import { seatRecordPath, type KitSeatContext } from "../../extensions/kit-seat.ts";
import { incarnation, isDead, probeIncarnation, safePid } from "../../src/kitlib/proc.ts";
import { makeHarness, type Harness } from "../pipeline/harness.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { waitForFile } from "./heavy-fixtures.ts";

// plant-parent.sh selects the exact parent's extension while preserving its relative imports.
const { default: kitSeat }: { default: typeof kitSeatType } =
	await import(process.env.SEAT_JOB_MODULE ?? "../../extensions/kit-seat.ts");

test("cancelling a conveyor seat job kills its role tree and records CANCELLED:operator", async () => {
	const h = await makeHarness({ mode: "ovnfs" });
	const bead = "kit-seat-cancel";
	h.mkBead(bead);
	const rolePids = join(h.dir, "role.pids");
	const unrelatedPid = join(h.dir, "unrelated.pid");
	const role = join(h.bin, "omp");
	writeFileSync(role, `#!/bin/sh
sleep 60 &
printf '%s %s\\n' "$$" "$!" > role.tmp
mv role.tmp "$SEAT_JOB_ROLE_PIDS"
wait
`, { mode: 0o755 });
	const unrelatedScript = join(h.dir, "unrelated");
	writeFileSync(unrelatedScript, `#!/bin/sh
printf '%s\\n' "$$" > "$1"
exec sleep 60
`, { mode: 0o755 });

	type Job = (context: { signal: AbortSignal; reportProgress: (text: string) => void }) => Promise<string>;
	const jobs = new Map<string, { controller: AbortController; result: Promise<string> }>();
	const env = { ...h.env, GIT_CEILING_DIRECTORIES: h.dir, PIPELINE_OMP: role, SEAT_JOB_ROLE_PIDS: rolePids };
	const ctx = {
		cwd: h.repo, mode: "tui", agent: { kind: "main" },
		startAsyncJob(label: string, run: Job) {
			const controller = new AbortController();
			const result = run({ signal: controller.signal, reportProgress() {} });
			void result.catch(() => {});
			jobs.set(label, { controller, result });
			return label;
		},
		cancelAsyncJob(id: string) {
			const job = jobs.get(id);
			job?.controller.abort();
			return job !== undefined;
		},
	};
	const commands = new Map<string, (args: string, ctx: KitSeatContext) => unknown>();
	const api = {
		on() {},
		registerCommand(name: string, command: { handler: (args: string, ctx: KitSeatContext) => unknown }) {
			commands.set(name, command.handler);
		},
	};
	await kitSeat(api, { home: h.dir, stateDir: join(h.dir, "seat"), env });
	const start = commands.get("conveyor");
	expect(start, "SEAT_JOB_COMMAND_MISSING: /conveyor is not registered").toBeDefined();
	if (start === undefined) return;

	const decoy = runFixtureAsync([unrelatedScript, unrelatedPid], { cwd: h.dir, env, floor_s: 15 });
	try {
		await start(bead, ctx);
		const id = [...jobs.keys()][0] ?? "";
		const job = jobs.get(id);
		if (job === undefined) throw new Error("the conveyor never created a session job");
		await Promise.all([waitForFile(rolePids, 8000), waitForFile(unrelatedPid, 8000)]);
		const processes = await Promise.all(readFileSync(rolePids, "utf8").trim().split(" ").map(raw => incarnation(safePid(Number(raw)))));
		const unrelated = await incarnation(safePid(Number(readFileSync(unrelatedPid, "utf8"))));
		if (processes.length !== 2 || processes.some(proc => proc === null) || unrelated === null) throw new Error("expected live owned role, descendant and unrelated process");
		expect(ctx.cancelAsyncJob(id)).toBe(true);
		await job.result;
		const ledger = JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8"));
		expect(ledger).toMatchObject({ state: "CANCELLED:operator", activeRoles: [], reservation: { released: true } });
		for (const proc of processes) {
			if (proc === null) throw new Error("role process disappeared before cancellation");
			expect(isDead(await probeIncarnation(proc))).toBe(true);
		}
		expect(isDead(await probeIncarnation(unrelated))).toBe(false);
	} finally {
		for (const [, job] of jobs) job.controller.abort();
		await Promise.allSettled([...jobs.values()].map(job => job.result));
		if (existsSync(unrelatedPid)) process.kill(safePid(Number(readFileSync(unrelatedPid, "utf8"))), "SIGTERM");
		await decoy;
	}
}, fixtureDeadlineS(20) * 1000);

async function startVisibleJob(h: Harness, bead: string, env = h.env) {
	const pane = "992";
	const stateDir = join(h.dir, "seat");
	const sessionFile = join(h.dir, "session.jsonl");
	h.mkBead(bead);
	const controller = new AbortController();
	const submitted = Promise.withResolvers<string>();
	const start = Promise.withResolvers<(args: string, ctx: KitSeatContext) => unknown>();
	let jobId: string | undefined;
	const ctx = {
		cwd: h.repo, mode: "tui", sessionManager: { getSessionFile: () => sessionFile },
		startAsyncJob(_label: string, run: (context: { signal: AbortSignal; reportProgress: () => void }) => Promise<string>) {
			jobId = "early-job";
			const work = run({ signal: controller.signal, reportProgress() {} });
			void work.catch(() => {});
			submitted.resolve(work);
			return jobId;
		},
		getAsyncJobSnapshot: () => ({ running: jobId === undefined ? [] : [{ id: jobId }] }),
		cancelAsyncJob(id: string) {
			if (id !== jobId) return false;
			controller.abort();
			return true;
		},
	};
	let commandSeen = false;
	const api = {
		on() {},
		registerCommand(name: string, command: { handler: (args: string, ctx: KitSeatContext) => unknown }) {
			if (name !== "conveyor") return;
			commandSeen = true;
			start.resolve(command.handler);
		},
	};
	await kitSeat(api, { home: h.dir, stateDir, env: { ...env, GIT_CEILING_DIRECTORIES: h.dir, TERN_PANE: pane } });
	expect(commandSeen, "SEAT_JOB_COMMAND_MISSING: /conveyor is not registered").toBe(true);
	await (await start.promise)(bead, ctx);
	const seat = JSON.parse(readFileSync(seatRecordPath(stateDir, sessionFile, pane), "utf8"));
	expect(seat.async_jobs.running).toEqual([{ id: "early-job" }]);
	return {
		cancel: () => ctx.cancelAsyncJob(seat.async_jobs.running[0].id),
		result: submitted.promise,
		ledgerPath: join(h.resultDir, `${bead}.json`),
	};
}

test("cancelling a displayed conveyor job during admission writes a cancelled ledger without launching a role", async () => {
	const h = await makeHarness({ mode: "ovnfs" });
	const job = await startVisibleJob(h, "kit-seat-cancel-early");
	expect(existsSync(job.ledgerPath)).toBe(false);
	expect(job.cancel()).toBe(true);
	await expect(job.result).resolves.toContain("CANCELLED:operator");
	const ledger = JSON.parse(readFileSync(job.ledgerPath, "utf8"));
	expect(ledger).toMatchObject({
		state: "CANCELLED:operator", parent: h.parent, activeRoles: [], checkouts: [], reservation: { released: true },
	});
	expect(ledger.events[0]).toContain("before admission");
	expect(h.calls("omp")).toEqual([]);
}, fixtureDeadlineS(12) * 1000);

test.each([
	["before its create reply", "60", "0"],
	["past the ordinary pipeline deadline", "4", "10"],
])("cancelling after a checkout exists %s still removes it", async (_case, timeoutS, replyDelayS) => {
	const h = await makeHarness({ mode: "ovnfs" });
	const ready = join(h.dir, "checkout-ready");
	const sendReply = join(h.dir, "checkout-send-reply");
	const launcher = join(h.bin, "ovnfs");
	const original = join(h.bin, "ovnfs-fixture");
	renameSync(launcher, original);
	writeFileSync(launcher, `#!/bin/sh
if [ "$1" != new ]; then exec "$SEAT_JOB_OVNFS" "$@"; fi
checkout=$("$SEAT_JOB_OVNFS" "$@") || exit $?
printf '%s\\n' "$checkout" > "$SEAT_JOB_READY.tmp"
mv "$SEAT_JOB_READY.tmp" "$SEAT_JOB_READY"
while [ ! -f "$SEAT_JOB_SEND_REPLY" ]; do sleep 0.05; done
if [ "$SEAT_JOB_REPLY_DELAY_S" != 0 ]; then sleep "$SEAT_JOB_REPLY_DELAY_S"; fi
printf '%s\\n' "$checkout"
`, { mode: 0o755 });
	const job = await startVisibleJob(h, "kit-seat-cancel-create", {
		...h.env, PIPELINE_TIMEOUT_S: timeoutS, SEAT_JOB_OVNFS: original, SEAT_JOB_READY: ready,
		SEAT_JOB_SEND_REPLY: sendReply, SEAT_JOB_REPLY_DELAY_S: replyDelayS,
	});
	try {
		await waitForFile(ready, 8000);
		const checkout = readFileSync(ready, "utf8").trim();
		expect(existsSync(checkout)).toBe(true);
		expect(job.cancel()).toBe(true);
		// Drain abort microtasks before letting the external process deliver its already-created checkout.
		await yieldTurn();
		writeFileSync(sendReply, "");
		await expect(job.result).resolves.toContain("CANCELLED:operator");
		const ledger = JSON.parse(readFileSync(job.ledgerPath, "utf8"));
		expect(ledger).toMatchObject({ state: "CANCELLED:operator", activeRoles: [], reservation: { released: true } });
		expect(existsSync(checkout)).toBe(false);
		expect(h.calls("omp")).toEqual([]);
	} finally {
		writeFileSync(sendReply, "");
		job.cancel();
		await job.result.catch(() => {});
	}
}, fixtureDeadlineS(24) * 1000);
