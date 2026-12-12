/**
 * LANDCLASS1 (ompkit-l3ery): two refusals `omp-kit land` prints must not end a reviewed candidate BLOCKED:land-1.
 *   - BOARD_UNREACHABLE (a Board blip, gone within minutes) defers at LANDING; the candidate and the APPROVE stay and the next
 *     tick lands and closes it.
 *   - The fresh gate's step form of RED ("RED <label> producer_rc=<n>", not only "FRESH-GATE: RED") goes back to a builder.
 * An unrelated refusal keeps its terminal BLOCKED:land-<rc>.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where both refusals end BLOCKED:land-1.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function spawns(h: Harness, bead: string, role: "builder" | "reviewer"): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes(`-${role}-${bead}`)).length;
}

/** Land call n prints `texts[n-1]` and exits 1 (a blank entry passes); calls past the list go to the harness's landing stub. */
function refuseLands(h: Harness, texts: string[]): void {
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.dir, "script-land.txt"), `${texts.join("\n")}\n`);
	writeFileSync(
		kit,
		`#!/bin/sh
if [ "$1" = "land" ]; then
	echo "$*" >> "${h.dir}/wrap-land.log"
	n=$(wc -l < "${h.dir}/wrap-land.log" | tr -d ' ')
	line=$(sed -n "\${n}p" "${h.dir}/script-land.txt")
	if [ -n "$line" ]; then printf '%s\\n' "$line"; exit 1; fi
fi
exec "${join(h.bin, "omp-kit.base")}" "$@"
`,
	);
	chmodSync(kit, 0o755);
}

/** A fresh-gate rerun that names a failing case, as a real RED does, so the run still reaches the rework builder. */
function installFreshGate(h: Harness): string {
	const script = join(h.dir, "fresh-gate-stub.sh");
	writeFileSync(script, `#!/bin/sh\necho "tests/cli/widget.test.ts:"\necho "(fail) widget renders the label [3.20ms]"\necho "RED focused producer_rc=1" >&2\nexit 1\n`);
	return script;
}

const refusal = (code: string, message: string): string => JSON.stringify({ ok: false, errors: [{ code, message }] });

const BOARD = refusal(
	"BOARD_UNREACHABLE",
	"BOARD_UNREACHABLE: The Board could not be read (TimeoutError: The operation timed out.); the last-good snapshot is 271 s old, and a snapshot never admits a land",
);
const STEP_RED = refusal(
	"LAND_PUBLICATION_REFUSED",
	"The exact candidate 05a8d224 did not pass scripts/fresh-gate.sh: RED focused producer_rc=1 (test output mentions CONVERGE_REF_LOCKED)",
);

test("a Board blip at land defers at LANDING and the next tick lands the kept, reviewed candidate", async () => {
	const h = await makeHarness();
	h.mkBead("kit-lc1");
	refuseLands(h, [BOARD]);

	const first = await h.run("run", flags(h, "kit-lc1"));
	expect(first.data["state"]).toBe("DEFERRED:board-unavailable");
	const held = ledgerOf(h, "kit-lc1");
	expect(held.deferredFrom).toBe("LANDING");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.roles.reviewer.outcome).toBe("APPROVE");

	const done = await h.run("run", flags(h, "kit-lc1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(ledgerOf(h, "kit-lc1").shas.candidate).toBe(held.shas.candidate);
	expect(spawns(h, "kit-lc1", "builder")).toBe(1);
	expect(spawns(h, "kit-lc1", "reviewer")).toBe(1);
}, fixtureDeadlineS(240) * 1000);

test("the fresh gate's step form of RED goes back to a builder instead of ending BLOCKED:land-1", async () => {
	const h = await makeHarness();
	h.mkBead("kit-lc2");
	refuseLands(h, [STEP_RED]);
	const gate = installFreshGate(h);

	const out = await h.run("run", flags(h, "kit-lc2"), { PIPELINE_FRESH_GATE: gate });
	expect(out.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-lc2", "builder")).toBe(2);
	const reworks = ledgerOf(h, "kit-lc2").reparents.filter((entry) => entry.outcome === "rework");
	expect(reworks.length).toBe(1);
	expect(reworks[0]?.reason).toContain("widget renders the label");
	expect(reworks[0]?.reason).toContain("RED focused producer_rc=1");
}, fixtureDeadlineS(300) * 1000);

test("a land refused with an unrelated text still ends BLOCKED:land-1", async () => {
	const h = await makeHarness();
	h.mkBead("kit-lc3");
	refuseLands(h, [refusal("LAND_MESSAGE_INVALID", "the commit subject must end with a test tag")]);

	const out = await h.run("run", flags(h, "kit-lc3"));
	expect(out.data["state"]).toBe("BLOCKED:land-1");
	expect(spawns(h, "kit-lc3", "builder")).toBe(1);
}, fixtureDeadlineS(240) * 1000);
