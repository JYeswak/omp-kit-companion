/**
 * The reviewer packet names the diff hash and the changed paths, never diff
 * lines or repeated control/planted commands, so a normal bead reaches
 * review inside the 4096-byte budget; a bead whose own fields cannot fit is
 * refused before any claim, checkout or builder spawn, so over-budget never
 * ends a run after a build was paid for.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { PACKET_BUDGET_BYTES } from "../../src/bead-packet.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const boundary = process.env["PACKET_BOUNDARY"] === "1";

async function makeReviewHarness(bead: string): Promise<Harness> {
	if (!boundary) return makeHarness();
	const base = ownedTmp("packet-boundary").path;
	// Both fixture and role scratch names contain the Bun PID. Lock the byte
	// geometry measured on the worker, independent of host and PID width.
	const padding = 126 - String(process.pid).length - Buffer.byteLength(base);
	if (padding < 1) throw new Error("packet boundary needs a shorter owned TMPDIR");
	const root = join(base, "x".repeat(padding));
	mkdirSync(root);
	const previous = process.env["TMPDIR"];
	process.env["TMPDIR"] = root;
	try {
		const h = await makeHarness();
		expect(Buffer.byteLength(h.repo)).toBe(159);
		expect(Buffer.byteLength(join(h.resultDir, `${bead}.reviewer.result.json`))).toBe(189);
		return h;
	} finally {
		if (previous === undefined) delete process.env["TMPDIR"];
		else process.env["TMPDIR"] = previous;
	}
}

/** Keeps a copy of every role prompt by agent label; PIPELINE_TEST_GEN=N makes each builder also add N files to its checkout, so the diff is large. */
function installPromptCopy(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
label=""; prompt=""; prev=""
for a in "$@"; do
	case "$a" in @*) prompt="\${a#@}";; esac
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done
if [ -n "$prompt" ] && [ -f "$prompt" ]; then cp "$prompt" "${h.dir}/prompt-$label.md"; fi
case "$label" in *-builder-*)
	i=0
	while [ "$i" -lt "\${PIPELINE_TEST_GEN:-0}" ]; do
		mkdir -p generated
		echo "$i" > "generated/module-with-a-long-descriptive-file-name-$i.txt"
		i=$((i + 1))
	done;;
esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

/** The harness's control command (red at the parent, green where the fake builder's work is present). */
const CONTROL_CMD = "git grep -q 'pipeline build' -- src";

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return out.data as Record<string, unknown>;
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** The packet JSON the role was sent: the prompt text after `Packet:` up to the schema line. */
function packetOf(h: Harness, role: "builder" | "reviewer"): { json: string; packet: Record<string, unknown> } {
	const file = readdirSync(h.dir).find((name) => name.startsWith("prompt-") && name.includes(`-${role}-`));
	if (file === undefined) throw new Error(`no ${role} prompt was captured`);
	const text = readFileSync(join(h.dir, file), "utf8");
	const json = (text.split("Packet:\n")[1] ?? "").split("\n")[0] ?? "";
	return { json, packet: JSON.parse(json) as Record<string, unknown> };
}

function expectReviewPacket(h: Harness, bead: string, totalChanged: number) {
	const ledger = ledgerOf(h, bead);
	const wire = packetOf(h, "reviewer");
	expect(Buffer.byteLength(wire.json)).toBeLessThanOrEqual(PACKET_BUDGET_BYTES);
	if (boundary) {
		expect(Buffer.byteLength(ledger.checkouts.find((entry) => entry.role === "builder")?.path ?? "")).toBe(177);
		const output = wire.packet["output"] as { resultFile: string };
		expect(Buffer.byteLength(output.resultFile)).toBe(202);
	}
	const acceptance = wire.packet["acceptance"] as string[];
	expect(acceptance).toContain(`DIFF_SHA256:${ledger.shas.diff}`);
	const listed = acceptance.find((entry) => entry.startsWith("CHANGED_PATHS:")) ?? "";
	const more = /\+(\d+) more \(git diff --name-only\)/.exec(listed);
	expect(more).not.toBeNull();
	const shown = listed.slice("CHANGED_PATHS:".length).split(",").filter((entry) => !entry.startsWith("+"));
	expect(shown.length + Number(more?.[1])).toBe(totalChanged);
	expect(shown.length).toBeGreaterThan(0);
	expect(shown.toSorted()).toEqual(shown);
	return wire;
}

/** A command of about 300 bytes whose exit code is `rc` (padding rides in a comment). */
function padded(command: string): string {
	return `${command} # ${"p".repeat(300 - command.length - 3)}`;
}

