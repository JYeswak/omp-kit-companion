/**
 * PITFALLREG1 (ompkit-w7xn6): prior terminal refusal codes and reviewer REWORK
 * reasons in the repo's pipeline ledgers reach the next builder and reviewer
 * packets as one answer-agnostic feeder entry (one line per distinct code,
 * newest first, <= 512 bytes, no candidate SHA or diff), while the verifier
 * packet keeps its existing empty pitfalls contract.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as {
	pipelineCommand: (request: ReturnType<Harness["request"]>) => Promise<{ data: Record<string, unknown> }>;
};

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
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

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

function packetForRole(h: Harness, role: "builder" | "reviewer" | "verifier"): Record<string, unknown> {
	const file = readdirSync(h.dir).find((name) => name.startsWith("prompt-") && name.includes(`-${role}-`));
	if (file === undefined) throw new Error(`no ${role} packet prompt was captured`);
	const text = readFileSync(join(h.dir, file), "utf8");
	const json = (text.split("Packet:\n")[1] ?? "").split("\n")[0] ?? "";
	return JSON.parse(json) as Record<string, unknown>;
}

function builderPackets(log: string): Record<string, unknown>[] {
	return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function seedLedger(
	h: Harness,
	name: string,
	input: { state: string; at: string; events: string[]; eventTimes?: string[]; candidate?: string | null; diff?: string | null },
): void {
	const candidate = input.candidate ?? null;
	const ledger = {
		v: 1,
		bead: name,
		repo: h.repo,
		seat: "TestSeat",
		parent: h.parent,
		paths: ["src/work.txt"],
		state: input.state,
		roles: {
			builder: { label: "TestSeat-builder", model: "test-prov/model", attempt: 1, outcome: candidate === null ? "PENDING" : "DONE", calls: null, tokens: null, candidateSha: candidate, workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			reviewer: { label: "TestSeat-reviewer", model: "test-prov/other", attempt: 1, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			verifier: { label: "TestSeat-verifier", model: "test-prov/other", attempt: 1, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
		},
		shas: { parent: h.parent, candidate, diff: input.diff ?? null, landed: null },
		reservation: { holder: "TestSeat" },
		events: input.events,
		eventTimes: input.eventTimes ?? input.events.map(() => input.at),
		updatedAt: input.at,
	};
	writeFileSync(join(h.resultDir, `${name}.json`), JSON.stringify(ledger));
}

test("prior terminal refusals and reviewer REWORK reasons feed builder and reviewer packets, never the verifier", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const oldCandidate = "1111111111111111111111111111111111111111";
	const midDiff = "2222222222222222222222222222222222222222";
	seedLedger(h, "ompkit-prior-old", {
		state: "BLOCKED:CANDIDATE_ESCAPES_PATHS",
		at: "2026-12-01T00:00:00Z",
		candidate: oldCandidate,
		events: [`BLOCKED:CANDIDATE_ESCAPES_PATHS: candidate touches unowned paths: src/leak.ts for ${oldCandidate}`],
	});
	seedLedger(h, "ompkit-prior-mid", {
		state: "BLOCKED:REVIEWER_LABEL_MISMATCH",
		at: "2026-12-02T00:00:00Z",
		diff: midDiff,
		events: [`BLOCKED:REVIEWER_LABEL_MISMATCH: reviewer result names agent "Other", not "TestSeat-reviewer"; diff ${midDiff} diff --git a/x b/x\n@@ -1 +1 @@`],
	});
	seedLedger(h, "ompkit-prior-rework", {
		state: "CLOSED",
		at: "2026-12-03T00:00:00Z",
		events: ["reviewer REWORK: P1 src/x.ts:12: cancel failure is silent. Second sentence must not ride along."],
	});
	h.mkBead("ompkit-pit-main");
	const data = await runPipeline(h, "ompkit-pit-main");
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const builder = packetForRole(h, "builder");
	const reviewer = packetForRole(h, "reviewer");
	const verifier = packetForRole(h, "verifier");
	for (const packet of [builder, reviewer]) {
		const pitfalls = packet["pitfalls"] as string[];
		expect(pitfalls.length).toBe(1);
		const entry = pitfalls[0] ?? "";
		expect(Buffer.byteLength(entry)).toBeLessThanOrEqual(512);
		const lines = entry.split("\n");
		expect(lines.length).toBe(3);
		expect(lines[0]).toBe("review: REWORK: P1 src/x.ts:12: cancel failure is silent.");
		expect(lines[1]?.startsWith("review: REVIEWER_LABEL_MISMATCH: ")).toBe(true);
		expect(lines[2]?.startsWith("build: CANDIDATE_ESCAPES_PATHS: ")).toBe(true);
		expect(entry).not.toContain(oldCandidate);
		expect(entry).not.toContain(midDiff);
		expect(entry).not.toMatch(/diff --git|@@ -1/);
		expect(entry).not.toContain("Second sentence");
	}
	expect(reviewer["pitfalls"]).toEqual(builder["pitfalls"]);
	expect(verifier["pitfalls"]).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("a rework builder sees its own run's earlier pre-review refusal", async () => {
	const h = await makeHarness();
	h.mkBead("kit-no-test", { paths: "src/work.txt changelog.d/no-test.md" });
	const log = join(h.dir, "builder-packets.jsonl");
	const data = await runPipeline(h, "kit-no-test", { OMP_BUILDER_PACKET_LOG: log });
	expect(data["state"]).toBe("BLOCKED:rework-exhausted");
	const packets = builderPackets(log);
	expect(packets.length).toBe(3);
	expect(packets[0]?.["pitfalls"]).toEqual([]);
	for (const packet of packets.slice(1)) {
		const pitfalls = packet["pitfalls"] as string[];
		expect(pitfalls.length).toBe(1);
		expect(pitfalls[0]).toContain("build: NO_TEST_PATH: ");
		expect(pitfalls[0]?.match(/build: NO_TEST_PATH:/g)?.length).toBe(1);
		expect(pitfalls[0]).not.toMatch(/[0-9a-f]{12,40}/);
	}
}, fixtureDeadlineS(180) * 1000);

test("the feeder keeps one entry within 512 bytes, newest first, deduplicated by code and wording", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const detail = (tag: string) => `refusal detail ${tag} ${"d".repeat(84)}.`;
	seedLedger(h, "ompkit-old-0", { state: "BLOCKED:CANDIDATE_FAULT_0", at: "2026-11-01T00:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_0: ${detail("zero")}`] });
	seedLedger(h, "ompkit-old-1", { state: "BLOCKED:CANDIDATE_FAULT_1", at: "2026-11-02T00:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_1: ${detail("one")}`] });
	seedLedger(h, "ompkit-old-2", { state: "BLOCKED:CANDIDATE_FAULT_2", at: "2026-11-03T00:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_2: ${detail("two")}`] });
	seedLedger(h, "ompkit-new-3", { state: "BLOCKED:CANDIDATE_FAULT_3", at: "2026-11-04T00:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_3: ${detail("three")}`] });
	seedLedger(h, "ompkit-new-4", { state: "BLOCKED:CANDIDATE_FAULT_4", at: "2026-11-05T00:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_4: ${detail("four")}`] });
	// Same code as the newest, older: dropped by code.
	seedLedger(h, "ompkit-dup-code", { state: "BLOCKED:CANDIDATE_FAULT_4", at: "2026-11-01T12:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_4: ${detail("duplicate-code")}`] });
	// Different code, same wording as the newest: dropped by wording.
	seedLedger(h, "ompkit-dup-wording", { state: "BLOCKED:CANDIDATE_FAULT_9", at: "2026-11-04T12:00:00Z", events: [`BLOCKED:CANDIDATE_FAULT_9: ${detail("four")}`] });
	h.mkBead("ompkit-pit-caps");
	const data = await runPipeline(h, "ompkit-pit-caps");
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const pitfalls = packetForRole(h, "builder")["pitfalls"] as string[];
	expect(pitfalls.length).toBe(1);
	const entry = pitfalls[0] ?? "";
	expect(Buffer.byteLength(entry)).toBeLessThanOrEqual(512);
	const lines = entry.split("\n");
	expect(lines.every((line) => line.startsWith("build: CANDIDATE_FAULT_"))).toBe(true);
	expect(lines[0]).toContain("CANDIDATE_FAULT_4:");
	expect(lines.some((line) => line.includes("CANDIDATE_FAULT_9:"))).toBe(false);
	expect(lines.some((line) => line.includes("CANDIDATE_FAULT_0:"))).toBe(false);
	expect(lines.some((line) => line.includes("CANDIDATE_FAULT_1:"))).toBe(false);
	expect(lines.some((line) => line.includes("duplicate-code"))).toBe(false);
	const codes = lines.map((line) => /^build: ([A-Z0-9_]+):/.exec(line)?.[1] ?? "");
	expect(new Set(codes).size).toBe(codes.length);
	expect(codes[0]).toBe("CANDIDATE_FAULT_4");
}, fixtureDeadlineS(180) * 1000);
