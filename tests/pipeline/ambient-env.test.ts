import { describe, expect, test } from "bun:test";
import type * as AmbientEnvModule from "../cli/lib/ambient-env.ts";

// HARNESSENV1 (ompkit-k9fz4). Runtime-selected so plant-parent.sh can show the parent lacks the module.
const { stripAmbientConveyorEnv } = (await import(process.env["AMBIENT_ENV_MODULE"] ?? "../cli/lib/ambient-env.ts")) as typeof AmbientEnvModule;

describe("HARNESSENV1: tests never inherit the runner's conveyor configuration", () => {
	test("conveyor tool overrides and the Board CLI override are stripped; PIPELINE_MODULE and unrelated names stay", () => {
		const env: Record<string, string | undefined> = {
			PIPELINE_OMP: "/fleet/omp-fleet.sh",
			PIPELINE_BR: "/fleet/br",
			PIPELINE_MAX_AGENTS: "9",
			OMP_KIT_BOARD_CLI: "/fleet/vb",
			PIPELINE_MODULE: "/repo/src/bead-pipeline.plant-parent.ts",
			OMP_KIT_PIPELINE_OMP: "kept: prefix differs",
			PATH: "/usr/bin",
		};
		const removed = stripAmbientConveyorEnv(env).sort();
		expect(removed).toEqual(["OMP_KIT_BOARD_CLI", "PIPELINE_BR", "PIPELINE_MAX_AGENTS", "PIPELINE_OMP"]);
		expect(env).toEqual({
			PIPELINE_MODULE: "/repo/src/bead-pipeline.plant-parent.ts",
			OMP_KIT_PIPELINE_OMP: "kept: prefix differs",
			PATH: "/usr/bin",
		});
	});

	test("the preload already stripped this test process's own environment", () => {
		// The acceptance command runs this file with a poisoned PIPELINE_OMP and PIPELINE_BR.
		expect(process.env["PIPELINE_OMP"]).toBeUndefined();
		expect(process.env["PIPELINE_BR"]).toBeUndefined();
		expect(process.env["OMP_KIT_BOARD_CLI"]).toBeUndefined();
	});
});
