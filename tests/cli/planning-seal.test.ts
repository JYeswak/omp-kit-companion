import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as ReviewsModule from "../../src/planning-reviews.ts";
import type * as RoundModule from "../../src/planning-round.ts";
import type * as SealModule from "../../src/planning-seal.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-seal-test", { root: scratchRoot }).path;
const fixtures = join(repoRoot, "tests/fixtures/planning-reviews");

// Runtime-selected on purpose: the planted-parent box points PLANNING_SEAL_MODULE at
// the parent tree, where the seal module does not exist, so the check is shown absent.
async function seal(): Promise<typeof SealModule> {
	const module = await import(process.env.PLANNING_SEAL_MODULE ?? "../../src/planning-seal.ts").catch(() => null);
	expect(module, "planning-seal module must load").not.toBeNull();
	return module as typeof SealModule;
}

async function reviews(): Promise<typeof ReviewsModule> {
	const module = await import(process.env.REVIEWS_MODULE ?? "../../src/planning-reviews.ts").catch(() => null);
	expect(module, "planning-reviews module must load").not.toBeNull();
	return module as typeof ReviewsModule;
}

type Row = Record<string, unknown>;
const readJsonl = (path: string): Row[] => readFileSync(path, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line) as Row);
const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const messages = (result: { errors?: readonly { message: string }[] }): string => (result.errors ?? []).map((error) => error.message).join("\n");

const PLAN = readFileSync(join(fixtures, "plan.md"), "utf8");
const FINDINGS = readJsonl(join(fixtures, "findings.jsonl"));
const DISPOSITIONS = readJsonl(join(fixtures, "dispositions.jsonl"));

// BAR J4: the planted-defect menu handed to reviewers only after findings are filed.
const MENU_NAME = "PLANTED-r1.txt";
const MENU_TEXT = "PLANTED-r1\n- defect one: a claim with no producer\n- defect two: a gate with no command\n";
const MENU_SHA = sha(MENU_TEXT);
const RECORDED_AT = "2026-12-18T00:00:00.000Z";
const FILED_AT = "2026-12-18T01:00:00.000Z";

type LayoutOptions = {
	record?: Row;
	visibleMenu?: boolean;
	sealedMenu?: string;
	receipts?: Row[];
};

/** One round-artifact folder: rounds.jsonl, the sealed copy, the reviewers' findings and outputs. */
function makeLayout(name: string, options: LayoutOptions = {}): { dir: string; plan: string; findings: string; dispositions: string } {
	const dir = join(scratch, name);
	mkdirSync(join(dir, "sealed"), { recursive: true });
	const plan = join(dir, "plan.md");
	writeFileSync(plan, PLAN, "utf8");
	const findings = join(dir, "findings.jsonl");
	writeFileSync(findings, `${FINDINGS.map((row) => JSON.stringify({ ...row, filed_at: FILED_AT })).join("\n")}\n`, "utf8");
	const dispositions = join(dir, "dispositions.jsonl");
	writeFileSync(dispositions, `${DISPOSITIONS.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
	if (options.sealedMenu !== undefined) writeFileSync(join(dir, "sealed", MENU_NAME), options.sealedMenu, "utf8");
	if (options.visibleMenu) writeFileSync(join(dir, MENU_NAME), MENU_TEXT, "utf8");
	if (options.receipts) writeFileSync(join(dir, "planted-receipts.jsonl"), `${options.receipts.map((row) => JSON.stringify(row)).join("\n")}\n`, "utf8");
	const row: Row = {
		round: 1,
		lab: "muse",
		model: "muse/round1",
		fresh: true,
		findings: FINDINGS.length,
		plan_sha256_before: sha(PLAN),
		planted_menu_name: MENU_NAME,
		planted_menu_sha256: MENU_SHA,
		planted_menu_recorded_at: RECORDED_AT,
		...options.record,
	};
	writeFileSync(join(dir, "rounds.jsonl"), `${JSON.stringify(row)}\n`, "utf8");
	return { dir, plan, findings, dispositions };
}

test("PLANSEAL1 control: a planted menu sealed before findings passes", async () => {
	const { checkPlantedSeal } = await seal();
	const { runPlanningReviews } = await reviews();
	const layout = makeLayout("control-sealed", { sealedMenu: MENU_TEXT });
	expect(checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings })).toEqual([]);
	const result = runPlanningReviews({
		plan: layout.plan,
		findings: layout.findings,
		dispositions: layout.dispositions,
		sealRounds: layout.dir,
		cwd: layout.dir,
	});
	expect(result.code).toBe(0);
	expect(result.data.overall).toBe("PASS");
	const sealData = result.data["seal"];
	expect(sealData !== null && typeof sealData === "object" && "checked" in sealData ? sealData.checked : null).toBe(true);
	expect(sealData !== null && typeof sealData === "object" && "errors" in sealData ? sealData.errors : null).toEqual([]);
});

test("PLANSEAL1 control: a read-receipt showing the menu was unread until after findings passes", async () => {
	const { checkPlantedSeal } = await seal();
	const layout = makeLayout("control-receipt", {
		sealedMenu: MENU_TEXT,
		record: { planted_menu_recorded_at: undefined },
		receipts: [{ menu_sha256: MENU_SHA, read_at: "2026-12-18T03:00:00.000Z" }],
	});
	expect(checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings })).toEqual([]);
});

test("PLANSEAL1 planted: PLANTED-r1.txt beside the reviewers' outputs fails naming the seal defect", async () => {
	const { checkPlantedSeal } = await seal();
	const { runPlanningReviews } = await reviews();
	const layout = makeLayout("planted-visible", { visibleMenu: true });
	const errors = checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings });
	expect(errors.length).toBeGreaterThan(0);
	const joined = errors.join("\n");
	expect(joined).toContain(`${MENU_NAME} is visible beside the reviewers' outputs`);
	expect(joined).toContain("seal defect");
	const result = runPlanningReviews({
		plan: layout.plan,
		findings: layout.findings,
		dispositions: layout.dispositions,
		sealRounds: layout.dir,
		cwd: layout.dir,
	});
	expect(result.code).toBe(1);
	expect(result.data.overall).toBe("FINDINGS");
	expect(messages(result)).toContain("seal defect");
	expect((result.errors ?? []).map((error) => error.code)).toContain("REVIEWS_SEAL_FINDING");
});

