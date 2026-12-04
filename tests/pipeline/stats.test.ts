/** Stats over committed fixture ledgers: the box [c] command path. */
import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { pipelineCommand } from "../../src/bead-pipeline.ts";
import type { ParsedCommand } from "../../src/cli.ts";

test("pipeline stats --result-root fixtures --json reports per-model rows", async () => {
	const request = {
		command: { name: "pipeline", description: "", usage: "", example: "", flags: [], subcommands: [], runnable: true },
		flags: new Map([["--result-root", resolve(import.meta.dir, "fixtures")]]),
		argument: "stats",
		json: true,
		robot: false,
	} as unknown as ParsedCommand;
	const out = await pipelineCommand(request);
	expect(out.code).toBe(0);
	const data = out.data as { overall: string; rows: { model: string; role: string; attempted: number; verifiedCloseRate: number | null }[]; text: string };
	expect(data.overall).toBe("OK");
	expect(data.rows.length).toBeGreaterThan(0);
	const closed = data.rows.find((row) => row.model === "test-prov/a" && row.role === "builder");
	expect(closed?.attempted).toBe(1);
	expect(closed?.verifiedCloseRate).toBe(1);
	expect(data.text).toMatch(/test-prov\/a builder/);
});
