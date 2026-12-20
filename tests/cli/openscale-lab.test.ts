import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { resolveRoleModels, selectDistinctReviewerModel } from "../../src/bead-pipeline.ts";
import { labOf, loadModelLabs } from "../../src/planning-labs.ts";

const openscale = "openscale/deepseek/deepseek-v4.1-flash";
const cheaperInference = "cheaper-inference/deepseek-v4.1-flash";
const red = "OPENScalelab planted RED";

function labsUnderTest(): string {
	const envPointer = process.env.PIPELINE_MODEL_LABS;
	if (envPointer && existsSync(envPointer)) return envPointer;
	const configDir = resolve(import.meta.dir, "../../config");
	// The Bun preload strips PIPELINE_MODEL_LABS, but the planted sibling survives.
	const scratchCopy = resolve(configDir, "model-labs.plant-parent.toml");
	return existsSync(scratchCopy) ? scratchCopy : resolve(configDir, "model-labs.toml");
}

test("OPENScalelab", () => {
	const source = labsUnderTest();
	const config = loadModelLabs(source);
	if (!config) throw new Error(`${red}: no model labs at ${source}`);
	const { labs: rules } = config;
	expect(labOf(openscale, rules), `${red}: OpenScale must resolve to the deepseek lab`).toBe("deepseek");

	const builder = resolveRoleModels("builder", {}, {}, "fixture", config);
	const reviewer = resolveRoleModels("reviewer", {}, {}, "fixture", config);
	const verifier = resolveRoleModels("verifier", {}, {}, "fixture", config);
	for (const [role, models] of [["reviewer", reviewer], ["verifier", verifier]] as const) {
		const primary = models.indexOf(openscale);
		expect(primary, `${red}: ${role} must offer OpenScale`).toBeGreaterThanOrEqual(0);
		expect(primary, `${red}: ${role} must try OpenScale before CheaperInference`).toBeLessThan(models.indexOf(cheaperInference));
		expect(models.at(-1), `${red}: ${role} must keep CheaperInference last`).toBe(cheaperInference);
	}

	const museBuilder = builder.find((model) => labOf(model, rules) === "muse");
	if (!museBuilder) throw new Error(`${red}: no Muse builder in the default route`);
	const pick = selectDistinctReviewerModel(museBuilder, reviewer, rules);
	expect(pick.model, `${red}: a Muse builder must get OpenScale as its first distinct reviewer`).toBe(openscale);
	expect(verifier[0], `${red}: verification must start on OpenScale`).toBe(openscale);
});
