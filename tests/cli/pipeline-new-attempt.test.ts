/**
 * NEWATTEMPT1: a BLOCKED/PARKED conveyor run parks its bead `blocked` (out of `br ready`), and `pipeline run --new-attempt` is the
 * one command that retries it: the terminal ledger is archived as <bead>.attempt<N>.json, the builder checkout's head is saved
 * as refs/omp-kit/pipeline/<bead>/attempt<N> and the checkout removed, the bead goes blocked -> open, and attempt N+1 runs.
 * Without the flag a rerun is refused and names the flag. The harness's br stub enforces the strict tracker policy
 * (tests/fixtures/pipeline/br-policy.json). The module is runtime-selected (PIPELINE_MODULE, see tests/pipeline/harness.ts): a
 * planted box points it at the parent commit's bead-pipeline.ts, which leaves the bead open and refuses every rerun.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run } from "../../src/kitlib/run.ts";
import { makeHarness } from "../pipeline/harness.ts";
import type { Harness } from "../pipeline/harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const FLAGS = (h: Harness, bead: string, extra: Record<string, string | true> = {}): Record<string, string | true> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
	...extra,
});

interface BeadRow {
	status: string;
	assignee: string | null;
}

const beadOf = (h: Harness, bead: string): BeadRow => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;
const ledgerAt = (h: Harness, name: string): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, name), "utf8")) as PipelineLedger;
const brUpdates = (h: Harness, bead: string): string[] => h.calls("br").filter((line) => line.includes(`update ${bead} `));

async function gitIn(h: Harness, cwd: string, ...args: string[]): Promise<string> {
	const done = await run(["git", ...args], { cwd, env: { ...h.env }, deadline_s: fixtureDeadlineS(30) });
	return `${new TextDecoder().decode(done.stdout).trim()}${done.rc === 0 ? "" : ` (rc ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).trim()})`}`;
}

test("a BLOCKED run leaves its bead blocked, a plain rerun names --new-attempt, and --new-attempt archives and reaches CLOSED on attempt 2", async () => {
	const h = await makeHarness();
	h.mkBead("kit-na1");
	const blocked = await h.run("run", FLAGS(h, "kit-na1"), { GATE_REPORT_RC: "1" });
	expect(blocked.data["state"]).toBe("BLOCKED:reviewer-gate");
	expect(beadOf(h, "kit-na1")).toEqual({ ...beadOf(h, "kit-na1"), status: "blocked", assignee: null });

	// A plain rerun runs nothing and says how to retry.
	const refused = await h.run("run", FLAGS(h, "kit-na1"));
	expect(refused.data["state"]).toBe("BLOCKED:reviewer-gate");
	expect(String(refused.data["detail"])).toContain("--new-attempt");
	expect(beadOf(h, "kit-na1").status).toBe("blocked");

	const second = await h.run("run", FLAGS(h, "kit-na1", { "--new-attempt": true }));
	expect(second.data["state"]).toBe("CLOSED");

	// The dead attempt is archived whole; the live ledger is attempt 2.
	const archived = ledgerAt(h, "kit-na1.attempt1.json");
	expect(archived.state).toBe("BLOCKED:reviewer-gate");
	expect(archived.attempt).toBe(1);
	expect(ledgerAt(h, "kit-na1.json").attempt).toBe(2);
	// blocked -> open happened before admission claimed the bead again.
	const updates = brUpdates(h, "kit-na1");
	const reopenAt = updates.findIndex((line) => line.includes("--status open"));
	const claimAt = updates.findIndex((line, at) => at > reopenAt && line.includes("--claim"));
	expect(reopenAt).toBeGreaterThanOrEqual(0);
	expect(claimAt).toBeGreaterThan(reopenAt);
}, fixtureDeadlineS(240) * 1000);

test("--new-attempt saves a kept builder checkout's head as a ref, removes the checkout, then reruns", async () => {
	const h = await makeHarness();
	h.mkBead("kit-na2");
	// The first run's checkout removal is refused, so its builder checkout is kept, as when a kill or a refusal leaves one behind.
	const ovnfs = join(h.bin, "ovnfs");
	renameSync(ovnfs, join(h.bin, "ovnfs.base"));
	writeFileSync(ovnfs, `#!/bin/sh
if [ "$1" = "rm" ] && [ -f "${h.dir}/keep-checkouts" ]; then echo "refused" >&2; exit 1; fi
exec "${join(h.bin, "ovnfs.base")}" "$@"
`);
	chmodSync(ovnfs, 0o755);
	writeFileSync(join(h.dir, "keep-checkouts"), "");
	const blocked = await h.run("run", FLAGS(h, "kit-na2"), { GATE_REPORT_RC: "1" });
	expect(blocked.data["state"]).toBe("BLOCKED:reviewer-gate");
	const first = ledgerAt(h, "kit-na2.json");
	const candidate = first.shas.candidate ?? "";
	const kept = first.checkouts.find((entry) => entry.role === "builder");
	expect(candidate).not.toBe("");
	expect(kept === undefined ? false : existsSync(kept.path)).toBe(true);

	rmSync(join(h.dir, "keep-checkouts"));
	const second = await h.run("run", FLAGS(h, "kit-na2", { "--new-attempt": true }));
	expect(second.data["state"]).toBe("CLOSED");

	// The attempt's commit survives under the ref; the checkout is gone.
	expect(await gitIn(h, h.repo, "rev-parse", "refs/omp-kit/pipeline/kit-na2/attempt1")).toBe(candidate);
	expect(kept === undefined ? true : existsSync(kept.path)).toBe(false);
	expect(ledgerAt(h, "kit-na2.attempt1.json").events.some((line) => line.includes("refs/omp-kit/pipeline/kit-na2/attempt1"))).toBe(true);
}, fixtureDeadlineS(240) * 1000);

test("--new-attempt refuses, changing nothing, when someone else holds the bead or the ledger is CLOSED", async () => {
	const h = await makeHarness();
	h.mkBead("kit-na3");
	const blocked = await h.run("run", FLAGS(h, "kit-na3"), { GATE_REPORT_RC: "1" });
	expect(blocked.data["state"]).toBe("BLOCKED:reviewer-gate");
	// Another seat took the blocked bead and is working it.
	const taken = JSON.parse(readFileSync(h.beadFile("kit-na3"), "utf8")) as BeadRow[];
	taken[0] = { ...(taken[0] as BeadRow), status: "in_progress", assignee: "OtherSeat" };
	writeFileSync(h.beadFile("kit-na3"), JSON.stringify(taken));
	const before = readFileSync(join(h.resultDir, "kit-na3.json"), "utf8");
	const updatesBefore = brUpdates(h, "kit-na3").length;

	const refused = await h.run("run", FLAGS(h, "kit-na3", { "--new-attempt": true }));
	expect(refused.code).toBe(2);
	expect(refused.data["overall"]).toBe("REFUSED");
	expect(existsSync(join(h.resultDir, "kit-na3.attempt1.json"))).toBe(false);
	expect(readFileSync(join(h.resultDir, "kit-na3.json"), "utf8")).toBe(before);
	expect(brUpdates(h, "kit-na3").length).toBe(updatesBefore);
	expect(beadOf(h, "kit-na3")).toEqual({ ...beadOf(h, "kit-na3"), status: "in_progress", assignee: "OtherSeat" });

	// A CLOSED ledger has nothing to retry.
	h.mkBead("kit-na4");
	const closed = await h.run("run", FLAGS(h, "kit-na4"));
	expect(closed.data["state"]).toBe("CLOSED");
	const again = await h.run("run", FLAGS(h, "kit-na4", { "--new-attempt": true }));
	expect(again.code).toBe(2);
	expect(existsSync(join(h.resultDir, "kit-na4.attempt1.json"))).toBe(false);
	expect(ledgerAt(h, "kit-na4.json").state).toBe("CLOSED");
}, fixtureDeadlineS(240) * 1000);
