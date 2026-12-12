// Affected-test source dependencies: src/cli.ts, src/service.ts
import { expect, test } from "bun:test";
import type * as Cli from "../../src/cli.ts";

// The planted replay selects the exact parent CLI at runtime.
const cli = await import(process.env.SERVICE_CLI_MODULE ?? "../../src/cli.ts") as typeof Cli;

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
