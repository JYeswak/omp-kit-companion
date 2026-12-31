/**
 * BUILDERWS1: the builder packet names its checkout workspace, the builder
 * prompt confines every command and file write there, and the driver refuses a
 * builder whose candidate is not the checkout HEAD or whose build touched the
 * canonical repository at the bead's owned paths. Reviewer and verifier packets
 * carry no workspace and keep their prompts.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted boxes
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** Keeps a copy of every role prompt by agent label, so the test can inspect the exact packets sent. */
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

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function promptOf(h: Harness, role: "builder" | "reviewer" | "verifier"): { text: string; packet: Record<string, unknown> } {
	const file = readdirSync(h.dir).find((name) => name.startsWith("prompt-") && name.includes(`-${role}-`));
	if (file === undefined) throw new Error(`no ${role} prompt was captured`);
	const text = readFileSync(join(h.dir, file), "utf8");
	const json = (text.split("Packet:\n")[1] ?? "").split("\n")[0] ?? "";
	return { text, packet: JSON.parse(json) as Record<string, unknown> };
}

function reviewerSpawns(h: Harness): string[] {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes("-reviewer-"));
}

test("packet-names-workspace: builder packet names its checkout workspace and prompt confines work there", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const bead = "ompkit-ws-a";
	h.mkBead(bead);
	const data = await runPipeline(h, bead);
	expect(data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, bead);
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder")?.path;
	expect(checkout).toBeTruthy();
	const builder = promptOf(h, "builder");
	expect(builder.packet["workspace"]).toBe(checkout);
	expect(builder.text).toContain("workspace named in the packet");
	expect(builder.text).toContain("run every command and write every file there");
	expect(builder.text).toContain("never in the repo directory");
	const reviewer = promptOf(h, "reviewer");
	expect("workspace" in reviewer.packet).toBe(false);
	expect(reviewer.text).not.toContain("never in the repo directory");
	const verifier = promptOf(h, "verifier");
	expect("workspace" in verifier.packet).toBe(false);
	expect(verifier.text).not.toContain("never in the repo directory");
}, fixtureDeadlineS(90) * 1000);

test("candidate-must-be-head: a canonical-only candidate ends BLOCKED:BUILDER_CANDIDATE_NOT_HEAD before review", async () => {
	const h = await makeHarness();
	const bead = "ompkit-ws-c";
	h.mkBead(bead);
	const data = await runPipeline(h, bead, { OMP_BUILDER_WORKSPACE: "canonical-commit" });
	expect(data["state"]).toBe("BLOCKED:BUILDER_CANDIDATE_NOT_HEAD");
	const ledger = ledgerOf(h, bead);
	expect(ledger.checkouts.some((entry) => entry.role === "builder")).toBe(true);
	expect(ledger.reservation.released).toBe(true);
	expect(h.calls("ovnfs").filter((line) => line.startsWith("ovnfs rm"))).toEqual([]);
	expect(reviewerSpawns(h)).toEqual([]);
	expect(h.calls("kit").filter((line) => line.startsWith("omp-kit release")).length).toBeGreaterThan(0);
	const row = JSON.parse(readFileSync(h.beadFile(bead), "utf8"))[0] as { assignee?: string | null };
	expect(row.assignee ?? null).toBeNull();
}, fixtureDeadlineS(90) * 1000);

test("touched-repo-refused: canonical commit and dirty owned path each end BLOCKED:BUILDER_TOUCHED_REPO before review", async () => {
	const commitHarness = await makeHarness();
	const commitBead = "ompkit-ws-e1";
	commitHarness.mkBead(commitBead);
	const committed = await runPipeline(commitHarness, commitBead, { OMP_BUILDER_WORKSPACE: "canonical-commit", OMP_BUILDER_CANDIDATE_SOURCE: "checkout" });
	expect(committed["state"]).toBe("BLOCKED:BUILDER_TOUCHED_REPO");
	expect(reviewerSpawns(commitHarness)).toEqual([]);
	const head = new TextDecoder().decode((await kitRun(["git", "rev-parse", "HEAD"], { cwd: commitHarness.repo, env: commitHarness.env, deadline_s: fixtureDeadlineS(10) })).stdout).trim();
	expect(String(committed["detail"])).toContain(head);
	expect(ledgerOf(commitHarness, commitBead).reservation.released).toBe(true);

	const dirtyHarness = await makeHarness();
	const dirtyBead = "ompkit-ws-e2";
	dirtyHarness.mkBead(dirtyBead);
	const dirty = await runPipeline(dirtyHarness, dirtyBead, { OMP_BUILDER_WORKSPACE: "canonical-dirty" });
	expect(dirty["state"]).toBe("BLOCKED:BUILDER_TOUCHED_REPO");
	expect(String(dirty["detail"])).toContain("work.txt");
	expect(reviewerSpawns(dirtyHarness)).toEqual([]);
	expect(ledgerOf(dirtyHarness, dirtyBead).reservation.released).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("clean-repo-accepted: checkout-only build passes, including benign canonical repo activity", async () => {
	const h = await makeHarness();
	const bead = "ompkit-ws-g1";
	h.mkBead(bead);
	const plain = await runPipeline(h, bead, { OMP_BUILDER_WORKSPACE: "clean" });
	expect(plain["state"]).toBe("CLOSED");

	const h2 = await makeHarness();
	const bead2 = "ompkit-ws-g2";
	h2.mkBead(bead2);
	const benign = await runPipeline(h2, bead2, { OMP_BUILDER_WORKSPACE: "clean", OMP_BUILDER_BENIGN: "1" });
	expect(benign["state"]).toBe("CLOSED");
	expect(existsSync(join(h2.repo, "var", "x"))).toBe(true);
	const branch = await kitRun(["git", "rev-parse", "--verify", "refs/heads/seat-land"], { cwd: h2.repo, env: h2.env, deadline_s: fixtureDeadlineS(10) });
	expect(branch.rc).toBe(0);
	const head = new TextDecoder().decode((await kitRun(["git", "rev-parse", "HEAD"], { cwd: h2.repo, env: h2.env, deadline_s: fixtureDeadlineS(10) })).stdout).trim();
	expect(head).not.toBe(h2.parent);
	const remote = new TextDecoder().decode((await kitRun(["git", "rev-parse", "refs/remotes/origin/main"], { cwd: h2.repo, env: h2.env, deadline_s: fixtureDeadlineS(10) })).stdout).trim();
	expect(head).toBe(remote);
}, fixtureDeadlineS(120) * 1000);
