/**
 * Serve candidate list drops ready beads assigned to another seat while keeping
 * beads assigned to a conveyor role from an earlier attempt.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

test("serve candidate list drops a ready bead assigned to another seat and keeps one assigned a conveyor role", async () => {
	const h = await makeHarness();
	const rows = [
		{ id: "kit-foreign", title: "kit-foreign", status: "open", assignee: "PeachLeopard" },
		{ id: "kit-conveyor", title: "kit-conveyor", status: "open", assignee: "conveyor-builder" },
		{ id: "kit-free", title: "kit-free", status: "open", assignee: null },
	];
	writeFileSync(join(h.dir, "br-ready.json"), JSON.stringify(rows));
	const out = await mod.listServeCandidates(h.env, h.repo, 10);
	expect(out.source).toBe("br ready");
	expect(out.ids).toEqual(["kit-conveyor", "kit-free"]);
});
