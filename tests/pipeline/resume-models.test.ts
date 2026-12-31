/**
 * RESUMEMODEL1 (ompkit-75qvk): a `pipeline resume` that names a role model moves
 * every still-PENDING role onto it; a role that already ran keeps its recorded
 * model. A resume with no model flag keeps every recorded model.
 *
 * The module under test is loaded through BEAD_PIPELINE_MODULE, so the planted
 * box points this same file at the parent commit's src/bead-pipeline.ts, where a
 * resume ignores model flags and pending roles keep the recorded models.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import type * as PipelineModule from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

// Runtime-selected on purpose (repo convention): the planted box sets
// BEAD_PIPELINE_MODULE to the parent commit's bead-pipeline.ts.
const mod = (await import(
	process.env["BEAD_PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts"
)) as typeof PipelineModule;

const DISK_WAIT = { PIPELINE_DISK_NEED_BYTES: "1024", PIPELINE_FAKE_FREE_BYTES: "0" };

function ledgerOf(resultDir: string, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** Drive the module under test (not the harness's copy) with harness fixtures. */
async function runMod(
	h: Harness,
	sub: string,
	flags: Record<string, string | true>,
	extraEnv: Record<string, string> = {},
): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const key of Object.keys(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = merged[key] as string;
	}
	try {
		const out = await mod.pipelineCommand(h.request(sub, flags));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("pending roles take the resume model", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rm1");
	h.setReady(["kit-rm1"]);
	const runFlags = {
		"--bead": "kit-rm1",
		"--repo": h.repo,
		"--parent": h.parent,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
		"--builder-model": "orig-b/m",
		"--reviewer-model": "orig-r/m",
		"--verifier-model": "orig-v/m",
	};
	const first = await runMod(h, "run", runFlags, DISK_WAIT);
	expect(first.data["state"]).toBe("DEFERRED:admit:disk");
	expect(ledgerOf(h.resultDir, "kit-rm1").models).toEqual({
		builder: "orig-b/m",
		reviewer: "orig-r/m",
		verifier: "orig-v/m",
	});

	const resumed = await runMod(h, "resume", {
		"--bead": "kit-rm1",
		"--result-dir": h.resultDir,
		"--builder-model": "new-b/m",
		"--reviewer-model": "new-r/m",
		"--verifier-model": "new-v/m",
	});
	expect(resumed.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h.resultDir, "kit-rm1");
	expect(ledger.models).toEqual({ builder: "new-b/m", reviewer: "new-r/m", verifier: "new-v/m" });
	expect(ledger.roles.builder.model).toBe("new-b/m");
	expect(ledger.roles.reviewer.model).toBe("new-r/m");
	expect(ledger.roles.verifier.model).toBe("new-v/m");
	const ompCalls = h.calls("omp").join("\n");
	expect(ompCalls).toContain("new-b/m");
	expect(ompCalls).toContain("new-r/m");
	expect(ompCalls).toContain("new-v/m");

	// A finished role is never moved: DONE stays recorded while PENDING takes the flag.
	const mid = {
		models: { builder: "orig-b/m", reviewer: "orig-r/m", verifier: "orig-v/m" },
		fallbackModels: { builder: [], reviewer: [], verifier: [] },
		roles: {
			builder: { outcome: "DONE", model: "orig-b/m" },
			reviewer: { outcome: "PENDING", model: "orig-r/m" },
			verifier: { outcome: "PENDING", model: "orig-v/m" },
		},
		events: [],
	} as unknown as PipelineLedger;
	const { changed } = mod.applyResumeModels(mid, {
		builderModel: "new-b/m",
		reviewerModel: "new-r/m",
		verifierModel: "new-v/m",
	});
	expect([...changed].sort()).toEqual(["reviewer", "verifier"]);
	expect(mid.models.builder).toBe("orig-b/m");
	expect(mid.roles.builder.model).toBe("orig-b/m");
	expect(mid.models.reviewer).toBe("new-r/m");
	expect(mid.models.verifier).toBe("new-v/m");
}, fixtureDeadlineS(240) * 1000);

test("no override keeps recorded models", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rm2");
	h.setReady(["kit-rm2"]);
	const runFlags = {
		"--bead": "kit-rm2",
		"--repo": h.repo,
		"--parent": h.parent,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
		"--builder-model": "orig-b/m",
		"--reviewer-model": "orig-r/m",
		"--verifier-model": "orig-v/m",
	};
	const first = await runMod(h, "run", runFlags, DISK_WAIT);
	expect(first.data["state"]).toBe("DEFERRED:admit:disk");

	const resumed = await runMod(h, "resume", {
		"--bead": "kit-rm2",
		"--result-dir": h.resultDir,
	});
	expect(resumed.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h.resultDir, "kit-rm2");
	expect(ledger.models).toEqual({ builder: "orig-b/m", reviewer: "orig-r/m", verifier: "orig-v/m" });
	expect(ledger.roles.builder.model).toBe("orig-b/m");
	expect(ledger.roles.reviewer.model).toBe("orig-r/m");
	expect(ledger.roles.verifier.model).toBe("orig-v/m");
}, fixtureDeadlineS(240) * 1000);
