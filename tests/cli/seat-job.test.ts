import { expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

async function startVisibleJob(h: Harness, bead: string, env = h.env, install = kitSeat) {
	const pane = "992";
	const stateDir = join(h.dir, "seat");
	const sessionFile = join(h.dir, "session.jsonl");
	h.mkBead(bead);
	const controller = new AbortController();
	const submitted = Promise.withResolvers<string>();
	void submitted.promise.catch(() => {}); // The test attaches its verdict after observing the seat or daemon.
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
	await install(api, { home: h.dir, stateDir, env: { ...env, GIT_CEILING_DIRECTORIES: h.dir, TERN_PANE: pane } });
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

async function fixtureWithTwoSecondCreateCap(h: Harness): Promise<typeof kitSeatType> {
	// The exact-parent replay must load the parent, not a mutated bundle of the candidate.
	if (process.env.SEAT_JOB_MODULE !== undefined) return kitSeat;
	const bundle = await Bun.build({
		entrypoints: [resolve(import.meta.dir, "../../extensions/kit-seat.ts")],
		target: "bun",
		plugins: [{
			name: "accelerate-seat-checkout-deadline",
			setup(build) {
				build.onLoad({ filter: /[/]src[/]seat-job\.ts$/ }, ({ path }) => {
					const source = readFileSync(path, "utf8");
					const contents = source.replace("const CHECKOUT_CREATE_DEADLINE_S = 120;", "const CHECKOUT_CREATE_DEADLINE_S = 2;");
					if (contents === source) throw new Error("fixture could not accelerate the native create deadline");
					return { contents, loader: "ts" };
				});
			},
		}],
	});
	const output = bundle.outputs[0];
	if (!bundle.success || output === undefined) throw new Error("failed to bundle accelerated checkout deadline fixture");
	const file = join(h.dir, "accelerated-seat.ts");
	await Bun.write(file, output);
	// Only this bundled fixture has the shortened cap; the shipped module is unchanged.
	const loaded: { default: typeof kitSeatType } = await import(file);
	return loaded.default;
}

test.each([
	["cancel removes a checkout created before its reply", "60", "0", false, false],
	["cancel removes a checkout created past the ordinary pipeline deadline", "4", "10", false, false],
	["cancel reconciles and removes a checkout past the hard checkout create deadline", "60", "6", true, false],
	["cancel retains custody if the timed-out checkout disposition is unknown", "60", "6", true, true],
] as const)("%s", async (_case, timeoutS, replyDelayS, shortCap, hideCheckout) => {
	const h = await makeHarness({ mode: "ovnfs" });
	const ready = join(h.dir, "checkout-ready");
	const sendReply = join(h.dir, "checkout-send-reply");
	const reveal = join(h.dir, "checkout-reveal");
	const launcher = join(h.bin, "ovnfs");
	const original = join(h.bin, "ovnfs-fixture");
	const prepared = shortCap ? join(h.dir, "prepared-checkout") : "";
	if (shortCap) {
		// Prepare the backing tree before timing the daemon's create/reply boundary, not a fixture Git clone.
		const copied = await runFixtureAsync(["git", "clone", "--quiet", h.repo, prepared], { cwd: h.repo, env: h.env });
		expect(copied.rc, new TextDecoder().decode(copied.stderr)).toBe(0);
	}
	renameSync(launcher, original);
	writeFileSync(launcher, `#!/bin/sh
checkout="$SEAT_JOB_CHECKOUT_ROOT/$2"
if [ -d "$checkout" ]; then
	case "$1" in
		ls)
				if [ "$SEAT_JOB_HIDE_CHECKOUT" = 1 ] && [ ! -f "$SEAT_JOB_REVEAL" ]; then exit 2; fi
			exec python3 -c 'import json,sys; print(json.dumps({"checkouts":[{"name":sys.argv[1],"id":"instance-"+sys.argv[1],"path":sys.argv[2],"source":sys.argv[3],"touched":"2020-01-01T00:00:00Z"}]}))' "$2" "$checkout" "$PWD";;
		rm) if [ "$SEAT_JOB_REQUIRE_ID" = 1 ] && { [ "\${3-}" != --if-id ] || [ "\${4-}" != "instance-$2" ]; }; then exit 9; fi;;
	esac
fi
if [ "$1" != new ]; then exec "$SEAT_JOB_OVNFS" "$@"; fi
if [ -n "$SEAT_JOB_PREPARED_CHECKOUT" ]; then
	[ "$2" = --name ] || exit 2
	checkout="$SEAT_JOB_CHECKOUT_ROOT/$3"
	mv "$SEAT_JOB_PREPARED_CHECKOUT" "$checkout" || exit 2
	git -C "$checkout" rev-parse --verify HEAD > "$checkout/.git/kit-fixture-base" || exit 2
else
	checkout=$("$SEAT_JOB_OVNFS" "$@") || exit $?
fi
printf '%s\\n' "$checkout" > "$SEAT_JOB_READY.tmp"
mv "$SEAT_JOB_READY.tmp" "$SEAT_JOB_READY"
while [ ! -f "$SEAT_JOB_SEND_REPLY" ]; do sleep 0.05; done
if [ "$SEAT_JOB_REPLY_DELAY_S" != 0 ]; then sleep "$SEAT_JOB_REPLY_DELAY_S"; fi
printf '%s\\n' "$checkout"
`, { mode: 0o755 });
	const bead = "kit-seat-cancel-create";
	const env = {
		...h.env, PIPELINE_TIMEOUT_S: timeoutS, SEAT_JOB_OVNFS: original, SEAT_JOB_READY: ready,
		SEAT_JOB_SEND_REPLY: sendReply, SEAT_JOB_REPLY_DELAY_S: replyDelayS, SEAT_JOB_REQUIRE_ID: "1",
		SEAT_JOB_HIDE_CHECKOUT: hideCheckout ? "1" : "0", SEAT_JOB_REVEAL: reveal,
		SEAT_JOB_CHECKOUT_ROOT: join(h.dir, "ovnfs"), SEAT_JOB_PREPARED_CHECKOUT: prepared,
	};
	const job = await startVisibleJob(h, bead, env, shortCap ? await fixtureWithTwoSecondCreateCap(h) : kitSeat);
	try {
		await waitForFile(ready, 8000);
		const checkout = readFileSync(ready, "utf8").trim();
		expect(existsSync(checkout)).toBe(true);
		expect(job.cancel()).toBe(true);
		// Drain abort microtasks before letting the external process deliver its already-created checkout.
		await yieldTurn();
		writeFileSync(sendReply, "");
		if (hideCheckout) {
			await expect(job.result).rejects.toThrow("SEAT_CHECKOUT_CREATE_UNCONFIRMED");
			const ledger = JSON.parse(readFileSync(job.ledgerPath, "utf8"));
			expect(ledger).toMatchObject({ state: "ADMITTED", reservation: { released: false } });
			const pending = JSON.parse(readFileSync(`${job.ledgerPath}.cancel`, "utf8"));
			expect(pending).toMatchObject({ killed: true, attempt: ledger.attempt });
			const flags = {
				"--bead": bead, "--reason": "finish seat cancellation", "--repo": h.repo, "--roles-gone": true as const,
			};
			const blocked = await h.run("cancel", flags, env);
			expect(blocked).toMatchObject({ code: 2, data: { overall: "INCOMPLETE" } });
			expect(JSON.parse(readFileSync(job.ledgerPath, "utf8")).reservation.released).toBe(false);
			expect(existsSync(`${job.ledgerPath}.cancel`)).toBe(true);
			expect(existsSync(checkout)).toBe(true);
			writeFileSync(reveal, "");
			const retried = await h.run("cancel", flags, env);
			expect(retried).toMatchObject({ code: 0, data: { state: "CANCELLED:operator" } });
			expect(JSON.parse(readFileSync(job.ledgerPath, "utf8")).reservation.released).toBe(true);
			expect(existsSync(`${job.ledgerPath}.cancel`)).toBe(false);
			expect(existsSync(checkout)).toBe(false);
			expect(h.calls("omp")).toEqual([]);
			return;
		}
		const result = await job.result;
		expect(result).toContain("CANCELLED:operator");
		expect(result).not.toContain("cleanup incomplete");
		const ledger = JSON.parse(readFileSync(job.ledgerPath, "utf8"));
		expect(ledger).toMatchObject({ state: "CANCELLED:operator", activeRoles: [], reservation: { released: true } });
		expect(ledger.events.some((event: string) => event.includes(checkout))).toBe(true);
		expect(existsSync(checkout)).toBe(false);
		expect(h.calls("omp")).toEqual([]);
	} finally {
		writeFileSync(sendReply, "");
		job.cancel();
		await job.result.catch(() => {});
	}
}, fixtureDeadlineS(24) * 1000);
