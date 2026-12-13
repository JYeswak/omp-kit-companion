/**
 * LANDREWORK1: `omp-kit land --exact-parent` refuses a reviewed, replay-green candidate when the parent's
 * scripts/fresh-gate.sh goes RED on it (LAND_PUBLICATION_REFUSED, an affected test failed). That is a build problem,
 * the same class as a reviewer REWORK, so the bead goes back to a builder that is told which tests failed, counted
 * against the rework budget. Every other land refusal stays terminal, but its whole errors[] (code, message,
 * remediation) reaches the ledger and the result, never a 240-character slice.
 * The module is runtime-selected (PIPELINE_MODULE, see tests/pipeline/harness.ts): a planted box points it at the
 * parent commit's bead-pipeline.ts, which ends this run BLOCKED:land-1 and cuts the cause.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "../pipeline/harness.ts";
import type { Harness } from "../pipeline/harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const FLAGS = (h: Harness, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

const FAILING_TEST = "widget renders the label";

/** What `omp-kit land --json` prints when the parent's fresh gate refuses the exact candidate. */
function freshGateRefusal(verdict: string): string {
	return JSON.stringify({
		ok: false,
		tool_version: "0.2.169",
		data: { overall: "REFUSED", check: { reason: "not_started" } },
		errors: [{
			code: "LAND_PUBLICATION_REFUSED",
			message: `The exact candidate 0123456789ab did not pass scripts/fresh-gate.sh: ${verdict}`,
			remediation: "Fix the failing check in the commit (scripts/fresh-gate.sh --commit SHA shows it) and rebuild the reviewed commit; nothing was created or published.",
		}],
	});
}

/** The first `refusals` land calls print `body` and exit 1; later ones go to the harness's landing stub. Each call's candidate is logged. */
function refuseLands(h: Harness, body: string, refusals: number): string {
	const base = join(h.bin, "omp-kit.base");
	renameSync(join(h.bin, "omp-kit"), base);
	const candidates = join(h.dir, "land-candidates.log");
	const count = join(h.dir, "land-refusals.count");
	const refusal = join(h.dir, "land-refusal.json");
	writeFileSync(refusal, body);
	writeFileSync(
		join(h.bin, "omp-kit"),
		`#!/bin/sh
if [ "$1" != "land" ]; then exec "${base}" "$@"; fi
n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${count}"
echo "$3" >> "${candidates}"
if [ "$n" -le ${String(refusals)} ]; then cat "${refusal}"; exit 1; fi
exec "${base}" "$@"
`,
	);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
	return candidates;
}

/** The driver's diagnostic rerun of the fresh gate: bun's `(fail)` lines on stdout, the verdict on stderr, rc 1. */
function installFreshGate(h: Harness): { script: string; log: string } {
	const script = join(h.dir, "fresh-gate-stub.sh");
	const log = join(h.dir, "fresh-gate.log");
	writeFileSync(
		script,
		`#!/bin/sh
echo "$*" >> "${log}"
echo "tests/cli/widget.test.ts:"
echo "(fail) ${FAILING_TEST} [3.20ms]"
echo "(fail) ${FAILING_TEST} [3.20ms]"
echo "(fail) widget survives an empty label"
echo "FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused" >&2
exit 1
`,
	);
	return { script, log };
}

/** Keep every rework builder's prompt: the rework reason is the only thing it is told about the failure. */
function captureReworkPrompts(h: Harness): string {
	const dir = join(h.dir, "rework-prompts");
	const base = join(h.bin, "omp.base");
	renameSync(join(h.bin, "omp"), base);
	writeFileSync(
		join(h.bin, "omp"),
		`#!/bin/sh
mkdir -p "${dir}"
label=""; prev=""; prompt=""
for a in "$@"; do
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	case "$a" in @*) prompt="\${a#@}";; esac
	prev="$a"
done
case "$label" in
*-builder-*-r[0-9]) [ -f "$prompt" ] && cp "$prompt" "${dir}/$label.md";;
esac
exec "${base}" "$@"
`,
	);
	chmodSync(join(h.bin, "omp"), 0o755);
	return dir;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function lines(path: string): string[] {
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "") : [];
}

