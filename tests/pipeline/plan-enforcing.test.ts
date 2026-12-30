import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";
import type * as PipelineModule from "../../src/bead-pipeline.ts";
import { recordPlanVerdict } from "../../src/plan-gate.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";
import { loadPlanningScoreConfig, type MissionScore, type PlanningScoreTuning } from "../../src/planning-score.ts";

// The planted box selects the actual parent driver at runtime rather than the candidate module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineModule;
const root = resolve(import.meta.dir, "../..");
const PLAN_FILE = "PLAN_enforcing.md";
const SLICE = "enforcing";
const graphFile = ".beads/issues.jsonl";
const planned = {
	id: "kit-pen1", title: "bead", external_ref: `demo:${SLICE}`, labels: ["plan:demo", "mission:demo"],
	acceptance_criteria: "- [ ] [a] [build] control: `true` -> rc 0",
};
const PLAN_SOURCE = [
	"# Demo plan",
	"",
	"```text",
	`### ${SLICE} — enforcing slice`,
	"type: task priority: 1",
	"labels: plan:demo, mission:demo",
	"depends-on: (none)",
	"existing: (new)",
	"discovered-from: plan-enforcing-test",
	"WHAT: (a) slice enforcing ships the test product.",
	"WHY: Enforcing admission needs a parsed slice.",
	"ACCEPTANCE:",
	"- [ ] [a] [build] control: the demo slice builds: `true` -> rc 0",
	"- [ ] [a] [build] planted: the demo slice refuses a bad input: `false` -> rc 1",
	"NO-CLAIM: test fixture only.",
	"```",
	"",
].join("\n");
const CLEAN_BASELINE_KEYS = ["PIPELINE_FAKE_LOAD1", "PIPELINE_FAKE_NCPU", "PIPELINE_FAKE_FREE_BYTES", "PIPELINE_FAKE_BACKING_FREE_BYTES", "PIPELINE_FAKE_BACKING_MOUNT", "PIPELINE_FAKE_HOST_EXHAUSTED", "PIPELINE_BV", "PIPELINE_PLAN_GATE", "PIPELINE_OMP", "PIPELINE_BR", "PIPELINE_KIT", "PIPELINE_OVNFS", "PIPELINE_VB", "PIPELINE_GIT", "PIPELINE_SBH", "PIPELINE_BUN", "PIPELINE_KIT_ROOT", "OMP_KIT_BOARD_CLI"];
const savedCeiling = process.env["GIT_CEILING_DIRECTORIES"];
process.env["GIT_CEILING_DIRECTORIES"] = resolve(root, "var/agent-tmp");
afterAll(() => {
	cleanupAllOwnedTmp();
	if (savedCeiling === undefined) delete process.env["GIT_CEILING_DIRECTORIES"];
	else process.env["GIT_CEILING_DIRECTORIES"] = savedCeiling;
});

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}
function ledgerOf(h: Harness, bead: string): PipelineModule.PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineModule.PipelineLedger;
}
function bindBead(h: Harness, bead: string, externalRef: string | null): void {
	const rows = JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as Record<string, unknown>[];
	rows[0] = { ...rows[0], external_ref: externalRef };
	writeFileSync(h.beadFile(bead), JSON.stringify(rows));
}
function beadRow(h: Harness, bead: string): { status: string; assignee: string | null } {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string; assignee: string | null }[])[0] as { status: string; assignee: string | null };
}
function tuningFor(h: Harness): PlanningScoreTuning {
	const prior = process.env["OMP_KIT_FLEET_CONFIG"];
	process.env["OMP_KIT_FLEET_CONFIG"] = join(h.dir, "absent-fleet.toml");
	try {
		return loadPlanningScoreConfig(root, h.repo, process.env["HOME"] ?? "").tuning;
	} finally {
		if (prior === undefined) delete process.env["OMP_KIT_FLEET_CONFIG"];
		else process.env["OMP_KIT_FLEET_CONFIG"] = prior;
	}
}
function writePlanRepo(h: Harness): void {
	mkdirSync(join(h.repo, ".omp"), { recursive: true });
	writeFileSync(join(h.repo, ".omp", "plan.toml"), `[plan]\nname = "demo"\npath = "${PLAN_FILE}"\n`);
	writeFileSync(join(h.repo, PLAN_FILE), PLAN_SOURCE);
	mkdirSync(join(h.repo, ".beads"), { recursive: true });
	writeFileSync(join(h.repo, graphFile), `${JSON.stringify(planned)}\n`);
}
function passScore(): MissionScore {
	return {
		kind: "mission", repo: "demo", mission: "demo", status: "PASS", weighted_score: 100,
		metrics: { plan_present: { value: true, target: true, status: "PASS", weight: 1 } },
	};
}
function failScore(): MissionScore {
	return {
		kind: "mission", repo: "demo", mission: "demo", status: "FAIL", weighted_score: 31,
		metrics: {
			plan_present: { value: true, target: true, status: "PASS", weight: 1 },
			converted_once: { value: false, target: true, status: "FAIL", weight: 1 },
		},
	};
}
function recordVerdict(h: Harness, score: MissionScore = passScore()): void {
	recordPlanVerdict({
		repoRoot: h.repo, planPath: PLAN_FILE, trackerIssuesPath: graphFile,
		mission: "demo", score, tuning: tuningFor(h),
	});
}
function recordReview(h: Harness, over: { reviewer?: string; author?: string; slug?: string; slice_sha256?: string; plan_revision?: string } = {}): void {
	const planBytes = readFileSync(join(h.repo, PLAN_FILE));
	const record = {
		schema: 1, mission: "demo", slug: over.slug ?? SLICE,
		slice_sha256: over.slice_sha256 ?? planSliceDigests(planBytes.toString("utf8"))[SLICE]!,
		plan_revision: over.plan_revision ?? sha256Hex(planBytes),
		reviewer: over.reviewer ?? "ReviewerSeat", author: over.author ?? "AuthorSeat",
		evidence: "docs/plan/reviews/r1.md", recorded_at: "2026-12-18T04:00:00Z",
	};
	writeFileSync(join(h.repo, ".omp", "plan-reviews.jsonl"), `${JSON.stringify(record)}\n`);
}
function planBead(h: Harness, bead: string): void {
	h.mkBead(bead);
	bindBead(h, bead, `demo:${SLICE}`);
	const graphPath = join(h.repo, graphFile);
	const rows = readFileSync(graphPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
	writeFileSync(graphPath, `${rows.map((row) => JSON.stringify(row.id === planned.id ? { ...row, id: bead } : row)).join("\n")}\n`);
}
function cleanEnv(h: Harness, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(h.env)) if (!CLEAN_BASELINE_KEYS.includes(key)) env[key] = value;
	return { ...env, OMP_KIT_FLEET_CONFIG: join(h.dir, "absent-fleet.toml"), ...extra };
}
function liveEnv(h: Harness, extra: Record<string, string> = {}): Record<string, string> {
	return cleanEnv(h, { PIPELINE_LIVE: "1", ...extra });
}
async function runWith(h: Harness, env: Record<string, string>): Promise<{ code: number; data: Record<string, unknown>; errors: readonly { code: string; message: string }[] }> {
	const saved = new Map<string, string | undefined>();
	for (const key of Object.keys(env)) {
		saved.set(key, process.env[key]);
		process.env[key] = env[key];
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", flags(h, "kit-pen1")));
		return { code: out.code, data: out.data as Record<string, unknown>, errors: out.errors ?? [] };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}
function deleteLedger(h: Harness, bead: string): void {
	try { unlinkSync(join(h.resultDir, `${bead}.json`)); } catch { /* absent */ }
}
function claimCalls(h: Harness): string[] {
	return h.calls("br").filter((line) => line.includes("--claim"));
}
function reserveCalls(h: Harness): string[] {
	return h.calls("omp-kit").filter((line) => line.startsWith("omp-kit reserve"));
}
function newCheckouts(h: Harness): string[] {
	return h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new"));
}
function spawnCalls(h: Harness): string[] {
	return h.calls("omp");
}

test("conveyor plan_enforcing P_H37", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pen1");
	recordVerdict(h);
	recordReview(h);
	const knobs: readonly (readonly [string, string])[] = [
		["PIPELINE_PLAN_GATE", "shadow"],
		["PIPELINE_FAKE_FREE_BYTES", "1234567890"],
		["PIPELINE_FAKE_HOST_EXHAUSTED", "1"],
		["PIPELINE_OMP", "/nonexistent/omp-sentinel-value"],
		["PIPELINE_BR", "/nonexistent/br-sentinel-value"],
		["OMP_KIT_BOARD_CLI", "/nonexistent/vb-sentinel-value"],
	];
	for (const [knob, value] of knobs) {
		deleteLedger(h, "kit-pen1");
		const out = await runWith(h, liveEnv(h, { [knob]: value }));
		if (out.data["state"] !== "BLOCKED:admit:diagnostic-override") {
			throw new Error(`not ok P_H37: live invocation with ${knob} was not refused before claim; state ${String(out.data["state"])} detail ${String(out.data["detail"] ?? "")}`);
		}
		const detail = String(out.data["detail"] ?? "");
		if (!detail.includes(knob) || detail.includes(value)) throw new Error(`not ok P_H37: refusal for ${knob} must name the knob without its value: ${detail}`);
		if (value.length > 2) {
			expect(JSON.stringify(out.data)).not.toContain(value);
			expect(JSON.stringify(out.errors)).not.toContain(value);
		}
	}
	expect(claimCalls(h)).toEqual([]);
	expect(reserveCalls(h)).toEqual([]);
	expect(newCheckouts(h)).toEqual([]);
	expect(spawnCalls(h)).toEqual([]);
	deleteLedger(h, "kit-pen1");
	// An isolated diagnostic is allowed to run with a fake resource, but its ledger can never credit admission.
	const diagnostic = await runWith(h, cleanEnv(h, { PIPELINE_DIAGNOSTIC: "1", PIPELINE_FAKE_FREE_BYTES: "0" }));
	expect(String(diagnostic.data["state"])).toMatch(/^DEFERRED:|^BLOCKED:/);
	const diagnosticLedger = ledgerOf(h, "kit-pen1");
	expect(diagnosticLedger.launch?.live).toBe(false);
	expect(diagnosticLedger.launch?.credit).toBe(false);
}, fixtureDeadlineS(60) * 1000);

