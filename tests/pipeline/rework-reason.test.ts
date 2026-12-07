/**
 * A reviewer REWORK reaches the rework builder: its packet carries "REWORK
 * REQUIRED" and the reviewer's findings, or a fixed fallback naming the
 * reviewer's result file when the REWORK carried none. Without it the rework
 * builder sees its own commit, keeps it, and every reviewed rework ends
 * rework-exhausted.
 *
 * The module under test is loaded through PIPELINE_MODULE (harness.ts) so the
 * planted box can point this same test at the parent commit's
 * src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness } from "./harness.ts";

const FINDING = "P1 src/x.ts:12: cancel failure is silent";

async function reworkRun(bead: string, extraEnv: Record<string, string>): Promise<{ state: unknown; packets: { output: { resultFile: string }; gateContract: string }[]; reviewerFile: string }> {
	const h = await makeHarness();
	h.mkBead(bead);
	const log = join(h.dir, "builder-packets.jsonl");
	const out = await h.run("run", { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" }, { OMP_REVIEWER_VERDICTS: "REWORK,APPROVE", OMP_BUILDER_PACKET_LOG: log, ...extraEnv });
	const packets = readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { output: { resultFile: string }; gateContract: string });
	return { state: out.data["state"], packets, reviewerFile: join(h.resultDir, `${bead}.reviewer.result.json`) };
}

test("a reviewer REWORK with findings gives the rework builder those findings", async () => {
	const run = await reworkRun("kit-rwk1", { OMP_REVIEWER_FINDINGS: JSON.stringify([FINDING]) });
	expect(run.state).toBe("CLOSED");
	expect(run.packets.length).toBe(2);
	expect(run.packets[0]?.gateContract).not.toContain("REWORK REQUIRED");
	expect(run.packets[1]?.gateContract).toContain("REWORK REQUIRED");
	expect(run.packets[1]?.gateContract).toContain(FINDING);
}, fixtureDeadlineS(120) * 1000);

test("a reviewer REWORK without findings gives the rework builder a fallback naming the reviewer result file", async () => {
	const run = await reworkRun("kit-rwk2", {});
	expect(run.state).toBe("CLOSED");
	expect(run.packets.length).toBe(2);
	const second = run.packets[1]?.gateContract ?? "";
	expect(second).toContain("REWORK REQUIRED");
	expect(second).toContain("the reviewer asked for rework without findings; read ");
	expect(second).toContain(run.reviewerFile);
}, fixtureDeadlineS(120) * 1000);
