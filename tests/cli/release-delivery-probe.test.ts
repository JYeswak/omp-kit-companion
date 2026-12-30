import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// RELNOTES2 (ompkit-zum7i.275.2): runtime-delivery probe for window keys and
// agent_state support in an installed tree. The specifier is selected at
// runtime by scripts/plant-parent.sh (RELCLAIMS) so the parent module can be
// exercised.
type RuntimeDeliveryMarker = { window_keys: boolean; agent_state: boolean };
type RuntimeDeliveryProbeResult = {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	tree: string;
	marker: string;
	reasons: string[];
	delivered: RuntimeDeliveryMarker | null;
};
type ReleaseClaimsModule = {
	probeRuntimeDelivery?: (installedTree: string) => RuntimeDeliveryProbeResult;
};
const MODULE = process.env.RELCLAIMS ?? "../../src/release-claims.ts";
const mod = (await import(MODULE)) as ReleaseClaimsModule;
function probe(installedTree: string): RuntimeDeliveryProbeResult {
	if (!mod.probeRuntimeDelivery) throw new Error(`RELNOTES2: ${MODULE} exposes no probeRuntimeDelivery (the parent module)`);
	return mod.probeRuntimeDelivery(installedTree);
}

function installedTree(root: string, label: string, marker?: unknown): string {
	const tree = join(root, label, "releases", "0.9.6");
	mkdirSync(join(tree, "bin"), { recursive: true });
	writeFileSync(join(tree, "bin", "omp-kit"), "#!/bin/sh\n");
	if (marker !== undefined) writeFileSync(join(tree, "runtime-delivery.json"), JSON.stringify(marker));
	return tree;
}

test("PROBE: installed tree with window_keys and agent_state markers is accepted", () => {
	const owned = ownedTmp("release-delivery-present");
	const tree = installedTree(owned.path, "with-key", { window_keys: true, agent_state: true });
	const result = probe(tree);
	expect(result.status).toBe("ACCEPTED");
	expect(result.accepted).toBe(true);
	expect(result.reasons).toEqual([]);
	expect(result.delivered).toEqual({ window_keys: true, agent_state: true });
	expect(result.tree).toBe(tree);
	expect(result.marker).toBe(join(tree, "runtime-delivery.json"));
}, fixtureDeadlineS(60) * 1000);

test("PROBE: installed tree without the window_keys marker is refused", () => {
	const owned = ownedTmp("release-delivery-absent");
	const tree = installedTree(owned.path, "without-key", { agent_state: true });
	const result = probe(tree);
	expect(result.status).toBe("REFUSED");
	expect(result.accepted).toBe(false);
	expect(result.reasons).toContain("runtime-delivery marker does not declare window_keys support");
	expect(result.delivered).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("PROBE: installed tree without the marker file or without agent_state is refused", () => {
	const owned = ownedTmp("release-delivery-refusals");
	const noMarker = installedTree(owned.path, "no-marker");
	const missing = probe(noMarker);
	expect(missing.status).toBe("REFUSED");
	expect(missing.accepted).toBe(false);
	expect(missing.reasons).toContain("runtime-delivery marker is missing: runtime-delivery.json");

	const noAgentState = installedTree(owned.path, "no-agent-state", { window_keys: true });
	const refused = probe(noAgentState);
	expect(refused.status).toBe("REFUSED");
	expect(refused.reasons).toContain("runtime-delivery marker does not declare agent_state support");

	const malformed = installedTree(owned.path, "malformed");
	writeFileSync(join(malformed, "runtime-delivery.json"), "{not json");
	expect(probe(malformed).reasons).toContain("runtime-delivery marker is unreadable or not valid JSON");
}, fixtureDeadlineS(60) * 1000);
