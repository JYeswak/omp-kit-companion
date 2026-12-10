/**
 * LANDAB1 (ompkit-ruzff): a land's fresh-gate RED caused by host load must not
 * send a correct change back to a builder. The driver reruns the gate on the
 * candidate and A/Bs each failing file at the CLEAN parent before any rework:
 * (b) a GREEN rerun retries the whole land once on the same candidate
 * (`landRetries`, max 1); (c) every name failing at both is `environment`
 * (DEFERRED:land-env, land retried alone, no rebuild); any name passing at the
 * parent is a `regression` (a rework as before, with the parent pass in the
 * reason). A rerun with no (fail) line, a parent that cannot be run, or a name
 * without a provable parent failure stays today's rework (`unclassified`).
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so
 * scripts/plant-parent.sh points these same tests at the parent commit's
 * src/bead-pipeline.ts, where every case below sends the bead to a builder:
 * the `land-ab` tests fail there (the planted proof) while the
 * `land-ab-fallback` rework-shape tests still hold.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const FLAGS = (h: Harness, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

/** What `omp-kit land --json` prints when the land's fresh gate refuses the exact candidate. */
function landRefusal(extra: string): string {
	return JSON.stringify({
		ok: false,
		tool_version: "0.2.169",
		data: { overall: "REFUSED", check: { reason: "not_started" } },
		errors: [{
			code: "LAND_PUBLICATION_REFUSED",
			message: `The exact candidate 0123456789ab did not pass scripts/fresh-gate.sh: FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused${extra}`,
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

/** A gate stub that always answers `body` (logging its args); never run at the parent. */
function installGate(h: Harness, body: string): { script: string; log: string } {
	const script = join(h.dir, "fresh-gate-stub.sh");
	const log = join(h.dir, "fresh-gate.log");
	writeFileSync(script, `#!/bin/sh\necho "$*" >> "${log}"\n${body}`);
	return { script, log };
}

const GREEN_GATE = "exit 0\n";

const redGate = (file: string, name: string): string =>
	`echo "${file}:"\necho "(fail) ${name} [1.10ms]"\necho "FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused" >&2\nexit 1\n`;

const RED_NO_FAIL_GATE = `echo "FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused" >&2\nexit 1\n`;

/**
 * PIPELINE_BUN stub. Prints the (fail) lines named by BUN_FAILS (one test name
 * per line) for the failing file and exits 1, else exits 0. Refuses loudly
 * when the parent checkout is not clean: the driver's reset+clean must have
 * removed the candidate's test overlay before the run.
 */
function installBun(h: Harness): string {
	const script = join(h.dir, "bun-stub.sh");
	writeFileSync(
		script,
		`#!/bin/sh
if grep -rq 'pipeline build' --exclude-dir=.git . 2>/dev/null; then
echo "(fail) parent checkout is not clean (candidate overlay leaked)"
exit 1
fi
if [ -n "\${BUN_FAILS:-}" ]; then
printf '%s\\n' "$BUN_FAILS" | while IFS= read -r name; do
[ -n "$name" ] && echo "(fail) $name"
done
exit 1
fi
exit 0
`,
	);
	chmodSync(script, 0o755);
	return script;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function lines(path: string): string[] {
	return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "") : [];
}

function builders(h: Harness): number {
	return h.calls("omp").filter((line) => line.includes("-builder-")).length;
}

function brLog(h: Harness): string {
	try {
		return readFileSync(join(h.dir, "br.log"), "utf8");
	} catch {
		return "";
	}
}

test("land-ab unreproducible: a RED land whose rerun is GREEN retries the whole land once on the same candidate and closes", async () => {
	const h = await makeHarness();
	const candidates = refuseLands(h, landRefusal("\n(fail) ab flaky widget [2.10ms]"), 1);
	const gate = installGate(h, GREEN_GATE);
	h.mkBead("kit-abu");

	const out = await h.run("run", FLAGS(h, "kit-abu"), { PIPELINE_FRESH_GATE: gate.script });
	expect(out.data["state"]).toBe("CLOSED");

	// One land retry on the same candidate: two land calls, one commit.
	const landed = lines(candidates);
	expect(landed.length).toBe(2);
	expect(landed[1]).toBe(landed[0]);
	// The retry is counted, and the rerun ran once on the refused candidate.
	const ledger = ledgerOf(h, "kit-abu");
	expect(ledger.landRetries).toBe(1);
	expect(lines(gate.log).length).toBe(1);
	expect(lines(gate.log)[0]).toContain(`--commit ${landed[0] ?? "?"}`);
	// No builder was ever told: one build, no rework, no re-review.
	expect(builders(h)).toBe(1);
	expect(ledger.reparents.filter((entry) => entry.outcome === "rework").length).toBe(0);
	// The ledger and a bead comment record the land names, both loads, and the GREEN rerun.
	const log = brLog(h);
	expect(log).toContain("unreproducible");
	expect(log).toContain("ab flaky widget");
	expect(log).toContain("load 0.5 on 4 cores");
}, fixtureDeadlineS(240) * 1000);

test("land-ab environment: every name failing at the clean parent defers land-env with no builder call, and the next tick lands it", async () => {
	const h = await makeHarness({ files: { "tests/pipeline/ab-env.test.ts": "// ab-env: fails under load at the parent too\n" } });
	const candidates = refuseLands(h, landRefusal(""), 1);
	const gate = installGate(h, redGate("tests/pipeline/ab-env.test.ts", "ab env widget"));
	const bun = installBun(h);
	h.mkBead("kit-abe");
	const extra = { PIPELINE_FRESH_GATE: gate.script, PIPELINE_BUN: bun, BUN_FAILS: "ab env widget" };

	const first = await h.run("run", FLAGS(h, "kit-abe"), extra);
	expect(first.data["state"]).toBe("DEFERRED:land-env");
	const held = ledgerOf(h, "kit-abe");
	expect(held.deferredFrom).toBe("LANDING");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.attempt).toBe(1);
	expect(held.landRetries ?? 0).toBe(0);
	expect(held.reparents.filter((entry) => entry.outcome === "rework").length).toBe(0);
	expect(builders(h)).toBe(1);
	// Its comment names the shared failures, so a later tick retries.
	const log = brLog(h);
	expect(log).toContain("land-ab environment");
	expect(log).toContain("ab env widget");

	// The resume retries the land alone: no rebuild, no re-review, same candidate lands.
	const done = await h.run("run", FLAGS(h, "kit-abe"), extra);
	expect(done.data["state"]).toBe("CLOSED");
	expect(ledgerOf(h, "kit-abe").shas.candidate).toBe(held.shas.candidate);
	expect(builders(h)).toBe(1);
	expect(lines(candidates).length).toBe(2);
}, fixtureDeadlineS(300) * 1000);

test("land-ab-fallback none named: a rerun with no (fail) line is today's rework with no deferral and no retry", async () => {
	const h = await makeHarness();
	const candidates = refuseLands(h, landRefusal(""), 1);
	const gate = installGate(h, RED_NO_FAIL_GATE);
	h.mkBead("kit-abn");

	const out = await h.run("run", FLAGS(h, "kit-abn"), { PIPELINE_FRESH_GATE: gate.script });
	expect(out.data["state"]).toBe("CLOSED");
	expect(lines(candidates).length).toBe(2);

	const ledger = ledgerOf(h, "kit-abn");
	expect(ledger.landRetries ?? 0).toBe(0);
	const reworks = ledger.reparents.filter((entry) => entry.outcome === "rework");
	expect(reworks.length).toBe(1);
	expect(reworks[0]?.reason).toContain("none named");
	expect(builders(h)).toBe(2);
}, fixtureDeadlineS(240) * 1000);

test("land-ab-fallback no parent checkout: parent A/B unavailable is a rework, never a deferral", async () => {
	const h = await makeHarness();
	h.mkBead("kit-abp");
	// First land call removes the parent checkout the red-green proof made, then refuses; later lands go through.
	const base = join(h.bin, "omp-kit.base");
	renameSync(join(h.bin, "omp-kit"), base);
	const candidates = join(h.dir, "land-candidates.log");
	const count = join(h.dir, "land-refusals.count");
	const refusal = join(h.dir, "land-refusal.json");
	writeFileSync(refusal, landRefusal(""));
	writeFileSync(
		join(h.bin, "omp-kit"),
		`#!/bin/sh
if [ "$1" != "land" ]; then exec "${base}" "$@"; fi
n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${count}"
echo "$3" >> "${candidates}"
if [ "$n" -le 1 ]; then
python3 - "${h.resultDir}" "kit-abp" <<'PYEOF'
import json, os, shutil, sys
ledger = json.load(open(os.path.join(sys.argv[1], sys.argv[2] + ".json")))
for entry in ledger.get("checkouts", []):
    if entry.get("role") == "parent":
        shutil.rmtree(entry.get("path", ""), ignore_errors=True)
PYEOF
cat "${refusal}"; exit 1; fi
exec "${base}" "$@"
`,
	);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
	const gate = installGate(h, redGate("tests/cli/widget.test.ts", "widget renders the label"));
	const bun = installBun(h);

	const out = await h.run("run", FLAGS(h, "kit-abp"), { PIPELINE_FRESH_GATE: gate.script, PIPELINE_BUN: bun });
	expect(out.data["state"]).toBe("CLOSED");

	const ledger = ledgerOf(h, "kit-abp");
	expect(ledger.landRetries ?? 0).toBe(0);
	const reworks = ledger.reparents.filter((entry) => entry.outcome === "rework");
	expect(reworks.length).toBe(1);
	expect(reworks[0]?.reason).toContain("Parent A/B unavailable");
	expect(reworks[0]?.reason).toContain("widget renders the label");
	expect(String(out.data["state"])).not.toContain("DEFERRED");
}, fixtureDeadlineS(240) * 1000);

test("land-ab-fallback parent pass at a CLEAN parent is a regression, and the reason names the parent pass", async () => {
	const h = await makeHarness({ files: { "tests/pipeline/ab-pass.test.ts": "// ab-pass: green at the parent\n" } });
	const candidates = refuseLands(h, landRefusal(""), 1);
	const gate = installGate(h, redGate("tests/pipeline/ab-pass.test.ts", "ab passing widget"));
	const bun = installBun(h);
	h.mkBead("kit-abr");

	const out = await h.run("run", FLAGS(h, "kit-abr"), { PIPELINE_FRESH_GATE: gate.script, PIPELINE_BUN: bun });
	expect(out.data["state"]).toBe("CLOSED");
	expect(lines(candidates).length).toBe(2);

	const ledger = ledgerOf(h, "kit-abr");
	expect(ledger.landRetries ?? 0).toBe(0);
	const reworks = ledger.reparents.filter((entry) => entry.outcome === "rework");
	expect(reworks.length).toBe(1);
	expect(reworks[0]?.reason).toContain("ab passing widget");
	expect(reworks[0]?.reason).toContain("pass at the clean parent");
	expect(builders(h)).toBe(2);
}, fixtureDeadlineS(240) * 1000);

test("land-ab-fallback candidate-only file: a failing test absent at the parent is a regression, not environment", async () => {
	const h = await makeHarness();
	const candidates = refuseLands(h, landRefusal(""), 1);
	const gate = installGate(h, redGate("tests/pipeline/ab-only.test.ts", "ab only widget"));
	const bun = installBun(h);
	h.mkBead("kit-abo");

	const out = await h.run("run", FLAGS(h, "kit-abo"), { PIPELINE_FRESH_GATE: gate.script, PIPELINE_BUN: bun });
	expect(out.data["state"]).toBe("CLOSED");
	expect(lines(candidates).length).toBe(2);

	const ledger = ledgerOf(h, "kit-abo");
	expect(ledger.landRetries ?? 0).toBe(0);
	// A regression, not environment: a rework with no deferral, and no
	// unavailability (the parent ran; the file just is not there).
	const reworks = ledger.reparents.filter((entry) => entry.outcome === "rework");
	expect(reworks.length).toBe(1);
	expect(reworks[0]?.reason).toContain("ab only widget");
	expect(reworks[0]?.reason).not.toContain("Parent A/B");
	expect(builders(h)).toBe(2);
}, fixtureDeadlineS(240) * 1000);
