/** PIPELINE_ROLE_TTSR (ompkit-v2z09): the role overlay's TTSR interrupt mode. */
import { expect, test } from "bun:test";
import {
	applyRoleTtsrMode,
	DEFAULT_ROLE_TTSR_MODE,
	normalizeLedger,
	PipelineRefusal,
	resolveRoleTtsr,
	roleOverlayYaml,
	type RoleTtsrMode,
} from "../../src/bead-pipeline.ts";
import type { PacketRole } from "../../src/bead-packet.ts";

function refusalCode(fn: () => unknown): string | null {
	try {
		fn();
	} catch (error) {
		if (error instanceof PipelineRefusal) return error.code;
		throw error;
	}
	return null;
}

test("warn mode overlay carries warn and the ledger records the mode", () => {
	// Defaults: unset or empty means interrupt (the status quo ante).
	expect(resolveRoleTtsr({})).toBe("interrupt");
	expect(resolveRoleTtsr({ PIPELINE_ROLE_TTSR: "" })).toBe("interrupt");
	expect(resolveRoleTtsr({ PIPELINE_ROLE_TTSR: "interrupt" })).toBe("interrupt");
	expect(DEFAULT_ROLE_TTSR_MODE).toBe("interrupt");
	// The trial arm: warn.
	expect(resolveRoleTtsr({ PIPELINE_ROLE_TTSR: "warn" })).toBe("warn");

	// The overlay is one setting rendered per role.
	const warn = roleOverlayYaml("warn");
	expect(warn).toContain("mode: warn");
	expect(warn).not.toContain("interrupt");
	expect(warn).toMatch(/continuationModes: \[\]/);
	const def = roleOverlayYaml();
	expect(def).toContain("mode: interrupt");
	expect(roleOverlayYaml("interrupt")).toContain("mode: interrupt");

	// The ledger records which mode each role ran under.
	const holders: Record<PacketRole, { ttsrMode: RoleTtsrMode | null }> = {
		builder: { ttsrMode: null },
		reviewer: { ttsrMode: null },
		verifier: { ttsrMode: null },
	};
	const overlay = applyRoleTtsrMode({ roles: holders }, "builder", "warn");
	expect(overlay).toContain("mode: warn");
	expect(holders.builder.ttsrMode).toBe("warn");

	// Old ledgers forward-fill instead of breaking.
	const old = {
		boxes: [],
		evidence: [],
		reservation: { holder: "seat", paths: [], released: true },
		snapshots: [],
		reparents: [],
		roles: {
			builder: { workspace: null, sawBuilderResult: false, maxTokens: null },
			reviewer: { workspace: null, sawBuilderResult: false, maxTokens: null },
			verifier: { workspace: null, sawBuilderResult: false, maxTokens: null },
		},
	} as unknown as Parameters<typeof normalizeLedger>[0];
	expect(normalizeLedger(old).roles.builder.ttsrMode).toBeNull();
});

test("refuses unknown PIPELINE_ROLE_TTSR values", () => {
	for (const value of ["bogus", "WARN", "off"]) {
		expect(refusalCode(() => resolveRoleTtsr({ PIPELINE_ROLE_TTSR: value }))).toBe("INVALID_ROLE_TTSR");
	}
	// Deliberate invalid arm: the overlay must refuse it, never render it.
	const bogusArm: RoleTtsrMode = "bogus" as unknown as RoleTtsrMode;
	expect(refusalCode(() => roleOverlayYaml(bogusArm))).toBe("INVALID_ROLE_TTSR");
});