test("a fresh-gate RED at land sends the bead back to the builder with the failing tests named; the rebuilt candidate lands and closes", async () => {
	const h = await makeHarness();
	const candidates = refuseLands(h, freshGateRefusal("FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused"), 1);
	const gate = installFreshGate(h);
	const prompts = captureReworkPrompts(h);
	h.mkBead("kit-lr1");

	const out = await h.run("run", FLAGS(h, "kit-lr1"), { PIPELINE_FRESH_GATE: gate.script });
	expect(out.data["state"]).toBe("CLOSED");

	// Two lands: the first candidate was refused, the rebuilt one is a different commit and lands.
	const landed = lines(candidates);
	expect(landed.length).toBe(2);
	expect(landed[1]).not.toBe(landed[0]);
	// The failing tests came from a rerun of the gate on exactly the refused candidate.
	expect(lines(gate.log).length).toBe(1);
	expect(lines(gate.log)[0]).toContain(`--commit ${landed[0] ?? "?"}`);

	// The builder was told which tests failed, once each, and nothing about it was cut off.
	const reworkPrompt = readdirSync(prompts).map((name) => readFileSync(join(prompts, name), "utf8"));
	expect(reworkPrompt.length).toBe(1);
	expect(reworkPrompt[0]).toContain(FAILING_TEST);
	expect(reworkPrompt[0]).toContain("widget survives an empty label");
	expect(reworkPrompt[0]?.split(FAILING_TEST).length).toBe(2);

	// It is a rework in the ledger and on the tracker, and the new candidate was reviewed again.
	const ledger = ledgerOf(h, "kit-lr1");
	expect(ledger.attempt).toBe(2);
	expect(ledger.parent).toBe(h.parent);
	const reworks = ledger.reparents.filter((entry) => entry.outcome === "rework");
	expect(reworks.length).toBe(1);
	expect(reworks[0]?.reason).toContain(FAILING_TEST);
	expect(reworks[0]?.fromCandidate).toBe(landed[0] ?? "?");
	expect(h.calls("br").some((line) => line.includes("update kit-lr1 --status rework"))).toBe(true);
	expect(h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes("-reviewer-")).length).toBe(2);
}, fixtureDeadlineS(240) * 1000);

test("a fresh gate that stays RED after every rebuild spends the rework budget and ends BLOCKED:land-fresh-gate-red", async () => {
	const h = await makeHarness();
	const candidates = refuseLands(h, freshGateRefusal("FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused"), 99);
	const gate = installFreshGate(h);
	h.mkBead("kit-lr2");

	const out = await h.run("run", FLAGS(h, "kit-lr2"), { PIPELINE_FRESH_GATE: gate.script });
	expect(out.data["state"]).toBe("BLOCKED:land-fresh-gate-red");
	expect(String(out.data["detail"])).toMatch(/rework budget is spent/);
	expect(String(out.data["detail"])).toContain(FAILING_TEST);
	// Two reworks, then the third RED has none left.
	expect(lines(candidates).length).toBe(3);
	const ledger = ledgerOf(h, "kit-lr2");
	expect(ledger.shas.landed).toBeNull();
	expect(ledger.attempt).toBe(3);
}, fixtureDeadlineS(360) * 1000);

test("a land refusal that is not a fresh-gate RED stays terminal and keeps its whole errors[] in the result and the ledger", async () => {
	const h = await makeHarness();
	const message = `The exact candidate could not be gated on this machine: ${"disk and load details ".repeat(30)}END-OF-THE-LONG-MESSAGE`;
	const remediation = "The reviewer asked for a different base; REMEDIATION-TAIL-MARKER";
	const candidates = refuseLands(h, JSON.stringify({ ok: false, data: {}, errors: [{ code: "LAND_ORIGIN_UNAVAILABLE", message, remediation }] }), 99);
	const gate = installFreshGate(h);
	h.mkBead("kit-lr3");

	const out = await h.run("run", FLAGS(h, "kit-lr3"), { PIPELINE_FRESH_GATE: gate.script });
	expect(out.data["state"]).toBe("BLOCKED:land-1");
	expect(message.length).toBeGreaterThan(600);
	const detail = String(out.data["detail"]);
	expect(detail).toContain("LAND_ORIGIN_UNAVAILABLE");
	expect(detail).toContain("END-OF-THE-LONG-MESSAGE");
	expect(detail).toContain("REMEDIATION-TAIL-MARKER");
	expect(ledgerOf(h, "kit-lr3").events.some((line) => line.includes("END-OF-THE-LONG-MESSAGE") && line.includes("REMEDIATION-TAIL-MARKER"))).toBe(true);
	// Not a build problem: no rework, no gate rerun, one land.
	expect(lines(candidates).length).toBe(1);
	expect(lines(gate.log).length).toBe(0);
	expect(ledgerOf(h, "kit-lr3").attempt).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("a fresh gate refused heavy admission never judged the commit: terminal, no rework", async () => {
	const h = await makeHarness();
	const candidates = refuseLands(h, freshGateRefusal("FRESH-GATE: RED: heavy refused admission for tests (exit 75); the heavy line above names the reason"), 99);
	const gate = installFreshGate(h);
	h.mkBead("kit-lr4");

	const out = await h.run("run", FLAGS(h, "kit-lr4"), { PIPELINE_FRESH_GATE: gate.script });
	expect(out.data["state"]).toBe("BLOCKED:land-1");
	expect(String(out.data["detail"])).toContain("heavy refused admission");
	expect(lines(candidates).length).toBe(1);
	expect(lines(gate.log).length).toBe(0);
}, fixtureDeadlineS(120) * 1000);
