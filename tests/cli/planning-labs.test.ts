import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { labOf } from "../../src/planning-labs.ts";
import { makeHarness } from "../pipeline/harness.ts";

afterAll(() => cleanupAllOwnedTmp());

const stock = resolve(import.meta.dir, "../../config/model-labs.toml");

test("lab lookup groups first-party model IDs and refuses to guess unknown routers", () => {
	expect(labOf("anthropic/claude-opus")).toBe("anthropic");
	expect(labOf("anthropic/claude-sonnet-5-5")).toBe("anthropic");
	expect(labOf("muse-code/x")).toBe("muse");
	expect(labOf("openai-codex/gpt-6.2-sol:high")).toBe("openai");
	expect(labOf("openai/gpt-6.2-sol:high")).toBe("openai");
	expect(labOf("cheaper-inference/deepseek-v4.1-flash")).toBe("deepseek");
	expect(labOf("unregistered/generic")).toBe("UNKNOWN");
	expect(labOf("same/model", { first: ["same/*"], second: ["same/*"] })).toBe("UNKNOWN");
});

test("distinct-review-lab refuses same-lab model IDs before builder spawn", async () => {
	const h = await makeHarness();
	const id = "ompkit-same-lab";
	h.mkBead(id);
	const result = await h.run("run", {
		"--repo": h.repo,
		"--parent": h.parent,
		"--bead": id,
		"--builder-model": "anthropic/claude-opus",
		"--reviewer-model": "anthropic/claude-sonnet-5-5",
		"--require-distinct-review-lab": true,
	}, { PIPELINE_MODEL_LABS: stock });
	expect(result.data["state"]).toBe("BLOCKED:REVIEW_LAB_EQUALS_BUILD_LAB");
	expect(h.calls("omp")).toEqual([]);
});

test("role-defaults choose a distinct reviewer and absent defaults refuse without spawning", async () => {
	const h = await makeHarness();
	for (const key of ["PIPELINE_MODEL", "PIPELINE_BUILDER_MODEL", "PIPELINE_REVIEWER_MODEL", "PIPELINE_VERIFIER_MODEL"]) h.env[key] = "";
	h.env.OMP_PROFILES_DIR = join(h.dir, "missing-profiles");
	const path = join(h.dir, "model-labs.toml");
	writeFileSync(path, `schema_version = 1
[labs]
anthropic = ["anthropic/*"]
muse = ["muse-code/*"]
[roles]
builder = "anthropic/claude-opus"
reviewer = "anthropic/claude-sonnet-5-5,muse-code/reviewer"
verifier = "muse-code/verifier"
`);
	const missing = "ompkit-missing-lab-defaults";
	h.mkBead(missing);
	const unconfigured = await h.run("run", { "--bead": missing, "--repo": h.repo, "--parent": h.parent }, { PIPELINE_MODEL_LABS: join(h.dir, "missing.toml") });
	expect(unconfigured.code).toBe(2);
	expect(h.calls("omp")).toEqual([]);
	const configured = "ompkit-configured-lab-defaults";
	h.mkBead(configured);
	const chosen = await h.run("run", { "--bead": configured, "--repo": h.repo, "--parent": h.parent }, { PIPELINE_MODEL_LABS: path });
	expect(chosen.data["state"]).toBe("CLOSED");
	const calls = h.calls("omp");
	expect(calls.some(line => line.includes("anthropic/claude-opus"))).toBe(true);
	expect(calls.some(line => line.includes("muse-code/reviewer"))).toBe(true);
	expect(calls.some(line => line.includes("anthropic/claude-sonnet-5-5"))).toBe(false);
});
