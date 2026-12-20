/**
 * PACKETPLANT1: a bead description's named field lines (paths:, plant-parent:) end the
 * section in progress, so the packet's `what` is the bead's own contract and never a
 * field line.
 *
 * Measured 2026-12-19: ADMITPLANT1's harness writes `plant-parent: work.txt one` under
 * WHAT (tests/pipeline/harness.ts:118), and the parser joined it into the builder
 * packet's what ("test bead ompkit-pb-context plant-parent: work.txt one"), failing
 * PACKETCTX1 in tests/pipeline/packet-budget.test.ts on main's own tree e5810b79.
 */
import { expect, test } from "bun:test";
import type * as PacketModule from "../../src/bead-packet.ts";

// Runtime-selected: the planted box sets PACKET_MODULE to the parent commit's bead-packet.ts.
const mod = (await import(process.env["PACKET_MODULE"] ?? "../../src/bead-packet.ts")) as typeof PacketModule;

test("PACKETPLANT1 a plant-parent line ends the WHAT section and stays out of the context", () => {
	const parsed = mod.packetContextFromDescription([
		"WHAT: test bead ompkit-pb-context",
		"plant-parent: work.txt one",
		"",
		"paths: work.txt src/work.txt tests/work.test.txt changelog.d/pb-context.md",
		"",
		"WHY: a fixture-only pass does not authorize the mounted call.",
		"FIX: Bind the mounted receipt to the declared input.",
		"SCOPE: No provider effect and no production credentials.",
	].join("\n"));
	expect(parsed.what).toBe("test bead ompkit-pb-context");
	expect(parsed.why).toBe("a fixture-only pass does not authorize the mounted call.");
	expect(parsed.fix).toBe("Bind the mounted receipt to the declared input.");
	expect(parsed.scope).toBe("Scope: No provider effect and no production credentials.");
});