test("PLANSEAL1 planted: a seal recorded after the findings were filed fails naming both instants", async () => {
	const { checkPlantedSeal } = await seal();
	const layout = makeLayout("planted-late", {
		sealedMenu: MENU_TEXT,
		record: { planted_menu_recorded_at: "2026-12-18T02:00:00.000Z" },
	});
	const errors = checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings });
	expect(errors.length).toBe(1);
	expect(errors[0]).toContain("round 1 planted menu recorded at 2026-12-18T02:00:00.000Z is not before the findings filed at 2026-12-18T01:00:00.000Z");
});

test("PLANSEAL1 planted: a round with no recorded planted-menu sha256 fails", async () => {
	const { checkPlantedSeal } = await seal();
	const layout = makeLayout("planted-unsealed", { sealedMenu: MENU_TEXT, record: { planted_menu_sha256: undefined, planted_menu_recorded_at: undefined } });
	const errors = checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings });
	expect(errors.length).toBe(1);
	expect(errors[0]).toContain("round 1 records no planted-menu sha256");
});

test("PLANSEAL1 planted: a sealed copy whose hash differs from the recorded seal fails", async () => {
	const { checkPlantedSeal } = await seal();
	const layout = makeLayout("planted-tampered", { sealedMenu: `${MENU_TEXT}- defect three: planted after the seal\n` });
	const errors = checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings });
	expect(errors.length).toBe(1);
	expect(errors[0]).toContain(`sealed planted menu ${MENU_NAME} has sha256`);
	expect(errors[0]).toContain(`the round records ${MENU_SHA}`);
});

test("PLANSEAL1 planted: a read-receipt showing the menu was read before findings fails", async () => {
	const { checkPlantedSeal } = await seal();
	const layout = makeLayout("planted-read-early", {
		sealedMenu: MENU_TEXT,
		receipts: [{ menu_sha256: MENU_SHA, read_at: "2026-12-18T00:30:00.000Z" }],
	});
	const errors = checkPlantedSeal({ roundsDir: layout.dir, findings: layout.findings });
	expect(errors.length).toBe(1);
	expect(errors[0]).toContain("was read at 2026-12-18T00:30:00.000Z, before the findings were filed at 2026-12-18T01:00:00.000Z");
});

test("PLANSEAL1 control: planning round records the planted-menu seal in the row before the reviewer runs", async () => {
	const round = await import(process.env.PLANNING_ROUND_MODULE ?? "../../src/planning-round.ts").catch(() => null);
	expect(round, "planning-round module must load").not.toBeNull();
	const mod = round as typeof RoundModule;
	const dir = join(scratch, "round-producer");
	mkdirSync(join(dir, "sealed"), { recursive: true });
	writeFileSync(join(dir, "README.md"), "# Test repo\n", "utf8");
	writeFileSync(join(dir, "PLAN.md"), "# Plan\n\nDo the thing.\n", "utf8");
	writeFileSync(join(dir, "sealed", MENU_NAME), MENU_TEXT, "utf8");
	let reviewerStartedAt = "";
	const spawn = async () => {
		reviewerStartedAt = new Date().toISOString();
		return { stdout: "- finding one\n- finding two\n- finding three\n", stderr: "", rc: 0 };
	};
	const result = await mod.runPlanningRound(
		{ plan: "PLAN.md", mission: "core8", reviewerModel: "anthropic/claude-test", outDir: "out", plantedMenu: "sealed/PLANTED-r1.txt", cwd: dir, kitRoot: repoRoot },
		{ spawn, reviewerProbe: async () => ({ ok: true }) },
	);
	expect(result.code).toBe(0);
	const rows = readJsonl(join(dir, "out", "rounds.jsonl"));
	expect(rows.length).toBe(1);
	expect(rows[0]!.planted_menu_name).toBe(MENU_NAME);
	expect(rows[0]!.planted_menu_sha256).toBe(MENU_SHA);
	const recordedAt = Date.parse(String(rows[0]!.planted_menu_recorded_at));
	expect(Number.isFinite(recordedAt)).toBe(true);
	// The seal instant is recorded before the reviewer is spawned, so it predates any finding it files.
	expect(reviewerStartedAt).not.toBe("");
	expect(recordedAt).toBeLessThanOrEqual(Date.parse(reviewerStartedAt));
});
