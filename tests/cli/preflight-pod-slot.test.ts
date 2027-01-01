import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { preflightBead } from "../../src/preflight.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const scratch = ownedTmp("preflight-pod-slot");
const base = scratch.path;
afterAll(() => scratch.cleanup());

test("POD_SLOT_CANDIDATE: manual claim refuses a candidate pod slot unless the bead is its admission test, and fails closed on missing pods or unknown admission", async () => {
	const rosterPath = join(base, "podslot-roster.json");
	const writeRoster = (roster: unknown) => writeFileSync(rosterPath, JSON.stringify(roster));
	const makeBead = (labels: string[] = []) => ({
		id: "kit-63184", status: "open", assignee: null, updated_at: "2026-11-30T00:00:00Z", labels,
		acceptance_criteria: "- [ ] [a] [build] done\n",
	});
	const readFor = (row: unknown) => async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [row];
		if (args[0] === "list") return [];
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	const env = { OMP_KIT_FLEET_ROSTER: rosterPath };
	const actor = "TurquoisePuma-w3";
	writeRoster({ pods: { "skill-library-growth": { workers: { 3: { actor, admission: "candidate", admission_evidence: null } } } } });
	const before = readFileSync(rosterPath, "utf8");
	const candidate = await preflightBead("claim", base, "kit-63184", { actor, env, read: readFor(makeBead()) });
	expect(candidate.ok).toBe(false);
	expect(candidate.findings.map(f => f.code)).toContain("POD_SLOT_CANDIDATE");
	expect(readFileSync(rosterPath, "utf8")).toBe(before);
	const admissionTest = await preflightBead("claim", base, "kit-63184", { actor, env, read: readFor(makeBead(["admission-test"])) });
	expect(admissionTest.findings.map(f => f.code)).not.toContain("POD_SLOT_CANDIDATE");
	writeRoster({ pods: { "skill-library-growth": { workers: { 3: { actor, admission: "admitted" } } } } });
	const admitted = await preflightBead("claim", base, "kit-63184", { actor, env, read: readFor(makeBead()) });
	expect(admitted.findings.map(f => f.code)).not.toContain("POD_SLOT_CANDIDATE");
	writeRoster({ pods: {} });
	const missingPods = await preflightBead("claim", base, "kit-63184", { actor, env, read: readFor(makeBead()) });
	expect(missingPods.findings.map(f => f.code)).toContain("POD_SLOT_CANDIDATE");
	writeRoster({ pods: { "skill-library-growth": { workers: { 3: { actor, admission: "mystery" } } } } });
	const unknown = await preflightBead("claim", base, "kit-63184", { actor, env, read: readFor(makeBead()) });
	expect(unknown.findings.map(f => f.code)).toContain("POD_SLOT_CANDIDATE");
});
