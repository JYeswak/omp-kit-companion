// Affected-test source dependencies: src/cli.ts, src/service.ts
import { expect, test } from "bun:test";
import type * as Cli from "../../src/cli.ts";
import type * as Service from "../../src/service.ts";

// Planted replays select the exact prior consumer or producer, never the live service.
const cli = await import(process.env.SERVICE_CLI_MODULE ?? "../../src/cli.ts") as typeof Cli;
const { superviseScratchJob } = await import(process.env.SERVICE_SUPERVISOR_MODULE ?? "../../src/service.ts") as typeof Service;

const banner = { action: "BROWSER_INSPECT", path: "/fixture/home" };

test("REAPBROWSER1 drops the last banner when the worker returned a valid result", () => {
	expect(typeof cli.interruptedActionFor).toBe("function");
	expect(cli.interruptedActionFor("FAILED", banner, true)).toBeNull();
	expect(cli.interruptedActionFor("COMPLETE", banner, true)).toBeNull();
	for (const status of ["FAILED", "COMPLETE", "TIMEOUT", "CANCELLED"] as const) {
		expect(cli.interruptedActionFor(status, null, false)).toBeNull();
	}
});

test("REAPBROWSER1 keeps the action when the worker was cut or returned no valid result", () => {
	expect(typeof cli.interruptedActionFor).toBe("function");
	const action = { action: "INSPECT", path: "/fixture/scratch" };
	expect(cli.interruptedActionFor("TIMEOUT", action, false)).toEqual(action);
	expect(cli.interruptedActionFor("CANCELLED", action, false)).toEqual(action);
	expect(cli.interruptedActionFor("FAILED", banner, false)).toEqual(banner);
});

const job = "scratch-reaper";
const returned = { data: { job, stats: { failures: 1 } },
	errors: [{ code: "SCRATCH_APPLY_FAILED", message: "one failed action", remediation: "inspect entry" }] };

function worker(end: "overflow" | "signal" | "return") {
	// Same pipe delivers the frame and padding in order, even when read events
	// coalesce. Any retained prefix after the frame remains valid JSON.
	const finish = end === "overflow" ? 'process.stdout.write(" ".repeat(9 * 1024 * 1024), () => process.exit(1));'
		: end === "signal" ? 'process.kill(process.pid, "SIGKILL");' : "process.exit(1);";
	const source = `process.send(${JSON.stringify(banner)}, () => {
		process.stdout.write(${JSON.stringify(JSON.stringify(returned))}, () => { ${finish} });
	});`;
	return superviseScratchJob([process.execPath, "--no-env-file", "-e", source], process.env, 5_000);
}

for (const end of ["overflow", "signal"] as const) {
	test(`REAPBROWSER1 supervisor ${end} after a valid result frame still records the interruption`, async () => {
		const run = await worker(end);
		if (end === "overflow") expect(run.stderr).toContain("scratch-worker-output-budget-exhausted");
		expect(JSON.parse(run.stdout)).toEqual(returned);
		const verdict = cli.judgeScratchWorker(run, job);
		expect(verdict).toMatchObject({
			status: "FAILED", interruptedAction: banner,
			result: { code: 1, errors: [{ code: "SCRATCH_WORKER_FAILED" }] },
		});
		expect(verdict.result.data.stats).toBeUndefined();
	});
}

test("REAPBROWSER1 supervisor accepts an ordinary nonzero worker return", async () => {
	const run = await worker("return");
	expect(run.lastAction).toEqual(banner);
	expect(cli.judgeScratchWorker(run, job)).toMatchObject({
		status: "FAILED", interruptedAction: null,
		result: { code: 1, data: returned.data, errors: returned.errors },
	});
});
