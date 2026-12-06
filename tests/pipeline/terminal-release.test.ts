/**
 * A BLOCKED/PARKED pipeline run must park its bead `blocked` with no assignee (NEWATTEMPT1), so `br ready` stops offering a
 * bead no route will run; CLOSED is unchanged, and a bead held by someone else is never touched.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

interface BeadRow { status: string; assignee: string | null }

/** Replace `br update` with a stateful shim (status, assignee, claim); everything else still goes through the harness br. */
function installStatefulBr(h: Harness): void {
	const real = join(h.bin, "br");
	renameSync(real, join(h.bin, "br.base"));
	writeFileSync(real, `#!/bin/sh
if [ "$1" != "update" ]; then exec "${join(h.bin, "br.base")}" "$@"; fi
echo "br $*" >> "${h.dir}/br.log"
bead="$2"; shift 2
exec python3 - "${h.dir}/br-$bead.json" "$@" <<'PYEOF'
import json, sys
path, args = sys.argv[1], sys.argv[2:]
d = json.load(open(path)); row = d[0]
actor = status = None; assignee = None; claim = False
i = 0
while i < len(args):
    a = args[i]
    if a == "--actor": actor = args[i + 1]; i += 2
    elif a == "--status": status = args[i + 1]; i += 2
    elif a == "--assignee": assignee = args[i + 1]; i += 2
    elif a == "--transition-comment": i += 2
    elif a == "--claim": claim = True; i += 1
    else: i += 1
if claim:
    cur = row.get("assignee")
    if cur and cur != actor:
        sys.stderr.write("ASSIGNED: held by %s\\n" % cur); sys.exit(4)
    row["assignee"] = actor; row["status"] = "in_progress"
if status is not None: row["status"] = status
if assignee is not None: row["assignee"] = assignee or None
json.dump(d, open(path, "w"))
PYEOF
`);
	chmodSync(real, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function beadOf(h: Harness, bead: string): BeadRow {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

test("BLOCKED after claim parks the bead blocked with no assignee, recorded in the ledger", async () => {
	const h = await makeHarness();
	installStatefulBr(h);
	h.mkBead("kit-rel1");
	const out = await runPipeline(h, "kit-rel1", { KIT_RESERVE_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reservation");
	expect(beadOf(h, "kit-rel1")).toEqual({ ...beadOf(h, "kit-rel1"), status: "blocked", assignee: null });
	expect(ledgerOf(h, "kit-rel1").events.some((line) => /released claim/.test(String(line)))).toBe(true);
	// The block comment lands before the claim is released.
	const log = h.calls("br");
	const commentAt = log.findIndex((line) => line.includes("comments add kit-rel1"));
	const releaseAt = log.findIndex((line) => line.includes("update kit-rel1") && line.includes("--status blocked"));
	expect(commentAt).toBeGreaterThanOrEqual(0);
	expect(releaseAt).toBeGreaterThan(commentAt);
}, fixtureDeadlineS(60) * 1000);

test("PARKED run is parked blocked too, and a plain rerun is refused naming --new-attempt", async () => {
	const h = await makeHarness();
	installStatefulBr(h);
	h.mkBead("kit-rel2");
	const parked = await runPipeline(h, "kit-rel2", { OMP_REFUSE: "1" });
	expect(parked.data["state"]).toBe("PARKED:provider-refusal");
	const row = beadOf(h, "kit-rel2");
	expect(row.status).toBe("blocked");
	expect(row.assignee).toBeNull();
	// A plain rerun does nothing and says which flag retries.
	const again = await runPipeline(h, "kit-rel2");
	expect(again.data["detail"]).toMatch(/already terminal/);
	expect(again.data["detail"]).toContain("--new-attempt");
	const claim = h.calls("br").filter((line) => line.includes("update kit-rel2") && line.includes("--claim"));
	expect(claim.length).toBe(1);
}, fixtureDeadlineS(60) * 1000);

test("CLOSED run keeps its assignee and is never reopened", async () => {
	const h = await makeHarness();
	installStatefulBr(h);
	h.mkBead("kit-rel3");
	const out = await runPipeline(h, "kit-rel3");
	expect(out.data["state"]).toBe("CLOSED");
	expect(beadOf(h, "kit-rel3").assignee).toBe("TestSeat-builder-kit-rel3");
	expect(h.calls("br").filter((line) => line.includes("update kit-rel3") && line.includes("--status open")).length).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("a bead held by someone else is never released by a blocked run", async () => {
	const h = await makeHarness();
	installStatefulBr(h);
	h.mkBead("kit-rel4", { assignee: "OtherSeat" });
	const out = await runPipeline(h, "kit-rel4");
	expect(String(out.data["state"])).toMatch(/^BLOCKED:admit/);
	expect(beadOf(h, "kit-rel4").assignee).toBe("OtherSeat");
	expect(h.calls("br").filter((line) => line.includes("update kit-rel4") && line.includes("--status open")).length).toBe(0);
}, fixtureDeadlineS(60) * 1000);
