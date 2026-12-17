/**
 * Shipped role-default lab coverage (ompkit-j4wqe): the model-labs defaults
 * must offer a credited distinct-lab reviewer for every builder lab, so a
 * muse-builder run never parks on the uncredited openai-codex reviewer, and
 * the verifier must not lead with that uncredited entry either.
 *
 * Which labs file is under test, in priority order:
 * 1. PIPELINE_MODEL_LABS when it names a file that exists (plant-parent.sh's
 *    documented pointer at the parent's copy);
 * 2. the plant-parent scratch sibling config/model-labs.plant-parent.toml
 *    when present (plant-parent.sh case 2 materializes the parent's FILE
 *    beside FILE as stem.plant-parent.ext and points ENVVAR at it, but the
 *    test preload strips every PIPELINE_* var except PIPELINE_MODULE
 *    (HARNESSENV1), so the pointer never reaches in-test code -- the scratch
 *    file is the only surviving channel, and it carries the exact parent
 *    bytes the harness intended);
 * 3. the repo-relative config/model-labs.toml (the shipped file).
 * Retire branch 2 when the preload keeps PIPELINE_MODEL_LABS (or packets stop
 * pointing plant-parent at stripped vars): without it a renamed scratch file
 * degrades the planted box to a vacuous green instead of failing loudly.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { labOf, loadModelLabs, UNKNOWN_LAB } from "../../src/planning-labs.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const scratchCopy = resolve(repoRoot, "config/model-labs.plant-parent.toml");
const envPointer = process.env.PIPELINE_MODEL_LABS;

function labsUnderTest(): string {
	if (envPointer !== undefined && envPointer !== "" && existsSync(envPointer)) return envPointer;
	if (existsSync(scratchCopy)) return scratchCopy;
	return resolve(repoRoot, "config/model-labs.toml");
}

const source = labsUnderTest();
const loaded = loadModelLabs(source);
if (!loaded) throw new Error(`no model labs at ${source}`);
const { labs: rules, roles } = loaded;

const split = (list: string | undefined): string[] =>
	(list ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "");

const builder = split(roles.builder);
const reviewer = split(roles.reviewer);
const verifier = split(roles.verifier);

/** Mirrors the admission reorder in src/bead-pipeline.ts: the first reviewer model whose lab is known and differs from the builder's. */
function firstDistinct(builderModel: string): string | undefined {
	const builderLab = labOf(builderModel, rules);
	if (builderLab === UNKNOWN_LAB) return undefined;
	return reviewer.find((model) => {
		const lab = labOf(model, rules);
		return lab !== UNKNOWN_LAB && lab !== builderLab;
	});
}

test("every builder lab gets a distinct reviewer outside the uncredited openai entry", () => {
	expect(builder.length).toBeGreaterThan(0);
	expect(reviewer.length).toBeGreaterThan(0);
	for (const build of builder) {
		const pick = firstDistinct(build);
		expect(pick).toBeDefined();
		const lab = labOf(pick as string, rules);
		expect(lab).not.toBe(UNKNOWN_LAB);
		expect(lab).not.toBe(labOf(build, rules));
		// The only openai-lab reviewer is the uncredited gpt-6-luna entry; a
		// first-distinct pick there parks the run at PARKED:provider-refusal.
		expect(lab).not.toBe("openai");
	}
});

test("reviewer defaults carry a deepseek-lab fallback", () => {
	expect(reviewer.some((model) => labOf(model, rules) === "deepseek")).toBe(true);
});

test("verifier defaults lead with a credited lab, not the uncredited openai entry", () => {
	expect(verifier.length).toBeGreaterThan(0);
	const first = labOf(verifier[0] as string, rules);
	expect(first).not.toBe(UNKNOWN_LAB);
	expect(first).not.toBe("openai");
});