test("PACKETCTX1 the dispatched builder sees the bead contract within its packet budget", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const bead = "ompkit-pb-context";
	h.mkBead(bead);
	const trackerRow = join(h.dir, `br-${bead}.json`);
	const rows = JSON.parse(readFileSync(trackerRow, "utf8"));
	rows[0].description += [
		"\nWHY: A fixture-only pass does not authorize the mounted call.",
		`FIX: Bind the mounted receipt to the declared input. ${"é".repeat(7000)}`,
		"Non-goals: No provider effect and no production credentials.",
		"Pitfalls: Never accept a receipt before fixture cleanup.",
	].join("\n");
	writeFileSync(trackerRow, JSON.stringify(rows));
	const data = await runPipeline(h, bead);
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const { json, packet } = packetOf(h, "builder");
	expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(PACKET_BUDGET_BYTES);
	expect(packet["what"]).toBe(`test bead ${bead}`);
	expect(packet["why"]).toBe("A fixture-only pass does not authorize the mounted call.");
	expect(packet["fix"]).toMatch(/^Bind the mounted receipt.+\.\.\.\(\+\d+ bytes\)$/u);
	expect(packet["scope"]).toBe("Non-goals: No provider effect and no production credentials.");
	expect(packet["pitfalls"]).toEqual(["Never accept a receipt before fixture cleanup."]);
}, fixtureDeadlineS(120) * 1000);

test("a normal bead with ~300-byte control and planted commands and a large diff reaches review inside the budget", async () => {
	const h = await makeReviewHarness("ompkit-pb1");
	installPromptCopy(h);
	h.mkBead("ompkit-pb1", { paths: "src/work.txt tests/work.test.txt generated/", boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0", `- [ ] [b] [build] control: the build is present: \`${padded(CONTROL_CMD)}\` -> rc 0`, `- [ ] [c] [build] planted: it fails: \`${padded("false")}\` -> rc 1`] });
	const data = await runPipeline(h, "ompkit-pb1", { PIPELINE_TEST_GEN: "60" });
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const { json, packet } = expectReviewPacket(h, "ompkit-pb1", 63);
	// No diff line rides along.
	expect(json).not.toMatch(/diff --git|\+\+\+ b\/|@@ /);
	// The control and planted commands appear once, as acceptance entries, not again as their own fields.
	expect(json.split(padded(CONTROL_CMD)).length - 1).toBe(1);
	expect(json.split(padded("false")).length - 1).toBe(1);
	expect(packet["passingControl"]).toBe("same as acceptance[1]");
	expect(packet["plantedFailure"]).toBe("same as acceptance[2]");
}, fixtureDeadlineS(120) * 1000);

test("a changed-path list that cannot fit is trimmed and counted, and the reviewer still gets a packet", async () => {
	const h = await makeReviewHarness("ompkit-pb2");
	installPromptCopy(h);
	h.mkBead("ompkit-pb2", { paths: "src/work.txt tests/work.test.txt generated/" });
	const data = await runPipeline(h, "ompkit-pb2", { PIPELINE_TEST_GEN: "200" });
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	expectReviewPacket(h, "ompkit-pb2", 203);
}, fixtureDeadlineS(120) * 1000);

test("a bead whose own fields exceed the budget is refused before any claim, checkout or builder spawn", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const boxes = ["- [ ] [a] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0", "- [ ] [b] [build] planted: it fails: `false` -> rc 1"];
	for (let i = 0; i < 15; i += 1) boxes.push(`- [ ] [${String.fromCharCode(100 + i)}] [build] padding: a long command: \`${padded("true")}\` -> rc 0`);
	h.mkBead("ompkit-pb3", { boxes });
	const data = await runPipeline(h, "ompkit-pb3");
	expect(data["state"]).toBe("BLOCKED:packet-over-budget");
	expect(String(data["detail"])).toMatch(/budget/);
	// Nothing was spent or held: no builder spawn, no checkout, no claim, no reservation.
	expect(h.calls("omp").filter((line) => line.includes("--agent-name"))).toEqual([]);
	expect(h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new"))).toEqual([]);
	expect(h.calls("br").filter((line) => line.includes("--claim"))).toEqual([]);
	expect(h.calls("kit").filter((line) => line.startsWith("omp-kit reserve"))).toEqual([]);
	expect(ledgerOf(h, "ompkit-pb3").state).toBe("BLOCKED:packet-over-budget");
}, fixtureDeadlineS(60) * 1000);
