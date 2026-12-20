import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type kitSeatType from "../../extensions/kit-seat.ts";
import type { KitSeatContext, seatRecordPath as seatRecordPathType } from "../../extensions/kit-seat.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// plant-parent.sh selects the exact parent's extension while preserving its relative imports.
const { default: kitSeat, seatRecordPath }: { default: typeof kitSeatType; seatRecordPath: typeof seatRecordPathType } =
	await import(process.env.SEAT_JOB_MODULE ?? "../../extensions/kit-seat.ts");

test("a conveyor run is published in the originating seat's native job snapshot", async () => {
	const scratch = ownedTmp("seat-job-list");
	const commands = new Map<string, (args: string, ctx: KitSeatContext) => unknown>();
	const api = {
		on() {},
		registerCommand(name: string, command: { handler: (args: string, ctx: KitSeatContext) => unknown }) { commands.set(name, command.handler); },
	};
	const file = join(scratch.path, "session.jsonl");
	const pane = "991";
	const jobs: { id: string; label: string; intent: string; status: string }[] = [];
	const notices: string[] = [];
	const ctx = {
		cwd: scratch.path, mode: "tui", hasUI: true,
		sessionManager: { getSessionId: () => "test-session", getSessionFile: () => file },
		ui: { notify: (text: string) => notices.push(text) },
		startAsyncJob(label: string, _run: unknown, options: { intent: string }) {
			if (jobs.length > 0) throw new Error("async.maxJobs reached");
			const id = "seat-native-job";
			jobs.push({ id, label, intent: options.intent, status: "running" });
			return id;
		},
		getAsyncJobSnapshot: () => ({ running: jobs, completed: [] }),
	};
	try {
		await kitSeat(api, { home: scratch.path, stateDir: scratch.path, env: { TERN_PANE: pane } });
		const start = commands.get("conveyor");
		expect(start, "SEAT_JOB_COMMAND_MISSING: /conveyor is not registered").toBeDefined();
		if (start === undefined) return;
		await start("kit-seat-list", ctx);
		const record = JSON.parse(readFileSync(seatRecordPath(scratch.path, file, pane), "utf8"));
		expect(record.async_jobs.running).toEqual([{
			id: "seat-native-job", status: "running", label: "conveyor kit-seat-list", intent: "Run conveyor for kit-seat-list",
		}]);
		await start("kit-seat-extra", ctx);
		expect(notices.at(-1)).toContain("SEAT_JOB_LIMIT");
		expect(JSON.parse(readFileSync(seatRecordPath(scratch.path, file, pane), "utf8")).async_jobs).toEqual(record.async_jobs);
	} finally {
		scratch.cleanup();
	}
});
