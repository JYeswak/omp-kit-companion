import { describe, expect, test } from "bun:test";
import type { ParsedCommand } from "../../src/cli.ts";
import {
	dispatchSiteRepro,
	siteReproCommand,
	verifySiteReproReceipt,
	type SiteReproMode,
	type SiteReproStage,
	type SiteReproStageContext,
	type SiteReproStageContract,
	type SiteReproStageReceipt,
	type SiteReproStages,
} from "../../src/site-repro.ts";

const SITE = "annus";

const request = (argument: string, flags: Record<string, string | true> = {}): ParsedCommand => ({
	command: { name: "repro" } as ParsedCommand["command"],
	flags: new Map(Object.entries(flags)),
	argument,
	json: true,
	robot: false,
});

interface FixtureCall {
	readonly stage: SiteReproStage;
	readonly context: SiteReproStageContext;
}

function receipt(stage: SiteReproStage, mode: SiteReproMode, ok = true, code?: string): SiteReproStageReceipt {
	return { stage, mode, ok, ...(code ? { code } : {}) };
}

/** Fixture stage contracts only: never the real Annus build, serve or compare. */
function fixtureStages(
	mode: SiteReproMode = "local",
	overrides: Partial<Record<SiteReproStage, SiteReproStageContract>> = {},
): { readonly stages: SiteReproStages; readonly calls: FixtureCall[] } {
	const calls: FixtureCall[] = [];
	const make = (stage: SiteReproStage): SiteReproStageContract => (context) => {
		calls.push({ stage, context });
		return receipt(stage, context.mode === mode ? mode : context.mode);
	};
	return {
		calls,
		stages: {
			build: overrides.build ?? make("build"),
			serve: overrides.serve ?? make("serve"),
			"parity-compare": overrides["parity-compare"] ?? make("parity-compare"),
		},
	};
}

describe("REPRO1 site repro local dispatcher", () => {
	test("site-repro-dispatch-assertion runs build, serve and parity-compare in order with prior receipts", async () => {
		const { stages, calls } = fixtureStages("local");
		const outcome = await dispatchSiteRepro({ site: SITE, mode: "local", stages });
		expect(outcome.ok).toBe(true);
		expect(outcome.refusal).toBeNull();
		expect(outcome.blocked).toEqual([]);
		expect(calls.map((call) => call.stage)).toEqual(["build", "serve", "parity-compare"]);
		expect(calls.map((call) => call.context.prior.length)).toEqual([0, 1, 2]);
		for (const call of calls) {
			expect(call.context.site).toBe(SITE);
			expect(call.context.mode).toBe("local");
		}
		expect(outcome.stages.map((stage) => stage.stage)).toEqual(["build", "serve", "parity-compare"]);
		expect(outcome.stages.every((stage) => stage.ok && stage.mode === "local")).toBe(true);
	});

	test("STAGE_EXECUTED_AFTER_REFUSAL stops later stages at the first refused prerequisite", async () => {
		const { stages, calls } = fixtureStages("local", {
			build: (context) => {
				calls.push({ stage: "build", context });
				return receipt("build", context.mode, false, "UNPINNED_SOURCE");
			},
		});
		const result = await siteReproCommand(request(SITE), stages);
		expect(result.code).toBe(1);
		expect(result.data.code).toBe("STAGE_EXECUTED_AFTER_REFUSAL");
		expect(result.data.overall).toBe("REFUSED");
		expect(result.data.receipt).toBeNull();
		expect(result.data.blocked).toEqual(["serve", "parity-compare"]);
		expect(calls.map((call) => call.stage)).toEqual(["build"]);
		const stagesRun = result.data.stages as readonly SiteReproStageReceipt[];
		expect(stagesRun.map((stage) => stage.stage)).toEqual(["build"]);
		expect(stagesRun[0]?.code).toBe("UNPINNED_SOURCE");
	});

	test("site-repro-receipt-assertion returns a receipt bound to the requested mode", async () => {
		const { stages } = fixtureStages("replica");
		const result = await siteReproCommand(request(SITE, { "--mode": "replica" }), stages);
		expect(result.code).toBe(0);
		expect(result.data.mode).toBe("replica");
		const bound = result.data.receipt as Parameters<typeof verifySiteReproReceipt>[0] | null;
		expect(bound).not.toBeNull();
		if (!bound) throw new Error("a passing dispatch must return a receipt");
		expect(bound.mode).toBe("replica");
		expect(bound.site).toBe(SITE);
		expect(bound.stages.map((stage) => stage.stage)).toEqual(["build", "serve", "parity-compare"]);
		expect(bound.stages.every((stage) => stage.mode === "replica" && stage.ok)).toBe(true);
		expect(verifySiteReproReceipt(bound, "replica")).toBeNull();
		const wrong = verifySiteReproReceipt(bound, "local");
		expect(wrong?.code).toBe("MODE_RECEIPT_MISMATCH");
	});

	test("MODE_RECEIPT_MISMATCH refuses a stage receipt bound to another mode", async () => {
		const calls: SiteReproStage[] = [];
		const stages: SiteReproStages = {
			build: () => {
				calls.push("build");
				return receipt("build", "branded");
			},
			serve: (context) => {
				calls.push("serve");
				return receipt("serve", context.mode);
			},
			"parity-compare": (context) => {
				calls.push("parity-compare");
				return receipt("parity-compare", context.mode);
			},
		};
		const result = await siteReproCommand(request(SITE, { "--mode": "local" }), stages);
		expect(result.code).toBe(1);
		expect(result.data.code).toBe("MODE_RECEIPT_MISMATCH");
		expect(result.data.overall).toBe("REFUSED");
		expect(result.data.receipt).toBeNull();
		expect(result.data.refusal_stage).toBe("build");
		expect(result.data.blocked).toEqual(["serve", "parity-compare"]);
		expect(calls).toEqual(["build"]);
	});
});
