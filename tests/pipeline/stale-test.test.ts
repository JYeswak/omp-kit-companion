/**
 * PIPESTALETEST1 (ompkit-y011g): a pipeline builder may only edit the bead's declared paths, so a change that makes an
 * EXISTING test outside them stale cannot be fixed by it. Before the reviewer spawns the driver selects the tests the
 * candidate's changed paths affect and runs the selected tests outside the owned paths in a checkout at the candidate:
 * a failing one goes back to the builder as rework with its path added to the owned paths and the reservation (moved
 * to the rework builder label); a green selection goes to review; another holder on the stale test refuses
 * BLOCKED:reservation.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

// Dynamic on purpose: the specifier is runtime-selected so the planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineExports;

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** Role spawns the driver made for a bead: the fake omp logs every call with its `--agent-name`. The builder prefix
 * matches its first label and every rework label (`...-r1`). */
function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;
}

const PIN_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("pins the original src/data.txt", () => {
	expect(readFileSync("src/data.txt", "utf8")).toBe("original\\n");
});
`;
const GREEN_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("reads src/data.txt without pinning its old bytes", () => {
	expect(readFileSync("src/data.txt", "utf8").length).toBeGreaterThan(0);
});
`;

/** Parent commit carries src/data.txt and one existing test that names it; the bead owns src/data.txt only (plus its
 * own test path and fragment, which the fake builder writes). */
const FILES = (testPath: string, body: string): Record<string, string> => ({
	"src/data.txt": "original\n",
	[testPath]: body,
});
const OWNED = "src/data.txt tests/own.test.txt changelog.d/st1.md";

test("a candidate that breaks an unowned selected test is sent back as rework with that test added to its owned paths and reserved under the builder, and a candidate with all selected tests green goes to review", async () => {
	// Broken unowned selected test -> rework before any reviewer spawns.
	const h = await makeHarness({ files: FILES("tests/pins.test.ts", PIN_TEST) });
	h.mkBead("kit-st1", { paths: OWNED });
	const row = join(h.dir, "br-kit-st1.json");
	const rows = JSON.parse(readFileSync(row, "utf8")) as { description: string }[];
	rows[0]!.description += "\nEXISTING TESTS THAT PIN THIS: tests/pins.test.ts is re-pinned by this fixture.\n";
	writeFileSync(row, JSON.stringify(rows));
	const packets = join(h.dir, "builder-packets.jsonl");
	const done = await h.run("run", flags(h, "kit-st1"), { OMP_BUILDER_PACKET_LOG: packets });
	const ledger = ledgerOf(h, "kit-st1");
	const events = ledger.events.join("\n");
	expect(typeof mod.pipelineCommand).toBe("function");
	expect(events).toContain("stale test refused before review");
	expect(events).toContain("tests/pins.test.ts");
	expect(events).toContain("stale test added to the owned paths");
	// The stale test joined the run's owned paths and the rework builder's reservation (r1 label).
	expect(ledger.paths).toContain("tests/pins.test.ts");
	expect(ledger.reservation.paths).toContain("tests/pins.test.ts");
	expect(events).toContain("under TestSeat-builder-kit-st1-r1");
	// The rework builder was told the failing test and its output, and owns it now.
	const builderPackets = readFileSync(packets, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { ownedPaths?: string[]; gateContract?: string });
	expect(builderPackets.length).toBeGreaterThanOrEqual(2);
	const first = builderPackets[0]!, rework = builderPackets[1]!;
	expect(first.ownedPaths ?? []).not.toContain("tests/pins.test.ts");
	expect(rework.ownedPaths ?? []).toContain("tests/pins.test.ts");
	expect(rework.gateContract ?? "").toContain("STALE_TEST");
	expect(rework.gateContract ?? "").toContain("tests/pins.test.ts");
	expect(rework.gateContract ?? "").toContain("original"); // the assertion's output rides the rework reason
	// After the rework the candidate went to review and closed.
	expect(spawns(h, "kit-st1", "reviewer")).toBe(1);
	expect(String(done.data["state"]).split(" ")[0]).toBe("CLOSED");
	expect(existsSync(join(h.repo, "tests/pins.test.ts"))).toBe(true); // the stale test landed with the change

	// Green unowned selected test -> no rework; the first candidate goes to review.
	const g = await makeHarness({ files: FILES("tests/green.test.ts", GREEN_TEST) });
	g.mkBead("kit-st2", { paths: "src/data.txt tests/own.test.txt changelog.d/st2.md" });
	const green = await g.run("run", flags(g, "kit-st2"));
	const greenLedger = ledgerOf(g, "kit-st2");
	expect(greenLedger.events.join("\n")).not.toContain("stale test");
	expect(greenLedger.paths).not.toContain("tests/green.test.ts");
	expect(spawns(g, "kit-st2", "builder")).toBe(1);
	expect(spawns(g, "kit-st2", "reviewer")).toBe(1);
	expect(String(green.data["state"]).split(" ")[0]).toBe("CLOSED");
}, fixtureDeadlineS(420) * 1000);

/** One writer per file: another holder on the stale test refuses the rework reservation with BLOCKED:reservation. */
test("a stale selected test held by another seat refuses the reservation as BLOCKED:reservation", async () => {
	const h = await makeHarness({ files: FILES("tests/pins.test.ts", PIN_TEST) });
	h.mkBead("kit-st3", { paths: OWNED });
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(kit, `#!/bin/sh
{ echo "omp-kit $*"; echo; } | tr '\\n' '~' | sed 's/~~$/~/' >> "${h.dir}/kit.log"; echo >> "${h.dir}/kit.log"
case "$1" in
	reserve)
		for a in "$@"; do case "$a" in *tests/pins.test.ts) echo '{"ok":false,"data":{"overall":"REFUSED"},"errors":[{"code":"RESERVATION_CONFLICT","message":"held by OtherSeat"}]}' >&2; exit 1;; esac; done
		;;
esac
exec "${h.bin}/omp-kit.base" "$@"
`, { mode: 0o755 });
	const refused = await h.run("run", flags(h, "kit-st3"));
	expect(refused.data["state"]).toBe("BLOCKED:reservation");
	const events = ledgerOf(h, "kit-st3").events.join("\n");
	expect(events).toContain("stale test refused before review");
	expect(spawns(h, "kit-st3", "reviewer")).toBe(0);
	expect(spawns(h, "kit-st3", "builder")).toBe(1);
}, fixtureDeadlineS(300) * 1000);