test("conveyor plan_enforcing P_CLAIM_READINESS", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pen1");
	recordVerdict(h);
	// Stale review: a record for this slice that does not match the current plan revision/slice digest.
	recordReview(h, { slice_sha256: "0".repeat(64) });
	const blocked = await runWith(h, liveEnv(h));
	expect(blocked.data["state"]).toBe("BLOCKED:plan-gate");
	const blockedText = JSON.stringify(blocked.data) + JSON.stringify(ledgerOf(h, "kit-pen1"));
	expect(blockedText).toMatch(/REVIEW_STALE|REVIEW_MISSING/);
	expect(claimCalls(h)).toEqual([]);
	expect(reserveCalls(h)).toEqual([]);
	expect(newCheckouts(h)).toEqual([]);
	expect(spawnCalls(h)).toEqual([]);
	expect(beadRow(h, "kit-pen1")).toMatchObject({ status: "open", assignee: null });
	// Current review on the same valid mission passes the live gate.
	recordReview(h);
	deleteLedger(h, "kit-pen1");
	const passed = await runWith(h, liveEnv(h));
	expect(String(passed.data["state"]).split(" ")[0]).toBe("CLOSED");
	const passedLedger = ledgerOf(h, "kit-pen1");
	expect(passedLedger.planGate?.configured).toBe(true);
	expect(passedLedger.planGate?.shadow).toBe(false);
	expect(passedLedger.planGate?.reasons).toEqual([]);
	expect(passedLedger.launch?.live).toBe(true);
	expect(passedLedger.launch?.credit).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("conveyor plan_enforcing P_ENFORCE_REGISTRY", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pen1");
	recordVerdict(h);
	recordReview(h, { slice_sha256: "f".repeat(64) });
	// A shadow-like inherited variable on a live invocation is refused before claim.
	const shadowed = await runWith(h, liveEnv(h, { PIPELINE_PLAN_GATE: "shadow" }));
	expect(shadowed.data["state"]).toBe("BLOCKED:admit:diagnostic-override");
	expect(String(shadowed.data["detail"])).toContain("PIPELINE_PLAN_GATE");
	expect(String(shadowed.data["detail"] ?? "")).not.toContain("shadow");
	expect(claimCalls(h)).toEqual([]);
	deleteLedger(h, "kit-pen1");
	// Even without the shadow variable, an illegal registry (stale review) stays red in live source.
	const refused = await runWith(h, liveEnv(h));
	expect(refused.data["state"]).toBe("BLOCKED:plan-gate");
	const ledger = ledgerOf(h, "kit-pen1");
	expect(ledger.planGate?.configured).toBe(true);
	expect(ledger.planGate?.shadow).toBe(false);
	expect(ledger.planGate?.reasons.length).toBeGreaterThan(0);
	expect(claimCalls(h)).toEqual([]);
	expect(reserveCalls(h)).toEqual([]);
	expect(newCheckouts(h)).toEqual([]);
	expect(spawnCalls(h)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("conveyor plan_enforcing neighboring control", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pen1");
	recordVerdict(h, failScore());
	recordReview(h);
	// Local-only diagnostic shadow still records its would-be refusal and admits, as before; it never credits.
	const out = await h.run("run", flags(h, "kit-pen1"), { OMP_KIT_FLEET_CONFIG: join(h.dir, "absent-fleet.toml"), PIPELINE_PLAN_GATE: "shadow" });
	const ledger = ledgerOf(h, "kit-pen1");
	expect(ledger.planGate?.shadow).toBe(true);
	expect(ledger.planGate?.reasons).toContain("SCORE_FAIL");
	expect(ledger.launch?.live).toBe(false);
	expect(ledger.launch?.credit).toBe(false);
	expect(ledger.events.join("\n")).toContain("plan gate (shadow): would block BLOCKED:plan-gate");
	expect(String(out.data["state"]).split(" ")[0]).toBe("CLOSED");
}, fixtureDeadlineS(180) * 1000);

test("module ceiling plan_enforcing", () => {
	// Immediate parent a858e8ed70... measured from its Git blob; staged rule refuses growth past it.
	const parent = { lines: 7436, bytes: 450499, longestByteLine: 567 };
	const path = "src/bead-pipeline.ts";
	const text = readFileSync(join(root, path), "utf8");
	const candidate = { lines: lineCount(text), bytes: Buffer.byteLength(text),
		longestByteLine: text.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0) };
	expect(moduleSizeFinding(path, candidate.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding(path, parent.lines + 1, parent.lines)).toContain("grew");
	expect(candidate.lines).toBeLessThanOrEqual(parent.lines);
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`plan_enforcing module ceiling ${JSON.stringify({ parent, candidate })}`);
});
