import { afterAll, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { selectDistinctReviewerModel } from "../../src/bead-pipeline.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { makeHarness, type Harness } from "../pipeline/harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(() => cleanupAllOwnedTmp());

const ROLE_ENV = ["PIPELINE_MODEL", "PIPELINE_BUILDER_MODEL", "PIPELINE_REVIEWER_MODEL", "PIPELINE_VERIFIER_MODEL"] as const;

function useConfiguredRoles(h: Harness, roles: { builder: string; reviewer: string; verifier: string }): string {
	for (const key of ROLE_ENV) h.env[key] = "";
	h.env.OMP_PROFILES_DIR = join(h.dir, "missing-profiles");
	const path = join(h.dir, "model-labs.toml");
	writeFileSync(
		path,
		`schema_version = 1
[labs]
openai = ["openai/*", "openai-codex/*"]
muse = ["muse-code/*"]
[roles]
builder = "${roles.builder}"
reviewer = "${roles.reviewer}"
verifier = "${roles.verifier}"
`,
	);
	return path;
}

test("SAMEFAMILY1 control: a lane with one other-family candidate starts with that family's reviewer", async () => {
	const h = await makeHarness();
	const config = useConfiguredRoles(h, {
		builder: "openai-codex/gpt-6.2-sol:high",
		reviewer: "openai-codex/gpt-6-luna:high,muse-code/muse-spark-1.3:high",
		verifier: "muse-code/muse-spark-1.3:high",
	});
	const id = "ompkit-route-control";
	h.mkBead(id);
	const chosen = await h.run("run", { "--repo": h.repo, "--parent": h.parent, "--bead": id }, { PIPELINE_MODEL_LABS: config });
	expect(chosen.data["state"]).toBe("CLOSED");
	const calls = h.calls("omp");
	expect(calls.some((line) => line.includes("muse-code/muse-spark-1.3:high"))).toBe(true);
	expect(calls.some((line) => line.includes("openai-codex/gpt-6-luna:high"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("SAMEFAMILY1 planted: all reviewer candidates in the builder family refuse at admission naming candidates", async () => {
	const h = await makeHarness();
	const config = useConfiguredRoles(h, {
		builder: "openai-codex/gpt-6.2-sol:high",
		reviewer: "openai-codex/gpt-6-luna:high,openai/gpt-6-luna:high",
		verifier: "muse-code/muse-spark-1.3:high",
	});
	const id = "ompkit-route-planted";
	h.mkBead(id);
	const result = await h.run("run", { "--repo": h.repo, "--parent": h.parent, "--bead": id }, { PIPELINE_MODEL_LABS: config });
	expect(result.data["state"]).toBe("BLOCKED:ROUTE_NO_DISTINCT_REVIEWER");
	const detail = String(result.data["detail"] ?? "");
	expect(detail).toContain("openai-codex/gpt-6-luna:high");
	expect(detail).toContain("openai/gpt-6-luna:high");
	expect(detail).toContain("same family openai");
	expect(h.calls("omp")).toEqual([]);
	expect(h.calls("ovnfs")).toEqual([]);
	expect(h.calls("br").some((line) => line.includes("--claim"))).toBe(false);
	expect(existsSync(join(h.resultDir, `${id}.json`))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("SAMEFAMILY1 helper skips same-family candidates and refuses unknown families", () => {
	const rules = { openai: ["openai/*", "openai-codex/*"], muse: ["muse-code/*"] };
	const choice = selectDistinctReviewerModel(
		"openai-codex/gpt-6.2-sol",
		["openai-codex/gpt-6-luna", "muse-code/muse-spark-1.3"],
		rules,
	);
	expect(choice.model).toBe("muse-code/muse-spark-1.3");
	expect(choice.tried[0]?.reason).toContain("same family openai");
	let refused: unknown;
	try {
		selectDistinctReviewerModel("unregistered/builder", ["unregistered/reviewer"], rules);
	} catch (error) {
		refused = error;
	}
	expect(refused).toBeInstanceOf(Error);
	if (refused instanceof Error) expect(refused.message).toContain("unregistered/reviewer");
	if (typeof refused === "object" && refused !== null && "code" in refused) {
		expect(refused.code).toBe("ROUTE_NO_DISTINCT_REVIEWER");
	} else {
		throw new Error("unknown builder family should refuse with a code");
	}
});
